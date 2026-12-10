import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { HttpError, badRequest, notFound } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';
import { audit } from '../../utils/audit.js';
import { Incident } from '../../models/Incident.js';
import { Emergency, EMERGENCY_STEPS } from '../../models/Emergency.js';
import { MANAGER_ROLES, publishEvent } from '../../realtime/events.js';

export const emergencyRouter = Router(); emergencyRouter.use(authenticate);
const view = (e: any) => ({ ...e, id: String(e._id), progress: { done: e.steps.filter((s: any) => s.status !== 'todo').length, total: e.steps.length } });
const pop = (q: any) => q.populate('incident', 'title ticketNo severity status').populate('asset', 'assetId name category').populate('commander', 'name').populate('declaredBy', 'name');

emergencyRouter.get('/', requirePermission('incidents:read'), asyncHandler(async (req, res) => {
  const f: any = {}; if (typeof req.query.status === 'string' && ['active', 'contained', 'closed'].includes(req.query.status)) f.status = req.query.status;
  const rows = await pop(Emergency.find(f).sort({ createdAt: -1 }).limit(100)).lean(); res.json({ items: rows.map(view), template: EMERGENCY_STEPS });
}));
emergencyRouter.get('/:id', requirePermission('incidents:read'), asyncHandler(async (req, res) => { const e = await pop(Emergency.findById(oid(req.params.id))).lean(); if (!e) throw notFound('Emergency not found'); res.json({ emergency: view(e) }); }));

/** Declaring is a human decision by a manager. Nothing declares an emergency automatically. */
emergencyRouter.post('/', requirePermission('maintenance:approve'), validateBody(z.object({ incidentId: z.string(), level: z.enum(['major', 'severe']), summary: z.string().trim().min(10).max(600), commanderId: z.string().optional() })), asyncHandler(async (req, res) => {
  const inc: any = await Incident.findById(oid(req.body.incidentId, 'incidentId')); if (!inc) throw notFound('Incident not found');
  if (!['high', 'critical'].includes(inc.severity)) throw new HttpError(422, 'Only high or critical incidents can be escalated to an emergency. Raise the incident severity first if that is warranted.', 'UNPROCESSABLE');
  if (['resolved', 'dismissed'].includes(inc.status)) throw new HttpError(409, `The incident is already ${inc.status}`, 'CONFLICT');
  if (await Emergency.exists({ incident: inc._id, status: { $ne: 'closed' } })) throw new HttpError(409, 'An emergency is already open for this incident', 'CONFLICT');
  const e = await Emergency.create({ incident: inc._id, asset: inc.asset, level: req.body.level, summary: req.body.summary, commander: req.body.commanderId ? oid(req.body.commanderId, 'commanderId') : req.user!.id, declaredBy: req.user!.id, steps: EMERGENCY_STEPS.map((s) => ({ ...s, status: 'todo' })), timeline: [{ kind: 'declared', by: req.user!.id, text: `${req.body.level} emergency declared: ${req.body.summary}` }] });
  await audit(req, 'emergency.declare', { resource: 'emergency', resourceId: e.id, metadata: { incident: inc.id, level: req.body.level } });
  await publishEvent({ type: 'emergency.declared', severity: 'critical', title: `Emergency declared: ${inc.title}`, body: req.body.summary, link: '/emergency', data: { emergencyId: e.id }, notify: { roles: MANAGER_ROLES, dedupeKey: `emg:${e.id}` } });
  res.status(201).json({ emergency: view((await pop(Emergency.findById(e.id)).lean())!) });
}));
const mine = async (id: string) => { const e: any = await Emergency.findById(oid(id)); if (!e) throw notFound('Emergency not found'); if (e.status === 'closed') throw new HttpError(409, 'This emergency is closed', 'CONFLICT'); return e; };
emergencyRouter.post('/:id/steps/:key', requirePermission('incidents:write'), validateBody(z.object({ status: z.enum(['done', 'skipped', 'todo']), note: z.string().trim().max(500).optional() })), asyncHandler(async (req, res) => {
  const e = await mine(String(req.params.id)); const s = e.steps.find((x: any) => x.key === req.params.key); if (!s) throw notFound('Unknown step');
  if (req.body.status === 'skipped' && !req.body.note) throw badRequest('Say why the step is skipped');
  s.status = req.body.status; s.by = req.user!.id; s.at = new Date(); s.note = req.body.note;
  e.timeline.push({ kind: 'step', by: req.user!.id, text: `${s.label}: ${req.body.status}${req.body.note ? ` — ${req.body.note}` : ''}` }); await e.save();
  await audit(req, 'emergency.step', { resource: 'emergency', resourceId: e.id, metadata: { step: s.key, status: req.body.status } }); res.json({ emergency: view((await pop(Emergency.findById(e.id)).lean())!) });
}));
emergencyRouter.post('/:id/notes', requirePermission('incidents:write'), validateBody(z.object({ text: z.string().trim().min(2).max(1000) })), asyncHandler(async (req, res) => {
  const e = await mine(String(req.params.id)); e.timeline.push({ kind: 'note', by: req.user!.id, text: req.body.text }); await e.save(); await audit(req, 'emergency.note', { resource: 'emergency', resourceId: e.id }); res.json({ emergency: view((await pop(Emergency.findById(e.id)).lean())!) });
}));
/** contained → closed needs every step done or skipped, and a closing note. Closing is a manager decision. */
emergencyRouter.post('/:id/status', requirePermission('maintenance:approve'), validateBody(z.object({ status: z.enum(['contained', 'closed']), note: z.string().trim().min(5).max(1000) })), asyncHandler(async (req, res) => {
  const e = await mine(String(req.params.id));
  if (req.body.status === 'closed') { const open = e.steps.filter((s: any) => s.status === 'todo'); if (open.length) throw new HttpError(409, `Complete or skip these steps first: ${open.map((s: any) => s.label).join('; ')}`, 'CONFLICT'); e.closedAt = new Date(); e.closeNote = req.body.note; } else { if (e.status !== 'active') throw new HttpError(409, 'Only an active emergency can be marked contained', 'CONFLICT'); e.containedAt = new Date(); }
  e.status = req.body.status; e.timeline.push({ kind: 'status', by: req.user!.id, text: `Marked ${req.body.status}: ${req.body.note}` }); await e.save();
  await audit(req, `emergency.${req.body.status}`, { resource: 'emergency', resourceId: e.id }); await publishEvent({ type: `emergency.${req.body.status}`, severity: 'medium', title: `Emergency ${req.body.status}`, body: req.body.note, link: '/emergency', data: { emergencyId: e.id } });
  res.json({ emergency: view((await pop(Emergency.findById(e.id)).lean())!) });
}));
