import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { Evidence, EVIDENCE_KINDS } from '../../models/Evidence.js';
import { Incident } from '../../models/Incident.js';
import { Asset } from '../../models/Asset.js';
import { HttpError, badRequest, notFound } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';
import { pageParams } from '../../utils/pagination.js';
import { audit } from '../../utils/audit.js';
import { env } from '../../config/env.js';
import { publishEvent } from '../../realtime/events.js';
import { ADAPTERS, NOT_INTEGRATED, adapterById, type FetchCtx } from './adapters.js';
import { parseTable } from './tabular.js';

export const evidenceRouter = Router();
evidenceRouter.use(authenticate);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1, fields: 12 } });

// Heavy-rain reference used only to flag context (not a forecast or cause). Adjustable; derived from commonly used IMD 24 h categories.
export const HEAVY_RAIN_24H_MM = 64.5;

evidenceRouter.get('/sources', requirePermission('incidents:read'), (_req, res) => {
  res.json({
    externalDataEnabled: env.EXTERNAL_DATA_ENABLED === 'true',
    integrated: ADAPTERS.map((a) => ({ id: a.id, name: a.name, category: a.category, homepage: a.homepage, licence: a.licence, attribution: a.attribution, modelled: !!a.modelled, needs: a.needs, ...a.state() })),
    notIntegrated: NOT_INTEGRATED,
    note: 'Integrated sources are called live and return real data only when this server can reach them; failures are reported, never replaced with sample data.',
  });
});

const fetchSchema = z.object({
  adapter: z.string(), latitude: z.number().min(-90).max(90).optional(), longitude: z.number().min(-180).max(180).optional(),
  days: z.number().int().min(1).max(92).default(3), radiusM: z.number().int().min(50).max(2000).optional(),
  resourceId: z.string().max(80).optional(), filters: z.record(z.string().max(80), z.string().max(120)).optional(),
  incidentId: z.string().optional(), assetId: z.string().optional(), refresh: z.boolean().optional(),
});

async function resolveLinks(incidentId?: string, assetId?: string) {
  const incident = incidentId ? await Incident.findById(oid(incidentId, 'incidentId')) : null; if (incidentId && !incident) throw notFound('Incident not found');
  const asset = assetId ? await Asset.findById(oid(assetId, 'assetId')) : null; if (assetId && !asset) throw notFound('Asset not found');
  return { incident, asset };
}

export async function collect(adapterId: string, ctx: FetchCtx, link: { incident?: any; asset?: any }, userId: string, refresh = false) {
  const a = adapterById(adapterId); if (!a) throw badRequest(`Unknown adapter "${adapterId}"`);
  const st = a.state();
  if (st.state === 'disabled') throw new HttpError(503, `Source disabled: ${st.reason}`, 'SOURCE_DISABLED');
  if (st.state === 'not_configured') throw new HttpError(503, `${a.name} is not configured: ${st.reason}`, 'SOURCE_NOT_CONFIGURED', { needs: a.needs });
  const key = [a.id, ctx.lat.toFixed(2), ctx.lng.toFixed(2), ctx.days, ctx.at?.toISOString().slice(0, 13) ?? '', ctx.radiusM ?? '', ctx.resourceId ?? '', JSON.stringify(ctx.filters ?? {})].join('|');
  if (!refresh) {
    const hit = await Evidence.findOne({ cacheKey: key, origin: 'api', retrievedAt: { $gte: new Date(Date.now() - env.EVIDENCE_CACHE_MINUTES * 60_000) } }).sort({ retrievedAt: -1 });
    if (hit) {
      if (link.incident && String(hit.incident) !== link.incident.id) { /* same data, new link: store a linked copy below */ } else if (link.asset && String(hit.asset) !== link.asset.id) { /* ditto */ } else return { evidence: hit, cached: true };
    }
  }
  const n = await a.fetch(ctx);                                    // throws truthful errors; nothing stored on failure
  const doc = await Evidence.create({
    kind: n.kind, title: n.title, summary: n.summary, origin: 'api', source: { adapterId: a.id, name: a.name, url: n.requestUrl, licence: a.licence, attribution: a.attribution, modelled: !!a.modelled },
    retrievedAt: new Date(), observedAt: n.observedAt, period: n.period, location: { type: 'Point', coordinates: [ctx.lng, ctx.lat] }, stats: n.stats, records: n.records, recordCount: n.records.length,
    incident: link.incident?._id, asset: link.asset?._id, cacheKey: key, createdBy: userId,
  });
  const out = doc.toObject(); delete (out as any).records;          // bulky records are only returned by GET /:id
  return { evidence: out as any, cached: false };
}

evidenceRouter.post('/fetch', requirePermission('evidence:write'), validateBody(fetchSchema), asyncHandler(async (req, res) => {
  const b = req.body; const { incident, asset } = await resolveLinks(b.incidentId, b.assetId);
  let lat = b.latitude, lng = b.longitude;
  const loc = (incident ?? asset)?.location?.coordinates as number[] | undefined;
  if ((lat === undefined || lng === undefined) && loc) { lng = loc[0]; lat = loc[1]; }
  const needsPlace = b.adapter !== 'data_gov_in';
  if (needsPlace && (lat === undefined || lng === undefined)) throw badRequest('Provide latitude and longitude, or link an incident/asset that has a location');
  const { evidence, cached } = await collect(b.adapter, { lat: lat ?? 0, lng: lng ?? 0, days: b.days, radiusM: b.radiusM, resourceId: b.resourceId, filters: b.filters, at: incident && b.adapter === 'open_meteo_weather' ? (incident as any).createdAt : undefined }, { incident, asset }, req.user!.id, b.refresh);
  if (!cached) { await audit(req, 'evidence.fetch', { resource: 'evidence', resourceId: evidence._id, metadata: { adapter: b.adapter } }); await publishEvent({ type: 'evidence.added', title: `Evidence added: ${evidence.title}`, link: '/research', data: { evidenceId: String(evidence._id) } }); }
  res.status(cached ? 200 : 201).json({ evidence, cached });
}));

const importSchema = z.object({
  title: z.string().trim().min(3).max(200), sourceName: z.string().trim().min(2).max(200), sourceUrl: z.string().url().max(1000).refine((u) => /^https?:\/\//i.test(u), 'http(s) only'),
  licence: z.string().trim().min(2).max(300), attribution: z.string().trim().min(2).max(500), observedAt: z.coerce.date(), kind: z.enum(EVIDENCE_KINDS).default('dataset'),
  incidentId: z.string().optional(), assetId: z.string().optional(),
});
evidenceRouter.post('/import', requirePermission('evidence:write'),
  (req, res, next) => upload.single('file')(req, res, (err) => err ? next(new HttpError(err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE' ? 413 : 400, err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE' ? 'File too large (max 2 MB)' : String(err.message), 'UPLOAD_ERROR')) : next()),
  asyncHandler(async (req, res) => {
    const f = req.file; if (!f) throw badRequest('Attach a CSV or JSON file as "file"');
    const p = importSchema.safeParse(req.body); if (!p.success) throw badRequest('Invalid import metadata', p.error.flatten().fieldErrors);
    const b = p.data; if (b.observedAt.getTime() > Date.now() + 86_400_000) throw badRequest('observedAt cannot be in the future');
    const records = parseTable(f.buffer, f.originalname);     // throws 400/415 with a reason
    const { incident, asset } = await resolveLinks(b.incidentId, b.assetId);
    const doc = await Evidence.create({
      kind: b.kind, title: b.title, summary: `${records.length} imported record(s) from ${b.sourceName}.`, origin: 'import',
      source: { name: b.sourceName, url: b.sourceUrl, licence: b.licence, attribution: b.attribution }, retrievedAt: new Date(), observedAt: b.observedAt,
      stats: { columns: Object.keys(records[0] ?? {}), imported_from_file: f.originalname.replace(/[^\w.\- ]/g, '_').slice(0, 80) }, records, recordCount: records.length,
      incident: incident?._id, asset: asset?._id, createdBy: req.user!.id,
    });
    await audit(req, 'evidence.import', { resource: 'evidence', resourceId: doc.id, metadata: { rows: records.length } });
    const out = doc.toObject(); delete (out as any).records;
    res.status(201).json({ evidence: out });
  }));

evidenceRouter.get('/', requirePermission('incidents:read'), asyncHandler(async (req, res) => {
  const { page, limit, skip } = pageParams(req.query); const f: Record<string, unknown> = {};
  for (const k of ['kind', 'verification', 'origin'] as const) if (typeof req.query[k] === 'string') f[k] = req.query[k];
  if (typeof req.query.adapter === 'string') f['source.adapterId'] = req.query.adapter;
  if (typeof req.query.incidentId === 'string') f.incident = oid(req.query.incidentId, 'incidentId');
  if (typeof req.query.assetId === 'string') f.asset = oid(req.query.assetId, 'assetId');
  const [items, total] = await Promise.all([Evidence.find(f).sort({ createdAt: -1 }).skip(skip).limit(limit).populate('incident', 'title severity').populate('asset', 'assetId name').lean(), Evidence.countDocuments(f)]);
  res.json({ items, total, page, limit });
}));

/** Factual context for an incident: what linked weather evidence says about conditions before it. Context, not causation. */
evidenceRouter.get('/incident/:id/context', requirePermission('incidents:read'), asyncHandler(async (req, res) => {
  const inc = await Incident.findById(oid(req.params.id)).lean(); if (!inc) throw notFound('Incident not found');
  const items = await Evidence.find({ incident: inc._id, verification: { $ne: 'rejected' } }).sort({ retrievedAt: -1 }).lean();
  const w = items.find((e) => e.kind === 'weather' && (e.stats as any)?.rain_72h_before_mm !== undefined);
  const flags: { code: string; text: string }[] = [];
  if (w) {
    const s = w.stats as any;
    if (s.rain_24h_before_mm >= HEAVY_RAIN_24H_MM) flags.push({ code: 'heavy_rain_24h', text: `${s.rain_24h_before_mm} mm rain in the 24 h before the incident (≥ ${HEAVY_RAIN_24H_MM} mm reference).` });
    else if (s.rain_72h_before_mm > 0) flags.push({ code: 'rain_72h', text: `${s.rain_72h_before_mm} mm rain in the 72 h before the incident.` });
    else flags.push({ code: 'no_recent_rain', text: 'No rain recorded in the 72 h before the incident.' });
  }
  res.json({
    incident: { id: String(inc._id), title: inc.title, at: (inc as any).createdAt }, evidenceCount: items.length, weatherEvidenceId: w ? String(w._id) : null, flags,
    byVerification: { verified: items.filter((e) => e.verification === 'verified').length, unverified: items.filter((e) => e.verification === 'unverified').length },
    disclaimer: 'This lists conditions found in linked evidence. It does not establish cause; a person must judge relevance.',
    missing: w ? [] : ['No weather evidence is linked to this incident yet — fetch it with POST /api/evidence/fetch (adapter open_meteo_weather).'],
  });
}));

evidenceRouter.get('/:id', requirePermission('incidents:read'), asyncHandler(async (req, res) => {
  const e = await Evidence.findById(oid(req.params.id)).select('+records').populate('incident', 'title severity').populate('asset', 'assetId name').populate('verifiedBy', 'name').lean();
  if (!e) throw notFound('Evidence not found');
  res.json({ evidence: e });
}));

const verifySchema = z.object({ status: z.enum(['verified', 'rejected', 'unverified']), note: z.string().max(500).optional() });
evidenceRouter.post('/:id/verify', requirePermission('evidence:verify'), validateBody(verifySchema), asyncHandler(async (req, res) => {
  const e = await Evidence.findById(oid(req.params.id)); if (!e) throw notFound('Evidence not found');
  e.verification = req.body.status; e.verificationNote = req.body.note; e.verifiedBy = req.body.status === 'unverified' ? undefined : (req.user!.id as any); e.verifiedAt = req.body.status === 'unverified' ? undefined : new Date();
  await e.save(); await audit(req, 'evidence.verify', { resource: 'evidence', resourceId: e.id, metadata: { status: req.body.status } });
  res.json({ evidence: e });
}));

const linkSchema = z.object({ incidentId: z.string().optional(), assetId: z.string().optional() }).refine((v) => v.incidentId || v.assetId, 'Provide incidentId and/or assetId');
evidenceRouter.post('/:id/link', requirePermission('evidence:write'), validateBody(linkSchema), asyncHandler(async (req, res) => {
  const e = await Evidence.findById(oid(req.params.id)); if (!e) throw notFound('Evidence not found');
  const { incident, asset } = await resolveLinks(req.body.incidentId, req.body.assetId);
  if (incident) e.incident = incident._id; if (asset) e.asset = asset._id;
  await e.save(); await audit(req, 'evidence.link', { resource: 'evidence', resourceId: e.id, metadata: req.body });
  res.json({ evidence: e });
}));

evidenceRouter.delete('/:id', requirePermission('assets:write'), asyncHandler(async (req, res) => {
  const e = await Evidence.findById(oid(req.params.id)); if (!e) throw notFound('Evidence not found');
  await e.deleteOne(); await audit(req, 'evidence.delete', { resource: 'evidence', resourceId: e.id }); res.status(204).end();
}));
