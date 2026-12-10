import rateLimit from 'express-rate-limit';
import { env } from '../config/env.js';
const skip = () => env.NODE_ENV === 'test';
const handler = (_: unknown, res: import('express').Response) => res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many requests, please try again later.' } });
export const apiLimiter = rateLimit({ windowMs: 60_000, limit: Number(process.env.API_RATE_LIMIT) || 300, standardHeaders: true, legacyHeaders: false, skip, handler });
export const authLimiter = rateLimit({ windowMs: 15 * 60_000, limit: Number(process.env.AUTH_RATE_LIMIT) || 30, standardHeaders: true, legacyHeaders: false, skip, handler });

// Expensive operations (agent runs, media analysis, training, PDF export) are limited per signed-in user, not per IP.
// Tests skip limits unless FORCE_LIMITS is set so the limiter itself can be tested.
const skipExpensive = () => env.NODE_ENV === 'test' && !process.env.FORCE_LIMITS;
export const expensiveLimiter = (name: string, limit: number, windowMs = 60 * 60_000) => rateLimit({
  windowMs, limit, standardHeaders: true, legacyHeaders: false, skip: skipExpensive, handler,
  keyGenerator: (req) => `${name}:${(req as any).user?.id ?? req.ip}`, validate: { keyGeneratorIpFallback: false },
});

// Public (signed-out) endpoints are limited per IP; devices per key prefix. Same test-skip rule as expensiveLimiter.
export const publicLimiter = (name: string, limit: number, windowMs: number) => rateLimit({
  windowMs, limit, standardHeaders: true, legacyHeaders: false, skip: skipExpensive, handler,
  keyGenerator: (req) => `${name}:${req.ip}`, validate: { keyGeneratorIpFallback: false },
});
export const deviceLimiter = (limit: number) => rateLimit({
  windowMs: 60_000, limit, standardHeaders: true, legacyHeaders: false, skip: skipExpensive, handler,
  keyGenerator: (req) => `dev:${String(req.header('x-device-key') ?? '').slice(0, 12) || req.ip}`, validate: { keyGeneratorIpFallback: false },
});
