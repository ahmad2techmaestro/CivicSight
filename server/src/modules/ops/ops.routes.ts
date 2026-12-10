import { Router } from 'express';
import { z } from 'zod';
import { recordChange } from '../twin/twin.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { badRequest, notFound } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';
import { audit } from '../../utils/audit.js';
import { Asset } from '../../models/Asset.js';
import { MaintenanceTask } from '../../models/MaintenanceTask.js';
import { SensorReading, SENSOR_KINDS, unitFor } from '../../models/Sensor.js';
import { Camera } from '../../models/Camera.js';

export const opsRouter = Router();
opsRouter.use(authenticate);

// ───── Sensor readings (supplied by devices/people; never generated) ─────
const readingSchema = z.object({ assetId: z.string(), readings: z.array(z.object({ kind: z.enum(SENSOR_KINDS), value: z.number().finite(), recordedAt: z.coerce.date().optional(), source: z.string().max(80).optional() })).min(1).max(100) });
opsRouter.post('/sensors/readings', requirePermission('inspections:write'), validateBody(readingSchema), asyncHandler(async (req, res) => {
  if (!(await Asset.exists({ _id: oid(req.body.assetId, 'assetId') }))) throw notFound('Asset not found');
  const now = Date.now();
  for (const r of req.body.readings) if (r.recordedAt && +r.recordedAt > now + 5 * 60_000) throw badRequest('recordedAt cannot be in the future');
  await SensorReading.insertMany(req.body.readings.map((r: any) => ({ asset: req.body.assetId, kind: r.kind, value: r.value, unit: unitFor(r.kind), recordedAt: r.recordedAt ?? new Date(), source: r.source ?? 'manual', createdBy: req.user!.id })));
  await recordChange({ assetId: req.body.assetId, kind: 'sensor', summary: `${req.body.readings.length} sensor reading(s) recorded`, data: { kinds: [...new Set(req.body.readings.map((r: any) => r.kind))] }, actorId: req.user!.id });
  await audit(req, 'sensor.ingest', { resource: 'asset', resourceId: req.body.assetId, metadata: { count: req.body.readings.length } });
  res.status(201).json({ stored: req.body.readings.length });
}));
opsRouter.get('/sensors/asset/:id', requirePermission('assets:read'), asyncHandler(async (req, res) => {
  const id = oid(req.params.id); const since = new Date(Date.now() - 24 * 3_600_000);
  const rows = await SensorReading.find({ asset: id, recordedAt: { $gte: since } }).sort({ recordedAt: 1 }).limit(2000).lean();
  const kinds: Record<string, { unit: string; latest: { value: number; at: Date; source: string }; min: number; max: number; series: { at: Date; value: number }[] }> = {};
  for (const r of rows as any[]) { const k = (kinds[r.kind] ??= { unit: r.unit, latest: r, min: r.value, max: r.value, series: [] } as any); k.latest = { value: r.value, at: r.recordedAt, source: r.source }; k.min = Math.min(k.min, r.value); k.max = Math.max(k.max, r.value); k.series.push({ at: r.recordedAt, value: r.value }); }
  res.json({ windowHours: 24, kinds, status: rows.length ? 'available' : 'no_readings', note: rows.length ? 'Readings are supplied by sensors or inspectors. Thresholds are not applied: no alerts are inferred.' : 'No sensor readings in the last 24 hours. Post readings to /api/ops/sensors/readings.' });
}));

// ───── Camera registry ─────
const cameraSchema = z.object({ name: z.string().trim().min(2).max(120), streamUrl: z.string().url().max(500).refine((u) => u.startsWith('https://'), 'streamUrl must be https').optional(), streamType: z.enum(['image', 'video']).optional(), assetId: z.string().optional(), coordinates: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]).optional() });
opsRouter.get('/cameras', requirePermission('assets:read'), asyncHandler(async (_req, res) => res.json({ items: await Camera.find().sort({ name: 1 }).limit(200).populate('asset', 'assetId name').lean() })));
opsRouter.post('/cameras', requirePermission('assets:write'), validateBody(cameraSchema), asyncHandler(async (req, res) => {
  const b = req.body; if (b.assetId && !(await Asset.exists({ _id: oid(b.assetId, 'assetId') }))) throw notFound('Asset not found');
  const cam = await Camera.create({ name: b.name, streamUrl: b.streamUrl, streamType: b.streamType, asset: b.assetId, location: b.coordinates ? { type: 'Point', coordinates: b.coordinates } : undefined, createdBy: req.user!.id });
  await audit(req, 'camera.create', { resource: 'camera', resourceId: cam.id }); res.status(201).json({ camera: cam });
}));
opsRouter.delete('/cameras/:id', requirePermission('assets:write'), asyncHandler(async (req, res) => {
  const c = await Camera.findByIdAndDelete(oid(req.params.id)); if (!c) throw notFound('Camera not found');
  await audit(req, 'camera.delete', { resource: 'camera', resourceId: String(req.params.id) }); res.json({ ok: true });
}));

// ───── Lifecycle: rule-based repair-or-replace and network length ─────
const AGE_WEIGHT_NOTE = 'Rule-based screen, not a prediction or an engineering assessment.';
export async function lifecycleFor(assetId: any) {
  const a: any = await Asset.findById(assetId).lean(); if (!a) throw notFound('Asset not found');
  const tasks: any[] = await MaintenanceTask.find({ asset: assetId, status: 'completed' }).select('actualCost estimatedCost').lean();
  const spent = tasks.reduce((n, t) => n + (t.actualCost ?? t.estimatedCost ?? 0), 0); const costed = tasks.filter((t) => t.actualCost != null || t.estimatedCost != null).length;
  const missing: string[] = [];
  if (a.replacementCost == null) missing.push('replacementCost'); if (a.healthScore == null) missing.push('healthScore (inspection)');
  if (missing.length) return { status: 'insufficient_data', missing, repairSpend: spent, costedTasks: costed, note: `Enter ${missing.join(' and ')} to enable this view. ${AGE_WEIGHT_NOTE}` };
  const age = a.installedYear ? new Date().getFullYear() - a.installedYear : null; const life = a.designLifeYears ?? null;
  const ratio = spent / a.replacementCost; const pastLife = age != null && life != null && age >= life;
  const reasons: string[] = [];
  if (ratio >= 0.5) reasons.push(`completed repair spend is ${Math.round(ratio * 100)}% of replacement cost`);
  if (pastLife) reasons.push(`age ${age} y is at or beyond design life ${life} y`);
  if (a.healthScore < 40) reasons.push(`inspected health score ${a.healthScore} is below 40`);
  const verdict = reasons.length >= 2 || ratio >= 0.5 ? 'consider_replacement' : reasons.length === 1 ? 'monitor_closely' : 'continue_repair';
  return { status: 'computed', verdict, reasons, repairSpend: spent, replacementCost: a.replacementCost, repairToReplacementRatio: Math.round(ratio * 1000) / 1000, ageYears: age, designLifeYears: life, healthScore: a.healthScore, costedTasks: costed,
    note: `${AGE_WEIGHT_NOTE} Thresholds: repair spend ≥ 50% of replacement cost; age ≥ design life; health < 40. A person decides.` };
}
opsRouter.get('/lifecycle/:id', requirePermission('assets:read'), asyncHandler(async (req, res) => res.json(await lifecycleFor(oid(req.params.id)))));
opsRouter.get('/network', requirePermission('assets:read'), asyncHandler(async (_req, res) => {
  const assets: any[] = await Asset.find({ lengthKm: { $gt: 0 } }).select('category lengthKm condition healthScore').lean();
  const band = (a: any) => (a.condition && a.condition !== 'unknown' ? (a.condition === 'critical' ? 'poor' : a.condition) : a.healthScore == null ? 'unknown' : a.healthScore >= 70 ? 'good' : a.healthScore >= 40 ? 'fair' : 'poor');
  const byCategory: Record<string, number> = {}; const byCondition: Record<string, number> = { good: 0, fair: 0, poor: 0, unknown: 0 }; let total = 0;
  for (const a of assets) { total += a.lengthKm; byCategory[a.category] = (byCategory[a.category] ?? 0) + a.lengthKm; byCondition[band(a)] += a.lengthKm; }
  const [upcoming, costs] = await Promise.all([
    MaintenanceTask.find({ status: { $in: ['approved', 'in_progress'] }, dueDate: { $gte: new Date() } }).sort({ dueDate: 1 }).limit(8).populate('asset', 'assetId name').lean(),
    MaintenanceTask.find({ $or: [{ estimatedCost: { $gte: 0 } }, { actualCost: { $gte: 0 } }] }).select('status estimatedCost actualCost').lean(),
  ]);
  const cost = { planned: 0, completed: 0 }; for (const t of costs as any[]) { if (t.status === 'completed') cost.completed += t.actualCost ?? t.estimatedCost ?? 0; else if (t.status !== 'cancelled') cost.planned += t.estimatedCost ?? 0; }
  res.json({ assetsWithLength: assets.length, totalKm: Math.round(total * 100) / 100, byCategory, byCondition,
    upcoming: (upcoming as any[]).map((t) => ({ id: String(t._id), title: t.title, dueDate: t.dueDate, priority: t.priority, asset: t.asset ? { assetId: t.asset.assetId, name: t.asset.name } : null, estimatedCost: t.estimatedCost ?? null })), cost,
    note: assets.length ? 'Lengths and costs are values entered by users.' : 'No asset has a length recorded. Add lengthKm to assets to see network length.' });
}));

