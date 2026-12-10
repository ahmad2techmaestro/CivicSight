import { randomBytes } from 'node:crypto';
import { Department } from '../../models/Department.js';
import { User } from '../../models/User.js';
import { badRequest, notFound } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';

export const newTicket = (prefix: 'INC' | 'CMP' | 'WO') => `${prefix}-${new Date().getFullYear()}-${randomBytes(3).toString('hex').toUpperCase()}`;

/** Suggests the active department that maintains an asset category. Returns undefined when none is configured. */
export async function departmentForCategory(category?: string) {
  if (!category) return undefined;
  return (await Department.findOne({ isActive: true, categories: category } as any).sort({ name: 1 }).select('_id name').lean()) as { _id: any; name: string } | null ?? undefined;
}
export async function resolveDepartment(id: string) {
  const d = await Department.findById(oid(id, 'departmentId')).select('isActive name');
  if (!d) throw notFound('Department not found'); if (!d.isActive) throw badRequest('Department is inactive'); return d;
}
export async function resolveAssignee(id: string) {
  const u = await User.findById(oid(id, 'assignedToId')).select('name role isActive department');
  if (!u || !u.isActive) throw badRequest('Assignee not found or inactive');
  if (u.role === 'viewer' || u.role === 'data_analyst') throw badRequest('Assignee must be a field inspector or manager (viewers and analysts cannot act on work)');
  return u;
}
