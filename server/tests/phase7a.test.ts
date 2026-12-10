import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';

// Fixture documents below are TEST TEXT written for these tests, not real government guidance.
const DRAIN = 'Drainage maintenance fixture.\n\nBlocked road drains cause water to pond on the carriageway. Ponding water weakens the sub-base and leads to potholes within weeks. Clear gully pots before the monsoon and inspect culverts for silt.\n\nRepairs to potholes should not be made until drainage is restored, otherwise the patch fails again.';
const BRIDGE = 'Bridge bearing fixture.\n\nElastomeric bearings should be inspected annually for bulging and splitting. Expansion joints must be kept clear of debris so that thermal movement is not restrained.';
let stub: http.Server; let stubUp = true; let embCalls = 0;
let app: any; let mongod: MongoMemoryServer | undefined; let env: any;
const tokens: Record<string, string> = {}; const auth = (r: string) => ({ Authorization: `Bearer ${tokens[r]}` });
const ROLES = ['viewer', 'data_analyst'];
const meta = { title: 'Road drainage fixture', publisher: 'Test Authority', licence: 'Test licence', docType: 'guideline' };

beforeAll(async () => {
  // OpenAI-compatible embeddings stub: 3-dim vectors by keyword family (drain / bridge / other).
  stub = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    embCalls++; if (!stubUp) { res.writeHead(500); return res.end('{}'); }
    const input: string[] = JSON.parse(b).input; res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: input.map((t) => ({ embedding: [/drain|pothole|water/i.test(t) ? 1 : 0, /bridge|bearing|joint/i.test(t) ? 1 : 0, 0.1] })) }));
  }); });
  await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p7a_${Date.now()}` });
  else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  env = (await import('../src/config/env.js')).env; app = (await import('../src/app.js')).createApp();
  env._stub = `http://127.0.0.1:${(stub.address() as any).port}`;
});
afterAll(async () => { await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); stub.close(); });
beforeEach(async () => {
  stubUp = true; embCalls = 0; env.EMBEDDINGS_URL = undefined; env.EMBEDDINGS_MODEL = undefined;
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  const { User } = await import('../src/models/User.js');
  for (const role of ROLES) { await User.create({ name: role, email: `${role}@x.io`, role, passwordHash: await bcrypt.hash('StrongPass123', 4) }); tokens[role] = (await request(app).post('/api/auth/login').send({ email: `${role}@x.io`, password: 'StrongPass123' })).body.accessToken; }
});
const ingest = (text: string, m: Record<string, string> = meta, role = 'data_analyst') => { let r = request(app).post('/api/knowledge/documents').set(auth(role)); for (const [k, v] of Object.entries({ ...m, text })) r = r.field(k, v); return r; };
const find = (q: string, role = 'viewer') => request(app).get(`/api/knowledge/search?q=${encodeURIComponent(q)}`).set(auth(role));

describe('knowledge base', () => {
  it('starts empty and says so; nothing is bundled', async () => {
    const s = (await request(app).get('/api/knowledge/status').set(auth('viewer'))).body; expect(s).toMatchObject({ documents: 0, chunks: 0, retrieval: 'bm25_only', embeddings: 'not_configured' }); expect(s.notSupported[0]).toContain('PDF');
    const r = (await find('drainage')).body; expect(r.hits).toEqual([]); expect(r.note).toContain('empty');
  });
  it('ingests with provenance, ranks by BM25, and returns citations; reference label says it is not asset fact', async () => {
    expect((await ingest(DRAIN)).status).toBe(201); expect((await ingest(BRIDGE, { ...meta, title: 'Bridge bearing fixture' })).status).toBe(201);
    const r = (await find('drainage potholes monsoon')).body;
    expect(r.mode).toBe('bm25'); expect(r.hits[0].doc).toMatchObject({ title: 'Road drainage fixture', publisher: 'Test Authority', licence: 'Test licence' }); expect(r.hits[0].citation).toContain('Road drainage fixture — Test Authority, passage');
    expect(r.hits[0].chunk.text).toContain('potholes'); expect(r.label).toContain('not facts about any specific asset');
    expect((await find('bearings expansion joints')).body.hits[0].doc.title).toBe('Bridge bearing fixture');
    expect((await find('xylophone zeppelin')).body.hits).toEqual([]);
  });
  it('chunks long documents with offsets that point back into the source text', async () => {
    const long = Array.from({ length: 30 }, (_, i) => `Section ${i}. Culvert silt inspection frequency item ${i} must be recorded by the inspector with date and location. `).join('\n\n');
    const r = await ingest(long); expect(r.body.document.chunkCount).toBeGreaterThan(2);
    const d = (await request(app).get(`/api/knowledge/documents/${r.body.document._id}`).set(auth('viewer'))).body;
    for (const p of d.passages) expect(long.slice(p.start, p.end)).toContain(p.text.slice(0, 40));
  });
  it('validation: metadata required, duplicates 409, short text, wrong/binary files, size, permissions', async () => {
    const { title, ...noTitle } = meta; expect((await ingest(DRAIN, noTitle)).status).toBe(400);
    expect((await ingest('too short')).status).toBe(400);
    expect((await ingest(DRAIN, { ...meta, sourceUrl: 'javascript:alert(1)' })).status).toBe(400);
    await ingest(DRAIN); const dup = await ingest(DRAIN); expect(dup.status).toBe(409); expect(dup.body.error.code).toBe('DUPLICATE');
    const file = (buf: Buffer, name: string) => { let r = request(app).post('/api/knowledge/documents').set(auth('data_analyst')).attach('file', buf, name); for (const [k, v] of Object.entries(meta)) r = r.field(k, v); return r; };
    expect((await file(Buffer.from('%PDF-1.4 ' + 'x'.repeat(100)), 'a.pdf')).status).toBe(422);   // not a readable PDF
    expect((await file(Buffer.from('plain text but named pdf ' + 'x'.repeat(100)), 'b.pdf')).status).toBe(415);
    expect((await file(Buffer.from('word'), 'c.docx')).status).toBe(415);
    expect((await file(Buffer.from([0, 1, 2, 3, 0, 5]), 'a.txt')).status).toBe(415);
    expect((await file(Buffer.from(BRIDGE), 'a.md')).status).toBe(201);
    expect((await ingest(DRAIN, meta, 'viewer')).status).toBe(403);
    expect((await request(app).get('/api/knowledge/search?q=a').set(auth('viewer'))).status).toBe(400);
  });
  it('ingests a real text PDF and refuses image-only PDFs', async () => {
    const { buildPdf } = await import('../src/modules/reports/pdf.js');
    const text = 'Blocked drains cause ponding water on the carriageway. Ponding weakens the sub-base and leads to potholes. Clear gully pots and inspect drainage before repair.';
    const good = await buildPdf({ title: 'Drain guidance', meta: [], sections: [{ heading: 'Guidance', items: [{ text }] }], footer: 'f' });
    const file = (buf: Buffer, name: string) => { let r = request(app).post('/api/knowledge/documents').set(auth('data_analyst')).attach('file', buf, name); for (const [k, v] of Object.entries({ title: 'PDF guide', publisher: 'Test Org', licence: 'Test licence', docType: 'guideline' })) r = r.field(k, v); return r; };
    const ok = await file(good, 'guide.pdf'); expect(ok.status).toBe(201);
    const s = await request(app).get('/api/knowledge/search?q=ponding+sub-base').set(auth('data_analyst')); expect(JSON.stringify(s.body.hits)).toContain('sub-base');
    const blank = await buildPdf({ title: '', meta: [], sections: [], footer: '' }); const none = await file(blank, 'blank.pdf'); expect(none.status).toBe(422); expect(none.body.error.code).toBe('PDF_NO_TEXT');
  });
  it('delete removes the document and its passages from search', async () => {
    const id = (await ingest(DRAIN)).body.document._id; expect((await find('culverts')).body.hits).toHaveLength(1);
    expect((await request(app).delete(`/api/knowledge/documents/${id}`).set(auth('viewer'))).status).toBe(403);
    expect((await request(app).delete(`/api/knowledge/documents/${id}`).set(auth('data_analyst'))).status).toBe(204);
    expect((await find('culverts')).body.hits).toEqual([]);
  });
});

describe('optional embeddings (OpenAI-compatible provider stub)', () => {
  it('uses hybrid retrieval when configured and every passage got a vector', async () => {
    env.EMBEDDINGS_URL = env._stub; env.EMBEDDINGS_MODEL = 'stub-embed';
    const r = await ingest(DRAIN); expect(r.body.document.embedding.status).toBe('complete'); expect(r.body.warning).toBeUndefined();
    const s = (await find('water pooling on carriageway')).body;      // shares no BM25 terms with the text except "water"; semantic side still ranks it
    expect(s.mode).toBe('hybrid'); expect(s.hits.length).toBeGreaterThan(0);
    expect((await request(app).get('/api/knowledge/status').set(auth('viewer'))).body).toMatchObject({ retrieval: 'hybrid_bm25_plus_embeddings', chunksWithEmbeddings: 1 });
  });
  it('degrades honestly: failed embeddings at ingest -> stored for keyword search with a warning; failed at query -> BM25 plus a note', async () => {
    env.EMBEDDINGS_URL = env._stub; env.EMBEDDINGS_MODEL = 'stub-embed'; stubUp = false;
    const r = await ingest(DRAIN); expect(r.status).toBe(201); expect(r.body.document.embedding.status).toBe('failed'); expect(r.body.warning).toContain('keyword search only');
    const s = (await find('culverts silt')).body; expect(s.mode).toBe('bm25'); expect(s.hits).toHaveLength(1); expect(s.note).toBeTruthy();
  });
});
