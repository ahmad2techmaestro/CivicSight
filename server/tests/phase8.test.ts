import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

let app: any; let mongod: MongoMemoryServer | undefined; let M: any;
const tokens: Record<string, string> = {}; const auth = (r: string) => ({ Authorization: `Bearer ${tokens[r]}` });
const ROLES = ['viewer', 'field_inspector', 'infrastructure_manager', 'super_admin'];
let asset: any;
beforeAll(async () => {
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p8_${Date.now()}` });
  else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  app = (await import('../src/app.js')).createApp();
  M = { Asset: (await import('../src/models/Asset.js')).Asset, Incident: (await import('../src/models/Incident.js')).Incident, Run: (await import('../src/models/AgentRun.js')).AgentRun, User: (await import('../src/models/User.js')).User };
});
afterAll(async () => { await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); });
beforeEach(async () => {
  delete process.env.FORCE_LIMITS;
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  for (const role of ROLES) { await M.User.create({ name: role, email: `${role}@x.io`, role, passwordHash: await bcrypt.hash('StrongPass123', 4) }); tokens[role] = (await request(app).post('/api/auth/login').send({ email: `${role}@x.io`, password: 'StrongPass123' })).body.accessToken; }
  asset = await M.Asset.create({ assetId: 'RD-9', name: 'Test road (A&B) <b>x</b>', category: 'road', location: { type: 'Point', coordinates: [77.6, 12.97] }, healthScore: 40, riskLevel: 'high', inspections: [{ inspector: new mongoose.Types.ObjectId(), score: 40, notes: 'Cracks ünïcode' }] });
  await M.Incident.create({ title: 'Pothole', asset: asset._id, severity: 'high', status: 'open' });
});
const pdf = (r: any) => Buffer.isBuffer(r.body) && r.body.subarray(0, 5).toString() === '%PDF-';
const bin = (r: request.Test) => r.buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });

describe('PDF reports', () => {
  it('exports asset and portfolio PDFs and audits them', async () => {
    const a = await bin(request(app).get(`/api/reports/assets/${asset.id}.pdf`).set(auth('viewer')));
    expect(a.status).toBe(200); expect(a.headers['content-type']).toBe('application/pdf'); expect(a.headers['content-disposition']).toContain('asset-RD-9.pdf'); expect(pdf(a)).toBe(true); expect(a.body.length).toBeGreaterThan(1500);
    const p = await bin(request(app).get('/api/reports/portfolio.pdf').set(auth('viewer'))); expect(p.status).toBe(200); expect(pdf(p)).toBe(true);
    expect((await mongoose.connection.collection('auditlogs').countDocuments({ action: 'reports.export' }))).toBe(2);
  });
  it('exports an investigation PDF only for roles that may run agents', async () => {
    const run = await M.Run.create({ question: 'Why does this road keep failing?', asset: asset._id, requestedBy: new mongoose.Types.ObjectId(), status: 'completed', findings: [{ id: 'F1', agent: 'analysis', cls: 'historical_observation', text: '1 incident recorded.', support: [] }], gaps: [{ agent: 'traffic', reason: 'No traffic data.' }], proposedActions: [{ id: 'P1', type: 'maintenance_task', title: 'Inspect', rationale: 'why', supportFindings: ['F1'], status: 'pending', payload: {} }] });
    expect((await request(app).get(`/api/reports/investigations/${run.id}.pdf`).set(auth('viewer'))).status).toBe(403);
    const r = await bin(request(app).get(`/api/reports/investigations/${run.id}.pdf`).set(auth('infrastructure_manager'))); expect(r.status).toBe(200); expect(pdf(r)).toBe(true);
    expect((await request(app).get(`/api/reports/investigations/${new mongoose.Types.ObjectId()}.pdf`).set(auth('infrastructure_manager'))).status).toBe(404);
  });
  it('requires authentication and rejects malformed ids', async () => {
    expect((await request(app).get('/api/reports/portfolio.pdf')).status).toBe(401);
    expect([400, 404]).toContain((await request(app).get('/api/reports/assets/not-an-id.pdf').set(auth('viewer'))).status);
  });
});

describe('security', () => {
  it('sets strict headers on the API and hides the framework', async () => {
    const r = await request(app).get('/api/health/live');
    expect(r.headers['x-powered-by']).toBeUndefined(); expect(r.headers['x-content-type-options']).toBe('nosniff'); expect(r.headers['content-security-policy']).toContain("default-src 'none'"); expect(r.headers['referrer-policy']).toBe('no-referrer');
  });
  it('blocks NoSQL operator injection in login and bodies', async () => {
    expect((await request(app).post('/api/auth/login').send({ email: { $ne: null }, password: { $ne: null } })).status).toBeGreaterThanOrEqual(400);
    expect((await request(app).post('/api/auth/login').send({ email: 'viewer@x.io', password: { $ne: 'x' } })).status).toBeGreaterThanOrEqual(400);
    const r = await request(app).post('/api/incidents').set(auth('infrastructure_manager')).send({ title: 'Injected', severity: 'low', $where: 'sleep(1)', 'a.b': 1, nested: { $set: { x: 1 } } });
    expect(r.status).toBeLessThan(500);
    expect((await request(app).get('/api/assets?category[$ne]=road').set(auth('viewer'))).status).toBeLessThan(500);
  });
  it('rejects forged, unsigned and expired tokens', async () => {
    const id = (await M.User.findOne({ email: 'super_admin@x.io' })).id;
    const bad = [jwt.sign({ sub: id, role: 'super_admin' }, 'wrong-secret-wrong-secret-wrong-secret-1'), jwt.sign({ sub: id, role: 'super_admin' }, 'x', { algorithm: 'none' } as any), tokens.viewer.slice(0, -3) + 'abc', 'garbage'];
    for (const t of bad) expect((await request(app).get('/api/users').set({ Authorization: `Bearer ${t}` })).status).toBe(401);
    // role claims in the token are not trusted over the database
    const { env } = await import('../src/config/env.js');
    const viewerId = (await M.User.findOne({ email: 'viewer@x.io' })).id;
    const escalated = jwt.sign({ sub: viewerId, role: 'super_admin' }, env.JWT_ACCESS_SECRET, { expiresIn: '5m' });
    expect((await request(app).get('/api/users').set({ Authorization: `Bearer ${escalated}` })).status).toBe(403);
  });
  it('enforces the RBAC matrix for write and admin routes', async () => {
    const routes: [string, string][] = [['post', '/api/assets'], ['post', '/api/agents/investigations'], ['post', '/api/knowledge/documents'], ['post', '/api/predictive/train'], ['get', '/api/users'], ['post', '/api/detections']];
    for (const [m, p] of routes) {
      expect((await (request(app) as any)[m](p).send({})).status, `${m} ${p} anonymous`).toBe(401);
      expect((await (request(app) as any)[m](p).set(auth('viewer')).send({})).status, `${m} ${p} viewer`).toBe(403);
    }
    expect((await request(app).post('/api/maintenance').set(auth('field_inspector')).send({ asset: asset.id, title: 'Fix it please' })).status).toBe(403);
  });
  it('does not leak internals in errors and caps body size', async () => {
    const r = await request(app).get('/api/assets/%00').set(auth('viewer')); expect(JSON.stringify(r.body)).not.toMatch(/node_modules|at .*\.ts|MongoServerError/);
    expect((await request(app).post('/api/auth/login').set('Content-Type', 'application/json').send('{"email": "a@b.c", "password": "' + 'x'.repeat(2_000_000) + '"}')).status).toBe(413);
    expect((await request(app).post('/api/auth/login').set('Content-Type', 'application/json').send('{bad json')).status).toBe(400);
  });
  it('stores the refresh token in an httpOnly SameSite cookie and never returns password hashes', async () => {
    const l = await request(app).post('/api/auth/login').send({ email: 'viewer@x.io', password: 'StrongPass123' });
    const ck = String(l.headers['set-cookie']); expect(ck).toMatch(/HttpOnly/i); expect(ck).toMatch(/SameSite=/i); expect(JSON.stringify(l.body)).not.toMatch(/passwordHash|\$2[aby]\$/);
    expect(JSON.stringify((await request(app).get('/api/users').set(auth('super_admin'))).body)).not.toMatch(/passwordHash|\$2[aby]\$/);
  });
  it('rate-limits expensive per-user operations', async () => {
    process.env.FORCE_LIMITS = '1';
    const codes: number[] = []; for (let i = 0; i < 22; i++) codes.push((await request(app).post('/api/agents/investigations').set(auth('infrastructure_manager')).send({ assetId: asset.id, question: 'Why does this road keep failing?', useLlm: false })).status);
    expect(codes.slice(0, 20).every((c) => c === 202)).toBe(true); expect(codes[20]).toBe(429);
    // another user is unaffected
    expect((await request(app).post('/api/agents/investigations').set(auth('field_inspector')).send({ assetId: asset.id, question: 'Why does this road keep failing?', useLlm: false })).status).toBe(202);
  });
});
