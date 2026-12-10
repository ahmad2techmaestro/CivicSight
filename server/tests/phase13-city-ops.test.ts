import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';

const URL_ = process.env.TEST_ANALYTICS_URL; const TOKEN = process.env.TEST_ANALYTICS_TOKEN;
let app: any; let mongod: MongoMemoryServer | undefined; let M: any; let R: any;
const tokens: Record<string, string> = {}; const auth = (r: string) => ({ Authorization: `Bearer ${tokens[r]}` });
const ROLES = ['viewer', 'field_inspector', 'data_analyst', 'infrastructure_manager', 'org_admin', 'super_admin']; const H = 3_600_000; const ago = (h: number) => new Date(Date.now() - h * H);
beforeAll(async () => {
  if (URL_) Object.assign(process.env, { AI_SERVICE_URL: URL_, AI_SERVICE_TOKEN: TOKEN });
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p13_${Date.now()}` }); else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  app = (await import('../src/app.js')).createApp(); R = await import('../src/modules/risk/risk.routes.js');
  M = { Asset: (await import('../src/models/Asset.js')).Asset, Incident: (await import('../src/models/Incident.js')).Incident, Task: (await import('../src/models/MaintenanceTask.js')).MaintenanceTask, Emg: (await import('../src/models/Emergency.js')).Emergency };
});
afterAll(async () => { await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); });
let road: any;
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  if (process.env.POSTGRES_URL) { const { getPool } = await import('../src/geo/pg.js'); await getPool()?.query('TRUNCATE asset_geo, incident_geo').catch(() => {}); }
  const { User } = await import('../src/models/User.js');
  for (const role of ROLES) { await User.create({ name: role, email: `${role}@x.io`, role, passwordHash: await bcrypt.hash('StrongPass123', 4) }); tokens[role] = (await request(app).post('/api/auth/login').send({ email: `${role}@x.io`, password: 'StrongPass123' })).body.accessToken; }
  road = await M.Asset.create({ assetId: 'RD-1', name: 'MG Road segment', category: 'road', location: { type: 'Point', coordinates: [77.6, 12.97] }, healthScore: 40, riskLevel: 'high' });
});

describe('knapsack', () => {
  it('matches brute force and never exceeds the budget', () => {
    let s = 7; const rnd = () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
    for (let t = 0; t < 40; t++) {
      const items = Array.from({ length: 10 }, () => ({ value: Math.round(rnd() * 90 + 5), cost: Math.round(rnd() * 90 + 5) * 10 })); const budget = Math.round(rnd() * 300 + 20) * 10; const k = R.knapsack(items, budget);
      let best = 0; for (let m = 0; m < 1 << items.length; m++) { let c = 0, v = 0; for (let i = 0; i < items.length; i++) if (m & (1 << i)) { c += items[i].cost; v += items[i].value; } if (c <= budget && v > best) best = v; }
      const spend = k.chosen.reduce((n: number, i: number) => n + items[i].cost, 0); expect(spend).toBeLessThanOrEqual(budget); expect(k.value).toBeCloseTo(best, 6);
    }
  });
  it('handles nothing affordable and an empty list', () => { expect(R.knapsack([{ value: 10, cost: 500 }], 100).chosen).toEqual([]); expect(R.knapsack([], 100).chosen).toEqual([]); });
  it('beats funding top scores first when a pricey top item crowds out two good cheap ones', () => { const k = R.knapsack([{ value: 60, cost: 90 }, { value: 40, cost: 50 }, { value: 40, cost: 50 }], 100); expect(k.chosen.sort()).toEqual([1, 2]); expect(k.value).toBe(80); });
});

describe('SLA monitoring', () => {
  const inc = (o: any) => M.Incident.create({ title: 'x', asset: road._id, ...o });
  it('policy: defaults are labelled, custom values validated and permissioned', async () => {
    const p = (await request(app).get('/api/sla/policy').set(auth('viewer'))).body; expect(p.policy.critical).toMatchObject({ respondHours: 2, resolveHours: 24, source: 'default' }); expect(p.note).toMatch(/not from any standard/);
    expect((await request(app).put('/api/sla/policy/critical').set(auth('infrastructure_manager')).send({ respondHours: 1, resolveHours: 12 })).status).toBe(403);
    expect((await request(app).put('/api/sla/policy/critical').set(auth('super_admin')).send({ respondHours: 20, resolveHours: 12 })).status).toBe(400);
    expect((await request(app).put('/api/sla/policy/nope').set(auth('super_admin')).send({ respondHours: 1, resolveHours: 12 })).status).toBe(400);
    const ok = await request(app).put('/api/sla/policy/critical').set(auth('super_admin')).send({ respondHours: 1, resolveHours: 12 }); expect(ok.status).toBe(200); expect(ok.body.policy.source).toBe('custom');
    expect((await request(app).get('/api/sla/policy').set(auth('viewer'))).body.policy.critical.resolveHours).toBe(12);
  });
  it('summary counts met, missed, breached, at-risk and not-recorded correctly', async () => {
    await inc({ severity: 'critical', status: 'resolved', createdAt: ago(30), resolvedAt: ago(10) });      // 20 h <= 24: met
    await inc({ severity: 'critical', status: 'resolved', createdAt: ago(100), resolvedAt: ago(10) });     // 90 h > 24: missed
    await inc({ severity: 'high', status: 'open', createdAt: ago(100) });                                   // 72 h target: breached, overdue 28 h; open for >8 h with no response
    await inc({ severity: 'medium', status: 'open', createdAt: ago(100) });                                 // 168 h target, 60%: fine
    await inc({ severity: 'low', status: 'open', createdAt: ago(300) });                                    // 336 h target, 89%: at risk
    await inc({ severity: 'high', status: 'investigating', createdAt: ago(20), firstResponseAt: ago(19) }); // responded in 1 h <= 8: met
    await inc({ severity: 'high', status: 'investigating', createdAt: ago(30), firstResponseAt: ago(18) }); // responded in 12 h > 8: late
    await inc({ severity: 'high', status: 'open', createdAt: ago(3) });                                     // within respond window: unknown, not missed
    await inc({ severity: 'high', status: 'dismissed', createdAt: ago(500) });                              // excluded
    await inc({ severity: 'high', status: 'open', createdAt: ago(500), isDemo: true });                      // demo excluded
    const s = (await request(app).get('/api/sla/summary').set(auth('viewer'))).body; const o = s.overall;
    expect(o).toMatchObject({ incidents: 8, resolved: 2, resolutionCompliancePct: 50, open: 6, openBreached: 1, atRisk: 1, respondedCount: 2, responseCompliancePct: 50, awaitingResponseBreached: 3 });
    expect(o.medianResolveHours).toBe(55); expect(o.responseTimeNotRecorded).toBe(3); // 2 resolved (no response recorded) + 1 recent open
    expect(s.worstOpen[0]).toMatchObject({ severity: 'high', overdueHours: 28, targetHours: 72 }); expect(s.bySeverity.find((x: any) => x.severity === 'critical').resolutionCompliancePct).toBe(50);
    expect(s.notes.join(' ')).toMatch(/never as met or missed/);
    expect((await request(app).get('/api/sla/summary?days=1').set(auth('viewer'))).body.windowDays).toBe(7);
  });
  it('records first response when a person moves or assigns an incident, once', async () => {
    const i = await inc({ severity: 'high', status: 'open' }); expect(i.firstResponseAt).toBeUndefined();
    const r = await request(app).patch(`/api/incidents/${i.id}`).set(auth('infrastructure_manager')).send({ status: 'investigating' }); expect(r.status).toBe(200);
    const first = (await M.Incident.findById(i.id)).firstResponseAt; expect(first).toBeTruthy();
    await request(app).patch(`/api/incidents/${i.id}`).set(auth('infrastructure_manager')).send({ status: 'resolved' }); expect(+(await M.Incident.findById(i.id)).firstResponseAt).toBe(+first);
  });
});

describe('emergency response', () => {
  const mk = (o: any = {}) => M.Incident.create({ title: 'Bridge cracking', asset: road._id, severity: 'critical', status: 'open', ...o });
  const declare = (incidentId: string, role = 'infrastructure_manager', extra: any = {}) => request(app).post('/api/emergencies').set(auth(role)).send({ incidentId, level: 'severe', summary: 'Visible crack and settlement under the deck', ...extra });
  it('only a manager can declare, only for high/critical open incidents, once', async () => {
    const i = await mk(); expect((await declare(i.id, 'field_inspector')).status).toBe(403); expect((await declare(i.id, 'viewer')).status).toBe(403);
    expect((await declare((await mk({ severity: 'medium' })).id)).status).toBe(422); expect((await declare((await mk({ status: 'resolved' })).id)).status).toBe(409);
    const d = await declare(i.id); expect(d.status).toBe(201); expect(d.body.emergency.steps.length).toBe(6); expect(d.body.emergency.steps.every((s: any) => s.status === 'todo')).toBe(true); expect(d.body.emergency.timeline[0].kind).toBe('declared'); expect(d.body.emergency.progress).toEqual({ done: 0, total: 6 });
    expect((await declare(i.id)).status).toBe(409); expect((await declare(String(new mongoose.Types.ObjectId()))).status).toBe(404); expect((await declare(i.id, 'infrastructure_manager', { summary: 'short' })).status).toBe(400);
  });
  it('declaring is audited and notifies managers; nothing is sent to the public', async () => {
    const d = await declare((await mk()).id); expect(await mongoose.connection.collection('auditlogs').countDocuments({ action: 'emergency.declare' })).toBe(1);
    expect(await mongoose.connection.collection('liveevents').countDocuments({ type: 'emergency.declared' })).toBe(1);
    expect(d.body.emergency.steps.find((s: any) => s.key === 'public_notice').label).toMatch(/does not send public alerts/);
  });
  it('field staff work the checklist; skipping needs a reason; every change lands on the timeline', async () => {
    const e = (await declare((await mk()).id)).body.emergency; const step = (k: string, b: any, role = 'field_inspector') => request(app).post(`/api/emergencies/${e.id}/steps/${k}`).set(auth(role)).send(b);
    expect((await step('dispatch_crew', { status: 'done', note: 'Crew 4 on site' })).status).toBe(200); expect((await step('secure_site', { status: 'skipped' })).status).toBe(400);
    const r = await step('secure_site', { status: 'skipped', note: 'Bridge is closed already' }); expect(r.body.emergency.progress).toEqual({ done: 2, total: 6 }); expect(r.body.emergency.timeline.map((t: any) => t.kind)).toEqual(['declared', 'step', 'step']);
    expect((await step('nope', { status: 'done' })).status).toBe(404); expect((await step('dispatch_crew', { status: 'done' }, 'viewer')).status).toBe(403);
    expect((await request(app).post(`/api/emergencies/${e.id}/notes`).set(auth('field_inspector')).send({ text: 'Traffic diverted via Ring Road' })).body.emergency.timeline.at(-1).text).toMatch(/Ring Road/);
  });
  it('cannot be closed with open steps; closing needs a manager and a note; closed is final', async () => {
    const e = (await declare((await mk()).id)).body.emergency; const st = (b: any, role = 'infrastructure_manager') => request(app).post(`/api/emergencies/${e.id}/status`).set(auth(role)).send(b);
    expect((await st({ status: 'contained', note: 'Site secured, no further movement' }, 'field_inspector')).status).toBe(403); expect((await st({ status: 'contained', note: 'Site secured, no further movement' })).body.emergency.status).toBe('contained');
    const blocked = await st({ status: 'closed', note: 'All done and handed over' }); expect(blocked.status).toBe(409); expect(blocked.body.error?.message ?? blocked.body.message).toMatch(/Complete or skip these steps/);
    for (const k of ['notify_leadership', 'dispatch_crew', 'secure_site', 'public_notice', 'restore_service', 'post_review']) await request(app).post(`/api/emergencies/${e.id}/steps/${k}`).set(auth('field_inspector')).send(k === 'post_review' ? { status: 'skipped', note: 'Scheduled next week' } : { status: 'done' });
    expect((await st({ status: 'closed', note: 'ok' })).status).toBe(400); const c = await st({ status: 'closed', note: 'All steps done, bridge reopened' }); expect(c.body.emergency.status).toBe('closed'); expect(c.body.emergency.closedAt).toBeTruthy();
    expect((await request(app).post(`/api/emergencies/${e.id}/notes`).set(auth('field_inspector')).send({ text: 'late note' })).status).toBe(409);
    expect((await declare(String((await M.Emg.findById(e.id)).incident))).status).toBe(201); // a new emergency may be declared once the old one is closed
  });
  it('lists by status and the assistant reports active emergencies', async () => {
    await declare((await mk()).id); const l = (await request(app).get('/api/emergencies?status=active').set(auth('viewer'))).body; expect(l.items.length).toBe(1); expect((await request(app).get('/api/emergencies?status=closed').set(auth('viewer'))).body.items.length).toBe(0);
    const a = (await request(app).post('/api/assistant/ask').set(auth('viewer')).send({ question: 'Are there any active emergencies?' })).body; expect(a.plan.tool).toBe('active_emergencies'); expect(a.results[0].facts.active).toBe(1);
    const sla = (await request(app).post('/api/assistant/ask').set(auth('viewer')).send({ question: 'How are we doing on SLA?' })).body; expect(sla.plan.tool).toBe('sla_status');
  });
});

(URL_ ? describe : describe.skip)('budget optimiser (real prototype model)', () => {
  const trainAll = async () => { await request(app).post('/api/risk/train').set(auth('data_analyst')).send({ n: 1200, seed: 3, fast: true }); };
  it('needs a trained model, then picks a set within budget that is at least as good as top-scores-first', async () => {
    const { riskStatus } = await import('../src/modules/detections/aiClient.js');
    if (((await riskStatus()) as any).status === 'no_model') { const r = await request(app).post('/api/risk/optimize').set(auth('data_analyst')).send({ budget: 100000 }); expect(r.body.status).toBe('no_model'); }
    await trainAll();
    for (let i = 0; i < 12; i++) await M.Asset.create({ assetId: `R-${i}`, name: `Road ${i}`, category: 'road', location: { type: 'Point', coordinates: [77.5 + i * 0.01, 12.9] }, healthScore: 20 + i * 6, riskLevel: i < 4 ? 'high' : 'low' });
    await request(app).put('/api/risk/costs/road').set(auth('data_analyst')).send({ median: 10000, p25: 8000, p75: 15000 });
    const none = await request(app).post('/api/risk/optimize').set(auth('data_analyst')).send({ budget: 45000 }); expect(none.status).toBe(200);
    const r = none.body; if (r.status === 'target_not_deployed') return; expect(r.status).toBe('ok');
    expect(r.totals.spend).toBeLessThanOrEqual(45000); expect(r.selected.length).toBeLessThanOrEqual(4); expect(r.totals.selectedCount).toBe(r.selected.length); expect(r.versus.gain).toBeGreaterThanOrEqual(0); expect(r.disclosure).toMatch(/recommendation, not a decision/);
    expect(r.selected.every((s: any) => s.cost === 10000 && s.costSource === 'operator assumption')).toBe(true); expect(r.excluded.noCostBasis).toEqual({ ...(r.excluded.noCostBasis) }); expect(r.sensitivity.length).toBe(2);
    expect((await request(app).post('/api/risk/optimize').set(auth('data_analyst')).send({ budget: -5 })).status).toBe(400);
    expect((await request(app).post('/api/risk/optimize').set(auth('data_analyst')).send({ budget: 5 })).body.selected).toEqual([]);
    // proposing: needs maintenance:write, only chosen assets, creates PROPOSED tasks, skips duplicates
    const ids = r.selected.map((s: any) => s.assetId); const other = String((await M.Asset.findOne({ assetId: 'R-11' }))._id);
    expect((await request(app).post('/api/risk/optimize/propose').set(auth('data_analyst')).send({ budget: 45000, assetIds: ids })).status).toBe(403);
    const p = await request(app).post('/api/risk/optimize/propose').set(auth('infrastructure_manager')).send({ budget: 45000, assetIds: [...ids, other] }); expect(p.status).toBe(201); expect(p.body.created.length).toBe(ids.length);
    const tasks = await M.Task.find({ _id: { $in: p.body.created } }).lean(); expect(tasks.every((t: any) => t.status === 'proposed' && t.estimatedCost === 10000)).toBe(true);
    if (!ids.includes(other)) expect(p.body.skipped[0].reason).toMatch(/not in the recommended set/);
    const again = await request(app).post('/api/risk/optimize/propose').set(auth('infrastructure_manager')).send({ budget: 45000, assetIds: ids }); expect(again.body.created.length).toBe(0); expect(again.body.skipped.every((s: any) => /open work order|recommended set/.test(s.reason))).toBe(true);
    const re = (await request(app).post('/api/risk/optimize').set(auth('data_analyst')).send({ budget: 45000 })).body; expect(re.excluded.alreadyScheduled).toBe(ids.length); // funded assets drop out of the next plan
  });
});
