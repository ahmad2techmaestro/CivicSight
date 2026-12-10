import { Router } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { Notification } from '../../models/Notification.js';
import { LiveEvent } from '../../models/LiveEvent.js';
import { notFound } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';
import { pageParams } from '../../utils/pagination.js';
import { connectedClients } from '../../realtime/socket.js';
import { queueStats, queuesEnabled, redisStatus } from '../../queue/index.js';
import { Detection } from '../../models/Detection.js';
import { env } from '../../config/env.js';

export const notificationsRouter = Router();
notificationsRouter.use(authenticate);
// Every query is scoped to the caller's own user id: notifications are never readable or markable across users.
notificationsRouter.get('/', asyncHandler(async (req, res) => {
  const { page, limit, skip } = pageParams(req.query);
  const f: Record<string, unknown> = { user: req.user!.id };
  if (req.query.unread === 'true') f.readAt = { $exists: false };
  const [items, total] = await Promise.all([Notification.find(f).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(), Notification.countDocuments(f)]);
  res.json({ items, total, page, limit });
}));
notificationsRouter.get('/unread-count', asyncHandler(async (req, res) => {
  res.json({ count: await Notification.countDocuments({ user: req.user!.id, readAt: { $exists: false } }) });
}));
notificationsRouter.post('/read-all', asyncHandler(async (req, res) => {
  const ids = (await Notification.find({ user: req.user!.id, readAt: { $exists: false } }).select('_id').limit(500).lean()).map((n) => String(n._id));
  const r = await Notification.updateMany({ _id: { $in: ids }, user: req.user!.id }, { $set: { readAt: new Date() } });
  res.json({ updated: r.modifiedCount, ids });
}));
// Undo for "mark all read". Scoped to the caller: ids that belong to someone else are ignored.
notificationsRouter.post('/mark-unread', asyncHandler(async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? (req.body.ids as unknown[]).filter((x): x is string => typeof x === 'string' && /^[a-f0-9]{24}$/i.test(x)).slice(0, 500) : [];
  const r = ids.length ? await Notification.updateMany({ _id: { $in: ids }, user: req.user!.id }, { $unset: { readAt: 1 } }) : { modifiedCount: 0 };
  res.json({ updated: r.modifiedCount });
}));
notificationsRouter.post('/:id/read', asyncHandler(async (req, res) => {
  const n = await Notification.findOneAndUpdate({ _id: oid(req.params.id), user: req.user!.id }, { $set: { readAt: new Date() } }, { new: true });
  if (!n) throw notFound('Notification not found');
  res.json({ notification: n });
}));

export const liveRouter = Router();
liveRouter.use(authenticate, requirePermission('dashboard:read'));
liveRouter.get('/recent', asyncHandler(async (_req, res) => {
  res.json({ items: await LiveEvent.find().sort({ createdAt: -1 }).limit(50).lean() });
}));
liveRouter.get('/status', asyncHandler(async (_req, res) => {
  const [redis, queues, inFlight] = await Promise.all([redisStatus(), queueStats().catch(() => null), Detection.countDocuments({ status: { $in: ['queued', 'processing'] } })]);
  res.json({
    realtime: { transport: 'socket.io', connectedClients: connectedClients() },
    redis, queues: queuesEnabled() ? { mode: 'bullmq', workers: env.RUN_WORKERS === 'true' ? 'in_process' : 'external', stats: queues } : { mode: 'inline', note: 'REDIS_URL is not set; background jobs run inline and are not durable.' },
    detectionsInFlight: inFlight,
  });
}));
