import { randomUUID } from 'node:crypto';
import { can } from '../../config/roles.js';
import type { Permission } from '../../config/roles.js';
import { Asset } from '../../models/Asset.js';
import { Detection } from '../../models/Detection.js';
import { Evidence } from '../../models/Evidence.js';
import { Incident } from '../../models/Incident.js';
import { MaintenanceTask } from '../../models/MaintenanceTask.js';
import { HttpError } from '../../utils/errors.js';
import { aiConfigured, analytics, riskStatus } from '../detections/aiClient.js';
import { buildFeatures } from '../risk/features.js';
import { collect, HEAVY_RAIN_24H_MM } from '../evidence/evidence.routes.js';
import { search } from '../knowledge/search.js';
import { loadSeries } from '../predictive/dataset.js';
import { haversineM, nearbyEntities } from './tools.js';
import type { AgentOut, Ctx } from './types.js';

const DAY = 86_400_000;
const need = (ctx: Ctx, perm: Permission, what: string) => { if (!can(ctx.role as any, perm)) throw new Skip(`Requester's role lacks "${perm}", so ${what} was not consulted.`); };
export class Skip extends Error {}
const loadAsset = async (ctx: Ctx) => { const a: any = await Asset.findById(ctx.assetId).lean(); if (!a) throw new HttpError(404, 'Asset not found', 'NOT_FOUND'); return a; };
const ref = (type: any, id: unknown, label?: string) => ({ type, id: String(id), label });
const d0 = (d: Date) => new Date(d).toISOString().slice(0, 10);

/** 2. Infrastructure Analysis Agent — what the records say about this asset. */
export async function analysis(ctx: Ctx): Promise<AgentOut> {
  need(ctx, 'incidents:read', 'incident history');
  const a = await loadAsset(ctx);
  const [incs, tasks]: any[] = await Promise.all([Incident.find({ asset: a._id }).sort({ createdAt: 1 }).lean(), MaintenanceTask.find({ asset: a._id }).sort({ createdAt: 1 }).lean()]);
  const now = Date.now(); const out: AgentOut = { summary: '', findings: [], gaps: [] };
  out.findings!.push({ cls: 'historical_observation', text: `${a.name} (${a.assetId}, ${a.category}) is recorded with risk level "${a.riskLevel}"${typeof a.healthScore === 'number' ? ` and a latest inspection score of ${a.healthScore}/100` : ' and no inspection score'}.`, support: [ref('asset', a._id, a.assetId)] });
  if (!incs.length) out.gaps!.push('No incidents are recorded against this asset, so there is no damage history to analyse.');
  else {
    const last12 = incs.filter((i: any) => now - +new Date(i.createdAt) <= 365 * DAY);
    const bySev = incs.reduce((m: any, i: any) => ({ ...m, [i.severity]: (m[i.severity] ?? 0) + 1 }), {});
    out.findings!.push({ cls: 'historical_observation', text: `${incs.length} incident(s) recorded since ${d0(incs[0].createdAt)} (${last12.length} in the last 12 months); by severity: ${Object.entries(bySev).map(([k, v]) => `${v} ${k}`).join(', ')}.`, support: incs.slice(-5).map((i: any) => ref('incident', i._id, i.title)) });
    if (incs.length >= 3) { const gaps = incs.slice(1).map((i: any, k: number) => (+new Date(i.createdAt) - +new Date(incs[k].createdAt)) / DAY); const mean = gaps.reduce((s: number, g: number) => s + g, 0) / gaps.length;
      out.findings!.push({ cls: 'historical_observation', text: `Incidents recur on average every ${Math.round(mean)} days (shortest gap ${Math.round(Math.min(...gaps))}, longest ${Math.round(Math.max(...gaps))}).`, support: incs.map((i: any) => ref('incident', i._id)).slice(0, 8) }); }
  }
  const done = tasks.filter((t: any) => t.status === 'completed' && t.completedAt);
  for (const t of done) {
    const after = incs.filter((i: any) => +new Date(i.createdAt) > +new Date(t.completedAt) && +new Date(i.createdAt) - +new Date(t.completedAt) <= 90 * DAY);
    if (after.length) out.findings!.push({ cls: 'historical_observation', text: `${after.length} incident(s) were recorded within 90 days after maintenance "${t.title}" was completed on ${d0(t.completedAt)}.`, support: [ref('maintenance', t._id, t.title), ...after.map((i: any) => ref('incident', i._id, i.title))] });
  }
  const recurring = out.findings!.filter((f) => f.text.includes('after maintenance'));
  if (recurring.length) out.gaps!.push('Maintenance records do not say what work was done; whether repairs addressed root causes cannot be determined from the data.');
  if (!done.length && incs.length) out.gaps!.push('No completed maintenance is recorded for this asset, so recurrence after repair cannot be assessed.');
  const open = tasks.filter((t: any) => ['proposed', 'approved', 'in_progress'].includes(t.status));
  if (open.length) out.findings!.push({ cls: 'historical_observation', text: `${open.length} maintenance task(s) are already open for this asset (${open.map((t: any) => t.status).join(', ')}).`, support: open.map((t: any) => ref('maintenance', t._id, t.title)) });
  out.summary = `${incs.length} incidents, ${tasks.length} maintenance tasks reviewed`;
  return out;
}

/** 1. Infrastructure Detection Agent — retrieve analysed media tied to the asset and what humans confirmed in it. */
export async function detection(ctx: Ctx): Promise<AgentOut> {
  need(ctx, 'incidents:read', 'analysed media');
  const a = await loadAsset(ctx); const [lng, lat] = a.location?.coordinates ?? [];
  const all: any[] = await Detection.find({ status: 'completed', $or: [{ asset: a._id }, { 'gps.latitude': { $exists: true } }] }).sort({ createdAt: -1 }).limit(200).lean();
  const mine = all.filter((d) => String(d.asset) === String(a._id) || (d.gps?.latitude !== undefined && lng !== undefined && haversineM([lng, lat], [d.gps.longitude, d.gps.latitude]) <= 150));
  const out: AgentOut = { summary: `${mine.length} analysed upload(s) linked`, findings: [], gaps: [] };
  if (!mine.length) { out.gaps!.push('No analysed images or videos are linked to this asset (or located within 150 m of it).'); return out; }
  const counts: Record<string, number> = {}; let pending = 0;
  for (const d of mine) for (const x of d.detections ?? []) { if (x.review === 'confirmed') counts[x.label] = (counts[x.label] ?? 0) + 1; else if (x.review === 'pending') pending++; }
  const refs = mine.slice(0, 5).map((d) => ref('detection', d._id, d.originalName));
  if (Object.keys(counts).length) out.findings!.push({ cls: 'verified_fact', text: `Reviewers confirmed damage in analysed images: ${Object.entries(counts).map(([k, v]) => `${v}× ${k}`).join(', ')}.`, support: refs });
  if (pending) out.findings!.push({ cls: 'model_prediction', text: `${pending} further model detection(s) in linked images have not been reviewed by a person and are not counted as facts.`, support: refs });
  if (!Object.keys(counts).length && !pending) out.gaps!.push('Linked media exist but contain no detections.');
  return out;
}

/** 3. Geospatial Intelligence Agent — what is around the asset. */
export async function geospatial(ctx: Ctx): Promise<AgentOut> {
  need(ctx, 'assets:read', 'nearby assets');
  const a = await loadAsset(ctx); const [lng, lat] = a.location?.coordinates ?? [];
  if (lng === undefined) return { summary: 'asset has no location', gaps: ['The asset has no coordinates, so no spatial analysis was possible.'] };
  const n = await nearbyEntities(lng, lat, 300, String(a._id), !!a.isDemo);
  const out: AgentOut = { summary: `${n.assets.length} assets, ${n.incidents.length} incidents within 300 m (${n.source})`, findings: [], gaps: [] };
  const drains = n.assets.filter((x) => x.category === 'drainage');
  if (!drains.length) out.gaps!.push('No drainage asset is recorded within 300 m, so drainage cannot be assessed from asset data (it may simply not be mapped).');
  const own: any[] = await Incident.find({ asset: a._id }).select('_id').lean(); const ownCount = own.length;
  for (const dr of drains.slice(0, 3)) {
    const t = `Drainage asset "${dr.name}" (${dr.assetId}) lies ${dr.distanceMeters} m away${typeof dr.healthScore === 'number' ? `, last inspection score ${dr.healthScore}/100` : ', with no inspection score'}, risk "${dr.riskLevel}".`;
    out.findings!.push({ cls: 'historical_observation', text: t, support: [ref('asset', dr.id, dr.assetId)] });
    const weak = (typeof dr.healthScore === 'number' && dr.healthScore < 50) || dr.riskLevel === 'high' || dr.riskLevel === 'critical';
    if (weak && ownCount >= 2) out.proposals = out.proposals ?? [];
  }
  const near = n.incidents.slice(0, 8);
  if (near.length) out.findings!.push({ cls: 'historical_observation', text: `${n.incidents.length} other incident(s) are recorded within 300 m (nearest ${n.incidents[0].distanceMeters} m), ${n.incidents.filter((i) => i.status === 'open' || i.status === 'investigating').length} still open.`, support: near.map((i) => ref('incident', i.id, i.title)) });
  return out;
}

/** 6. Traffic Intelligence Agent — only what analysed media recorded. */
export async function traffic(ctx: Ctx): Promise<AgentOut> {
  need(ctx, 'incidents:read', 'traffic observations');
  const a = await loadAsset(ctx); const [lng, lat] = a.location?.coordinates ?? [];
  const ds: any[] = await Detection.find({ status: 'completed', traffic: { $exists: true, $ne: null } }).sort({ createdAt: -1 }).limit(100).lean();
  const mine = ds.filter((d) => String(d.asset) === String(a._id) || (d.gps?.latitude !== undefined && lng !== undefined && haversineM([lng, lat], [d.gps.longitude, d.gps.latitude]) <= 150));
  const vids: any[] = await Detection.find({ status: 'completed', kind: 'video', asset: a._id }).limit(20).lean();
  const peak = Math.max(0, ...mine.map((d) => d.traffic?.vehicle_count ?? 0), ...vids.map((d) => d.summary?.peak_vehicle_count_in_a_frame ?? 0));
  if (!mine.length && !vids.length) return { summary: 'no traffic data', gaps: ['No traffic observations exist for this asset: no analysed media with vehicle counts. Traffic load cannot be assessed.'] };
  return { summary: `${mine.length + vids.length} media with vehicle counts`, findings: [{ cls: 'model_prediction', text: `Detector-counted vehicles reached ${peak} in a single analysed frame/image. These are unreviewed model counts from sampled frames, not a traffic survey.`, support: [...mine, ...vids].slice(0, 5).map((d) => ref('detection', d._id, d.originalName)) }], gaps: ['Axle loads, vehicle classes and traffic volumes over time are not available.'] };
}

/** 5. Evidence Research Agent — linked evidence, optional (explicitly allowed) weather fetch, and guideline passages from the knowledge base. */
export async function evidenceResearch(ctx: Ctx): Promise<AgentOut> {
  need(ctx, 'incidents:read', 'evidence');
  const a = await loadAsset(ctx); const out: AgentOut = { summary: '', findings: [], gaps: [], references: [] };
  const incs: any[] = await Incident.find({ asset: a._id }).sort({ createdAt: -1 }).limit(30).lean();
  let ev: any[] = await Evidence.find({ $or: [{ asset: a._id }, { incident: { $in: incs.map((i) => i._id) } }], verification: { $ne: 'rejected' } }).lean();
  if (ctx.options.allowExternalFetch && incs.length) {
    const withWx = new Set(ev.filter((e) => e.kind === 'weather' && e.incident).map((e) => String(e.incident)));
    const target = incs.find((i) => !withWx.has(String(i._id)) && i.location?.coordinates?.length === 2);
    if (target) {
      try { need(ctx, 'evidence:write', 'external weather fetch'); const days = Math.min(92, Math.ceil((Date.now() - +new Date(target.createdAt)) / DAY) + 1);
        const r = await collect('open_meteo_weather', { lat: target.location.coordinates[1], lng: target.location.coordinates[0], days, at: new Date(target.createdAt) }, { incident: target }, ctx.userId);
        ev = [...ev, r.evidence]; out.findings!.push({ cls: 'historical_observation', text: `Weather history for incident "${target.title}" was fetched from Open-Meteo at the requester's explicit request.`, support: [ref('evidence', (r.evidence as any)._id)] });
      } catch (e) { out.gaps!.push(`External weather fetch was requested but failed: ${(e as Error).message}`); }
    }
  } else if (incs.length && !ev.some((e) => e.kind === 'weather')) out.gaps!.push('No weather evidence is linked to this asset or its incidents. Rainfall as a factor cannot be assessed (external fetching was not enabled for this run).');
  const wx = ev.filter((e) => e.kind === 'weather' && e.stats?.rain_24h_before_mm !== undefined && e.incident);
  if (wx.length) {
    const heavy = wx.filter((e) => e.stats.rain_24h_before_mm >= HEAVY_RAIN_24H_MM); const verified = wx.every((e) => e.verification === 'verified');
    out.findings!.push({ cls: verified ? 'verified_fact' : 'historical_observation', text: `${heavy.length} of ${wx.length} incident(s) with linked weather evidence followed ≥ ${HEAVY_RAIN_24H_MM} mm of rain in the preceding 24 h${verified ? ' (all evidence human-verified)' : ' (evidence not all verified)'}; the others had less.`, support: wx.map((e) => ref('evidence', e._id, e.title)) });
    if (wx.length < incs.length) out.gaps!.push(`Weather evidence covers ${wx.length} of ${incs.length} incidents, so rainfall association is partial.`);
  }
  const other = ev.filter((e) => e.kind !== 'weather');
  if (other.length) out.findings!.push({ cls: other.every((e) => e.verification === 'verified') ? 'verified_fact' : 'historical_observation', text: `${other.length} other evidence record(s) are linked (${[...new Set(other.map((e) => e.kind))].join(', ')}).`, support: other.slice(0, 5).map((e) => ref('evidence', e._id, e.title)) });
  try {
    const q = `${a.category} ${incs.slice(0, 5).map((i) => i.title).join(' ')} drainage water damage repair maintenance`;
    const r = await search(q, 3);
    for (const h of r.hits) out.references!.push({ citation: h.citation, text: h.chunk.text.slice(0, 600), docId: h.doc.id, sourceUrl: h.doc.sourceUrl, licence: h.doc.licence });
    if (!r.hits.length) out.gaps!.push(r.corpusChunks ? 'No passage in the knowledge base matched this asset type and damage pattern.' : 'The knowledge base is empty, so no guideline passages could be cited.');
  } catch { out.gaps!.push('Knowledge base search failed.'); }
  out.summary = `${ev.length} evidence record(s), ${out.references!.length} reference passage(s)`;
  return out;
}

/** 4. Predictive Intelligence Agent — forecasts are labelled predictions. */
export async function predictive(ctx: Ctx): Promise<AgentOut> {
  need(ctx, 'analytics:read', 'predictive analytics');
  if (!aiConfigured()) return { summary: 'analytics service not configured', gaps: ['The analytics service is not configured, so no health forecast was produced.'] };
  const a = await loadAsset(ctx); const series = (await loadSeries(!!a.isDemo, ctx.assetId))[0];
  if (!series || series.points.length === 0) return { summary: 'no inspection history', gaps: ['No inspection scores are recorded, so no forecast is possible.'] };
  const r = await analytics('health-forecast', { assets: [{ id: series.id, category: series.category, points: series.points, reset_at: series.reset_at }], horizons: [30, 90, 180], threshold: 40 });
  const f = r.items?.[0];
  if (!f || f.status !== 'ok') return { summary: 'insufficient data', gaps: [`No forecast: ${f?.reason ?? 'insufficient data'}`] };
  const h = f.forecasts.find((x: any) => x.horizon_days === 90); const tc = f.threshold_crossing;
  const fs = [{ cls: 'model_prediction' as const, text: `PREDICTION (${f.method}, confidence ${f.confidence.level}): score projected at ${h.predicted_score} in 90 days (80% range ${h.interval_80.join('–')}); trend ${f.slope_per_30d} points per 30 days from ${f.n_points} inspections.${tc.status === 'projected' && tc.days_estimate <= 730 ? ` Trend would cross ${tc.threshold} in about ${tc.days_estimate} days.` : ''}`, support: [ref('forecast', ctx.assetId)] }];
  return { summary: `forecast from ${f.n_points} inspections`, findings: fs, gaps: ['Forecast assumes no repair or change in conditions.'] };
}

/** Risk Analysis Agent — scores the asset with the PROTOTYPE risk model (trained on a simulated city). Reports what the model says and what it could not see. */
export async function riskAnalysis(ctx: Ctx): Promise<AgentOut> {
  need(ctx, 'analytics:read', 'risk analytics');
  if (!aiConfigured()) return { summary: 'analytics service not configured', gaps: ['The analytics service is not configured, so no risk score was produced.'] };
  const st: any = await riskStatus();
  if (st.status === 'no_model') return { summary: 'risk model not trained', gaps: ['The prototype risk model has not been trained, so no risk score was produced. Train it on the Predictive page.'] };
  const built = (await buildFeatures({ _id: ctx.assetId }, 1))[0]; if (!built) throw new HttpError(404, 'Asset not found', 'NOT_FOUND');
  const r: any = await analytics('risk/score', { assets: [{ ...built.feat }] }); const s = r.items?.[0]; if (!s) return { summary: 'no score', gaps: ['The risk service returned no score.'] };
  const T = (k: string, label: string) => { const t = s[k]; if (!t) return null; const dr = (t.drivers ?? []).filter((d: any) => Math.abs(d.effect) >= 0.01).slice(0, 2).map((d: any) => `${d.factor} (${d.effect > 0 ? 'raises' : 'lowers'})`).join(', '); return `${label} index ${t.index}/100 (${t.band})${dr ? `; main factors: ${dr}` : ''}`; };
  const parts = [T('deterioration_30d', 'deterioration 30 d'), T('failure_90d', 'failure 90 d'), T('flood_30d', 'flood 30 d')].filter(Boolean);
  const sev = s.severity ? `damage severity: P(high or worse) ${Math.round(s.severity.p_high_or_worse * 100)} % on the prototype scale` : null;
  const missing: string[] = s._meta?.missing_external ?? [];
  const out: AgentOut = { summary: `${parts.length} prototype risk index(es)`, findings: [], gaps: [] };
  if (parts.length || sev) out.findings!.push({ cls: 'model_prediction', text: `PROTOTYPE RISK (model ${r.version}, trained on simulated data, not validated on real outcomes): ${[...parts, sev].filter(Boolean).join('; ')}. Indices are a ranking scale, not probabilities.`, support: [{ type: 'forecast', id: String(ctx.assetId), label: 'risk model score' }] });
  if (missing.length) out.gaps!.push(`Risk inputs not recorded for this asset and left as missing (not guessed): ${missing.join(', ')}.`);
  out.gaps!.push('Risk indices come from a simulated-data prototype; treat them as a prioritisation aid only.');
  return out;
}

/** Supervisor-side synthesis: probable explanations are only emitted when specific supporting findings exist. */
export function deriveFactors(ctx: Ctx): AgentOut {
  const F = ctx.findings; const out: AgentOut = { summary: '', findings: [] };
  const by = (pred: (f: any) => boolean) => F.filter(pred);
  const reps = by((f) => f.text.includes('were recorded within 90 days after maintenance'));
  if (reps.length) out.findings!.push({ cls: 'probable_explanation', text: 'Damage returned shortly after a completed repair, so the repair may not have addressed the underlying cause (or the cause persists). The records alone cannot show which.', support: reps.map((f) => ({ type: 'finding' as const, id: f.id })) });
  const rain = by((f) => /preceding 24 h/.test(f.text)); const heavy = rain.find((f) => !/^0 of/.test(f.text.replace(/^(\d+) of.*/, '$1 of')) && /^[1-9]/.test(f.text));
  if (heavy) out.findings!.push({ cls: 'probable_explanation', text: 'Heavy rainfall preceded some of the incidents, so water is a probable contributing factor. Association in time does not prove cause.', support: [{ type: 'finding', id: heavy.id }] });
  else if (!rain.length && F.some((f) => f.text.includes('incident(s) recorded since'))) out.findings!.push({ cls: 'unverified_hypothesis', text: 'Rainfall or surface water may contribute to the repeated damage, but no weather evidence is linked, so this is untested.', support: [] });
  const weakDrain = by((f) => f.text.startsWith('Drainage asset') && (/score ([0-9]|[1-4][0-9])\/100/.test(f.text) || /risk "(high|critical)"/.test(f.text)));
  const many = F.find((f) => /incident\(s\) recorded since/.test(f.text));
  if (weakDrain.length && many) out.findings!.push({ cls: 'probable_explanation', text: `A nearby drainage asset is in poor recorded condition (${weakDrain[0].text.match(/"([^"]+)"/)?.[1] ?? 'see finding'}), which is consistent with water not draining away. Proximity is the only link shown.`, support: [...weakDrain.map((f) => ({ type: 'finding' as const, id: f.id })), { type: 'finding', id: many.id }] });
  else if (F.some((f) => f.text.includes('No drainage asset is recorded'))) { /* gap already stated */ }
  const pred = F.find((f) => f.cls === 'model_prediction' && f.text.startsWith('PREDICTION'));
  if (pred) out.findings!.push({ cls: 'unverified_hypothesis', text: 'If the projected decline materialises, repeated damage is likely to continue without intervention. This rests on a trend projection only.', support: [{ type: 'finding', id: pred.id }] });
  out.summary = `${out.findings!.length} contributing factor(s) derived`;
  return out;
}

/** 7. Maintenance Planning Agent — drafts only. Nothing is created until a person approves. */
export async function maintenancePlanning(ctx: Ctx): Promise<AgentOut> {
  const a = await loadAsset(ctx); const F = ctx.findings; const out: AgentOut = { summary: '', proposals: [], gaps: [] };
  const open = await MaintenanceTask.exists({ asset: a._id, status: { $in: ['proposed', 'approved', 'in_progress'] } });
  const expl = F.filter((f) => f.cls === 'probable_explanation'); const pred = F.find((f) => f.cls === 'model_prediction' && /Trend would cross/.test(f.text));
  const add = (title: string, description: string, priority: string, why: string, ids: string[]) => out.proposals!.push({ type: 'maintenance_task', title, rationale: why, supportFindings: ids, payload: { assetId: String(a._id), title, description, priority } });
  const repair = expl.find((f) => f.text.startsWith('Damage returned shortly'));
  if (repair && !open) add(`Root-cause inspection before further repairs: ${a.name}`, `Investigation ${ctx.runId} found damage recurring shortly after completed repairs. Inspect for underlying causes (drainage, sub-base, load) before any further patching. Draft proposed by the CivicSight planning agent; requires human review.`, 'high', 'Recurrence after repair', [repair.id]);
  const drain = expl.find((f) => f.text.startsWith('A nearby drainage asset'));
  if (drain) { const m = drain.support.find((s) => s.type === 'finding') && F.find((f) => f.id === drain.support[0].id); add(`Inspect and service nearby drainage: ${a.name}`, `Nearby drainage is in poor recorded condition and the road has repeated damage (investigation ${ctx.runId}). Inspect, clear and assess the drainage. Draft proposed by the planning agent; requires human review.`, 'medium', 'Weak nearby drainage with repeated damage', [drain.id]); void m; }
  if (pred && !open && !repair) add(`Preventive maintenance: ${a.name}`, `The inspection trend projects the score falling below threshold soon (investigation ${ctx.runId}). Consider preventive work. This rests on a projection; confirm by inspection first.`, 'medium', 'Projected decline', [pred.id]);
  if (open) out.gaps!.push('An open maintenance task already exists for this asset, so no duplicate task was proposed.');
  out.summary = `${out.proposals!.length} draft task(s) proposed`;
  return out;
}

/** 9. Alert and Notification Agent — proposes; a person sends. */
export async function alerting(ctx: Ctx): Promise<AgentOut> {
  const a = await loadAsset(ctx); const out: AgentOut = { summary: '', proposals: [] };
  const critOpen: any[] = await Incident.find({ asset: a._id, severity: { $in: ['high', 'critical'] }, status: { $in: ['open', 'investigating'] } }).select('title severity').lean();
  if (critOpen.length || a.riskLevel === 'critical') out.proposals!.push({ type: 'notification', title: `Notify managers about ${a.name}`, rationale: critOpen.length ? `${critOpen.length} high/critical incident(s) are still open.` : 'Asset risk level is critical.', supportFindings: ctx.findings.filter((f) => f.agent === 'analysis').map((f) => f.id).slice(0, 3),
    payload: { assetId: String(a._id), title: `Investigation result needs attention: ${a.name}`, body: `An AI-assisted investigation (${ctx.runId}) found open high-severity issues. Review the report before acting.`, roles: ['infrastructure_manager', 'org_admin'], severity: 'high' } });
  out.summary = `${out.proposals!.length} notification(s) proposed`;
  return out;
}

export const newId = () => randomUUID();
