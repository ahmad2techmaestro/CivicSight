import { Asset } from '../../models/Asset.js';
import { Incident } from '../../models/Incident.js';
import { MaintenanceTask } from '../../models/MaintenanceTask.js';

const DAY = 86_400_000;
export type Series = { id: string; assetId: string; name: string; category: string; points: { t: string; score: number }[]; reset_at?: string; riskLevel: string; healthScore?: number | null; location?: number[] };

/** Observed data only (never predictions). Demo-seeded records are excluded unless explicitly requested. */
export async function loadSeries(includeDemo: boolean, onlyAssetId?: string): Promise<Series[]> {
  const f: Record<string, unknown> = includeDemo ? {} : { isDemo: { $ne: true } };
  if (onlyAssetId) f._id = onlyAssetId;
  const assets = await Asset.find(f).select('assetId name category healthHistory riskLevel healthScore location').lean();
  const done = await MaintenanceTask.find({ status: 'completed', completedAt: { $exists: true } }).select('asset completedAt').sort({ completedAt: 1 }).lean();
  const reset = new Map<string, Date>(); for (const t of done as any[]) reset.set(String(t.asset), t.completedAt);   // ascending sort: latest completion wins
  return assets.map((a: any) => ({
    id: String(a._id), assetId: a.assetId, name: a.name, category: a.category, riskLevel: a.riskLevel, healthScore: a.healthScore ?? null, location: a.location?.coordinates,
    points: (a.healthHistory ?? []).filter((h: any) => (h.source ?? 'inspection') === 'inspection' && h.at && typeof h.score === 'number').map((h: any) => ({ t: new Date(h.at).toISOString(), score: h.score })).sort((x: any, y: any) => x.t.localeCompare(y.t)),
    reset_at: reset.get(String(a._id))?.toISOString(),
  }));
}
export async function loadEvents(includeDemo: boolean) {
  const rows = await Incident.find(includeDemo ? {} : { isDemo: { $ne: true } }).select('createdAt severity location asset status').lean();
  return rows.map((r: any) => ({ t: new Date(r.createdAt).toISOString(), severity: r.severity as string, lat: r.location?.coordinates?.[1] as number | undefined, lng: r.location?.coordinates?.[0] as number | undefined, asset: r.asset ? String(r.asset) : undefined, status: r.status as string }));
}

export async function summarise(includeDemo: boolean) {
  const [series, events, demoAssets, demoIncidents] = await Promise.all([loadSeries(includeDemo), loadEvents(includeDemo), Asset.countDocuments({ isDemo: true }), Incident.countDocuments({ isDemo: true })]);
  const now = Date.now();
  const withScore = series.filter((s) => s.points.length > 0);
  const forecastable = series.filter((s) => { const p = s.points; return p.length >= 3 && (Date.parse(p[p.length - 1].t) - Date.parse(p[0].t)) / DAY >= 14; });
  const pairs = series.reduce((n, s) => n + Math.max(0, s.points.length - 1), 0);
  const pairAssets = series.filter((s) => s.points.length >= 2).length;
  const located = events.filter((e) => e.lat !== undefined);
  const evWin = events.filter((e) => now - Date.parse(e.t) <= 26 * 7 * DAY);
  const first = evWin.length ? Math.min(...evWin.map((e) => Date.parse(e.t))) : now;
  const byMonth: Record<string, number> = {}; for (const e of events) { const k = e.t.slice(0, 7); byMonth[k] = (byMonth[k] ?? 0) + 1; }
  const times = series.flatMap((s) => s.points.map((p) => Date.parse(p.t)));
  const need = (ok: boolean, reason: string) => (ok ? { ready: true } : { ready: false, reason });
  return {
    includeDemo, excludedDemo: includeDemo ? { assets: 0, incidents: 0 } : { assets: demoAssets, incidents: demoIncidents },
    assets: { total: series.length, withScore: withScore.length, forecastable: forecastable.length }, inspections: { total: times.length, from: times.length ? new Date(Math.min(...times)).toISOString() : null, to: times.length ? new Date(Math.max(...times)).toISOString() : null, trainingPairs: pairs, assetsWithPairs: pairAssets },
    incidents: { total: events.length, withLocation: located.length, byMonth },
    readiness: {
      healthForecast: need(forecastable.length > 0, 'No asset has ≥ 3 inspections spanning ≥ 14 days.'),
      incidentTrend: need(evWin.length >= 10 && (now - first) / DAY >= 56, `Need ≥ 10 incidents in the last 26 weeks covering ≥ 8 weeks; have ${evWin.length}.`),
      anomalies: need(withScore.length >= 20, `Need ≥ 20 assets with a health score; have ${withScore.length}.`),
      geoRisk: need(located.length >= 30, `Need ≥ 30 located incidents; have ${located.length}.`),
      modelTraining: need(pairs >= 60 && pairAssets >= 15, `Need ≥ 60 consecutive-inspection pairs from ≥ 15 assets; have ${pairs} from ${pairAssets}.`),
    },
  };
}
