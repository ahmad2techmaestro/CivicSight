import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { validateBody } from '../../middleware/validate.js';
import { publicLimiter } from '../../middleware/rateLimit.js';
import { badRequest, notFound } from '../../utils/errors.js';
import { audit } from '../../utils/audit.js';
import { Incident } from '../../models/Incident.js';
import { departmentForCategory, newTicket } from '../departments/departments.js';
import { syncIncident } from '../../geo/sync.js';
import { checkGeofences } from '../geofences/check.js';
import { publishEvent, MANAGER_ROLES } from '../../realtime/events.js';
import { emit } from '../../realtime/socket.js';
import multer from 'multer';
import { storage } from '../../storage/index.js';
import { sniff } from '../../utils/media.js';
import { HttpError } from '../../utils/errors.js';

const MAX_PHOTOS = 3; const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const photoUp = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_PHOTO_BYTES, files: 1, fields: 2 } }).single('photo');

/** What a citizen can report. `asset` is the infrastructure category used only to suggest a department; staff can reroute. */
export const PUBLIC_CATEGORIES = {
  road_damage: { label: 'Road damage or pothole', asset: 'road' }, streetlight: { label: 'Streetlight not working', asset: 'streetlight' },
  drainage: { label: 'Blocked drain or flooding', asset: 'drainage' }, water_leak: { label: 'Water pipe leak', asset: 'pipeline' },
  bridge: { label: 'Bridge or flyover problem', asset: 'bridge' }, traffic: { label: 'Traffic signal or sign', asset: 'traffic' },
  public_building: { label: 'Public building or facility', asset: 'building' }, other: { label: 'Something else', asset: undefined },
} as const;
type Cat = keyof typeof PUBLIC_CATEGORIES;
const CATS = Object.keys(PUBLIC_CATEGORIES) as [Cat, ...Cat[]];

// Crockford-style alphabet without 0/O/1/I/L so a code read out over the phone survives. 10 chars ≈ 50 bits.
const ALPHA = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const newCode = () => { const b = randomBytes(10); let s = ''; for (const x of b) s += ALPHA[x % ALPHA.length]; return `CS-${s.slice(0, 5)}-${s.slice(5)}`; };
const normCode = (c: string) => { const s = c.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^CS/, ''); return s.length === 10 ? `CS-${s.slice(0, 5)}-${s.slice(5)}` : null; };

const submitSchema = z.object({
  category: z.enum(CATS),
  description: z.string().trim().min(10, 'Please describe the problem in at least 10 characters').max(2000),
  coordinates: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]).optional(),
  locationText: z.string().trim().min(3).max(300).optional(),
  contactName: z.string().trim().max(120).optional(),
  contact: z.string().trim().max(200).optional(),
  hazard: z.boolean().default(false),
  website: z.string().max(200).optional(), // honeypot: real people never see or fill this field
}).refine((v) => v.coordinates || v.locationText, { message: 'Tell us where it is: pin it on the map or describe the location', path: ['locationText'] });

const PUBLIC_STATUS: Record<string, { label: string; detail: string }> = {
  open: { label: 'Received', detail: 'We have your report. A staff member has not opened it yet.' },
  investigating: { label: 'Being looked at', detail: 'Staff are checking or working on this.' },
  resolved: { label: 'Resolved', detail: 'The city marked this as resolved.' },
  dismissed: { label: 'Closed', detail: 'This report was closed without a repair, for example because it was a duplicate or outside the city’s responsibility.' },
};

export const publicRouter = Router();
// No sign-in here. Everything below is rate-limited per IP and returns only what a citizen needs.
publicRouter.get('/meta', asyncHandler(async (_req, res) => {
  res.json({ categories: CATS.map((k) => ({ key: k, label: PUBLIC_CATEGORIES[k].label })), emergencyNote: 'If someone is in danger right now, call your local emergency number (112 in India) first. This form is not monitored around the clock.' });
}));

publicRouter.post('/complaints', publicLimiter('pubsubmit', 5, 60 * 60_000), validateBody(submitSchema), asyncHandler(async (req, res) => {
  const b = req.body;
  // Bots that fill the hidden field get the same success response and nothing is stored, so they get no signal to adapt to.
  if (b.website) return res.status(201).json({ trackingCode: newCode(), status: 'received', message: 'Thank you. Your report has been received.' });
  if (b.contact && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.contact) && !/^\+?[0-9][0-9\s-]{6,18}$/.test(b.contact)) throw badRequest('Contact must be an email address or a phone number');
  const cat = PUBLIC_CATEGORIES[b.category as Cat];
  const dept = await departmentForCategory(cat.asset);
  const trackingCode = newCode();
  // Citizens cannot set severity. A "dangerous right now" tick raises it for faster human review; everything else starts low and staff triage.
  const severity = b.hazard ? 'high' : 'low';
  const inc = await Incident.create({
    title: `${cat.label} (citizen report)`.slice(0, 200), description: b.description, severity, source: 'complaint', channel: 'citizen_app',
    ticketNo: newTicket('CMP'), trackingCode, publicCategory: b.category, locationText: b.locationText, citizenHazard: b.hazard || undefined,
    location: b.coordinates ? { type: 'Point', coordinates: b.coordinates } : undefined,
    reporter: b.contactName || b.contact ? { name: b.contactName, contact: b.contact } : undefined,
    department: dept?._id, routing: dept ? 'auto' : undefined,
  });
  await syncIncident(inc);
  await audit(req, 'public.complaint', { actor: undefined, resource: 'incident', resourceId: inc.id, metadata: { category: b.category, hazard: b.hazard } } as any);
  emit('incident:created', { id: inc.id, title: inc.title, severity: inc.severity });
  if (b.coordinates) await checkGeofences({ lng: b.coordinates[0], lat: b.coordinates[1], kind: 'incident', refId: inc.id, title: inc.title, severity: inc.severity, link: '/incidents' });
  await publishEvent({ type: 'complaint.citizen', severity: b.hazard ? 'high' : 'low', title: `${b.hazard ? 'Citizen report marked dangerous (unverified)' : 'New citizen report'}: ${cat.label}`, link: '/incidents', data: { incidentId: inc.id },
    notify: b.hazard ? { roles: MANAGER_ROLES, dedupeKey: `citizen-hazard:${inc.id}` } : undefined });
  res.status(201).json({ trackingCode, status: 'received', message: 'Thank you. Your report has been received. Keep this code to check its status.' });
}));

publicRouter.get('/complaints/:code', publicLimiter('pubtrack', 30, 15 * 60_000), asyncHandler(async (req, res) => {
  const code = normCode(String(req.params.code)); if (!code) throw notFound('No report found for that code');
  const i: any = await Incident.findOne({ trackingCode: code, source: 'complaint' }).select('status publicCategory createdAt updatedAt firstResponseAt resolvedAt department').populate('department', 'name').lean();
  if (!i) throw notFound('No report found for that code');
  const st = PUBLIC_STATUS[i.status] ?? PUBLIC_STATUS.open;
  // Deliberately omitted: reporter details, internal notes, assignee, severity, ticket number.
  res.json({ trackingCode: code, status: st.label, detail: st.detail, category: PUBLIC_CATEGORIES[i.publicCategory as Cat]?.label ?? 'Report',
    department: i.department?.name ?? null, receivedAt: i.createdAt, firstResponseAt: i.firstResponseAt ?? null, resolvedAt: i.status === 'resolved' ? i.resolvedAt ?? null : null, updatedAt: i.updatedAt });
}));

/** Attach one photo to a report the caller just filed. The tracking code is the only credential, so it is rate-limited, capped at 3 photos,
 *  type-checked by magic bytes (JPEG/PNG/WebP only, never client MIME) and stored privately for staff. */
publicRouter.post('/complaints/:code/photo', publicLimiter('pubphoto', 10, 60 * 60_000),
  (req, res, next) => photoUp(req, res, (err) => { if (err instanceof multer.MulterError) return next(new HttpError(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400, err.code === 'LIMIT_FILE_SIZE' ? 'Photo is larger than 5 MB' : 'Invalid upload', 'UPLOAD_ERROR')); next(err); }),
  asyncHandler(async (req, res) => {
    const code = normCode(String(req.params.code)); if (!code) throw notFound('No report found for that code');
    const file = (req as any).file as { buffer: Buffer } | undefined; if (!file) throw badRequest('Choose a photo to upload');
    const kind = sniff(file.buffer); if (!kind || kind.kind !== 'image' || !['jpg', 'png', 'webp'].includes(kind.ext)) throw badRequest('Only JPEG, PNG or WebP photos are accepted');
    const inc = await Incident.findOne({ trackingCode: code, source: 'complaint' }).select('photos createdAt');
    if (!inc) throw notFound('No report found for that code');
    if (Date.now() - inc.createdAt.getTime() > 24 * 3600_000) throw badRequest('Photos can only be added within 24 hours of sending the report');
    if ((inc.photos?.length ?? 0) >= MAX_PHOTOS) throw badRequest(`A report can have at most ${MAX_PHOTOS} photos`);
    const key = await storage.put(file.buffer, kind.ext);
    const r = await Incident.updateOne({ _id: inc._id, [`photos.${MAX_PHOTOS - 1}`]: { $exists: false } }, { $push: { photos: { key, mime: kind.mime, size: file.buffer.length, at: new Date() } } });
    if (!r.modifiedCount) { await storage.remove(key); throw badRequest(`A report can have at most ${MAX_PHOTOS} photos`); }
    res.status(201).json({ ok: true, photos: (inc.photos?.length ?? 0) + 1 });
  }));
