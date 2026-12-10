import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';

let app: any; let mongod: MongoMemoryServer | undefined; let M: any; const tokens: Record<string, string> = {}; const auth = (r: string) => ({ Authorization: `Bearer ${tokens[r]}` });
const ROLES = ['viewer', 'field_inspector', 'infrastructure_manager', 'org_admin'];
beforeAll(async () => {
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p17_${Date.now()}` }); else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  app = (await import('../src/app.js')).createApp();
  M = { Asset: (await import('../src/models/Asset.js')).Asset, Device: (await import('../src/models/Device.js')).Device, Reading: (await import('../src/models/Sensor.js')).SensorReading, Live: (await import('../src/models/LiveEvent.js')).LiveEvent,
    Incident: (await import('../src/models/Incident.js')).Incident, Audit: (await import('../src/models/AuditLog.js')).AuditLog, Dept: (await import('../src/models/Department.js')).Department };
});
afterAll(async () => { await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); });
let bridge: any;
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  const { User } = await import('../src/models/User.js');
  for (const role of ROLES) { await User.create({ name: role, email: `${role}@x.io`, role, passwordHash: await bcrypt.hash('StrongPass123', 4) }); tokens[role] = (await request(app).post('/api/auth/login').send({ email: `${role}@x.io`, password: 'StrongPass123' })).body.accessToken; }
  bridge = await M.Asset.create({ assetId: 'BR-1', name: 'Canal Bridge', category: 'bridge', location: { type: 'Point', coordinates: [77.6, 12.97] } });
});

async function makeDevice(over: any = {}) {
  const r = await request(app).post('/api/iot/devices').set(auth('infrastructure_manager')).send({ name: 'Bridge gateway', assetId: String(bridge._id), kinds: ['vibration', 'water_level'], expectedIntervalMin: 10, thresholds: [{ kind: 'vibration', op: 'above', value: 8, severity: 'high' }, { kind: 'water_level', op: 'below', value: 20, severity: 'low' }], ...over });
  return r;
}
const ingest = (key: string | undefined, body: any) => { const q = request(app).post('/api/iot/ingest'); if (key !== undefined) q.set('X-Device-Key', key); return q.send(body); };
const one = (kind: string, value: number, extra: any = {}) => ({ readings: [{ kind, value, ...extra }] });

describe('IoT devices: registry and keys', () => {
  it('only managers register devices; viewers can list; the key is shown once and never listed', async () => {
    expect((await request(app).post('/api/iot/devices').set(auth('viewer')).send({})).status).toBe(403);
    expect((await request(app).post('/api/iot/devices').set(auth('field_inspector')).send({})).status).toBe(403);
    const r = await makeDevice(); expect(r.status).toBe(201); expect(r.body.apiKey).toMatch(/^csd_[0-9a-f]{8}_[0-9a-f]{48}$/);
    const list = await request(app).get('/api/iot/devices').set(auth('viewer')); expect(list.status).toBe(200);
    const text = JSON.stringify(list.body); expect(text).not.toContain(r.body.apiKey.split('_')[2]); expect(text).not.toContain('keyHash');
    expect(list.body.items[0].health).toBe('never_seen'); expect(list.body.items[0].keyHint).toMatch(/…$/);
    expect((await request(app).get('/api/iot/devices')).status).toBe(401);
  });
  it('stores only a hash, and validates kinds, asset and thresholds', async () => {
    const r = await makeDevice(); const raw = await M.Device.collection.findOne({}); expect(JSON.stringify(raw)).not.toContain(r.body.apiKey.split('_')[2]); expect(raw.keyHash).toHaveLength(64);
    expect((await makeDevice({ assetId: String(new mongoose.Types.ObjectId()) })).status).toBe(404);
    expect((await makeDevice({ thresholds: [{ kind: 'tilt', op: 'above', value: 3 }] })).status).toBe(400);
    expect((await makeDevice({ kinds: [] })).status).toBe(400);
  });
  it('rotate invalidates the old key, revoke stops a device, both are audited', async () => {
    const r = await makeDevice(); const id = r.body.device.id; const k1 = r.body.apiKey;
    expect((await ingest(k1, one('vibration', 1))).status).toBe(201);
    const rot = await request(app).post(`/api/iot/devices/${id}/rotate-key`).set(auth('infrastructure_manager')); expect(rot.status).toBe(200);
    expect((await ingest(k1, one('vibration', 1))).status).toBe(401); expect((await ingest(rot.body.apiKey, one('vibration', 1))).status).toBe(201);
    expect((await request(app).post(`/api/iot/devices/${id}/revoke`).set(auth('infrastructure_manager'))).body.device.health).toBe('revoked');
    expect((await ingest(rot.body.apiKey, one('vibration', 1))).status).toBe(401);
    expect((await request(app).post(`/api/iot/devices/${id}/rotate-key`).set(auth('infrastructure_manager'))).status).toBe(400);
    const acts = (await M.Audit.find().lean()).map((a: any) => a.action); expect(acts).toEqual(expect.arrayContaining(['device.create', 'device.rotate_key', 'device.revoke']));
    expect(JSON.stringify(await M.Audit.find().lean())).not.toContain(k1.split('_')[2]);
  });
  it('updates thresholds and kinds with validation', async () => {
    const id = (await makeDevice()).body.device.id;
    const ok = await request(app).patch(`/api/iot/devices/${id}`).set(auth('infrastructure_manager')).send({ thresholds: [{ kind: 'vibration', op: 'above', value: 5 }] }); expect(ok.status).toBe(200); expect(ok.body.device.thresholds[0].value).toBe(5);
    expect((await request(app).patch(`/api/iot/devices/${id}`).set(auth('infrastructure_manager')).send({ kinds: ['water_level'] })).status).toBe(400); // vibration threshold now orphaned
    expect((await request(app).patch(`/api/iot/devices/${id}`).set(auth('infrastructure_manager')).send({})).status).toBe(400);
  });
});

describe('IoT ingest', () => {
  it('rejects missing, malformed and wrong keys with the same 401, before looking at the body', async () => {
    const r = await makeDevice(); const [, prefix, secret] = r.body.apiKey.split('_');
    for (const k of [undefined, '', 'nope', `csd_${prefix}_${'0'.repeat(48)}`, `csd_${'f'.repeat(8)}_${secret}`]) { const x = await ingest(k, { junk: true }); expect(x.status).toBe(401); expect(x.body.error.message).toBe('Invalid or revoked device key'); }
    expect(await M.Reading.countDocuments()).toBe(0);
  });
  it('stores readings against the asset and device, tracks last seen, and shows up in the asset sensor view', async () => {
    const r = await makeDevice(); const k = r.body.apiKey;
    const x = await ingest(k, { readings: [{ kind: 'vibration', value: 2.5 }, { kind: 'water_level', value: 55 }] }); expect(x.status).toBe(201); expect(x.body).toEqual({ stored: 2, alerts: 0 });
    const rows = await M.Reading.find().lean(); expect(rows).toHaveLength(2); expect(rows[0].source).toBe('device:Bridge gateway'); expect(String(rows[0].asset)).toBe(String(bridge._id)); expect(rows[0].unit).toBeTruthy();
    const dev = (await request(app).get('/api/iot/devices').set(auth('viewer'))).body.items[0]; expect(dev.health).toBe('reporting'); expect(dev.readingCount).toBe(2);
    const view = await request(app).get(`/api/ops/sensors/asset/${bridge.id}`).set(auth('viewer')); expect(view.body.kinds.vibration.latest.value).toBe(2.5);
    const rd = await request(app).get(`/api/iot/devices/${r.body.device.id}/readings`).set(auth('viewer')); expect(rd.body.items).toHaveLength(2);
  });
  it('refuses kinds the device is not registered for, bad values, future and very old timestamps, and oversize batches (nothing stored)', async () => {
    const k = (await makeDevice()).body.apiKey; const h = 3_600_000;
    expect((await ingest(k, one('temperature', 20))).status).toBe(400);
    expect((await ingest(k, one('vibration', 1, { recordedAt: new Date(Date.now() + h) }))).status).toBe(400);
    expect((await ingest(k, one('vibration', 1, { recordedAt: new Date(Date.now() - 31 * 24 * h) }))).status).toBe(400);
    expect((await ingest(k, { readings: [{ kind: 'vibration', value: 'x' }] })).status).toBe(400);
    expect((await ingest(k, { readings: [] })).status).toBe(400);
    expect((await ingest(k, { readings: Array.from({ length: 101 }, () => ({ kind: 'vibration', value: 1 })) })).status).toBe(400);
    // a batch with one bad item stores none of it
    expect((await ingest(k, { readings: [{ kind: 'vibration', value: 1 }, { kind: 'temperature', value: 1 }] })).status).toBe(400);
    expect(await M.Reading.countDocuments()).toBe(0);
  });
  it('threshold rules raise a live alert only when breached, using the newest reading per kind', async () => {
    const k = (await makeDevice()).body.apiKey;
    expect((await ingest(k, one('vibration', 7.9))).body.alerts).toBe(0); expect(await M.Live.countDocuments({ type: 'sensor.threshold' })).toBe(0);
    const hi = await ingest(k, one('vibration', 9.4)); expect(hi.body.alerts).toBe(1);
    const ev = await M.Live.findOne({ type: 'sensor.threshold' }).lean(); expect(ev.severity).toBe('high'); expect(ev.title).toContain('9.4'); expect(ev.title).toContain('above 8'); expect(ev.link).toBe('/devices');
    const lo = await ingest(k, one('water_level', 12)); expect(lo.body.alerts).toBe(1);
    // old spike followed by a normal reading in the same batch: newest wins, no alert
    const t0 = Date.now() - 600_000; const mix = await ingest(k, { readings: [{ kind: 'vibration', value: 20, recordedAt: new Date(t0) }, { kind: 'vibration', value: 3, recordedAt: new Date(t0 + 60_000) }] }); expect(mix.body.alerts).toBe(0);
    // alerts do not create incidents: a person decides
    expect(await M.Incident.countDocuments()).toBe(0);
  });
  it('reports a device that has gone quiet as silent (2x its expected interval)', async () => {
    const r = await makeDevice(); await ingest(r.body.apiKey, one('vibration', 1));
    await M.Device.collection.updateOne({ _id: new mongoose.Types.ObjectId(r.body.device.id) }, { $set: { lastSeenAt: new Date(Date.now() - 21 * 60_000) } });
    expect((await request(app).get('/api/iot/devices').set(auth('viewer'))).body.items[0].health).toBe('silent');
  });
  it('is rate limited per device key', async () => {
    process.env.FORCE_LIMITS = '1';
    try { const k = (await makeDevice()).body.apiKey; let last = 0; for (let i = 0; i < 121; i++) last = (await ingest(k, one('vibration', 1))).status; expect(last).toBe(429); } finally { delete process.env.FORCE_LIMITS; }
  });
});

describe('public citizen portal', () => {
  afterEach(() => { delete process.env.FORCE_LIMITS; });
  const good = (over: any = {}) => ({ category: 'road_damage', description: 'Large pothole near the bus stop, two bikes fell yesterday.', coordinates: [77.61, 12.98], ...over });
  const submit = (b: any) => request(app).post('/api/public/complaints').send(b);

  it('lists categories without signing in', async () => {
    const r = await request(app).get('/api/public/meta'); expect(r.status).toBe(200); expect(r.body.categories.map((c: any) => c.key)).toContain('streetlight'); expect(r.body.emergencyNote).toContain('112');
  });
  it('accepts a report without an account, stores it as an unverified complaint, and routes it to the right department', async () => {
    const dept = await M.Dept.create({ name: 'Roads', code: 'RDS', categories: ['road'] });
    const r = await submit(good({ contactName: 'Asha', contact: 'asha@example.com' })); expect(r.status).toBe(201); expect(r.body.trackingCode).toMatch(/^CS-[2-9A-HJKMNP-TV-Z]{5}-[2-9A-HJKMNP-TV-Z]{5}$/); expect(r.body.status).toBe('received');
    const inc = await M.Incident.findOne().lean(); expect(inc.source).toBe('complaint'); expect(inc.channel).toBe('citizen_app'); expect(inc.severity).toBe('low'); expect(inc.status).toBe('open');
    expect(String(inc.department)).toBe(String(dept._id)); expect(inc.routing).toBe('auto'); expect(inc.reporter.contact).toBe('asha@example.com'); expect(inc.ticketNo).toMatch(/^CMP-/);
    expect(inc.trackingCode).toBe(r.body.trackingCode); expect(inc.location.coordinates).toEqual([77.61, 12.98]);
    const a = await M.Audit.findOne({ action: 'public.complaint' }).lean(); expect(a).toBeTruthy(); expect(a.actor).toBeUndefined();
    const staff = await request(app).get('/api/incidents?source=complaint').set(auth('viewer')); expect(staff.body.total).toBe(1); expect(staff.body.items[0].reporter.name).toBe('Asha');
    expect(await M.Live.countDocuments({ type: 'complaint.citizen' })).toBe(1);
  });
  it('works with only a described location, and contact details stay optional', async () => {
    const r = await submit({ category: 'other', description: 'The park gate is hanging off its hinge.', locationText: 'Main gate of Lalbagh, east side' }); expect(r.status).toBe(201);
    const inc = await M.Incident.findOne().lean(); expect(inc.locationText).toContain('Lalbagh'); expect(inc.reporter).toBeUndefined(); expect(inc.department).toBeUndefined();
  });
  it('rejects bad input with specific messages and stores nothing', async () => {
    const bad = [good({ coordinates: undefined }), good({ description: 'too short' }), good({ category: 'nuclear' }), good({ coordinates: [200, 12] }), good({ contact: 'not a contact' }), good({ severity: 'critical', category: 5 })];
    for (const b of bad) expect((await submit(b)).status).toBe(400);
    expect((await submit(good({ coordinates: undefined }))).body.error.details[0].message).toContain('where it is');
    expect(await M.Incident.countDocuments()).toBe(0);
  });
  it('ignores a citizen-supplied severity, and a "dangerous now" tick raises it to high for review', async () => {
    await submit(good({ severity: 'critical' })); expect((await M.Incident.findOne().lean()).severity).toBe('low');
    await M.Incident.deleteMany({}); await M.Live.deleteMany({}); await submit(good({ hazard: true })); const inc = await M.Incident.findOne().lean(); expect(inc.severity).toBe('high'); expect(inc.citizenHazard).toBe(true);
    expect((await M.Live.findOne({ type: 'complaint.citizen' }).lean()).title).toContain('unverified');
  });
  it('silently drops honeypot submissions (same response, nothing stored)', async () => {
    const r = await submit(good({ website: 'http://spam.example' })); expect(r.status).toBe(201); expect(r.body.trackingCode).toBeTruthy(); expect(await M.Incident.countDocuments()).toBe(0);
    expect((await request(app).get(`/api/public/complaints/${r.body.trackingCode}`)).status).toBe(404);
  });
  it('strips operator-style keys and does not store markup-driven fields it should not', async () => {
    const r = await submit({ ...good(), reporter: { name: 'x' }, status: 'resolved', assignedTo: '507f1f77bcf86cd799439011', $where: '1' }); expect(r.status).toBe(201);
    const inc = await M.Incident.findOne().lean(); expect(inc.status).toBe('open'); expect(inc.assignedTo).toBeUndefined(); expect(inc.reporter).toBeUndefined();
  });
  it('status lookup returns only public fields and follows staff progress', async () => {
    const dept = await M.Dept.create({ name: 'Roads', code: 'RDS', categories: ['road'] });
    const code = (await submit(good({ contactName: 'Asha', contact: '+91 98765 43210' }))).body.trackingCode;
    let t = await request(app).get(`/api/public/complaints/${code}`); expect(t.status).toBe(200); expect(t.body.status).toBe('Received'); expect(t.body.category).toBe('Road damage or pothole'); expect(t.body.department).toBe('Roads');
    const text = JSON.stringify(t.body); for (const secret of ['Asha', '98765', 'CMP-', 'severity', 'assignedTo', 'pothole near']) expect(text).not.toContain(secret);
    const inc = await M.Incident.findOne().lean();
    await request(app).patch(`/api/incidents/${inc._id}`).set(auth('infrastructure_manager')).send({ status: 'investigating' });
    t = await request(app).get(`/api/public/complaints/${code.toLowerCase().replace(/-/g, ' ')}`); expect(t.body.status).toBe('Being looked at'); expect(t.body.firstResponseAt).toBeTruthy();
    await request(app).patch(`/api/incidents/${inc._id}`).set(auth('infrastructure_manager')).send({ status: 'resolved' });
    t = await request(app).get(`/api/public/complaints/${code}`); expect(t.body.status).toBe('Resolved'); expect(t.body.resolvedAt).toBeTruthy();
    await request(app).patch(`/api/incidents/${inc._id}`).set(auth('infrastructure_manager')).send({ status: 'open' }); await request(app).patch(`/api/incidents/${inc._id}`).set(auth('infrastructure_manager')).send({ status: 'dismissed' });
    t = await request(app).get(`/api/public/complaints/${code}`); expect(t.body.status).toBe('Closed'); expect(t.body.resolvedAt).toBeNull(); void dept;
  });
  it('does not let the internal ticket number or a staff-created incident be looked up', async () => {
    await submit(good()); const inc = await M.Incident.findOne().lean();
    for (const c of [inc.ticketNo, 'CS-AAAAA-AAAAA', 'garbage', '']) expect((await request(app).get(`/api/public/complaints/${encodeURIComponent(c || ' ')}`)).status).toBe(404);
    const staffMade = await M.Incident.create({ title: 'Staff made', severity: 'low', source: 'manual', trackingCode: 'CS-23456-789AB', location: { type: 'Point', coordinates: [77, 12] } });
    expect((await request(app).get('/api/public/complaints/CS-23456-789AB')).status).toBe(404); void staffMade;
  });
  it('limits submissions (5 per hour per IP) and lookups (30 per 15 minutes)', async () => {
    process.env.FORCE_LIMITS = '1';
    const codes: number[] = []; for (let i = 0; i < 6; i++) codes.push((await submit(good())).status); expect(codes).toEqual([201, 201, 201, 201, 201, 429]);
    let last = 0; for (let i = 0; i < 31; i++) last = (await request(app).get('/api/public/complaints/CS-AAAAA-AAAAA')).status; expect(last).toBe(429);
  });
});
