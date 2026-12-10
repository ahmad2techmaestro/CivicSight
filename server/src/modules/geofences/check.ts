import { Geofence, GeofenceEvent } from '../../models/Geofence.js';
import { publishEvent, type Sev } from '../../realtime/events.js';
import type { Role } from '../../config/roles.js';
import { logger } from '../../utils/logger.js';
import { pointInRing } from './geometry.js';

const RANK: Record<string, number> = { low: 1, medium: 2, high: 3, critical: 4 };
export type FenceHit = { lng: number; lat: number; kind: 'incident' | 'visit' | 'asset'; refId: string; title: string; severity?: string; link?: string; exceptUserId?: string };

/** Zones that currently contain the point. */
export async function zonesAt(lng: number, lat: number) {
  const all = await Geofence.find({ active: true }).lean();
  return all.filter((f) => pointInRing(lng, lat, f.ring as number[]));
}

/** Records an entry and notifies the zone's roles. A geofence is a rule on recorded positions: it fires when something is RECORDED inside the
 *  zone. It does not track people or vehicles. Never throws into the caller. */
export async function checkGeofences(h: FenceHit): Promise<string[]> {
  try {
    const hits = (await zonesAt(h.lng, h.lat)).filter((f) => (f.triggers as string[]).includes(h.kind) && (h.kind !== 'incident' || (RANK[h.severity ?? 'low'] ?? 1) >= RANK[f.minSeverity ?? 'low']));
    for (const f of hits) {
      await GeofenceEvent.create({ fence: f._id, kind: h.kind, refId: h.refId, title: h.title.slice(0, 200), severity: h.severity });
      const sev: Sev = f.kind === 'restricted' ? 'high' : ((h.severity as Sev) ?? 'info');
      await publishEvent({ type: 'geofence.entry', severity: sev, title: `${h.kind === 'visit' ? 'Visit' : h.kind === 'asset' ? 'Asset' : 'Incident'} inside "${f.name}": ${h.title}`, link: h.link, data: { fenceId: String(f._id), refId: h.refId, kind: h.kind },
        notify: { roles: f.notifyRoles as Role[], exceptUserId: h.exceptUserId, dedupeKey: `geofence:${f._id}:${h.refId}` } });
    }
    return hits.map((f) => f.name);
  } catch (err) { logger.error({ err }, 'geofence check failed'); return []; }
}
