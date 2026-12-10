import { Asset } from '../../models/Asset.js';
import { Incident } from '../../models/Incident.js';
import { postgisConfigured } from '../../geo/pg.js';
import { nearby as pgNearby } from '../../geo/queries.js';

const rad = (d: number) => (d * Math.PI) / 180;
export const haversineM = (a: [number, number], b: [number, number]) => { const dLat = rad(b[1] - a[1]), dLng = rad(b[0] - a[0]); const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLng / 2) ** 2; return 2 * 6371000 * Math.asin(Math.sqrt(x)); };

export type Nearby = { source: 'postgis' | 'mongodb_scan'; assets: { id: string; assetId: string; name: string; category: string; riskLevel?: string; healthScore?: number | null; distanceMeters: number }[]; incidents: { id: string; title: string; severity: string; status: string; distanceMeters: number }[] };
/** Spatial lookup: PostGIS when configured, otherwise a bounded scan of MongoDB (≤ 5000 records per collection). The source is reported. */
export async function nearbyEntities(lng: number, lat: number, radiusM: number, excludeAssetId?: string, includeDemo = false): Promise<Nearby> {
  if (postgisConfigured()) {
    try { const r = await pgNearby(lng, lat, radiusM, 50); const as = r.assets.filter((a: any) => a.id !== excludeAssetId); if (as.length || r.incidents.length) return { source: 'postgis', assets: as, incidents: r.incidents }; } catch { /* fall through */ }
    // empty PostGIS result may mean the mirror is stale or unsynced; fall back to the authoritative MongoDB scan
  }
  const [assets, incidents] = await Promise.all([Asset.find(includeDemo ? {} : { isDemo: { $ne: true } }).select('assetId name category riskLevel healthScore location').limit(5000).lean(), Incident.find(includeDemo ? {} : { isDemo: { $ne: true } }).select('title severity status location').limit(5000).lean()]);
  const d = (c?: number[]) => (c && c.length === 2 ? haversineM([lng, lat], [c[0], c[1]]) : Infinity);
  return {
    source: 'mongodb_scan',
    assets: assets.map((a: any) => ({ id: String(a._id), assetId: a.assetId, name: a.name, category: a.category, riskLevel: a.riskLevel, healthScore: a.healthScore ?? null, distanceMeters: Math.round(d(a.location?.coordinates)) })).filter((a) => a.distanceMeters <= radiusM && a.id !== excludeAssetId).sort((a, b) => a.distanceMeters - b.distanceMeters).slice(0, 50),
    incidents: incidents.map((i: any) => ({ id: String(i._id), title: i.title, severity: i.severity, status: i.status, distanceMeters: Math.round(d(i.location?.coordinates)) })).filter((i) => i.distanceMeters <= radiusM).sort((a, b) => a.distanceMeters - b.distanceMeters).slice(0, 50),
  };
}
