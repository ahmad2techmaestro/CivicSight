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
import { User } from './models/User.js';
import bcrypt from 'bcryptjs';

// One-time bootstrap for hosts without a shell. If BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD (min 10 chars) are set and the
// database has no super admin yet, create one. It never changes an existing account. Remove both variables once you can log in.
async function bootstrapAdmin(): Promise<void> {
  const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!email || !password) return;
  if (password.length < 10) { logger.error('BOOTSTRAP_ADMIN_PASSWORD must be at least 10 characters; skipping admin bootstrap'); return; }
  if (await User.exists({ role: 'super_admin' })) return;
  if (await User.exists({ email })) { logger.error('BOOTSTRAP_ADMIN_EMAIL already belongs to a non-admin account; skipping admin bootstrap'); return; }
  await User.create({ name: 'Super Admin', email, role: 'super_admin', passwordHash: await bcrypt.hash(password, 12) });
  logger.info('Bootstrap: super admin created');
}

export async function createServerlessApp(): Promise<Express> {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set. Add your MongoDB Atlas connection string in the hosting project settings.');
  await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 8000, maxPoolSize: 5 });
  try { await ensureGeoSchema(); } catch (err) { logger.error({ err }, 'PostGIS unavailable; GIS endpoints will fail until fixed'); }
  try { await bootstrapAdmin(); } catch (err) { logger.error({ err }, 'Admin bootstrap failed'); }
  return createApp();
}
