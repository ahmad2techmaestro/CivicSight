import { Schema, model, Types } from 'mongoose';
// Change feed of the digital twin: what changed on which asset, when, and who/what caused it. Facts only, no inference.
const schema = new Schema({
  asset: { type: Types.ObjectId, ref: 'Asset', index: true },
  kind: { type: String, enum: ['health', 'risk', 'incident', 'maintenance', 'sensor', 'visit', 'location', 'condition'], required: true, index: true },
  summary: { type: String, required: true, maxlength: 240 },
  data: Schema.Types.Mixed,
  actor: { type: Types.ObjectId, ref: 'User' },
}, { timestamps: { createdAt: true, updatedAt: false } });
schema.index({ createdAt: 1 }, { expireAfterSeconds: 180 * 86400 });
schema.index({ asset: 1, createdAt: -1 });
export const TwinChange = model('TwinChange', schema);
