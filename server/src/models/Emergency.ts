import { Schema, model, Types } from 'mongoose';
export const EMERGENCY_STEPS = [
  { key: 'notify_leadership', label: 'Notify department head and city leadership' },
  { key: 'dispatch_crew', label: 'Dispatch a response crew' },
  { key: 'secure_site', label: 'Secure the site (barricade, divert traffic)' },
  { key: 'public_notice', label: 'Record that a public notice was issued (CivicSight does not send public alerts)' },
  { key: 'restore_service', label: 'Restore or make the asset safe' },
  { key: 'post_review', label: 'Hold a post-incident review' },
] as const;
const step = new Schema({ key: String, label: String, status: { type: String, enum: ['todo', 'done', 'skipped'], default: 'todo' }, by: { type: Types.ObjectId, ref: 'User' }, at: Date, note: { type: String, maxlength: 500 } }, { _id: false });
const entry = new Schema({ at: { type: Date, default: Date.now }, by: { type: Types.ObjectId, ref: 'User' }, kind: { type: String, enum: ['declared', 'step', 'note', 'status'] }, text: { type: String, maxlength: 1000 } }, { _id: false });
const schema = new Schema({
  incident: { type: Types.ObjectId, ref: 'Incident', required: true, index: true }, asset: { type: Types.ObjectId, ref: 'Asset' },
  level: { type: String, enum: ['major', 'severe'], required: true }, status: { type: String, enum: ['active', 'contained', 'closed'], default: 'active', index: true },
  summary: { type: String, required: true, maxlength: 600 }, commander: { type: Types.ObjectId, ref: 'User' }, declaredBy: { type: Types.ObjectId, ref: 'User', required: true },
  steps: { type: [step], default: [] }, timeline: { type: [entry], default: [] }, containedAt: Date, closedAt: Date, closeNote: { type: String, maxlength: 1000 },
}, { timestamps: true });
export const Emergency = model('Emergency', schema);
