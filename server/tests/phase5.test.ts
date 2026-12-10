import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';

// The upstream APIs are replaced by a local HTTP server that speaks the same JSON shapes. This tests our client, normalisation,
// provenance and failure handling — it does NOT prove the live services are reachable or unchanged.
let stub: http.Server; let mode: 'ok' | 'http500' | 'badshape' = 'ok'; let hits: string[] = []; let lastBody = '';
const hourKey = (ms: number) => new Date(ms).toISOString().slice(0, 13) + ':00';
const series = (hours: number) => { const end = Math.floor(Date.now() / 3600_000) * 3600_000; return Array.from({ length: hours }, (_, i) => end - (hours - 1 - i) * 3600_000); };
const PAST = series(96);   // last entry = current hour (<= now)

let app: any; let mongod: MongoMemoryServer | undefined; let env: any;
const tokens: Record<string, string> = {}; const auth = (r: string) => ({ Authorization: `Bearer ${tokens[r]}` });
const ROLES = ['viewer', 'field_inspector', 'data_analyst', 'infrastructure_manager'];

beforeAll(async () => {
  stub = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c)); req.on('end', () => {
      hits.push(req.url ?? ''); lastBody = body;
      const j = (c: number, b: unknown) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
      if (mode === 'http500') return j(500, { error: 'boom' });
      if (mode === 'badshape') return j(200, { nothing: true });
      const u = req.url ?? '';
      if (u.startsWith('/v1/forecast')) return j(200, { hourly: { time: [...PAST.map(hourKey), hourKey(PAST[95] + 3600_000 * 5)], temperature_2m: [...PAST.map(() => 30), 99], precipitation: [...PAST.map((_, i) => (i >= 93 ? 30 : 0)), 500] } });
      if (u.startsWith('/v1/air-quality')) return j(200, { hourly: { time: PAST.map(hourKey), pm10: PAST.map(() => 80), pm2_5: PAST.map((_, i) => (i === 50 ? 120 : 40)), us_aqi: PAST.map(() => 150) } });
      if (u.startsWith('/v1/flood')) return j(200, { daily: { time: ['2026-11-15', '2026-11-16'], river_discharge: u.includes('latitude=1&') ? [null, null] : [12.5, 20] } });
      if (u.startsWith('/api/interpreter')) return j(200, { osm3s: { timestamp_osm_base: '2026-11-17T10:00:00Z' }, elements: [{ type: 'way', id: 1, center: { lat: 12.9, lon: 77.6 }, tags: { highway: 'primary', name: 'Ring Road', bridge: 'yes' } }, { type: 'way', id: 2, center: { lat: 12.91, lon: 77.61 }, tags: { highway: 'secondary' } }] });
      if (u.startsWith('/resource/')) return j(200, { title: 'Road length by state', total: 36, updated_date: '2026-10-01T00:00:00Z', org: ['Ministry of Road Transport and Highways'], records: [{ state: 'X', km: '10' }] });
      j(404, {});
    });
  });
  await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(stub.address() as any).port}`;
  Object.assign(process.env, { OPEN_METEO_URL: base, OPEN_METEO_AIR_QUALITY_URL: base, OPEN_METEO_FLOOD_URL: base, OVERPASS_URL: `${base}/api/interpreter`, DATA_GOV_IN_URL: base, EXTERNAL_TIMEOUT_MS: '3000' });
  delete process.env.DATA_GOV_IN_API_KEY;
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p5_${Date.now()}` });
  else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  env = (await import('../src/config/env.js')).env;
  app = (await import('../src/app.js')).createApp();
});
afterAll(async () => { await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); stub.close(); });
beforeEach(async () => {
  mode = 'ok'; hits = []; env.EXTERNAL_DATA_ENABLED = 'true'; env.DATA_GOV_IN_API_KEY = undefined;
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  const { User } = await import('../src/models/User.js');
  for (const role of ROLES) { await User.create({ name: role, email: `${role}@x.io`, role, passwordHash: await bcrypt.hash('StrongPass123', 4) }); tokens[role] = (await request(app).post('/api/auth/login').send({ email: `${role}@x.io`, password: 'StrongPass123' })).body.accessToken; }
});
const fetchEv = (body: object, role = 'data_analyst') => request(app).post('/api/evidence/fetch').set(auth(role)).send(body);
const place = { latitude: 12.97, longitude: 77.59 };
const mkIncident = async () => (await request(app).post('/api/incidents').set(auth('field_inspector')).send({ title: 'Waterlogged underpass', severity: 'high', coordinates: [77.59, 12.97] })).body.incident;
const csvFile = (s: string) => Buffer.from(s);
const importMeta = { title: 'Road length by state 2024', sourceName: 'MoRTH', sourceUrl: 'https://data.gov.in/resource/example', licence: 'GODL-India', attribution: 'Source: MoRTH via data.gov.in', observedAt: '2024-03-31' };
const doImport = (buf: Buffer, name = 'd.csv', meta: Record<string, string> = importMeta, role = 'data_analyst') => { let r = request(app).post('/api/evidence/import').set(auth(role)).attach('file', buf, name); for (const [k, v] of Object.entries(meta)) r = r.field(k, v); return r; };

describe('sources: honest integration status', () => {
  it('lists integrated adapters with state, licence and attribution; lists non-integrated sources with reasons', async () => {
    const r = await request(app).get('/api/evidence/sources').set(auth('viewer')); expect(r.status).toBe(200);
    const by = Object.fromEntries(r.body.integrated.map((a: any) => [a.id, a]));
    expect(by.open_meteo_weather).toMatchObject({ state: 'configured', attribution: expect.stringContaining('Open-Meteo') });
    expect(by.data_gov_in.state).toBe('not_configured'); expect(by.data_gov_in.needs).toContain('DATA_GOV_IN_API_KEY');
    expect(by.open_meteo_air_quality.modelled).toBe(true);
    expect(r.body.notIntegrated.map((s: any) => s.id)).toEqual(expect.arrayContaining(['imd', 'bhuvan', 'india_wris', 'copernicus_dataspace']));
    expect((await request(app).get('/api/evidence/sources')).status).toBe(401);
  });
});

describe('fetch: provenance, normalisation, caching', () => {
  it('stores weather with full provenance, ignores future hours, caches repeat calls', async () => {
    const r = await fetchEv({ adapter: 'open_meteo_weather', ...place, days: 4 }); expect(r.status).toBe(201);
    const e = r.body.evidence;
    expect(e).toMatchObject({ kind: 'weather', origin: 'api', verification: 'unverified', source: { adapterId: 'open_meteo_weather', licence: expect.stringContaining('CC BY'), attribution: 'Weather data by Open-Meteo.com' } });
    expect(e.source.url).toContain('/v1/forecast?'); expect(e.retrievedAt).toBeTruthy(); expect(e.observedAt).toBeTruthy();
    expect(new Date(e.observedAt).getTime()).toBeLessThanOrEqual(Date.now());                       // future hour (99 °C / 500 mm) dropped
    expect(e.stats.rain_24h_before_mm).toBe(90); expect(e.stats.max_temp_24h_c).toBe(30);
    expect(r.body.cached).toBe(false); expect(e.records).toBeUndefined();
    const again = await fetchEv({ adapter: 'open_meteo_weather', ...place, days: 4 }); expect(again.status).toBe(200); expect(again.body.cached).toBe(true); expect(hits).toHaveLength(1);
    expect((await fetchEv({ adapter: 'open_meteo_weather', ...place, days: 4, refresh: true })).status).toBe(201); expect(hits).toHaveLength(2);
  });
  it('air quality and flood are flagged as modelled; flood with no discharge is 404, not zeros', async () => {
    const a = await fetchEv({ adapter: 'open_meteo_air_quality', ...place }); expect(a.body.evidence.source.modelled).toBe(true); expect(a.body.evidence.stats.pm2_5_max).toBe(120);
    const f = await fetchEv({ adapter: 'open_meteo_flood', ...place }); expect(f.body.evidence.stats.discharge_max_m3s).toBe(20); expect(f.body.evidence.summary).toContain('not a flood warning');
    const none = await fetchEv({ adapter: 'open_meteo_flood', latitude: 1, longitude: 1 }); expect(none.status).toBe(404); expect(none.body.error.code).toBe('NO_DATA');
  });
  it('OSM adapter normalises features and records ODbL attribution', async () => {
    const r = await fetchEv({ adapter: 'osm_overpass', ...place, radiusM: 300 }); expect(r.status).toBe(201);
    expect(r.body.evidence).toMatchObject({ kind: 'geospatial', source: { licence: 'ODbL 1.0', attribution: '© OpenStreetMap contributors' }, stats: { bridges: 1, features: 2, radius_m: 300 } });
    expect(lastBody).toContain('around%3A300'); 
    const d = (await request(app).get(`/api/evidence/${r.body.evidence._id}`).set(auth('viewer'))).body.evidence; expect(d.records[0]).toMatchObject({ name: 'Ring Road', bridge: true });
  });
  it('validates input: unknown adapter, missing location, out-of-range days, unknown incident', async () => {
    expect((await fetchEv({ adapter: 'nope', ...place })).status).toBe(400);
    expect((await fetchEv({ adapter: 'open_meteo_weather' })).status).toBe(400);
    expect((await fetchEv({ adapter: 'open_meteo_weather', ...place, days: 400 })).status).toBe(400);
    expect((await fetchEv({ adapter: 'open_meteo_weather', incidentId: '64b7f0000000000000000000' })).status).toBe(404);
  });
});

describe('fetch: upstream failures are reported truthfully and store nothing', () => {
  it.each([['http500', 502, 'EXTERNAL_SOURCE_ERROR'], ['badshape', 502, 'EXTERNAL_SOURCE_BAD_RESPONSE']] as const)('%s', async (m, status, code) => {
    mode = m; const r = await fetchEv({ adapter: 'open_meteo_weather', ...place }); expect(r.status).toBe(status); expect(r.body.error.code).toBe(code);
    const { Evidence } = await import('../src/models/Evidence.js'); expect(await Evidence.countDocuments()).toBe(0);
  });
  it('unreachable upstream -> 502 EXTERNAL_SOURCE_UNAVAILABLE', async () => {
    const saved = env.OPEN_METEO_URL; env.OPEN_METEO_URL = 'http://127.0.0.1:1';
    try { const r = await fetchEv({ adapter: 'open_meteo_weather', ...place }); expect(r.status).toBe(502); expect(r.body.error.code).toBe('EXTERNAL_SOURCE_UNAVAILABLE'); } finally { env.OPEN_METEO_URL = saved; }
  });
  it('EXTERNAL_DATA_ENABLED=false -> 503 SOURCE_DISABLED and no upstream call', async () => {
    env.EXTERNAL_DATA_ENABLED = 'false'; const r = await fetchEv({ adapter: 'open_meteo_weather', ...place }); expect(r.status).toBe(503); expect(r.body.error.code).toBe('SOURCE_DISABLED'); expect(hits).toHaveLength(0);
  });
  it('data.gov.in without a key -> 503 SOURCE_NOT_CONFIGURED; with a key the key never reaches the stored URL', async () => {
    const r = await fetchEv({ adapter: 'data_gov_in', resourceId: '9ef84268-d588-465a-a308-a864a43d0070' }); expect(r.status).toBe(503); expect(r.body.error.code).toBe('SOURCE_NOT_CONFIGURED'); expect(hits).toHaveLength(0);
    env.DATA_GOV_IN_API_KEY = 'secret-key-123456';
    expect((await fetchEv({ adapter: 'data_gov_in', resourceId: 'bad id!' })).status).toBe(400);
    const ok = await fetchEv({ adapter: 'data_gov_in', resourceId: '9ef84268-d588-465a-a308-a864a43d0070', filters: { state: 'X' } }); expect(ok.status).toBe(201);
    expect(hits[0]).toContain('api-key=secret-key-123456'); expect(JSON.stringify(ok.body)).not.toContain('secret-key'); expect(ok.body.evidence.source.url).not.toContain('api-key');
    expect(ok.body.evidence.observedAt).toBe('2026-10-01T00:00:00.000Z');
  });
});

describe('incident context (evidence intelligence)', () => {
  it('auto-locates from the incident, links evidence, and reports facts + flags + disclaimer', async () => {
    const inc = await mkIncident();
    const before = await request(app).get(`/api/evidence/incident/${inc._id}/context`).set(auth('viewer')); expect(before.body.evidenceCount).toBe(0); expect(before.body.missing[0]).toContain('No weather evidence');
    const r = await fetchEv({ adapter: 'open_meteo_weather', incidentId: inc._id }); expect(r.status).toBe(201); expect(r.body.evidence.incident).toBe(inc._id); expect(r.body.evidence.location.coordinates).toEqual([77.59, 12.97]);
    const c = (await request(app).get(`/api/evidence/incident/${inc._id}/context`).set(auth('viewer'))).body;
    expect(c.flags[0].code).toBe('heavy_rain_24h'); expect(c.disclaimer).toContain('does not establish cause'); expect(c.byVerification.unverified).toBe(1);
    await request(app).post(`/api/evidence/${r.body.evidence._id}/verify`).set(auth('infrastructure_manager')).send({ status: 'rejected' }).expect(200);
    expect((await request(app).get(`/api/evidence/incident/${inc._id}/context`).set(auth('viewer'))).body.evidenceCount).toBe(0);    // rejected evidence is excluded
  });
});

describe('dataset import', () => {
  it('imports CSV with quoted fields, keeps provenance, unverified, records hidden in list', async () => {
    const r = await doImport(csvFile('state,km,note\nKarnataka,"1,234",ok\nGoa,56,"say ""hi"""\n')); expect(r.status).toBe(201);
    expect(r.body.evidence).toMatchObject({ origin: 'import', verification: 'unverified', recordCount: 2, source: { name: 'MoRTH', licence: 'GODL-India' } }); expect(r.body.evidence.records).toBeUndefined();
    const d = (await request(app).get(`/api/evidence/${r.body.evidence._id}`).set(auth('viewer'))).body.evidence; expect(d.records[0]).toMatchObject({ state: 'Karnataka', km: '1,234' }); expect(d.records[1].note).toBe('say "hi"');
    const l = (await request(app).get('/api/evidence?origin=import').set(auth('viewer'))).body; expect(l.total).toBe(1); expect(l.items[0].records).toBeUndefined();
  });
  it('imports a JSON array', async () => { expect((await doImport(Buffer.from('[{"a":1},{"a":2}]'), 'd.json')).body.evidence.recordCount).toBe(2); });
  it('rejects: missing provenance, wrong type, binary, nested JSON, $/dot columns, too many rows, future date, bad URL scheme', async () => {
    const { sourceName, ...partial } = importMeta; expect((await doImport(csvFile('a\n1\n'), 'd.csv', partial)).status).toBe(400);
    expect((await doImport(csvFile('a\n1\n'), 'd.txt')).status).toBe(415);
    expect((await doImport(Buffer.from([0x50, 0x4b, 0, 3, 4]), 'd.csv')).status).toBe(415);
    expect((await doImport(Buffer.from('[{"a":{"b":1}}]'), 'd.json')).status).toBe(400);
    expect((await doImport(csvFile('$where,b\n1,2\n'))).status).toBe(400); expect((await doImport(csvFile('a.b,c\n1,2\n'))).status).toBe(400);
    expect((await doImport(csvFile('a\n' + '1\n'.repeat(501)))).status).toBe(413);
    expect((await doImport(csvFile('a\n1\n'), 'd.csv', { ...importMeta, observedAt: '2999-01-01' })).status).toBe(400);
    expect((await doImport(csvFile('a\n1\n'), 'd.csv', { ...importMeta, sourceUrl: 'javascript:alert(1)' })).status).toBe(400);
    expect((await request(app).post('/api/evidence/import').set(auth('data_analyst'))).status).toBe(400);
  });
});

describe('permissions and verification workflow', () => {
  it('viewers read but cannot fetch/import; only managers verify; verification records who and when', async () => {
    expect((await fetchEv({ adapter: 'open_meteo_weather', ...place }, 'viewer')).status).toBe(403);
    expect((await doImport(csvFile('a\n1\n'), 'd.csv', importMeta, 'viewer')).status).toBe(403);
    const e = (await fetchEv({ adapter: 'open_meteo_weather', ...place }, 'field_inspector')).body.evidence;
    expect((await request(app).get('/api/evidence').set(auth('viewer'))).body.total).toBe(1);
    expect((await request(app).post(`/api/evidence/${e._id}/verify`).set(auth('field_inspector')).send({ status: 'verified' })).status).toBe(403);
    const v = await request(app).post(`/api/evidence/${e._id}/verify`).set(auth('infrastructure_manager')).send({ status: 'verified', note: 'Matches IMD bulletin' });
    expect(v.body.evidence).toMatchObject({ verification: 'verified', verificationNote: 'Matches IMD bulletin' }); expect(v.body.evidence.verifiedBy).toBeTruthy(); expect(v.body.evidence.verifiedAt).toBeTruthy();
    expect((await request(app).get('/api/evidence?verification=verified').set(auth('viewer'))).body.total).toBe(1);
    expect((await request(app).post(`/api/evidence/${e._id}/verify`).set(auth('infrastructure_manager')).send({ status: 'bogus' })).status).toBe(400);
    expect((await request(app).delete(`/api/evidence/${e._id}`).set(auth('field_inspector'))).status).toBe(403);
    expect((await request(app).delete(`/api/evidence/${e._id}`).set(auth('infrastructure_manager'))).status).toBe(204);
  });
  it('can link existing evidence to an incident', async () => {
    const inc = await mkIncident(); const e = (await doImport(csvFile('a\n1\n'))).body.evidence;
    const r = await request(app).post(`/api/evidence/${e._id}/link`).set(auth('data_analyst')).send({ incidentId: inc._id }); expect(r.body.evidence.incident).toBe(inc._id);
    expect((await request(app).post(`/api/evidence/${e._id}/link`).set(auth('data_analyst')).send({})).status).toBe(400);
    expect((await request(app).get(`/api/evidence?incidentId=${inc._id}`).set(auth('viewer'))).body.total).toBe(1);
  });
});
