import { Schema, model, Types } from 'mongoose';
// Registry entry only. The platform does not proxy or record video; the browser displays the https stream URL directly.
const schema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 120 },
  streamUrl: { type: String, maxlength: 500 }, streamType: { type: String, enum: ['image', 'video'], default: 'image' },
  asset: { type: Types.ObjectId, ref: 'Asset' },
  location: { type: { type: String, enum: ['Point'], default: 'Point' }, coordinates: { type: [Number], default: undefined } },
  createdBy: { type: Types.ObjectId, ref: 'User' },
}, { timestamps: true });
export const Camera = model('Camera', schema);
