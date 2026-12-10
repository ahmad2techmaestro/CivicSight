import { Router } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { AuditLog } from '../../models/AuditLog.js';
import { badRequest } from '../../utils/errors.js';
import { pageParams } from '../../utils/pagination.js';
import { audit } from '../../utils/audit.js';
import { expensiveLimiter } from '../../middleware/rateLimit.js';

/** Read-only view of the audit trail. There is deliberately no write, edit or delete route: entries are only ever created by the platform
 *  as people act. Viewing the trail needs audit:read, and exporting it is itself recorded. */
export const auditRouter = Router();
auditRouter.use(authenticate, requirePermission('audit:read'));

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function filter(q: Record<string, unknown>) {
  const f: Record<string, any> = {};
  if (typeof q.action === 'string' && q.action) f.action = q.action.includes('.') ? q.action : { $regex: `^${esc(q.action)}\\.` };   // "predictive" matches every predictive.* action
  if (typeof q.actor === 'string' && q.actor.trim()) f.actorEmail = { $regex: esc(q.actor.trim().slice(0, 100)), $options: 'i' };
  if (typeof q.resource === 'string' && q.resource.trim()) f.$or = [{ resource: { $regex: esc(q.resource.trim().slice(0, 100)), $options: 'i' } }, { resourceId: q.resource.trim().slice(0, 100) }];
  for (const [k, op] of [['from', '$gte'], ['to', '$lte']] as const) {
    if (q[k] === undefined || q[k] === '') continue; const d = new Date(String(q[k])); if (Number.isNaN(+d)) throw badRequest(`"${k}" is not a valid date`);
    if (k === 'to' && /^\d{4}-\d{2}-\d{2}$/.test(String(q[k]))) d.setUTCHours(23, 59, 59, 999);   // a bare date means the whole day
    (f.createdAt ??= {})[op] = d;
  }
  return f;
}
const row = (a: any) => ({ id: String(a._id), at: a.createdAt, action: a.action, actor: a.actorEmail ?? null, resource: a.resource ?? null, resourceId: a.resourceId ?? null, ip: a.ip ?? null, metadata: a.metadata ?? null });

auditRouter.get('/', asyncHandler(async (req, res) => {
  const { page, limit, skip } = pageParams(req.query, 100); const f = filter(req.query);
  const [items, total] = await Promise.all([AuditLog.find(f).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean(), AuditLog.countDocuments(f)]);
  res.json({ items: items.map(row), total, page, limit, note: 'Append-only. Entries are created by the platform when people act and cannot be edited or deleted here.' });
}));

/** Distinct actions with counts, for the filter menu and a quick sense of what happens on the platform. */
auditRouter.get('/actions', asyncHandler(async (_req, res) => {
  const rows = await AuditLog.aggregate([{ $group: { _id: '$action', count: { $sum: 1 } } }, { $sort: { _id: 1 } }]);
  res.json({ items: rows.map((r) => ({ action: r._id as string, count: r.count as number })) });
}));

const cell = (v: unknown) => { let s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; };   // neutralises spreadsheet formulas
auditRouter.get('/export.csv', expensiveLimiter('auditexport', 10), asyncHandler(async (req, res) => {
  const f = filter(req.query); const CAP = 10000;
  const rows = await AuditLog.find(f).sort({ createdAt: -1, _id: -1 }).limit(CAP + 1).lean(); const truncated = rows.length > CAP; const out = rows.slice(0, CAP).map(row);
  await audit(req, 'audit.export', { resource: 'audit_log', metadata: { rows: out.length, truncated, filter: { action: req.query.action ?? null, actor: req.query.actor ?? null, from: req.query.from ?? null, to: req.query.to ?? null } } });
  const head = ['time', 'action', 'actor', 'resource', 'resource_id', 'ip', 'details'];
  const csv = [head.join(','), ...out.map((r) => [r.at instanceof Date ? r.at.toISOString() : r.at, r.action, r.actor, r.resource, r.resourceId, r.ip, r.metadata].map(cell).join(','))].join('\n') + (truncated ? `\n"Export stopped at ${CAP} rows; narrow the filter to see the rest."` : '');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8'); res.setHeader('Content-Disposition', 'attachment; filename="audit-log.csv"'); res.send(csv);
}));
