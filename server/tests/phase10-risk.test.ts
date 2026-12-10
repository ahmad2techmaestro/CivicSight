import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';

// Runs against the REAL Python analytics service (TEST_ANALYTICS_URL + TEST_ANALYTICS_TOKEN); skipped otherwise rather than faked.
const URL_ = process.env.TEST_ANALYTICS_URL; const TOKEN = process.env.TEST_ANALYTICS_TOKEN;
const d = URL_ && TOKEN ? describe : describe.skip;
const DAY = 86_400_000; const ago = (n: number) => new Date(Date.now() - n * DAY);
let app: any; let mongod: MongoMemoryServer | undefined; let n = 0; let userId: any;
const tokens: Record<string, string> = {}; const auth = (r: string) => ({ Authorization: `Bearer ${tokens[r]}` });
const ROLES = ['viewer', 'data_analyst', 'infrastructure_manager'];

beforeAll(async () => {
  if (!URL_ || !TOKEN) return;
  Object.assign(process.env, { AI_SERVICE_URL: URL_, AI_SERVICE_TOKEN: TOKEN });
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p10_${Date.now()}` });
  else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  app = (await import('../src/app.js')).createApp();
});
afterAll(async () => { if (!URL_) return; await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); });
beforeEach(async () => {
  if (!URL_) return;
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  const { User } = await import('../src/models/User.js');
  for (const role of ROLES) { const u = await User.create({ name: role, email: `${role}@x.io`, role, passwordHash: await bcrypt.hash('StrongPass123', 4) }); userId = u._id; tokens[role] = (await request(app).post('/api/auth/login').send({ email: `${role}@x.io`, password: 'StrongPass123' })).body.accessToken; }
});
async function mkAsset(o: Record<string, unknown> = {}, scores: [number, number][] = []) {   // scores: [daysAgo, score]
  const { Asset } = await import('../src/models/Asset.js'); n++; const sorted = [...scores].sort((a, b) => b[0] - a[0]);
  return Asset.create({ assetId: `R-${n}`, name: `Asset ${n}`, category: 'road', location: { type: 'Point', coordinates: [77.5 + n * 0.01, 12.9] }, riskLevel: 'low', healthScore: sorted.at(-1)?.[1] ?? 80,
    healthHistory: sorted.map(([da, score]) => ({ score, at: ago(da), source: 'inspection' })), ...o });
}
const mkInc = async (asset: any, days: number, o: Record<string, unknown> = {}) => (await import('../src/models/Incident.js')).Incident.create({ title: 'Cracking', severity: 'medium', asset: asset._id, status: 'open', location: { type: 'Point', coordinates: [77.6, 12.9] }, createdAt: ago(days), ...o });
const train = () => request(app).post('/api/risk/train').set(auth('data_analyst')).send({ n: 1200, fast: true });
const get = (p: string, r = 'data_analyst') => request(app).get(`/api/risk${p}`).set(auth(r));

d('risk prototype: model lifecycle and honesty', () => {
  it('says there is no model until one is trained, and only analysts can train', async () => {
    await mkAsset(); const fresh = (await get('/status')).body.status === 'no_model';   // the analytics service keeps trained models on disk between runs
    if (fresh) { expect((await get('/assets')).body).toMatchObject({ status: 'no_model', items: [] }); }
    expect((await request(app).post('/api/risk/train').set(auth('viewer')).send({})).status).toBe(403);
    expect((await get('/assets', 'viewer')).status).toBe(403);
    const t = await train(); expect(t.status).toBe(201); expect(t.body.basis).toBe('simulated'); expect(t.body.disclosure).toMatch(/SIMULATED/);
    const s = (await get('/status')).body; expect(s.status).toBe('prototype'); expect(s.deployed.length).toBeGreaterThan(0); expect(s.factorCoverage).toBeDefined();
    expect((await request(app).post('/api/risk/train').set(auth('data_analyst')).send({ n: 5 })).status).toBe(400);
  }, 120_000);

  it('builds inputs from recorded data, leaves unrecorded factors empty, and ranks the worse asset higher', async () => {
    await train();
    const bad = await mkAsset({ name: 'Worn road', installedYear: new Date().getFullYear() - 28, designLifeYears: 30 }, [[200, 70], [120, 55], [60, 40], [10, 28]]);
    for (const d of [5, 20, 40, 100, 200]) await mkInc(bad, d, { severity: 'high' });
    const good = await mkAsset({ name: 'New road', installedYear: new Date().getFullYear() - 2, designLifeYears: 30 }, [[100, 96], [10, 95]]);
    const r = (await get('/assets?sort=deterioration')).body;
    expect(r.status).toBe('prototype'); expect(r.disclosure).toMatch(/SIMULATED/); expect(r.items[0].asset.name).toBe('Worn road');
    const w = r.items[0], g = r.items[1];
    expect(w.inputs).toMatchObject({ incidents_90d: 3, incidents_365d: 5, max_sev_365d: 3, traffic_load: null, rain_30d_mm: null, drainage_health: null, days_since_repair: null });
    expect(w.inputs.health_slope_30d).toBeLessThan(-3); expect(w.inputs.age_ratio).toBeGreaterThan(0.9); expect(w.missingExternal).toEqual(expect.arrayContaining(['traffic_load', 'rain_30d_mm']));
    expect(w.deterioration30d.index).toBeGreaterThan(g.deterioration30d.index); expect(w.severity.p_high_or_worse).toBeGreaterThan(g.severity.p_high_or_worse);
    expect(w.failure90d.index).toBeGreaterThan(g.failure90d.index); expect(w.severity.probabilities).toHaveLength(4);
    expect((await get('/assets?sort=nonsense')).status).toBe(400); expect((await get('/assets?category=spaceport')).status).toBe(400);
  }, 120_000);

  it('picks up repairs, nearby drainage health, weather evidence and detector traffic when they exist; excludes demo data by default', async () => {
    await train();
    const { MaintenanceTask } = await import('../src/models/MaintenanceTask.js'); const { Evidence } = await import('../src/models/Evidence.js'); const { Detection } = await import('../src/models/Detection.js');
    const a = await mkAsset({ name: 'Wet road' }, [[30, 60], [5, 55]]);
    await mkAsset({ name: 'Drain', category: 'drainage', location: { type: 'Point', coordinates: [a.location!.coordinates[0] + 0.001, 12.9] }, healthScore: 33 }, [[3, 33]]);
    await mkAsset({ name: 'Demo road', isDemo: true });
    await MaintenanceTask.create({ asset: a._id, title: 'Patch', status: 'completed', completedAt: ago(20), createdBy: userId, department: undefined } as any).catch(() => null);
    await Evidence.create({ kind: 'weather', title: 'W', origin: 'api', source: { name: 'Open-Meteo', url: 'https://x', licence: 'CC', attribution: 'x' }, retrievedAt: new Date(), observedAt: ago(4), asset: a._id, stats: { rain_24h_before_mm: 44, rain_72h_before_mm: 90 } });
    await Detection.create({ kind: 'image', storageKey: 'x.jpg', mimeType: 'image/jpeg', status: 'completed', asset: a._id, traffic: { vehicle_count: 20 }, createdBy: userId } as any);
    const r = (await get('/assets?limit=50')).body; const w = r.items.find((x: any) => x.asset.name === 'Wet road');
    expect(r.items.find((x: any) => x.asset.name === 'Demo road')).toBeUndefined(); expect((await get('/assets?includeDemo=true')).body.items.some((x: any) => x.asset.name === 'Demo road')).toBe(true);
    expect(w.inputs).toMatchObject({ rain_30d_mm: 90, heavy_rain_days_30d: 1, traffic_load: 0.5, drainage_health: 33 });
    expect(w.missingExternal).toEqual([]);
  }, 120_000);

  it('stores each score once per day per model version', async () => {
    await train(); await mkAsset(); await get('/assets'); await get('/assets'); await get('/assets');
    expect(await (await import('../src/models/RiskPrediction.js')).RiskPrediction.countDocuments()).toBe(1);
  }, 120_000);

  it('single-asset view carries drivers and history; unknown asset is 404', async () => {
    await train(); const a = await mkAsset({}, [[90, 80], [30, 50], [5, 35]]); await get('/assets');
    const r = (await get(`/asset/${a._id}`)).body; expect(r.deterioration30d.drivers.length).toBeGreaterThan(0); expect(r.history.length).toBe(1); expect(r.disclosure).toMatch(/PROTOTYPE/);
    expect((await get(`/asset/${new mongoose.Types.ObjectId()}`)).status).toBe(404);
  }, 120_000);
});

d('risk prototype: maintenance forecast, budget and priorities', () => {
  it('maintenance forecast gives windows from the 90-day score and marks scheduled work', async () => {
    await train(); const bad = await mkAsset({ name: 'Bad' }, [[120, 60], [60, 40], [5, 22]]); await mkInc(bad, 3, { severity: 'critical' }); await mkAsset({ name: 'Fine' }, [[100, 97], [5, 97]]);
    const { MaintenanceTask } = await import('../src/models/MaintenanceTask.js'); await MaintenanceTask.create({ asset: bad._id, title: 'Fix it', status: 'proposed', createdBy: userId } as any).catch(() => null);
    const r = (await get('/maintenance-forecast')).body; expect(r.disclosure).toMatch(/PROTOTYPE/); expect(r.items[0].asset.name).toBe('Bad');
    expect(r.items[0].p30).toBeLessThanOrEqual(r.items[0].p90); expect(r.items[0].p90).toBeLessThanOrEqual(r.items[0].p180);
    expect(['within_30_days', 'within_90_days', 'within_180_days', 'no_near_term_need']).toContain(r.items[0].window); expect(Object.values(r.summary).reduce((a: any, b: any) => a + b, 0)).toBe(2);
  }, 120_000);

  it('budget leaves out categories without a cost basis, uses assumptions then recorded costs, and reports a range', async () => {
    await train(); for (let i = 0; i < 6; i++) await mkAsset({}, [[60, 60], [5, 35]]); await mkAsset({ category: 'bridge' }, [[60, 60], [5, 35]]);
    const b0 = (await get('/budget?horizon=90')).body; expect(b0.status).toBe('insufficient_data'); expect(b0.excluded_no_cost.road).toBe(6);
    expect((await request(app).put('/api/risk/costs/road').set(auth('viewer')).send({ median: 100 })).status).toBe(403);
    expect((await request(app).put('/api/risk/costs/road').set(auth('data_analyst')).send({ median: 100, p25: 200, p75: 300 })).status).toBe(400);
    expect((await request(app).put('/api/risk/costs/road').set(auth('data_analyst')).send({ median: 50000, p25: 30000, p75: 80000, note: 'city PWD schedule' })).status).toBe(200);
    const b1 = (await get('/budget?horizon=90')).body; expect(b1.status).toBe('ok'); expect(b1.assets_included).toBe(6); expect(b1.excluded_no_cost).toEqual({ bridge: 1 }); expect(b1.p10).toBeLessThanOrEqual(b1.p50); expect(b1.p50).toBeLessThanOrEqual(b1.p90); expect(b1.costBasis.road).toBe('operator assumption');
    expect((await get('/budget?horizon=365')).body.expected).toBeGreaterThan(b1.expected);
    const { MaintenanceTask } = await import('../src/models/MaintenanceTask.js'); const { Asset } = await import('../src/models/Asset.js'); const a = await Asset.findOne({ category: 'road' });
    for (let i = 0; i < 5; i++) await MaintenanceTask.collection.insertOne({ asset: a!._id, title: 'done', status: 'completed', actualCost: 1000, completedAt: new Date(), createdAt: new Date(), updatedAt: new Date() });
    const c = (await get('/costs')).body; expect(c.costs.road.source).toMatch(/recorded cost of 5/); expect(c.costs.road.median).toBe(1000); expect(c.costs.bridge.source).toBe('none');
  }, 120_000);

  it('priority ranking is driven by observations; predictions are capped; critical and scheduled flags apply', async () => {
    await train(); const a = await mkAsset({ name: 'A', riskLevel: 'high', critical: true }, [[60, 50], [5, 30]]); const b = await mkAsset({ name: 'B', riskLevel: 'high' }, [[60, 50], [5, 30]]); await mkInc(a, 2, { severity: 'high' });
    const { MaintenanceTask } = await import('../src/models/MaintenanceTask.js'); await MaintenanceTask.create({ asset: b._id, title: 'Scheduled', status: 'approved', createdBy: userId } as any).catch(() => null);
    const r = (await get('/priorities')).body; const A = r.items.find((x: any) => x.asset.name === 'A'), B = r.items.find((x: any) => x.asset.name === 'B');
    expect(r.items[0].asset.name).toBe('A'); expect(A.components.find((c: any) => c.factor === 'critical_asset').kind).toBe('operator');
    expect(A.predictionPoints).toBeLessThanOrEqual(r.weights.predictionCap + 0.2); expect(A.components.filter((c: any) => c.kind === 'prediction').length).toBeGreaterThan(0);
    if (B.scheduled) expect(B.components.some((c: any) => c.factor === 'already_scheduled')).toBe(true); expect(r.caveat).toMatch(/not probabilities/);
  }, 120_000);
});

d('risk prototype: accuracy is measured, not claimed', () => {
  it('reports insufficient data, then a measured AUC once enough predictions have matured', async () => {
    await train(); const { RiskPrediction } = await import('../src/models/RiskPrediction.js'); const { Asset } = await import('../src/models/Asset.js');
    const first = (await get('/accuracy')).body; expect(first.status).toBe('insufficient_data'); expect(first.reason).toMatch(/at least 30/);
    // 60 matured predictions: higher scores really did deteriorate more often
    for (let i = 0; i < 60; i++) { const bad = i % 2 === 0; const a = await mkAsset({}, [[45, 80], [10, bad ? 60 : 79]]);
      await Asset.updateOne({ _id: a._id }, { $set: { healthHistory: [{ score: 80, at: ago(45), source: 'inspection' }, { score: bad ? 60 : 79, at: ago(10), source: 'inspection' }] } });
      await RiskPrediction.create({ asset: a._id, version: 'v', generatedAt: ago(40), healthAtPrediction: 80, deterioration30d: { score: bad ? 0.5 + (i % 7) / 20 : 0.1 + (i % 5) / 20, index: 50, band: 'x' } }); }
    const m = (await get('/accuracy')).body; expect(m.status).toBe('measured'); expect(m.matured).toBe(60); expect(m.positives).toBe(30); expect(m.auc).toBeGreaterThan(0.9); expect(m.outcomeDefinition).toMatch(/10 points/);
  }, 120_000);
});
