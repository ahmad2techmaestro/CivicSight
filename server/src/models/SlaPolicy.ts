import { Schema, model, Types } from 'mongoose';
export const SLA_DEFAULTS: Record<string, { respondHours: number; resolveHours: number }> = { critical: { respondHours: 2, resolveHours: 24 }, high: { respondHours: 8, resolveHours: 72 }, medium: { respondHours: 24, resolveHours: 168 }, low: { respondHours: 72, resolveHours: 336 } };
const schema = new Schema({ severity: { type: String, enum: Object.keys(SLA_DEFAULTS), required: true, unique: true }, respondHours: { type: Number, min: 0.25, max: 8760, required: true }, resolveHours: { type: Number, min: 0.5, max: 8760, required: true }, setBy: { type: Types.ObjectId, ref: 'User' } }, { timestamps: true });
export const SlaPolicy = model('SlaPolicy', schema);
