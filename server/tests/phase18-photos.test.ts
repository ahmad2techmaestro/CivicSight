import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';

let app: any; let mongod: MongoMemoryServer | undefined; let Incident: any; let token = '';
const jpeg = (n = 64) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, 1)]);
const png = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 2)]);
beforeAll(async () => {
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p18_${Date.now()}` }); else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  app = (await import('../src/app.js')).createApp(); Incident = (await import('../src/models/Incident.js')).Incident;
});
afterAll(async () => { await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); });
beforeEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
  const { User } = await import('../src/models/User.js');
  await User.create({ name: 'Viewer', email: 'v@x.io', role: 'viewer', passwordHash: await bcrypt.hash('StrongPass123', 4) });
  token = (await request(app).post('/api/auth/login').send({ email: 'v@x.io', password: 'StrongPass123' })).body.accessToken;
});
const file = async (code: string, buf: Buffer, name = 'p.jpg') => request(app).post(`/api/public/complaints/${code}/photo`).attach('photo', buf, { filename: name, contentType: 'image/jpeg' });
const report = async () => (await request(app).post('/api/public/complaints').send({ category: 'road_damage', description: 'Big pothole near the bus stop', locationText: 'MG Road bus stop' })).body.trackingCode as string;

describe('citizen photo upload', () => {
  it('accepts a JPEG and PNG, staff can view them, anonymous cannot, and tracking never exposes them', async () => {
    const code = await report();
    expect((await file(code, jpeg())).status).toBe(201);
    expect((await file(code.toLowerCase(), png(), 'x.png')).body.photos).toBe(2);
    const inc = await Incident.findOne({ trackingCode: code }).lean();
    const r = await request(app).get(`/api/incidents/${inc._id}/photos/0`).set({ Authorization: `Bearer ${token}` }).buffer(true).parse((res: any, cb: any) => { const c: Buffer[] = []; res.on('data', (d: Buffer) => c.push(d)); res.on('end', () => cb(null, Buffer.concat(c))); });
    expect(r.status).toBe(200); expect(r.headers['content-type']).toBe('image/jpeg'); expect(r.headers['x-content-type-options']).toBe('nosniff'); expect(Buffer.compare(r.body, jpeg())).toBe(0);
    expect((await request(app).get(`/api/incidents/${inc._id}/photos/0`)).status).toBe(401);
    expect((await request(app).get(`/api/incidents/${inc._id}/photos/5`).set({ Authorization: `Bearer ${token}` })).status).toBe(404);
    expect(JSON.stringify((await request(app).get(`/api/public/complaints/${code}`)).body)).not.toMatch(/photo|key/i);
  });
  it('rejects non-images by magic bytes whatever the name or declared type says', async () => {
    const code = await report();
    expect((await file(code, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'a.jpg')).status).toBe(400);
    expect((await file(code, Buffer.from('GIF89a' + 'x'.repeat(40)), 'a.jpg')).status).toBe(400);
    expect((await file(code, Buffer.from('plain text file content here'), 'a.png')).status).toBe(400);
    expect((await request(app).post(`/api/public/complaints/${code}/photo`)).status).toBe(400);
    expect((await Incident.findOne({ trackingCode: code }).lean()).photos ?? []).toHaveLength(0);
  });
  it('enforces size, count, code and 24-hour limits', async () => {
    const code = await report();
    expect((await file(code, jpeg(5 * 1024 * 1024 + 10))).status).toBe(413);
    for (let i = 0; i < 3; i++) expect((await file(code, jpeg())).status).toBe(201);
    expect((await file(code, jpeg())).status).toBe(400);
    expect((await file('CS-AAAAA-BBBBB', jpeg())).status).toBe(404);
    expect((await file('nonsense', jpeg())).status).toBe(404);
    const old = await report(); await Incident.collection.updateOne({ trackingCode: old }, { $set: { createdAt: new Date(Date.now() - 25 * 3600_000) } });
    expect((await file(old, jpeg())).status).toBe(400);
  });
});
