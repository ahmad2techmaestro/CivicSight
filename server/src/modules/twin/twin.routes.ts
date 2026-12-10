import { Router } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { Asset } from '../../models/Asset.js';
import { Incident } from '../../models/Incident.js';
import { FieldVisit } from '../../models/FieldVisit.js';
import { SensorReading } from '../../models/Sensor.js';
import { MaintenanceTask } from '../../models/MaintenanceTask.js';
import { TwinChange } from '../../models/TwinChange.js';
import { badRequest, notFound } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';

export const twinRouter = Router();
twinRouter.use(authenticate, requirePermission('assets:read'));

const DAY = 86400_000;
export type Freshness = 'fresh' | 'aging' | 'stale' | 'never_observed';
/** How old the newest OBSERVATION is (inspection, GPS visit or sensor reading). Edits and computed values are not observations. */
export const freshness = (lastObservedAt: Date | null, now = Date.now()): Freshness =>
  !lastObservedAt ? 'never_observed' : now - +lastObservedAt <= 30 * DAY ? 'fresh' : now - +lastObservedAt <= 90 * DAY ? 'aging' : 'stale';

const newest = (...d: (Date | undefined | null)[]) => d.filter(Boolean).map((x) => +x!).reduce((a, b) => Math.max(a, b), 0) || null;
const firstBy = <T extends Record<string, any>>(rows: T[], key: string, at: string) => { const m = new Map<string, Date>(); for (const r of rows) { const k = String(r[key]); const t = new Date(r[at]); if (!m.has(k) || +t > +m.get(k)!) m.set(k, t); } return m; };

// The twin's current state: the recorded asset data joined with what has been observed and what is open, plus how fresh that data is.
twinRouter.get('/state', asyncHandler(async (_req, res) => {
  const since = new Date(Date.now() - 180 * DAY);
  const [assets, incs, visits, sensors, changes, lastChange] = await Promise.all([
    Asset.find().select('assetId name category location condition healthScore riskLevel critical inspections.inspectedAt updatedAt').limit(20000).lean(),
    Incident.find({ status: { $in: ['open', 'investigating'] }, asset: { $exists: true } }).select('asset severity').limit(50000).lean(),
    FieldVisit.find({ createdAt: { $gte: since } }).select('asset createdAt').limit(50000).lean(),
    SensorReading.find({ recordedAt: { $gte: since } }).select('asset recordedAt').limit(50000).lean(),
    TwinChange.find({ createdAt: { $gte: since } }).select('asset createdAt').limit(50000).lean(),
    TwinChange.findOne().sort({ createdAt: -1 }).select('createdAt').lean(),
  ]);
  const open = new Map<string, { n: number; worst: string }>(); const rank: Record<string, number> = { low: 1, medium: 2, high: 3, critical: 4 };
  for (const i of incs as any[]) { const k = String(i.asset); const o = open.get(k) ?? { n: 0, worst: 'low' }; o.n++; if (rank[i.severity] > rank[o.worst]) o.worst = i.severity; open.set(k, o); }
  const vis = firstBy(visits as any[], 'asset', 'createdAt'), sen = firstBy(sensors as any[], 'asset', 'recordedAt'), chg = firstBy(changes as any[], 'asset', 'createdAt');
  const byFresh: Record<string, number> = { fresh: 0, aging: 0, stale: 0, never_observed: 0 }; const byRisk: Record<string, number> = {};
  const out = (assets as any[]).map((a) => {
    const k = String(a._id); const insp = newest(...(a.inspections ?? []).map((x: any) => x.inspectedAt));
    const lastObs = newest(insp ? new Date(insp) : null, vis.get(k), sen.get(k)); const f = freshness(lastObs ? new Date(lastObs) : null);
    byFresh[f]++; byRisk[a.riskLevel] = (byRisk[a.riskLevel] ?? 0) + 1;
    return { id: k, assetId: a.assetId, name: a.name, category: a.category, coordinates: a.location?.coordinates, condition: a.condition, healthScore: a.healthScore ?? null, riskLevel: a.riskLevel, critical: !!a.critical,
      openIncidents: open.get(k)?.n ?? 0, worstOpenSeverity: open.get(k)?.worst ?? null, lastObservedAt: lastObs ? new Date(lastObs) : null, freshness: f, lastChangeAt: chg.get(k) ?? null };
  });
  res.json({ generatedAt: new Date(), revision: (lastChange as any)?.createdAt ?? null, assets: out,
    summary: { total: out.length, byFreshness: byFresh, byRisk, openIncidents: (incs as any[]).length },
    notes: ['Only recorded data is shown. Health scores come from inspections; risk is derived from health score and open critical incidents.', 'Freshness is the age of the newest inspection, GPS visit or sensor reading (last 180 days). "Never observed" means none was recorded in that window.'] });
}));

twinRouter.get('/changes', asyncHandler(async (req, res) => {
  const f: Record<string, unknown> = {};
  if (typeof req.query.assetId === 'string') f.asset = oid(req.query.assetId, 'assetId');
  if (typeof req.query.since === 'string') { const d = new Date(req.query.since); if (isNaN(+d)) throw badRequest('since is not a valid date'); f.createdAt = { $gt: d }; }
  const items = await TwinChange.find(f).sort({ createdAt: -1 }).limit(Math.min(200, Number(req.query.limit) || 50)).populate('asset', 'assetId name').populate('actor', 'name').lean();
  res.json({ items });
}));

twinRouter.get('/asset/:id', asyncHandler(async (req, res) => {
  const id = oid(req.params.id); const a: any = await Asset.findById(id).select('-healthHistory').lean(); if (!a) throw notFound('Asset not found');
  const [changes, visits, incidents, tasks, sensors] = await Promise.all([
    TwinChange.find({ asset: id }).sort({ createdAt: -1 }).limit(40).populate('actor', 'name').lean(),
    FieldVisit.find({ asset: id }).sort({ createdAt: -1 }).limit(10).populate('inspector', 'name').lean(),
    Incident.find({ asset: id, status: { $in: ['open', 'investigating'] } }).sort({ createdAt: -1 }).limit(20).select('title severity status ticketNo createdAt').lean(),
    MaintenanceTask.find({ asset: id, status: { $in: ['proposed', 'approved', 'in_progress'] } }).sort({ createdAt: -1 }).limit(20).select('title status priority workOrderNo').lean(),
    SensorReading.find({ asset: id }).sort({ recordedAt: -1 }).limit(1).lean(),
  ]);
  const lastInsp = newest(...(a.inspections ?? []).map((x: any) => x.inspectedAt)); const lastObs = newest(lastInsp ? new Date(lastInsp) : null, (visits as any[])[0]?.createdAt, (sensors as any[])[0]?.recordedAt);
  res.json({ asset: { ...a, inspections: undefined, inspectionCount: (a.inspections ?? []).length }, freshness: freshness(lastObs ? new Date(lastObs) : null), lastObservedAt: lastObs ? new Date(lastObs) : null, changes, visits, openIncidents: incidents, openWorkOrders: tasks });
}));
