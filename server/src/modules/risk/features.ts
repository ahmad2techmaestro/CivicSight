import { Asset } from '../../models/Asset.js';
import { Incident } from '../../models/Incident.js';
import { MaintenanceTask } from '../../models/MaintenanceTask.js';
import { Evidence } from '../../models/Evidence.js';
import { Detection } from '../../models/Detection.js';
import { haversineM } from '../geofences/geometry.js';

const DAY = 86_400_000; const SEV: Record<string, number> = { low: 1, medium: 2, high: 3, critical: 4 };
const WATER = /water|flood|waterlog|drain|ponding|overflow/i;
export const HEAVY_RAIN_24H_MM = 30;
export type Feat = { id: string; category: string; age_ratio: number | null; health: number | null; health_slope_30d: number | null; days_since_inspection: number | null; incidents_90d: number; incidents_365d: number; max_sev_365d: number;
  repairs_365d: number; days_since_repair: number | null; traffic_load: number | null; rain_30d_mm: number | null; heavy_rain_days_30d: number | null; drainage_health: number | null; waterlog_incidents_365d: number };
export type Built = { asset: any; feat: Feat; extra: { critical: boolean; openIncidents: number; worstOpen: number } };

function slope30(pts: { at: Date; score: number }[]): number | null {
  if (pts.length < 3) return null; const t0 = +pts[0].at; const xs = pts.map((p) => (+p.at - t0) / DAY); const span = xs[xs.length - 1]; if (span < 14) return null;
  const n = xs.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = pts.reduce((a, b) => a + b.score, 0) / n;
  const sxx = xs.reduce((a, x) => a + (x - mx) ** 2, 0); if (!sxx) return null;
  return (xs.reduce((a, x, i) => a + (x - mx) * (pts[i].score - my), 0) / sxx) * 30;
}

/** Builds model inputs from RECORDED data only. Anything that is not recorded is null, never estimated. */
export async function buildFeatures(filter: Record<string, unknown>, limit = 500): Promise<Built[]> {
  const now = Date.now(); const assets: any[] = await Asset.find(filter).sort({ updatedAt: -1 }).limit(limit).lean();
  if (!assets.length) return [];
  const ids = assets.map((a) => a._id); const idset = new Set(ids.map(String));
  const [incs, tasks, wx, dets, drains] = await Promise.all([
    Incident.find({ asset: { $in: ids } }).select('asset severity status title createdAt').lean(),
    MaintenanceTask.find({ asset: { $in: ids }, status: 'completed', completedAt: { $exists: true } }).select('asset completedAt').lean(),
    Evidence.find({ kind: 'weather', asset: { $in: ids }, observedAt: { $gte: new Date(now - 30 * DAY) } }).select('asset stats').lean(),
    Detection.find({ status: 'completed', traffic: { $exists: true, $ne: null } }).sort({ createdAt: -1 }).limit(1500).select('asset traffic gps summary kind').lean(),
    Asset.find({ category: 'drainage', healthScore: { $type: 'number' } } as any).select('location healthScore').limit(5000).lean(),
  ]);
  const by = <T extends { asset?: any }>(rows: T[]) => { const m = new Map<string, T[]>(); for (const r of rows) { const k = String(r.asset); if (!idset.has(k)) continue; (m.get(k) ?? m.set(k, []).get(k)!).push(r); } return m; };
  const I = by(incs as any[]), T = by(tasks as any[]), W = by(wx as any[]);
  return assets.map((a) => {
    const k = String(a._id); const mine = I.get(k) ?? []; const age = (d: any) => (now - +new Date(d.createdAt)) / DAY;
    const last365 = mine.filter((i: any) => age(i) <= 365); const last90 = last365.filter((i: any) => age(i) <= 90);
    const reps = (T.get(k) ?? []).map((t: any) => +new Date(t.completedAt)).sort((x, y) => y - x);
    const hist = (a.healthHistory ?? []).filter((h: any) => (h.source ?? 'inspection') === 'inspection' && h.at && typeof h.score === 'number').map((h: any) => ({ at: new Date(h.at), score: h.score })).sort((x: any, y: any) => +x.at - +y.at);
    const since = hist.filter((h: any) => !reps.length || +h.at >= reps[0]); const lastInsp = hist.length ? +hist[hist.length - 1].at : null;
    const [lng, lat] = a.location?.coordinates ?? [];
    // traffic: unreviewed detector vehicle counts linked to the asset or taken within 150 m of it
    let peak: number | null = null;
    for (const d of dets as any[]) { const near = String(d.asset) === k || (d.gps?.latitude !== undefined && lng !== undefined && haversineM(lng, lat, d.gps.longitude, d.gps.latitude) <= 150); if (!near) continue; const v = Math.max(d.traffic?.vehicle_count ?? 0, d.summary?.peak_vehicle_count_in_a_frame ?? 0); peak = Math.max(peak ?? 0, v); }
    const w = (W.get(k) ?? []).filter((e: any) => typeof e.stats?.rain_72h_before_mm === 'number');
    let dh: number | null = null, best = 301;
    if (a.category !== 'drainage' && lng !== undefined) for (const d of drains as any[]) { const m = haversineM(lng, lat, d.location.coordinates[0], d.location.coordinates[1]); if (m <= 300 && m < best) { best = m; dh = d.healthScore; } }
    const open = mine.filter((i: any) => i.status === 'open' || i.status === 'investigating');
    return { asset: a, feat: {
      id: k, category: a.category, age_ratio: a.installedYear && a.designLifeYears ? Math.max(0, (new Date().getFullYear() - a.installedYear) / a.designLifeYears) : null,
      health: typeof a.healthScore === 'number' ? a.healthScore : null, health_slope_30d: slope30(since), days_since_inspection: lastInsp ? (now - lastInsp) / DAY : null,
      incidents_90d: last90.length, incidents_365d: last365.length, max_sev_365d: Math.max(0, ...last365.map((i: any) => SEV[i.severity] ?? 0)),
      repairs_365d: reps.filter((r) => now - r <= 365 * DAY).length, days_since_repair: reps.length ? (now - reps[0]) / DAY : null,
      traffic_load: peak === null ? null : Math.min(1, peak / 40),
      rain_30d_mm: w.length ? Math.max(...w.map((e: any) => e.stats.rain_72h_before_mm)) : null,
      heavy_rain_days_30d: (W.get(k) ?? []).length ? (W.get(k) ?? []).filter((e: any) => (e.stats?.rain_24h_before_mm ?? 0) >= HEAVY_RAIN_24H_MM).length : null,
      drainage_health: dh, waterlog_incidents_365d: last365.filter((i: any) => WATER.test(i.title ?? '')).length,
    }, extra: { critical: !!a.critical, openIncidents: open.length, worstOpen: Math.max(0, ...open.map((i: any) => SEV[i.severity] ?? 0)) } };
  });
}
