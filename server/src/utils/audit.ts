import type { Request } from 'express';
import { AuditLog } from '../models/AuditLog.js';
import { logger } from './logger.js';

export async function audit(req: Request | null, action: string, extra: { actor?: string; actorEmail?: string; resource?: string; resourceId?: string; metadata?: unknown } = {}) {
  try {
    await AuditLog.create({
      actor: extra.actor ?? req?.user?.id,
      actorEmail: extra.actorEmail ?? req?.user?.email,
      action, resource: extra.resource, resourceId: extra.resourceId,
      ip: req?.ip, metadata: extra.metadata,
    });
  } catch (err) {
    logger.error({ err, action }, 'audit log write failed');
  }
}
