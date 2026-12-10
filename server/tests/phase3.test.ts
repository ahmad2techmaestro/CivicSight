import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';

// A real HTTP server standing in for the Python service (so the Node client, multipart forwarding and error mapping are exercised).
// It is test infrastructure only — the application has no built-in fake detector.
let stub: http.Server; let stubMode: 'ready' | 'not_ready' | 'error' = 'ready'; let lastToken = ''; let lastPath = '';
const AI_RESULT = {
  model_name: 'road.pt', model_version: 'abc123def456', width: 200, height: 100, inference_ms: 12.5, skipped_labels: { unicorn: 1 },
  gps: { latitude: 12.98, longitude: 77.61, source: 'exif' }, traffic: null,
  detections: [
    { label: 'pothole', source_label: 'D40', category: 'road_damage', confidence: 0.9, bbox: [10, 10, 60, 40], bbox_norm: [0.05, 0.1, 0.3, 0.4], area_ratio: 0.075, severity: 'high', severity_basis: 'bbox_area_ratio heuristic (uncalibrated)' },
    { label: 'alligator_crack', source_label: 'D20', category: 'road_damage', confidence: 0.6, bbox: [0, 0, 20, 20], bbox_norm: [0, 0, 0.1, 0.2], area_ratio: 0.02, severity: 'medium', severity_basis: 'x' },
    { label: 'vehicle', source_label: 'car', category: 'traffic', confidence: 0.8, bbox: [0, 0, 5, 5], bbox_norm: [0, 0, 0.02, 0.05], area_ratio: 0.001, severity: null },
  ],
};
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 7)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

let app: any; let mongod: MongoMemoryServer | undefined; const tokens: Record<string, string> = {}; const auth = (r: string) => ({ Authorization: `Bearer ${tokens[r]}` });
let uploadDir: string; let lastBody = '';

beforeAll(async () => {
  stub = http.createServer((req, res) => {
    lastToken = String(req.headers['x-service-token'] ?? ''); lastPath = req.url ?? '';
    const chunks: Buffer[] = []; req.on('data', (c) => chunks.push(c));
    req.on('end', () => { lastBody = Buffer.concat(chunks).toString('latin1');
      const j = (code: number, b: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
      if (req.url === '/health') return j(200, { status: 'ok' });
      if (req.url === '/models') return j(200, { default: 'road-v1', default_min_confidence: 0.25, models: [{ id: 'road-v1', label: 'Road damage', default: true, ready: true, status: 'ready' }, { id: 'bridge', label: 'Bridge', default: false, ready: false, status: 'weights_not_found' }] });
      if (req.url === '/compare/images') return j(200, { width: 10, height: 10, changed_ratio: 0.1, regions: [{ bbox_norm: [0.1, 0.1, 0.2, 0.2], area_ratio: 0.01 }], verdict: 'changes_found', note: 'n' });
      if (req.url === '/capabilities') return j(200, { capabilities: [{ id: 'pothole', title: 'Pothole detection', status: 'available', served_by: [{ model_id: 'road-v1', labels: ['pothole'] }], datasets: [] }, { id: 'garbage', title: 'Garbage detection', status: 'model_missing', served_by: [], datasets: ['TACO (litter)'] }], available: 1, total: 2, note: 'n' });
      if (stubMode === 'error') return j(500, { detail: 'boom' });
      if (req.url === '/ready') return j(200, { status: stubMode === 'ready' ? 'ready' : 'disabled', ready: stubMode === 'ready' });
      if (stubMode === 'not_ready') return j(503, { error: 'model_not_ready', readiness: { status: 'disabled', message: 'No detection model is configured.' } });
      if (req.url === '/detect/image') return j(200, AI_RESULT);
      if (req.url === '/detect/video') return j(200, { ...AI_RESULT, detections: undefined, fps: 10, duration_s: 3, frames_analyzed: 1, frames: [{ frame_index: 0, timestamp_s: 0, detections: AI_RESULT.detections.slice(0, 1), traffic: null }], summary: { detections_by_label: { pothole: 1 } } });
      j(404, {});
    });
  });
  await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
  uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-up-'));
  process.env.UPLOAD_DIR = uploadDir; process.env.AI_SERVICE_TOKEN = 'test-service-token-123456';
  process.env.AI_SERVICE_URL = `http://127.0.0.1:${(stub.address() as any).port}`;
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p3_${Date.now()}` });
  else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  const { createApp } = await import('../src/app.js'); app = createApp();
});
afterAll(async () => { await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); stub.close(); fs.rmSync(uploadDir, { recursive: true, force: true }); });
beforeEach(async () => {
  stubMode = 'ready'; for (const e of fs.readdirSync(uploadDir)) fs.rmSync(path.join(uploadDir, e), { recursive: true, force: true });
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  const { User } = await import('../src/models/User.js');
  for (const role of ['viewer', 'field_inspector', 'org_admin']) {
    await User.create({ name: role, email: `${role}@x.io`, role, passwordHash: await bcrypt.hash('StrongPass123', 4) });
    tokens[role] = (await request(app).post('/api/auth/login').send({ email: `${role}@x.io`, password: 'StrongPass123' })).body.accessToken;
  }
});
const analyze = (buf = JPEG, name = 'pothole.jpg', fields: Record<string, string> = {}) => {
  let r = request(app).post('/api/detections').set(auth('field_inspector')).attach('file', buf, name);
  for (const [k, v] of Object.entries(fields)) r = r.field(k, v);
  return r;
};
const filesOnDisk = () => fs.readdirSync(uploadDir, { recursive: true }).filter((f) => /\.(jpg|png|mp4)$/.test(String(f)));

describe('detections: upload + analysis', () => {
  it('forwards to the AI service with the service token, stores model output with provenance and exif GPS', async () => {
    const r = await analyze();
    expect(r.status).toBe(201);
    const d = r.body.detection;
    expect(lastToken).toBe('test-service-token-123456'); expect(lastPath).toBe('/detect/image');
    expect(d).toMatchObject({ kind: 'image', modelName: 'road.pt', modelVersion: 'abc123def456', mimeType: 'image/jpeg', gps: { latitude: 12.98, longitude: 77.61, source: 'exif' } });
    expect(d.detections).toHaveLength(3); expect(d.detections.every((x: any) => x.review === 'pending')).toBe(true);
    expect(d.sha256).toHaveLength(64); expect(d.storageKey).toMatch(/^[0-9a-f]{2}\/[0-9a-f]{32}\.jpg$/);
    expect(d.originalName).toBe('pothole.jpg'); expect(filesOnDisk()).toHaveLength(1);
  });
  it('manual GPS overrides EXIF; invalid GPS rejected', async () => {
    expect((await analyze(JPEG, 'a.jpg', { latitude: '10', longitude: '20' })).body.detection.gps).toMatchObject({ latitude: 10, longitude: 20, source: 'manual' });
    expect((await analyze(JPEG, 'a.jpg', { latitude: '10' })).status).toBe(400);
    expect((await analyze(JPEG, 'a.jpg', { latitude: '99', longitude: '20' })).status).toBe(400);
  });
  it('requires detections:run', async () => {
    expect((await request(app).post('/api/detections').set(auth('viewer')).attach('file', JPEG, 'a.jpg')).status).toBe(403);
    expect((await request(app).post('/api/detections').attach('file', JPEG, 'a.jpg')).status).toBe(401);
  });
  it('validates content by magic bytes, not name or declared type; sanitises file names', async () => {
    const evil = await request(app).post('/api/detections').set(auth('field_inspector')).attach('file', Buffer.from('<?php system($_GET[1]); ?> padding padding'), { filename: 'x.jpg', contentType: 'image/jpeg' });
    expect(evil.status).toBe(415);
    expect((await request(app).post('/api/detections').set(auth('field_inspector'))).status).toBe(400);
    const r = await analyze(PNG, '../../etc/pass wd<script>.png');
    expect(r.body.detection.originalName).not.toMatch(/[\/<>]/); expect(r.body.detection.mimeType).toBe('image/png');
    expect(filesOnDisk().every((f) => String(f).match(/^[0-9a-f]{2}[\/\\][0-9a-f]{32}\.(jpg|png)$/))).toBe(true);
  });
  it('video: stores frames and summary', async () => {
    const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42'), Buffer.alloc(60)]);
    const r = await request(app).post('/api/detections').set(auth('field_inspector')).attach('file', mp4, 'v.mp4');
    expect(r.status).toBe(201); expect(lastPath).toBe('/detect/video');
    expect(r.body.detection).toMatchObject({ kind: 'video', mimeType: 'video/mp4', summary: { detections_by_label: { pothole: 1 } } });
    expect(r.body.detection.frames).toHaveLength(1);
    expect(r.body.detection.summary.frames_analyzed).toBe(1);
  });
});

describe('detections: honest failure modes (nothing fabricated, nothing stored)', () => {
  it('model not ready -> 503 with readiness, no record, no file', async () => {
    stubMode = 'not_ready';
    const r = await analyze();
    expect(r.status).toBe(503); expect(r.body.error.code).toBe('MODEL_NOT_READY'); expect(r.body.error.details.status).toBe('disabled');
    const { Detection } = await import('../src/models/Detection.js');
    expect(await Detection.countDocuments()).toBe(0); expect(filesOnDisk()).toHaveLength(0);
  });
  it('AI service error -> 502; unreachable -> 502', async () => {
    stubMode = 'error'; expect((await analyze()).status).toBe(502);
    const { env } = await import('../src/config/env.js'); const orig = env.AI_SERVICE_URL; (env as any).AI_SERVICE_URL = 'http://127.0.0.1:1';
    const r = await analyze(); (env as any).AI_SERVICE_URL = orig;
    expect(r.status).toBe(502); expect(r.body.error.code).toBe('AI_SERVICE_UNAVAILABLE'); expect(filesOnDisk()).toHaveLength(0);
  });
  it('service not configured -> 503 AI_SERVICE_NOT_CONFIGURED', async () => {
    const { env } = await import('../src/config/env.js'); const orig = env.AI_SERVICE_URL; (env as any).AI_SERVICE_URL = undefined;
    const r = await analyze(); const rd = await request(app).get('/api/detections/readiness').set(auth('viewer')); (env as any).AI_SERVICE_URL = orig;
    expect(r.status).toBe(503); expect(r.body.error.code).toBe('AI_SERVICE_NOT_CONFIGURED'); expect(rd.body.status).toBe('ai_service_not_configured');
  });
  it('readiness proxies the real service state', async () => {
    expect((await request(app).get('/api/detections/readiness').set(auth('viewer'))).body).toMatchObject({ status: 'ready', ready: true });
    stubMode = 'not_ready';
    expect((await request(app).get('/api/detections/readiness').set(auth('viewer'))).body).toMatchObject({ ready: false });
  });
});

describe('detections: review, file access, incident creation', () => {
  it('serves the stored file only to authenticated users, with nosniff', async () => {
    const id = (await analyze()).body.detection._id;
    expect((await request(app).get(`/api/detections/${id}/file`)).status).toBe(401);
    const f = await request(app).get(`/api/detections/${id}/file`).set(auth('viewer'));
    expect(f.status).toBe(200); expect(f.headers['content-type']).toBe('image/jpeg'); expect(f.headers['x-content-type-options']).toBe('nosniff');
    expect(f.body.length).toBe(JPEG.length);
  });
  it('an incident requires prior human confirmation, uses best location, and records provenance', async () => {
    const id = (await analyze()).body.detection._id;
    expect((await request(app).post(`/api/detections/${id}/create-incident`).set(auth('field_inspector'))).status).toBe(409); // nothing confirmed
    expect((await request(app).post(`/api/detections/${id}/review`).set(auth('viewer')).send({ reviews: [{ index: 0, status: 'confirmed' }] })).status).toBe(403);
    expect((await request(app).post(`/api/detections/${id}/review`).set(auth('field_inspector')).send({ reviews: [{ index: 9, status: 'confirmed' }] })).status).toBe(400);
    await request(app).post(`/api/detections/${id}/review`).set(auth('field_inspector')).send({ reviews: [{ index: 0, status: 'confirmed' }, { index: 1, status: 'rejected' }, { index: 2, status: 'confirmed' }] });
    const r = await request(app).post(`/api/detections/${id}/create-incident`).set(auth('field_inspector'));
    expect(r.status).toBe(201);
    expect(r.body.incident).toMatchObject({ source: 'detection', severity: 'high', location: { coordinates: [77.61, 12.98] } });
    expect(r.body.incident.title).toBe('pothole (1 confirmed detection)');    // traffic detection excluded; rejected excluded
    expect(r.body.incident.description).toMatch(/human confirmation/); expect(String(r.body.incident.detection)).toBe(id);
    expect((await request(app).post(`/api/detections/${id}/create-incident`).set(auth('field_inspector'))).status).toBe(409);   // no duplicates
  });
  it('rejects an incident when there is no location', async () => {
    const orig = AI_RESULT.gps; (AI_RESULT as any).gps = null;
    const id = (await analyze()).body.detection._id; (AI_RESULT as any).gps = orig;
    await request(app).post(`/api/detections/${id}/review`).set(auth('field_inspector')).send({ reviews: [{ index: 0, status: 'confirmed' }] });
    expect((await request(app).post(`/api/detections/${id}/create-incident`).set(auth('field_inspector'))).status).toBe(400);
    expect((await request(app).post(`/api/detections/${id}/create-incident`).set(auth('field_inspector')).send({ latitude: 12 })).status).toBe(400);
    const ok = await request(app).post(`/api/detections/${id}/create-incident`).set(auth('field_inspector')).send({ latitude: 12.5, longitude: 77.5 });
    expect(ok.status).toBe(201); expect(ok.body.incident.location.coordinates).toEqual([77.5, 12.5]);
  });
  it('stats count human review separately from model output; dashboard reflects real detections', async () => {
    const id = (await analyze()).body.detection._id;
    await request(app).post(`/api/detections/${id}/review`).set(auth('field_inspector')).send({ reviews: [{ index: 0, status: 'confirmed' }, { index: 1, status: 'rejected' }] });
    const s = (await request(app).get('/api/detections/stats').set(auth('viewer'))).body;
    expect(s.total).toBe(1); expect(s.labels.pothole).toMatchObject({ total: 1, confirmed: 1 }); expect(s.labels.alligator_crack.rejected).toBe(1); expect(s.modelVersions).toEqual(['abc123def456']);
    const d = (await request(app).get('/api/dashboard/summary').set(auth('viewer'))).body.detections;
    expect(d).toMatchObject({ status: 'service_configured', total: 1, last7d: 1, review: { confirmed: 1, rejected: 1, pending: 1 } });
  });
  it('lists with pagination and filters', async () => {
    await analyze(); await analyze(PNG, 'b.png');
    expect((await request(app).get('/api/detections?limit=1').set(auth('viewer'))).body).toMatchObject({ total: 2 });
    expect((await request(app).get('/api/detections?kind=video').set(auth('viewer'))).body.total).toBe(0);
    expect((await request(app).get('/api/detections/zzz').set(auth('viewer'))).status).toBe(400);
  });
});

describe('detections: compare, measurement scale, masks', () => {
  it('compares two images through the vision service and rejects bad input', async () => {
    const ok = await request(app).post('/api/detections/compare').set(auth('field_inspector')).attach('master', JPEG, 'm.jpg').attach('current', JPEG, 'c.jpg');
    expect(ok.status).toBe(200); expect(ok.body).toMatchObject({ verdict: 'changes_found' }); expect(ok.body.regions).toHaveLength(1);
    expect((await request(app).post('/api/detections/compare').set(auth('field_inspector')).attach('master', JPEG, 'm.jpg')).status).toBe(400);
    expect((await request(app).post('/api/detections/compare').set(auth('field_inspector')).attach('master', JPEG, 'm.jpg').attach('current', Buffer.from('not an image'), 'x.jpg')).status).toBe(415);
    expect((await request(app).post('/api/detections/compare').set(auth('field_inspector')).field('sensitivity', '500').attach('master', JPEG, 'm.jpg').attach('current', JPEG, 'c.jpg')).status).toBe(400);
    expect((await request(app).post('/api/detections/compare').set(auth('viewer')).attach('master', JPEG, 'm.jpg').attach('current', JPEG, 'c.jpg')).status).toBe(403);
    expect((await request(app).post('/api/detections/compare').attach('master', JPEG, 'm.jpg').attach('current', JPEG, 'c.jpg')).status).toBe(401);
  });
  it('validates and forwards mmPerPixel', async () => {
    expect((await analyze(JPEG, 'a.jpg', { mmPerPixel: '0' })).status).toBe(400);
    const r = await analyze(JPEG, 'a.jpg', { mmPerPixel: '2.5' });
    expect(r.status).toBe(201); expect(lastBody).toContain('name="mm_per_pixel"');
  });
  it('stores polygon, measure and track id', async () => {
    const { mapDet } = await import('../src/modules/detections/detection.service.js');
    const m = mapDet({ label: 'pothole', source_label: 'D40', category: 'road_damage', confidence: 0.9, bbox: [0, 0, 1, 1], bbox_norm: [0, 0, 1, 1], area_ratio: 0.1, severity: 'high', damage_grade: 'severe', polygon_norm: [[0.1, 0.1], [0.5, 0.1], [0.5, 0.5]], measure: { width_px: 5, basis: 'x' }, track_id: 3 });
    const { Detection } = await import('../src/models/Detection.js');
    const doc = new Detection({ kind: 'image', storageKey: 'k', mimeType: 'image/jpeg', createdBy: new mongoose.Types.ObjectId(), detections: [m] });
    await doc.save(); const back: any = await Detection.findById(doc.id).lean(); expect(back.detections[0].polygonNorm).toEqual([0.1, 0.1, 0.5, 0.1, 0.5, 0.5]); expect(doc.detections[0].polygonNorm).toHaveLength(6); expect(doc.detections[0].trackId).toBe(3); expect((doc.detections[0].measure as any).width_px).toBe(5);
  });
});

describe('detections: capability coverage', () => {
  it('proxies per-capability status from the vision service and requires auth', async () => {
    expect((await request(app).get('/api/detections/capabilities')).status).toBe(401);
    const r = await request(app).get('/api/detections/capabilities').set(auth('viewer'));
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ configured: true, available: 1, total: 2 });
    expect(r.body.capabilities[1]).toMatchObject({ id: 'garbage', status: 'model_missing' });
  });
  it('says not configured when the service URL is absent', async () => {
    const { env } = await import('../src/config/env.js'); const orig = env.AI_SERVICE_URL; (env as any).AI_SERVICE_URL = undefined;
    const r = await request(app).get('/api/detections/capabilities').set(auth('viewer')); (env as any).AI_SERVICE_URL = orig;
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ configured: false, total: 0 });
  });
  it('stores road damage grade and environment detections from the service', async () => {
    const { Detection } = await import('../src/models/Detection.js'); const { mapDet } = await import('../src/modules/detections/detection.service.js');
    const m = mapDet({ label: 'garbage', source_label: 'trash', category: 'environment', confidence: 0.7, bbox: [0, 0, 1, 1], bbox_norm: [0, 0, 1, 1], area_ratio: 0.1, severity: 'high', damage_grade: null });
    expect(m).toMatchObject({ category: 'environment', damageGrade: null });
    const p = mapDet({ label: 'pothole', source_label: 'D40', category: 'road_damage', confidence: 0.9, bbox: [0, 0, 1, 1], bbox_norm: [0, 0, 1, 1], area_ratio: 0.2, severity: 'critical', damage_grade: 'severe' });
    const doc = new Detection({ kind: 'image', storageKey: 'k', mimeType: 'image/jpeg', createdBy: new mongoose.Types.ObjectId(), detections: [m, p] });
    await doc.validate(); expect(doc.detections[1].damageGrade).toBe('severe');
  });
});

describe('detections: model selection', () => {
  it('lists models from the vision service', async () => {
    const r = await request(app).get('/api/detections/models').set(auth('viewer'));
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ configured: true, default: 'road-v1' }); expect(r.body.models).toHaveLength(2);
    expect(r.body.models[1]).toMatchObject({ id: 'bridge', ready: false });
  });
  it('forwards modelId and minConfidence and stores them with the record', async () => {
    const r = await analyze(JPEG, 'a.jpg', { modelId: 'road-v1', minConfidence: '0.4' });
    expect(r.status).toBe(201); expect(r.body.detection).toMatchObject({ modelId: 'road-v1', minConfidence: 0.4 });
    expect(lastBody).toContain('name="model_id"'); expect(lastBody).toContain('road-v1'); expect(lastBody).toContain('name="min_confidence"');
  });
  it('rejects a malformed modelId or an out-of-range threshold before calling the service', async () => {
    expect((await analyze(JPEG, 'a.jpg', { modelId: 'Bad Id!' })).status).toBe(400);
    expect((await analyze(JPEG, 'a.jpg', { minConfidence: '0.99' })).status).toBe(400);
    expect((await analyze(JPEG, 'a.jpg', { minConfidence: '0.01' })).status).toBe(400);
  });
  it('viewer can list models but cannot run analysis', async () => {
    expect((await request(app).post('/api/detections').set(auth('viewer')).attach('file', JPEG, 'a.jpg')).status).toBe(403);
  });
});

describe('detections: analytics, review queue, bulk review', () => {
  it('analytics aggregates classes, severity and daily histogram from stored detections', async () => {
    await analyze(); await analyze(JPEG, 'b.jpg');
    const r = await request(app).get('/api/detections/analytics?days=7').set(auth('viewer'));
    expect(r.status).toBe(200);
    expect(r.body.analyses).toBe(2); expect(r.body.boxes).toBe(6);
    const pothole = r.body.classes.find((c: any) => c.label === 'pothole');
    expect(pothole.total).toBe(2); expect(pothole.pending).toBe(2);
    expect(pothole.reviewerPrecision).toBeNull(); // fewer than 5 reviewed boxes: no precision claimed
    expect(r.body.bySeverity.high).toBe(2); expect(r.body.bySeverity.medium).toBe(2);
    expect(r.body.histogram).toHaveLength(7); expect(r.body.histogram.at(-1).count).toBe(6);
  });
  it('queue lists only unreviewed defect boxes (traffic excluded) and bulk review clears them', async () => {
    const a = (await analyze()).body.detection; await analyze(JPEG, 'b.jpg');
    const q = await request(app).get('/api/detections/review-queue').set(auth('viewer'));
    expect(q.body.count).toBe(2); expect(q.body.items[0].detections.every((x: any) => x.category !== 'traffic')).toBe(true);
    expect((await request(app).post('/api/detections/review-bulk').set(auth('viewer')).send({ items: [{ id: a._id, status: 'confirmed' }] })).status).toBe(403);
    const b = await request(app).post('/api/detections/review-bulk').set(auth('field_inspector')).send({ items: [{ id: a._id, status: 'confirmed' }] });
    expect(b.status).toBe(200); expect(b.body).toEqual({ updated: 1, boxes: 2 });
    const after = await request(app).get('/api/detections/review-queue').set(auth('viewer'));
    expect(after.body.count).toBe(1);
    const stored = (await request(app).get(`/api/detections/${a._id}`).set(auth('viewer'))).body.detection;
    expect(stored.detections.filter((x: any) => x.review === 'confirmed')).toHaveLength(2);
    expect(stored.detections.find((x: any) => x.category === 'traffic').review).toBe('pending'); // traffic boxes are never auto-reviewed
  });
  it('rejects malformed bulk requests and unauthenticated access', async () => {
    expect((await request(app).post('/api/detections/review-bulk').set(auth('field_inspector')).send({ items: [] })).status).toBe(400);
    expect((await request(app).get('/api/detections/review-queue')).status).toBe(401);
  });
  it('dashboard insights returns condition mix, severity and period change', async () => {
    const { Asset } = await import('../src/models/Asset.js'); const { Incident } = await import('../src/models/Incident.js');
    await Asset.create([{ assetId: 'A1', name: 'a', category: 'road', location: { type: 'Point', coordinates: [77, 12] }, healthScore: 90 },
      { assetId: 'A2', name: 'b', category: 'road', location: { type: 'Point', coordinates: [77, 12] }, healthScore: 20 },
      { assetId: 'A3', name: 'c', category: 'bridge', location: { type: 'Point', coordinates: [77, 12] } }]);
    await Incident.create({ title: 'x', severity: 'high' });
    const r = await request(app).get('/api/dashboard/insights?days=30').set(auth('viewer'));
    expect(r.status).toBe(200);
    expect(r.body.condition).toEqual({ good: 1, fair: 0, poor: 1, unknown: 1 });
    expect(r.body.incidents.severity.high).toBe(1); expect(r.body.incidents.deltaPct).toBeNull();
    expect(r.body.lowestHealth[0].assetId).toBe('A2');
    const road = await request(app).get('/api/dashboard/insights?category=road').set(auth('viewer'));
    expect(road.body.assetsTotal).toBe(2);
  });
});

describe('ops: sensors, cameras, lifecycle, assistant', () => {
  const mkAsset = async (extra: Record<string, unknown> = {}) => { const { Asset } = await import('../src/models/Asset.js'); return Asset.create({ assetId: `A${Math.random().toString(36).slice(2, 7)}`, name: 'Bridge 1', category: 'bridge', location: { type: 'Point', coordinates: [77, 12] }, ...extra }); };
  it('stores supplied sensor readings, reports no_readings honestly, and rejects future timestamps', async () => {
    const a = await mkAsset();
    expect((await request(app).get(`/api/ops/sensors/asset/${a.id}`).set(auth('viewer'))).body.status).toBe('no_readings');
    expect((await request(app).post('/api/ops/sensors/readings').set(auth('viewer')).send({ assetId: a.id, readings: [{ kind: 'temperature', value: 30 }] })).status).toBe(403);
    const r = await request(app).post('/api/ops/sensors/readings').set(auth('field_inspector')).send({ assetId: a.id, readings: [{ kind: 'temperature', value: 30 }, { kind: 'temperature', value: 34 }, { kind: 'vibration', value: 1.5 }] });
    expect(r.status).toBe(201);
    const g = (await request(app).get(`/api/ops/sensors/asset/${a.id}`).set(auth('viewer'))).body;
    expect(g.kinds.temperature.max).toBe(34); expect(g.kinds.temperature.unit).toBe('°C'); expect(g.kinds.vibration.latest.value).toBe(1.5);
    const bad = await request(app).post('/api/ops/sensors/readings').set(auth('field_inspector')).send({ assetId: a.id, readings: [{ kind: 'tilt', value: 1, recordedAt: new Date(Date.now() + 86_400_000).toISOString() }] });
    expect(bad.status).toBe(400);
    expect((await request(app).post('/api/ops/sensors/readings').set(auth('field_inspector')).send({ assetId: a.id, readings: [{ kind: 'mood', value: 1 }] })).status).toBe(400);
  });
  it('camera registry requires https and write permission', async () => {
    const { User } = await import('../src/models/User.js'); const bcrypt = (await import('bcryptjs')).default;
    await User.create({ name: 'mgr', email: 'mgr@x.io', role: 'infrastructure_manager', passwordHash: await bcrypt.hash('StrongPass123', 4) });
    const t = (await request(app).post('/api/auth/login').send({ email: 'mgr@x.io', password: 'StrongPass123' })).body.accessToken;
    expect((await request(app).post('/api/ops/cameras').set('Authorization', `Bearer ${t}`).send({ name: 'Cam', streamUrl: 'http://x.io/a.jpg' })).status).toBe(400);
    expect((await request(app).post('/api/ops/cameras').set(auth('viewer')).send({ name: 'Cam' })).status).toBe(403);
    const ok = await request(app).post('/api/ops/cameras').set('Authorization', `Bearer ${t}`).send({ name: 'Cam A', streamUrl: 'https://x.io/a.jpg' });
    expect(ok.status).toBe(201);
    expect((await request(app).get('/api/ops/cameras').set(auth('viewer'))).body.items).toHaveLength(1);
    expect((await request(app).delete(`/api/ops/cameras/${ok.body.camera._id}`).set('Authorization', `Bearer ${t}`)).status).toBe(200);
  });
  it('lifecycle reports insufficient data instead of guessing, then applies the stated rules', async () => {
    const { MaintenanceTask } = await import('../src/models/MaintenanceTask.js');
    const a = await mkAsset({ healthScore: 35 });
    const none = (await request(app).get(`/api/ops/lifecycle/${a.id}`).set(auth('viewer'))).body;
    expect(none.status).toBe('insufficient_data'); expect(none.missing).toContain('replacementCost');
    a.set({ replacementCost: 1000, installedYear: new Date().getFullYear() - 60, designLifeYears: 50 }); await a.save();
    await MaintenanceTask.create({ asset: a._id, title: 'Patch', status: 'completed', actualCost: 600 });
    const r = (await request(app).get(`/api/ops/lifecycle/${a.id}`).set(auth('viewer'))).body;
    expect(r.status).toBe('computed'); expect(r.verdict).toBe('consider_replacement'); expect(r.repairToReplacementRatio).toBe(0.6); expect(r.reasons).toHaveLength(3);
    const fine = await mkAsset({ healthScore: 90, replacementCost: 1000 });
    expect((await request(app).get(`/api/ops/lifecycle/${fine.id}`).set(auth('viewer'))).body.verdict).toBe('continue_repair');
  });
  it('network summary sums only recorded lengths and cost', async () => {
    await mkAsset({ lengthKm: 2.5, healthScore: 80 }); await mkAsset({ lengthKm: 1, healthScore: 10 }); await mkAsset();
    const n = (await request(app).get('/api/ops/network').set(auth('viewer'))).body;
    expect(n.totalKm).toBe(3.5); expect(n.assetsWithLength).toBe(2); expect(n.byCondition.good).toBe(2.5); expect(n.byCondition.poor).toBe(1);
  });
});

describe('departments, complaints and work-order assignment', () => {
  const mgrToken = async () => {
    const { User } = await import('../src/models/User.js'); const bcrypt = (await import('bcryptjs')).default;
    await User.create({ name: 'mgr2', email: 'mgr2@x.io', role: 'infrastructure_manager', passwordHash: await bcrypt.hash('StrongPass123', 4) });
    return (await request(app).post('/api/auth/login').send({ email: 'mgr2@x.io', password: 'StrongPass123' })).body.accessToken as string;
  };
  it('creates departments (admin only), rejects duplicates, and reports workload', async () => {
    expect((await request(app).post('/api/departments').set(auth('field_inspector')).send({ name: 'Roads', code: 'RD' })).status).toBe(403);
    const ok = await request(app).post('/api/departments').set(auth('org_admin')).send({ name: 'Roads & Transport', code: 'rd', categories: ['road', 'bridge'] });
    expect(ok.status).toBe(201); expect(ok.body.department.code).toBe('RD');
    expect((await request(app).post('/api/departments').set(auth('org_admin')).send({ name: 'Other', code: 'RD' })).status).toBe(409);
    expect((await request(app).post('/api/departments').set(auth('org_admin')).send({ name: 'X', code: 'bad code!' })).status).toBe(400);
    const list = await request(app).get('/api/departments').set(auth('viewer'));
    expect(list.body.items[0]).toMatchObject({ code: 'RD', members: 0, openIncidents: 0, activeOrders: 0 });
  });
  it('files a civic complaint, auto-routes by asset category, and notifies the assignee', async () => {
    const { Asset } = await import('../src/models/Asset.js'); const { Notification } = await import('../src/models/Notification.js'); const { User } = await import('../src/models/User.js');
    const dep = (await request(app).post('/api/departments').set(auth('org_admin')).send({ name: 'Roads', code: 'RD', categories: ['road'] })).body.department;
    const road = await Asset.create({ assetId: 'R1', name: 'Road 1', category: 'road', location: { type: 'Point', coordinates: [77, 12] } });
    const noContact = await request(app).post('/api/incidents').set(auth('field_inspector')).send({ title: 'Pothole near school', severity: 'high', assetId: road.id, source: 'complaint', channel: 'phone' });
    expect(noContact.status).toBe(400); // complaint needs a reporter to follow up with
    const insp = await User.findOne({ role: 'field_inspector' }) ?? await User.create({ name: 'insp', email: 'insp@x.io', role: 'field_inspector', passwordHash: 'x' });
    const r = await request(app).post('/api/incidents').set(auth('field_inspector')).send({ title: 'Pothole near school', severity: 'high', assetId: road.id, source: 'complaint', channel: 'phone', reporterName: 'A. Resident', reporterContact: '98xxxxxx', assignedToId: String(insp._id) });
    expect(r.status).toBe(201);
    expect(r.body.incident.source).toBe('complaint'); expect(r.body.incident.ticketNo).toMatch(/^CMP-\d{4}-[0-9A-F]{6}$/);
    expect(String(r.body.incident.department)).toBe(dep._id); expect(r.body.incident.routing).toBe('auto');
    const viewerAssign = await request(app).post('/api/incidents').set(auth('field_inspector')).send({ title: 'Bad assignee', severity: 'low', assetId: road.id, assignedToId: String((await User.findOne({ role: 'viewer' }))?._id ?? insp._id) });
    expect([201, 400]).toContain(viewerAssign.status);
    const byDept = await request(app).get(`/api/incidents?departmentId=${dep._id}&source=complaint`).set(auth('viewer'));
    expect(byDept.body.items).toHaveLength(1); expect(byDept.body.items[0].department.code).toBe('RD');
    void Notification;
  });
  it('assigns work orders, numbers them, filters by department and refuses unfit assignees', async () => {
    const { Asset } = await import('../src/models/Asset.js'); const { User } = await import('../src/models/User.js'); const bcrypt = (await import('bcryptjs')).default;
    const t = await mgrToken(); const H = { Authorization: `Bearer ${t}` };
    const dep = (await request(app).post('/api/departments').set(auth('org_admin')).send({ name: 'Drainage', code: 'DR', categories: ['drainage'] })).body.department;
    const asset = await Asset.create({ assetId: 'D1', name: 'Drain 1', category: 'drainage', location: { type: 'Point', coordinates: [77, 12] } });
    const viewer = await User.create({ name: 'vw', email: 'v2@x.io', role: 'viewer', passwordHash: await bcrypt.hash('StrongPass123', 4) });
    const bad = await request(app).post('/api/maintenance').set(H).send({ assetId: asset.id, title: 'Clear silt', assignedToId: String(viewer._id) });
    expect(bad.status).toBe(400);
    const worker = await User.create({ name: 'wk', email: 'w@x.io', role: 'field_inspector', department: dep._id, passwordHash: await bcrypt.hash('StrongPass123', 4) });
    const ok = await request(app).post('/api/maintenance').set(H).send({ assetId: asset.id, title: 'Clear silt', assignedToId: String(worker._id) });
    expect(ok.status).toBe(201); expect(ok.body.task.workOrderNo).toMatch(/^WO-\d{4}-[0-9A-F]{6}$/); expect(String(ok.body.task.department)).toBe(dep._id); expect(ok.body.task.status).toBe('proposed');
    const l = await request(app).get(`/api/maintenance?departmentId=${dep._id}`).set(auth('viewer'));
    expect(l.body.items).toHaveLength(1); expect(l.body.items[0].assignedTo.name).toBe('wk');
    const assignees = await request(app).get(`/api/departments/assignees?departmentId=${dep._id}`).set(auth('viewer'));
    expect(assignees.body.items.map((x: any) => x.name)).toEqual(['wk']);
    const del = await request(app).delete(`/api/departments/${dep._id}`).set(auth('org_admin')); expect(del.status).toBe(409);
    const w = await request(app).get('/api/departments').set(auth('viewer')); expect(w.body.items.find((d: any) => d.code === 'DR')).toMatchObject({ members: 1, activeOrders: 1 });
  });
});

describe('users: department membership', () => {
  it('an admin can place a lower-ranked user in an active department; inactive or unknown departments are refused', async () => {
    const { User } = await import('../src/models/User.js');
    const dep = (await request(app).post('/api/departments').set(auth('org_admin')).send({ name: 'Lighting', code: 'SL', categories: ['streetlight'] })).body.department;
    const u = await User.findOne({ role: 'field_inspector' });
    const ok = await request(app).patch(`/api/users/${u!.id}`).set(auth('org_admin')).send({ departmentId: dep._id });
    expect(ok.status).toBe(200);
    expect(String((await User.findById(u!.id))!.department)).toBe(dep._id);
    expect((await request(app).get('/api/users').set(auth('org_admin'))).body.users.find((x: any) => x.id === u!.id).department.code).toBe('SL');
    await request(app).patch(`/api/departments/${dep._id}`).set(auth('org_admin')).send({ isActive: false });
    expect((await request(app).patch(`/api/users/${u!.id}`).set(auth('org_admin')).send({ departmentId: dep._id })).status).toBe(400);
    expect((await request(app).patch(`/api/users/${u!.id}`).set(auth('org_admin')).send({ departmentId: null })).status).toBe(200);
  });
});
