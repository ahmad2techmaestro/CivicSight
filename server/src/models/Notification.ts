import { Schema, model, Types } from 'mongoose';
const schema = new Schema({
  user: { type: Types.ObjectId, ref: 'User', required: true },
  type: { type: String, required: true },
  severity: { type: String, enum: ['info', 'low', 'medium', 'high', 'critical'], default: 'info' },
  title: { type: String, required: true, maxlength: 200 },
  body: { type: String, maxlength: 1000 },
  link: { type: String, maxlength: 200 },          // in-app path only
  data: Schema.Types.Mixed,
  dedupeKey: { type: String, index: true },
  readAt: Date,
}, { timestamps: { createdAt: true, updatedAt: false } });
schema.index({ user: 1, readAt: 1, createdAt: -1 });
schema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 86400 });
export const Notification = model('Notification', schema);
