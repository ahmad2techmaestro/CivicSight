import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import net from 'node:net';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import aedes from 'aedes';
import mqtt from 'mqtt';

let app: any; let mongod: MongoMemoryServer | undefined; let token = ''; let broker: any; let srv: net.Server; let port = 0; let M: any; let bridge: any; let mq: any;
const wait = async (fn: () => Promise<boolean>, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 80)); } return false; };
beforeAll(async () => {
  broker = (aedes as any).createBroker ? await (aedes as any).createBroker() : (aedes as any)(); srv = net.createServer(broker.handle);
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); port = (srv.address() as net.AddressInfo).port;
  process.env.MQTT_URL = `mqtt://127.0.0.1:${port}`; process.env.MQTT_TOPIC = 'civicsight/ingest';
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p19_${Date.now()}` }); else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  app = (await import('../src/app.js')).createApp();
  M = { Asset: (await import('../src/models/Asset.js')).Asset, Reading: (await import('../src/models/Sensor.js')).SensorReading };
  mq = await import('../src/modules/iot/mqtt.js'); mq.startMqtt();
});
afterAll(async () => { await mq.stopMqtt(); await new Promise((r) => srv.close(r)); await new Promise((r) => broker.close(r)); await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); });
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  const { User } = await import('../src/models/User.js');
  await User.create({ name: 'Manager', email: 'm@x.io', role: 'infrastructure_manager', passwordHash: await bcrypt.hash('StrongPass123', 4) });
  token = (await request(app).post('/api/auth/login').send({ email: 'm@x.io', password: 'StrongPass123' })).body.accessToken;
  bridge = await M.Asset.create({ assetId: 'BR-1', name: 'Canal Bridge', category: 'bridge', location: { type: 'Point', coordinates: [77.6, 12.97] } });
});
const mkDevice = async () => (await request(app).post('/api/iot/devices').set({ Authorization: `Bearer ${token}` }).send({ name: 'Gateway', assetId: String(bridge._id), kinds: ['vibration'], expectedIntervalMin: 10, thresholds: [{ kind: 'vibration', op: 'above', value: 8, severity: 'high' }] })).body.apiKey as string;
const pub = (payload: any) => new Promise<void>((resolve, reject) => { const c = mqtt.connect(process.env.MQTT_URL!); c.on('connect', () => c.publish('civicsight/ingest', typeof payload === 'string' ? payload : JSON.stringify(payload), { qos: 1 }, (e) => { c.end(); e ? reject(e) : resolve(); })); c.on('error', reject); });

describe('MQTT bridge', () => {
  it('reports status: connected once the broker is reachable, with no secrets', async () => {
    expect(await wait(async () => mq.mqttStats.connected)).toBe(true);
    const r = await request(app).get('/api/iot/mqtt/status').set({ Authorization: `Bearer ${token}` });
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ status: 'connected', topic: 'civicsight/ingest' });
    expect(JSON.stringify(r.body)).not.toMatch(/csd_|password/i);
    expect((await request(app).get('/api/iot/mqtt/status')).status).toBe(401);
  });
  it('a published reading with a valid device key is stored and fires the same threshold alert as HTTP', async () => {
    await wait(async () => mq.mqttStats.connected); const key = await mkDevice(); const before = mq.mqttStats.accepted;
    await pub({ key, readings: [{ kind: 'vibration', value: 9.4 }] });
    expect(await wait(async () => (await M.Reading.countDocuments({ kind: 'vibration' })) === 1)).toBe(true);
    expect(mq.mqttStats.accepted).toBe(before + 1);
    const { LiveEvent } = await import('../src/models/LiveEvent.js');
    expect(await wait(async () => (await LiveEvent.countDocuments({ type: 'sensor.threshold' })) === 1)).toBe(true);
  });
  it('rejects bad keys, wrong kinds, malformed JSON and oversized payloads without storing anything or leaking the key', async () => {
    await wait(async () => mq.mqttStats.connected); const key = await mkDevice(); const rej = mq.mqttStats.rejected;
    await pub({ key: key.slice(0, -4) + 'ffff', readings: [{ kind: 'vibration', value: 1 }] });
    await pub({ key, readings: [{ kind: 'water_level', value: 50 }] });
    await pub('{not json'); await pub({ readings: [{ kind: 'vibration', value: 1 }] });
    await pub(JSON.stringify({ key, readings: [{ kind: 'vibration', value: 1 }], pad: 'x'.repeat(70_000) }));
    expect(await wait(async () => mq.mqttStats.rejected >= rej + 5)).toBe(true);
    expect(await M.Reading.countDocuments({})).toBe(0);
    expect(JSON.stringify(mq.mqttStats)).not.toContain(key);
  });
});
