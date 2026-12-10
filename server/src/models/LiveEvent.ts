import { Schema, model } from 'mongoose';
// Short-lived activity feed so the Live Monitoring page can show recent history on load. Titles and ids only.
const schema = new Schema({
  type: { type: String, required: true, index: true },
  severity: { type: String, enum: ['info', 'low', 'medium', 'high', 'critical'], default: 'info' },
  title: { type: String, required: true, maxlength: 200 },
  link: String, data: Schema.Types.Mixed,
}, { timestamps: { createdAt: true, updatedAt: false } });
schema.index({ createdAt: 1 }, { expireAfterSeconds: 7 * 86400 });
export const LiveEvent = model('LiveEvent', schema);
