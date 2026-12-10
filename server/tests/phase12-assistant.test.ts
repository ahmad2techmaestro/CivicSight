import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';

let llm: http.Server; let llmMode: 'tool' | 'down' = 'tool'; let llmCalls = 0; let llmFinal = '';
let app: any; let mongod: MongoMemoryServer | undefined; let env: any; let M: any; let V: any;
const tokens: Record<string, string> = {}; const auth = (r: string) => ({ Authorization: `Bearer ${tokens[r]}` });
const ROLES = ['viewer', 'field_inspector', 'data_analyst', 'infrastructure_manager']; const DAY = 86_400_000; const ago = (d: number) => new Date(Date.now() - d * DAY);
beforeAll(async () => {
  llm = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { llmCalls++; if (llmMode === 'down') { res.writeHead(500); return res.end('{}'); } const body = JSON.parse(b); res.writeHead(200, { 'content-type': 'application/json' });
    const hasResult = JSON.stringify(body.messages).includes('tool_result');
    res.end(JSON.stringify(hasResult ? { stop_reason: 'end_turn', content: [{ type: 'text', text: llmFinal }] } : { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tu1', name: 'critical_issues', input: {} }] })); }); });
  await new Promise<void>((r) => llm.listen(0, '127.0.0.1', r));
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p12_${Date.now()}` }); else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  env = (await import('../src/config/env.js')).env; app = (await import('../src/app.js')).createApp(); V = await import('../src/modules/assistant/assistant.routes.js');
  M = { Asset: (await import('../src/models/Asset.js')).Asset, Incident: (await import('../src/models/Incident.js')).Incident, Task: (await import('../src/models/MaintenanceTask.js')).MaintenanceTask, Fence: (await import('../src/models/Geofence.js')).Geofence, Dept: (await import('../src/models/Department.js')).Department };
});
afterAll(async () => { await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); llm.close(); });
let a1: any; let a2: any; let a3: any; let br: any;
beforeEach(async () => {
  env.LLM_API_KEY = undefined; env.LLM_MODEL = undefined; llmCalls = 0; llmMode = 'tool';
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  const { User } = await import('../src/models/User.js');
  for (const role of ROLES) { await User.create({ name: role, email: `${role}@x.io`, role, passwordHash: await bcrypt.hash('StrongPass123', 4) }); tokens[role] = (await request(app).post('/api/auth/login').send({ email: `${role}@x.io`, password: 'StrongPass123' })).body.accessToken; }
  // Zone "Old Town" covers 77.59–77.61 x 12.96–12.98. a1 and a2 are inside; a3 is far away (grid cell).
  await M.Fence.create({ name: 'Old Town', ring: [77.59, 12.96, 77.61, 12.96, 77.61, 12.98, 77.59, 12.98], active: true });
  a1 = await M.Asset.create({ assetId: 'RD-1', name: 'MG Road segment', category: 'road', location: { type: 'Point', coordinates: [77.6, 12.97] }, healthScore: 30, riskLevel: 'critical' });
  a2 = await M.Asset.create({ assetId: 'RD-2', name: 'Church Street', category: 'road', location: { type: 'Point', coordinates: [77.602, 12.972] }, healthScore: 80, riskLevel: 'low' });
  a3 = await M.Asset.create({ assetId: 'RD-3', name: 'Outer Ring Road', category: 'road', location: { type: 'Point', coordinates: [77.9, 13.3] }, healthScore: 55, riskLevel: 'moderate' });
  br = await M.Asset.create({ assetId: 'BR-1', name: 'Canal Bridge', category: 'bridge', location: { type: 'Point', coordinates: [77.6, 12.97] }, healthScore: 45, riskLevel: 'high' });
  const inc = (asset: any, severity: string, status: string, days: number, extra: any = {}) => M.Incident.create({ title: `Pothole ${severity}`, asset: asset._id, severity, status, createdAt: ago(days), ...extra });
  await inc(a1, 'critical', 'open', 40); await inc(a1, 'high', 'open', 5); await inc(a1, 'medium', 'resolved', 20, { resolvedAt: ago(3) }); await inc(a2, 'low', 'open', 10); await inc(a3, 'high', 'open', 2); await inc(br, 'critical', 'investigating', 8);
  await inc(a1, 'medium', 'open', 45, { source: 'complaint', channel: 'phone', title: 'Water ponding near junction' }); await inc(a2, 'low', 'open', 3, { source: 'complaint', channel: 'citizen_app', title: 'Streetlight not working' });
  await M.Task.create({ asset: a1._id, title: 'Patch', status: 'approved', estimatedCost: 50_000 }); await M.Task.create({ asset: a3._id, title: 'Resurface', status: 'proposed' }); await M.Task.create({ asset: a2._id, title: 'Old patch', status: 'completed', completedAt: ago(30), actualCost: 12_000 });
});
const ask = (question: string, extra: any = {}, role = 'infrastructure_manager') => request(app).post('/api/assistant/ask').set(auth(role)).send({ question, ...extra });

describe('records-only assistant: the six example questions', () => {
  it('status says records_only and lists tools', async () => {
    const s = (await request(app).get('/api/assistant/status').set(auth('viewer'))).body; expect(s.mode).toBe('records_only'); expect(s.tools.map((t: any) => t.id)).toEqual(expect.arrayContaining(['area_road_damage', 'critical_issues', 'monthly_report', 'asset_summary'])); expect(s.suggestions.hi.length).toBe(6);
    expect((await request(app).get('/api/assistant/status')).status).toBe(401);
  });
  it('highest road damage areas: groups by zone, then grid, with correct weights', async () => {
    const r = (await ask('Which areas have the highest road damage?')).body; expect(r.plan.tool).toBe('area_road_damage'); const t = r.results[0].table.rows;
    // Old Town: a1 (critical 4 + high 3 + medium 2 [+ complaint medium 2]) + a2 (low 1 [+ complaint low 1]) = 13 weighted, 7 reports; grid cell for a3: high 3.
    expect(t[0].area).toBe('Old Town'); expect(t[0].weighted).toBe(13); expect(t[0].reports).toBe(6); expect(t[0].roads).toBe(2); expect(t[0].avgHealth).toBe(55); expect(t[1].weighted).toBe(3); expect(t[1].area).toMatch(/grid/);
    expect(r.results[0].notes.join(' ')).toMatch(/90 days/);
  });
  it('critical issues: open critical/high only, critical first', async () => {
    const r = (await ask('Show all critical infrastructure issues.')).body; expect(r.plan.tool).toBe('critical_issues'); const x = r.results[0];
    expect(x.facts).toMatchObject({ total: 4, critical: 2, high: 2 }); expect(x.table.rows[0].severity).toBe('critical'); expect(x.table.rows.every((row: any) => ['critical', 'high'].includes(row.severity))).toBe(true); expect(x.table.rows[0].age).toBeGreaterThanOrEqual(39);
  });
  it('roads needing immediate maintenance: explains why and marks existing work orders', async () => {
    const r = (await ask('Which roads require immediate maintenance?')).body; expect(r.plan.tool).toBe('immediate_maintenance'); const rows = r.results[0].table.rows;
    expect(rows[0].asset).toContain('MG Road'); expect(rows[0].why).toMatch(/risk critical/); expect(rows[0].why).toMatch(/health 30/); expect(rows[0].status).toBe('work order open');
    const outer = rows.find((x: any) => x.asset.includes('Outer')); expect(outer.status).toBe('work order open'); expect(rows.find((x: any) => x.asset.includes('Church'))).toBeUndefined(); // healthy, low risk, only a low incident
    expect(r.results[0].notes[0]).toMatch(/not a prediction/);
  });
  it('unresolved complaints: counts, ages and themes', async () => {
    const r = (await ask('Summarize all unresolved complaints.')).body; expect(r.plan.tool).toBe('unresolved_complaints'); const f = r.results[0].facts;
    expect(f.total).toBe(2); expect(f.age).toMatchObject({ under7: 1, over30: 1 }); expect(f.byChannel).toEqual({ phone: 1, citizen_app: 1 }); expect(f.themes['water / drainage']).toBe(1); expect(f.themes['lighting']).toBe(1); expect(f.oldestAgeDays).toBeGreaterThanOrEqual(44);
  });
  it('estimated maintenance budget: sums recorded costs and says what is missing', async () => {
    const r = (await ask('What is the estimated maintenance budget?')).body; expect(r.plan.tool).toBe('budget_estimate'); const f = r.results[0].facts;
    expect(f).toMatchObject({ openTasks: 2, openTasksWithCost: 1, openTasksWithoutCost: 1, committed: 50000, completedLast12Months: 1, spentLast12Months: 12000 }); expect(r.results[0].notes.join(' ')).toMatch(/not a forecast/);
  });
  it('monthly report: counts the requested month from records', async () => {
    const now = new Date(); const ym = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const r = (await ask(`Generate monthly infrastructure report for ${ym}`)).body; expect(r.plan.tool).toBe('monthly_report'); const x = r.results[0];
    expect(x.facts.month).toBe(ym); expect(x.markdown).toContain('# CivicSight infrastructure report'); expect(x.markdown).toContain('nothing is estimated');
    const direct = await M.Incident.countDocuments({ createdAt: { $gte: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), $lt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)) } }); expect(x.facts.incidentsOpened).toBe(direct);
    const last = (await ask('Generate monthly report for last month')).body.results[0].facts.month; expect(last).not.toBe(ym);
  });
});

describe('records-only assistant: other abilities', () => {
  it('Hindi questions route correctly and answer in Hindi', async () => {
    const r = (await ask('सभी गंभीर अवसंरचना समस्याएँ दिखाओ')).body; expect(r.lang).toBe('hi'); expect(r.plan.tool).toBe('critical_issues'); expect(r.results[0].title).toBe('खुले गंभीर और उच्च-गंभीरता वाले मामले'); expect(r.results[0].summary[0]).toMatch(/4 खुले मामले/); expect(r.results[0].table.columns[0].label).toBe('टिकट');
    expect((await ask('अनुमानित रखरखाव बजट कितना है?')).body.plan.tool).toBe('budget_estimate'); expect((await ask('किन सड़कों की तुरंत मरम्मत चाहिए?')).body.plan.tool).toBe('immediate_maintenance'); expect((await ask('सभी अनसुलझी शिकायतों का सारांश दो।')).body.plan.tool).toBe('unresolved_complaints'); expect((await ask('किन क्षेत्रों में सड़क क्षति सबसे ज़्यादा है?')).body.plan.tool).toBe('area_road_damage');
  });
  it('Hinglish and an explicit language override work', async () => {
    expect((await ask('critical issues dikhao', { lang: 'hi' })).body.lang).toBe('hi'); expect((await ask('सभी गंभीर समस्याएँ दिखाओ', { lang: 'en' })).body.lang).toBe('en');
  });
  it('follow-ups reuse the previous tool with new filters', async () => {
    const first = (await ask('Which roads require immediate maintenance?')).body; const f = (await ask('what about bridges?', { context: first.plan })).body;
    expect(f.plan).toMatchObject({ tool: 'immediate_maintenance', via: 'followup' }); expect(f.plan.args.category).toBe('bridge'); expect(f.results[0].table.rows[0].asset).toContain('Canal Bridge');
    const g = (await ask('top 1 only', { context: first.plan })).body; expect(g.results[0].table.rows.length).toBe(1);
    const none = (await ask('what about bridges?')).body; expect(none.plan).toBeNull(); expect(none.results).toEqual([]); expect(none.note).toMatch(/could not map/);
  });
  it('dashboard questions: counts by field with chart data', async () => {
    const r = (await ask('How many assets by category?')).body; expect(r.plan.tool).toBe('count_by'); expect(r.results[0].facts.groups).toEqual({ road: 3, bridge: 1 }); expect(r.results[0].chart.values.reduce((a: number, b: number) => a + b, 0)).toBe(4);
    const s = (await ask('incidents breakdown by status')).body.results[0].facts.groups; expect(s.open).toBe(6); expect(s.investigating).toBe(1); expect(s.resolved).toBe(1);
  });
  it('AI inspection summary restates records for one asset, and says when there is none', async () => {
    await M.Asset.updateOne({ _id: a1._id }, { healthHistory: [{ score: 70, at: ago(200), source: 'inspection' }, { score: 30, at: ago(10), source: 'inspection' }] });
    const r = (await ask('Summarize inspections for "MG Road"')).body; expect(r.plan.tool).toBe('asset_summary'); const t = r.results[0].summary.join(' '); expect(t).toMatch(/from 70/); expect(t).toMatch(/to 30/); expect(t).toMatch(/2 inspections/); expect(r.results[0].facts).toMatchObject({ inspections: 2, openIncidents: 3 });
    expect((await ask('Summarize inspections for "Nowhere Rd"')).body.results[0].summary[0]).toMatch(/No asset matches/);
  });
  it('knowledge questions retrieve and quote passages; unmatched questions are not guessed', async () => {
    const meta = { title: 'Pothole repair guide', publisher: 'Test authority', licence: 'Test licence', docType: 'guideline' };
    let q = request(app).post('/api/knowledge/documents').set(auth('data_analyst')); for (const [k, v] of Object.entries({ ...meta, text: 'Potholes should be repaired by cutting a square edge, cleaning the cavity and compacting hot mix in layers. Drainage must be fixed before patching, otherwise water re-opens the repair.' })) q = q.field(k, v); expect((await q).status).toBe(201);
    const r = (await ask('How are potholes usually repaired?')).body; expect(r.plan.tool).toBe('knowledge_answer'); expect(r.results[0].sources[0].excerpt).toMatch(/square edge/); expect(r.results[0].sources[0].title).toBe('Pothole repair guide');
    expect((await ask('blorp wibble zzz')).body.plan).toBeNull();
  });
  it('is audited without storing the question text', async () => {
    await ask('Show all critical infrastructure issues.'); const log: any = await mongoose.connection.collection('auditlogs').findOne({ action: 'assistant.ask' }); expect(log).toBeTruthy(); expect(JSON.stringify(log)).not.toMatch(/critical infrastructure/); expect(log.metadata.tool).toBe('critical_issues');
  });
  it('validates input', async () => { expect((await ask('x')).status).toBe(400); expect((await ask('hello there', { lang: 'fr' })).status).toBe(400); expect((await request(app).post('/api/assistant/ask').send({ question: 'critical issues' })).status).toBe(401); });
});

describe('LLM tool-calling mode (stub server speaking the Anthropic tool-use shape)', () => {
  const on = () => { env.LLM_API_KEY = 'k'; env.LLM_MODEL = 'test-model'; env.LLM_BASE_URL = `http://127.0.0.1:${(llm.address() as any).port}`; };
  it('model picks a tool, results are real, and sentences with invented numbers are dropped', async () => {
    on(); llmFinal = 'There are 4 open critical or high issues. Of these 2 are critical. Another 999 issues are waiting for review.';
    const r = (await ask('Anything alarming right now?')).body; expect(r.mode).toBe('llm_tool_calling'); expect(llmCalls).toBe(2); expect(r.results[0].tool).toBe('critical_issues'); expect(r.results[0].facts.total).toBe(4);
    expect(r.answer).toContain('4 open'); expect(r.answer).toContain('2 are critical'); expect(r.answer).not.toContain('999'); expect(r.answerStatus).toBe('ok'); expect(r.note).toMatch(/1 sentence\(s\) removed/);
  });
  it('an answer made only of unsupported numbers is rejected and the tool results are still shown', async () => {
    on(); llmFinal = 'There are 77 critical bridges.'; const r = (await ask('Anything alarming right now?')).body; expect(r.answer).toBeNull(); expect(r.answerStatus).toBe('rejected'); expect(r.results[0].facts.total).toBe(4);
  });
  it('falls back to records when the model is unreachable and says so', async () => {
    on(); llmMode = 'down'; const r = (await ask('Show all critical infrastructure issues.')).body; expect(r.mode).toBe('records_only'); expect(r.plan.tool).toBe('critical_issues'); expect(r.note).toMatch(/language model was unavailable/);
  });
  it('useLlm=false skips the model', async () => { on(); const r = (await ask('Show all critical infrastructure issues.', { useLlm: false })).body; expect(llmCalls).toBe(0); expect(r.mode).toBe('records_only'); });
  it('validateAnswer ignores thousands separators', () => { const res: any = [{ summary: ['x'], facts: { committed: 50000 }, table: { rows: [] } }]; expect(V.validateAnswer('Committed 50,000 in total.', res).text).toContain('50,000'); expect(V.validateAnswer('Committed 51,000 in total.', res).text).toBe(''); });
});

describe('document intelligence', () => {
  const text = `1. SCOPE\nThis guideline applies to bituminous roads maintained under IRC 82-2015 and IS 73:2013.\n\nPothole repairs must be completed within 7 days of a report. Repairs must use hot mix at 150 degrees where possible and a thickness of 50 mm.\n\n2. COSTS\nThe approved budget is Rs. 12,50,000 for the financial year starting 1 April 2026. Contractors must be paid within 30 days.\n\nDrainage must be inspected before every resurfacing job so that water does not undo the repair. Inspectors record the results on the date of the visit, for example 2026-05-14.`;
  const make = async () => { let q = request(app).post('/api/knowledge/documents').set(auth('data_analyst')); for (const [k, v] of Object.entries({ title: 'Road guide', publisher: 'Authority', licence: 'Test', docType: 'guideline', text })) q = q.field(k, v); return (await q).body.document._id as string; };
  it('extractive summary, headings and pattern-matched facts', async () => {
    const id = await make(); const a = (await request(app).get(`/api/assistant/documents/${id}/analysis`).set(auth('viewer'))).body;
    expect(a.summary.length).toBeGreaterThan(0); for (const s of a.summary) expect(text.replace(/\s+/g, ' ')).toContain(s); // quoted, never paraphrased
    expect(a.headings).toEqual(expect.arrayContaining(['1. SCOPE', '2. COSTS'])); expect(a.facts.standards.examples.join(' ')).toMatch(/IRC 82-2015/); expect(a.facts.standards.examples.join(' ')).toMatch(/IS 73:2013/);
    expect(a.facts.amounts.examples.join(' ')).toMatch(/12,50,000/); expect(a.facts.dates.examples).toEqual(expect.arrayContaining(['2026-05-14'])); expect(a.facts.measurements.examples.join(' ')).toMatch(/50 mm/); expect(a.method).toMatch(/Nothing is paraphrased/);
  });
  it('answers a question with passages from that document only', async () => {
    const id = await make(); const r = (await request(app).post(`/api/assistant/documents/${id}/ask`).set(auth('viewer')).send({ question: 'when must contractors be paid' })).body; expect(r.passages[0].text).toMatch(/30 days/);
    expect((await request(app).post(`/api/assistant/documents/${id}/ask`).set(auth('viewer')).send({ question: 'zzzz qqqq unrelated' })).body.passages).toEqual([]);
    expect((await request(app).get(`/api/assistant/documents/${new mongoose.Types.ObjectId()}/analysis`).set(auth('viewer'))).status).toBe(404);
  });
});
