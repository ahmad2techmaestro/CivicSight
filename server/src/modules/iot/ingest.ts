import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { badRequest, unauthorized } from '../../utils/errors.js';
import { Device } from '../../models/Device.js';
import { SensorReading, SENSOR_KINDS, unitFor } from '../../models/Sensor.js';
import { publishEvent, MANAGER_ROLES, type Sev } from '../../realtime/events.js';
import { recordChange } from '../twin/twin.js';

const sha = (s: string) => createHash('sha256').update(s).digest();
export const KEY_RE = /^csd_([0-9a-f]{8})_([0-9a-f]{48})$/;
const MAX_BATCH = 100; const MAX_AGE_MS = 30 * 86_400_000; const FUTURE_SLACK_MS = 5 * 60_000;
const ingestSchema = z.object({ readings: z.array(z.object({ kind: z.enum(SENSOR_KINDS), value: z.number().finite(), recordedAt: z.coerce.date().optional() })).min(1).max(MAX_BATCH) });

/** The one place readings enter the system, shared by HTTP and MQTT so both get identical key checks, validation and alert rules. */
export async function ingestReadings(apiKey: string, payload: unknown): Promise<{ stored: number; alerts: number }> {
  const m = KEY_RE.exec(apiKey);
  const dev: any = m ? await Device.findOne({ keyPrefix: m[1] }).select('+keyHash').lean() : null;
  // One generic message for every failure, so the response never says whether a prefix exists.
  const bad = unauthorized('Invalid or revoked device key');
  if (!dev || dev.status !== 'active') throw bad;
  const a = sha(m![2]); const b = Buffer.from(dev.keyHash, 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw bad;

  // The body is validated only after the key checks out, so unauthenticated callers learn nothing about the schema.
  const parsed = ingestSchema.safeParse(payload);
  if (!parsed.success) throw badRequest('Validation failed', parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  const now = Date.now(); const rows = parsed.data.readings as { kind: string; value: number; recordedAt?: Date }[];
  for (const r of rows) {
    if (!dev.kinds.includes(r.kind)) throw badRequest(`This device is not registered to send "${r.kind}" readings`);
    if (r.recordedAt && +r.recordedAt > now + FUTURE_SLACK_MS) throw badRequest('recordedAt cannot be in the future');
    if (r.recordedAt && +r.recordedAt < now - MAX_AGE_MS) throw badRequest('recordedAt is older than 30 days');
  }
  await SensorReading.insertMany(rows.map((r) => ({ asset: dev.asset, device: dev._id, kind: r.kind, value: r.value, unit: unitFor(r.kind), recordedAt: r.recordedAt ?? new Date(), source: `device:${dev.name}`.slice(0, 80) })));
  await Device.updateOne({ _id: dev._id }, { $set: { lastSeenAt: new Date() }, $inc: { readingCount: rows.length } });

  // Thresholds are rules a person configured on this device. Only the newest reading per kind is checked, so a backlog cannot flood alerts.
  const latest = new Map<string, { value: number; at: number }>();
  for (const r of rows) { const at = +(r.recordedAt ?? now); const cur = latest.get(r.kind); if (!cur || at >= cur.at) latest.set(r.kind, { value: r.value, at }); }
  const alerts: { kind: string; op: string; limit: number; value: number; severity: string }[] = [];
  for (const t of dev.thresholds ?? []) {
    const l = latest.get(t.kind); if (!l) continue;
    if ((t.op === 'above' && l.value > t.value) || (t.op === 'below' && l.value < t.value)) alerts.push({ kind: t.kind, op: t.op, limit: t.value, value: l.value, severity: t.severity });
  }
  for (const al of alerts) {
    const title = `Sensor alert: ${dev.name} ${al.kind.replace('_', ' ')} ${al.value}${unitFor(al.kind)} is ${al.op} ${al.limit}${unitFor(al.kind)}`;
    await publishEvent({ type: 'sensor.threshold', severity: al.severity as Sev, title, link: '/devices', data: { deviceId: String(dev._id), assetId: String(dev.asset), ...al }, notify: { roles: MANAGER_ROLES, dedupeKey: `device:${dev._id}:${al.kind}:${al.op}` } });
    await recordChange({ assetId: dev.asset, kind: 'sensor', summary: title, data: { deviceId: String(dev._id), ...al } });
  }
  return { stored: rows.length, alerts: alerts.length };
}
