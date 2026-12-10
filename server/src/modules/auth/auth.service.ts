import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../../config/env.js';
import { User } from '../../models/User.js';
import { RefreshToken } from '../../models/RefreshToken.js';
import { conflict, unauthorized, HttpError } from '../../utils/errors.js';
import type { Role } from '../../config/roles.js';

const MAX_FAILED = 5;
const LOCK_MS = 15 * 60_000;
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const newToken = () => crypto.randomBytes(48).toString('base64url');
// Constant-ish time login: always compare against a hash even for unknown users.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

export const publicUser = (u: { id: string; name: string; email: string; role: string; organization: string }) =>
  ({ id: u.id, name: u.name, email: u.email, role: u.role as Role, organization: u.organization });

export function signAccessToken(user: { id: string; role: string }) {
  return jwt.sign({ role: user.role }, env.JWT_ACCESS_SECRET, { subject: user.id, expiresIn: env.ACCESS_TOKEN_TTL as jwt.SignOptions['expiresIn'], algorithm: 'HS256' });
}

async function issueRefresh(userId: string, family: string, meta: { ua?: string; ip?: string }) {
  const token = newToken();
  await RefreshToken.create({
    user: userId, tokenHash: sha256(token), family,
    expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 86_400_000),
    userAgent: meta.ua?.slice(0, 300), ip: meta.ip,
  });
  return token;
}

export async function register(input: { name: string; email: string; password: string }, meta: { ua?: string; ip?: string }) {
  if (await User.exists({ email: input.email.toLowerCase() })) throw conflict('Email already registered');
  // Public registration always yields the least-privileged role. Elevated roles are granted by an admin.
  const user = await User.create({ name: input.name, email: input.email, passwordHash: await bcrypt.hash(input.password, 12), role: 'viewer' });
  return startSession(user, meta);
}

async function startSession(user: InstanceType<typeof User>, meta: { ua?: string; ip?: string }) {
  const refreshToken = await issueRefresh(user.id, crypto.randomUUID(), meta);
  return { user: publicUser(user), accessToken: signAccessToken(user), refreshToken };
}

export async function login(email: string, password: string, meta: { ua?: string; ip?: string }) {
  const user = await User.findOne({ email: email.toLowerCase() }).select('+passwordHash');
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !user.isActive) throw unauthorized('Invalid email or password');
  if (user.lockedUntil && user.lockedUntil > new Date()) throw new HttpError(423, 'Account temporarily locked. Try again later.', 'LOCKED');
  if (!ok) {
    user.failedLogins += 1;
    if (user.failedLogins >= MAX_FAILED) { user.lockedUntil = new Date(Date.now() + LOCK_MS); user.failedLogins = 0; }
    await user.save();
    throw unauthorized('Invalid email or password');
  }
  user.failedLogins = 0; user.lockedUntil = undefined; user.lastLoginAt = new Date();
  await user.save();
  return startSession(user, meta);
}

/** Rotates a refresh token. Presenting an already-rotated token revokes the entire family (theft signal). */
export async function rotate(presented: string | undefined, meta: { ua?: string; ip?: string }) {
  if (!presented) throw unauthorized('Missing refresh token');
  const record = await RefreshToken.findOne({ tokenHash: sha256(presented) });
  if (!record) throw unauthorized('Invalid refresh token');
  if (record.revokedAt) {
    await RefreshToken.updateMany({ family: record.family, revokedAt: { $exists: false } }, { revokedAt: new Date() });
    throw unauthorized('Refresh token reuse detected. Please sign in again.');
  }
  if (record.expiresAt < new Date()) throw unauthorized('Refresh token expired');
  const user = await User.findById(record.user);
  if (!user || !user.isActive) throw unauthorized('Account unavailable');

  const next = await issueRefresh(user.id, record.family, meta);
  record.revokedAt = new Date(); record.replacedBy = sha256(next);
  await record.save();
  return { user: publicUser(user), accessToken: signAccessToken(user), refreshToken: next };
}

export async function logout(presented: string | undefined) {
  if (!presented) return;
  const record = await RefreshToken.findOne({ tokenHash: sha256(presented) });
  if (record) await RefreshToken.updateMany({ family: record.family, revokedAt: { $exists: false } }, { revokedAt: new Date() });
}
