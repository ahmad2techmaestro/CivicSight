import http from 'node:http';
import mongoose from 'mongoose';
import { env } from './config/env.js';
import { createApp } from './app.js';
import './modules/detections/detection.service.js';
import './realtime/events.js';
import { startWorkers, closeQueues } from './queue/index.js';
import { startMqtt, stopMqtt } from './modules/iot/mqtt.js';
import { initSocket, closeSocket } from './realtime/socket.js';
import { ensureGeoSchema, closePg } from './geo/pg.js';
import { logger } from './utils/logger.js';

async function main() {
  await mongoose.connect(env.MONGODB_URI);
  logger.info('MongoDB connected');
  try { if (await ensureGeoSchema()) logger.info('PostGIS schema ready'); } catch (err) { logger.error({ err }, 'PostGIS unavailable; GIS endpoints will fail until fixed'); }
  const server = http.createServer(createApp());
  initSocket(server);
  startWorkers();
  startMqtt();
  server.listen(env.PORT, () => logger.info(`API listening on :${env.PORT}`));
  const shutdown = async () => { server.close(); await closeSocket(); await stopMqtt(); await closeQueues(); await mongoose.disconnect(); await closePg(); process.exit(0); };
  process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
}
main().catch((e) => { logger.error(e, 'fatal startup error'); process.exit(1); });
