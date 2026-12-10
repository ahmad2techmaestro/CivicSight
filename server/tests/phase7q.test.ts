import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import bcrypt from 'bcryptjs';

// Real Redis + BullMQ worker for the "investigate" queue. Skipped (not faked) without TEST_REDIS_URL.
const REDIS = process.env.TEST_REDIS_URL; const d = REDIS ? describe : describe.skip;
let app: any; let mongod: MongoMemoryServer | undefined; let token = ''; let asset: any;
beforeAll(async () => {
  if (!REDIS) return;
  Object.assign(process.env, { REDIS_URL: REDIS, RUN_WORKERS: 'true' });
  if (process.env.TEST_MONGODB_URI) await mongoose.connect(process.env.TEST_MONGODB_URI, { dbName: `cs_p7q_${Date.now()}` }); else { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri()); }
  const q = await import('../src/queue/index.js'); await q.redis().flushdb();
  app = (await import('../src/app.js')).createApp(); q.startWorkers();
  const { User } = await import('../src/models/User.js'); await User.create({ name: 'Manager', email: 'm@x.io', role: 'infrastructure_manager', passwordHash: await bcrypt.hash('StrongPass123', 4) });
  token = (await request(app).post('/api/auth/login').send({ email: 'm@x.io', password: 'StrongPass123' })).body.accessToken;
  asset = await (await import('../src/models/Asset.js')).Asset.create({ assetId: 'Q-1', name: 'Queue road', category: 'road', location: { type: 'Point', coordinates: [77.6, 12.97] }, healthScore: 50, riskLevel: 'high' });
  await (await import('../src/models/Incident.js')).Incident.create({ title: 'Open pothole', asset: asset._id, severity: 'high', status: 'open' });
});
afterAll(async () => { if (!REDIS) return; await (await import('../src/queue/index.js')).closeQueues(); await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect(); await mongod?.stop(); });

d('agent investigations via the real queue', () => {
  it('returns immediately as queued, then a worker completes the run', async () => {
    const r = await request(app).post('/api/agents/investigations').set({ Authorization: `Bearer ${token}` }).send({ assetId: asset.id, question: 'Why does this road keep getting damaged?', useLlm: false });
    expect(r.status).toBe(202); expect(r.body.execution).toBe('queue'); expect(r.body.status).toBe('queued');
    let run: any; for (let i = 0; i < 60; i++) { run = (await request(app).get(`/api/agents/investigations/${r.body._id}`).set({ Authorization: `Bearer ${token}` })).body; if (!['queued', 'running'].includes(run.status)) break; await new Promise((x) => setTimeout(x, 250)); }
    expect(['awaiting_approval', 'completed', 'partial']).toContain(run.status);
    expect(run.steps.find((s: any) => s.agent === 'civic_report').status).toBe('ok'); expect(run.findings.length).toBeGreaterThan(0);
    const st = (await request(app).get('/api/agents/status').set({ Authorization: `Bearer ${token}` })).body; expect(st.execution).toBe('queued_worker');
  });
});
