import { Schema, model, Types } from 'mongoose';

const det = new Schema({
  label: String, sourceLabel: String, category: { type: String, enum: ['road_damage', 'traffic', 'infrastructure', 'environment'] },
  confidence: Number, bbox: [Number], bboxNorm: [Number], areaRatio: Number,
  severity: { type: String, enum: ['low', 'medium', 'high', 'critical', null] }, severityBasis: String, damageGrade: { type: String, enum: ['minor', 'moderate', 'severe', null] },
  // polygonNorm is flat [x1,y1,x2,y2,...] (normalised); nested arrays are not portable across stores.
  polygonNorm: { type: [Number], default: undefined }, measure: Schema.Types.Mixed, trackId: Number,
  // Model output is unverified until a person reviews it.
  review: { type: String, enum: ['pending', 'confirmed', 'rejected'], default: 'pending' },
}, { _id: false });

const schema = new Schema({
  // completed = results available. queued/processing only occur for background (Redis/BullMQ) jobs; failed carries the real error.
  status: { type: String, enum: ['queued', 'processing', 'completed', 'failed'], default: 'completed', index: true },
  error: { type: String, maxlength: 500 }, errorCode: String, attempts: { type: Number, default: 0 },
  kind: { type: String, enum: ['image', 'video'], required: true, index: true },
  storageKey: { type: String, required: true },
  originalName: { type: String, maxlength: 200 },
  mimeType: { type: String, required: true },
  sizeBytes: Number, sha256: { type: String, index: true },
  modelId: { type: String, maxlength: 40 }, minConfidence: Number, mmPerPixel: Number,
  modelName: String, modelVersion: { type: String, index: true },
  width: Number, height: Number, inferenceMs: Number,
  detections: { type: [det], default: [] },            // image results
  frames: { type: [Schema.Types.Mixed], default: [] },  // video results (per sampled frame)
  summary: Schema.Types.Mixed, traffic: Schema.Types.Mixed, skippedLabels: Schema.Types.Mixed,
  gps: { latitude: Number, longitude: Number, source: { type: String, enum: ['exif', 'manual'] } },
  asset: { type: Types.ObjectId, ref: 'Asset', index: true },
  incident: { type: Types.ObjectId, ref: 'Incident' },
  createdBy: { type: Types.ObjectId, ref: 'User', required: true },
  reviewedBy: { type: Types.ObjectId, ref: 'User' }, reviewedAt: Date, reviewNotes: { type: String, maxlength: 2000 },
}, { timestamps: true });
export const Detection = model('Detection', schema);
