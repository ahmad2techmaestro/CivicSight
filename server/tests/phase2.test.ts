import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { conditionFromScore, riskFromScore, effectiveRisk } from '../src/utils/health.js';

const pw = 'StrongPass123';
const hasPg = !!process.env.TEST_POSTGRES_URL;
let app: any; let mongod: MongoMemoryServer | undefined;
const tokens: Record<string, string> = {};
const auth = (r: string) => ({ Authorization: `Bearer ${tokens[r]}` });

async function reset() {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  if (hasPg) { const { getPool } = await import('../src/geo/pg.js'); await getPool()!.query('TRUNCATE asset_geo, incident_geo'); }
}
async function login(role: string) {
  const { User } = await import('../src/models/User.js');
  await User.create({ name: role, email: `${role}@x.io`, role, passwordHash: await bcrypt.hash(pw, 4) });
  tokens[role] = (await request(app).post('/api/auth/login').send({ email: `${role}@x.io`, password: pw })).body.accessToken;
}
const mkAsset = async (over: Record<string, unknown> = {}) =>
  (await request(app).post('/api/assets').set(auth('infrastructure_manager')).send({ name: 'Main St', category: 'road', coordinates: [77.6, 12.97], ...over })).body.asset;
const mkIncident = (over: Record<string, unknown> = {}) =>
  request(app).post('/api/incidents').set(auth('field_inspector')).send({ title: 'Pothole', severity: 'medium', coordinates: [77.6, 12.97], ...over });

beforeAll(async () => {
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p2_${Date.now()}` });
  else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  if (hasPg) { const { ensureGeoSchema } = await import('../src/geo/pg.js'); await ensureGeoSchema(); }
  const { createApp } = await import('../src/app.js'); app = createApp();
});
afterAll(async () => {
  await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop();
  if (hasPg) (await import('../src/geo/pg.js')).closePg();
});
beforeEach(async () => { await reset(); for (const r of ['viewer', 'field_inspector', 'infrastructure_manager']) await login(r); });

describe('health rules', () => {
  it('maps scores to condition and risk at the boundaries', () => {
    expect([100, 75, 74, 50, 49, 25, 24, 0].map(conditionFromScore)).toEqual(['good', 'good', 'fair', 'fair', 'poor', 'poor', 'critical', 'critical']);
    expect([75, 50, 25, 0].map(riskFromScore)).toEqual(['low', 'moderate', 'high', 'critical']);
    expect(effectiveRisk(90, true)).toBe('high');
    expect(effectiveRisk(10, true)).toBe('critical');
    expect(effectiveRisk(90, false)).toBe('low');
  });
});

describe('assets', () => {
  it('enforces write permission and validates input', async () => {
    const body = { name: 'Bridge A', category: 'bridge', coordinates: [77.5, 12.9] };
    expect((await request(app).post('/api/assets').set(auth('viewer')).send(body)).status).toBe(403);
    expect((await request(app).post('/api/assets').set(auth('field_inspector')).send(body)).status).toBe(403);
    expect((await request(app).post('/api/assets').set(auth('infrastructure_manager')).send({ ...body, coordinates: [200, 10] })).status).toBe(400);
    expect((await request(app).post('/api/assets').set(auth('infrastructure_manager')).send({ ...body, category: 'spaceship' })).status).toBe(400);
    const ok = await request(app).post('/api/assets').set(auth('infrastructure_manager')).send(body);
    expect(ok.status).toBe(201);
    expect(ok.body.asset.assetId).toMatch(/^BRI-/);
    expect(ok.body.asset.healthScore).toBeUndefined(); // unknown until inspected — never invented
  });
  it('rejects duplicate custom asset IDs', async () => {
    await mkAsset({ assetId: 'RD-001' });
    const r = await request(app).post('/api/assets').set(auth('infrastructure_manager')).send({ name: 'x1', category: 'road', coordinates: [1, 1], assetId: 'RD-001' });
    expect(r.status).toBe(409);
  });
  it('lists with filters, search and pagination', async () => {
    await mkAsset({ name: 'Alpha Road' }); await mkAsset({ name: 'Beta Bridge', category: 'bridge' });
    const r = await request(app).get('/api/assets?category=bridge').set(auth('viewer'));
    expect(r.body.total).toBe(1);
    expect((await request(app).get('/api/assets?q=alpha').set(auth('viewer'))).body.items[0].name).toBe('Alpha Road');
    expect((await request(app).get('/api/assets?q=.*').set(auth('viewer'))).body.total).toBe(0); // regex input is escaped
    expect((await request(app).get('/api/assets?limit=1').set(auth('viewer'))).body.items).toHaveLength(1);
  });
  it('inspection sets score, condition, risk and appends history', async () => {
    const a = await mkAsset();
    expect((await request(app).post(`/api/assets/${a._id}/inspections`).set(auth('viewer')).send({ score: 40 })).status).toBe(403);
    expect((await request(app).post(`/api/assets/${a._id}/inspections`).set(auth('field_inspector')).send({ score: 140 })).status).toBe(400);
    await request(app).post(`/api/assets/${a._id}/inspections`).set(auth('field_inspector')).send({ score: 80, notes: 'fine' });
    const r = await request(app).post(`/api/assets/${a._id}/inspections`).set(auth('field_inspector')).send({ score: 40, damageFindings: [{ type: 'alligator crack', severity: 'high' }] });
    expect(r.body.asset).toMatchObject({ healthScore: 40, condition: 'poor', riskLevel: 'high' });
    expect(r.body.asset.healthHistory.map((h: any) => h.score)).toEqual([80, 40]);
    const d = await request(app).get(`/api/assets/${a._id}`).set(auth('viewer'));
    expect(d.body.asset.inspections).toHaveLength(2);
  });
  it('blocks deleting an asset with open incidents', async () => {
    const a = await mkAsset(); await mkIncident({ assetId: a._id });
    expect((await request(app).delete(`/api/assets/${a._id}`).set(auth('infrastructure_manager'))).status).toBe(409);
  });
});

describe('incidents', () => {
  it('requires a location, defaults to the asset location, and lets a critical incident raise asset risk', async () => {
    expect((await request(app).post('/api/incidents').set(auth('field_inspector')).send({ title: 'No loc', severity: 'low' })).status).toBe(400);
    expect((await request(app).post('/api/incidents').set(auth('viewer')).send({ title: 'Nope', severity: 'low', coordinates: [1, 1] })).status).toBe(403);
    const a = await mkAsset({ coordinates: [77.61, 12.98] });
    await request(app).post(`/api/assets/${a._id}/inspections`).set(auth('field_inspector')).send({ score: 90 });
    const r = await mkIncident({ assetId: a._id, severity: 'critical', coordinates: undefined });
    expect(r.status).toBe(201);
    expect(r.body.incident.location.coordinates).toEqual([77.61, 12.98]);
    expect((await request(app).get(`/api/assets/${a._id}`).set(auth('viewer'))).body.asset.riskLevel).toBe('high');
    await request(app).patch(`/api/incidents/${r.body.incident._id}`).set(auth('field_inspector')).send({ status: 'resolved' });
    expect((await request(app).get(`/api/assets/${a._id}`).set(auth('viewer'))).body.asset.riskLevel).toBe('low');
  });
  it('enforces status transitions and stamps resolvedAt', async () => {
    const i = (await mkIncident()).body.incident;
    const bad = await request(app).patch(`/api/incidents/${i._id}`).set(auth('field_inspector')).send({ status: 'open' });
    expect(bad.status).toBe(200); // same status is a no-op
    const res = await request(app).patch(`/api/incidents/${i._id}`).set(auth('field_inspector')).send({ status: 'resolved' });
    expect(res.body.incident.resolvedAt).toBeTruthy();
    expect((await request(app).patch(`/api/incidents/${i._id}`).set(auth('field_inspector')).send({ status: 'investigating' })).status).toBe(400);
    expect((await request(app).patch(`/api/incidents/${i._id}`).set(auth('field_inspector')).send({})).status).toBe(400);
  });
  it('rejects malformed ids', async () => {
    expect((await request(app).get('/api/incidents/not-an-id').set(auth('viewer'))).status).toBe(400);
  });
});

describe('maintenance approval workflow', () => {
  it('requires a human with approve permission; proposed tasks cannot skip approval', async () => {
    const a = await mkAsset();
    const mk = await request(app).post('/api/maintenance').set(auth('infrastructure_manager')).send({ assetId: a._id, title: 'Resurface' });
    expect(mk.body.task.status).toBe('proposed');
    const id = mk.body.task._id;
    expect((await request(app).post(`/api/maintenance/${id}/approve`).set(auth('field_inspector'))).status).toBe(403);
    expect((await request(app).patch(`/api/maintenance/${id}`).set(auth('infrastructure_manager')).send({ status: 'in_progress' })).status).toBe(400);
    const ap = await request(app).post(`/api/maintenance/${id}/approve`).set(auth('infrastructure_manager'));
    expect(ap.body.task.status).toBe('approved'); expect(ap.body.task.approvedBy).toBeTruthy();
    expect((await request(app).post(`/api/maintenance/${id}/approve`).set(auth('infrastructure_manager'))).status).toBe(409);
    expect((await request(app).patch(`/api/maintenance/${id}`).set(auth('infrastructure_manager')).send({ status: 'in_progress' })).status).toBe(200);
    expect((await request(app).patch(`/api/maintenance/${id}`).set(auth('infrastructure_manager')).send({ status: 'completed' })).body.task.completedAt).toBeTruthy();
  });
});

describe.skipIf(!hasPg)('GIS (PostGIS)', () => {
  it('mirrors writes and reports sync status', async () => {
    const a = await mkAsset(); await mkIncident({ assetId: a._id });
    const s = await request(app).get('/api/gis/status').set(auth('viewer'));
    expect(s.body).toMatchObject({ postgis: 'up', mirror: { assets: 1, incidents: 1 }, inSync: true });
    await request(app).delete(`/api/incidents/${(await request(app).get('/api/incidents').set(auth('viewer'))).body.items[0]._id}`).set(auth('infrastructure_manager'));
    await request(app).delete(`/api/assets/${a._id}`).set(auth('infrastructure_manager'));
    expect((await request(app).get('/api/gis/status').set(auth('viewer'))).body.mirror).toEqual({ assets: 0, incidents: 0 });
  });
  it('filters assets by bbox, category and risk', async () => {
    await mkAsset({ name: 'In', coordinates: [77.60, 12.97] }); await mkAsset({ name: 'Out', coordinates: [78.5, 13.5], category: 'bridge' });
    const all = await request(app).get('/api/gis/assets').set(auth('viewer'));
    expect(all.body.features).toHaveLength(2);
    const box = await request(app).get('/api/gis/assets?bbox=77.5,12.9,77.7,13.0').set(auth('viewer'));
    expect(box.body.features.map((f: any) => f.properties.name)).toEqual(['In']);
    expect((await request(app).get('/api/gis/assets?category=bridge').set(auth('viewer'))).body.features).toHaveLength(1);
    expect((await request(app).get('/api/gis/assets?bbox=1,2,3').set(auth('viewer'))).status).toBe(400);
  });
  it('nearby returns true geodesic distances in order', async () => {
    await mkAsset({ name: 'Near', coordinates: [77.6000, 12.9700] }); await mkAsset({ name: 'Mid', coordinates: [77.6030, 12.9700] }); await mkAsset({ name: 'Far', coordinates: [77.70, 12.97] });
    const r = await request(app).get('/api/gis/nearby?lng=77.6&lat=12.97&radius=1000').set(auth('viewer'));
    expect(r.body.assets.map((a: any) => a.name)).toEqual(['Near', 'Mid']);
    expect(r.body.assets[0].distanceMeters).toBe(0);
    expect(r.body.assets[1].distanceMeters).toBeGreaterThan(320); expect(r.body.assets[1].distanceMeters).toBeLessThan(340); // 0.003° lon at 13°N ≈ 325 m
    expect((await request(app).get('/api/gis/nearby?lat=12').set(auth('viewer'))).status).toBe(400);
  });
  it('clusters nearby active incidents and ignores isolated/resolved ones', async () => {
    for (const dx of [0, 0.0005, 0.001]) await mkIncident({ coordinates: [77.6 + dx, 12.97], severity: dx ? 'low' : 'high' });
    await mkIncident({ coordinates: [78.2, 13.4] });
    const resolved = (await mkIncident({ coordinates: [77.6002, 12.9701] })).body.incident;
    await request(app).patch(`/api/incidents/${resolved._id}`).set(auth('field_inspector')).send({ status: 'resolved' });
    const r = await request(app).get('/api/gis/clusters?eps=200&minPoints=3').set(auth('viewer'));
    expect(r.body.features).toHaveLength(1);
    expect(r.body.features[0].properties).toMatchObject({ incidentCount: 3, maxSeverity: 'high' });
    expect(r.body.meta.note).toMatch(/not a prediction/);
  });
  it('hotspots weight by severity; historical window excludes new incidents', async () => {
    await mkIncident({ coordinates: [77.6, 12.97], severity: 'critical' }); await mkIncident({ coordinates: [77.6005, 12.9702], severity: 'low' });
    await mkIncident({ coordinates: [78.0, 13.2] });
    const r = await request(app).get('/api/gis/hotspots?cell=1000&min=2').set(auth('viewer'));
    expect(r.body.features).toHaveLength(1);
    expect(r.body.features[0].properties).toMatchObject({ incidentCount: 2, severityWeightedScore: 6 });
    const past = await request(app).get('/api/gis/incidents?to=2000-01-01').set(auth('viewer'));
    expect(past.body.features).toHaveLength(0);
    expect((await request(app).get('/api/gis/incidents?from=garbage').set(auth('viewer'))).status).toBe(400);
  });
  it('risk zones average recorded scores and skip uninspected assets', async () => {
    const a = await mkAsset({ coordinates: [77.6, 12.97] }); const b = await mkAsset({ coordinates: [77.6001, 12.9701] }); await mkAsset({ coordinates: [77.6002, 12.9702] });
    await request(app).post(`/api/assets/${a._id}/inspections`).set(auth('field_inspector')).send({ score: 20 });
    await request(app).post(`/api/assets/${b._id}/inspections`).set(auth('field_inspector')).send({ score: 60 });
    const r = await request(app).get('/api/gis/risk-zones?cell=2000').set(auth('viewer'));
    expect(r.body.features).toHaveLength(1);
    expect(r.body.features[0].properties).toMatchObject({ assetCount: 2, averageHealthScore: 40, highRiskAssets: 1 });
  });
  it('requires authentication', async () => { expect((await request(app).get('/api/gis/assets')).status).toBe(401); });
});
