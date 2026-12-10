import { haversineM } from '../geofences/geometry.js';
import { recordChange } from '../twin/twin.js';

/** Applies a new recorded position to an (unsaved) asset document, appending to its location history. Returns metres moved; 0 means no change. */
export async function applyLocationChange(asset: any, to: [number, number], by: string, reason: string): Promise<number> {
  const from = asset.location.coordinates as number[];
  const moved = Math.round(haversineM(from[0], from[1], to[0], to[1]));
  if (moved === 0) return 0;
  asset.locationHistory.push({ from: [from[0], from[1]], to, at: new Date(), by, reason });
  asset.set('location', { type: 'Point', coordinates: to });
  await recordChange({ assetId: asset._id, kind: 'location', summary: `${asset.name} recorded position moved ${moved} m`, data: { movedM: moved, reason }, actorId: by });
  return moved;
}
