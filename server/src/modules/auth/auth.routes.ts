import { Router, type CookieOptions, type Response } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { validateBody } from '../../middleware/validate.js';
import { authenticate } from '../../middleware/auth.js';
import { authLimiter } from '../../middleware/rateLimit.js';
import { audit } from '../../utils/audit.js';
import { forbidden } from '../../utils/errors.js';
import { permissionsFor } from '../../config/roles.js';
import * as svc from './auth.service.js';

const COOKIE = 'cs_refresh';
const cookieOpts = (): CookieOptions => ({
  httpOnly: true, sameSite: 'strict', secure: env.COOKIE_SECURE === 'true', path: '/api/auth',
  maxAge: env.REFRESH_TOKEN_TTL_DAYS * 86_400_000,
});
const setCookie = (res: Response, token: string) => res.cookie(COOKIE, token, cookieOpts());

const password = z.string().min(10, 'Password must be at least 10 characters').max(128)
  .regex(/[a-z]/, 'Include a lowercase letter').regex(/[A-Z]/, 'Include an uppercase letter').regex(/[0-9]/, 'Include a number');
const registerSchema = z.object({ name: z.string().trim().min(2).max(80), email: z.string().trim().email().max(254), password });
const loginSchema = z.object({ email: z.string().trim().email(), password: z.string().min(1).max(128) });

export const authRouter = Router();
authRouter.use(authLimiter);

authRouter.post('/register', validateBody(registerSchema), asyncHandler(async (req, res) => {
  if (env.ALLOW_PUBLIC_REGISTRATION !== 'true') throw forbidden('Public registration is disabled');
  const { user, accessToken, refreshToken } = await svc.register(req.body, { ua: req.get('user-agent'), ip: req.ip });
  await audit(req, 'auth.register', { actor: user.id, actorEmail: user.email });
  setCookie(res, refreshToken);
  res.status(201).json({ user: { ...user, permissions: permissionsFor(user.role) }, accessToken });
}));

authRouter.post('/login', validateBody(loginSchema), asyncHandler(async (req, res) => {
  const { user, accessToken, refreshToken } = await svc.login(req.body.email, req.body.password, { ua: req.get('user-agent'), ip: req.ip });
  await audit(req, 'auth.login', { actor: user.id, actorEmail: user.email });
  setCookie(res, refreshToken);
  res.json({ user: { ...user, permissions: permissionsFor(user.role) }, accessToken });
}));

authRouter.post('/refresh', asyncHandler(async (req, res) => {
  try {
    const { user, accessToken, refreshToken } = await svc.rotate(req.cookies?.[COOKIE], { ua: req.get('user-agent'), ip: req.ip });
    setCookie(res, refreshToken);
    res.json({ user: { ...user, permissions: permissionsFor(user.role) }, accessToken });
  } catch (e) {
    res.clearCookie(COOKIE, { ...cookieOpts(), maxAge: undefined });
    throw e;
  }
}));

authRouter.post('/logout', asyncHandler(async (req, res) => {
  await svc.logout(req.cookies?.[COOKIE]);
  res.clearCookie(COOKIE, { ...cookieOpts(), maxAge: undefined });
  res.status(204).end();
}));

authRouter.get('/me', authenticate, (req, res) => {
  res.json({ user: { ...req.user, permissions: permissionsFor(req.user!.role) } });
});
