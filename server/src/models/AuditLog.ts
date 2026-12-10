import { Schema, model, Types } from 'mongoose';
const schema = new Schema(
  {
    actor: { type: Types.ObjectId, ref: 'User', index: true },
    actorEmail: String,
    action: { type: String, required: true, index: true },
    resource: String,
    resourceId: String,
    ip: String,
    metadata: Schema.Types.Mixed,
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
export const AuditLog = model('AuditLog', schema);
