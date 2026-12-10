import { publishEvent, MANAGER_ROLES, type Sev } from '../../realtime/events.js';
import { recordChange } from '../twin/twin.js';
import { checkGeofences } from '../geofences/check.js';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { Incident, INCIDENT_STATUS, SEVERITIES } from '../../models/Incident.js';
import { Asset } from '../../models/Asset.js';
import { badRequest, notFound } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';
import { storage } from '../../storage/index.js';
import { pageParams } from '../../utils/pagination.js';
import { audit } from '../../utils/audit.js';
import { departmentForCategory, newTicket, resolveAssignee, resolveDepartment } from '../departments/departments.js';
import { removeIncident, syncIncident } from '../../geo/sync.js';
import { recomputeAssetRisk } from '../assets/asset.service.js';
import { emit } from '../../realtime/socket.js';

const coords = z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]);
const createSchema = z.object({
  title: z.string().trim().min(3).max(200), description: z.string().max(4000).optional(),
  severity: z.enum(SEVERITIES), assetId: z.string().optional(), coordinates: coords.optional(),
  source: z.enum(['manual', 'complaint']).optional(), channel: z.enum(['staff', 'phone', 'walk_in', 'email', 'social', 'citizen_app']).optional(),
  reporterName: z.string().trim().max(120).optional(), reporterContact: z.string().trim().max(200).optional(),
  departmentId: z.string().optional(), assignedToId: z.string().optional(),
});
const updateSchema = z.object({
  departmentId: z.string().nullable().optional(), assignedToId: z.string().nullable().optional(),
  title: z.string().trim().min(3).max(200).optional(), description: z.string().max(4000).optional(),
  severity: z.enum(SEVERITIES).optional(), status: z.enum(INCIDENT_STATUS).optional(),
}).refine((v) => Object.keys(v).length > 0, 'Nothing to update');

// open -> investigating -> resolved; any active state may be dismissed; resolved/dismissed may be reopened.
const NEXT: Record<string, string[]> = { open: ['investigating', 'resolved', 'dismissed'], investigating: ['open', 'resolved', 'dismissed'], resolved: ['open'], dismissed: ['open'] };

export const incidentsRouter = Router();
incidentsRouter.use(authenticate);

incidentsRouter.get('/', requirePermission('incidents:read'), asyncHandler(async (req, res) => {
  const { page, limit, skip } = pageParams(req.query);
  const f: Record<string, unknown> = {};
  if (typeof req.query.status === 'string') f.status = { $in: req.query.status.split(',') };
  if (typeof req.query.severity === 'string') f.severity = { $in: req.query.severity.split(',') };
  if (typeof req.query.assetId === 'string') f.asset = oid(req.query.assetId, 'assetId');
  if (typeof req.query.departmentId === 'string' && req.query.departmentId) f.department = oid(req.query.departmentId, 'departmentId');
  if (req.query.mine === 'true') f.assignedTo = oid(req.user!.id);
  if (typeof req.query.source === 'string' && req.query.source) f.source = req.query.source;
  const [items, total] = await Promise.all([
    Incident.find(f).sort({ createdAt: -1 }).skip(skip).limit(limit).populate('asset', 'assetId name category').populate('department', 'name code').populate('assignedTo', 'name').lean(),
    Incident.countDocuments(f),
  ]);
  res.json({ items, total, page, limit });
}));

incidentsRouter.post('/', requirePermission('incidents:write'), validateBody(createSchema), asyncHandler(async (req, res) => {
  const b = req.body;
  let coordinates = b.coordinates as number[] | undefined;
  let assetRef: string | undefined; let category: string | undefined;
  if (b.assetId) {
    const asset = await Asset.findById(oid(b.assetId, 'assetId'));
    if (!asset) throw notFound('Asset not found');
    assetRef = asset.id; category = asset.category; coordinates ??= asset.location!.coordinates as number[];
  }
  if (!coordinates) throw badRequest('Provide coordinates or an assetId to locate the incident');
  if (b.source === 'complaint' && !b.reporterName && !b.reporterContact) throw badRequest('A complaint needs the reporter name or contact so the officer can follow up');
  let department: any; let routing: 'auto' | 'manual' | undefined;
  if (b.departmentId) { department = (await resolveDepartment(b.departmentId))._id; routing = 'manual'; }
  else { const d = await departmentForCategory(category); if (d) { department = d._id; routing = 'auto'; } }
  const assignee = b.assignedToId ? await resolveAssignee(b.assignedToId) : undefined;
  const complaint = b.source === 'complaint';
  const inc = await Incident.create({ title: b.title, description: b.description, severity: b.severity, asset: assetRef, location: { type: 'Point', coordinates }, reportedBy: req.user!.id, source: complaint ? 'complaint' : 'manual',
    ticketNo: newTicket(complaint ? 'CMP' : 'INC'), channel: complaint ? (b.channel ?? 'staff') : undefined, reporter: complaint ? { name: b.reporterName, contact: b.reporterContact } : undefined, department, routing, assignedTo: assignee?._id });
  await syncIncident(inc); await recomputeAssetRisk(assetRef);
  await audit(req, 'incident.create', { resource: 'incident', resourceId: inc.id });
  emit('incident:created', { id: inc.id, title: inc.title, severity: inc.severity });
  await recordChange({ assetId: assetRef, kind: 'incident', summary: `Incident reported: ${inc.title} (${inc.severity})`, data: { incidentId: inc.id }, actorId: req.user!.id });
  const zones = await checkGeofences({ lng: coordinates[0], lat: coordinates[1], kind: 'incident', refId: inc.id, title: inc.title, severity: inc.severity, link: '/incidents', exceptUserId: req.user!.id });
  const urgent = inc.severity === 'high' || inc.severity === 'critical';
  await publishEvent({ type: 'incident.created', severity: inc.severity as Sev, title: `${urgent ? 'Urgent incident' : 'New incident'}: ${inc.title}`, link: '/incidents', data: { incidentId: inc.id },
    notify: urgent ? { roles: MANAGER_ROLES, exceptUserId: req.user!.id } : undefined });
  if (assignee && assignee.id !== req.user!.id) await publishEvent({ type: 'incident.assigned', severity: inc.severity as Sev, title: `Assigned to you: ${inc.title}`, link: '/incidents', data: { incidentId: inc.id }, notify: { userIds: [assignee.id] } });
  res.status(201).json({ incident: inc, zones });
}));

incidentsRouter.get('/:id', requirePermission('incidents:read'), asyncHandler(async (req, res) => {
  const inc = await Incident.findById(oid(req.params.id)).populate('asset', 'assetId name category').populate('reportedBy', 'name').populate('department', 'name code').populate('assignedTo', 'name').lean();
  if (!inc) throw notFound('Incident not found');
  res.json({ incident: inc });
}));

incidentsRouter.get('/:id/photos/:n', requirePermission('incidents:read'), asyncHandler(async (req, res) => {
  const inc = await Incident.findById(oid(req.params.id)).select('photos').lean();
  const ph = inc?.photos?.[Number(req.params.n)]; if (!ph?.key || !ph.mime) throw notFound('Photo not found');
  res.setHeader('Content-Type', ph.mime); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Cache-Control', 'private, max-age=300');
  const st = storage.stream(ph.key); st.on('error', () => { if (!res.headersSent) res.status(404).end(); else res.destroy(); }); st.pipe(res);
}));

incidentsRouter.patch('/:id', requirePermission('incidents:write'), validateBody(updateSchema), asyncHandler(async (req, res) => {
  const inc = await Incident.findById(oid(req.params.id));
  if (!inc) throw notFound('Incident not found');
  const { status, departmentId, assignedToId, ...rest } = req.body;
  if (departmentId !== undefined) { inc.set('department', departmentId ? (await resolveDepartment(departmentId))._id : undefined); inc.set('routing', departmentId ? 'manual' : undefined); }
  let newAssignee: any;
  if (assignedToId !== undefined) { newAssignee = assignedToId ? await resolveAssignee(assignedToId) : undefined; inc.set('assignedTo', newAssignee?._id); }
  if (status && status !== inc.status) {
    if (!NEXT[inc.status]?.includes(status)) throw badRequest(`Cannot move incident from ${inc.status} to ${status}`);
    inc.status = status;
    inc.resolvedAt = status === 'resolved' ? new Date() : undefined;
  }
  if (!inc.firstResponseAt && ((status && status !== 'open') || newAssignee)) inc.firstResponseAt = new Date();
  inc.set(rest);
  await inc.save();
  await syncIncident(inc); await recomputeAssetRisk(inc.asset);
  await audit(req, 'incident.update', { resource: 'incident', resourceId: inc.id, metadata: req.body });
  emit('incident:updated', { id: inc.id, status: inc.status, severity: inc.severity });
  if (status) await recordChange({ assetId: inc.asset, kind: 'incident', summary: `Incident "${inc.title}" is now ${inc.status}`, data: { incidentId: inc.id, status: inc.status }, actorId: req.user!.id });
  if (newAssignee && newAssignee.id !== req.user!.id) await publishEvent({ type: 'incident.assigned', severity: inc.severity as Sev, title: `Assigned to you: ${inc.title}`, link: '/incidents', data: { incidentId: inc.id }, notify: { userIds: [newAssignee.id] } });
  if (status) await publishEvent({ type: 'incident.status', title: `Incident "${inc.title}" is now ${inc.status}`, link: '/incidents', data: { incidentId: inc.id } });
  res.json({ incident: inc });
}));

incidentsRouter.delete('/:id', requirePermission('assets:write'), asyncHandler(async (req, res) => {
  const inc = await Incident.findById(oid(req.params.id));
  if (!inc) throw notFound('Incident not found');
  await inc.deleteOne(); await removeIncident(inc.id); await recomputeAssetRisk(inc.asset);
  await audit(req, 'incident.delete', { resource: 'incident', resourceId: inc.id });
  res.status(204).end();
}));
