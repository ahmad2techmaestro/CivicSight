import { Schema, model, Types } from 'mongoose';
export const FENCE_KINDS = ['watch', 'restricted', 'inspection_zone'] as const;
export const FENCE_TRIGGERS = ['incident', 'visit', 'asset'] as const;

// `ring` is a flat [lng1, lat1, lng2, lat2, ...] list (open ring). Flat on purpose: nested arrays are not portable across stores.
const fence = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  description: { type: String, maxlength: 1000 },
  kind: { type: String, enum: FENCE_KINDS, default: 'watch' },
  ring: { type: [Number], required: true },
  active: { type: Boolean, default: true, index: true },
  triggers: { type: [{ type: String, enum: FENCE_TRIGGERS }], default: ['incident', 'visit'] },
  minSeverity: { type: String, enum: ['low', 'medium', 'high', 'critical'], default: 'low' },
  notifyRoles: { type: [String], default: ['infrastructure_manager', 'org_admin', 'super_admin'] },
  createdBy: { type: Types.ObjectId, ref: 'User' },
}, { timestamps: true });
export const Geofence = model('Geofence', fence);

// Record of something that happened inside a zone. Short-lived on purpose; the incident/visit itself is the durable record.
const ev = new Schema({
  fence: { type: Types.ObjectId, ref: 'Geofence', index: true },
  kind: { type: String, enum: FENCE_TRIGGERS },
  refId: String, title: { type: String, maxlength: 200 }, severity: String,
}, { timestamps: { createdAt: true, updatedAt: false } });
ev.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 86400 });
export const GeofenceEvent = model('GeofenceEvent', ev);
