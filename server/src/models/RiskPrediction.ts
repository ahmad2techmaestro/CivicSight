import { Schema, model, Types } from 'mongoose';
// Every risk score ever produced is stored with the model version and the inputs, so its accuracy can be measured later against what actually happened.
const t = { score: Number, index: Number, band: String };
const schema = new Schema({
  asset: { type: Types.ObjectId, ref: 'Asset', required: true, index: true },
  version: { type: String, required: true }, basis: { type: String, default: 'simulated' },
  generatedAt: { type: Date, default: Date.now, index: true },
  healthAtPrediction: Number, coverage: Number, missingExternal: [String],
  deterioration30d: t, flood30d: t, failure90d: t, maintenance90d: t, severityPHigh: Number,
}, { timestamps: false });
schema.index({ asset: 1, version: 1, generatedAt: -1 });
export const RiskPrediction = model('RiskPrediction', schema);
