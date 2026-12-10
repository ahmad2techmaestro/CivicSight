import { randomBytes } from 'node:crypto';
import { Schema, model, Types } from 'mongoose';
export const TASK_STATUS = ['proposed', 'approved', 'in_progress', 'completed', 'cancelled'] as const;
const schema = new Schema({
  asset: { type: Types.ObjectId, ref: 'Asset', required: true, index: true },
  incident: { type: Types.ObjectId, ref: 'Incident' },
  title: { type: String, required: true, trim: true, maxlength: 200 },
  description: { type: String, maxlength: 4000 },
  priority: { type: String, enum: ['low', 'medium', 'high', 'urgent'], default: 'medium' },
  status: { type: String, enum: TASK_STATUS, default: 'proposed', index: true },
  dueDate: Date,
  workOrderNo: { type: String, index: true, default: () => `WO-${new Date().getFullYear()}-${randomBytes(3).toString('hex').toUpperCase()}` },
  department: { type: Schema.Types.ObjectId, ref: 'Department', index: true }, assignedTo: { type: Schema.Types.ObjectId, ref: 'User', index: true },
  estimatedCost: { type: Number, min: 0 }, actualCost: { type: Number, min: 0 }, // entered by a person, same currency across the deployment

  createdBy: { type: Types.ObjectId, ref: 'User' },
  // Human approval is recorded explicitly; agents (Phase 7) may only create `proposed` tasks.
  approvedBy: { type: Types.ObjectId, ref: 'User' },
  approvedAt: Date,
  completedAt: Date,
}, { timestamps: true });
schema.index({ createdAt: -1 });
schema.index({ asset: 1, status: 1 });
export const MaintenanceTask = model('MaintenanceTask', schema);
