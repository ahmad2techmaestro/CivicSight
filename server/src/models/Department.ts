import { Schema, model, Types } from 'mongoose';
import { ASSET_CATEGORIES } from './Asset.js';
const schema = new Schema({
  name: { type: String, required: true, trim: true, minlength: 2, maxlength: 120, unique: true },
  code: { type: String, required: true, trim: true, uppercase: true, match: /^[A-Z0-9_-]{2,12}$/, unique: true },
  description: { type: String, maxlength: 1000 },
  // Asset categories this department maintains. Used to suggest routing of new incidents and work orders; a person can override.
  categories: { type: [String], enum: ASSET_CATEGORIES, default: [] },
  head: { type: Types.ObjectId, ref: 'User' },
  email: { type: String, trim: true, lowercase: true, maxlength: 200 }, phone: { type: String, trim: true, maxlength: 40 },
  isActive: { type: Boolean, default: true },
}, { timestamps: true });
export const Department = model('Department', schema);
