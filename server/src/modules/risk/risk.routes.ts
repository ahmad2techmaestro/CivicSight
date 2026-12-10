import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { expensiveLimiter } from '../../middleware/rateLimit.js';
import { badRequest, notFound, HttpError } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';
import { audit } from '../../utils/audit.js';
import { Asset, ASSET_CATEGORIES } from '../../models/Asset.js';
import { MaintenanceTask } from '../../models/MaintenanceTask.js';
import { RiskPrediction } from '../../models/RiskPrediction.js';
import { CostAssumption } from '../../models/CostAssumption.js';
import { aiConfigured, analytics, riskStatus } from '../detections/aiClient.js';
import { buildFeatures, type Built } from './features.js';

export const riskRouter = Router();
riskRouter.use(authenticate, requirePermission('analytics:read'));
const DAY = 86_400_000;
const needAi = () => { if (!aiConfigured()) throw new HttpError(503, 'The analytics service is not configured (set AI_SERVICE_URL and AI_SERVICE_TOKEN)', 'AI_NOT_CONFIGURED'); };
export const horizonProb = (p90: number, h: number) => 1 - Math.pow(1 - Math.min(Math.max(p90, 0), 0.999), h / 90);
const DISCLOSURE = 'PROTOTYPE. These scores come from models trained on a SIMULATED city. They show how this asset compares under the simulator\'s rules, not a measured likelihood. They have not been validated on real outcomes.';
const idFilter = (q: any) => { const f: Record<string, unknown> = { isDemo: { $ne: true } }; if (q.includeDemo === 'true') delete f.isDemo; if (typeof q.category === 'string') { if (!(ASSET_CATEGORIES as readonly string[]).includes(q.category)) throw badRequest('Unknown category'); f.category = q.category; } if (typeof q.assetId === 'string') f._id = oid(q.assetId, 'assetId'); return f; };

async function trained() { needAi(); const s = await riskStatus(); return s; }
type Scored = { b: Built; s: any };
/** Scores assets with the current model and stores each score (once per asset, model version and day) so accuracy can be measured later. */
async function scoreAll(filter: Record<string, unknown>, limit: number, store = true): Promise<{ items: Scored[]; version: string; basis: string; deployed: string[] } | null> {
  const st: any = await trained(); if (st.status === 'no_model') return null;
  const built = await buildFeatures(filter, limit); const items: Scored[] = []; let version = st.version;
  for (let i = 0; i < built.length; i += 500) {
    const chunk = built.slice(i, i + 500); const r: any = await analytics('risk/score', { assets: chunk.map((c) => ({ ...c.feat })) }); version = r.version;
    chunk.forEach((b, j) => items.push({ b, s: r.items[j] }));
  }
  if (store && items.length) {
    const recent = new Set((await RiskPrediction.find({ asset: { $in: items.map((x) => x.b.asset._id) }, version, generatedAt: { $gte: new Date(Date.now() - DAY) } }).select('asset').lean()).map((x: any) => String(x.asset)));
    const rows = items.filter((x) => !recent.has(String(x.b.asset._id))).map(({ b, s }) => ({ asset: b.asset._id, version, basis: st.basis, healthAtPrediction: b.feat.health ?? undefined, coverage: s._meta.coverage, missingExternal: s._meta.missing_external,
      deterioration30d: s.deterioration_30d, flood30d: s.flood_30d, failure90d: s.failure_90d, maintenance90d: s.maintenance_90d, severityPHigh: s.severity?.p_high_or_worse }));
    if (rows.length) await RiskPrediction.insertMany(rows);
  }
  return { items, version, basis: st.basis, deployed: st.deployed ?? [] };
}
const view = ({ b, s }: Scored) => ({ asset: { id: String(b.asset._id), assetId: b.asset.assetId, name: b.asset.name, category: b.asset.category, critical: !!b.asset.critical, riskLevel: b.asset.riskLevel, healthScore: b.asset.healthScore ?? null },
  deterioration30d: s.deterioration_30d ?? null, flood30d: s.flood_30d ?? null, failure90d: s.failure_90d ?? null, maintenance90d: s.maintenance_90d ?? null, severity: s.severity ?? null,
  inputs: b.feat, coverage: s._meta.coverage, missingExternal: s._meta.missing_external });
const KEYS: Record<string, string> = { deterioration: 'deterioration30d', flood: 'flood30d', failure: 'failure90d', maintenance: 'maintenance90d', severity: 'severity' };
const rankOf = (v: any, key: string) => key === 'severity' ? (v.severity?.p_high_or_worse ?? -1) : (v[key]?.score ?? -1);

// ---- status & training ------------------------------------------------------------------------------------------------
riskRouter.get('/status', asyncHandler(async (_req, res) => {
  if (!aiConfigured()) return res.json({ status: 'not_configured', reason: 'The analytics service is not configured.' });
  let st: any; try { st = await riskStatus(); } catch { return res.json({ status: 'service_down', reason: 'The analytics service did not respond.' }); }
  const built = await buildFeatures({ isDemo: { $ne: true } }, 2000); const n = built.length;
  const cov: Record<string, number> = {}; for (const k of ['health', 'health_slope_30d', 'age_ratio', 'traffic_load', 'rain_30d_mm', 'heavy_rain_days_30d', 'drainage_health', 'days_since_repair']) cov[k] = built.filter((x) => (x.feat as any)[k] !== null).length;
  res.json({ ...st, disclosure: st.disclosure ?? 'No model trained yet.', realAssets: n, factorCoverage: cov, note: 'Factors that are not recorded are passed as missing and listed per asset; they are never filled with guesses.' });
}));
riskRouter.post('/train', requirePermission('predictions:run'), expensiveLimiter('risk-train', 6), validateBody(z.object({ n: z.number().int().min(300).max(20000).optional(), seed: z.number().int().min(0).optional(), fast: z.boolean().optional() })), asyncHandler(async (req, res) => {
  needAi(); const m: any = await analytics('risk/train', { n: req.body.n ?? 2000, seed: req.body.seed ?? 7, fast: req.body.fast ?? false });
  await audit(req, 'risk.train_prototype', { metadata: { version: m.version, basis: m.basis } }); res.status(201).json(m);
}));

// ---- per-asset scores -------------------------------------------------------------------------------------------------
riskRouter.get('/assets', asyncHandler(async (req, res) => {
  const key = KEYS[String(req.query.sort ?? 'deterioration')]; if (!key) throw badRequest('sort must be one of ' + Object.keys(KEYS).join(', '));
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
  const r = await scoreAll(idFilter(req.query), 500); if (!r) return res.json({ status: 'no_model', reason: 'Train the prototype model first.', items: [] });
  const items = r.items.map(view).sort((a, b) => rankOf(b, key) - rankOf(a, key)).slice(0, limit);
  res.json({ status: 'prototype', version: r.version, basis: r.basis, disclosure: DISCLOSURE, deployedTargets: r.deployed, total: r.items.length, items });
}));
riskRouter.get('/asset/:id', asyncHandler(async (req, res) => {
  const r = await scoreAll({ _id: oid(req.params.id) }, 1); if (!r) return res.json({ status: 'no_model', reason: 'Train the prototype model first.' });
  if (!r.items.length) throw notFound('Asset not found');
  const past = await RiskPrediction.find({ asset: oid(req.params.id) }).sort({ generatedAt: -1 }).limit(20).select('generatedAt version deterioration30d flood30d failure90d maintenance90d severityPHigh').lean();
  res.json({ status: 'prototype', version: r.version, basis: r.basis, disclosure: DISCLOSURE, ...view(r.items[0]), history: past });
}));

// ---- maintenance forecast ---------------------------------------------------------------------------------------------
riskRouter.get('/maintenance-forecast', asyncHandler(async (req, res) => {
  const r = await scoreAll(idFilter(req.query), 500); if (!r) return res.json({ status: 'no_model', reason: 'Train the prototype model first.', items: [] });
  if (!r.deployed.includes('maintenance_90d')) return res.json({ status: 'target_not_deployed', reason: 'The maintenance-need model did not beat the baseline on its held-out data, so it is not used. Retrain with more simulated rows or wait for recorded outcomes.', items: [] });
  const scheduled = new Set((await MaintenanceTask.find({ status: { $in: ['proposed', 'approved', 'in_progress'] } }).select('asset').lean()).map((t: any) => String(t.asset)));
  const windowOf = (p90: number) => (horizonProb(p90, 30) >= 0.5 ? 'within_30_days' : p90 >= 0.5 ? 'within_90_days' : horizonProb(p90, 180) >= 0.5 ? 'within_180_days' : 'no_near_term_need');
  let fc = new Map<string, any>();
  try { const series = r.items.filter((x) => (x.b.asset.healthHistory ?? []).length >= 3).map((x) => ({ id: String(x.b.asset._id), points: (x.b.asset.healthHistory ?? []).filter((h: any) => (h.source ?? 'inspection') === 'inspection').map((h: any) => ({ t: new Date(h.at).toISOString(), score: h.score })) }));
    if (series.length) fc = new Map(((await analytics('health-forecast', { assets: series, horizons: [90, 180], threshold: 40 })) as any).items.map((i: any) => [i.id, i])); } catch { /* trend crossing is optional context */ }
  const items = r.items.filter((x) => x.s.maintenance_90d).map((x) => { const p90 = x.s.maintenance_90d.score; const t = fc.get(String(x.b.asset._id))?.threshold_crossing;
    return { asset: view(x).asset, p30: Math.round(horizonProb(p90, 30) * 100) / 100, p90, p180: Math.round(horizonProb(p90, 180) * 100) / 100, window: windowOf(p90), alreadyScheduled: scheduled.has(String(x.b.asset._id)),
      trendCrossing: t?.status === 'projected' ? { thresholdScore: t.threshold, daysEstimate: t.days_estimate, note: 'linear trend projection of inspection scores' } : null, lastRepairDaysAgo: x.b.feat.days_since_repair, drivers: x.s.maintenance_90d.drivers };
  }).sort((a, b) => b.p90 - a.p90);
  const count: Record<string, number> = {}; for (const i of items) count[i.window] = (count[i.window] ?? 0) + 1;
  res.json({ status: 'prototype', version: r.version, disclosure: DISCLOSURE, method: 'The 90-day maintenance-need score from the prototype model; 30 and 180 day figures assume a constant hazard. The trend crossing is a separate, observed-data projection when one is significant.', summary: count, items });
}));

// ---- costs and budget -------------------------------------------------------------------------------------------------
const q = (a: number[], f: number) => { const s = [...a].sort((x, y) => x - y); const i = (s.length - 1) * f; const lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };
const MIN_RECORDED_COSTS = 5;
async function effectiveCosts() {
  const done: any[] = await MaintenanceTask.find({ status: 'completed', actualCost: { $gt: 0 } }).populate('asset', 'category').select('actualCost asset').lean();
  const rec = new Map<string, number[]>(); for (const t of done) { const c = t.asset?.category; if (c) (rec.get(c) ?? rec.set(c, []).get(c)!).push(t.actualCost); }
  const ass = new Map<string, any>((await CostAssumption.find().lean()).map((a: any) => [a.category, a]));
  const out: Record<string, any> = {};
  for (const c of ASSET_CATEGORIES) {
    const r = rec.get(c) ?? [];
    if (r.length >= MIN_RECORDED_COSTS) out[c] = { median: q(r, 0.5), p25: q(r, 0.25), p75: q(r, 0.75), source: `recorded cost of ${r.length} completed tasks`, recordedCount: r.length };
    else if (ass.get(c)) out[c] = { median: ass.get(c).median, p25: ass.get(c).p25, p75: ass.get(c).p75, source: 'operator assumption', note: ass.get(c).note, recordedCount: r.length };
    else out[c] = { median: null, source: 'none', recordedCount: r.length };
  }
  return out;
}
riskRouter.get('/costs', asyncHandler(async (_req, res) => res.json({ minRecordedForOverride: MIN_RECORDED_COSTS, costs: await effectiveCosts(), note: 'Recorded actual costs are used once a category has enough completed tasks; until then the operator assumption is used. Categories with neither are left out of the budget.' })));
riskRouter.put('/costs/:category', requirePermission('predictions:run'), validateBody(z.object({ median: z.number().min(1), p25: z.number().min(1).optional(), p75: z.number().min(1).optional(), note: z.string().max(300).optional() }).refine((b) => (b.p25 === undefined) === (b.p75 === undefined) && (b.p25 === undefined || (b.p25 <= b.median && b.median <= (b.p75 as number))), 'p25 ≤ median ≤ p75, given together')),
  asyncHandler(async (req, res) => { const c = String(req.params.category); if (!(ASSET_CATEGORIES as readonly string[]).includes(c)) throw badRequest('Unknown category');
    const doc = await CostAssumption.findOneAndUpdate({ category: c }, { ...req.body, setBy: req.user!.id }, { upsert: true, new: true }); await audit(req, 'risk.cost_assumption', { metadata: { category: c, median: req.body.median } }); res.json({ cost: doc }); }));
riskRouter.get('/budget', asyncHandler(async (req, res) => {
  const horizon = Math.min(730, Math.max(7, Number(req.query.horizon) || 90));
  const r = await scoreAll(idFilter(req.query), 500); if (!r) return res.json({ status: 'no_model', reason: 'Train the prototype model first.' });
  if (!r.deployed.includes('maintenance_90d')) return res.json({ status: 'target_not_deployed', reason: 'The maintenance-need model did not beat the baseline on its held-out data, so no budget is forecast from it.' });
  const costs = await effectiveCosts(); const priced = Object.fromEntries(Object.entries(costs).filter(([, v]: any) => v.median).map(([k, v]: any) => [k, { median: v.median, p25: v.p25, p75: v.p75, source: v.source }]));
  const open: any[] = await MaintenanceTask.find({ status: { $in: ['proposed', 'approved', 'in_progress'] } }).select('asset estimatedCost').lean(); const committed = new Map<string, number>(); for (const t of open) committed.set(String(t.asset), (committed.get(String(t.asset)) ?? 0) + (t.estimatedCost ?? 0));
  const b: any = await analytics('risk/budget', { horizon_days: horizon, costs: priced, items: r.items.map((x) => ({ id: String(x.b.asset._id), category: x.b.asset.category, p90: x.s.maintenance_90d?.score ?? null, committed_cost: committed.get(String(x.b.asset._id)) ?? null })) });
  res.json({ ...b, version: r.version, basis: r.basis, disclosure: DISCLOSURE, costBasis: Object.fromEntries(Object.entries(costs).map(([k, v]: any) => [k, v.source])), currencyNote: 'Amounts are in whatever currency your recorded costs use; none is assumed.' });
}));

// ---- repair priority (transparent, mixes observations and prototype predictions) -----------------------------------------
export const PRIORITY2 = { risk: { low: 0, moderate: 12, high: 24, critical: 36 } as Record<string, number>, healthMax: 20, openIncident: 4, critical: 10, trafficMax: 6, stalenessMax: 6, predictionCap: 24, deterioration: 0.10, failure: 0.08, flood: 0.05, severity: 6, alreadyScheduled: -20 };
export async function computePriorities(filter: Record<string, unknown>) {
  const W = PRIORITY2; const r = await scoreAll(filter, 500); if (!r) return null;
  const scheduled = new Set((await MaintenanceTask.find({ status: { $in: ['proposed', 'approved', 'in_progress'] } }).select('asset').lean()).map((t: any) => String(t.asset)));
  const items = r.items.map(({ b, s }) => {
    const c: { factor: string; points: number; kind: 'observation' | 'operator' | 'prediction' | 'policy'; detail: string }[] = []; const a = b.asset, f = b.feat;
    c.push({ factor: 'risk_level', points: W.risk[a.riskLevel] ?? 0, kind: 'observation', detail: `recorded risk level: ${a.riskLevel}` });
    if (f.health !== null) c.push({ factor: 'observed_health', points: Math.round(((100 - f.health) / 100) * W.healthMax * 10) / 10, kind: 'observation', detail: `latest inspection score ${f.health}` });
    if (b.extra.openIncidents) c.push({ factor: 'open_incident', points: W.openIncident * b.extra.worstOpen, kind: 'observation', detail: `${b.extra.openIncidents} open incident(s), worst severity ${b.extra.worstOpen}/4` });
    if (b.extra.critical) c.push({ factor: 'critical_asset', points: W.critical, kind: 'operator', detail: 'marked critical by an operator' });
    if (f.traffic_load !== null) c.push({ factor: 'traffic_exposure', points: Math.round(f.traffic_load * W.trafficMax * 10) / 10, kind: 'observation', detail: 'detector-counted vehicles near the asset (unreviewed counts)' });
    c.push({ factor: 'inspection_staleness', points: f.days_since_inspection === null ? W.stalenessMax : Math.round(Math.min(1, f.days_since_inspection / 365) * W.stalenessMax * 10) / 10, kind: 'observation', detail: f.days_since_inspection === null ? 'never inspected' : `${Math.round(f.days_since_inspection)} days since last inspection` });
    const pred: typeof c = [];
    if (s.deterioration_30d) pred.push({ factor: 'predicted_deterioration', points: s.deterioration_30d.index * W.deterioration, kind: 'prediction', detail: `prototype deterioration index ${s.deterioration_30d.index}/100` });
    if (s.failure_90d) pred.push({ factor: 'predicted_failure', points: s.failure_90d.index * W.failure, kind: 'prediction', detail: `prototype failure index ${s.failure_90d.index}/100` });
    if (s.flood_30d && ['road', 'drainage'].includes(a.category)) pred.push({ factor: 'predicted_flood', points: s.flood_30d.index * W.flood, kind: 'prediction', detail: `prototype flood index ${s.flood_30d.index}/100` });
    if (s.severity) pred.push({ factor: 'predicted_severity', points: s.severity.p_high_or_worse * W.severity, kind: 'prediction', detail: `prototype P(high or critical damage) ${Math.round(s.severity.p_high_or_worse * 100)}%` });
    let pp = pred.reduce((x, y) => x + y.points, 0); const k = pp > W.predictionCap ? W.predictionCap / pp : 1; for (const p of pred) { p.points = Math.round(p.points * k * 10) / 10; c.push(p); }
    if (scheduled.has(String(a._id))) c.push({ factor: 'already_scheduled', points: W.alreadyScheduled, kind: 'policy', detail: 'an open maintenance task exists' });
    const score = Math.max(0, Math.min(100, Math.round(c.reduce((x, y) => x + y.points, 0) * 10) / 10));
    return { asset: view({ b, s } as Scored).asset, priorityScore: score, predictionPoints: Math.round(pred.reduce((x, y) => x + y.points, 0) * 10) / 10, components: c, scheduled: scheduled.has(String(a._id)) };
  }).sort((x, y) => y.priorityScore - x.priorityScore);
  return { r, items };
}
riskRouter.get('/priorities', asyncHandler(async (req, res) => {
  const W = PRIORITY2; const p = await computePriorities(idFilter(req.query)); if (!p) return res.json({ status: 'no_model', reason: 'Train the prototype model first.', items: [] });
  const { r } = p; const items = p.items.slice(0, Math.min(200, Number(req.query.limit) || 50));
  res.json({ method: 'rule_based_weighted_sum', weights: W, version: r.version, items, disclosure: DISCLOSURE, caveat: `A ranking aid. Points are policy weights, not probabilities. Predictions are capped at ${W.predictionCap} of 100 points so the order is driven by recorded observations. A person decides what to repair.` });
}));

// ---- budget optimisation: which repairs a fixed budget should cover ------------------------------------------------------
/** 0/1 knapsack. Costs are rounded UP to a grid so the chosen set can never exceed the budget because of rounding. */
export function knapsack(items: { value: number; cost: number }[], budget: number, cells = 2000) {
  const unit = Math.max(1, budget / cells); const W = Math.floor(budget / unit); const w = items.map((i) => Math.ceil(i.cost / unit)); const n = items.length;
  const best = new Float64Array(W + 1); const keep = new Uint8Array(n * (W + 1));
  for (let i = 0; i < n; i++) for (let c = W; c >= w[i]; c--) { const v = best[c - w[i]] + items[i].value; if (v > best[c]) { best[c] = v; keep[i * (W + 1) + c] = 1; } }
  const chosen: number[] = []; let c = W; for (let i = n - 1; i >= 0; i--) if (keep[i * (W + 1) + c]) { chosen.push(i); c -= w[i]; }
  return { chosen: chosen.reverse(), value: best[W] };
}
const OPT_DISCLOSURE = 'This is a recommendation, not a decision. "Value" is the transparent repair-priority score (policy weights, with prototype predictions capped), not a measured benefit; unit costs are medians from your recorded or assumed costs, so real costs will differ. Nothing is scheduled until a person proposes and approves work orders.';
async function optimisePlan(filter: Record<string, unknown>, budget: number) {
  const p = await computePriorities(filter); if (!p) return { status: 'no_model' as const };
  const costs = await effectiveCosts(); const noCost: Record<string, number> = {}; const cand: any[] = []; let scheduled = 0;
  for (const i of p.items) { if (i.scheduled) { scheduled++; continue; } const c = costs[i.asset.category]; if (!c?.median) { noCost[i.asset.category] = (noCost[i.asset.category] ?? 0) + 1; continue; } cand.push({ ...i, cost: c.median, costHigh: c.p75 ?? c.median, costSource: c.source }); }
  const run = (b: number) => (cand.length ? knapsack(cand.map((x) => ({ value: x.priorityScore, cost: x.cost })), b) : { chosen: [] as number[], value: 0 });
  const k = run(budget); const sel = new Set(k.chosen); const picked = k.chosen.map((i) => cand[i]).sort((a, b) => b.priorityScore - a.priorityScore); let cum = 0;
  const selected = picked.map((x) => { cum += x.cost; return { assetId: x.asset.id, code: x.asset.assetId, name: x.asset.name, category: x.asset.category, priorityScore: x.priorityScore, cost: Math.round(x.cost), cumulative: Math.round(cum), costSource: x.costSource }; });
  const left = cand.filter((_, i) => !sel.has(i)).sort((a, b) => b.priorityScore - a.priorityScore).slice(0, 12).map((x) => ({ assetId: x.asset.id, code: x.asset.assetId, name: x.asset.name, category: x.asset.category, priorityScore: x.priorityScore, cost: Math.round(x.cost), reason: x.cost > budget - cum ? 'does not fit in the remaining budget' : 'lower value for its cost than the selected set' }));
  let gSpend = 0, gVal = 0; for (const x of [...cand].sort((a, b) => b.priorityScore - a.priorityScore)) if (gSpend + x.cost <= budget) { gSpend += x.cost; gVal += x.priorityScore; }
  const total = cand.reduce((n, x) => n + x.priorityScore, 0); const spend = picked.reduce((n, x) => n + x.cost, 0); const high = picked.reduce((n, x) => n + x.costHigh, 0);
  return { status: 'ok' as const, version: p.r.version, budget, selected, notSelected: left, totals: { spend: Math.round(spend), remaining: Math.round(budget - spend), selectedCount: picked.length, candidates: cand.length, valueCaptured: Math.round(k.value * 10) / 10, valueShare: total ? Math.round((k.value / total) * 1000) / 1000 : 0, spendIfUpperQuartile: Math.round(high), upperQuartileOverBudget: high > budget },
    versus: { method: 'simply fund the highest-scoring assets until the money runs out', spend: Math.round(gSpend), valueCaptured: Math.round(gVal * 10) / 10, gain: Math.round((k.value - gVal) * 10) / 10 }, sensitivity: [-0.1, 0.1].map((d) => ({ budget: Math.round(budget * (1 + d)), valueCaptured: Math.round(run(budget * (1 + d)).value * 10) / 10 })),
    excluded: { alreadyScheduled: scheduled, noCostBasis: noCost }, disclosure: OPT_DISCLOSURE };
}
const optSchema = z.object({ budget: z.number().positive().max(1e12), category: z.enum(ASSET_CATEGORIES).optional() });
riskRouter.post('/optimize', validateBody(optSchema), asyncHandler(async (req, res) => {
  const f: Record<string, unknown> = { isDemo: { $ne: true } }; if (req.body.category) f.category = req.body.category;
  const r = await optimisePlan(f, req.body.budget); if (r.status === 'no_model') return res.json({ status: 'no_model', reason: 'Train the prototype model first; the optimiser ranks with the repair-priority score.' });
  await audit(req, 'risk.optimize', { metadata: { budget: req.body.budget, selected: r.selected.length } }); res.json(r);
}));
/** Turns chosen assets into PROPOSED work orders. They still need normal maintenance approval. */
riskRouter.post('/optimize/propose', requirePermission('maintenance:write'), validateBody(z.object({ budget: z.number().positive().max(1e12), assetIds: z.array(z.string()).min(1).max(100) })), asyncHandler(async (req, res) => {
  const r = await optimisePlan({ isDemo: { $ne: true } }, req.body.budget); if (r.status !== 'ok') throw badRequest('Train the prototype model first');
  const allowed = new Map(r.selected.map((s) => [s.assetId, s])); const created: string[] = []; const skipped: { assetId: string; reason: string }[] = [];
  for (const id of req.body.assetIds) {
    const s = allowed.get(id); if (!s) { skipped.push({ assetId: id, reason: 'not in the recommended set for this budget' }); continue; }
    if (await MaintenanceTask.exists({ asset: id, status: { $in: ['proposed', 'approved', 'in_progress'] } })) { skipped.push({ assetId: id, reason: 'an open work order already exists' }); continue; }
    const t = await MaintenanceTask.create({ asset: id, title: `Budget-plan repair: ${s.name}`, description: `Proposed from the budget optimiser (budget ${req.body.budget}, repair-priority score ${s.priorityScore}, cost estimate ${s.cost} from ${s.costSource}). Needs inspection and approval before work starts.`, priority: s.priorityScore >= 60 ? 'high' : 'medium', status: 'proposed', estimatedCost: s.cost, createdBy: req.user!.id }); created.push(String(t._id));
  }
  await audit(req, 'risk.optimize.propose', { metadata: { created: created.length, skipped: skipped.length } }); res.status(201).json({ created, skipped, note: 'Created as "proposed". They still need maintenance approval.' });
}));

// ---- measured accuracy ------------------------------------------------------------------------------------------------
export function auc(pos: number[], neg: number[]): number { let w = 0; for (const p of pos) for (const n of neg) w += p > n ? 1 : p === n ? 0.5 : 0; return w / (pos.length * neg.length); }
riskRouter.get('/accuracy', asyncHandler(async (_req, res) => {
  const cutoff = new Date(Date.now() - 30 * DAY);
  const old: any[] = await RiskPrediction.find({ generatedAt: { $lte: cutoff }, healthAtPrediction: { $type: 'number' }, 'deterioration30d.score': { $type: 'number' } } as any).sort({ generatedAt: 1 }).limit(5000).lean();
  const seen = new Set<string>(); const first = old.filter((p) => { const k = `${p.asset}:${p.version}`; if (seen.has(k)) return false; seen.add(k); return true; });
  const assets = new Map<string, any>((await Asset.find({ _id: { $in: first.map((p) => p.asset) } }).select('healthHistory').lean() as any[]).map((a) => [String(a._id), a]));
  const rows: { p: number; y: number }[] = [];
  for (const p of first) { const hist = (assets.get(String(p.asset))?.healthHistory ?? []).filter((h: any) => (h.source ?? 'inspection') === 'inspection' && h.at); const t0 = +new Date(p.generatedAt);
    const next = hist.filter((h: any) => +new Date(h.at) >= t0 + 7 * DAY && +new Date(h.at) <= t0 + 60 * DAY).sort((a: any, b: any) => +new Date(a.at) - +new Date(b.at))[0];
    if (next) rows.push({ p: p.deterioration30d.score, y: p.healthAtPrediction - next.score >= 10 ? 1 : 0 }); }
  const pos = rows.filter((r) => r.y).map((r) => r.p), neg = rows.filter((r) => !r.y).map((r) => r.p);
  const base = {
    target: 'deterioration_30d', outcomeDefinition: 'The next inspection 7-60 days after the prediction scored at least 10 points lower than the health recorded at prediction time.',
    storedPredictions: await RiskPrediction.countDocuments(), matured: rows.length, positives: pos.length, negatives: neg.length, minimum: { matured: 30, eachClass: 5 },
  };
  if (rows.length < 30 || pos.length < 5 || neg.length < 5) return res.json({ ...base, status: 'insufficient_data', reason: `Need at least 30 predictions that now have a follow-up inspection, with at least 5 deteriorations and 5 non-deteriorations; have ${rows.length} (${pos.length} / ${neg.length}).` });
  const prev = pos.length / rows.length; const brier = rows.reduce((a, r) => a + (r.p - r.y) ** 2, 0) / rows.length; const bb = prev * (1 - prev);
  res.json({ ...base, status: 'measured', auc: Math.round(auc(pos, neg) * 1000) / 1000, brier: Math.round(brier * 1000) / 1000, baselineBrier: Math.round(bb * 1000) / 1000, note: 'Measured on real follow-up inspections of this deployment. Prototype scores are on the simulator\'s scale, so Brier may be poor even when the ranking (AUC) is useful.' });
}));
