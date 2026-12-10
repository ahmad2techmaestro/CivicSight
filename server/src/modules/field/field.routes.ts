import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { Asset } from '../../models/Asset.js';
import { FieldVisit } from '../../models/FieldVisit.js';
import { notFound } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';
import { audit } from '../../utils/audit.js';
import { syncAsset } from '../../geo/sync.js';
import { haversineM } from '../geofences/geometry.js';
import { checkGeofences } from '../geofences/check.js';
import { recordChange } from '../twin/twin.js';
import { applyLocationChange } from '../assets/location.js';

/** Within this distance of the recorded position (and with usable GPS accuracy) a check-in counts as on site. */
export const SITE_RADIUS_M = 100;
export const MAX_ACCURACY_M = 100;

const visitSchema = z.object({ assetId: z.string(), lng: z.number().min(-180).max(180), lat: z.number().min(-90).max(90), accuracyM: z.number().min(0).max(100000).optional(), note: z.string().max(1000).optional() });
const relocateSchema = z.object({ assetId: z.string(), lng: z.number().min(-180).max(180), lat: z.number().min(-90).max(90), reason: z.string().trim().min(5).max(300) });

export const fieldRouter = Router();
fieldRouter.use(authenticate);

// GPS check-in. The server measures the distance between the device-reported position and the asset's recorded position. It never moves the asset.
fieldRouter.post('/visits', requirePermission('inspections:write'), validateBody(visitSchema), asyncHandler(async (req, res) => {
  const b = req.body; const asset = await Asset.findById(oid(b.assetId, 'assetId')); if (!asset) throw notFound('Asset not found');
  const [alng, alat] = asset.location!.coordinates as unknown as number[];
  const distanceM = Math.round(haversineM(b.lng, b.lat, alng, alat));
  const status = b.accuracyM !== undefined && b.accuracyM > MAX_ACCURACY_M ? 'low_accuracy' : distanceM <= SITE_RADIUS_M ? 'on_site' : 'off_site';
  const visit = await FieldVisit.create({ asset: asset._id, inspector: req.user!.id, location: { type: 'Point', coordinates: [b.lng, b.lat] }, accuracyM: b.accuracyM, distanceM, status, note: b.note });
  await audit(req, 'visit.create', { resource: 'asset', resourceId: asset.id, metadata: { status, distanceM } });
  await recordChange({ assetId: asset._id, kind: 'visit', summary: `GPS visit at ${asset.name}: ${status.replace('_', ' ')}, ${distanceM} m from recorded position`, data: { status, distanceM }, actorId: req.user!.id });
  const zones = await checkGeofences({ lng: b.lng, lat: b.lat, kind: 'visit', refId: visit.id, title: asset.name, link: '/infrastructure', exceptUserId: req.user!.id });
  res.status(201).json({
    visit, zones, thresholds: { siteRadiusM: SITE_RADIUS_M, maxAccuracyM: MAX_ACCURACY_M },
    message: status === 'on_site' ? `Recorded. Your device reports you ${distanceM} m from the asset's recorded position.`
      : status === 'low_accuracy' ? `Recorded, but GPS accuracy (${Math.round(b.accuracyM!)} m) is too poor to confirm you are on site. Move to open sky and try again.`
        : `Recorded. Your device reports you ${distanceM} m from the asset's recorded position. If the asset is really here, its recorded location may be wrong.`,
  });
}));

fieldRouter.get('/visits', requirePermission('assets:read'), asyncHandler(async (req, res) => {
  const f: Record<string, unknown> = {};
  if (typeof req.query.assetId === 'string') f.asset = oid(req.query.assetId, 'assetId');
  if (req.query.mine === 'true') f.inspector = req.user!.id;
  const items = await FieldVisit.find(f).sort({ createdAt: -1 }).limit(Math.min(100, Number(req.query.limit) || 25)).populate('inspector', 'name').populate('asset', 'assetId name').lean();
  res.json({ items });
}));

// Moves an asset's recorded position. A person decides; the reason is mandatory and kept in the asset's location history.
fieldRouter.post('/relocate', requirePermission('assets:write'), validateBody(relocateSchema), asyncHandler(async (req, res) => {
  const b = req.body; const asset = await Asset.findById(oid(b.assetId, 'assetId')); if (!asset) throw notFound('Asset not found');
  const moved = await applyLocationChange(asset, [b.lng, b.lat], req.user!.id, b.reason);
  await asset.save(); await syncAsset(asset);
  await audit(req, 'asset.relocate', { resource: 'asset', resourceId: asset.id, metadata: { movedM: moved } });
  res.json({ asset, movedM: moved });
}));
