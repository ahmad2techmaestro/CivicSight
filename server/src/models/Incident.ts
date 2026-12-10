import { randomBytes } from 'node:crypto';
import { Schema, model, Types } from 'mongoose';
export const SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
export const INCIDENT_STATUS = ['open', 'investigating', 'resolved', 'dismissed'] as const;

const schema = new Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, maxlength: 4000 },
    asset: { type: Types.ObjectId, ref: 'Asset', index: true },
    severity: { type: String, enum: SEVERITIES, required: true, index: true },
    status: { type: String, enum: INCIDENT_STATUS, default: 'open', index: true },
    source: { type: String, enum: ['manual', 'detection', 'complaint'], default: 'manual' },
    ticketNo: { type: String, index: true, default: () => `INC-${new Date().getFullYear()}-${randomBytes(3).toString('hex').toUpperCase()}` },
    // Civic complaints: how it arrived and who reported it (as given by the reporter; not verified).
    channel: { type: String, enum: ['staff', 'phone', 'walk_in', 'email', 'social', 'citizen_app'] },
    reporter: { name: { type: String, maxlength: 120 }, contact: { type: String, maxlength: 200 } },
    // Public portal: a random code the citizen keeps to check status (never the internal ticket), and the category they chose. Unverified until staff review.
    trackingCode: { type: String, index: true }, publicCategory: { type: String, maxlength: 40 }, locationText: { type: String, maxlength: 300 }, citizenHazard: Boolean,
    // Citizen-supplied photos (max 3). Stored privately; only staff with incidents:read can view them. EXIF is NOT stripped and may contain GPS.
    photos: { type: [{ key: String, mime: String, size: Number, at: Date, _id: false }], default: undefined },
    department: { type: Types.ObjectId, ref: 'Department', index: true },
    routing: { type: String, enum: ['auto', 'manual'] },
    assignedTo: { type: Types.ObjectId, ref: 'User', index: true },
    location: {
      type: { type: String, enum: ['Point'], default: 'Point' },
      coordinates: { type: [Number], validate: { validator: (v: number[]) => !v || v.length === 0 || (v.length === 2 && Math.abs(v[0]) <= 180 && Math.abs(v[1]) <= 90), message: 'coordinates must be [longitude, latitude]' } },
    },
    detection: { type: Types.ObjectId, ref: 'Detection' },
    reportedBy: { type: Types.ObjectId, ref: 'User' },
    resolvedAt: Date,
    firstResponseAt: Date,   // first time a person moved it out of 'open' or assigned it; unset for older incidents (unknown, not assumed)
    isDemo: { type: Boolean, default: false, index: true },
  },
  { timestamps: true },
);
schema.index({ createdAt: -1 });
schema.index({ asset: 1, createdAt: -1 });
schema.index({ isDemo: 1, status: 1, severity: 1 });
export const Incident = model('Incident', schema);
