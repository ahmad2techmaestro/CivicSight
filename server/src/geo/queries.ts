import { getPool } from './pg.js';
import { HttpError } from '../utils/errors.js';

const pool = () => { const p = getPool(); if (!p) throw new HttpError(503, 'PostGIS is not configured (set POSTGRES_URL)', 'POSTGIS_NOT_CONFIGURED'); return p; };
const fc = (features: unknown[], meta: Record<string, unknown> = {}) => ({ type: 'FeatureCollection', features, meta });
export type Bbox = [number, number, number, number]; // west, south, east, north
const SEV_W = `CASE severity WHEN 'critical' THEN 5 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END`;

export async function assetsGeoJSON(f: { bbox?: Bbox; category?: string[]; risk?: string[]; limit: number }) {
  const w: string[] = []; const v: unknown[] = [];
  if (f.bbox) { v.push(...f.bbox); w.push(`geom && ST_MakeEnvelope($${v.length - 3},$${v.length - 2},$${v.length - 1},$${v.length},4326)`); }
  if (f.category?.length) { v.push(f.category); w.push(`category = ANY($${v.length})`); }
  if (f.risk?.length) { v.push(f.risk); w.push(`risk_level = ANY($${v.length})`); }
  v.push(f.limit);
  const r = await pool().query(
    `SELECT mongo_id, asset_id, name, category, risk_level, health_score, is_demo, ST_AsGeoJSON(geom)::json AS g
     FROM asset_geo ${w.length ? 'WHERE ' + w.join(' AND ') : ''} LIMIT $${v.length}`, v);
  return fc(r.rows.map((x) => ({ type: 'Feature', geometry: x.g, properties: { id: x.mongo_id, assetId: x.asset_id, name: x.name, category: x.category, riskLevel: x.risk_level, healthScore: x.health_score, isDemo: x.is_demo } })),
    { count: r.rowCount, truncated: r.rowCount === f.limit });
}

export async function incidentsGeoJSON(f: { bbox?: Bbox; status?: string[]; severity?: string[]; from?: Date; to?: Date; limit: number }) {
  const w: string[] = []; const v: unknown[] = [];
  if (f.bbox) { v.push(...f.bbox); w.push(`geom && ST_MakeEnvelope($${v.length - 3},$${v.length - 2},$${v.length - 1},$${v.length},4326)`); }
  if (f.status?.length) { v.push(f.status); w.push(`status = ANY($${v.length})`); }
  if (f.severity?.length) { v.push(f.severity); w.push(`severity = ANY($${v.length})`); }
  if (f.from) { v.push(f.from); w.push(`created_at >= $${v.length}`); }
  if (f.to) { v.push(f.to); w.push(`created_at <= $${v.length}`); }
  v.push(f.limit);
  const r = await pool().query(
    `SELECT mongo_id, title, severity, status, asset_mongo_id, is_demo, created_at, ST_AsGeoJSON(geom)::json AS g
     FROM incident_geo ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY created_at DESC LIMIT $${v.length}`, v);
  return fc(r.rows.map((x) => ({ type: 'Feature', geometry: x.g, properties: { id: x.mongo_id, title: x.title, severity: x.severity, status: x.status, assetId: x.asset_mongo_id, createdAt: x.created_at, isDemo: x.is_demo } })),
    { count: r.rowCount, truncated: r.rowCount === f.limit });
}

export async function nearby(lng: number, lat: number, radiusM: number, limit: number) {
  const pt = `ST_SetSRID(ST_MakePoint($1,$2),4326)::geography`;
  const [a, i] = await Promise.all([
    pool().query(`SELECT mongo_id, asset_id, name, category, risk_level, health_score, ST_Distance(geom::geography, ${pt}) AS d
      FROM asset_geo WHERE ST_DWithin(geom::geography, ${pt}, $3) ORDER BY d LIMIT $4`, [lng, lat, radiusM, limit]),
    pool().query(`SELECT mongo_id, title, severity, status, ST_Distance(geom::geography, ${pt}) AS d
      FROM incident_geo WHERE ST_DWithin(geom::geography, ${pt}, $3) ORDER BY d LIMIT $4`, [lng, lat, radiusM, limit]),
  ]);
  return {
    center: [lng, lat], radiusMeters: radiusM,
    assets: a.rows.map((x) => ({ id: x.mongo_id, assetId: x.asset_id, name: x.name, category: x.category, riskLevel: x.risk_level, healthScore: x.health_score, distanceMeters: Math.round(x.d) })),
    incidents: i.rows.map((x) => ({ id: x.mongo_id, title: x.title, severity: x.severity, status: x.status, distanceMeters: Math.round(x.d) })),
  };
}

/** DBSCAN over active incidents. eps is metres; web-mercator is rescaled by cos(latitude) so metres are approximately true. */
export async function clusterIncidents(epsMeters: number, minPoints: number, f: { from?: Date; to?: Date; activeOnly: boolean }) {
  const w: string[] = []; const v: unknown[] = [epsMeters, minPoints];
  if (f.activeOnly) w.push(`status IN ('open','investigating')`);
  if (f.from) { v.push(f.from); w.push(`created_at >= $${v.length}`); }
  if (f.to) { v.push(f.to); w.push(`created_at <= $${v.length}`); }
  const r = await pool().query(
    `WITH src AS (SELECT * FROM incident_geo ${w.length ? 'WHERE ' + w.join(' AND ') : ''}),
          lat AS (SELECT COALESCE(AVG(ST_Y(geom)),0) AS l FROM src),
          c AS (SELECT s.*, ST_ClusterDBSCAN(ST_Transform(s.geom,3857), eps := $1 / cos(radians((SELECT l FROM lat))), minpoints := $2) OVER () AS cid FROM src s)
     SELECT cid, count(*)::int AS n, max(CASE severity WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END) AS sev,
            ST_AsGeoJSON(ST_Centroid(ST_Collect(geom)))::json AS g, ST_AsGeoJSON(ST_Envelope(ST_Collect(geom)))::json AS box,
            array_agg(mongo_id) AS ids
     FROM c WHERE cid IS NOT NULL GROUP BY cid ORDER BY n DESC`, v);
  const names = ['', 'low', 'medium', 'high', 'critical'];
  return fc(r.rows.map((x) => ({ type: 'Feature', geometry: x.g, properties: { clusterId: x.cid, incidentCount: x.n, maxSeverity: names[x.sev], bbox: x.box, incidentIds: x.ids } })),
    { method: 'ST_ClusterDBSCAN', epsMeters, minPoints, note: 'Spatial clustering of recorded incidents (observations), not a prediction.' });
}

/** Grid-cell density of weighted incidents. Observed concentration only. */
export async function incidentHotspots(cellMeters: number, minIncidents: number, f: { from?: Date; to?: Date; activeOnly: boolean }) {
  const w: string[] = []; const v: unknown[] = [cellMeters, minIncidents];
  if (f.activeOnly) w.push(`status IN ('open','investigating')`);
  if (f.from) { v.push(f.from); w.push(`created_at >= $${v.length}`); }
  if (f.to) { v.push(f.to); w.push(`created_at <= $${v.length}`); }
  const r = await pool().query(
    `WITH src AS (SELECT ST_Transform(geom,3857) AS g, ${SEV_W} AS w FROM incident_geo ${w.length ? 'WHERE ' + w.join(' AND ') : ''}),
          sz AS (SELECT $1::float8 / cos(radians(COALESCE((SELECT AVG(ST_Y(geom)) FROM incident_geo),0))) AS s),
          ext AS (SELECT ST_Expand(ST_SetSRID(ST_Extent(g)::geometry,3857), (SELECT s FROM sz)) AS b FROM src),
          cells AS (SELECT (ST_SquareGrid((SELECT s FROM sz), ext.b)).* FROM ext WHERE ext.b IS NOT NULL)
     SELECT ST_AsGeoJSON(ST_Transform(cells.geom,4326))::json AS geo, count(*)::int AS n, sum(src.w)::int AS score
     FROM cells JOIN src ON ST_Intersects(cells.geom, src.g)
     GROUP BY cells.geom HAVING count(*) >= $2::int ORDER BY score DESC`, v);
  return fc(r.rows.map((x) => ({ type: 'Feature', geometry: x.geo, properties: { incidentCount: x.n, severityWeightedScore: x.score } })),
    { method: 'square-grid density', cellMeters, minIncidents, weights: { low: 1, medium: 2, high: 3, critical: 5 }, note: 'Observed incident concentration, not a prediction.' });
}

/** Risk zones: grid cells summarising recorded asset health. Only assets with a recorded inspection score contribute. */
export async function riskZones(cellMeters: number) {
  const r = await pool().query(
    `WITH src AS (SELECT ST_Transform(geom,3857) AS g, health_score, risk_level FROM asset_geo WHERE health_score IS NOT NULL),
          sz AS (SELECT $1::float8 / cos(radians(COALESCE((SELECT AVG(ST_Y(geom)) FROM asset_geo),0))) AS s),
          ext AS (SELECT ST_Expand(ST_SetSRID(ST_Extent(g)::geometry,3857), (SELECT s FROM sz)) AS b FROM src),
          cells AS (SELECT (ST_SquareGrid((SELECT s FROM sz), ext.b)).* FROM ext WHERE ext.b IS NOT NULL)
     SELECT ST_AsGeoJSON(ST_Transform(cells.geom,4326))::json AS geo, count(*)::int AS n, round(avg(src.health_score)::numeric,1)::float AS avg_health,
            count(*) FILTER (WHERE risk_level IN ('high','critical'))::int AS high_risk
     FROM cells JOIN src ON ST_Intersects(cells.geom, src.g) GROUP BY cells.geom ORDER BY avg_health ASC`, [cellMeters]);
  return fc(r.rows.map((x) => ({ type: 'Feature', geometry: x.geo, properties: { assetCount: x.n, averageHealthScore: x.avg_health, highRiskAssets: x.high_risk } })),
    { method: 'square-grid aggregation of recorded health scores', cellMeters });
}

export async function mirrorCounts() {
  const p = getPool(); if (!p) return null;
  const [a, i] = await Promise.all([p.query('SELECT count(*)::int n FROM asset_geo'), p.query('SELECT count(*)::int n FROM incident_geo')]);
  return { assets: a.rows[0].n as number, incidents: i.rows[0].n as number };
}
