import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { io as ioc, type Socket } from 'socket.io-client';

// Needs a real Redis (TEST_REDIS_URL). Without one the whole file is skipped rather than faked.
const REDIS = process.env.TEST_REDIS_URL;
const d = REDIS ? describe : describe.skip;

let stub: http.Server; let stubMode: 'ready' | 'not_ready' = 'ready';
const RES = { model_name: 'road.pt', model_version: 'abc123def456', width: 200, height: 100, inference_ms: 5, skipped_labels: {}, gps: null, traffic: null, fps: 10, duration_s: 3, frames_analyzed: 1, summary: { detections_by_label: { pothole: 1 } },
  frames: [{ frame_index: 0, timestamp_s: 0, traffic: null, detections: [{ label: 'pothole', source_label: 'D40', category: 'road_damage', confidence: 0.9, bbox: [1, 1, 9, 9], bbox_norm: [0, 0, 0.1, 0.1], area_ratio: 0.08, severity: 'high', severity_basis: 'x' }] }] };
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 7)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42'), Buffer.alloc(60)]);
let app: any; let server: http.Server; let port = 0; let mongod: MongoMemoryServer | undefined; let uploadDir: string;
const tokens: Record<string, string> = {}; const ids: Record<string, string> = {}; const auth = (r: string) => ({ Authorization: `Bearer ${tokens[r]}` });
const ROLES = ['viewer', 'field_inspector', 'infrastructure_manager', 'org_admin'];
const sockets: Socket[] = [];
const wait = async <T>(fn: () => Promise<T | undefined | false>, ms = 8000): Promise<T> => { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v as T; if (Date.now() - t > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 100)); } };
const connect = (token: string | undefined) => new Promise<Socket>((resolve, reject) => {
  const s = ioc(`http://127.0.0.1:${port}`, { auth: { token }, transports: ['websocket'], reconnection: false }); sockets.push(s);
  s.on('system:hello', () => resolve(s)); s.on('connect_error', (e) => reject(e));
});

beforeAll(async () => {
  if (!REDIS) return;
  stub = http.createServer((req, res) => { req.resume(); req.on('end', () => {
    const j = (c: number, b: unknown) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (req.url === '/health') return j(200, { status: 'ok' });
    if (stubMode === 'not_ready') return j(503, { error: 'model_not_ready', readiness: { status: 'disabled', message: 'No detection model is configured.' } });
    if (req.url === '/ready') return j(200, { status: 'ready', ready: true });
    if (req.url === '/detect/video') return j(200, RES); j(404, {});
  }); });
  await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
  uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-p4-'));
  Object.assign(process.env, { UPLOAD_DIR: uploadDir, AI_SERVICE_TOKEN: 'test-service-token-123456', AI_SERVICE_URL: `http://127.0.0.1:${(stub.address() as any).port}`, REDIS_URL: REDIS, RUN_WORKERS: 'true' });
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p4_${Date.now()}` });
  else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  const q = await import('../src/queue/index.js'); await q.redis().flushdb();
  await import('../src/modules/detections/detection.service.js'); await import('../src/realtime/events.js');
  const { createApp } = await import('../src/app.js'); app = createApp();
  server = http.createServer(app); (await import('../src/realtime/socket.js')).initSocket(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); port = (server.address() as any).port;
  q.startWorkers();
});
afterAll(async () => {
  if (!REDIS) return;
  sockets.forEach((s) => s.close());
  await (await import('../src/realtime/socket.js')).closeSocket(); await (await import('../src/queue/index.js')).closeQueues();
  await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); stub.close(); fs.rmSync(uploadDir, { recursive: true, force: true });
});
beforeEach(async () => {
  if (!REDIS) return;
  stubMode = 'ready'; sockets.splice(0).forEach((s) => s.close());
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  const { User } = await import('../src/models/User.js');
  for (const role of ROLES) {
    const u = await User.create({ name: role, email: `${role}@x.io`, role, passwordHash: await bcrypt.hash('StrongPass123', 4) }); ids[role] = u.id;
    tokens[role] = (await request(app).post('/api/auth/login').send({ email: `${role}@x.io`, password: 'StrongPass123' })).body.accessToken;
  }
});
const critical = async (title = 'Sinkhole') => await request(app).post('/api/incidents').set(auth('field_inspector')).send({ title, severity: 'critical', coordinates: [77.6, 12.9] });
const notes = (r: string, q = '') => request(app).get(`/api/notifications${q}`).set(auth(r));

d('notifications: alert rules + isolation', () => {
  it('critical incident notifies managers/admins only (not the reporter, not viewers)', async () => {
    expect((await critical()).status).toBe(201);
    await wait(async () => (await notes('infrastructure_manager')).body.total === 1);
    await wait(async () => (await notes('org_admin')).body.total === 1);
    expect((await notes('viewer')).body.total).toBe(0); expect((await notes('field_inspector')).body.total).toBe(0);
    const n = (await notes('infrastructure_manager')).body.items[0];
    expect(n).toMatchObject({ type: 'incident.created', severity: 'critical', link: '/incidents' }); expect(n.readAt).toBeUndefined();
  });
  it('low-severity incidents create a live event but no notifications', async () => {
    await request(app).post('/api/incidents').set(auth('field_inspector')).send({ title: 'Faded paint', severity: 'low', coordinates: [77.6, 12.9] }).expect(201);
    await new Promise((r) => setTimeout(r, 500));
    expect((await notes('infrastructure_manager')).body.total).toBe(0);
    expect((await request(app).get('/api/live/recent').set(auth('viewer'))).body.items.some((e: any) => e.type === 'incident.created')).toBe(true);
  });
  it('read state is per-user: others cannot read or mark my notifications; unread count and read-all work', async () => {
    await critical('Sinkhole A'); await critical('Sinkhole B');
    await wait(async () => { const t = (await notes('infrastructure_manager')).body.total; return t === 2; });
    const mine = (await notes('infrastructure_manager')).body.items;
    expect((await request(app).get('/api/notifications/unread-count').set(auth('infrastructure_manager'))).body.count).toBe(2);
    expect((await request(app).post(`/api/notifications/${mine[0]._id}/read`).set(auth('org_admin'))).status).toBe(404);
    expect((await request(app).post(`/api/notifications/${mine[0]._id}/read`).set(auth('infrastructure_manager'))).status).toBe(200);
    expect((await request(app).get('/api/notifications/unread-count').set(auth('infrastructure_manager'))).body.count).toBe(1);
    expect((await notes('infrastructure_manager', '?unread=true')).body.total).toBe(1);
    expect((await request(app).get('/api/notifications/unread-count').set(auth('org_admin'))).body.count).toBe(2);
    const ra = await request(app).post('/api/notifications/read-all').set(auth('infrastructure_manager')).expect(200);
    expect(ra.body.ids).toHaveLength(1);
    expect((await request(app).get('/api/notifications/unread-count').set(auth('infrastructure_manager'))).body.count).toBe(0);
    // Undo: another user cannot un-read mine; the owner can; garbage ids are ignored
    expect((await request(app).post('/api/notifications/mark-unread').set(auth('org_admin')).send({ ids: ra.body.ids })).body.updated).toBe(0);
    expect((await request(app).post('/api/notifications/mark-unread').set(auth('infrastructure_manager')).send({ ids: [...ra.body.ids, 'x', { $ne: 1 }] })).body.updated).toBe(1);
    expect((await request(app).get('/api/notifications/unread-count').set(auth('infrastructure_manager'))).body.count).toBe(1);
    await request(app).post('/api/notifications/read-all').set(auth('infrastructure_manager')).expect(200);
    expect((await request(app).get('/api/notifications')).status).toBe(401);
  });
  it('proposed maintenance notifies approvers; asset risk escalation notifies managers once (dedupe)', async () => {
    const a = (await request(app).post('/api/assets').set(auth('infrastructure_manager')).send({ name: 'Bridge 1', category: 'bridge', coordinates: [77.6, 12.9] })).body.asset;
    await request(app).post('/api/maintenance').set(auth('infrastructure_manager')).send({ assetId: a._id ?? a.id, title: 'Fix joint', priority: 'high' }).expect(201);
    await wait(async () => (await notes('org_admin')).body.items.some((n: any) => n.type === 'maintenance.proposed'));
    await request(app).post('/api/incidents').set(auth('infrastructure_manager')).send({ title: 'Crack', severity: 'critical', assetId: a._id ?? a.id }).expect(201);
    await wait(async () => (await notes('org_admin')).body.items.some((n: any) => n.type === 'asset.risk_escalated'));
    await request(app).post('/api/incidents').set(auth('infrastructure_manager')).send({ title: 'Crack 2', severity: 'critical', assetId: a._id ?? a.id }).expect(201);
    await new Promise((r) => setTimeout(r, 500));
    expect((await notes('org_admin')).body.items.filter((n: any) => n.type === 'asset.risk_escalated')).toHaveLength(1);
  });
});

d('socket.io', () => {
  it('rejects missing/invalid tokens and inactive users', async () => {
    await expect(connect(undefined)).rejects.toThrow('unauthorized');
    await expect(connect('garbage')).rejects.toThrow('unauthorized');
    const { User } = await import('../src/models/User.js'); await User.updateOne({ _id: ids.viewer }, { isActive: false });
    await expect(connect(tokens.viewer)).rejects.toThrow('unauthorized');
  });
  it('broadcasts live events to everyone but delivers notifications only to targeted users', async () => {
    const mgr = await connect(tokens.infrastructure_manager); const viewer = await connect(tokens.viewer);
    const live: Record<string, any[]> = { mgr: [], viewer: [] }; const note: Record<string, any[]> = { mgr: [], viewer: [] };
    mgr.on('live:event', (e) => live.mgr.push(e)); viewer.on('live:event', (e) => live.viewer.push(e));
    mgr.on('notification:new', (e) => note.mgr.push(e)); viewer.on('notification:new', (e) => note.viewer.push(e));
    await critical('Flooded underpass');
    await wait(async () => note.mgr.length === 1 && live.mgr.length >= 1 && live.viewer.length >= 1);
    expect(note.mgr[0].title).toContain('Flooded underpass'); expect(note.viewer).toHaveLength(0);
  });
});

d('background detection jobs (BullMQ)', () => {
  const upload = (buf = MP4, name = 'v.mp4') => request(app).post('/api/detections').set(auth('field_inspector')).attach('file', buf, name);
  it('video is queued (202), processed by a worker, completed, and the owner is notified', async () => {
    const r = await upload(); expect(r.status).toBe(202); expect(r.body.detection.status).toBe('queued');
    const id = r.body.detection._id;
    const done = await wait(async () => { const x = (await request(app).get(`/api/detections/${id}`).set(auth('field_inspector'))).body.detection; return x.status === 'completed' ? x : false; });
    expect(done.frames).toHaveLength(1); expect(done.modelVersion).toBe('abc123def456'); expect(done.frames[0].detections[0].label).toBe('pothole');
    const n = await wait(async () => (await notes('field_inspector')).body.items.find((x: any) => x.type === 'detection.completed'));
    expect(n.data.detectionId).toBe(id);
  });
  it('refuses to queue when the model is not ready (503, nothing stored)', async () => {
    stubMode = 'not_ready'; const r = await upload();
    expect(r.status).toBe(503); expect(r.body.error.code).toBe('MODEL_NOT_READY');
    const { Detection } = await import('../src/models/Detection.js'); expect(await Detection.countDocuments()).toBe(0);
  });
  it('a permanent worker failure marks the job failed with the real error, notifies, and does not retry', async () => {
    const r = await upload(); stubMode = 'not_ready';   // model goes away after queueing
    const id = r.body.detection._id;
    const f = await wait(async () => { const x = (await request(app).get(`/api/detections/${id}`).set(auth('field_inspector'))).body.detection; return x.status === 'failed' ? x : false; });
    expect(f.errorCode).toBe('MODEL_NOT_READY'); expect(f.error).toBeTruthy(); expect(f.attempts).toBe(1); expect(f.frames ?? []).toHaveLength(0);
    await wait(async () => (await notes('field_inspector')).body.items.some((x: any) => x.type === 'detection.failed'));
  });
  it('images stay synchronous unless ?async=true', async () => {
    const r = await request(app).post('/api/detections?async=true').set(auth('field_inspector')).attach('file', JPEG, 'a.jpg');
    expect(r.status).toBe(202);
  });
});

d('live status', () => {
  it('reports redis, queue mode and counters', async () => {
    const s = (await request(app).get('/api/live/status').set(auth('viewer'))).body;
    expect(s.redis).toBe('up'); expect(s.queues.mode).toBe('bullmq'); expect(s.queues.stats.detect).toBeDefined(); expect(s.realtime.transport).toBe('socket.io');
    expect((await request(app).get('/api/health/ready')).body.dependencies.redis).toBe('up');
  });
  it('reports inline mode honestly when Redis is not configured', async () => {
    const { env } = await import('../src/config/env.js'); const saved = (env as any).REDIS_URL; (env as any).REDIS_URL = undefined;
    try { const s = (await request(app).get('/api/live/status').set(auth('viewer'))).body; expect(s.redis).toBe('not_configured'); expect(s.queues.mode).toBe('inline'); }
    finally { (env as any).REDIS_URL = saved; }
  });
});
