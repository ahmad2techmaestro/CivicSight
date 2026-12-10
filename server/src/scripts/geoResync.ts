import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { ensureGeoSchema, closePg } from '../geo/pg.js';
import { resyncAll } from '../modules/gis/gis.routes.js';
await mongoose.connect(env.MONGODB_URI);
if (!(await ensureGeoSchema())) { console.error('POSTGRES_URL is not set.'); process.exit(1); }
console.log('Resynced', await resyncAll());
await closePg(); await mongoose.disconnect();
