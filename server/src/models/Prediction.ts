import { Schema, model, Types } from 'mongoose';
// Predictions are NEVER written to Asset.healthHistory (observed data). They live here, with method, version and confidence.
const schema = new Schema({
  kind: { type: String, enum: ['health_forecast'], default: 'health_forecast', index: true },
  asset: { type: Types.ObjectId, ref: 'Asset', required: true, index: true },
  method: { type: String, required: true }, modelVersion: String,
  generatedAt: { type: Date, default: Date.now, index: true }, horizonDays: Number, targetDate: { type: Date, index: true },
  predictedScore: Number, interval80: [Number], confidence: { level: String, basis: String },
  inputs: { nPoints: Number, spanDays: Number, lastObservedScore: Number, lastObservedAt: Date, usedReset: Boolean },
  mlEstimate: { predictedScore: Number, interval80: [Number], version: String },
  includesDemoData: { type: Boolean, default: false }, createdBy: { type: Types.ObjectId, ref: 'User' },
});
export const Prediction = model('Prediction', schema);
