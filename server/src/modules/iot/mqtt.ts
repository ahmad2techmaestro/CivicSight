import mqtt, { type MqttClient } from 'mqtt';
import { env } from '../../config/env.js';
import { logger } from '../../utils/logger.js';
import { HttpError } from '../../utils/errors.js';
import { ingestReadings, KEY_RE } from './ingest.js';

/**
 * Optional MQTT bridge. Devices publish JSON to MQTT_TOPIC: {"key":"csd_…","readings":[{"kind":"vibration","value":3.2}]}.
 * The device key in the payload is checked exactly as for HTTP (shared ingestReadings). Use a broker with TLS and its own
 * credentials: MQTT topics are not a secret, so the device key is the only thing authorising a reading.
 */
const MAX_BYTES = 64 * 1024; const PER_KEY_PER_MIN = 120;
export const mqttStats = { configured: false, connected: false, accepted: 0, rejected: 0, lastMessageAt: null as string | null, lastError: null as string | null };
let client: MqttClient | undefined;
const buckets = new Map<string, { n: number; reset: number }>();
const allow = (k: string) => { const now = Date.now(); const b = buckets.get(k); if (!b || b.reset < now) { buckets.set(k, { n: 1, reset: now + 60_000 }); return true; } return ++b.n <= PER_KEY_PER_MIN; };

/** Exported for tests: handles one raw message. Never logs the key or the payload. */
export async function handleMqttMessage(raw: Buffer): Promise<void> {
  mqttStats.lastMessageAt = new Date().toISOString();
  try {
    if (raw.length > MAX_BYTES) throw new Error('payload too large');
    const msg = JSON.parse(raw.toString('utf8')) as { key?: unknown; readings?: unknown };
    const key = typeof msg?.key === 'string' && KEY_RE.test(msg.key) ? msg.key : null;
    if (!key) throw new Error('missing or malformed device key');
    if (!allow(key.slice(0, 13))) throw new Error('rate limit exceeded for this device');
    await ingestReadings(key, { readings: msg.readings });
    mqttStats.accepted++;
  } catch (e) {
    mqttStats.rejected++; mqttStats.lastError = e instanceof HttpError ? e.message.slice(0, 120) : (e as Error).message.slice(0, 120);
    logger.warn({ reason: mqttStats.lastError }, 'mqtt message rejected');
  }
}

export function startMqtt(): void {
  if (!env.MQTT_URL) return;
  mqttStats.configured = true;
  client = mqtt.connect(env.MQTT_URL, { username: env.MQTT_USERNAME, password: env.MQTT_PASSWORD, reconnectPeriod: 5000, connectTimeout: 10_000 });
  client.on('connect', () => { mqttStats.connected = true; mqttStats.lastError = null; client!.subscribe(env.MQTT_TOPIC, { qos: 1 }, (err) => { if (err) mqttStats.lastError = err.message.slice(0, 120); }); logger.info({ topic: env.MQTT_TOPIC }, 'mqtt bridge connected'); });
  client.on('close', () => { mqttStats.connected = false; });
  client.on('error', (e) => { mqttStats.lastError = e.message.slice(0, 120); });
  client.on('message', (_t, payload) => { void handleMqttMessage(payload); });
}
export async function stopMqtt(): Promise<void> { await client?.endAsync(true); client = undefined; mqttStats.connected = false; }
