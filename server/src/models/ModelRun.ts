import { Schema, model, Types } from 'mongoose';
// One row per training attempt, including rejected and insufficient-data attempts, so nothing about model quality is hidden.
const schema = new Schema({
  model: { type: String, default: 'next_score_gradient_boosting', index: true },
  status: { type: String, enum: ['deployed', 'candidate', 'superseded', 'declined', 'rejected', 'insufficient_data'], required: true, index: true },
  version: String, nPairs: Number, nAssets: Number, metrics: Schema.Types.Mixed, interval80AbsError: Number,
  decision: String, reason: String, cv: String, deployRule: String,
  // Retrain flow: a candidate becomes the active model only when a person promotes it. Rolling back promotes an earlier artifact again.
  deployedAt: Date, promotedBy: { type: Types.ObjectId, ref: 'User' }, decisionNote: String, retrainOf: String, supersededAt: Date, decidedBy: { type: Types.ObjectId, ref: 'User' }, forwardCheck: Schema.Types.Mixed,
  includesDemoData: { type: Boolean, default: false }, trainedBy: { type: Types.ObjectId, ref: 'User' },
}, { timestamps: true });
export const ModelRun = model('ModelRun', schema);
