import { Schema, model, Types } from 'mongoose';

// Only a SHA-256 hash of the token is stored. `family` groups a rotation chain so that
// reuse of an already-rotated token revokes the whole chain.
const schema = new Schema(
  {
    user: { type: Types.ObjectId, ref: 'User', required: true, index: true },
    tokenHash: { type: String, required: true, unique: true },
    family: { type: String, required: true, index: true },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date },
    replacedBy: { type: String },
    userAgent: { type: String, maxlength: 300 },
    ip: { type: String },
  },
  { timestamps: true },
);
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const RefreshToken = model('RefreshToken', schema);
