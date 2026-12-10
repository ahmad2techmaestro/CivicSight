import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';

// Runs against the REAL Python analytics service (TEST_ANALYTICS_URL + TEST_ANALYTICS_TOKEN); skipped otherwise rather than faked.
const URL_ = process.env.TEST_ANALYTICS_URL; const TOKEN = process.env.TEST_ANALYTICS_TOKEN;
const d = URL_ && TOKEN ? describe : describe.skip;
const DAY = 86_400_000;
let app: any; let mongod: MongoMemoryServer | undefined; let env: any; let n = 0;
const tokens: Record<string, string> = {}; const auth = (r: string) => ({ Authorization: `Bearer ${tokens[r]}` });
const ROLES = ['viewer', 'field_inspector', 'data_analyst', 'infrastructure_manager'];
const ago = (days: number) => new Date(Date.now() - days * DAY);

beforeAll(async () => {
  if (!URL_ || !TOKEN) return;
  Object.assign(process.env, { AI_SERVICE_URL: URL_, AI_SERVICE_TOKEN: TOKEN });
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p6_${Date.now()}` });
  else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  env = (await import('../src/config/env.js')).env; app = (await import('../src/app.js')).createApp();
});
afterAll(async () => { if (!URL_) return; await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); });
beforeEach(async () => {
  if (!URL_) return;
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  const { User } = await import('../src/models/User.js');
  for (const role of ROLES) { await User.create({ name: role, email: `${role}@x.io`, role, passwordHash: await bcrypt.hash('StrongPass123', 4) }); tokens[role] = (await request(app).post('/api/auth/login').send({ email: `${role}@x.io`, password: 'StrongPass123' })).body.accessToken; }
});

async function mkAsset(scores: [number, number][], o: Record<string, unknown> = {}) {    // [daysAgo, score]
  const { Asset } = await import('../src/models/Asset.js'); n++;
  const sorted = [...scores].sort((a, b) => b[0] - a[0]);
  return Asset.create({ assetId: `T-${n}`, name: `Asset ${n}`, category: 'bridge', location: { type: 'Point', coordinates: [77.59 + n * 0.001, 12.97] }, healthScore: sorted.at(-1)?.[1], riskLevel: 'low',
    healthHistory: sorted.map(([da, score]) => ({ score, at: ago(da), source: 'inspection' })), ...o });
}
async function mkIncident(daysAgo: number, o: Record<string, unknown> = {}) {
  const { Incident } = await import('../src/models/Incident.js');
  return Incident.create({ title: 'Test incident', severity: 'medium', location: { type: 'Point', coordinates: [77.6, 12.9] }, createdAt: ago(daysAgo), ...o });
}
const decline = (start: number, perMonth: number, points = 7, spanDays = 180): [number, number][] => Array.from({ length: points }, (_, i) => [spanDays - (i * spanDays) / (points - 1), start - perMonth * (i * spanDays) / (points - 1) / 30] as [number, number]);
const forecast = (body: object = {}, role = 'data_analyst') => request(app).post('/api/predictive/forecast').set(auth(role)).send(body);

d('predictive: status, dataset, permissions', () => {
  it('reports per-feature readiness with concrete reasons on an empty database', async () => {
    const r = (await request(app).get('/api/predictive/dataset').set(auth('data_analyst'))).body;
    expect(r.assets.total).toBe(0); for (const k of ['healthForecast', 'incidentTrend', 'anomalies', 'geoRisk', 'modelTraining']) expect(r.readiness[k].ready).toBe(false);
    expect(r.readiness.modelTraining.reason).toContain('60'); 
    const s = (await request(app).get('/api/predictive/status').set(auth('data_analyst'))).body; expect(s.aiService).toBe('up'); expect(s.activeModel).toBeNull();
  });
  it('excludes demo-seeded data unless explicitly included, and says how much was excluded', async () => {
    await mkAsset(decline(80, 3)); await mkAsset(decline(70, 1), { isDemo: true });
    const a = (await request(app).get('/api/predictive/dataset').set(auth('data_analyst'))).body; expect(a.assets.total).toBe(1); expect(a.excludedDemo.assets).toBe(1);
    expect((await request(app).get('/api/predictive/dataset?includeDemo=true').set(auth('data_analyst'))).body.assets.total).toBe(2);
  });
  it('roles: viewer/field_inspector cannot read analytics; analyst can; training needs predictions:run', async () => {
    for (const r of ['viewer', 'field_inspector']) expect((await request(app).get('/api/predictive/dataset').set(auth(r))).status).toBe(403);
    expect((await request(app).get('/api/predictive/dataset')).status).toBe(401);
    expect((await request(app).post('/api/predictive/train').set(auth('viewer')).send({})).status).toBe(403);
  });
  it('AI service not configured -> 503 AI_SERVICE_NOT_CONFIGURED (nothing invented)', async () => {
    const saved = env.AI_SERVICE_URL; env.AI_SERVICE_URL = undefined;
    try { const r = await request(app).get('/api/predictive/trends').set(auth('data_analyst')); expect(r.status).toBe(503); expect(r.body.error.code).toBe('AI_SERVICE_NOT_CONFIGURED'); } finally { env.AI_SERVICE_URL = saved; }
  });
});

d('health forecast: predictions stay separate from observations', () => {
  it('stores labelled predictions with method/confidence/interval, never touches observed history, skips insufficient data', async () => {
    const good = await mkAsset(decline(85, 5)); const thin = await mkAsset([[10, 70], [5, 69]]);
    const r = await forecast(); expect(r.status).toBe(201); expect(r.body.label).toContain('PREDICTION');
    const g = r.body.items.find((i: any) => i.id === String(good._id)); const t = r.body.items.find((i: any) => i.id === String(thin._id));
    expect(g.status).toBe('ok'); expect(g.method).toBe('linear_regression_on_inspection_scores'); expect(g.confidence.level).not.toBe('high'); expect(g.slope_per_30d).toBeCloseTo(-5, 0);
    expect(t.status).toBe('insufficient_data'); expect(t.reason).toContain('at least 3');
    const { Prediction } = await import('../src/models/Prediction.js'); const { Asset } = await import('../src/models/Asset.js');
    const stored = await Prediction.find().lean(); expect(stored).toHaveLength(3); expect(stored.every((p: any) => String(p.asset) === String(good._id) && p.interval80.length === 2)).toBe(true);
    expect((await Asset.findById(good._id).lean() as any).healthHistory).toHaveLength(7);                 // observed history untouched
    expect(r.body.stored).toBe(3);
  });
  it('uses only observations since the last completed maintenance', async () => {
    const a = await mkAsset([[300, 80], [260, 76], [220, 72], [180, 68], [140, 64], [60, 93], [40, 93], [20, 93]]);
    const { MaintenanceTask } = await import('../src/models/MaintenanceTask.js');
    await MaintenanceTask.create({ asset: a._id, title: 'Repair', priority: 'high', status: 'completed', completedAt: ago(70), createdBy: new mongoose.Types.ObjectId() });
    const r = (await forecast({ assetId: String(a._id) })).body.items[0]; expect(r.used_reset).toBe(true); expect(r.n_points).toBe(3); expect(r.forecasts[0].predicted_score).toBeGreaterThan(88);
  });
  it('rejects unknown assets; viewers cannot generate', async () => {
    expect((await forecast({ assetId: '64b7f0000000000000000000' })).status).toBe(404);
    expect((await forecast({}, 'viewer')).status).toBe(403);
  });
});

d('prediction history and realised accuracy', () => {
  it('reports no accuracy until real observations exist near a past target date, then computes error and coverage', async () => {
    const a = await mkAsset([[200, 80], [150, 78], [100, 76], [50, 74]]);
    expect((await request(app).get('/api/predictive/accuracy').set(auth('data_analyst'))).body.status).toBe('no_evaluated_predictions');
    const { Prediction } = await import('../src/models/Prediction.js'); const { Asset } = await import('../src/models/Asset.js');
    await Prediction.create({ asset: a._id, method: 'linear_regression_on_inspection_scores', generatedAt: ago(40), horizonDays: 30, targetDate: ago(10), predictedScore: 70, interval80: [66, 74] });
    await Prediction.create({ asset: a._id, method: 'linear_regression_on_inspection_scores', generatedAt: ago(5), horizonDays: 30, targetDate: ago(-25), predictedScore: 60, interval80: [55, 65] });
    let h = (await request(app).get(`/api/predictive/history?assetId=${a._id}`).set(auth('viewer'))); expect(h.status).toBe(403);
    h = await request(app).get(`/api/predictive/history?assetId=${a._id}`).set(auth('data_analyst'));
    expect(h.body.items.map((i: any) => i.outcome.status).sort()).toEqual(['no_observation_near_target', 'pending']);
    await Asset.updateOne({ _id: a._id }, { $push: { healthHistory: { score: 72, at: ago(9), source: 'inspection' } } });      // a real inspection near the target
    h = await request(app).get(`/api/predictive/history?assetId=${a._id}`).set(auth('data_analyst'));
    const done = h.body.items.find((i: any) => i.outcome.status === 'observed'); expect(done.outcome).toMatchObject({ actual: 72, error: -2, withinInterval: true });
    const acc = (await request(app).get('/api/predictive/accuracy').set(auth('data_analyst'))).body; expect(acc).toMatchObject({ status: 'ok', evaluated: 1, mae: 2, intervalCoverage: 1, nominalCoverage: 0.8 });
  });
});

d('maintenance priorities (transparent, rule-based)', () => {
  it('ranks by explained components, deducts already-scheduled work, and labels itself a ranking aid', async () => {
    const bad = await mkAsset(decline(60, 4), { riskLevel: 'critical', healthScore: 30 }); const ok = await mkAsset([[100, 90], [10, 92]], { riskLevel: 'low', healthScore: 92 });
    await mkIncident(3, { asset: bad._id, severity: 'critical', status: 'open' });
    let r = (await request(app).get('/api/predictive/priorities').set(auth('data_analyst'))).body;
    expect(r.method).toBe('rule_based_weighted_sum'); expect(r.items[0].asset.id).toBe(String(bad._id)); expect(r.items[0].priorityScore).toBeGreaterThan(r.items[1].priorityScore);
    const comps = Object.fromEntries(r.items[0].components.map((c: any) => [c.factor, c.points])); expect(comps.risk_level).toBe(45); expect(comps.open_incident).toBe(15); expect(comps.observed_health).toBeCloseTo(17.5, 1);
    expect(r.caveat).toContain('not probabilities');
    const { MaintenanceTask } = await import('../src/models/MaintenanceTask.js');
    await MaintenanceTask.create({ asset: bad._id, title: 'Fix', priority: 'high', status: 'approved', createdBy: new mongoose.Types.ObjectId() });
    r = (await request(app).get('/api/predictive/priorities').set(auth('data_analyst'))).body;
    const after = r.items.find((i: any) => i.asset.id === String(bad._id)); expect(after.scheduled).toBe(true); expect(after.components.find((c: any) => c.factor === 'already_scheduled').points).toBe(-20);
    expect(r.items.find((i: any) => i.asset.id === String(ok._id)).priorityScore).toBeLessThan(25);
  });
});

d('trends, anomalies, geo risk (real Python service)', () => {
  it('trend: insufficient with little data, "increasing" for a rising weekly series', async () => {
    expect((await request(app).get('/api/predictive/trends').set(auth('data_analyst'))).body.status).toBe('insufficient_data');
    const counts = [1, 1, 2, 2, 3, 3, 4, 5, 5, 6, 7, 8, 9, 10];
    for (let w = 0; w < counts.length; w++) for (let k = 0; k < counts[w]; k++) await mkIncident((counts.length - w) * 7 - 1 - k * 0.01);
    const r = (await request(app).get('/api/predictive/trends?weeks=14').set(auth('data_analyst'))).body; expect(r.status).toBe('ok'); expect(r.verdict).toBe('increasing'); expect(r.caveat).toContain('reporting');
  });
  it('anomalies: needs ≥ 20 assets, then flags the clearly unusual one', async () => {
    for (let i = 0; i < 5; i++) await mkAsset([[100, 80], [10, 78]]);
    expect((await request(app).get('/api/predictive/anomalies').set(auth('data_analyst'))).body.status).toBe('insufficient_data');
    for (let i = 0; i < 40; i++) await mkAsset([[120 - i, 80 - (i % 5)], [20 + (i % 30), 78 - (i % 6)]]);
    const odd = await mkAsset([[500, 90], [400, 20]]);
    for (let k = 0; k < 12; k++) await mkIncident(10 + k, { asset: odd._id, severity: 'critical', status: 'open' });
    const r = (await request(app).get('/api/predictive/anomalies').set(auth('data_analyst'))).body; expect(r.status).toBe('ok'); expect(r.items[0].asset.id).toBe(String(odd._id)); expect(r.items[0].flagged).toBe(true);
  });
  it('geo risk: insufficient, then finds a seeded hotspot with an honest backtest', async () => {
    expect((await request(app).get('/api/predictive/geo-risk').set(auth('data_analyst'))).body.status).toBe('insufficient_data');
    for (let i = 0; i < 70; i++) await mkIncident((i * 2.1) % 150, { severity: 'high', location: { type: 'Point', coordinates: [77.59 + ((i * 7) % 5) * 0.0004, 12.97 + ((i * 3) % 5) * 0.0004] } });
    for (let i = 0; i < 40; i++) await mkIncident((i * 3.7) % 150, { severity: 'low', location: { type: 'Point', coordinates: [77.5 + (i % 8) * 0.02, 12.9 + Math.floor(i / 8) * 0.02] } });
    const r = (await request(app).get('/api/predictive/geo-risk').set(auth('data_analyst'))).body; expect(r.status).toBe('ok'); expect(r.cells[0].risk_index).toBe(1); expect(Math.abs(r.cells[0].center[1] - 12.97)).toBeLessThan(0.02); expect(r.backtest.status).toBe('ok');
  });
});

d('model training pipeline: versioning, gating, history', () => {
  it('records an insufficient-data attempt instead of pretending to train', async () => {
    await mkAsset(decline(80, 3));
    const r = await request(app).post('/api/predictive/train').set(auth('data_analyst')).send({}); expect(r.status).toBe(201); expect(r.body.run).toMatchObject({ status: 'insufficient_data' }); expect(r.body.run.reason).toContain('pairs');
    expect((await request(app).get('/api/predictive/status').set(auth('data_analyst'))).body.activeModel).toBeNull();
  });
  it('trains on enough structured data, deploys only because it beat the baselines, and forecasts then carry the model estimate', async () => {
    const rate: Record<string, number> = { bridge: 0.2, road: 1.0, drainage: 4.0 }; const cats = ['bridge', 'road', 'drainage'];
    for (let a = 0; a < 45; a++) { const c = cats[a % 3]; let s = 80 + (a % 12); const pts: [number, number][] = []; for (let i = 0; i < 8; i++) { pts.push([(8 - i) * 60, Math.max(0, Math.min(100, s))]); s = s - rate[c] * 2 + Math.sin(a * 13 + i * 7); } await mkAsset(pts, { category: c }); }
    const r = await request(app).post('/api/predictive/train').set(auth('data_analyst')).send({}); expect(r.body.run.status).toBe('deployed');
    const m = r.body.run.metrics; expect(m.mae_model).toBeLessThanOrEqual(0.9 * Math.min(m.mae_baseline_last_value, m.mae_baseline_trend)); expect(r.body.run.version).toMatch(/^[0-9a-f]{12}$/);
    expect((await request(app).get('/api/predictive/models').set(auth('viewer'))).status).toBe(403);
    expect((await request(app).get('/api/predictive/models').set(auth('data_analyst'))).body.items).toHaveLength(1);
    const f = (await forecast({ horizons: [30] })).body; const ok = f.items.find((i: any) => i.status === 'ok'); expect(ok.mlEstimate.predicted_next_score).toBeGreaterThanOrEqual(0);
    const { Prediction } = await import('../src/models/Prediction.js'); expect((await Prediction.findOne({ modelVersion: r.body.run.version }).lean() as any).mlEstimate.version).toBe(r.body.run.version);
  });
});
