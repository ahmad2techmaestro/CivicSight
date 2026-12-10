import { Router } from 'express';
import mongoose from 'mongoose';
import { getPool } from '../../geo/pg.js';
import { redisStatus } from '../../queue/index.js';
import { ping } from '../detections/aiClient.js';
export const healthRouter = Router();
// Liveness: process is up. Readiness: dependencies reachable. Optional services report their true status.
healthRouter.get('/live', (_req, res) => res.json({ status: 'ok' }));
healthRouter.get('/ready', async (_req, res) => {
  const mongo = mongoose.connection.readyState === 1;
  let postgis = 'not_configured';
  const p = getPool();
  if (p) { try { await p.query('SELECT 1'); postgis = 'up'; } catch { postgis = 'down'; } }
  res.status(mongo ? 200 : 503).json({
    status: mongo ? 'ready' : 'not_ready',
    dependencies: {
      mongodb: mongo ? 'up' : 'down',
      postgis, redis: await redisStatus(), aiService: await ping(), agentService: 'not_configured',
    },
  });
});
