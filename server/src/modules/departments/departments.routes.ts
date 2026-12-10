import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { Department } from '../../models/Department.js';
import { ASSET_CATEGORIES } from '../../models/Asset.js';
import { User } from '../../models/User.js';
import { Incident } from '../../models/Incident.js';
import { MaintenanceTask } from '../../models/MaintenanceTask.js';
import { conflict, notFound } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';
import { audit } from '../../utils/audit.js';

const base = z.object({
  name: z.string().trim().min(2).max(120), code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{2,12}$/, 'Code: 2–12 letters, digits, - or _'),
  description: z.string().max(1000).optional(), categories: z.array(z.enum(ASSET_CATEGORIES)).max(8).optional(),
  headId: z.string().nullable().optional(), email: z.string().email().max(200).optional().or(z.literal('')), phone: z.string().max(40).optional(), isActive: z.boolean().optional(),
});
const createSchema = base; const patchSchema = base.partial();

export const departmentsRouter = Router();
departmentsRouter.use(authenticate);

// Workload is counted from live records: open incidents, and work orders that are not completed or cancelled.
departmentsRouter.get('/', requirePermission('dashboard:read'), asyncHandler(async (_req, res) => {
  const deps: any[] = await Department.find().sort({ name: 1 }).populate('head', 'name').lean();
  const rows = await Promise.all(deps.map(async (d) => {
    const [members, openIncidents, activeOrders, overdue] = await Promise.all([
      User.countDocuments({ department: d._id, isActive: true }),
      Incident.countDocuments({ department: d._id, status: { $in: ['open', 'investigating'] } }),
      MaintenanceTask.countDocuments({ department: d._id, status: { $in: ['proposed', 'approved', 'in_progress'] } }),
      MaintenanceTask.countDocuments({ department: d._id, status: { $in: ['approved', 'in_progress'] }, dueDate: { $lt: new Date() } }),
    ]);
    return { ...d, members, openIncidents, activeOrders, overdueOrders: overdue };
  }));
  res.json({ items: rows });
}));

// People who can be given work: active field inspectors and above, optionally within one department.
departmentsRouter.get('/assignees', requirePermission('incidents:read'), asyncHandler(async (req, res) => {
  const f: Record<string, unknown> = { isActive: true, role: { $in: ['field_inspector', 'infrastructure_manager', 'org_admin', 'super_admin'] } };
  if (typeof req.query.departmentId === 'string' && req.query.departmentId) f.department = oid(req.query.departmentId, 'departmentId');
  const users: any[] = await User.find(f).sort({ name: 1 }).limit(200).select('name role department').populate('department', 'code').lean();
  res.json({ items: users.map((u) => ({ id: String(u._id), name: u.name, role: u.role, department: u.department?.code ?? null })) });
}));

departmentsRouter.post('/', requirePermission('users:manage'), validateBody(createSchema), asyncHandler(async (req, res) => {
  const { headId, ...b } = req.body;
  if (await Department.exists({ $or: [{ code: b.code }, { name: b.name }] })) throw conflict('A department with this name or code already exists');
  const d = await Department.create({ ...b, email: b.email || undefined, head: headId ? oid(headId, 'headId') : undefined });
  await audit(req, 'department.create', { resource: 'department', resourceId: d.id }); res.status(201).json({ department: d });
}));
departmentsRouter.patch('/:id', requirePermission('users:manage'), validateBody(patchSchema), asyncHandler(async (req, res) => {
  const d = await Department.findById(oid(req.params.id)); if (!d) throw notFound('Department not found');
  const { headId, ...b } = req.body;
  if ((b.code && b.code !== d.code) || (b.name && b.name !== d.name)) { if (await Department.exists({ _id: { $ne: d._id }, $or: [{ code: b.code ?? d.code }, { name: b.name ?? d.name }] })) throw conflict('A department with this name or code already exists'); }
  d.set({ ...b, email: b.email === '' ? undefined : b.email }); if (headId !== undefined) d.set('head', headId ? oid(headId, 'headId') : undefined);
  await d.save(); await audit(req, 'department.update', { resource: 'department', resourceId: d.id, metadata: req.body }); res.json({ department: d });
}));
// A department that has people or records attached is deactivated, not deleted, so history stays intact.
departmentsRouter.delete('/:id', requirePermission('users:manage'), asyncHandler(async (req, res) => {
  const d = await Department.findById(oid(req.params.id)); if (!d) throw notFound('Department not found');
  const [u, i, t] = await Promise.all([User.countDocuments({ department: d._id }), Incident.countDocuments({ department: d._id }), MaintenanceTask.countDocuments({ department: d._id })]);
  if (u + i + t > 0) throw conflict('This department has members or records. Deactivate it instead of deleting.');
  await d.deleteOne(); await audit(req, 'department.delete', { resource: 'department', resourceId: d.id }); res.status(204).end();
}));
