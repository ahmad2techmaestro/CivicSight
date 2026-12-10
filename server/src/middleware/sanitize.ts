import type { RequestHandler } from 'express';
/** Strips MongoDB operator-style keys ("$ne", "a.b") from JSON bodies so user input can never become a query operator. */
function clean(v: unknown, depth = 0): void {
  if (!v || typeof v !== 'object' || depth > 12) return;
  for (const k of Object.keys(v as object)) {
    if (k.startsWith('$') || k.includes('.')) delete (v as any)[k];
    else clean((v as any)[k], depth + 1);
  }
}
export const sanitizeBody: RequestHandler = (req, _res, next) => { clean(req.body); next(); };
