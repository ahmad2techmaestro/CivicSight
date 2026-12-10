import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';

let llm: http.Server; let llmReply = ''; let llmCalls = 0;
let app: any; let mongod: MongoMemoryServer | undefined; let env: any; let M: any;
const tokens: Record<string, string> = {}; const auth = (r: string) => ({ Authorization: `Bearer ${tokens[r]}` });
const ROLES = ['viewer', 'field_inspector', 'data_analyst', 'infrastructure_manager'];
const DAY = 86_400_000; const ago = (d: number) => new Date(Date.now() - d * DAY);

beforeAll(async () => {
  llm = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { llmCalls++; res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ content: [{ type: 'text', text: llmReply }] })); }); });
  await new Promise<void>((r) => llm.listen(0, '127.0.0.1', r));
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p7b_${Date.now()}` });
  else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  env = (await import('../src/config/env.js')).env; app = (await import('../src/app.js')).createApp();
  M = { Asset: (await import('../src/models/Asset.js')).Asset, Incident: (await import('../src/models/Incident.js')).Incident, Task: (await import('../src/models/MaintenanceTask.js')).MaintenanceTask, Run: (await import('../src/models/AgentRun.js')).AgentRun, Know: (await import('../src/models/Knowledge.js')).KnowledgeDoc };
});
afterAll(async () => { await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); llm.close(); });

let road: any; let drain: any; let userIds: Record<string, string> = {};
beforeEach(async () => {
  env.LLM_API_KEY = undefined; env.LLM_MODEL = undefined; llmCalls = 0;
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  // The PostGIS mirror is shared across test files and runs; rows from other data would otherwise show up as 'nearby' records.
  if (process.env.POSTGRES_URL) { const { getPool } = await import('../src/geo/pg.js'); await getPool()?.query('TRUNCATE asset_geo, incident_geo').catch(() => {}); }
  const { User } = await import('../src/models/User.js');
  for (const role of ROLES) { const u = await User.create({ name: role, email: `${role}@x.io`, role, passwordHash: await bcrypt.hash('StrongPass123', 4) }); userIds[role] = u.id; tokens[role] = (await request(app).post('/api/auth/login').send({ email: `${role}@x.io`, password: 'StrongPass123' })).body.accessToken; }
  road = await M.Asset.create({ assetId: 'RD-1', name: 'MG Road segment', category: 'road', location: { type: 'Point', coordinates: [77.6, 12.97] }, healthScore: 45, riskLevel: 'high' });
  drain = await M.Asset.create({ assetId: 'DR-1', name: 'MG Road culvert', category: 'drainage', location: { type: 'Point', coordinates: [77.6012, 12.97] }, healthScore: 30, riskLevel: 'high' });
  for (const [d, t] of [[300, 'Pothole cluster'], [200, 'Pothole reopened'], [20, 'Cracking and ponding']] as const) await M.Incident.create({ title: t, asset: road._id, severity: d === 20 ? 'high' : 'medium', status: d === 20 ? 'open' : 'resolved', createdAt: ago(d) });
  await M.Task.create({ asset: road._id, title: 'Patch potholes', status: 'completed', completedAt: ago(215), createdAt: ago(260) });
});
const start = (body: Record<string, unknown> = {}, role = 'infrastructure_manager') => request(app).post('/api/agents/investigations').set(auth(role)).send({ assetId: road.id, question: 'Why does this road keep getting damaged?', ...body });
const get = (id: string, role = 'infrastructure_manager') => request(app).get(`/api/agents/investigations/${id}`).set(auth(role));
const decide = (id: string, act: string, d: string, role = 'infrastructure_manager') => request(app).post(`/api/agents/investigations/${id}/actions/${act}/decision`).set(auth(role)).send({ decision: d });

describe('agent investigations', () => {
  it('enforces permissions', async () => {
    expect((await start({}, 'viewer')).status).toBe(403);
    expect((await request(app).get('/api/agents/status')).status).toBe(401);
    expect((await request(app).get('/api/agents/status').set(auth('field_inspector'))).body.canApprove).toBe(false);
  });

  it('runs the full plan, classifies findings and reports gaps honestly', async () => {
    const r = await start(); expect(r.status).toBe(202);
    const run = (await get(r.body._id)).body;
    expect(['awaiting_approval', 'partial']).toContain(run.status);
    const cls = new Set(run.findings.map((f: any) => f.cls));
    expect(cls.has('historical_observation')).toBe(true);
    // recurrence after repair and weak nearby drainage give probable explanations, each citing findings
    const prob = run.findings.filter((f: any) => f.cls === 'probable_explanation'); expect(prob.length).toBeGreaterThanOrEqual(2);
    for (const f of prob) expect(f.support.length).toBeGreaterThan(0);
    // no weather evidence, no media, no AI service: these must be stated as gaps, not invented
    const gaps = run.gaps.map((g: any) => g.reason).join(' | ');
    expect(gaps).toMatch(/No analysed images/); expect(gaps).toMatch(/No traffic observations/); expect(gaps).toMatch(/No weather evidence/); expect(gaps).toMatch(/knowledge base is empty/);
    expect(run.findings.some((f: any) => f.cls === 'model_prediction')).toBe(false);
    expect(run.report.markdown).toContain('## Verified facts'); expect(run.report.markdown).toContain('Missing data and limits');
    expect(run.narrative.status).toBe('not_configured');
    expect(run.steps.map((s: any) => s.agent)).toContain('civic_report');
  });

  it('skips agents the requester may not use and records why', async () => {
    const run = (await get((await start({}, 'field_inspector')).body._id, 'field_inspector')).body;
    expect(run.gaps.some((g: any) => g.agent === 'predictive' && /analytics:read/.test(g.reason))).toBe(true);
    expect(run.steps.find((s: any) => s.agent === 'predictive').status).toBe('skipped');
  });

  it('proposals need a person: reject does nothing, approve creates a PROPOSED task, double decision is 409', async () => {
    const id = (await start()).body._id; const run = (await get(id)).body;
    const task = run.proposedActions.find((a: any) => a.type === 'maintenance_task'); const note = run.proposedActions.find((a: any) => a.type === 'notification');
    expect(task.status).toBe('pending'); expect(await M.Task.countDocuments({ status: 'proposed' })).toBe(0);
    expect((await decide(id, task.id, 'approve', 'field_inspector')).status).toBe(403);
    expect((await decide(id, note.id, 'reject')).status).toBe(200);
    const ok = await decide(id, task.id, 'approve'); expect(ok.status).toBe(200);
    const t = await M.Task.findOne({ title: task.title }); expect(t.status).toBe('proposed'); expect(t.approvedBy).toBeUndefined();
    expect((await decide(id, task.id, 'approve')).status).toBe(409);
    for (const a of (await get(id)).body.proposedActions.filter((x: any) => x.status === 'pending')) expect((await decide(id, a.id, 'reject')).status).toBe(200);
    expect((await get(id)).body.status).toBe('completed');
  });

  // The claim is a single-document conditional update, atomic on MongoDB. FerretDB (used in this sandbox) does not guarantee that, so skip there.
  it.skipIf(!!process.env.TEST_MONGODB_URI)('concurrent approvals execute once', async () => {
    const id = (await start()).body._id; const task = (await get(id)).body.proposedActions.find((a: any) => a.type === 'maintenance_task');
    const rs = await Promise.all([decide(id, task.id, 'approve'), decide(id, task.id, 'approve')]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await M.Task.countDocuments({ title: task.title })).toBe(1);
  });

  it('does not propose a duplicate when an open task exists', async () => {
    await M.Task.create({ asset: road._id, title: 'Existing', status: 'approved' });
    const run = (await get((await start()).body._id)).body;
    expect(run.proposedActions.filter((a: any) => a.type === 'maintenance_task').some((a: any) => /Root-cause/.test(a.title))).toBe(false);
  });

  it('resume skips finished agents and re-runs only missing ones', async () => {
    const id = (await start()).body._id;
    const before = await M.Run.findById(id); const n = before.findings.length;
    before.status = 'failed'; before.done = before.done.filter((d: string) => d !== 'traffic'); before.steps.find((s: any) => s.agent === 'traffic').status = 'failed'; await before.save();
    const r = await request(app).post(`/api/agents/investigations/${id}/resume`).set(auth('infrastructure_manager')); expect(r.status).toBe(202);
    const after = (await get(id)).body; expect(after.steps.find((s: any) => s.agent === 'traffic').status).toBe('ok');
    expect(after.findings.length).toBe(n);       // analysis etc. were not repeated
    expect((await request(app).post(`/api/agents/investigations/${id}/resume`).set(auth('infrastructure_manager'))).status).toBe(409);
  });

  it('uses the LLM only when configured and discards uncited or invented statements', async () => {
    env.LLM_API_KEY = 'k'; env.LLM_MODEL = 'test-model'; env.LLM_BASE_URL = `http://127.0.0.1:${(llm.address() as any).port}`;
    llmReply = 'The road has recorded incidents [F2]. Damage will cost 9999 rupees [F2]. Everything is fine. The asset has a risk level of high [F1].';
    const run = (await get((await start()).body._id)).body;
    expect(llmCalls).toBe(1); expect(run.narrative.status).toBe('ok');
    expect(run.narrative.text).toContain('[F2]'); expect(run.narrative.text).not.toContain('9999'); expect(run.narrative.text).not.toContain('Everything is fine');
    llmReply = 'Nothing cited here at all.';
    const r2 = (await get((await start()).body._id)).body; expect(r2.narrative.status).toBe('rejected'); expect(r2.report.markdown).toContain('Investigation:');
    const r3 = (await get((await start({ useLlm: false })).body._id)).body; expect(r3.narrative.status).toBe('not_requested');
  });

  it('external fetch is off unless explicitly requested', async () => {
    const run = (await get((await start()).body._id)).body;
    expect(run.gaps.some((g: any) => /external fetching was not enabled/.test(g.reason))).toBe(true);
  });

  it('cites knowledge passages as references, not facts', async () => {
    const { chunkText } = await import('../src/modules/knowledge/search.js'); void chunkText;
    const text = 'Blocked road drains cause water to pond on the carriageway. Ponding water weakens the sub-base and leads to potholes. Clear gully pots and inspect drainage before repairing damage to the road.';
    const up = await request(app).post('/api/knowledge/documents').set(auth('infrastructure_manager')).field('title', 'Drain fixture').field('publisher', 'Test Org').field('licence', 'Test').field('text', text); expect(up.status).toBe(201);
    const run = (await get((await start()).body._id)).body;
    expect(run.references.length).toBeGreaterThan(0); expect(run.references[0].citation).toContain('Test Org');
    expect(run.findings.some((f: any) => f.text.includes('sub-base'))).toBe(false);
  });
});
