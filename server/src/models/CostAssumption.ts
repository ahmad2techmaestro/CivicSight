import { Schema, model, Types } from 'mongoose';
// Operator-entered unit cost per asset category. Used for budget forecasts only when too few recorded completed-task costs exist.
const schema = new Schema({
  category: { type: String, required: true, unique: true },
  median: { type: Number, required: true, min: 1 }, p25: { type: Number, min: 1 }, p75: { type: Number, min: 1 },
  note: { type: String, maxlength: 300 }, setBy: { type: Types.ObjectId, ref: 'User' },
}, { timestamps: true });
export const CostAssumption = model('CostAssumption', schema);
