import { Schema, model, Types } from 'mongoose';
// Map imagery the organisation brings itself. Nothing is bundled: there is no default satellite provider (licensing and keys are the
// operator's responsibility), and a drone image is placed only where a person says its corners are. No automatic georeferencing.
const schema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  kind: { type: String, enum: ['drone_overlay', 'tile_source'], required: true },
  source: { type: String, enum: ['drone', 'satellite', 'aerial', 'other'], default: 'other' },
  attribution: { type: String, maxlength: 200 },
  capturedAt: Date, notes: { type: String, maxlength: 1000 },
  tileUrl: { type: String, maxlength: 500 }, minZoom: Number, maxZoom: Number,
  storageKey: String, mime: String,
  corners: { type: [Number], default: undefined }, // flat [lng,lat] x4: top-left, top-right, bottom-right, bottom-left
  createdBy: { type: Types.ObjectId, ref: 'User' },
}, { timestamps: true });
export const Imagery = model('Imagery', schema);
