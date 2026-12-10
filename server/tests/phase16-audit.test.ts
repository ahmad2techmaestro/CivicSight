import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';

let app: any; let mongod: MongoMemoryServer | undefined; let Audit: any; const tokens: Record<string, string> = {}; const auth = (r: string) => ({ Authorization: `Bearer ${tokens[r]}` });
const ROLES = ['viewer', 'infrastructure_manager', 'org_admin']; const DAY = 86_400_000;
beforeAll(async () => {
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p16_${Date.now()}` }); else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  app = (await import('../src/app.js')).createApp(); Audit = (await import('../src/models/AuditLog.js')).AuditLog;
});
afterAll(async () => { await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); });
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  const { User } = await import('../src/models/User.js');
  for (const role of ROLES) { await User.create({ name: role, email: `${role}@x.io`, role, passwordHash: await bcrypt.hash('StrongPass123', 4) }); tokens[role] = (await request(app).post('/api/auth/login').send({ email: `${role}@x.io`, password: 'StrongPass123' })).body.accessToken; }
  await Audit.deleteMany({});
});
const seed = async () => {
  const at = (d: number) => new Date(Date.now() - d * DAY); const mk = (action: string, actorEmail: string, d: number, extra: any = {}) => Audit.collection.insertOne({ action, actorEmail, createdAt: at(d), ...extra });
  await mk('predictive.promote', 'lead@city.gov', 1, { resource: 'model_run', resourceId: 'abc123', metadata: { version: 'v1' }, ip: '10.0.0.5' }); await mk('predictive.retrain', 'analyst@city.gov', 3); await mk('emergency.declare', 'lead@city.gov', 10, { resource: 'emergency' }); await mk('knowledge.delete', 'analyst@city.gov', 40);
};

describe('audit trail', () => {
  it('is visible only to roles with audit:read', async () => {
    expect((await request(app).get('/api/audit').set(auth('viewer'))).status).toBe(403); expect((await request(app).get('/api/audit').set(auth('infrastructure_manager'))).status).toBe(403);
    expect((await request(app).get('/api/audit/export.csv').set(auth('infrastructure_manager'))).status).toBe(403); expect((await request(app).get('/api/audit')).status).toBe(401);
    expect((await request(app).get('/api/audit').set(auth('org_admin'))).status).toBe(200);
  });
  it('lists newest first with paging, and filters by action family, exact action, actor, resource and date', async () => {
    await seed(); const g = (q: string) => request(app).get(`/api/audit${q}`).set(auth('org_admin'));
    const all = (await g('')).body; expect(all.total).toBeGreaterThanOrEqual(4); expect(all.items[0].at >= all.items.at(-1).at).toBe(true);
    const pg = (await g('?limit=2&page=2')).body; expect(pg.items.length).toBe(2); expect(pg.page).toBe(2);
    expect((await g('?action=predictive')).body.items.map((i: any) => i.action).sort()).toEqual(['predictive.promote', 'predictive.retrain']);
    expect((await g('?action=predictive.promote')).body.total).toBe(1); expect((await g('?action=pred')).body.total).toBe(0);   // a family must match whole words, not substrings
    expect((await g('?actor=ANALYST')).body.total).toBe(2); expect((await g('?resource=abc123')).body.items[0].action).toBe('predictive.promote'); expect((await g('?resource=emerg')).body.items[0].action).toBe('emergency.declare');
    const d = new Date(Date.now() - 5 * DAY).toISOString().slice(0, 10); expect((await g(`?from=${d}`)).body.items.every((i: any) => ['predictive.promote', 'predictive.retrain'].includes(i.action))).toBe(true);
    expect((await g(`?to=${d}`)).body.items.some((i: any) => i.action === 'predictive.promote')).toBe(false); expect((await g('?from=not-a-date')).status).toBe(400);
    expect((await g('?actor=.*')).body.total).toBe(0);   // user input is matched literally, never as a pattern
    const one = (await g('?action=predictive.promote')).body.items[0]; expect(one).toMatchObject({ actor: 'lead@city.gov', resourceId: 'abc123', ip: '10.0.0.5', metadata: { version: 'v1' } });
  });
  it('lists the actions that occur, with counts', async () => {
    await seed(); const r = (await request(app).get('/api/audit/actions').set(auth('org_admin'))).body.items; expect(r.find((x: any) => x.action === 'emergency.declare').count).toBe(1);
  });
  it('is append-only through the API: no way to create, edit or delete entries', async () => {
    await seed(); const id = String((await Audit.findOne())._id);
    for (const [m, u] of [['post', '/api/audit'], ['put', `/api/audit/${id}`], ['patch', `/api/audit/${id}`], ['delete', `/api/audit/${id}`], ['delete', '/api/audit']] as const) { expect([404, 405]).toContain((await (request(app) as any)[m](u).set(auth('org_admin')).send({})).status); }
    expect(await Audit.countDocuments()).toBe(4);
  });
  it('exports CSV with formulas neutralised, and the export is itself audited', async () => {
    await Audit.collection.insertOne({ action: 'x.test', actorEmail: '=HYPERLINK("http://evil","x")', createdAt: new Date(), resource: '+cmd', metadata: { a: 'say "hi"' } });
    const r = await request(app).get('/api/audit/export.csv?action=x.test').set(auth('org_admin')); expect(r.status).toBe(200); expect(r.headers['content-type']).toMatch(/text\/csv/); expect(r.headers['content-disposition']).toMatch(/attachment/);
    const lines = r.text.split('\n'); expect(lines[0]).toBe('time,action,actor,resource,resource_id,ip,details'); expect(lines[1]).toContain(`"'=HYPERLINK(""http://evil"",""x"")"`); expect(lines[1]).toContain(`"'+cmd"`); expect(lines[1]).toContain('""a"":""say \\""hi\\""""');
    expect(await Audit.countDocuments({ action: 'audit.export' })).toBe(1); expect((await Audit.findOne({ action: 'audit.export' })).metadata.rows).toBe(1);
  });
});
