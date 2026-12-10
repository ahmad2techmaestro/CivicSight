// Usage: SEED_ADMIN_EMAIL=... SEED_ADMIN_PASSWORD=... npm run seed:admin
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import { User } from '../models/User.js';

const email = process.env.SEED_ADMIN_EMAIL;
const pw = process.env.SEED_ADMIN_PASSWORD;
if (!email || !pw || pw.length < 10) { console.error('Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD (min 10 chars).'); process.exit(1); }
await mongoose.connect(env.MONGODB_URI);
const passwordHash = await bcrypt.hash(pw, 12);
const existing = await User.findOne({ email: email.toLowerCase() });
if (existing) { existing.set({ role: 'super_admin', passwordHash, isActive: true }); await existing.save(); }
else await User.create({ name: 'Super Admin', email, role: 'super_admin', passwordHash });
console.log(`Super admin ready: ${email}`);
await mongoose.disconnect();
