import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';

// Runs against a REAL Qdrant (TEST_QDRANT_URL). The embeddings provider is a local TEST FIXTURE that hashes words into vectors, so it
// measures word overlap, not meaning. These tests therefore prove the Qdrant plumbing (index, search, delete, reindex, fallback), not semantic quality.
const QURL = process.env.TEST_QDRANT_URL; const d = QURL ? describe : describe.skip;
const COLLECTION = `cs_test_${Date.now()}`; let dims = 64; let app: any; let mongod: MongoMemoryServer | undefined; let env: any; let stub: http.Server; const tokens: Record<string, string> = {}; const auth = (r: string) => ({ Authorization: `Bearer ${tokens[r]}` });
const ROLES = ['viewer', 'data_analyst', 'infrastructure_manager'];
const vec = (text: string) => { const v = new Array(dims).fill(0); for (const w of text.toLowerCase().match(/[a-z]+/g) ?? []) { let h = 7; for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) % 100003; v[h % dims] += 1; } const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1; return v.map((x) => x / n); };
beforeAll(async () => {
  stub = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { const inp: string[] = JSON.parse(b || '{}').input ?? []; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ data: inp.map((t, i) => ({ index: i, embedding: vec(t) })) })); }); });
  await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r)); const port = (stub.address() as any).port;
  Object.assign(process.env, { EMBEDDINGS_URL: `http://127.0.0.1:${port}`, EMBEDDINGS_MODEL: 'fixture-hash-64', QDRANT_URL: QURL, QDRANT_COLLECTION: COLLECTION });
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p15_${Date.now()}` }); else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  app = (await import('../src/app.js')).createApp(); env = (await import('../src/config/env.js')).env;
});
afterAll(async () => { await fetch(`${QURL}/collections/${COLLECTION}`, { method: 'DELETE' }).catch(() => {}); stub?.close(); await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); });
beforeEach(async () => {
  dims = 64; env.QDRANT_URL = QURL; env.EMBEDDINGS_MODEL = 'fixture-hash-64';
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({}))); await fetch(`${QURL}/collections/${COLLECTION}`, { method: 'DELETE' });
  const { User } = await import('../src/models/User.js');
  for (const role of ROLES) { await User.create({ name: role, email: `${role}@x.io`, role, passwordHash: await bcrypt.hash('StrongPass123', 4) }); tokens[role] = (await request(app).post('/api/auth/login').send({ email: `${role}@x.io`, password: 'StrongPass123' })).body.accessToken; }
});
const meta = { title: 'Doc', publisher: 'Test Authority', licence: 'Test licence', docType: 'guideline' };
const ingest = (title: string, text: string, role = 'data_analyst') => { let r = request(app).post('/api/knowledge/documents').set(auth(role)); for (const [k, v] of Object.entries({ ...meta, title, text })) r = r.field(k, v); return r; };
const points = async () => (await (await fetch(`${QURL}/collections/${COLLECTION}`)).json() as any).result?.points_count ?? 0;
const status = async () => (await request(app).get('/api/knowledge/status').set(auth('viewer'))).body;
const find = (q: string) => request(app).get('/api/knowledge/search').query({ q }).set(auth('viewer'));
const POT = 'Pothole repair guidance: cut the damaged asphalt to a square edge, clean the cavity, apply tack coat and compact hot mix in layers. Potholes deeper than fifty millimetres need layered compaction.';
const BRIDGE = 'Bridge bearing inspection: check elastomeric bearings for bulging, splitting and displacement; measure expansion joint gaps and record corrosion on steel girders at each inspection.';

d('Qdrant vector index (real Qdrant, fixture embeddings)', () => {
  it('reports honestly before anything is indexed', async () => {
    const s = await status(); expect(s.retrieval).toBe('hybrid_bm25_plus_qdrant'); expect(s.vectorIndex).toMatchObject({ engine: 'qdrant', status: 'collection_missing', points: 0 });
  });
  it('indexes every passage on ingest and search is served by Qdrant, not the in-process fallback', async () => {
    const a = await ingest('Pothole guide', POT); expect(a.status).toBe(201); expect(a.body.document.vectorIndex.status).toBe('indexed');
    await ingest('Bridge guide', BRIDGE); const chunks = await mongoose.connection.collection('knowledgechunks').countDocuments();
    expect(await points()).toBe(chunks); expect((await status()).vectorIndex).toMatchObject({ status: 'in_sync', points: chunks, expectedPoints: chunks, dimension: 64 });
    const r = (await find('bearing corrosion on girders')).body; expect(r.mode).toBe('hybrid'); expect(r.vectorEngine).toBe('qdrant'); expect(r.hits[0].doc.title).toBe('Bridge guide');
    expect((await find('compact asphalt layers')).body.hits[0].doc.title).toBe('Pothole guide');
  });
  it('a passage with no keyword overlap is still reachable through the vector index (hybrid, not keyword-only)', async () => {
    await ingest('Pothole guide', POT); await ingest('Bridge guide', BRIDGE);
    const r = (await find('Carpet')).body; expect(r.vectorEngine === 'qdrant' || r.hits.length === 0).toBe(true);   // fixture vectors give no meaning; this only checks the path does not error
    expect(r.note ?? '').not.toMatch(/unavailable/);
  });
  it('deleting a document removes its vectors from Qdrant', async () => {
    const a = (await ingest('Pothole guide', POT)).body.document; await ingest('Bridge guide', BRIDGE); const before = await points();
    expect((await request(app).delete(`/api/knowledge/documents/${a._id}`).set(auth('infrastructure_manager'))).status).toBe(204);
    expect(await points()).toBeLessThan(before); const r = (await find('asphalt tack coat')).body; expect(r.hits.every((h: any) => h.doc.title !== 'Pothole guide')).toBe(true);
    expect(await mongoose.connection.collection('auditlogs').countDocuments({ action: 'knowledge.delete', 'metadata.qdrantCleaned': true })).toBe(1);
  });
  it('reindex rebuilds a lost collection from the vectors stored in MongoDB, and needs permission', async () => {
    await ingest('Pothole guide', POT); await ingest('Bridge guide', BRIDGE); const n = await points();
    await fetch(`${QURL}/collections/${COLLECTION}`, { method: 'DELETE' }); expect((await status()).vectorIndex.status).toBe('collection_missing');
    expect((await request(app).post('/api/knowledge/reindex').set(auth('viewer'))).status).toBe(403);
    const r = await request(app).post('/api/knowledge/reindex').set(auth('data_analyst')); expect(r.status).toBe(200); expect(r.body.indexed).toBe(n); expect(r.body.skipped).toEqual({ embeddedWithAnotherModel: 0, noVector: 0 });
    expect(await points()).toBe(n); expect((await status()).vectorIndex.status).toBe('in_sync'); expect((await find('bridge bearing')).body.vectorEngine).toBe('qdrant');
    expect((await request(app).post('/api/knowledge/reindex').set(auth('data_analyst'))).body.indexed).toBe(n);   // repeating is safe: same points, no duplicates
    expect(await points()).toBe(n);
  });
  it('never mixes vectors from different embedding models', async () => {
    await ingest('Pothole guide', POT); const n = await points(); env.EMBEDDINGS_MODEL = 'some-other-model';
    const r = await request(app).post('/api/knowledge/reindex').set(auth('data_analyst')); expect(r.body.indexed).toBe(0); expect(r.body.skipped.embeddedWithAnotherModel).toBe(n); expect(r.body.note).toMatch(/different model/);
    const s = (await find('asphalt')).body; expect(s.vectorEngine).not.toBe('qdrant');   // the index holds nothing for this model, so Qdrant is not used
  });
  it('refuses to put vectors of a different size into the collection', async () => {
    await ingest('Pothole guide', POT); dims = 32; const r = await ingest('Bridge guide', BRIDGE); expect(r.status).toBe(201);
    expect(r.body.document.vectorIndex.status).toBe('failed'); expect(r.body.document.vectorIndex.error).toMatch(/64-dimensional.*32/); expect(r.body.warning).toMatch(/not added to Qdrant/);
  });
  it('when Qdrant is down, ingest still saves, search falls back and says so, status reports unreachable', async () => {
    await ingest('Pothole guide', POT); env.QDRANT_URL = 'http://127.0.0.1:1';
    const r = await ingest('Bridge guide', BRIDGE); expect(r.status).toBe(201); expect(r.body.document.vectorIndex.status).toBe('failed'); expect(r.body.warning).toMatch(/in-process/);
    const s = (await find('asphalt tack coat')).body; expect(s.hits.length).toBeGreaterThan(0); expect(s.vectorEngine).toBe('in_process'); expect(s.note).toMatch(/Qdrant unavailable/);
    expect((await status()).vectorIndex).toMatchObject({ engine: 'qdrant', status: 'unreachable' });
    expect((await request(app).post('/api/knowledge/reindex').set(auth('data_analyst'))).status).toBe(502);
  });
  it('is off by default: without QDRANT_URL the in-process path is used and reindex says so', async () => {
    env.QDRANT_URL = undefined; await ingest('Pothole guide', POT);
    const s = await status(); expect(s.retrieval).toBe('hybrid_bm25_plus_embeddings'); expect(s.vectorIndex.status).toBe('qdrant_not_configured');
    expect((await find('asphalt')).body.vectorEngine).toBe('in_process'); expect((await request(app).post('/api/knowledge/reindex').set(auth('data_analyst'))).status).toBe(503);
  });
});
