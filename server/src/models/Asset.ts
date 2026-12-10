import { Schema, model, Types } from 'mongoose';

export const ASSET_CATEGORIES = ['road', 'bridge', 'building', 'drainage', 'pipeline', 'traffic', 'streetlight', 'public_asset'] as const;
export const RISK_LEVELS = ['low', 'moderate', 'high', 'critical'] as const;

const inspectionSchema = new Schema({
  inspector: { type: Types.ObjectId, ref: 'User', required: true },
  inspectedAt: { type: Date, default: Date.now },
  score: { type: Number, min: 0, max: 100, required: true },
  notes: { type: String, maxlength: 4000 },
  damageFindings: [{ type: { type: String, maxlength: 80 }, severity: { type: String, enum: ['low', 'medium', 'high', 'critical'] }, description: { type: String, maxlength: 1000 } }],
}, { _id: true });

const schema = new Schema(
  {
    assetId: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    category: { type: String, enum: ASSET_CATEGORIES, required: true, index: true },
    description: { type: String, maxlength: 2000 },
    location: {
      type: { type: String, enum: ['Point'], default: 'Point' },
      coordinates: {
        type: [Number], required: true,
        validate: { validator: (v: number[]) => v.length === 2 && v[0] >= -180 && v[0] <= 180 && v[1] >= -90 && v[1] <= 90, message: 'coordinates must be [longitude, latitude]' },
      },
    },
    condition: { type: String, enum: ['good', 'fair', 'poor', 'critical', 'unknown'], default: 'unknown' },
    // Optional lifecycle facts, entered by a person. Used only for the rule-based repair-or-replace view; never inferred.
    lengthKm: { type: Number, min: 0 }, installedYear: { type: Number, min: 1800, max: 2200 }, designLifeYears: { type: Number, min: 1, max: 300 }, replacementCost: { type: Number, min: 0 },
    // Append-only: every change of the recorded position (from/to are flat [lng, lat]).
    locationHistory: { type: [{ from: [Number], to: [Number], at: { type: Date, default: Date.now }, by: { type: Types.ObjectId, ref: 'User' }, reason: { type: String, maxlength: 300 } }], default: [] },
    healthScore: { type: Number, min: 0, max: 100 },
    riskLevel: { type: String, enum: RISK_LEVELS, default: 'low', index: true },
    inspections: { type: [inspectionSchema], default: [] },
    // Append-only history of observed scores (source = inspection). Predicted scores live in Phase 6 collections, never here.
    healthHistory: { type: [{ score: Number, at: Date, source: { type: String, default: 'inspection' } }], default: [] },
    // Media metadata only; secure upload/storage arrives with the Phase 3 detection pipeline.
    media: { type: [{ kind: { type: String, enum: ['image', 'video'] }, storageKey: String, uploadedAt: Date }], default: [] },
    createdBy: { type: Types.ObjectId, ref: 'User' },
    // Operator-set: a person decides which assets the city treats as critical. Never inferred.
    critical: { type: Boolean, default: false, index: true },
    isDemo: { type: Boolean, default: false, index: true },
  },
  { timestamps: true },
);
schema.index({ location: '2dsphere' });
schema.index({ createdAt: -1 });
schema.index({ category: 1, createdAt: -1 });
schema.index({ isDemo: 1, riskLevel: 1 });
export const Asset = model('Asset', schema);
