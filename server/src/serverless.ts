// Startup for hosts that run the API as a serverless function (see api/index.mjs). The long-lived server (server.ts) keeps its own startup.
// Not started here: Socket.IO, the MQTT bridge and BullMQ workers. Jobs run inline because REDIS_URL is normally unset in this mode.
import type { Express } from 'express';
import mongoose from 'mongoose';
import { env } from './config/env.js';
import { createApp } from './app.js';
import './modules/detections/detection.service.js';
import './realtime/events.js';
import { ensureGeoSchema } from './geo/pg.js';
import { logger } from './utils/logger.js';

export async function createServerlessApp(): Promise<Express> {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set. Add your MongoDB Atlas connection string in the hosting project settings.');
  await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 8000, maxPoolSize: 5 });
  try { await ensureGeoSchema(); } catch (err) { logger.error({ err }, 'PostGIS unavailable; GIS endpoints will fail until fixed'); }
  return createApp();
}
