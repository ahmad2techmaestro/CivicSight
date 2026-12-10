import { expensiveLimiter } from '../../middleware/rateLimit.js';
import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { Asset } from '../../models/Asset.js';
import { MaintenanceTask } from '../../models/MaintenanceTask.js';
import { ModelRun } from '../../models/ModelRun.js';
import { Prediction } from '../../models/Prediction.js';
import { notFound, conflict } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';
import { pageParams } from '../../utils/pagination.js';
import { audit } from '../../utils/audit.js';
import { aiConfigured, analytics, ping } from '../detections/aiClient.js';
import { loadEvents, loadSeries, summarise, type Series } from './dataset.js';

export const predictiveRouter = Router();
predictiveRouter.use(authenticate, requirePermission('analytics:read'));
const DAY = 86_400_000;
const demoFlag = (q: unknown) => q === 'true';
/** The model in use: the most recently promoted one. Rows created before promotion existed fall back to their creation time. */
const activeModel = () => ModelRun.findOne({ status: 'deployed' }).sort({ deployedAt: -1, createdAt: -1 }).lean() as Promise<any>;

predictiveRouter.get('/status', asyncHandler(async (_req, res) => {
  const [runs, active] = await Promise.all([ModelRun.countDocuments(), activeModel()]);
  res.json({ aiService: aiConfigured() ? await ping() : 'not_configured', trainedRuns: runs, activeModel: active ? { version: active.version, trainedAt: (active as any).createdAt, deployedAt: (active as any).deployedAt ?? (active as any).createdAt, metrics: active.metrics } : null,
    note: 'Predictions are projections from recorded data, stored separately from observations. Methods and data requirements are listed per feature.' });
}));
predictiveRouter.get('/dataset', asyncHandler(async (req, res) => res.json(await summarise(demoFlag(req.query.includeDemo)))));

const forecastBody = z.object({ assetId: z.string().optional(), includeDemo: z.boolean().optional(), horizons: z.array(z.number().int().min(1).max(365)).max(5).optional(), threshold: z.number().min(0).max(100).optional() });
async function runForecast(series: Series[], horizons: number[], threshold: number) {
  const usable = series.filter((s) => s.points.length > 0);
  if (!usable.length) return [];
  const r = await analytics('health-forecast', { assets: usable.map((s) => ({ id: s.id, category: s.category, points: s.points, reset_at: s.reset_at })), horizons, threshold });
  const by = new Map(series.map((s) => [s.id, s]));
  return (r.items as any[]).map((it) => ({ ...it, asset: { id: it.id, assetId: by.get(it.id)!.assetId, name: by.get(it.id)!.name, category: by.get(it.id)!.category } }));
}

// Generates and STORES forecasts (needs predictions:run). Insufficient-data results are returned but never stored.
predictiveRouter.post('/forecast', requirePermission('predictions:run'), expensiveLimiter('forecast', 30), validateBody(forecastBody), asyncHandler(async (req, res) => {
  const b = req.body; const horizons: number[] = b.horizons ?? [30, 90, 180];
  const series = await loadSeries(!!b.includeDemo, b.assetId ? oid(b.assetId, 'assetId') : undefined);
  if (b.assetId && !series.length) throw notFound('Asset not found');
  const items = await runForecast(series, horizons, b.threshold ?? 40);
  const model = await activeModel();
  let ml = new Map<string, any>();
  if (model?.version) {
    const ok = items.filter((i) => i.status === 'ok').map((i) => series.find((s) => s.id === i.id)!);
    if (ok.length) { try { const p = await analytics('next-score/predict', { assets: ok.map((s) => ({ id: s.id, category: s.category, points: s.points })), horizon_days: horizons[0], version: model.version }); ml = new Map((p.items as any[]).map((x) => [x.id, x])); } catch { /* model artifact missing: fall back to trend only */ } }
  }
  const docs: any[] = [];
  for (const it of items) {
    if (it.status !== 'ok') continue;
    const m = ml.get(it.id);
    for (const f of it.forecasts) docs.push({ asset: it.id, method: it.method, horizonDays: f.horizon_days, targetDate: new Date(f.target_date), predictedScore: f.predicted_score, interval80: f.interval_80, confidence: it.confidence,
      inputs: { nPoints: it.n_points, spanDays: it.span_days, lastObservedScore: it.last_observed.score, lastObservedAt: new Date(it.last_observed.at), usedReset: it.used_reset },
      mlEstimate: m && f.horizon_days === horizons[0] ? { predictedScore: m.predicted_next_score, interval80: m.interval_80, version: model!.version } : undefined, modelVersion: m && f.horizon_days === horizons[0] ? model!.version : undefined,
      includesDemoData: !!b.includeDemo, createdBy: req.user!.id });
  }
  if (docs.length) await Prediction.insertMany(docs);
  await audit(req, 'predictive.forecast', { resource: 'prediction', metadata: { assets: items.length, stored: docs.length } });
  res.status(201).json({ items: items.map((i) => ({ ...i, mlEstimate: ml.get(i.id) ?? null })), stored: docs.length, includesDemoData: !!b.includeDemo, label: 'PREDICTION — projected from recorded inspections, not an observation' });
}));

/** Prediction history with realised outcomes: when a later real inspection exists near the target date, the error is computed. */
async function withOutcomes(preds: any[]) {
  const due = preds.filter((p) => new Date(p.targetDate).getTime() < Date.now());
  const assets = due.length ? await Asset.find({ _id: { $in: [...new Set(due.map((p) => String(p.asset?._id ?? p.asset)))] } }).select('healthHistory').lean() : [];
  const hist = new Map(assets.map((a: any) => [String(a._id), (a.healthHistory ?? []).filter((h: any) => h.source !== 'predicted')]));
  return preds.map((p) => {
    const t = new Date(p.targetDate).getTime(); let outcome: any = t < Date.now() ? { status: 'no_observation_near_target' } : { status: 'pending' };
    if (t < Date.now()) {
      const near = (hist.get(String(p.asset?._id ?? p.asset)) ?? []).filter((h: any) => new Date(h.at).getTime() > new Date(p.generatedAt).getTime() && Math.abs(new Date(h.at).getTime() - t) <= 21 * DAY).sort((a: any, b: any) => Math.abs(new Date(a.at).getTime() - t) - Math.abs(new Date(b.at).getTime() - t))[0];
      if (near) outcome = { status: 'observed', actual: near.score, observedAt: near.at, error: Math.round((p.predictedScore - near.score) * 10) / 10, withinInterval: near.score >= p.interval80[0] && near.score <= p.interval80[1] };
    }
    return { ...p, outcome };
  });
}
predictiveRouter.get('/history', asyncHandler(async (req, res) => {
  const { page, limit, skip } = pageParams(req.query); const f: Record<string, unknown> = {};
  if (typeof req.query.assetId === 'string') f.asset = oid(req.query.assetId, 'assetId');
  const [rows, total] = await Promise.all([Prediction.find(f).sort({ generatedAt: -1 }).skip(skip).limit(limit).populate('asset', 'assetId name category').lean(), Prediction.countDocuments(f)]);
  res.json({ items: await withOutcomes(rows), total, page, limit });
}));
predictiveRouter.get('/accuracy', asyncHandler(async (_req, res) => {
  const rows = await withOutcomes(await Prediction.find({ targetDate: { $lt: new Date() } }).sort({ generatedAt: -1 }).limit(2000).lean());
  const obs = rows.filter((r) => r.outcome.status === 'observed');
  if (!obs.length) return res.json({ status: 'no_evaluated_predictions', evaluated: 0, due: rows.length, note: 'No stored prediction has a later real inspection near its target date yet, so no accuracy can be stated.' });
  const mae = obs.reduce((s, r) => s + Math.abs(r.outcome.error), 0) / obs.length;
  res.json({ status: 'ok', evaluated: obs.length, due: rows.length, mae: Math.round(mae * 10) / 10, intervalCoverage: Math.round((obs.filter((r) => r.outcome.withinInterval).length / obs.length) * 100) / 100, nominalCoverage: 0.8 });
}));

predictiveRouter.get('/trends', asyncHandler(async (req, res) => {
  const ev = await loadEvents(demoFlag(req.query.includeDemo));
  res.json({ ...(await analytics('incident-trend', { events: ev.map((e) => ({ t: e.t, severity: e.severity })), weeks: Math.min(104, Math.max(8, Number(req.query.weeks) || 26)) })), includesDemoData: demoFlag(req.query.includeDemo) });
}));
predictiveRouter.get('/geo-risk', asyncHandler(async (req, res) => {
  const ev = (await loadEvents(demoFlag(req.query.includeDemo))).filter((e) => e.lat !== undefined);
  res.json({ ...(await analytics('geo-risk', { events: ev.map((e) => ({ t: e.t, lat: e.lat, lng: e.lng, severity: e.severity })), cell_km: Math.min(20, Math.max(0.2, Number(req.query.cellKm) || 1)) })), includesDemoData: demoFlag(req.query.includeDemo) });
}));

async function anomalyInput(includeDemo: boolean) {
  const [series, events] = await Promise.all([loadSeries(includeDemo), loadEvents(includeDemo)]);
  const now = Date.now(); const open = new Map<string, { n90: number; crit: number }>();
  for (const e of events) { if (!e.asset) continue; const o = open.get(e.asset) ?? { n90: 0, crit: 0 }; if (now - Date.parse(e.t) <= 90 * DAY) o.n90++; if (e.severity === 'critical' && (e.status === 'open' || e.status === 'investigating')) o.crit++; open.set(e.asset, o); }
  return series.filter((s) => s.points.length > 0).map((s) => {
    const last = s.points[s.points.length - 1]; const old = [...s.points].reverse().find((p) => now - Date.parse(p.t) >= 90 * DAY);
    const o = open.get(s.id) ?? { n90: 0, crit: 0 };
    return { id: s.id, incidents_90d: o.n90, open_critical: o.crit, score_drop_90d: old ? Math.max(0, old.score - last.score) : 0, days_since_inspection: Math.round((now - Date.parse(last.t)) / DAY), latest_score: last.score, _s: s };
  });
}
predictiveRouter.get('/anomalies', asyncHandler(async (req, res) => {
  const rows = await anomalyInput(demoFlag(req.query.includeDemo));
  const r = await analytics('anomalies', { assets: rows.map(({ _s, ...x }) => x) });
  const by = new Map(rows.map((x) => [x.id, x._s]));
  res.json({ ...r, items: (r.items ?? []).map((i: any) => ({ ...i, asset: { id: i.id, assetId: by.get(i.id)?.assetId, name: by.get(i.id)?.name } })), includesDemoData: demoFlag(req.query.includeDemo) });
}));

// Rule-based and fully transparent: a ranking aid, not a probability and not a learned model.
export const PRIORITY_WEIGHTS = { risk: { low: 0, moderate: 15, high: 30, critical: 45 } as Record<string, number>, healthMax: 25, incident: { low: 2, medium: 5, high: 10, critical: 15 } as Record<string, number>, stalenessMax: 10, forecast90: 10, forecast180: 5, alreadyScheduled: -20 };
predictiveRouter.get('/priorities', asyncHandler(async (req, res) => {
  const inc = demoFlag(req.query.includeDemo); const W = PRIORITY_WEIGHTS; const now = Date.now();
  const [series, events, tasks] = await Promise.all([loadSeries(inc), loadEvents(inc), MaintenanceTask.find({ status: { $in: ['proposed', 'approved', 'in_progress'] } }).select('asset').lean()]);
  const scheduled = new Set(tasks.map((t: any) => String(t.asset)));
  const worst = new Map<string, string>(); const rank = ['low', 'medium', 'high', 'critical'];
  for (const e of events) if (e.asset && (e.status === 'open' || e.status === 'investigating') && rank.indexOf(e.severity) > rank.indexOf(worst.get(e.asset) ?? 'none')) worst.set(e.asset, e.severity);
  let fc = new Map<string, any>();
  if (aiConfigured()) { try { fc = new Map((await runForecast(series, [90, 180], 40)).map((i: any) => [i.id, i])); } catch { /* forecasts are optional context here */ } }
  const items = series.map((s) => {
    const c: { factor: string; points: number; detail: string }[] = [];
    c.push({ factor: 'risk_level', points: W.risk[s.riskLevel] ?? 0, detail: `recorded risk level: ${s.riskLevel}` });
    if (typeof s.healthScore === 'number') c.push({ factor: 'observed_health', points: Math.round(((100 - s.healthScore) / 100) * W.healthMax * 10) / 10, detail: `latest inspection score ${s.healthScore}` });
    const w = worst.get(s.id); if (w) c.push({ factor: 'open_incident', points: W.incident[w], detail: `worst open incident: ${w}` });
    const last = s.points[s.points.length - 1];
    if (last) c.push({ factor: 'inspection_staleness', points: Math.round(Math.min(1, (now - Date.parse(last.t)) / (365 * DAY)) * W.stalenessMax * 10) / 10, detail: `${Math.round((now - Date.parse(last.t)) / DAY)} days since last inspection` });
    else c.push({ factor: 'inspection_staleness', points: W.stalenessMax, detail: 'never inspected' });
    const t = fc.get(s.id)?.threshold_crossing; const d = t?.status === 'projected' ? t.days_estimate : t?.status === 'already_below' ? 0 : null;
    if (d !== null && d !== undefined) { if (d <= 90) c.push({ factor: 'projected_decline', points: W.forecast90, detail: `trend projects score < ${t.threshold} in ~${d} days (projection)` }); else if (d <= 180) c.push({ factor: 'projected_decline', points: W.forecast180, detail: `trend projects score < ${t.threshold} in ~${d} days (projection)` }); }
    if (scheduled.has(s.id)) c.push({ factor: 'already_scheduled', points: W.alreadyScheduled, detail: 'an open maintenance task exists' });
    const score = Math.max(0, Math.min(100, Math.round(c.reduce((a, x) => a + x.points, 0) * 10) / 10));
    return { asset: { id: s.id, assetId: s.assetId, name: s.name, category: s.category }, priorityScore: score, components: c, scheduled: scheduled.has(s.id) };
  }).sort((a, b) => b.priorityScore - a.priorityScore);
  res.json({ method: 'rule_based_weighted_sum', weights: W, items: items.slice(0, 50), forecastsUsed: fc.size > 0, includesDemoData: inc, caveat: 'A ranking aid. Points are policy weights, not probabilities; "projected_decline" is a projection, the rest are recorded observations. A person decides what gets maintained.' });
}));

predictiveRouter.post('/train', requirePermission('predictions:run'), expensiveLimiter('train', 10), validateBody(z.object({ includeDemo: z.boolean().optional() })), asyncHandler(async (req, res) => {
  if (await activeModel()) throw conflict('A model is already in use. Retrain through /predictive/retrain, which needs a manager to approve the new version.');
  const inc = !!req.body.includeDemo; const series = await loadSeries(inc);
  const r = await analytics('next-score/train', { assets: series.filter((s) => s.points.length > 0).map((s) => ({ id: s.id, category: s.category, points: s.points })) });
  const status = r.status === 'insufficient_data' ? 'insufficient_data' : r.deployed ? 'deployed' : 'rejected';
  const run = await ModelRun.create({ status, version: r.version, nPairs: r.n_pairs, nAssets: r.n_assets, metrics: r.metrics, interval80AbsError: r.interval_80_abs_error, decision: r.decision, reason: r.reason, cv: r.cv, deployRule: r.deploy_rule, includesDemoData: inc, trainedBy: req.user!.id, deployedAt: status === 'deployed' ? new Date() : undefined });
  await audit(req, 'predictive.train', { resource: 'model_run', resourceId: run.id, metadata: { status } });
  res.status(201).json({ run });
}));
predictiveRouter.get('/models', asyncHandler(async (_req, res) => res.json({ items: await ModelRun.find().sort({ createdAt: -1 }).limit(50).lean() })));

// ---- retraining from real inspection history -----------------------------------------------------------------------------------------
// A retrain never replaces the model by itself. It produces a CANDIDATE; a person with maintenance:approve promotes or declines it.
// Every drift judgement is made on inspections recorded after the active model was trained, which it has never seen.
const GROWTH_SHARE = 0.3, GROWTH_MIN = 20, DRIFT_FACTOR = 1.25, MIN_NEW_PAIRS = 10;
const pairsOf = (series: Series[]) => series.reduce((n, s) => n + Math.max(0, s.points.length - 1), 0);
const payload = (series: Series[]) => series.filter((s) => s.points.length > 0).map((s) => ({ id: s.id, category: s.category, points: s.points }));

predictiveRouter.get('/retrain/readiness', asyncHandler(async (req, res) => {
  const inc = demoFlag(req.query.includeDemo); const champ = await activeModel();
  if (!champ) return res.json({ status: 'no_model', reason: 'No model is in use yet. Train the first one from the Models panel.' });
  const series = await loadSeries(inc); const trainedAt = new Date(champ.createdAt); const after = trainedAt.getTime();
  const newPairs = series.reduce((n, s) => n + s.points.filter((p, i) => i > 0 && Date.parse(p.t) > after).length, 0);
  const newAssets = series.filter((s) => s.points.some((p, i) => i > 0 && Date.parse(p.t) > after)).length;
  const pending = await ModelRun.countDocuments({ status: 'candidate' });
  let forward: any = { status: 'unavailable', reason: 'Analytics service not configured.' };
  if (aiConfigured()) { try { forward = await analytics('next-score/evaluate', { assets: payload(series), version: champ.version, after: after / 1000 }); } catch (e) { forward = { status: 'unavailable', reason: (e as Error).message }; } }
  const cvMae = champ.metrics?.mae_model as number | undefined; const reasons: string[] = []; let action: 'retrain' | 'wait' | 'not_needed' = 'not_needed';
  if (forward.status === 'ok') {
    const m = forward.metrics; const best = Math.min(m.mae_baseline_last_value, m.mae_baseline_trend);
    if (m.mae_model > best) { action = 'retrain'; reasons.push(`On ${forward.n_pairs} unseen inspections the model's error (${m.mae_model}) is worse than the best simple baseline (${best}).`); }
    if (cvMae && m.mae_model > DRIFT_FACTOR * cvMae) { action = 'retrain'; reasons.push(`Error on unseen inspections (${m.mae_model}) is more than ${Math.round((DRIFT_FACTOR - 1) * 100)}% above its cross-validated error (${cvMae}).`); }
  }
  if (newPairs >= Math.max(GROWTH_MIN, GROWTH_SHARE * (champ.nPairs ?? 0))) { action = 'retrain'; reasons.push(`${newPairs} new inspection pairs since training, against ${champ.nPairs} used then.`); }
  if (action === 'not_needed' && newPairs < MIN_NEW_PAIRS) { action = 'wait'; reasons.push(`Only ${newPairs} new inspection pairs since training; too few to learn from or to judge drift.`); }
  if (action === 'not_needed') reasons.push('No trigger fired: the model holds up on unseen inspections and the data has not grown much.');
  res.json({ status: 'ok', champion: { version: champ.version, trainedAt, deployedAt: champ.deployedAt ?? champ.createdAt, nPairs: champ.nPairs, cvMae: cvMae ?? null, includesDemoData: !!champ.includesDemoData },
    since: { newPairs, newAssets, totalPairsNow: pairsOf(series) }, forwardCheck: forward, pendingCandidates: pending,
    recommendation: { action, reasons, rule: `Rule-based triggers, not a prediction: retrain if the model loses to a simple baseline or its error exceeds ${DRIFT_FACTOR}x its cross-validated error on unseen inspections, or if new pairs reach ${Math.round(GROWTH_SHARE * 100)}% of the training set (min ${GROWTH_MIN}).` },
    includesDemoData: inc });
}));

predictiveRouter.post('/retrain', requirePermission('predictions:run'), expensiveLimiter('retrain', 10), validateBody(z.object({ includeDemo: z.boolean().optional() })), asyncHandler(async (req, res) => {
  const inc = !!req.body.includeDemo; const champ = await activeModel(); const series = await loadSeries(inc);
  const r = await analytics('next-score/train', { assets: payload(series) });
  if (r.status === 'insufficient_data') { const run = await ModelRun.create({ status: 'insufficient_data', nPairs: r.n_pairs, nAssets: r.n_assets, reason: r.reason, includesDemoData: inc, trainedBy: req.user!.id, retrainOf: champ?.version }); await audit(req, 'predictive.retrain', { resource: 'model_run', resourceId: run.id, metadata: { status: 'insufficient_data' } }); return res.status(201).json({ run }); }
  if (champ && r.version === champ.version) return res.json({ status: 'no_change', reason: 'The training data is identical to what the active model was trained on, so retraining would give the same model.', version: r.version });
  const dup = r.version ? await ModelRun.findOne({ version: r.version, status: 'candidate' }).lean() : null;
  if (dup) return res.json({ status: 'already_pending', run: dup, reason: 'This exact version is already waiting for a decision.' });
  const status = r.deployed ? 'candidate' : 'rejected';
  const run = await ModelRun.create({ status, version: r.version, nPairs: r.n_pairs, nAssets: r.n_assets, metrics: r.metrics, interval80AbsError: r.interval_80_abs_error, decision: r.decision, reason: r.reason, cv: r.cv, deployRule: r.deploy_rule, includesDemoData: inc, trainedBy: req.user!.id, retrainOf: champ?.version });
  await audit(req, 'predictive.retrain', { resource: 'model_run', resourceId: run.id, metadata: { status, version: r.version } });
  const comparison = champ?.metrics ? { champion: { version: champ.version, ...champ.metrics, nPairs: champ.nPairs }, challenger: { version: r.version, ...r.metrics, nPairs: r.n_pairs },
    caveat: 'Both sets of figures are cross-validated errors on different amounts of data, so they are indicative, not a head-to-head test. The forward check on unseen inspections is the fair measure of the active model.' } : null;
  res.status(201).json({ run, comparison, next: status === 'candidate' ? 'A manager must promote this candidate before it is used.' : 'This version did not beat the simple baselines, so it was not saved and cannot be promoted.' });
}));

const decide = z.object({ note: z.string().trim().min(10).max(500) });
predictiveRouter.post('/retrain/:id/promote', requirePermission('maintenance:approve'), validateBody(decide), asyncHandler(async (req, res) => {
  const run: any = await ModelRun.findById(oid(String(req.params.id))); if (!run) throw notFound('Model run');
  if (!['candidate', 'superseded'].includes(run.status)) throw conflict(`A ${run.status.replace('_', ' ')} run cannot be promoted.`);
  if (aiConfigured()) await analytics('next-score/evaluate', { assets: [], version: run.version, after: 0 });   // 404s if the artifact is gone, so a dead version is never promoted
  const rollback = run.status === 'superseded'; const prev = await activeModel();
  if (prev && String(prev._id) !== String(run._id)) await ModelRun.updateOne({ _id: prev._id }, { status: 'superseded', supersededAt: new Date() });
  run.status = 'deployed'; run.deployedAt = new Date(); run.promotedBy = req.user!.id; run.decisionNote = req.body.note; run.retrainOf = run.retrainOf ?? prev?.version; await run.save();
  await audit(req, rollback ? 'predictive.rollback' : 'predictive.promote', { resource: 'model_run', resourceId: run.id, metadata: { version: run.version, replaced: prev?.version ?? null } });
  res.json({ run, replaced: prev?.version ?? null, action: rollback ? 'rolled_back' : 'promoted' });
}));
predictiveRouter.post('/retrain/:id/decline', requirePermission('maintenance:approve'), validateBody(decide), asyncHandler(async (req, res) => {
  const run: any = await ModelRun.findById(oid(String(req.params.id))); if (!run) throw notFound('Model run');
  if (run.status !== 'candidate') throw conflict('Only a candidate can be declined.');
  run.status = 'declined'; run.decidedBy = req.user!.id; run.decisionNote = req.body.note; await run.save();
  await audit(req, 'predictive.decline', { resource: 'model_run', resourceId: run.id, metadata: { version: run.version } });
  res.json({ run });
}));
