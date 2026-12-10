import type { RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { can, ROLE_RANK, type Permission, type Role } from '../config/roles.js';
import { forbidden, unauthorized } from '../utils/errors.js';
import { User } from '../models/User.js';

export const authenticate: RequestHandler = async (req, _res, next) => {
  try {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw unauthorized();
    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(header.slice(7), env.JWT_ACCESS_SECRET, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    } catch {
      throw unauthorized('Invalid or expired access token');
    }
    // Re-check the user on every request so deactivation / role changes apply immediately.
    const user = await User.findById(payload.sub);
    if (!user || !user.isActive) throw unauthorized('Account unavailable');
    req.user = { id: user.id, email: user.email, role: user.role as Role, name: user.name };
    next();
  } catch (e) { next(e); }
};

export const requirePermission = (perm: Permission): RequestHandler => (req, _res, next) => {
  if (!req.user) return next(unauthorized());
  if (!can(req.user.role, perm)) return next(forbidden());
  next();
};

export const requireRole = (min: Role): RequestHandler => (req, _res, next) => {
  if (!req.user) return next(unauthorized());
  if (ROLE_RANK[req.user.role] < ROLE_RANK[min]) return next(forbidden());
  next();
};
