import { createHash, randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { deviceLimiter } from '../../middleware/rateLimit.js';
import { badRequest, notFound } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';
import { audit } from '../../utils/audit.js';
import { Asset } from '../../models/Asset.js';
import { Device } from '../../models/Device.js';
import { SensorReading, SENSOR_KINDS } from '../../models/Sensor.js';

import { ingestReadings } from './ingest.js';
import { mqttStats } from './mqtt.js';
import { env } from '../../config/env.js';
const sha = (s: string) => createHash('sha256').update(s).digest();
/** csd_<8 hex prefix>_<48 hex secret>. The prefix finds the device; the secret is compared by hash in constant time. */
function newKey() { const prefix = randomBytes(4).toString('hex'); const secret = randomBytes(24).toString('hex'); return { prefix, secret, apiKey: `csd_${prefix}_${secret}` }; }
// ───── Device ingest: authenticated by device key, not by a user session ─────
export const iotIngestRouter = Router();
iotIngestRouter.post('/', deviceLimiter(120), asyncHandler(async (req, res) => {
  res.status(201).json(await ingestReadings(String(req.header('x-device-key') ?? ''), req.body));
}));

// ───── Device management: signed-in staff ─────
export const iotRouter = Router();
iotRouter.use(authenticate);
// Bridge health for the Devices page. Secrets are never included.
iotRouter.get('/mqtt/status', requirePermission('assets:read'), asyncHandler(async (_req, res) => {
  res.json({ status: !mqttStats.configured ? 'not_configured' : mqttStats.connected ? 'connected' : 'disconnected', topic: mqttStats.configured ? env.MQTT_TOPIC : null, accepted: mqttStats.accepted, rejected: mqttStats.rejected, lastMessageAt: mqttStats.lastMessageAt, lastError: mqttStats.lastError });
}));

const STALE_FACTOR = 2;
function health(d: any) {
  if (d.status === 'revoked') return 'revoked';
  if (!d.lastSeenAt) return 'never_seen';
  return Date.now() - +new Date(d.lastSeenAt) <= STALE_FACTOR * d.expectedIntervalMin * 60_000 ? 'reporting' : 'silent';
}
const view = (d: any) => ({ id: String(d._id), name: d.name, asset: d.asset?._id ? { id: String(d.asset._id), assetId: d.asset.assetId, name: d.asset.name } : { id: String(d.asset) }, kinds: d.kinds, status: d.status, health: health(d), expectedIntervalMin: d.expectedIntervalMin, thresholds: d.thresholds, lastSeenAt: d.lastSeenAt ?? null, readingCount: d.readingCount ?? 0, keyHint: `csd_${d.keyPrefix}_…`, createdAt: d.createdAt });
const thresholdSchema = z.object({ kind: z.enum(SENSOR_KINDS), op: z.enum(['above', 'below']), value: z.number().finite(), severity: z.enum(['low', 'medium', 'high', 'critical']).default('medium') });
const createSchema = z.object({ name: z.string().trim().min(2).max(120), assetId: z.string(), kinds: z.array(z.enum(SENSOR_KINDS)).min(1).max(SENSOR_KINDS.length), expectedIntervalMin: z.number().int().min(1).max(10080).default(60), thresholds: z.array(thresholdSchema).max(20).default([]) });
const updateSchema = z.object({ name: z.string().trim().min(2).max(120).optional(), kinds: z.array(z.enum(SENSOR_KINDS)).min(1).optional(), expectedIntervalMin: z.number().int().min(1).max(10080).optional(), thresholds: z.array(thresholdSchema).max(20).optional() }).refine((v) => Object.keys(v).length > 0, 'Nothing to update');
const checkThresholds = (kinds: string[], th: { kind: string }[]) => { for (const t of th) if (!kinds.includes(t.kind)) throw badRequest(`Threshold for "${t.kind}" needs that kind to be enabled on the device`); };

iotRouter.get('/devices', requirePermission('assets:read'), asyncHandler(async (_req, res) => {
  const items = await Device.find().sort({ createdAt: -1 }).limit(500).populate('asset', 'assetId name').lean();
  res.json({ items: items.map(view), note: 'Readings come only from registered devices. Thresholds are rules your team set; they are not predictions.' });
}));
iotRouter.post('/devices', requirePermission('assets:write'), validateBody(createSchema), asyncHandler(async (req, res) => {
  const b = req.body; if (!(await Asset.exists({ _id: oid(b.assetId, 'assetId') }))) throw notFound('Asset not found');
  checkThresholds(b.kinds, b.thresholds);
  const k = newKey();
  const d = await Device.create({ name: b.name, asset: b.assetId, kinds: [...new Set<string>(b.kinds)] as any, expectedIntervalMin: b.expectedIntervalMin, thresholds: b.thresholds, keyPrefix: k.prefix, keyHash: sha(k.secret).toString('hex'), createdBy: req.user!.id });
  await audit(req, 'device.create', { resource: 'device', resourceId: d.id, metadata: { name: b.name } });
  res.status(201).json({ device: view(d.toObject()), apiKey: k.apiKey, note: 'Copy this key now. It is shown once and cannot be retrieved later; rotate it if lost.' });
}));
iotRouter.patch('/devices/:id', requirePermission('assets:write'), validateBody(updateSchema), asyncHandler(async (req, res) => {
  const d = await Device.findById(oid(req.params.id)); if (!d) throw notFound('Device not found');
  const kinds = req.body.kinds ?? d.kinds; checkThresholds(kinds, req.body.thresholds ?? (d.thresholds as any[]));
  d.set({ ...req.body, ...(req.body.kinds ? { kinds: [...new Set(req.body.kinds)] } : {}) }); await d.save();
  await audit(req, 'device.update', { resource: 'device', resourceId: d.id, metadata: Object.keys(req.body) });
  res.json({ device: view(d.toObject()) });
}));
iotRouter.post('/devices/:id/rotate-key', requirePermission('assets:write'), asyncHandler(async (req, res) => {
  const d = await Device.findById(oid(req.params.id)); if (!d) throw notFound('Device not found');
  if (d.status === 'revoked') throw badRequest('Device is revoked. Register a new device instead.');
  const k = newKey(); d.keyPrefix = k.prefix; (d as any).keyHash = sha(k.secret).toString('hex'); await d.save();
  await audit(req, 'device.rotate_key', { resource: 'device', resourceId: d.id });
  res.json({ apiKey: k.apiKey, note: 'The previous key stopped working. Copy this one now; it is shown once.' });
}));
iotRouter.post('/devices/:id/revoke', requirePermission('assets:write'), asyncHandler(async (req, res) => {
  const d = await Device.findById(oid(req.params.id)); if (!d) throw notFound('Device not found');
  d.status = 'revoked'; d.revokedAt = new Date(); await d.save();
  await audit(req, 'device.revoke', { resource: 'device', resourceId: d.id });
  res.json({ device: view(d.toObject()) });
}));
iotRouter.get('/devices/:id/readings', requirePermission('assets:read'), asyncHandler(async (req, res) => {
  const id = oid(req.params.id); if (!(await Device.exists({ _id: id }))) throw notFound('Device not found');
  const rows = await SensorReading.find({ device: id }).sort({ recordedAt: -1 }).limit(200).select('kind value unit recordedAt').lean();
  res.json({ items: rows.map((r: any) => ({ kind: r.kind, value: r.value, unit: r.unit, recordedAt: r.recordedAt })), limit: 200 });
}));
