import type { Role } from '../config/roles.js';
import { LiveEvent } from '../models/LiveEvent.js';
import { Notification } from '../models/Notification.js';
import { User } from '../models/User.js';
import { enqueue, registerHandler } from '../queue/index.js';
import { emitToRoom } from './socket.js';
import { logger } from '../utils/logger.js';

export type Sev = 'info' | 'low' | 'medium' | 'high' | 'critical';
export type EventInput = {
  type: string; severity?: Sev; title: string; body?: string; link?: string; data?: Record<string, unknown>;
  /** Who gets a persistent notification (in addition to the live feed every user sees). */
  notify?: { roles?: Role[]; userIds?: string[]; exceptUserId?: string; dedupeKey?: string };
};

export const MANAGER_ROLES: Role[] = ['infrastructure_manager', 'org_admin', 'super_admin'];

/** Publishes a live event (feed + socket) and, when requested, fans out notifications through the queue. Never throws into callers. */
export async function publishEvent(e: EventInput) {
  try {
    const ev = await LiveEvent.create({ type: e.type, severity: e.severity ?? 'info', title: e.title, link: e.link, data: e.data });
    emitToRoom('all', 'live:event', { id: ev.id, type: e.type, severity: ev.severity, title: e.title, link: e.link, data: e.data, at: (ev as any).createdAt });
    if (e.notify && (e.notify.roles?.length || e.notify.userIds?.length)) await enqueue('notify', { event: e, at: Date.now() });
  } catch (err) { logger.error({ err, type: e.type }, 'publishEvent failed'); }
}

// Resolves recipients, skips users who already got the same dedupeKey in the last hour, persists, then pushes over sockets.
registerHandler('notify', async ({ event }: { event: EventInput }) => {
  const n = event.notify!;
  const ids = new Set<string>((n.userIds ?? []).map(String));
  if (n.roles?.length) for (const u of await User.find({ role: { $in: n.roles }, isActive: true }).select('_id').lean()) ids.add(String(u._id));
  if (n.exceptUserId) ids.delete(String(n.exceptUserId));
  const active = new Set((await User.find({ _id: { $in: [...ids] }, isActive: true }).select('_id').lean()).map((u) => String(u._id)));
  let recipients = [...ids].filter((i) => active.has(i));
  if (n.dedupeKey) {
    const recent = new Set((await Notification.find({ dedupeKey: n.dedupeKey, user: { $in: recipients }, createdAt: { $gte: new Date(Date.now() - 3600_000) } }).select('user').lean()).map((r) => String(r.user)));
    recipients = recipients.filter((r) => !recent.has(r));
  }
  if (!recipients.length) return;
  const docs = await Notification.insertMany(recipients.map((user) => ({ user, type: event.type, severity: event.severity ?? 'info', title: event.title, body: event.body, link: event.link, data: event.data, dedupeKey: n.dedupeKey })));
  for (const d of docs) emitToRoom(`user:${d.user}`, 'notification:new', { id: d.id, type: d.type, severity: d.severity, title: d.title, body: d.body, link: d.link, at: (d as any).createdAt });
});
