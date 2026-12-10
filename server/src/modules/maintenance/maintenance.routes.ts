import { publishEvent } from '../../realtime/events.js';
import { recordChange } from '../twin/twin.js';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { MaintenanceTask, TASK_STATUS } from '../../models/MaintenanceTask.js';
import { Asset } from '../../models/Asset.js';
import { badRequest, conflict, notFound } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';
import { pageParams } from '../../utils/pagination.js';
import { departmentForCategory, resolveAssignee, resolveDepartment } from '../departments/departments.js';
import { audit } from '../../utils/audit.js';

const createSchema = z.object({
  assetId: z.string(), incidentId: z.string().optional(), title: z.string().trim().min(3).max(200), description: z.string().max(4000).optional(),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).default('medium'), dueDate: z.coerce.date().optional(), estimatedCost: z.number().min(0).optional(), departmentId: z.string().optional(), assignedToId: z.string().optional(),
});
const patchSchema = z.object({ departmentId: z.string().nullable().optional(), assignedToId: z.string().nullable().optional(), estimatedCost: z.number().min(0).optional(), actualCost: z.number().min(0).optional(), status: z.enum(['in_progress', 'completed', 'cancelled']).optional(), priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(), dueDate: z.coerce.date().optional() });
// Transitions after approval. `proposed -> approved` is only possible through POST /:id/approve by a human with maintenance:approve.
const NEXT: Record<string, string[]> = { proposed: ['cancelled'], approved: ['in_progress', 'cancelled'], in_progress: ['completed', 'cancelled'], completed: [], cancelled: [] };

export const maintenanceRouter = Router();
maintenanceRouter.use(authenticate);

maintenanceRouter.get('/', requirePermission('maintenance:read'), asyncHandler(async (req, res) => {
  const { page, limit, skip } = pageParams(req.query);
  const f: Record<string, unknown> = {};
  if (typeof req.query.status === 'string') f.status = { $in: req.query.status.split(',') };
  if (typeof req.query.departmentId === 'string' && req.query.departmentId) f.department = oid(req.query.departmentId, 'departmentId');
  if (req.query.mine === 'true') f.assignedTo = oid(req.user!.id);
  const [items, total] = await Promise.all([
    MaintenanceTask.find(f).sort({ createdAt: -1 }).skip(skip).limit(limit).populate('asset', 'assetId name category').populate('department', 'name code').populate('assignedTo', 'name').lean(), MaintenanceTask.countDocuments(f)]);
  res.json({ items, total, page, limit });
}));

maintenanceRouter.post('/', requirePermission('maintenance:write'), validateBody(createSchema), asyncHandler(async (req, res) => {
  const b = req.body;
  const asset = await Asset.findById(oid(b.assetId, 'assetId')).select('category'); if (!asset) throw notFound('Asset not found');
  let department: any; if (b.departmentId) department = (await resolveDepartment(b.departmentId))._id; else department = (await departmentForCategory(asset.category))?._id;
  const assignee = b.assignedToId ? await resolveAssignee(b.assignedToId) : undefined;
  const task = await MaintenanceTask.create({ department, assignedTo: assignee?._id, asset: b.assetId, incident: b.incidentId ? oid(b.incidentId, 'incidentId') : undefined, title: b.title, description: b.description, priority: b.priority, dueDate: b.dueDate, estimatedCost: b.estimatedCost, createdBy: req.user!.id, status: 'proposed' });
  await publishEvent({ type: 'maintenance.proposed', severity: b.priority === 'critical' || b.priority === 'high' ? 'high' : 'info', title: `Maintenance task awaiting approval: ${task.title}`, link: '/maintenance', data: { taskId: task.id },
    notify: { roles: ['infrastructure_manager', 'org_admin', 'super_admin'], exceptUserId: req.user!.id } });
  if (assignee && assignee.id !== req.user!.id) await publishEvent({ type: 'maintenance.assigned', title: `Work order assigned to you: ${task.title}`, link: '/maintenance', data: { taskId: task.id }, notify: { userIds: [assignee.id] } });
  await audit(req, 'maintenance.create', { resource: 'maintenance', resourceId: task.id });
  res.status(201).json({ task });
}));

maintenanceRouter.post('/:id/approve', requirePermission('maintenance:approve'), asyncHandler(async (req, res) => {
  const task = await MaintenanceTask.findById(oid(req.params.id));
  if (!task) throw notFound('Task not found');
  if (task.status !== 'proposed') throw conflict(`Only proposed tasks can be approved (current: ${task.status})`);
  task.status = 'approved'; task.approvedBy = req.user!.id as any; task.approvedAt = new Date();
  await task.save();
  await audit(req, 'maintenance.approve', { resource: 'maintenance', resourceId: task.id });
  res.json({ task });
}));

maintenanceRouter.patch('/:id', requirePermission('maintenance:write'), validateBody(patchSchema), asyncHandler(async (req, res) => {
  const task = await MaintenanceTask.findById(oid(req.params.id));
  if (!task) throw notFound('Task not found');
  const { status, departmentId, assignedToId, ...rest } = req.body;
  if (departmentId !== undefined) task.set('department', departmentId ? (await resolveDepartment(departmentId))._id : undefined);
  let assignee: any; if (assignedToId !== undefined) { assignee = assignedToId ? await resolveAssignee(assignedToId) : undefined; task.set('assignedTo', assignee?._id); }
  if (status) {
    if (!NEXT[task.status]?.includes(status)) throw badRequest(`Cannot move task from ${task.status} to ${status}`);
    task.status = status; if (status === 'completed') task.completedAt = new Date();
  }
  task.set(rest); await task.save();
  if (status) await recordChange({ assetId: task.asset, kind: 'maintenance', summary: `Work order "${task.title}" is now ${status.replace('_', ' ')}`, data: { taskId: task.id, status }, actorId: req.user!.id });
  if (assignee && assignee.id !== req.user!.id) await publishEvent({ type: 'maintenance.assigned', title: `Work order assigned to you: ${task.title}`, link: '/maintenance', data: { taskId: task.id }, notify: { userIds: [assignee.id] } });
  await audit(req, 'maintenance.update', { resource: 'maintenance', resourceId: task.id, metadata: req.body });
  res.json({ task });
}));
void TASK_STATUS;
