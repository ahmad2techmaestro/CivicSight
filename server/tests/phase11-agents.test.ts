import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';

// The risk-agent test runs against the REAL Python analytics service (TEST_ANALYTICS_URL/TOKEN); it is skipped, not faked, otherwise.
const URL_ = process.env.TEST_ANALYTICS_URL; const TOKEN = process.env.TEST_ANALYTICS_TOKEN;
let app: any; let mongod: MongoMemoryServer | undefined; let M: any; let G: any;
const tokens: Record<string, string> = {}; const auth = (r: string) => ({ Authorization: `Bearer ${tokens[r]}` });
const ROLES = ['viewer', 'field_inspector', 'data_analyst', 'infrastructure_manager']; const DAY = 86_400_000; const ago = (d: number) => new Date(Date.now() - d * DAY);
let road: any; let uid = '';

beforeAll(async () => {
  if (URL_) Object.assign(process.env, { AI_SERVICE_URL: URL_, AI_SERVICE_TOKEN: TOKEN });
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p11_${Date.now()}` });
  else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  app = (await import('../src/app.js')).createApp(); G = await import('../src/modules/agents/graph.js');
  M = { Asset: (await import('../src/models/Asset.js')).Asset, Incident: (await import('../src/models/Incident.js')).Incident, Det: (await import('../src/models/Detection.js')).Detection };
});
afterAll(async () => { await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); });
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  if (process.env.POSTGRES_URL) { const { getPool } = await import('../src/geo/pg.js'); await getPool()?.query('TRUNCATE asset_geo, incident_geo').catch(() => {}); }
  const { User } = await import('../src/models/User.js');
  for (const role of ROLES) { const u = await User.create({ name: role, email: `${role}@x.io`, role, passwordHash: await bcrypt.hash('StrongPass123', 4) }); if (role === 'infrastructure_manager') uid = u.id; tokens[role] = (await request(app).post('/api/auth/login').send({ email: `${role}@x.io`, password: 'StrongPass123' })).body.accessToken; }
  road = await M.Asset.create({ assetId: 'RD-1', name: 'MG Road segment', category: 'road', location: { type: 'Point', coordinates: [77.6, 12.97] }, healthScore: 45, riskLevel: 'high' });
  await M.Incident.create({ title: 'Pothole', asset: road._id, severity: 'high', status: 'open' });
});
const start = (body: Record<string, unknown> = {}, role = 'infrastructure_manager') => request(app).post('/api/agents/investigations').set(auth(role)).send({ assetId: road.id, question: 'Why does this road keep getting damaged?', useLlm: false, ...body });
const get = (id: string, role = 'infrastructure_manager') => request(app).get(`/api/agents/investigations/${id}`).set(auth(role));
const det = (extra: Record<string, unknown>) => M.Det.create({ kind: 'image', storageKey: 'x.jpg', mimeType: 'image/jpeg', status: 'completed', createdBy: uid, ...extra });

describe('agent team and supervisor verification', () => {
  it('names the team, with roles, tools and the supervisor', async () => {
    const s = (await request(app).get('/api/agents/status').set(auth('infrastructure_manager'))).body;
    const ids = s.agents.map((a: any) => a.id);
    expect(ids).toEqual(expect.arrayContaining(['risk_analysis', 'predictive', 'geospatial', 'detection', 'maintenance_planning', 'alert', 'supervisor_verify', 'civic_report']));
    expect(s.agents.find((a: any) => a.id === 'risk_analysis').role).toBe('Risk Analysis Agent');
    expect(s.agents.find((a: any) => a.id === 'supervisor_verify').role).toBe('Supervisor Agent');
  });

  it('runs the risk agent honestly when the analytics service is not configured', async () => {
    if (URL_) return; // covered by the real-service test below
    const id = (await start()).body._id; const run = (await get(id)).body;
    const step = run.steps.find((x: any) => x.agent === 'risk_analysis'); expect(step.status).toBe('ok');
    expect(run.gaps.some((g: any) => g.agent === 'risk_analysis' && /not configured/.test(g.reason))).toBe(true);
    expect(run.findings.some((f: any) => f.agent === 'risk_analysis')).toBe(false);
  });

  it('verifies after the specialists and writes the verdict into the run and the report', async () => {
    const run = (await get((await start()).body._id)).body;
    expect(run.steps.at(-1).agent).toBe('civic_report'); expect(run.steps.find((s: any) => s.agent === 'supervisor_verify').status).toBe('ok');
    expect(run.verification.checks.map((c: any) => c.id)).toEqual(['agents_ran', 'citations', 'basis', 'evidence_mix', 'consistency']);
    expect(['consistent', 'review_recommended', 'needs_attention']).toContain(run.verification.verdict);
    expect(run.report.markdown).toContain('## Supervisor verification');
  });

  it('verify(): flags uncited proposals, prediction-only proposals and contradictions', () => {
    const F = (id: string, cls: string, text: string) => ({ id, agent: 'x', cls, text, support: [] });
    const P = (id: string, sup: string[]) => ({ id, type: 'maintenance_task', title: 't', rationale: 'r', supportFindings: sup, payload: {}, status: 'pending' });
    const v1 = G.verify([F('F1', 'model_prediction', 'PREDICTION x. Trend would cross 40 in 90 days'), F('F2', 'model_prediction', 'PROTOTYPE RISK: deterioration 30 d index 10/100 (low)')], [], [P('P1', ['F1']), P('P2', []), P('P3', ['F9'])], [{ agent: 'a', status: 'ok' }]);
    const st = Object.fromEntries(v1.checks.map((c: any) => [c.id, c.status]));
    expect(st.citations).toBe('fail'); expect(st.basis).toBe('warn'); expect(st.consistency).toBe('warn'); expect(st.evidence_mix).toBe('warn'); expect(v1.verdict).toBe('needs_attention');
    const v2 = G.verify([F('F1', 'verified_fact', 'ok')], [], [P('P1', ['F1'])], [{ agent: 'a', status: 'ok' }]);
    expect(v2.verdict).toBe('consistent');
    const v3 = G.verify([], [], [], [{ agent: 'a', status: 'failed' }, { agent: 'b', status: 'skipped' }]);
    expect(v3.checks[0].status).toBe('fail');
  });

  it('marks the verdict needs_attention when an agent failed, never "consistent"', () => {
    expect(G.verify([], [], [], [{ agent: 'predictive', status: 'failed' }]).verdict).toBe('needs_attention');
  });

  (URL_ ? it : it.skip)('risk agent uses the real prototype model and labels the result a prediction', async () => {
    const { analytics } = await import('../src/modules/detections/aiClient.js');
    const { riskStatus } = await import('../src/modules/detections/aiClient.js');
    if (((await riskStatus()) as any).status === 'no_model') { const before = (await start()).body._id; expect((await get(before)).body.gaps.some((g: any) => /not been trained/.test(g.reason))).toBe(true); }
    await analytics('risk/train', { n: 1200, seed: 7, fast: true });
    const run = (await get((await start()).body._id)).body;
    const f = run.findings.find((x: any) => x.agent === 'risk_analysis'); expect(f.cls).toBe('model_prediction');
    expect(f.text).toMatch(/PROTOTYPE RISK/); expect(f.text).toMatch(/simulated/); expect(f.text).toMatch(/not probabilities/);
    expect(run.gaps.some((g: any) => g.agent === 'risk_analysis' && /simulated-data prototype/.test(g.reason))).toBe(true);
    expect(run.gaps.some((g: any) => /traffic_load|rain_30d_mm|drainage_health/.test(g.reason))).toBe(true);
  });
});

describe('workflow from a photo', () => {
  const from = (body: any, role = 'infrastructure_manager') => request(app).post('/api/agents/investigations/from-detection').set(auth(role)).send(body);
  it('uses the asset linked to the upload and records the origin', async () => {
    const d = await det({ asset: road._id });
    const r = await from({ detectionId: String(d._id), useLlm: false }); expect(r.status).toBe(202); expect(r.body.located).toBe('linked');
    const run = (await get(r.body._id)).body; expect(run.origin.kind).toBe('detection'); expect(String(run.origin.detection)).toBe(String(d._id)); expect(String(run.asset._id)).toBe(String(road._id));
  });
  it('falls back to the nearest asset within 150 m of the photo GPS and says so', async () => {
    const d = await det({ gps: { latitude: 12.9702, longitude: 77.6003, source: 'exif' } });
    const r = await from({ detectionId: String(d._id), useLlm: false }); expect(r.status).toBe(202); expect(r.body.located).toMatch(/nearest asset, \d+ m/);
  });
  it('refuses to guess: no link and no GPS, or GPS far from any asset, is a 422', async () => {
    expect((await from({ detectionId: String((await det({}))._id) })).status).toBe(422);
    const far = await det({ gps: { latitude: 20, longitude: 70, source: 'exif' } }); const r = await from({ detectionId: String(far._id) });
    expect(r.status).toBe(422); expect(r.body.error?.message ?? r.body.message).toMatch(/150 m/);
  });
  it('rejects unfinished uploads, unknown ids and unauthorised roles', async () => {
    expect((await from({ detectionId: String((await det({ status: 'processing', asset: road._id }))._id) })).status).toBe(409);
    expect((await from({ detectionId: String(new mongoose.Types.ObjectId()) })).status).toBe(404);
    expect((await from({ detectionId: String((await det({ asset: road._id }))._id) }, 'viewer')).status).toBe(403);
  });
  it('proposals from a photo-triggered run still need a human decision', async () => {
    const d = await det({ asset: road._id }); const started = await from({ detectionId: String(d._id), useLlm: false });
    const run = (await get(started.body._id)).body;
    expect(run.proposedActions.length).toBeGreaterThan(0);
    for (const a of run.proposedActions) expect(a.status).toBe('pending');
    expect(await (await import('../src/models/MaintenanceTask.js')).MaintenanceTask.countDocuments()).toBe(0);
  });
});
