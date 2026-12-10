import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { expensiveLimiter } from '../../middleware/rateLimit.js';
import { env } from '../../config/env.js';
import { Imagery } from '../../models/Imagery.js';
import { badRequest, HttpError, notFound } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';
import { audit } from '../../utils/audit.js';
import { sniff } from '../../utils/media.js';
import { storage } from '../../storage/index.js';
import { validRing } from '../geofences/geometry.js';

const SOURCES = ['drone', 'satellite', 'aerial', 'other'] as const;
const tileSchema = z.object({
  name: z.string().trim().min(2).max(120), source: z.enum(SOURCES).optional(), notes: z.string().max(1000).optional(),
  attribution: z.string().trim().min(2).max(200), // imagery licences require credit
  tileUrl: z.string().max(500).refine((u) => { try { const x = new URL(u.replace(/\{[zxy]\}/g, '0')); return x.protocol === 'https:' && !x.username && !x.password; } catch { return false; } }, 'tileUrl must be an https URL without credentials')
    .refine((u) => ['{z}', '{x}', '{y}'].every((t) => u.includes(t)), 'tileUrl must contain {z}, {x} and {y}'),
  minZoom: z.number().int().min(0).max(24).optional(), maxZoom: z.number().int().min(0).max(24).optional(),
});
const overlaySchema = z.object({
  name: z.string().trim().min(2).max(120), source: z.enum(SOURCES).optional(), notes: z.string().max(1000).optional(), attribution: z.string().max(200).optional(),
  capturedAt: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
  corners: z.string().transform((s, ctx) => { try { return JSON.parse(s); } catch { ctx.addIssue({ code: 'custom', message: 'corners must be JSON' }); return z.NEVER; } }).pipe(z.array(z.tuple([z.number(), z.number()])).length(4)),
});

const up = multer({ storage: multer.memoryStorage(), limits: { fileSize: env.MAX_IMAGE_MB * 1024 * 1024, files: 1, fields: 10 } }).single('file');
const pub = (d: any) => { const { storageKey, ...rest } = d.toObject ? d.toObject() : d; return { ...rest, hasFile: !!storageKey }; };

export const imageryRouter = Router();
imageryRouter.use(authenticate);

imageryRouter.get('/', requirePermission('assets:read'), asyncHandler(async (_req, res) => {
  res.json({ items: (await Imagery.find().sort({ createdAt: -1 }).limit(200).lean()).map(pub), note: 'No satellite provider is bundled. Add tile sources you are licensed to use, or place your own drone images by their corner coordinates.' });
}));

// A raster tile source the browser loads directly (it must allow cross-origin requests). The URL is visible to everyone who can open the map, so do not put secret keys in it.
imageryRouter.post('/tile-source', requirePermission('assets:write'), validateBody(tileSchema), asyncHandler(async (req, res) => {
  const d = await Imagery.create({ ...req.body, kind: 'tile_source', createdBy: req.user!.id });
  await audit(req, 'imagery.create', { resource: 'imagery', resourceId: d.id, metadata: { kind: 'tile_source' } }); res.status(201).json({ imagery: pub(d) });
}));

// A drone/aerial image placed by the corner coordinates the person supplies (top-left, top-right, bottom-right, bottom-left). Not auto-georeferenced.
imageryRouter.post('/overlay', requirePermission('assets:write'), expensiveLimiter('imagery', 20),
  (req, res, next) => up(req, res, (err) => { if (err instanceof multer.MulterError) return next(new HttpError(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400, err.code === 'LIMIT_FILE_SIZE' ? 'File too large' : err.message, 'UPLOAD_ERROR')); next(err); }),
  asyncHandler(async (req, res) => {
    if (!req.file) throw badRequest('Attach the image in the "file" field');
    const t = sniff(req.file.buffer); if (!t || t.kind !== 'image') throw new HttpError(415, 'The overlay must be a JPEG, PNG or WebP image.', 'UNSUPPORTED_MEDIA');
    const p = overlaySchema.safeParse(req.body); if (!p.success) throw badRequest(p.error.issues.map((i) => i.message).join('; '));
    const corners = (p.data.corners as [number, number][]).flat(); const bad = validRing(corners, 4, 4); if (bad) throw badRequest(`Corner coordinates invalid: ${bad}. Order them top-left, top-right, bottom-right, bottom-left.`);
    const { corners: _c, capturedAt, ...rest } = p.data; const key = await storage.put(req.file.buffer, t.ext);
    const d = await Imagery.create({ ...rest, capturedAt: capturedAt ? new Date(capturedAt) : undefined, kind: 'drone_overlay', corners, storageKey: key, mime: t.mime, createdBy: req.user!.id });
    await audit(req, 'imagery.create', { resource: 'imagery', resourceId: d.id, metadata: { kind: 'drone_overlay' } }); res.status(201).json({ imagery: pub(d) });
  }));

imageryRouter.get('/:id/file', requirePermission('assets:read'), asyncHandler(async (req, res) => {
  const d = await Imagery.findById(oid(req.params.id)); if (!d?.storageKey) throw notFound('Image not found');
  res.setHeader('Content-Type', d.mime ?? 'application/octet-stream'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Cache-Control', 'private, max-age=300');
  storage.stream(d.storageKey).on('error', () => res.status(404).end()).pipe(res);
}));

imageryRouter.delete('/:id', requirePermission('assets:write'), asyncHandler(async (req, res) => {
  const d = await Imagery.findByIdAndDelete(oid(req.params.id)); if (!d) throw notFound('Imagery not found');
  if (d.storageKey) await storage.remove(d.storageKey).catch(() => {});
  await audit(req, 'imagery.delete', { resource: 'imagery', resourceId: d.id }); res.status(204).end();
}));
