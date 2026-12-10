import { Schema, model, Types } from 'mongoose';
export const EVIDENCE_KINDS = ['weather', 'air_quality', 'flood', 'geospatial', 'dataset'] as const;
export const VERIFICATION = ['unverified', 'verified', 'rejected'] as const;

// Every external fact keeps its provenance: who said it, where, when we fetched it, when the data itself is from, under what licence.
const schema = new Schema({
  kind: { type: String, enum: EVIDENCE_KINDS, required: true, index: true },
  title: { type: String, required: true, maxlength: 200 },
  summary: { type: String, maxlength: 1000 },
  origin: { type: String, enum: ['api', 'import'], required: true },
  source: {
    adapterId: { type: String, index: true }, name: { type: String, required: true, maxlength: 200 },
    url: { type: String, required: true, maxlength: 1000 },          // request URL with credentials stripped (api) or the dataset page (import)
    licence: { type: String, required: true, maxlength: 300 }, attribution: { type: String, required: true, maxlength: 500 },
    modelled: { type: Boolean, default: false },                       // true for model output (e.g. GloFAS discharge), not observations
  },
  retrievedAt: { type: Date, required: true }, observedAt: { type: Date, required: true },
  period: { from: Date, to: Date },
  location: { type: { type: String, enum: ['Point'] }, coordinates: [Number] },
  stats: Schema.Types.Mixed, records: { type: Schema.Types.Mixed, select: false },
  recordCount: { type: Number, default: 0 },
  verification: { type: String, enum: VERIFICATION, default: 'unverified', index: true },
  verifiedBy: { type: Types.ObjectId, ref: 'User' }, verifiedAt: Date, verificationNote: { type: String, maxlength: 500 },
  incident: { type: Types.ObjectId, ref: 'Incident', index: true }, asset: { type: Types.ObjectId, ref: 'Asset', index: true },
  cacheKey: { type: String, index: true },
  createdBy: { type: Types.ObjectId, ref: 'User' },
}, { timestamps: true });
schema.index({ createdAt: -1 });
export const Evidence = model('Evidence', schema);
