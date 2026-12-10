import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { pointInRing, selfIntersects, validRing, haversineM, ringToGeoJSON } from '../src/modules/geofences/geometry.js';
import { freshness } from '../src/modules/twin/twin.routes.js';

let mongod: MongoMemoryServer | undefined; let app: any; let uploadDir: string; const tokens: Record<string, string> = {};
const auth = (r: string) => ({ Authorization: `Bearer ${tokens[r]}` });
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
// A 0.02-degree square around (77.60, 12.97)
const SQUARE: [number, number][] = [[77.59, 12.96], [77.61, 12.96], [77.61, 12.98], [77.59, 12.98]];
const INSIDE = [77.6, 12.97], OUTSIDE = [77.7, 13.1];

beforeAll(async () => {
  uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-gis-')); process.env.UPLOAD_DIR = uploadDir;
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p9_${Date.now()}` });
  else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  const { createApp } = await import('../src/app.js'); app = createApp();
});
async function clearMirror() { if (!process.env.POSTGRES_URL) return; const { getPool } = await import('../src/geo/pg.js'); await getPool()?.query('TRUNCATE asset_geo, incident_geo').catch(() => {}); }
afterAll(async () => { await clearMirror(); await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); fs.rmSync(uploadDir, { recursive: true, force: true }); });
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  await clearMirror();
  const { User } = await import('../src/models/User.js');
  for (const role of ['viewer', 'field_inspector', 'infrastructure_manager', 'org_admin']) {
    await User.create({ name: role, email: `${role}@x.io`, role, passwordHash: await bcrypt.hash('StrongPass123', 4) });
    tokens[role] = (await request(app).post('/api/auth/login').send({ email: `${role}@x.io`, password: 'StrongPass123' })).body.accessToken;
  }
});
const mkAsset = async (coordinates = INSIDE, name = 'Main Street Bridge') => (await request(app).post('/api/assets').set(auth('org_admin')).send({ name, category: 'bridge', coordinates })).body.asset;
const mkFence = (over: Record<string, unknown> = {}) => request(app).post('/api/geofences').set(auth('infrastructure_manager')).send({ name: 'Old Town', coordinates: SQUARE, ...over });
const events = async () => (await import('../src/models/Geofence.js')).GeofenceEvent.find().lean();

describe('geometry', () => {
  it('point-in-polygon, area and self-intersection', () => {
    const ring = SQUARE.flat();
    expect(pointInRing(77.6, 12.97, ring)).toBe(true); expect(pointInRing(77.7, 13.1, ring)).toBe(false); expect(pointInRing(77.58, 12.97, ring)).toBe(false);
    expect(selfIntersects([0, 0, 2, 2, 2, 0, 0, 2])).toBe(true); expect(selfIntersects(ring)).toBe(false);
    expect(validRing([0, 0, 1, 1])).toMatch(/needs 3/); expect(validRing([0, 0, 1, 1, 2, 2])).toBe('zone has no area'); expect(validRing([0, 0, 1, 0, 1, 200])).toBe('coordinates out of range');
    expect(validRing([0, 0, 2, 2, 2, 0, 0, 2])).toBe('zone edges cross each other');
    expect(ringToGeoJSON(ring).coordinates[0]).toHaveLength(5);
  });
  it('haversine is close to known distances', () => {
    expect(Math.round(haversineM(0, 0, 0, 1) / 1000)).toBe(111); expect(haversineM(77.6, 12.97, 77.6, 12.97)).toBe(0);
    expect(haversineM(77.6, 12.97, 77.6009, 12.97)).toBeGreaterThan(90); expect(haversineM(77.6, 12.97, 77.6009, 12.97)).toBeLessThan(110);
  });
  it('freshness classes follow the age of the newest observation', () => {
    const now = Date.now(); const d = (days: number) => new Date(now - days * 86400_000);
    expect([freshness(null), freshness(d(5), now), freshness(d(60), now), freshness(d(200), now)]).toEqual(['never_observed', 'fresh', 'aging', 'stale']);
  });
});

describe('geofences', () => {
  it('managers create zones; others cannot; bad shapes are rejected', async () => {
    expect((await mkFence()).status).toBe(201);
    expect((await request(app).post('/api/geofences').set(auth('field_inspector')).send({ name: 'x1', coordinates: SQUARE })).status).toBe(403);
    expect((await request(app).post('/api/geofences').set(auth('infrastructure_manager')).send({ name: 'Bow', coordinates: [[0, 0], [2, 2], [2, 0], [0, 2]] })).status).toBe(400);
    expect((await request(app).post('/api/geofences').set(auth('infrastructure_manager')).send({ name: 'Two', coordinates: [[0, 0], [1, 1]] })).status).toBe(400);
    expect((await request(app).post('/api/geofences').set(auth('infrastructure_manager')).send({ name: 'Far', coordinates: [[0, 0], [1, 0], [1, 120]] })).status).toBe(400);
    expect((await request(app).post('/api/geofences').send({ name: 'x1', coordinates: SQUARE })).status).toBe(401);
  });
  it('lists GeoJSON with counts, answers point queries, patches and deletes', async () => {
    const f = (await mkFence()).body.geofence; await mkAsset(INSIDE, 'Inside'); await mkAsset(OUTSIDE, 'Outside');
    const l = await request(app).get('/api/geofences?counts=true').set(auth('viewer'));
    expect(l.body.type).toBe('FeatureCollection'); expect(l.body.features[0].properties.counts).toMatchObject({ assets: 1, openIncidents: 0 }); expect(l.body.features[0].geometry.type).toBe('Polygon');
    expect((await request(app).get(`/api/geofences/at?lng=${INSIDE[0]}&lat=${INSIDE[1]}`).set(auth('viewer'))).body.zones).toEqual([expect.objectContaining({ name: 'Old Town' })]);
    expect((await request(app).get(`/api/geofences/at?lng=${OUTSIDE[0]}&lat=${OUTSIDE[1]}`).set(auth('viewer'))).body.zones).toEqual([]);
    expect((await request(app).get('/api/geofences/at?lng=abc').set(auth('viewer'))).status).toBe(400);
    expect((await request(app).patch(`/api/geofences/${f.properties.id}`).set(auth('infrastructure_manager')).send({ active: false })).status).toBe(200);
    expect((await request(app).get('/api/geofences').set(auth('viewer'))).body.features).toHaveLength(0);
    expect((await request(app).get('/api/geofences?all=true').set(auth('viewer'))).body.features).toHaveLength(1);
    expect((await request(app).delete(`/api/geofences/${f.properties.id}`).set(auth('infrastructure_manager'))).status).toBe(204);
  });
  it('an incident recorded inside a zone creates an entry and a notification; outside, below min severity, or inactive does not', async () => {
    const fence = (await mkFence({ minSeverity: 'high' })).body.geofence;
    const inc = (coordinates: number[], severity: string) => request(app).post('/api/incidents').set(auth('field_inspector')).send({ title: 'Crack in wall', severity, coordinates });
    const hit = await inc(INSIDE, 'high'); expect(hit.status).toBe(201); expect(hit.body.zones).toEqual(['Old Town']);
    expect((await inc(INSIDE, 'low')).body.zones).toEqual([]); expect((await inc(OUTSIDE, 'critical')).body.zones).toEqual([]);
    expect(await events()).toHaveLength(1);
    let n: any; for (let i = 0; i < 20; i++) { await new Promise((r) => setTimeout(r, 250)); n = await request(app).get('/api/notifications').set(auth('infrastructure_manager')); if (JSON.stringify(n.body).includes('Old Town')) break; }
    expect(JSON.stringify(n.body)).toContain('Old Town');
    expect(JSON.stringify((await request(app).get('/api/notifications').set(auth('viewer'))).body)).not.toContain('Old Town');
    const ev = await request(app).get(`/api/geofences/${fence.properties.id}/events`).set(auth('viewer')); expect(ev.body.items).toHaveLength(1);
    await request(app).patch(`/api/geofences/${fence.properties.id}`).set(auth('infrastructure_manager')).send({ active: false });
    expect((await inc(INSIDE, 'critical')).body.zones).toEqual([]);
  });
});

describe('GPS visits and asset location history', () => {
  it('measures distance and classifies on-site, off-site and low-accuracy; never moves the asset', async () => {
    const a = await mkAsset();
    const visit = (b: Record<string, unknown>, role = 'field_inspector') => request(app).post('/api/field/visits').set(auth(role)).send({ assetId: a._id, ...b });
    const on = await visit({ lng: 77.6003, lat: 12.97, accuracyM: 8 }); expect(on.status).toBe(201); expect(on.body.visit.status).toBe('on_site'); expect(on.body.visit.distanceM).toBeLessThan(100);
    const off = await visit({ lng: 77.61, lat: 12.97, accuracyM: 8 }); expect(off.body.visit.status).toBe('off_site'); expect(off.body.visit.distanceM).toBeGreaterThan(900); expect(off.body.message).toMatch(/recorded location may be wrong/);
    const bad = await visit({ lng: 77.6, lat: 12.97, accuracyM: 400 }); expect(bad.body.visit.status).toBe('low_accuracy');
    expect((await visit({ lng: 77.6, lat: 12.97 }, 'viewer')).status).toBe(403);
    expect((await visit({ lng: 200, lat: 12.97 })).status).toBe(400);
    expect((await request(app).post('/api/field/visits').set(auth('field_inspector')).send({ assetId: new mongoose.Types.ObjectId().toString(), lng: 1, lat: 1 })).status).toBe(404);
    const list = await request(app).get(`/api/field/visits?assetId=${a._id}`).set(auth('viewer')); expect(list.body.items).toHaveLength(3);
    expect((await request(app).get(`/api/assets/${a._id}`).set(auth('viewer'))).body.asset.location.coordinates).toEqual(INSIDE);
  });
  it('a visit inside a zone raises a zone entry', async () => {
    const a = await mkAsset(); await mkFence({ triggers: ['visit'] });
    const r = await request(app).post('/api/field/visits').set(auth('field_inspector')).send({ assetId: a._id, lng: 77.6, lat: 12.97, accuracyM: 5 }); expect(r.body.zones).toEqual(['Old Town']);
  });
  it('relocation needs assets:write and a reason, and is kept in the history', async () => {
    const a = await mkAsset(); const body = { assetId: a._id, lng: 77.601, lat: 12.97, reason: 'GPS visit showed the bridge is further east' };
    expect((await request(app).post('/api/field/relocate').set(auth('field_inspector')).send(body)).status).toBe(403);
    expect((await request(app).post('/api/field/relocate').set(auth('org_admin')).send({ ...body, reason: 'no' })).status).toBe(400);
    const r = await request(app).post('/api/field/relocate').set(auth('org_admin')).send(body); expect(r.status).toBe(200); expect(r.body.movedM).toBeGreaterThan(90);
    const g = (await request(app).get(`/api/assets/${a._id}`).set(auth('viewer'))).body.asset;
    expect(g.location.coordinates).toEqual([77.601, 12.97]); expect(g.locationHistory).toHaveLength(1); expect(g.locationHistory[0]).toMatchObject({ from: INSIDE, to: [77.601, 12.97], reason: body.reason });
    expect((await request(app).post('/api/field/relocate').set(auth('org_admin')).send(body)).body.movedM).toBe(0);
    // an edit through the asset form is recorded too
    await request(app).patch(`/api/assets/${a._id}`).set(auth('org_admin')).send({ coordinates: [77.602, 12.97] });
    expect((await request(app).get(`/api/assets/${a._id}`).set(auth('viewer'))).body.asset.locationHistory).toHaveLength(2);
  });
});

describe('imagery', () => {
  const tile = (o: Record<string, unknown> = {}) => request(app).post('/api/imagery/tile-source').set(auth('infrastructure_manager')).send({ name: 'Survey 2026', attribution: '© Survey Dept', tileUrl: 'https://tiles.example.org/{z}/{x}/{y}.png', ...o });
  it('tile sources must be https with {z}/{x}/{y}, no credentials, and carry attribution', async () => {
    expect((await tile()).status).toBe(201);
    for (const tileUrl of ['http://tiles.example.org/{z}/{x}/{y}.png', 'https://tiles.example.org/tiles.png', 'https://u:p@tiles.example.org/{z}/{x}/{y}.png', 'javascript:alert(1)']) expect((await tile({ tileUrl })).status).toBe(400);
    expect((await tile({ attribution: '' })).status).toBe(400);
    expect((await request(app).post('/api/imagery/tile-source').set(auth('field_inspector')).send({ name: 'x1', attribution: 'yy', tileUrl: 'https://t.io/{z}/{x}/{y}' })).status).toBe(403);
    const l = await request(app).get('/api/imagery').set(auth('viewer')); expect(l.status).toBe(200); expect(l.body.items).toHaveLength(1); expect(l.body.note).toMatch(/No satellite provider is bundled/);
  });
  it('drone overlays: image only, corners validated, file served with the right type, deletable', async () => {
    const corners = JSON.stringify([[77.59, 12.98], [77.61, 12.98], [77.61, 12.96], [77.59, 12.96]]);
    const up = (c: string, file: Buffer = PNG, role = 'infrastructure_manager') => request(app).post('/api/imagery/overlay').set(auth(role)).field('name', 'Bridge flight').field('corners', c).attach('file', file, 'flight.png');
    const ok = await up(corners); expect(ok.status).toBe(201); expect(ok.body.imagery).toMatchObject({ kind: 'drone_overlay', hasFile: true }); expect(ok.body.imagery.storageKey).toBeUndefined();
    expect((await up(JSON.stringify([[77.59, 12.98], [77.61, 12.96], [77.61, 12.98], [77.59, 12.96]]))).status).toBe(400); // bow-tie order
    expect((await up('not json')).status).toBe(400); expect((await up(JSON.stringify([[1, 1]]))).status).toBe(400);
    expect((await up(corners, Buffer.from('<svg onload=alert(1)> padding padding'))).status).toBe(415);
    expect((await up(corners, PNG, 'field_inspector')).status).toBe(403);
    const f = await request(app).get(`/api/imagery/${ok.body.imagery._id}/file`).set(auth('viewer')); expect(f.status).toBe(200); expect(f.headers['content-type']).toBe('image/png'); expect(f.headers['x-content-type-options']).toBe('nosniff');
    expect((await request(app).get(`/api/imagery/${ok.body.imagery._id}/file`)).status).toBe(401);
    expect((await request(app).delete(`/api/imagery/${ok.body.imagery._id}`).set(auth('infrastructure_manager'))).status).toBe(204);
    expect((await request(app).get(`/api/imagery/${ok.body.imagery._id}/file`).set(auth('viewer'))).status).toBe(404);
    expect(fs.readdirSync(uploadDir, { recursive: true }).filter((x) => /\.png$/.test(String(x)))).toHaveLength(0);
  });
});

describe('digital twin: state, freshness and the change feed', () => {
  it('reports each asset with freshness, open incidents and a revision that moves when something changes', async () => {
    const a = await mkAsset(); const b = await mkAsset(OUTSIDE, 'Far Culvert');
    const s0 = (await request(app).get('/api/twin/state').set(auth('viewer'))).body;
    expect(s0.assets).toHaveLength(2); expect(s0.summary.byFreshness).toMatchObject({ never_observed: 2, fresh: 0 }); expect(s0.revision).toBeNull(); expect(s0.notes.length).toBeGreaterThan(0);
    await request(app).post(`/api/assets/${a._id}/inspections`).set(auth('field_inspector')).send({ score: 35, notes: 'cracking' });
    await request(app).post('/api/incidents').set(auth('field_inspector')).send({ title: 'Deck crack widening', severity: 'critical', assetId: a._id });
    await request(app).post('/api/ops/sensors/readings').set(auth('field_inspector')).send({ assetId: b._id, readings: [{ kind: 'tilt', value: 0.4 }] });
    const s1 = (await request(app).get('/api/twin/state').set(auth('viewer'))).body; const A = s1.assets.find((x: any) => x.id === a._id), B = s1.assets.find((x: any) => x.id === b._id);
    expect(A).toMatchObject({ freshness: 'fresh', healthScore: 35, openIncidents: 1, worstOpenSeverity: 'critical', riskLevel: 'high' }); expect(B.freshness).toBe('fresh'); expect(B.healthScore).toBeNull();
    expect(s1.summary).toMatchObject({ total: 2, openIncidents: 1 }); expect(s1.revision).toBeTruthy();
    expect((await request(app).get('/api/twin/state')).status).toBe(401);
  });
  it('records changes with their cause, supports since/asset filters, and gives a per-asset timeline', async () => {
    const a = await mkAsset();
    await request(app).post(`/api/assets/${a._id}/inspections`).set(auth('field_inspector')).send({ score: 80 });
    await request(app).post('/api/field/visits').set(auth('field_inspector')).send({ assetId: a._id, lng: 77.6, lat: 12.97, accuracyM: 5 });
    await request(app).post('/api/field/relocate').set(auth('org_admin')).send({ assetId: a._id, lng: 77.601, lat: 12.97, reason: 'Corrected from GPS visit' });
    const task = (await request(app).post('/api/maintenance').set(auth('infrastructure_manager')).send({ assetId: a._id, title: 'Seal deck joints', priority: 'medium' })).body.task;
    if (task) { await request(app).patch(`/api/maintenance/${task._id}`).set(auth('infrastructure_manager')).send({ status: 'cancelled' }); }
    const all = (await request(app).get('/api/twin/changes').set(auth('viewer'))).body.items as any[];
    const kinds = all.map((c) => c.kind); for (const k of ['health', 'visit', 'location']) expect(kinds).toContain(k);
    expect(all[0].asset).toMatchObject({ name: 'Main Street Bridge' }); expect(all.find((c) => c.kind === 'health').actor.name).toBe('field_inspector');
    const future = new Date(Date.now() + 60_000).toISOString(); expect((await request(app).get(`/api/twin/changes?since=${encodeURIComponent(future)}`).set(auth('viewer'))).body.items).toHaveLength(0);
    expect((await request(app).get('/api/twin/changes?since=garbage').set(auth('viewer'))).status).toBe(400);
    expect((await request(app).get(`/api/twin/changes?assetId=${new mongoose.Types.ObjectId()}`).set(auth('viewer'))).body.items).toHaveLength(0);
    const t = (await request(app).get(`/api/twin/asset/${a._id}`).set(auth('viewer'))).body;
    expect(t.freshness).toBe('fresh'); expect(t.visits).toHaveLength(1); expect(t.changes.length).toBeGreaterThanOrEqual(3); expect(t.asset.inspectionCount).toBe(1);
    expect((await request(app).get(`/api/twin/asset/${new mongoose.Types.ObjectId()}`).set(auth('viewer'))).status).toBe(404);
  });
  it('critical is an operator decision, shown in the twin state and never inferred', async () => {
    const a = await mkAsset(); const b = await mkAsset(OUTSIDE, 'Other');
    expect((await request(app).patch(`/api/assets/${a._id}`).set(auth('field_inspector')).send({ critical: true })).status).toBe(403);
    expect((await request(app).patch(`/api/assets/${a._id}`).set(auth('infrastructure_manager')).send({ critical: true })).status).toBe(200);
    const st = (await request(app).get('/api/twin/state').set(auth('viewer'))).body.assets;
    expect(st.find((x: any) => x.id === a._id).critical).toBe(true); expect(st.find((x: any) => x.id === b._id).critical).toBe(false);
  });
});
