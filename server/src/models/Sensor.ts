import { Schema, model, Types } from 'mongoose';
export const SENSOR_KINDS = ['temperature', 'humidity', 'wind_speed', 'vibration', 'strain', 'water_level', 'tilt'] as const;
const UNITS: Record<string, string> = { temperature: '°C', humidity: '%', wind_speed: 'm/s', vibration: 'mm/s', strain: 'µε', water_level: 'cm', tilt: '°' };
export const unitFor = (k: string) => UNITS[k];
// A reading is a measurement supplied by a sensor or a person. The platform never generates readings.
const schema = new Schema({
  asset: { type: Types.ObjectId, ref: 'Asset', required: true, index: true },
  kind: { type: String, enum: SENSOR_KINDS, required: true },
  value: { type: Number, required: true }, unit: String,
  recordedAt: { type: Date, required: true, default: Date.now },
  source: { type: String, maxlength: 80, default: 'manual' },
  createdBy: { type: Types.ObjectId, ref: 'User' },
  device: { type: Types.ObjectId, ref: 'Device', index: true },
}, { timestamps: true });
schema.index({ asset: 1, kind: 1, recordedAt: -1 });
export const SensorReading = model('SensorReading', schema);
