import { getPool } from './pg.js';
import { logger } from '../utils/logger.js';

type AssetLike = { id: string; assetId: string; name: string; category: string; riskLevel: string; healthScore?: number | null; isDemo?: boolean; location?: { coordinates?: number[] } | null };
type IncidentLike = { id: string; title: string; severity: string; status: string; asset?: unknown; isDemo?: boolean; createdAt?: Date; location?: { coordinates?: number[] } | null };
const ok = (c?: number[]) => Array.isArray(c) && c.length === 2;

// Mirror failures must never fail the primary write; drift is visible via /api/gis/status and fixed by `npm run geo:resync`.
export async function syncAsset(a: AssetLike) {
  const p = getPool(); if (!p || !ok(a.location?.coordinates)) return;
  try {
    await p.query(
      `INSERT INTO asset_geo (mongo_id, asset_id, name, category, risk_level, health_score, is_demo, geom)
       VALUES ($1,$2,$3,$4,$5,$6,$7, ST_SetSRID(ST_MakePoint($8,$9),4326))
       ON CONFLICT (mongo_id) DO UPDATE SET asset_id=EXCLUDED.asset_id, name=EXCLUDED.name, category=EXCLUDED.category,
         risk_level=EXCLUDED.risk_level, health_score=EXCLUDED.health_score, is_demo=EXCLUDED.is_demo, geom=EXCLUDED.geom, updated_at=now()`,
      [a.id, a.assetId, a.name, a.category, a.riskLevel, a.healthScore ?? null, !!a.isDemo, a.location!.coordinates![0], a.location!.coordinates![1]]);
  } catch (err) { logger.error({ err, asset: a.id }, 'postgis asset sync failed'); }
}
export async function syncIncident(i: IncidentLike) {
  const p = getPool(); if (!p) return;
  if (!ok(i.location?.coordinates)) { await removeIncident(i.id); return; }
  try {
    await p.query(
      `INSERT INTO incident_geo (mongo_id, title, severity, status, asset_mongo_id, is_demo, created_at, geom)
       VALUES ($1,$2,$3,$4,$5,$6,$7, ST_SetSRID(ST_MakePoint($8,$9),4326))
       ON CONFLICT (mongo_id) DO UPDATE SET title=EXCLUDED.title, severity=EXCLUDED.severity, status=EXCLUDED.status,
         asset_mongo_id=EXCLUDED.asset_mongo_id, is_demo=EXCLUDED.is_demo, geom=EXCLUDED.geom, updated_at=now()`,
      [i.id, i.title, i.severity, i.status, i.asset ? String(i.asset) : null, !!i.isDemo, i.createdAt ?? new Date(), i.location!.coordinates![0], i.location!.coordinates![1]]);
  } catch (err) { logger.error({ err, incident: i.id }, 'postgis incident sync failed'); }
}
export async function removeAsset(id: string) { try { await getPool()?.query('DELETE FROM asset_geo WHERE mongo_id=$1', [id]); } catch (err) { logger.error({ err }, 'postgis delete failed'); } }
export async function removeIncident(id: string) { try { await getPool()?.query('DELETE FROM incident_geo WHERE mongo_id=$1', [id]); } catch (err) { logger.error({ err }, 'postgis delete failed'); } }
