import { Router } from 'express';
import { z } from 'zod';
import { isValidObjectId } from 'mongoose';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { User } from '../../models/User.js';
import { Department } from '../../models/Department.js';
import { RefreshToken } from '../../models/RefreshToken.js';
import { ROLES, ROLE_RANK, type Role } from '../../config/roles.js';
import { badRequest, forbidden, notFound } from '../../utils/errors.js';
import { audit } from '../../utils/audit.js';

export const usersRouter = Router();
usersRouter.use(authenticate);

usersRouter.get('/', requirePermission('users:read'), asyncHandler(async (_req, res) => {
  const users = await User.find().sort({ createdAt: -1 }).limit(200).populate('department', 'name code').lean();
  res.json({ users: users.map((u: any) => ({ id: String(u._id), name: u.name, email: u.email, role: u.role, department: u.department ? { id: String(u.department._id), name: u.department.name, code: u.department.code } : null, isActive: u.isActive, lastLoginAt: u.lastLoginAt, createdAt: u.createdAt })) });
}));

const patchSchema = z.object({ role: z.enum(ROLES).optional(), isActive: z.boolean().optional(), departmentId: z.string().nullable().optional() }).refine((v) => v.role !== undefined || v.isActive !== undefined || v.departmentId !== undefined, 'Nothing to update');

usersRouter.patch('/:id', requirePermission('users:manage'), validateBody(patchSchema), asyncHandler(async (req, res) => {
  const { id } = req.params;
  if (!isValidObjectId(id)) throw badRequest('Invalid user id');
  const actor = req.user!;
  const target = await User.findById(id);
  if (!target) throw notFound('User not found');
  if (target.id === actor.id) throw forbidden('You cannot change your own role or status');
  // No privilege escalation: an admin may only manage users ranked below them and assign roles below them.
  if (ROLE_RANK[target.role as Role] >= ROLE_RANK[actor.role]) throw forbidden('Cannot modify a user of equal or higher rank');
  if (req.body.role && ROLE_RANK[req.body.role as Role] >= ROLE_RANK[actor.role]) throw forbidden('Cannot assign a role of equal or higher rank');

  const before = { role: target.role, isActive: target.isActive };
  if (req.body.role) target.role = req.body.role;
  if (req.body.isActive !== undefined) target.isActive = req.body.isActive;
  if (req.body.departmentId !== undefined) { if (req.body.departmentId && !(await Department.exists({ _id: req.body.departmentId, isActive: true }))) throw badRequest('Department not found or inactive'); (target as any).department = req.body.departmentId ?? undefined; }
  await target.save();
  if (target.isActive === false) await RefreshToken.updateMany({ user: target._id, revokedAt: { $exists: false } }, { revokedAt: new Date() });
  await audit(req, 'user.update', { resource: 'user', resourceId: target.id, metadata: { before, after: { role: target.role, isActive: target.isActive } } });
  res.json({ user: { id: target.id, name: target.name, email: target.email, role: target.role, isActive: target.isActive } });
}));
