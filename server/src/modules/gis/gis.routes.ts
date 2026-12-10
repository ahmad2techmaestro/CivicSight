import { Router, type Request } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { badRequest } from '../../utils/errors.js';
import { postgisConfigured } from '../../geo/pg.js';
import * as q from '../../geo/queries.js';
import { getPool } from '../../geo/pg.js';
import { Asset } from '../../models/Asset.js';
import { Incident } from '../../models/Incident.js';
import { syncAsset, syncIncident } from '../../geo/sync.js';

const list = (v: unknown) => (typeof v === 'string' && v ? v.split(',').map((s) => s.trim()).slice(0, 20) : undefined);
const num = (v: unknown, name: string, def: number | null, min: number, max: number) => {
  if (v === undefined) { if (def === null) throw badRequest(`${name} is required`); return def; }
  const n = Number(v); if (!Number.isFinite(n) || n < min || n > max) throw badRequest(`${name} must be between ${min} and ${max}`); return n;
};
const date = (v: unknown, name: string) => { if (v === undefined) return undefined; const d = new Date(String(v)); if (isNaN(+d)) throw badRequest(`${name} is not a valid date`); return d; };
function bbox(req: Request): q.Bbox | undefined {
  if (!req.query.bbox) return undefined;
  const p = String(req.query.bbox).split(',').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isFinite(n)) || p[0] < -180 || p[2] > 180 || p[1] < -90 || p[3] > 90 || p[0] >= p[2] || p[1] >= p[3]) throw badRequest('bbox must be west,south,east,north');
  return p as q.Bbox;
}
const timeRange = (req: Request) => ({ from: date(req.query.from, 'from'), to: date(req.query.to, 'to') });

export const gisRouter = Router();
gisRouter.use(authenticate, requirePermission('assets:read'));

gisRouter.get('/status', asyncHandler(async (_req, res) => {
  if (!postgisConfigured()) return res.json({ postgis: 'not_configured' });
  const [mirror, assets, incidents] = await Promise.all([q.mirrorCounts(), Asset.countDocuments(), Incident.countDocuments({ 'location.coordinates.1': { $exists: true } })]);
  res.json({ postgis: 'up', mongo: { assets, incidents }, mirror, inSync: mirror?.assets === assets && mirror?.incidents === incidents });
}));

gisRouter.get('/assets', asyncHandler(async (req, res) =>
  res.json(await q.assetsGeoJSON({ bbox: bbox(req), category: list(req.query.category), risk: list(req.query.risk), limit: num(req.query.limit, 'limit', 5000, 1, 20000) }))));

gisRouter.get('/incidents', asyncHandler(async (req, res) =>
  res.json(await q.incidentsGeoJSON({ bbox: bbox(req), status: list(req.query.status), severity: list(req.query.severity), ...timeRange(req), limit: num(req.query.limit, 'limit', 5000, 1, 20000) }))));

gisRouter.get('/nearby', asyncHandler(async (req, res) =>
  res.json(await q.nearby(num(req.query.lng, 'lng', null, -180, 180), num(req.query.lat, 'lat', null, -90, 90), num(req.query.radius, 'radius', 500, 1, 50000), num(req.query.limit, 'limit', 25, 1, 200)))));

gisRouter.get('/clusters', asyncHandler(async (req, res) =>
  res.json(await q.clusterIncidents(num(req.query.eps, 'eps', 300, 10, 20000), num(req.query.minPoints, 'minPoints', 3, 2, 100), { ...timeRange(req), activeOnly: req.query.all !== 'true' }))));

gisRouter.get('/hotspots', asyncHandler(async (req, res) =>
  res.json(await q.incidentHotspots(num(req.query.cell, 'cell', 500, 50, 20000), num(req.query.min, 'min', 2, 1, 1000), { ...timeRange(req), activeOnly: req.query.all !== 'true' }))));

gisRouter.get('/risk-zones', asyncHandler(async (req, res) => res.json(await q.riskZones(num(req.query.cell, 'cell', 500, 50, 20000)))));

// Full rebuild of the mirror from MongoDB (system of record). Also exposed as `npm run geo:resync`.
export async function resyncAll() {
  let a = 0, i = 0; const aIds: string[] = [], iIds: string[] = [];
  for await (const d of Asset.find().cursor()) { await syncAsset(d); a++; aIds.push(String(d._id)); }
  for await (const d of Incident.find().cursor()) { await syncIncident(d); i++; iIds.push(String(d._id)); }
  // A true rebuild also drops mirror rows whose source no longer exists in MongoDB (deleted records, rows from another database).
  const pool = getPool(); let removed = 0;
  if (pool) {
    removed += (await pool.query('DELETE FROM asset_geo WHERE mongo_id <> ALL($1::text[])', [aIds])).rowCount ?? 0;
    removed += (await pool.query('DELETE FROM incident_geo WHERE mongo_id <> ALL($1::text[])', [iIds])).rowCount ?? 0;
  }
  return { assets: a, incidents: i, removedOrphans: removed };
}
