import { TwinChange } from '../../models/TwinChange.js';
import { emit } from '../../realtime/socket.js';
import { logger } from '../../utils/logger.js';

export type TwinKind = 'health' | 'risk' | 'incident' | 'maintenance' | 'sensor' | 'visit' | 'location' | 'condition';
/** Persists a change to the twin's change feed and pushes it to connected clients. Never throws into the caller. */
export async function recordChange(c: { assetId: any; kind: TwinKind; summary: string; data?: Record<string, unknown>; actorId?: string }) {
  if (!c.assetId) return;
  try {
    const row = await TwinChange.create({ asset: c.assetId, kind: c.kind, summary: c.summary.slice(0, 240), data: c.data, actor: c.actorId });
    emit('twin:change', { id: row.id, assetId: String(c.assetId), kind: c.kind, summary: row.summary, data: c.data, at: (row as any).createdAt });
  } catch (err) { logger.error({ err, kind: c.kind }, 'twin change failed'); }
}
