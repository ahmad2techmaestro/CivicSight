import type { RequestHandler } from 'express';
import type { ZodTypeAny } from 'zod';
import { badRequest } from '../utils/errors.js';

export const validateBody = (schema: ZodTypeAny): RequestHandler => (req, _res, next) => {
  const r = schema.safeParse(req.body);
  if (!r.success) return next(badRequest('Validation failed', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))));
  req.body = r.data;
  next();
};
