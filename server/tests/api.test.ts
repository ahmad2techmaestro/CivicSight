import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';

let app: any; let mongod: MongoMemoryServer;
const pw = 'StrongPass123';

beforeAll(async () => {
  // Use TEST_MONGODB_URI (any MongoDB-compatible server) if provided, otherwise an in-memory mongod.
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_test_${Date.now()}` });
  else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  const { createApp } = await import('../src/app.js');
  app = createApp();
});
afterAll(async () => { await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); });
beforeEach(async () => { await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({}))); });

const register = (email: string) => request(app).post('/api/auth/register').send({ name: 'Test User', email, password: pw });
async function makeUser(email: string, role: string) {
  const { User } = await import('../src/models/User.js');
  await User.create({ name: 'Seeded', email, role, passwordHash: await bcrypt.hash(pw, 4) });
  return request(app).post('/api/auth/login').send({ email, password: pw });
}

describe('auth', () => {
  it('registers as viewer even if a role is supplied', async () => {
    const r = await request(app).post('/api/auth/register').send({ name: 'Eve', email: 'eve@x.io', password: pw, role: 'super_admin' });
    expect(r.status).toBe(201);
    expect(r.body.user.role).toBe('viewer');
    expect(r.headers['set-cookie'][0]).toMatch(/HttpOnly/);
  });
  it('rejects weak passwords and duplicate emails', async () => {
    expect((await request(app).post('/api/auth/register').send({ name: 'A B', email: 'a@x.io', password: 'short' })).status).toBe(400);
    await register('dup@x.io');
    expect((await register('dup@x.io')).status).toBe(409);
  });
  it('logs in, serves /me, and rejects bad credentials', async () => {
    await register('a@x.io');
    const ok = await request(app).post('/api/auth/login').send({ email: 'a@x.io', password: pw });
    expect(ok.status).toBe(200);
    const me = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${ok.body.accessToken}`);
    expect(me.body.user.email).toBe('a@x.io');
    expect((await request(app).post('/api/auth/login').send({ email: 'a@x.io', password: 'WrongPass123' })).status).toBe(401);
    expect((await request(app).get('/api/auth/me')).status).toBe(401);
  });
  it('locks the account after repeated failures', async () => {
    await register('l@x.io');
    for (let i = 0; i < 5; i++) await request(app).post('/api/auth/login').send({ email: 'l@x.io', password: 'WrongPass123' });
    expect((await request(app).post('/api/auth/login').send({ email: 'l@x.io', password: pw })).status).toBe(423);
  });
  it('rotates refresh tokens and revokes the family on reuse', async () => {
    const reg = await register('r@x.io');
    const c1 = reg.headers['set-cookie'][0].split(';')[0];
    const r1 = await request(app).post('/api/auth/refresh').set('Cookie', c1);
    expect(r1.status).toBe(200);
    const c2 = r1.headers['set-cookie'][0].split(';')[0];
    expect(c2).not.toBe(c1);
    // replay the old token -> reuse detected
    expect((await request(app).post('/api/auth/refresh').set('Cookie', c1)).status).toBe(401);
    // the newest token in the family is now revoked too
    expect((await request(app).post('/api/auth/refresh').set('Cookie', c2)).status).toBe(401);
  });
  it('logout revokes the session', async () => {
    const reg = await register('o@x.io');
    const c = reg.headers['set-cookie'][0].split(';')[0];
    await request(app).post('/api/auth/logout').set('Cookie', c);
    expect((await request(app).post('/api/auth/refresh').set('Cookie', c)).status).toBe(401);
  });
});

describe('rbac + users', () => {
  it('viewers cannot list users; org admins can', async () => {
    const v = await makeUser('v@x.io', 'viewer');
    expect((await request(app).get('/api/users').set('Authorization', `Bearer ${v.body.accessToken}`)).status).toBe(403);
    const a = await makeUser('a@x.io', 'org_admin');
    expect((await request(app).get('/api/users').set('Authorization', `Bearer ${a.body.accessToken}`)).status).toBe(200);
  });
  it('prevents privilege escalation and self-modification', async () => {
    const admin = await makeUser('admin@x.io', 'org_admin');
    const viewer = await makeUser('v2@x.io', 'viewer');
    const { User } = await import('../src/models/User.js');
    const vid = (await User.findOne({ email: 'v2@x.io' }))!.id;
    const aid = (await User.findOne({ email: 'admin@x.io' }))!.id;
    const h = { Authorization: `Bearer ${admin.body.accessToken}` };
    expect((await request(app).patch(`/api/users/${vid}`).set(h).send({ role: 'super_admin' })).status).toBe(403);
    expect((await request(app).patch(`/api/users/${vid}`).set(h).send({ role: 'org_admin' })).status).toBe(403);
    expect((await request(app).patch(`/api/users/${aid}`).set(h).send({ role: 'viewer' })).status).toBe(403);
    expect((await request(app).patch(`/api/users/${vid}`).set(h).send({ role: 'field_inspector' })).status).toBe(200);
    void viewer;
  });
  it('deactivating a user kills their access immediately', async () => {
    const admin = await makeUser('adm@x.io', 'org_admin');
    const v = await makeUser('vv@x.io', 'viewer');
    const { User } = await import('../src/models/User.js');
    const vid = (await User.findOne({ email: 'vv@x.io' }))!.id;
    await request(app).patch(`/api/users/${vid}`).set('Authorization', `Bearer ${admin.body.accessToken}`).send({ isActive: false });
    expect((await request(app).get('/api/auth/me').set('Authorization', `Bearer ${v.body.accessToken}`)).status).toBe(401);
  });
});

describe('dashboard', () => {
  it('returns honest empty state with no data', async () => {
    const v = await makeUser('d@x.io', 'viewer');
    const r = await request(app).get('/api/dashboard/summary').set('Authorization', `Bearer ${v.body.accessToken}`);
    expect(r.status).toBe(200);
    expect(r.body.assets.total).toBe(0);
    expect(r.body.assets.averageHealthScore).toBeNull();
    expect(r.body.detections).toMatchObject({ status: 'ai_service_not_configured', total: 0 });
    expect(r.body.recentActivity).toBeNull(); // viewer lacks audit:read
    expect(r.body.containsDemoData).toBe(false);
  });
  it('aggregates real documents and flags demo data', async () => {
    const { Asset } = await import('../src/models/Asset.js');
    const { Incident } = await import('../src/models/Incident.js');
    const a = await Asset.create({ assetId: 'T-1', name: 'Road', category: 'road', location: { type: 'Point', coordinates: [77, 12] }, healthScore: 40, riskLevel: 'high', isDemo: true });
    await Asset.create({ assetId: 'T-2', name: 'Bridge', category: 'bridge', location: { type: 'Point', coordinates: [77, 12] }, healthScore: 80, riskLevel: 'low' });
    await Incident.create({ title: 'Crack', asset: a._id, severity: 'critical', status: 'open' });
    await Incident.create({ title: 'Done', asset: a._id, severity: 'critical', status: 'resolved' });
    const adm = await makeUser('da@x.io', 'org_admin');
    const r = await request(app).get('/api/dashboard/summary').set('Authorization', `Bearer ${adm.body.accessToken}`);
    expect(r.body.assets.total).toBe(2);
    expect(r.body.assets.averageHealthScore).toBe(60);
    expect(r.body.assets.byCategory).toEqual({ road: 1, bridge: 1 });
    expect(r.body.incidents.active).toBe(1);
    expect(r.body.incidents.critical).toBe(1);
    expect(r.body.containsDemoData).toBe(true);
    expect(Array.isArray(r.body.recentActivity)).toBe(true);
  });
  it('rejects invalid asset coordinates at the DB layer', async () => {
    const { Asset } = await import('../src/models/Asset.js');
    await expect(Asset.create({ assetId: 'B', name: 'x', category: 'road', location: { type: 'Point', coordinates: [200, 100] } })).rejects.toThrow();
  });
});

describe('health', () => {
  it('reports dependency status truthfully', async () => {
    const r = await request(app).get('/api/health/ready');
    expect(r.status).toBe(200);
    expect(r.body.dependencies.aiService).toBe('not_configured');
  });
});
