import { Schema, model, Types } from 'mongoose';
import { SENSOR_KINDS } from './Sensor.js';
// A registered sensor gateway or device. The secret is shown once at creation and only its SHA-256 hash is stored.
const threshold = new Schema({
  kind: { type: String, enum: SENSOR_KINDS, required: true },
  op: { type: String, enum: ['above', 'below'], required: true },
  value: { type: Number, required: true },
  severity: { type: String, enum: ['low', 'medium', 'high', 'critical'], default: 'medium' },
}, { _id: false });
const schema = new Schema({
  name: { type: String, required: true, trim: true, minlength: 2, maxlength: 120 },
  asset: { type: Types.ObjectId, ref: 'Asset', required: true, index: true },
  kinds: { type: [String], enum: SENSOR_KINDS, validate: (v: string[]) => v.length > 0 },
  keyPrefix: { type: String, required: true, unique: true }, keyHash: { type: String, required: true, select: false },
  status: { type: String, enum: ['active', 'revoked'], default: 'active', index: true },
  expectedIntervalMin: { type: Number, default: 60, min: 1, max: 10080 },
  thresholds: { type: [threshold], default: [] },
  lastSeenAt: Date, readingCount: { type: Number, default: 0 },
  createdBy: { type: Types.ObjectId, ref: 'User' }, revokedAt: Date,
}, { timestamps: true });
export const Device = model('Device', schema);
