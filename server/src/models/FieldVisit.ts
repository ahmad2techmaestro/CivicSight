import { Schema, model, Types } from 'mongoose';
// A GPS check-in at an asset. The position is whatever the inspector's device reported; it can be wrong or spoofed, so it is
// recorded as device-reported and compared against the asset's recorded location, never treated as proof of presence.
const schema = new Schema({
  asset: { type: Types.ObjectId, ref: 'Asset', required: true, index: true },
  inspector: { type: Types.ObjectId, ref: 'User', required: true, index: true },
  location: { type: { type: String, enum: ['Point'], default: 'Point' }, coordinates: { type: [Number], required: true } },
  accuracyM: Number,
  distanceM: { type: Number, required: true },
  status: { type: String, enum: ['on_site', 'off_site', 'low_accuracy'], required: true },
  note: { type: String, maxlength: 1000 },
}, { timestamps: { createdAt: true, updatedAt: false } });
schema.index({ asset: 1, createdAt: -1 });
export const FieldVisit = model('FieldVisit', schema);
