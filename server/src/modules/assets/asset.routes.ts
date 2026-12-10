import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { Asset, ASSET_CATEGORIES } from '../../models/Asset.js';
import { Incident } from '../../models/Incident.js';
import { MaintenanceTask } from '../../models/MaintenanceTask.js';
import { conflict, notFound } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';
import { pageParams } from '../../utils/pagination.js';
import { audit } from '../../utils/audit.js';
import { conditionFromScore } from '../../utils/health.js';
import { removeAsset, syncAsset } from '../../geo/sync.js';
import { genAssetId, recomputeAssetRisk } from './asset.service.js';
import { applyLocationChange } from './location.js';
import { recordChange } from '../twin/twin.js';
import { checkGeofences } from '../geofences/check.js';

const coords = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
const createSchema = z.object({
  assetId: z.string().trim().min(3).max(40).regex(/^[A-Za-z0-9_-]+$/).optional(),
  name: z.string().trim().min(2).max(160), category: z.enum(ASSET_CATEGORIES),
  description: z.string().max(2000).optional(), coordinates: coords,
});
const lifecycle = { lengthKm: z.number().min(0).max(100000).optional(), installedYear: z.number().int().min(1800).max(2200).optional(), designLifeYears: z.number().min(1).max(300).optional(), replacementCost: z.number().min(0).optional() };
const updateSchema = createSchema.omit({ assetId: true }).extend(lifecycle).extend({ critical: z.boolean() }).partial();
const inspectionSchema = z.object({
  score: z.number().min(0).max(100), notes: z.string().max(4000).optional(),
  damageFindings: z.array(z.object({ type: z.string().min(1).max(80), severity: z.enum(['low', 'medium', 'high', 'critical']), description: z.string().max(1000).optional() })).max(50).optional(),
});
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const assetsRouter = Router();
assetsRouter.use(authenticate);

assetsRouter.get('/', requirePermission('assets:read'), asyncHandler(async (req, res) => {
  const { page, limit, skip } = pageParams(req.query);
  const f: Record<string, unknown> = {};
  if (typeof req.query.category === 'string') f.category = { $in: req.query.category.split(',') };
  if (typeof req.query.risk === 'string') f.riskLevel = { $in: req.query.risk.split(',') };
  if (typeof req.query.q === 'string' && req.query.q.trim()) { const re = new RegExp(esc(req.query.q.trim().slice(0, 60)), 'i'); f.$or = [{ name: re }, { assetId: re }]; }
  const [items, total] = await Promise.all([
    Asset.find(f).select('-inspections -healthHistory').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Asset.countDocuments(f),
  ]);
  res.json({ items, total, page, limit });
}));

assetsRouter.post('/', requirePermission('assets:write'), validateBody(createSchema), asyncHandler(async (req, res) => {
  const b = req.body;
  const assetId = b.assetId ?? genAssetId(b.category);
  if (b.assetId && (await Asset.exists({ assetId }))) throw conflict('Asset ID already exists');
  const asset = await Asset.create({ assetId, name: b.name, category: b.category, description: b.description, location: { type: 'Point', coordinates: b.coordinates }, createdBy: req.user!.id });
  await syncAsset(asset);
  await checkGeofences({ lng: b.coordinates[0], lat: b.coordinates[1], kind: 'asset', refId: asset.id, title: asset.name, link: '/infrastructure', exceptUserId: req.user!.id });
  await audit(req, 'asset.create', { resource: 'asset', resourceId: asset.id, metadata: { assetId } });
  res.status(201).json({ asset });
}));

assetsRouter.get('/:id', requirePermission('assets:read'), asyncHandler(async (req, res) => {
  const id = oid(req.params.id);
  const asset = await Asset.findById(id).populate('inspections.inspector', 'name').lean();
  if (!asset) throw notFound('Asset not found');
  const [incidents, maintenance] = await Promise.all([
    Incident.find({ asset: id }).sort({ createdAt: -1 }).limit(50).lean(),
    MaintenanceTask.find({ asset: id }).sort({ createdAt: -1 }).limit(50).lean(),
  ]);
  res.json({ asset, incidents, maintenance });
}));

assetsRouter.patch('/:id', requirePermission('assets:write'), validateBody(updateSchema), asyncHandler(async (req, res) => {
  const asset = await Asset.findById(oid(req.params.id));
  if (!asset) throw notFound('Asset not found');
  const { coordinates, ...rest } = req.body;
  const prevCondition = asset.condition; asset.set(rest);
  if (coordinates) await applyLocationChange(asset, coordinates, req.user!.id, 'Edited in asset form');
  await asset.save();
  if (asset.condition !== prevCondition) await recordChange({ assetId: asset._id, kind: 'condition', summary: `${asset.name} condition recorded as ${asset.condition}`, actorId: req.user!.id });
  await syncAsset(asset);
  await audit(req, 'asset.update', { resource: 'asset', resourceId: asset.id });
  res.json({ asset });
}));

assetsRouter.delete('/:id', requirePermission('assets:write'), asyncHandler(async (req, res) => {
  const id = oid(req.params.id);
  const asset = await Asset.findById(id);
  if (!asset) throw notFound('Asset not found');
  if (await Incident.exists({ asset: id, status: { $in: ['open', 'investigating'] } })) throw conflict('Resolve or dismiss open incidents before deleting this asset');
  await asset.deleteOne();
  await removeAsset(id);
  await audit(req, 'asset.delete', { resource: 'asset', resourceId: id, metadata: { assetId: asset.assetId } });
  res.status(204).end();
}));

// An inspection is a human observation: it sets the recorded health score and appends to the immutable history.
assetsRouter.post('/:id/inspections', requirePermission('inspections:write'), validateBody(inspectionSchema), asyncHandler(async (req, res) => {
  const asset = await Asset.findById(oid(req.params.id));
  if (!asset) throw notFound('Asset not found');
  const now = new Date();
  asset.inspections.push({ inspector: req.user!.id as any, inspectedAt: now, ...req.body });
  asset.healthHistory.push({ score: req.body.score, at: now, source: 'inspection' });
  asset.healthScore = req.body.score;
  asset.condition = conditionFromScore(req.body.score);
  await asset.save();
  await recomputeAssetRisk(asset._id);
  await recordChange({ assetId: asset._id, kind: 'health', summary: `${asset.name} inspected: health score ${req.body.score}`, data: { score: req.body.score }, actorId: req.user!.id });
  await audit(req, 'asset.inspect', { resource: 'asset', resourceId: asset.id, metadata: { score: req.body.score } });
  res.status(201).json({ asset: await Asset.findById(asset._id).lean() });
}));
