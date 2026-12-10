import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { Geofence, GeofenceEvent, FENCE_KINDS, FENCE_TRIGGERS } from '../../models/Geofence.js';
import { Asset } from '../../models/Asset.js';
import { Incident } from '../../models/Incident.js';
import { ROLES } from '../../config/roles.js';
import { badRequest, notFound } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';
import { audit } from '../../utils/audit.js';
import { pointInRing, ringToGeoJSON, validRing } from './geometry.js';
import { zonesAt } from './check.js';

const pair = z.tuple([z.number(), z.number()]);
const base = {
  name: z.string().trim().min(2).max(120), description: z.string().max(1000).optional(), kind: z.enum(FENCE_KINDS).optional(),
  triggers: z.array(z.enum(FENCE_TRIGGERS)).min(1).max(3).optional(), minSeverity: z.enum(['low', 'medium', 'high', 'critical']).optional(),
  notifyRoles: z.array(z.enum(ROLES)).max(6).optional(),
};
const createSchema = z.object({ ...base, coordinates: z.array(pair).min(3).max(200) });
const updateSchema = z.object({ ...base, active: z.boolean().optional(), coordinates: z.array(pair).min(3).max(200).optional() }).partial();
const flat = (c: [number, number][]) => { const ring = c.flat(); const e = validRing(ring); if (e) throw badRequest(e); return ring; };

export const geofencesRouter = Router();
geofencesRouter.use(authenticate, requirePermission('assets:read'));

const feature = (f: any, extra: Record<string, unknown> = {}) => ({ type: 'Feature', geometry: ringToGeoJSON(f.ring), properties: { id: String(f._id), name: f.name, description: f.description, kind: f.kind, active: f.active, triggers: f.triggers, minSeverity: f.minSeverity, notifyRoles: f.notifyRoles, ...extra } });

// Zones as GeoJSON. With counts=true each zone also reports the recorded assets and open incidents currently inside it.
geofencesRouter.get('/', asyncHandler(async (req, res) => {
  const fences = await Geofence.find(req.query.all === 'true' ? {} : { active: true }).sort({ name: 1 }).limit(500).lean();
  let counts: Record<string, any> = {};
  if (req.query.counts === 'true' && fences.length) {
    const [assets, incs, evs] = await Promise.all([
      Asset.find().select('location riskLevel').limit(20000).lean(),
      Incident.find({ status: { $in: ['open', 'investigating'] }, 'location.coordinates.1': { $exists: true } }).select('location severity').limit(20000).lean(),
      GeofenceEvent.find({ createdAt: { $gte: new Date(Date.now() - 30 * 86400_000) } }).select('fence').lean(),
    ]);
    for (const f of fences) {
      const ring = f.ring as number[]; const c = { assets: 0, highRiskAssets: 0, openIncidents: 0, entries30d: 0 };
      for (const a of assets as any[]) { const [x, y] = a.location?.coordinates ?? []; if (x !== undefined && pointInRing(x, y, ring)) { c.assets++; if (a.riskLevel === 'high' || a.riskLevel === 'critical') c.highRiskAssets++; } }
      for (const i of incs as any[]) { const [x, y] = i.location?.coordinates ?? []; if (x !== undefined && pointInRing(x, y, ring)) c.openIncidents++; }
      c.entries30d = (evs as any[]).filter((e) => String(e.fence) === String(f._id)).length;
      counts[String(f._id)] = c;
    }
  }
  res.json({ type: 'FeatureCollection', features: fences.map((f) => feature(f, counts[String(f._id)] ? { counts: counts[String(f._id)] } : {})), meta: { count: fences.length, note: 'A geofence fires when something is recorded inside it (an incident, a GPS visit). It does not track people or vehicles.' } });
}));

geofencesRouter.get('/at', asyncHandler(async (req, res) => {
  const lng = Number(req.query.lng), lat = Number(req.query.lat);
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lng) > 180 || Math.abs(lat) > 90) throw badRequest('lng and lat are required');
  res.json({ zones: (await zonesAt(lng, lat)).map((f) => ({ id: String(f._id), name: f.name, kind: f.kind })) });
}));

geofencesRouter.post('/', requirePermission('assets:write'), validateBody(createSchema), asyncHandler(async (req, res) => {
  const { coordinates, ...b } = req.body;
  const f = await Geofence.create({ ...b, ring: flat(coordinates), createdBy: req.user!.id });
  await audit(req, 'geofence.create', { resource: 'geofence', resourceId: f.id });
  res.status(201).json({ geofence: feature(f.toObject()) });
}));

geofencesRouter.patch('/:id', requirePermission('assets:write'), validateBody(updateSchema), asyncHandler(async (req, res) => {
  const f = await Geofence.findById(oid(req.params.id)); if (!f) throw notFound('Zone not found');
  const { coordinates, ...rest } = req.body; f.set(rest); if (coordinates) f.set('ring', flat(coordinates));
  await f.save(); await audit(req, 'geofence.update', { resource: 'geofence', resourceId: f.id, metadata: Object.keys(req.body) });
  res.json({ geofence: feature(f.toObject()) });
}));

geofencesRouter.delete('/:id', requirePermission('assets:write'), asyncHandler(async (req, res) => {
  const f = await Geofence.findByIdAndDelete(oid(req.params.id)); if (!f) throw notFound('Zone not found');
  await GeofenceEvent.deleteMany({ fence: f._id }); await audit(req, 'geofence.delete', { resource: 'geofence', resourceId: f.id }); res.status(204).end();
}));

geofencesRouter.get('/:id/events', asyncHandler(async (req, res) => {
  const id = oid(req.params.id); if (!(await Geofence.exists({ _id: id }))) throw notFound('Zone not found');
  res.json({ items: await GeofenceEvent.find({ fence: id }).sort({ createdAt: -1 }).limit(Math.min(100, Number(req.query.limit) || 30)).lean() });
}));
