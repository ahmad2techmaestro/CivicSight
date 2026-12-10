import { expensiveLimiter } from '../../middleware/rateLimit.js';
import { Router } from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { env } from '../../config/env.js';
import { Detection } from '../../models/Detection.js';
import { Asset } from '../../models/Asset.js';
import { Incident } from '../../models/Incident.js';
import { badRequest, conflict, notFound, HttpError } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';
import { pageParams } from '../../utils/pagination.js';
import { audit } from '../../utils/audit.js';
import { safeName, sniff } from '../../utils/media.js';
import { storage } from '../../storage/index.js';
import { syncIncident } from '../../geo/sync.js';
import { recomputeAssetRisk } from '../assets/asset.service.js';
import * as ai from './aiClient.js';
import { applyResult } from './detection.service.js';
import { enqueue, queuesEnabled } from '../../queue/index.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: env.MAX_VIDEO_MB * 1024 * 1024, files: 1, fields: 8 } });
const SEVERITY_RANK: Record<string, number> = { low: 1, medium: 2, high: 3, critical: 4 };

export const detectionsRouter = Router();
detectionsRouter.use(authenticate);

detectionsRouter.get('/readiness', requirePermission('incidents:read'), asyncHandler(async (_req, res) => {
  if (!ai.aiConfigured()) return res.json({ status: 'ai_service_not_configured', ready: false, message: 'AI_SERVICE_URL / AI_SERVICE_TOKEN are not set on the API server.' });
  try { res.json(await ai.readiness()); }
  catch (e) { if (e instanceof HttpError && e.code === 'AI_SERVICE_UNAVAILABLE') return res.json({ status: 'ai_service_unreachable', ready: false, message: e.message }); throw e; }
}));

detectionsRouter.get('/models', requirePermission('incidents:read'), asyncHandler(async (_req, res) => {
  if (!ai.aiConfigured()) return res.json({ configured: false, default: null, models: [], message: 'AI_SERVICE_URL / AI_SERVICE_TOKEN are not set on the API server.' });
  try { res.json({ configured: true, ...(await ai.models()) }); }
  catch (e) { if (e instanceof HttpError && (e.code === 'AI_SERVICE_UNAVAILABLE' || e.code === 'AI_SERVICE_TIMEOUT')) return res.json({ configured: true, default: null, models: [], message: e.message }); throw e; }
}));

detectionsRouter.get('/capabilities', requirePermission('incidents:read'), asyncHandler(async (_req, res) => {
  if (!ai.aiConfigured()) return res.json({ configured: false, capabilities: [], available: 0, total: 0, message: 'AI_SERVICE_URL / AI_SERVICE_TOKEN are not set on the API server.' });
  try { res.json({ configured: true, ...(await ai.capabilities()) }); }
  catch (e) { if (e instanceof HttpError && (e.code === 'AI_SERVICE_UNAVAILABLE' || e.code === 'AI_SERVICE_TIMEOUT')) return res.json({ configured: true, capabilities: [], available: 0, total: 0, message: e.message }); throw e; }
}));

detectionsRouter.get('/stats', requirePermission('incidents:read'), asyncHandler(async (_req, res) => {
  const since = new Date(Date.now() - 7 * 86_400_000);
  const [total, last7d, byLabel, versions] = await Promise.all([
    Detection.countDocuments(), Detection.countDocuments({ createdAt: { $gte: since } }),
    Detection.aggregate([{ $unwind: '$detections' }, { $group: { _id: { label: '$detections.label', review: '$detections.review' }, n: { $sum: 1 } } }]),
    Detection.distinct('modelVersion'),
  ]);
  const labels: Record<string, { total: number; confirmed: number; rejected: number; pending: number }> = {};
  for (const r of byLabel) { const l = (labels[r._id.label] ??= { total: 0, confirmed: 0, rejected: 0, pending: 0 }); l.total += r.n; l[r._id.review as 'confirmed'] += r.n; }
  res.json({ total, last7d, labels, modelVersions: versions.filter(Boolean),
    note: 'Confirmed/rejected counts come from human review of model output; they are field feedback, not a substitute for evaluation on a labelled dataset.' });
}));

/**
 * Aggregates for the analytics views. Everything is computed from stored detections at request time.
 * Per-class "reviewer precision" = confirmed / (confirmed + rejected) among reviewed boxes: field feedback, not a model benchmark.
 */
detectionsRouter.get('/analytics', requirePermission('incidents:read'), asyncHandler(async (req, res) => {
  const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 365);
  const since = new Date(Date.now() - days * 86_400_000);
  const docs = await Detection.find({ createdAt: { $gte: since }, status: { $ne: 'failed' } }).select('createdAt kind detections summary modelId').lean();
  const byClass: Record<string, { total: number; confirmed: number; rejected: number; pending: number; confSum: number; severity: Record<string, number> }> = {};
  const bySeverity: Record<string, number> = { low: 0, medium: 0, high: 0, critical: 0 };
  const perDay: Record<string, number> = {};
  for (let i = days - 1; i >= 0; i--) perDay[new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10)] = 0;
  let boxes = 0, confSum = 0;
  for (const d of docs as any[]) {
    const dayKey = new Date(d.createdAt).toISOString().slice(0, 10);
    for (const x of d.detections ?? []) {
      const c = (byClass[x.label] ??= { total: 0, confirmed: 0, rejected: 0, pending: 0, confSum: 0, severity: {} });
      c.total++; c.confSum += x.confidence ?? 0; (c as any)[x.review ?? 'pending']++;
      if (x.severity) { c.severity[x.severity] = (c.severity[x.severity] ?? 0) + 1; if (x.category !== 'traffic' && x.review !== 'rejected') bySeverity[x.severity]++; }
      if (dayKey in perDay) perDay[dayKey]++;
      boxes++; confSum += x.confidence ?? 0;
    }
  }
  const classes = Object.entries(byClass).map(([label, c]) => {
    const reviewed = c.confirmed + c.rejected;
    return { label, total: c.total, confirmed: c.confirmed, rejected: c.rejected, pending: c.pending, avgConfidence: c.total ? c.confSum / c.total : null, reviewerPrecision: reviewed >= 5 ? c.confirmed / reviewed : null, reviewed, severity: c.severity };
  }).sort((a, b) => b.total - a.total);
  res.json({
    days, analyses: docs.length, boxes, avgConfidence: boxes ? confSum / boxes : null,
    classes, bySeverity, histogram: Object.entries(perDay).map(([date, count]) => ({ date, count })),
    note: 'Reviewer precision is shown only after 5+ reviewed boxes for a class. It reflects human feedback on model output, not accuracy on a labelled test set.',
  });
}));

// Review queue: image detections that still have unreviewed defect boxes, oldest first.
detectionsRouter.get('/review-queue', requirePermission('incidents:read'), asyncHandler(async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 24, 1), 60);
  const docs = await Detection.find({ kind: 'image', status: 'completed', 'detections.review': 'pending' }).select('-frames').sort({ createdAt: 1 }).limit(limit).lean();
  const items = (docs as any[]).map((d) => ({ ...d, detections: d.detections.filter((x: any) => x.category !== 'traffic') })).filter((d) => d.detections.some((x: any) => x.review === 'pending'));
  res.json({ items, count: items.length });
}));

// Bulk review across detections (one document per entry; each saved individually because the store has no atomic multi-doc update).
const bulkSchema = z.object({ items: z.array(z.object({ id: z.string().min(1), status: z.enum(['confirmed', 'rejected']) })).min(1).max(100) });
detectionsRouter.post('/review-bulk', requirePermission('incidents:write'), validateBody(bulkSchema), asyncHandler(async (req, res) => {
  let updated = 0, boxes = 0;
  for (const it of req.body.items as { id: string; status: 'confirmed' | 'rejected' }[]) {
    const d = await Detection.findById(oid(it.id)); if (!d) continue;
    let n = 0; for (const x of d.detections) if (x.category !== 'traffic' && x.review === 'pending') { x.review = it.status; n++; }
    if (!n) continue;
    d.reviewedBy = req.user!.id as any; d.reviewedAt = new Date(); await d.save(); updated++; boxes += n;
  }
  await audit(req, 'detection.review_bulk', { resource: 'detection', metadata: { documents: updated, boxes } });
  res.json({ updated, boxes });
}));

// Master-vs-current comparison. Two same-view images in, changed regions out. Nothing is stored; it is a pure difference, not a detection.
const pair = multer({ storage: multer.memoryStorage(), limits: { fileSize: env.MAX_IMAGE_MB * 1024 * 1024, files: 2, fields: 4 } }).fields([{ name: 'master', maxCount: 1 }, { name: 'current', maxCount: 1 }]);
detectionsRouter.post('/compare', requirePermission('detections:run'), expensiveLimiter('compare', 30),
  (req, res, next) => pair(req, res, (err) => {
    if (err instanceof multer.MulterError) return next(new HttpError(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400, err.code === 'LIMIT_FILE_SIZE' ? 'File too large' : err.message, 'UPLOAD_ERROR'));
    next(err);
  }),
  asyncHandler(async (req, res) => {
    const files = req.files as Record<string, Express.Multer.File[]> | undefined; const a = files?.master?.[0]; const b = files?.current?.[0];
    if (!a || !b) throw badRequest('Attach two images in the "master" and "current" fields');
    for (const f of [a, b]) { const t = sniff(f.buffer); if (!t || t.kind !== 'image') throw new HttpError(415, 'Both files must be JPEG, PNG or WebP images.', 'UNSUPPORTED_MEDIA'); }
    const s = req.body.sensitivity !== undefined && req.body.sensitivity !== '' ? Number(req.body.sensitivity) : undefined;
    if (s !== undefined && !(Number.isInteger(s) && s >= 5 && s <= 120)) throw badRequest('sensitivity must be an integer between 5 and 120');
    res.json(await ai.compareImages(a.buffer, b.buffer, s));
  }));

// Upload + analyse. Nothing is stored unless the model actually produced a result.
detectionsRouter.post('/', requirePermission('detections:run'), expensiveLimiter('detect', 60),
  (req, res, next) => upload.single('file')(req, res, (err) => {
    if (err instanceof multer.MulterError) return next(new HttpError(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400, err.code === 'LIMIT_FILE_SIZE' ? 'File too large' : err.message, 'UPLOAD_ERROR'));
    next(err);
  }),
  asyncHandler(async (req, res) => {
    const f = req.file; if (!f) throw badRequest('Attach a file in the "file" field');
    const type = sniff(f.buffer);
    if (!type) throw new HttpError(415, 'Unsupported file. Upload JPEG, PNG or WebP images, or MP4/WebM video.', 'UNSUPPORTED_MEDIA');
    const limit = (type.kind === 'image' ? env.MAX_IMAGE_MB : env.MAX_VIDEO_MB) * 1024 * 1024;
    if (f.size > limit) throw new HttpError(413, `${type.kind} exceeds ${limit / 1048576} MB`, 'UPLOAD_ERROR');

    let asset: InstanceType<typeof Asset> | null = null;
    if (req.body.assetId) { asset = await Asset.findById(oid(req.body.assetId, 'assetId')); if (!asset) throw notFound('Asset not found'); }
    const lat = req.body.latitude !== undefined ? Number(req.body.latitude) : undefined;
    const lng = req.body.longitude !== undefined ? Number(req.body.longitude) : undefined;
    if ((lat !== undefined) !== (lng !== undefined) || (lat !== undefined && (!Number.isFinite(lat) || !Number.isFinite(lng!) || Math.abs(lat) > 90 || Math.abs(lng!) > 180))) throw badRequest('Provide valid latitude and longitude together');

    const modelId = typeof req.body.modelId === 'string' && req.body.modelId ? req.body.modelId : undefined;
    if (modelId && !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(modelId)) throw badRequest('modelId is not valid');
    const mc = req.body.minConfidence !== undefined && req.body.minConfidence !== '' ? Number(req.body.minConfidence) : undefined;
    if (mc !== undefined && !(mc >= 0.05 && mc <= 0.95)) throw badRequest('minConfidence must be between 0.05 and 0.95');
    const mpp = req.body.mmPerPixel !== undefined && req.body.mmPerPixel !== '' ? Number(req.body.mmPerPixel) : undefined;
    if (mpp !== undefined && !(mpp >= 0.001 && mpp <= 1000)) throw badRequest('mmPerPixel must be between 0.001 and 1000');
    const opts = { modelId, minConfidence: mc, mmPerPixel: mpp };

    const sha256 = crypto.createHash('sha256').update(f.buffer).digest('hex');
    const gps = lat !== undefined ? { latitude: lat, longitude: lng, source: 'manual' as const } : undefined;
    const base = { modelId, minConfidence: mc, mmPerPixel: mpp, kind: type.kind, mimeType: type.mime, originalName: safeName(f.originalname), sizeBytes: f.size, sha256, gps, asset: asset?._id, createdBy: req.user!.id };

    // Background mode: videos (and ?async=true) are queued when Redis is configured. Readiness is checked first so we never queue work that cannot succeed.
    if (queuesEnabled() && (type.kind === 'video' || req.query.async === 'true')) {
      const rd = await ai.readiness(modelId);
      if (!rd.ready) throw new HttpError(503, rd.message ?? 'Detection model is not ready', 'MODEL_NOT_READY', rd);
      const key = await storage.put(f.buffer, type.ext);
      const doc = await Detection.create({ ...base, storageKey: key, status: 'queued' });
      try { await enqueue('detect', { detectionId: doc.id }, { jobId: `detect-${doc.id}` }); }
      catch (e) { doc.status = 'failed'; doc.error = 'Could not enqueue job'; await doc.save(); throw e; }
      await audit(req, 'detection.queue', { resource: 'detection', resourceId: doc.id, metadata: { kind: type.kind } });
      return res.status(202).json({ detection: doc });
    }

    const result = await ai.detect(type.kind, f.buffer, type.mime, `upload.${type.ext}`, opts);   // throws on not-configured / not-ready / unavailable
    const key = await storage.put(f.buffer, type.ext);
    try {
      const doc = new Detection({ ...base, storageKey: key });
      applyResult(doc, type.kind, result); if (lat !== undefined) doc.gps = gps as any;
      await doc.save();
      await audit(req, 'detection.create', { resource: 'detection', resourceId: doc.id, metadata: { kind: type.kind, modelVersion: result.model_version, count: doc.detections.length } });
      res.status(201).json({ detection: doc });
    } catch (e) { await storage.remove(key); throw e; }
  }));

detectionsRouter.get('/', requirePermission('incidents:read'), asyncHandler(async (req, res) => {
  const { page, limit, skip } = pageParams(req.query);
  const f: Record<string, unknown> = {};
  if (typeof req.query.kind === 'string') f.kind = req.query.kind;
  if (typeof req.query.status === 'string') f.status = req.query.status;
  if (typeof req.query.assetId === 'string') f.asset = oid(req.query.assetId, 'assetId');
  const [items, total] = await Promise.all([
    Detection.find(f).select('-frames').sort({ createdAt: -1 }).skip(skip).limit(limit).populate('asset', 'assetId name').populate('createdBy', 'name').lean(),
    Detection.countDocuments(f)]);
  res.json({ items, total, page, limit });
}));

detectionsRouter.get('/:id', requirePermission('incidents:read'), asyncHandler(async (req, res) => {
  const d = await Detection.findById(oid(req.params.id)).populate('asset', 'assetId name').populate('createdBy', 'name').lean();
  if (!d) throw notFound('Detection not found');
  res.json({ detection: d });
}));

detectionsRouter.get('/:id/file', requirePermission('incidents:read'), asyncHandler(async (req, res) => {
  const d = await Detection.findById(oid(req.params.id)).select('storageKey mimeType');
  if (!d) throw notFound('Detection not found');
  res.setHeader('Content-Type', d.mimeType); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Cache-Control', 'private, max-age=300');
  const s = storage.stream(d.storageKey);
  s.on('error', () => { if (!res.headersSent) res.status(404).end(); else res.destroy(); });
  s.pipe(res);
}));

const reviewSchema = z.object({
  reviews: z.array(z.object({ index: z.number().int().min(0), status: z.enum(['confirmed', 'rejected']) })).min(1).max(500),
  notes: z.string().max(2000).optional(),
});
detectionsRouter.post('/:id/review', requirePermission('incidents:write'), validateBody(reviewSchema), asyncHandler(async (req, res) => {
  const d = await Detection.findById(oid(req.params.id));
  if (!d) throw notFound('Detection not found');
  for (const r of req.body.reviews) { if (r.index >= d.detections.length) throw badRequest(`No detection at index ${r.index}`); d.detections[r.index].review = r.status; }
  d.reviewedBy = req.user!.id as any; d.reviewedAt = new Date(); if (req.body.notes) d.reviewNotes = req.body.notes;
  await d.save();
  await audit(req, 'detection.review', { resource: 'detection', resourceId: d.id, metadata: { count: req.body.reviews.length } });
  res.json({ detection: d });
}));

// Human-in-the-loop: a detection never becomes an incident by itself. A person must confirm at least one detection first.
const locSchema = z.preprocess((v) => v ?? {}, z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }).partial().refine((v) => (v.latitude === undefined) === (v.longitude === undefined), 'Provide latitude and longitude together'));
detectionsRouter.post('/:id/create-incident', requirePermission('incidents:write'), validateBody(locSchema), asyncHandler(async (req, res) => {
  const d = await Detection.findById(oid(req.params.id));
  if (!d) throw notFound('Detection not found');
  if (d.incident) throw conflict('An incident was already created from this detection');
  const confirmed = d.detections.filter((x) => x.review === 'confirmed' && x.category !== 'traffic');
  if (confirmed.length === 0) throw conflict('Confirm at least one defect detection before creating an incident');
  const asset = d.asset ? await Asset.findById(d.asset) : null;
  // Location precedence: explicit reviewer input > GPS captured with the media > linked asset.
  const coords = req.body.latitude !== undefined ? [req.body.longitude, req.body.latitude] : d.gps?.latitude != null ? [d.gps.longitude!, d.gps.latitude] : (asset?.location?.coordinates as number[] | undefined);
  if (!coords) throw badRequest('This detection has no location. Link an asset or supply GPS when uploading.');
  const worst = confirmed.reduce((a, b) => ((SEVERITY_RANK[b.severity ?? 'low'] ?? 1) > (SEVERITY_RANK[a.severity ?? 'low'] ?? 1) ? b : a));
  const labels = [...new Set(confirmed.map((c) => (c.label ?? '').replace(/_/g, ' ')))].join(', ');
  const inc = await Incident.create({
    title: `${labels} (${confirmed.length} confirmed detection${confirmed.length > 1 ? 's' : ''})`.slice(0, 200),
    description: `Created from AI detection ${d.id} (model ${d.modelName ?? 'unknown'} ${d.modelVersion ?? ''}) after human confirmation. Severity is an uncalibrated heuristic: ${worst.severityBasis ?? 'n/a'}.`,
    severity: worst.severity ?? 'medium', asset: d.asset, location: { type: 'Point', coordinates: coords }, reportedBy: req.user!.id, source: 'detection', detection: d._id,
  });
  d.incident = inc._id; await d.save();
  await syncIncident(inc); await recomputeAssetRisk(d.asset);
  await audit(req, 'detection.create_incident', { resource: 'incident', resourceId: inc.id, metadata: { detection: d.id } });
  res.status(201).json({ incident: inc });
}));
