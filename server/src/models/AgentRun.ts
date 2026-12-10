import { Schema, model, Types } from 'mongoose';
export const FINDING_CLASSES = ['verified_fact', 'historical_observation', 'model_prediction', 'probable_explanation', 'unverified_hypothesis'] as const;
export type FindingClass = (typeof FINDING_CLASSES)[number];

// One document per investigation: the persisted workflow state (checkpoint after every agent), the audit trail, the report and the
// pending human decisions. optimisticConcurrency makes two simultaneous approvals of the same action conflict instead of double-executing.
const schema = new Schema({
  kind: { type: String, default: 'investigation' },
  question: { type: String, required: true, maxlength: 1000 },
  asset: { type: Types.ObjectId, ref: 'Asset', required: true, index: true },
  requestedBy: { type: Types.ObjectId, ref: 'User', required: true }, requesterRole: String,
  status: { type: String, enum: ['queued', 'running', 'awaiting_approval', 'completed', 'partial', 'failed'], default: 'queued', index: true },
  options: { allowExternalFetch: { type: Boolean, default: false }, useLlm: { type: Boolean, default: true } },
  plan: { type: [String], default: [] }, intent: String,
  done: { type: [String], default: [] },
  steps: { type: [{ agent: String, status: { type: String, enum: ['running', 'ok', 'skipped', 'failed'] }, startedAt: Date, finishedAt: Date, attempts: Number, summary: String, error: String }], default: [] },
  findings: { type: [Schema.Types.Mixed], default: [] }, gaps: { type: [Schema.Types.Mixed], default: [] }, references: { type: [Schema.Types.Mixed], default: [] },
  proposedActions: { type: [Schema.Types.Mixed], default: [] },
  claims: { type: Schema.Types.Mixed, default: {} },   // one entry per decided action: the atomic guard against double decisions
  verification: { type: Schema.Types.Mixed },   // supervisor's cross-checks
  origin: { kind: { type: String, enum: ['asset', 'detection'], default: 'asset' }, detection: { type: Types.ObjectId, ref: 'Detection' } },
  report: { markdown: String, generatedAt: Date },
  narrative: { status: { type: String, enum: ['not_requested', 'not_configured', 'ok', 'rejected', 'failed'], default: 'not_requested' }, model: String, text: String, note: String },
  error: String, lastHeartbeat: Date,
}, { timestamps: true, optimisticConcurrency: true });
export const AgentRun = model('AgentRun', schema);
