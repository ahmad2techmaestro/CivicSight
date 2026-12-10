import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';

const URL_ = process.env.TEST_ANALYTICS_URL; const TOKEN = process.env.TEST_ANALYTICS_TOKEN; const d = URL_ ? describe : describe.skip;
let seed = 12345; let app: any; let mongod: MongoMemoryServer | undefined; let Asset: any; let Run: any; const tokens: Record<string, string> = {}; const auth = (r: string) => ({ Authorization: `Bearer ${tokens[r]}` });
const ROLES = ['viewer', 'field_inspector', 'data_analyst', 'infrastructure_manager']; const DAY = 86_400_000; const ago = (d: number) => new Date(Date.now() - d * DAY); let n = 0;
beforeAll(async () => {
  if (URL_) Object.assign(process.env, { AI_SERVICE_URL: URL_, AI_SERVICE_TOKEN: TOKEN });
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p14_${Date.now()}` }); else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  app = (await import('../src/app.js')).createApp(); Asset = (await import('../src/models/Asset.js')).Asset; Run = (await import('../src/models/ModelRun.js')).ModelRun;
});
afterAll(async () => { await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); });
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({}))); n = 0;
  const { User } = await import('../src/models/User.js');
  for (const role of ROLES) { await User.create({ name: role, email: `${role}@x.io`, role, passwordHash: await bcrypt.hash('StrongPass123', 4) }); tokens[role] = (await request(app).post('/api/auth/login').send({ email: `${role}@x.io`, password: 'StrongPass123' })).body.accessToken; }
});
const rate: Record<string, number> = { bridge: 0.2, road: 1.0, drainage: 4.0 }; const cats = ['bridge', 'road', 'drainage'];
/** n assets that lose score at a steady, category-specific rate; inspections every 60 days ending `endAgo` days ago. */
async function fleet(count: number, inspections: number, endAgo: number, seedShift = 0) {
  for (let a = 0; a < count; a++) { const c = cats[a % 3]; let s = 80 + (a % 12); const pts: any[] = []; for (let i = 0; i < inspections; i++) { pts.push({ score: Math.max(0, Math.min(100, s)), at: ago(endAgo + (inspections - 1 - i) * 60), source: 'inspection' }); s = s - rate[c] * 2 + Math.sin(a * 13 + i * 7 + seedShift); }
    n++; await Asset.create({ assetId: `F-${seedShift}-${n}`, name: `Asset ${n}`, category: c, location: { type: 'Point', coordinates: [77.5 + n * 0.001, 12.9] }, riskLevel: 'low', healthScore: pts.at(-1).score, healthHistory: pts }); }
}
const train = (role = 'data_analyst') => request(app).post('/api/predictive/train').set(auth(role)).send({});
const retrain = (role = 'data_analyst') => request(app).post('/api/predictive/retrain').set(auth(role)).send({});
const ready = () => request(app).get('/api/predictive/retrain/readiness').set(auth('data_analyst'));

d('retraining from real inspection history', () => {
  it('has nothing to compare until a first model exists', async () => {
    expect((await ready()).body.status).toBe('no_model');
  });
  it('first model bootstraps through /train; after that /train is closed and retraining needs a human decision', async () => {
    await fleet(45, 8, 20); expect((await train()).body.run.status).toBe('deployed');
    expect((await train()).status).toBe(409);
  });
  it('says "wait" when almost no inspections have arrived since training', async () => {
    await fleet(45, 8, 20); await train(); const r = (await ready()).body;
    expect(r.status).toBe('ok'); expect(r.since.newPairs).toBe(0); expect(r.forwardCheck.status).toBe('insufficient_data'); expect(r.recommendation.action).toBe('wait'); expect(r.recommendation.rule).toMatch(/not a prediction/);
  });
  it('unchanged data gives no new version; viewers and analysts without approval cannot decide', async () => {
    await fleet(45, 8, 20); await train(); const r = await retrain(); expect(r.status).toBe(200); expect(r.body.status).toBe('no_change');
    expect((await retrain('viewer')).status).toBe(403);
  });
  it('new inspections trigger a recommendation, a candidate is trained but NOT used until a manager promotes it', async () => {
    await fleet(45, 8, 20); const first = (await train()).body.run; await Run.collection.updateOne({ _id: new mongoose.Types.ObjectId(first._id) }, { $set: { createdAt: ago(10) } });   // the model was trained 10 days ago
    // 45 assets each get two more inspections recorded after that, which the model has never seen
    const all = await Asset.find(); for (const a of all) { const last = a.healthHistory.at(-1).score; a.healthHistory.push({ score: last - 3, at: ago(8), source: 'inspection' }, { score: last - 5, at: ago(2), source: 'inspection' }); await a.save(); }
    const rd = (await ready()).body; expect(rd.since.newPairs).toBe(90); expect(rd.forwardCheck.status).toBe('ok'); expect(rd.forwardCheck.n_pairs).toBe(90); expect(rd.recommendation.action).toBe('retrain');
    const r = await retrain(); expect(r.status).toBe(201); expect(r.body.run.status).toBe('candidate'); expect(r.body.run.retrainOf).toBe(first.version); expect(r.body.comparison.caveat).toMatch(/not a head-to-head/);
    const st = (await request(app).get('/api/predictive/status').set(auth('data_analyst'))).body; expect(st.activeModel.version).toBe(first.version);     // still the old one
    expect((await retrain()).body.status).toBe('already_pending');
    const id = r.body.run._id; const note = { note: 'Reviewed forward check; new data covers the last quarter' };
    expect((await request(app).post(`/api/predictive/retrain/${id}/promote`).set(auth('data_analyst')).send(note)).status).toBe(403);
    expect((await request(app).post(`/api/predictive/retrain/${id}/promote`).set(auth('infrastructure_manager')).send({ note: 'ok' })).status).toBe(400);
    const p = await request(app).post(`/api/predictive/retrain/${id}/promote`).set(auth('infrastructure_manager')).send(note); expect(p.status).toBe(200); expect(p.body.action).toBe('promoted'); expect(p.body.replaced).toBe(first.version);
    expect((await request(app).get('/api/predictive/status').set(auth('data_analyst'))).body.activeModel.version).toBe(r.body.run.version);
    expect((await Run.findById(first._id)).status).toBe('superseded');
    expect(await mongoose.connection.collection('auditlogs').countDocuments({ action: 'predictive.promote' })).toBe(1);
    // a deployed run cannot be promoted or declined again
    expect((await request(app).post(`/api/predictive/retrain/${id}/promote`).set(auth('infrastructure_manager')).send(note)).status).toBe(409);
    // roll back to the superseded model
    const rb = await request(app).post(`/api/predictive/retrain/${first._id}/promote`).set(auth('infrastructure_manager')).send({ note: 'Rolling back after review of results' }); expect(rb.body.action).toBe('rolled_back');
    expect((await request(app).get('/api/predictive/status').set(auth('data_analyst'))).body.activeModel.version).toBe(first.version);
    expect(await mongoose.connection.collection('auditlogs').countDocuments({ action: 'predictive.rollback' })).toBe(1);
  });
  it('a declined candidate is kept on record and never used', async () => {
    await fleet(45, 8, 20); const first = (await train()).body.run; await Run.collection.updateOne({ _id: new mongoose.Types.ObjectId(first._id) }, { $set: { createdAt: ago(10) } });
    for (const a of await Asset.find()) { a.healthHistory.push({ score: a.healthHistory.at(-1).score - 4, at: ago(3), source: 'inspection' }); await a.save(); }
    const r = (await retrain()).body; expect(r.run.status).toBe('candidate'); const id = r.run._id;
    const dec = await request(app).post(`/api/predictive/retrain/${id}/decline`).set(auth('infrastructure_manager')).send({ note: 'Not enough variety in the new data' }); expect(dec.body.run.status).toBe('declined');
    expect((await request(app).post(`/api/predictive/retrain/${id}/promote`).set(auth('infrastructure_manager')).send({ note: 'changed my mind, promoting' })).status).toBe(409);
    expect((await request(app).get('/api/predictive/status').set(auth('data_analyst'))).body.activeModel.version).toBe(first.version);
  });
  it('a retrain that cannot beat the simple baselines is recorded as rejected and cannot be promoted', async () => {
    await fleet(45, 8, 20); const first = (await train()).body.run; await Run.collection.updateOne({ _id: new mongoose.Types.ObjectId(first._id) }, { $set: { createdAt: ago(10) } });
    await Asset.deleteMany({}); n = 0;
    for (let a = 0; a < 45; a++) { let s = 70; const pts = Array.from({ length: 8 }, (_, i) => { seed = (seed * 1664525 + 1013904223) % 4294967296; s += (seed / 4294967296 - 0.5) * 24; return { score: Math.max(0, Math.min(100, s)), at: ago(20 + (7 - i) * 60), source: 'inspection' }; }); n++; await Asset.create({ assetId: `W-${n}`, name: `W${n}`, category: 'road', location: { type: 'Point', coordinates: [77.6, 12.9] }, riskLevel: 'low', healthHistory: pts }); }
    const r = (await retrain()).body; expect(r.run.status).toBe('rejected'); expect(r.next).toMatch(/not saved/);
    expect((await request(app).post(`/api/predictive/retrain/${r.run._id}/promote`).set(auth('infrastructure_manager')).send({ note: 'promote anyway please' })).status).toBe(409);
  });
  it('insufficient data is recorded, not trained on', async () => {
    await fleet(45, 8, 20); await train(); await Asset.deleteMany({}); await fleet(3, 3, 5, 9);
    const r = (await retrain()).body; expect(r.run.status).toBe('insufficient_data'); expect(r.run.reason).toMatch(/pairs/);
  });
});
