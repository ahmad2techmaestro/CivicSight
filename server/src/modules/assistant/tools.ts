import { z } from 'zod';
import { Asset, ASSET_CATEGORIES } from '../../models/Asset.js';
import { Incident } from '../../models/Incident.js';
import { MaintenanceTask } from '../../models/MaintenanceTask.js';
import { Detection } from '../../models/Detection.js';
import { Geofence } from '../../models/Geofence.js';
import { SensorReading } from '../../models/Sensor.js';
import { search } from '../knowledge/search.js';
import { pointInRing } from '../geofences/geometry.js';
import { can, type Permission, type Role } from '../../config/roles.js';
import { PRIORITY_WEIGHTS } from '../predictive/predictive.routes.js';
import { slaSummary } from '../sla/sla.routes.js';
import { Emergency } from '../../models/Emergency.js';
import { tr, type Lang } from './i18n.js';

const DAY = 86_400_000; const SEVW: Record<string, number> = { low: 1, medium: 2, high: 3, critical: 4 };
export type Col = { key: string; label: string };
export type ToolResult = { tool: string; title: string; summary: string[]; table?: { columns: Col[]; rows: Record<string, string | number | null>[] }; chart?: { labels: string[]; values: number[]; unit: string }; markdown?: string; facts: Record<string, unknown>; sources: { title: string; publisher: string; sourceUrl: string | null; excerpt: string }[]; notes: string[]; link?: { to: string; label: string } };
export type ToolCtx = { role: Role; userId: string; lang: Lang };
type Def = { id: string; title: string; description: string; perm: Permission; schema: z.ZodTypeAny; run: (a: any, c: ToolCtx) => Promise<ToolResult> };
const base = (tool: string, title: string): ToolResult => ({ tool, title, summary: [], facts: {}, sources: [], notes: [] });
const real = { isDemo: { $ne: true } };
const cat = z.enum(ASSET_CATEGORIES).optional(); const lim = z.number().int().min(1).max(25).default(8);
const cols = (lang: Lang, keys: string[]): Col[] => keys.map((k) => ({ key: k, label: (tr(lang).cols as any)[k] ?? k }));
const ageD = (d: any) => Math.max(0, Math.round((Date.now() - +new Date(d)) / DAY));
const fmt = (n: number) => Math.round(n).toLocaleString('en-IN');

const tools: Def[] = [
  { id: 'area_road_damage', title: 'Road damage by area', description: 'Rank areas (zones, else 1 km grid cells) by severity-weighted damage reports on assets of a category (default road) in the last 90 days.', perm: 'incidents:read',
    schema: z.object({ category: cat, limit: lim }),
    async run(a, c) {
      const T = tr(c.lang); const category = a.category ?? 'road'; const r = base('area_road_damage', T.area_title);
      const assets: any[] = await Asset.find({ category, ...real }).select('name location healthScore').limit(5000).lean(); const ids = assets.map((x) => x._id);
      const since = new Date(Date.now() - 90 * DAY);
      const incs: any[] = ids.length ? await Incident.find({ asset: { $in: ids }, createdAt: { $gte: since }, isDemo: { $ne: true } }).select('asset severity status location').lean() : [];
      const fences: any[] = await Geofence.find({ active: true }).select('name ring').lean(); const byAsset = new Map(assets.map((x) => [String(x._id), x]));
      const area = (lng: number, lat: number) => { const f = fences.find((f) => pointInRing(lng, lat, f.ring)); return f ? { key: `z:${f._id}`, label: f.name } : { key: `g:${Math.floor(lat / 0.01)}:${Math.floor(lng / 0.01)}`, label: `${(Math.floor(lat / 0.01) * 0.01 + 0.005).toFixed(3)}°N, ${(Math.floor(lng / 0.01) * 0.01 + 0.005).toFixed(3)}°E (grid)` }; };
      const B = new Map<string, { label: string; roads: Set<string>; reports: number; weighted: number; open: number; health: number[] }>(); const slot = (k: { key: string; label: string }) => B.get(k.key) ?? (B.set(k.key, { label: k.label, roads: new Set(), reports: 0, weighted: 0, open: 0, health: [] }), B.get(k.key)!);
      for (const x of assets) { const co = x.location?.coordinates; if (co?.length !== 2) continue; const s = slot(area(co[0], co[1])); s.roads.add(String(x._id)); if (typeof x.healthScore === 'number') s.health.push(x.healthScore); }
      let unplaced = 0;
      for (const i of incs) { const co = i.location?.coordinates?.length === 2 ? i.location.coordinates : byAsset.get(String(i.asset))?.location?.coordinates; if (!co || co.length !== 2) { unplaced++; continue; } const s = slot(area(co[0], co[1])); s.reports++; s.weighted += SEVW[i.severity] ?? 1; if (['open', 'investigating'].includes(i.status)) s.open++; }
      const rows = [...B.values()].filter((s) => s.reports > 0).sort((x, y) => y.weighted - x.weighted || y.open - x.open).slice(0, a.limit ?? 8);
      r.table = { columns: cols(c.lang, ['area', 'roads', 'reports', 'weighted', 'open', 'avgHealth']), rows: rows.map((s) => ({ area: s.label, roads: s.roads.size, reports: s.reports, weighted: s.weighted, open: s.open, avgHealth: s.health.length ? Math.round(s.health.reduce((p, q) => p + q, 0) / s.health.length) : null })) };
      r.chart = { labels: rows.map((s) => s.label), values: rows.map((s) => s.weighted), unit: 'weighted' };
      r.facts = { assetsCounted: assets.length, reportsCounted: incs.length, areasWithReports: rows.length, top: rows[0] ? { area: rows[0].label, weighted: rows[0].weighted, reports: rows[0].reports } : null };
      r.summary = rows.length ? [c.lang === 'hi' ? `${rows[0].label} में सबसे अधिक क्षति दर्ज है: ${rows[0].reports} रिपोर्ट, भारित ${rows[0].weighted}।` : `${rows[0].label} has the most damage: ${rows[0].reports} reports, weighted ${rows[0].weighted}.`] : [T.none];
      r.notes = [T.area_basis]; if (unplaced) r.notes.push(`${unplaced} report(s) had no location and are not counted.`); if (!fences.length) r.notes.push('No zones are defined, so areas are 1 km grid cells. Draw zones on the GIS map to group by ward or neighbourhood.');
      return r;
    } },
  { id: 'critical_issues', title: 'Critical issues', description: 'List open and investigating incidents of critical or high severity, critical first.', perm: 'incidents:read', schema: z.object({ limit: lim, severity: z.enum(['critical', 'high']).optional() }),
    async run(a, c) {
      const T = tr(c.lang); const r = base('critical_issues', T.crit_title); const sev = a.severity ? [a.severity] : ['critical', 'high'];
      const rows: any[] = await Incident.find({ status: { $in: ['open', 'investigating'] }, severity: { $in: sev }, ...real }).sort({ createdAt: 1 }).limit(500).populate('asset', 'assetId name category').populate('department', 'code').lean();
      rows.sort((x, y) => (SEVW[y.severity] - SEVW[x.severity]) || +new Date(x.createdAt) - +new Date(y.createdAt)); const crit = rows.filter((x) => x.severity === 'critical').length;
      r.table = { columns: cols(c.lang, ['ticket', 'title', 'severity', 'status', 'asset', 'age', 'dept']), rows: rows.slice(0, a.limit ?? 8).map((x) => ({ ticket: x.ticketNo, title: x.title, severity: x.severity, status: x.status, asset: x.asset ? `${x.asset.name}` : null, age: ageD(x.createdAt), dept: x.department?.code ?? null })) };
      r.facts = { total: rows.length, critical: crit, high: rows.length - crit, shown: Math.min(rows.length, a.limit ?? 8), oldestAgeDays: rows.length ? Math.max(...rows.map((x) => ageD(x.createdAt))) : 0 };
      r.summary = [rows.length ? (c.lang === 'hi' ? `${rows.length} खुले मामले: ${crit} गंभीर, ${rows.length - crit} उच्च।` : `${rows.length} open issue(s): ${crit} critical, ${rows.length - crit} high.`) : T.none];
      r.link = { to: '/incidents', label: c.lang === 'hi' ? 'सभी मामले खोलें' : 'Open all issues' }; return r;
    } },
  { id: 'immediate_maintenance', title: 'Immediate maintenance', description: 'Rank assets (default roads) that need attention now using recorded risk level, health score and open incidents.', perm: 'assets:read', schema: z.object({ category: cat, limit: lim }),
    async run(a, c) {
      const T = tr(c.lang); const category = a.category ?? 'road'; const r = base('immediate_maintenance', T.imm_title); const W = PRIORITY_WEIGHTS;
      const assets: any[] = await Asset.find({ category, ...real }).select('assetId name healthScore riskLevel').limit(5000).lean(); const ids = assets.map((x) => x._id);
      const [incs, tasks] = await Promise.all([Incident.find({ asset: { $in: ids }, status: { $in: ['open', 'investigating'] } }).select('asset severity').lean(), MaintenanceTask.find({ asset: { $in: ids }, status: { $in: ['proposed', 'approved', 'in_progress'] } }).select('asset').lean()]);
      const worst = new Map<string, string>(); for (const i of incs as any[]) if ((SEVW[i.severity] ?? 0) > (SEVW[worst.get(String(i.asset)) ?? ''] ?? 0)) worst.set(String(i.asset), i.severity); const sched = new Set((tasks as any[]).map((t) => String(t.asset)));
      const scored = assets.map((x) => { const why: string[] = []; let s = W.risk[x.riskLevel] ?? 0; if (x.riskLevel === 'critical') why.push('risk critical'); if (typeof x.healthScore === 'number') { s += ((100 - x.healthScore) / 100) * W.healthMax; if (x.healthScore < 40) why.push(`health ${x.healthScore}`); } const w = worst.get(String(x._id)); if (w) { s += W.incident[w]; if (w === 'high' || w === 'critical') why.push(`open ${w} incident`); } return { x, s: Math.round(s * 10) / 10, why, urgent: why.length > 0, scheduled: sched.has(String(x._id)) }; }).filter((e) => e.urgent).sort((p, q) => q.s - p.s);
      r.table = { columns: cols(c.lang, ['asset', 'score', 'why', 'status']), rows: scored.slice(0, a.limit ?? 8).map((e) => ({ asset: `${e.x.name} (${e.x.assetId})`, score: e.s, why: e.why.join(', '), status: e.scheduled ? (c.lang === 'hi' ? 'कार्य-आदेश खुला' : 'work order open') : (c.lang === 'hi' ? 'कोई कार्य-आदेश नहीं' : 'no work order') })) };
      r.facts = { assetsScreened: assets.length, needAttention: scored.length, withoutWorkOrder: scored.filter((e) => !e.scheduled).length };
      r.summary = [scored.length ? (c.lang === 'hi' ? `${assets.length} में से ${scored.length} पर अभी ध्यान चाहिए; ${scored.filter((e) => !e.scheduled).length} पर कार्य-आदेश नहीं है।` : `${scored.length} of ${assets.length} screened need attention now; ${scored.filter((e) => !e.scheduled).length} have no open work order.`) : T.none];
      r.notes = [T.imm_basis]; r.link = { to: '/predictive', label: c.lang === 'hi' ? 'पूर्वानुमान देखें' : 'See predictive priorities' }; return r;
    } },
  { id: 'unresolved_complaints', title: 'Unresolved complaints', description: 'Summarise open citizen/staff complaints: counts by status, severity, channel and age; oldest ones.', perm: 'incidents:read', schema: z.object({ limit: lim }),
    async run(a, c) {
      const T = tr(c.lang); const r = base('unresolved_complaints', T.cmp_title);
      const rows: any[] = await Incident.find({ source: 'complaint', status: { $in: ['open', 'investigating'] }, ...real }).sort({ createdAt: 1 }).limit(2000).populate('department', 'code').lean();
      const by = (f: (x: any) => string) => rows.reduce((m: Record<string, number>, x) => ((m[f(x)] = (m[f(x)] ?? 0) + 1), m), {});
      const age = { under7: 0, d7to30: 0, over30: 0 }; for (const x of rows) { const d = ageD(x.createdAt); if (d < 7) age.under7++; else if (d <= 30) age.d7to30++; else age.over30++; }
      const THEMES: [string, RegExp][] = [['pothole / road surface', /pothole|crack|road|surface|गड्ढ|सड़क/i], ['water / drainage', /water|flood|drain|sewer|leak|पानी|नाली/i], ['lighting', /light|lamp|bulb|बत्ती|लाइट/i], ['bridge / structure', /bridge|structur|पुल/i]]; const themes: Record<string, number> = {}; for (const x of rows) { const t = THEMES.find(([, re]) => re.test(`${x.title} ${x.description ?? ''}`)); const k = t ? t[0] : 'other'; themes[k] = (themes[k] ?? 0) + 1; }
      r.table = { columns: cols(c.lang, ['ticket', 'title', 'severity', 'channel', 'age', 'dept']), rows: rows.slice(0, a.limit ?? 8).map((x) => ({ ticket: x.ticketNo, title: x.title, severity: x.severity, channel: x.channel ?? null, age: ageD(x.createdAt), dept: x.department?.code ?? null })) };
      r.chart = { labels: Object.keys(themes), values: Object.values(themes), unit: 'complaints' };
      const unassigned = rows.filter((x) => !x.assignedTo && !x.department).length;
      r.facts = { total: rows.length, bySeverity: by((x) => x.severity), byStatus: by((x) => x.status), byChannel: by((x) => x.channel ?? 'unspecified'), age, themes, unassigned, oldestAgeDays: rows.length ? ageD(rows[0].createdAt) : 0 };
      r.summary = rows.length ? [c.lang === 'hi' ? `${rows.length} शिकायतें अनसुलझी हैं; ${age.over30} 30 दिन से पुरानी, ${unassigned} बिना विभाग/अधिकारी के। सबसे पुरानी ${ageD(rows[0].createdAt)} दिन की है।` : `${rows.length} complaints are unresolved; ${age.over30} are older than 30 days and ${unassigned} have no department or assignee. The oldest is ${ageD(rows[0].createdAt)} days old.`] : [T.none];
      r.notes = ['Themes are counted by keywords in the title and description; they are a rough grouping, not a classification model.']; r.link = { to: '/incidents', label: c.lang === 'hi' ? 'शिकायतें खोलें' : 'Open issues' }; return r;
    } },
  { id: 'budget_estimate', title: 'Maintenance budget', description: 'Estimate from work-order costs: committed (planned), spent in the last 12 months, and assets with no cost recorded.', perm: 'maintenance:read', schema: z.object({}),
    async run(_a, c) {
      const T = tr(c.lang); const r = base('budget_estimate', T.bud_title); const tasks: any[] = await MaintenanceTask.find({ status: { $ne: 'cancelled' } }).select('status estimatedCost actualCost completedAt').lean(); const yearAgo = Date.now() - 365 * DAY;
      const open = tasks.filter((t) => ['proposed', 'approved', 'in_progress'].includes(t.status)); const costed = open.filter((t) => t.estimatedCost != null); const committed = costed.reduce((n, t) => n + t.estimatedCost, 0);
      const done = tasks.filter((t) => t.status === 'completed' && t.completedAt && +new Date(t.completedAt) >= yearAgo); const spent = done.reduce((n, t) => n + (t.actualCost ?? t.estimatedCost ?? 0), 0);
      r.facts = { openTasks: open.length, openTasksWithCost: costed.length, openTasksWithoutCost: open.length - costed.length, committed: Math.round(committed), completedLast12Months: done.length, spentLast12Months: Math.round(spent) };
      r.summary = [c.lang === 'hi' ? `खुले ${open.length} कार्य-आदेशों में से ${costed.length} की लागत दर्ज है: कुल ${fmt(committed)}। पिछले 12 महीनों में पूरे हुए ${done.length} कार्यों पर ${fmt(spent)} खर्च हुआ।` : `${costed.length} of ${open.length} open work orders have a cost entered, totalling ${fmt(committed)}. ${done.length} work orders completed in the last 12 months cost ${fmt(spent)}.`];
      r.table = { columns: [{ key: 'item', label: c.lang === 'hi' ? 'मद' : 'Item' }, { key: 'value', label: T.cols.value }], rows: [{ item: c.lang === 'hi' ? 'प्रतिबद्ध (खुले, लागत दर्ज)' : 'Committed (open, costed)', value: fmt(committed) }, { item: c.lang === 'hi' ? 'खर्च, पिछले 12 महीने' : 'Spent, last 12 months', value: fmt(spent) }, { item: c.lang === 'hi' ? 'खुले, बिना लागत' : 'Open without a cost', value: open.length - costed.length }] };
      r.notes = ['Costs are values people entered (one currency for the deployment). This is a sum of recorded work orders, not a forecast. For a probabilistic forecast of future need, see Predictive → Budget.']; r.link = { to: '/predictive', label: c.lang === 'hi' ? 'बजट पूर्वानुमान और अनुकूलन' : 'Budget forecast and optimiser' }; return r;
    } },
  { id: 'monthly_report', title: 'Monthly report', description: 'Generate a monthly infrastructure report (incidents, work orders, costs, health, detections) for a given month (YYYY-MM, default the current month).', perm: 'dashboard:read', schema: z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional() }),
    async run(a, c) {
      const T = tr(c.lang); const r = base('monthly_report', T.rep_title); const now = new Date(); const [y, m] = (a.month ?? `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`).split('-').map(Number);
      const from = new Date(Date.UTC(y, m - 1, 1)); const to = new Date(Date.UTC(y, m, 1)); const inM = { $gte: from, $lt: to }; const label = from.toLocaleString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
      const [opened, resolved, doneT, createdT, dets, assets, openNow] = await Promise.all([Incident.find({ createdAt: inM, ...real }).select('severity source').lean(), Incident.countDocuments({ resolvedAt: inM, ...real }), MaintenanceTask.find({ completedAt: inM }).select('actualCost estimatedCost').lean(), MaintenanceTask.countDocuments({ createdAt: inM }), Detection.countDocuments({ createdAt: inM, status: 'completed' }), Asset.find(real).select('category healthScore riskLevel').lean(), Incident.countDocuments({ status: { $in: ['open', 'investigating'] }, ...real })]);
      const sev = (s: string) => (opened as any[]).filter((i) => i.severity === s).length; const cost = (doneT as any[]).reduce((n, t) => n + (t.actualCost ?? t.estimatedCost ?? 0), 0); const withH = (assets as any[]).filter((x) => typeof x.healthScore === 'number'); const avgH = withH.length ? Math.round(withH.reduce((n, x) => n + x.healthScore, 0) / withH.length) : null; const risky = (assets as any[]).filter((x) => ['high', 'critical'].includes(x.riskLevel)).length; const complaints = (opened as any[]).filter((i) => i.source === 'complaint').length;
      r.facts = { month: `${y}-${String(m).padStart(2, '0')}`, incidentsOpened: opened.length, critical: sev('critical'), high: sev('high'), medium: sev('medium'), low: sev('low'), complaints, incidentsResolved: resolved, openNow, workOrdersCreated: createdT, workOrdersCompleted: doneT.length, completedCost: Math.round(cost), mediaAnalysed: dets, assets: assets.length, assetsWithHealth: withH.length, averageHealth: avgH, highOrCriticalRisk: risky };
      r.markdown = [`# CivicSight infrastructure report: ${label}`, '', '> Generated from the platform\'s recorded data on ' + now.toISOString().slice(0, 10) + '. Counts come from stored records; nothing is estimated. A person should review before it is shared.', '', '## Issues', `- Opened in the month: **${opened.length}** (critical ${sev('critical')}, high ${sev('high')}, medium ${sev('medium')}, low ${sev('low')}), of which ${complaints} were complaints.`, `- Resolved in the month: **${resolved}**. Open now (all months): **${openNow}**.`, '', '## Work orders', `- Created: **${createdT}**. Completed: **${doneT.length}**, with recorded cost **${fmt(cost)}**${doneT.some((t: any) => t.actualCost == null && t.estimatedCost == null) ? ' (some completed orders have no cost entered)' : ''}.`, '', '## Condition', avgH === null ? '- No asset has a health score recorded.' : `- Average latest health score: **${avgH}** across ${withH.length} of ${assets.length} assets. ${risky} asset(s) are rated high or critical risk.`, '', '## AI activity', `- Media analysed: **${dets}**. Model detections are suggestions until a person reviews them.`, '', '## Limits', '- Health scores are the latest values, not month-end snapshots. Demo-seeded data is excluded.'].join('\n');
      r.summary = [c.lang === 'hi' ? `${label}: ${opened.length} नए मामले, ${resolved} सुलझे, ${doneT.length} कार्य पूरे। रिपोर्ट नीचे है।` : `${label}: ${opened.length} issues opened, ${resolved} resolved, ${doneT.length} work orders completed. The report is below.`]; r.notes = ['Download the Markdown, or use Reports for PDF exports of assets and investigations.']; return r;
    } },
  { id: 'asset_summary', title: 'Asset inspection summary', description: 'Summarise one asset\'s inspections, incidents, work orders and latest sensor readings. Needs the asset id or part of its name.', perm: 'assets:read', schema: z.object({ query: z.string().min(2).max(80) }),
    async run(a, c) {
      const T = tr(c.lang); const r = base('asset_summary', T.asset_title); const esc = String(a.query).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const asset: any = await Asset.findOne({ $or: [{ assetId: new RegExp(`^${esc}$`, 'i') }, { name: new RegExp(esc, 'i') }], ...real }).lean();
      if (!asset) { r.summary = [c.lang === 'hi' ? `"${a.query}" नाम या आईडी की कोई संपत्ति नहीं मिली।` : `No asset matches "${a.query}".`]; return r; }
      const [incs, tasks, sens] = await Promise.all([Incident.find({ asset: asset._id }).sort({ createdAt: -1 }).limit(100).select('title severity status createdAt').lean(), MaintenanceTask.find({ asset: asset._id }).sort({ createdAt: -1 }).limit(50).select('title status completedAt actualCost estimatedCost').lean(), SensorReading.find({ asset: asset._id }).sort({ recordedAt: -1 }).limit(50).lean()]);
      const hist = (asset.healthHistory ?? []).filter((h: any) => (h.source ?? 'inspection') === 'inspection').sort((x: any, y: any) => +new Date(x.at) - +new Date(y.at)); const first = hist[0]; const last = hist[hist.length - 1]; const open = (incs as any[]).filter((i) => ['open', 'investigating'].includes(i.status));
      const lines = [`**${asset.name}** (${asset.assetId}, ${asset.category}) — recorded risk level **${asset.riskLevel}**${typeof asset.healthScore === 'number' ? `, latest health score **${asset.healthScore}**` : ', no health score recorded'}.`];
      if (hist.length >= 2) lines.push(`Inspection scores moved from ${first.score} (${new Date(first.at).toISOString().slice(0, 10)}) to ${last.score} (${new Date(last.at).toISOString().slice(0, 10)}) over ${hist.length} inspections.`); else if (hist.length === 1) lines.push(`One inspection is recorded (score ${last.score}, ${new Date(last.at).toISOString().slice(0, 10)}); a trend needs at least two.`); else lines.push('No inspections are recorded.');
      lines.push(`${incs.length} incident(s) on record, ${open.length} open${open.length ? ` (worst: ${open.map((i: any) => i.severity).sort((p: string, q: string) => SEVW[q] - SEVW[p])[0]})` : ''}.`); const done = (tasks as any[]).filter((t) => t.status === 'completed'); lines.push(`${tasks.length} work order(s), ${done.length} completed.`);
      const kinds = new Map<string, any>(); for (const s of sens as any[]) if (!kinds.has(s.kind)) kinds.set(s.kind, s); if (kinds.size) lines.push(`Latest sensor readings: ${[...kinds.values()].map((s) => `${s.kind} ${s.value} ${s.unit}`).join(', ')}.`);
      r.summary = lines; r.facts = { asset: asset.assetId, healthScore: asset.healthScore ?? null, inspections: hist.length, firstScore: first?.score ?? null, lastScore: last?.score ?? null, incidents: incs.length, openIncidents: open.length, workOrders: tasks.length, completedWorkOrders: done.length };
      r.markdown = lines.join('\n\n'); r.notes = ['This digest restates stored records. It is not an engineering assessment.']; r.link = { to: `/infrastructure?asset=${asset._id}`, label: c.lang === 'hi' ? 'संपत्ति खोलें' : 'Open asset' }; return r;
    } },
  { id: 'count_by', title: 'Dashboard breakdown', description: 'Count assets, incidents or work orders grouped by a field, for natural-language dashboard questions.', perm: 'dashboard:read',
    schema: z.object({ entity: z.enum(['assets', 'incidents', 'tasks']), by: z.enum(['category', 'riskLevel', 'status', 'severity', 'priority']), category: cat }),
    async run(a, c) {
      const T = tr(c.lang); const r = base('count_by', T.count_title); const M: any = { assets: [Asset, ['category', 'riskLevel']], incidents: [Incident, ['status', 'severity']], tasks: [MaintenanceTask, ['status', 'priority']] }; const [Model, allowed] = M[a.entity];
      const by = allowed.includes(a.by) ? a.by : allowed[0]; const match: any = a.entity === 'tasks' ? {} : { ...real }; if (a.category && a.entity === 'assets') match.category = a.category;
      const agg: any[] = await Model.aggregate([{ $match: match }, { $group: { _id: `$${by}`, n: { $sum: 1 } } }, { $sort: { n: -1 } }]); const total = agg.reduce((n, x) => n + x.n, 0);
      r.chart = { labels: agg.map((x) => String(x._id ?? 'unspecified')), values: agg.map((x) => x.n), unit: a.entity }; r.table = { columns: [{ key: 'k', label: by }, { key: 'n', label: T.cols.count }], rows: agg.map((x) => ({ k: String(x._id ?? 'unspecified'), n: x.n })) };
      r.facts = { entity: a.entity, by, total, groups: Object.fromEntries(agg.map((x) => [String(x._id ?? 'unspecified'), x.n])) };
      r.summary = [total ? `${total} ${a.entity} · ${agg.slice(0, 3).map((x) => `${x._id ?? 'unspecified'} ${x.n}`).join(', ')}` : T.none]; return r;
    } },
  { id: 'sla_status', title: 'SLA performance', description: 'How well departments meet response and resolution targets, and which open incidents are past their target.', perm: 'incidents:read', schema: z.object({ days: z.number().int().min(7).max(365).default(90) }),
    async run(a, c) {
      const T = tr(c.lang); const r = base('sla_status', T.sla_title); const s = await slaSummary(a.days ?? 90); const o = s.overall;
      r.table = { columns: [{ key: 'dept', label: T.cols.dept }, { key: 'incidents', label: 'Incidents' }, { key: 'res', label: 'Resolved in time %' }, { key: 'breached', label: 'Open past target' }], rows: s.byDepartment.slice(0, 10).map((d) => ({ dept: d.name, incidents: d.incidents, res: d.resolutionCompliancePct, breached: d.openBreached })) };
      r.facts = { windowDays: s.windowDays, incidents: o.incidents, resolved: o.resolved, resolutionCompliancePct: o.resolutionCompliancePct, openBreached: o.openBreached, atRisk: o.atRisk, responseTimeNotRecorded: o.responseTimeNotRecorded };
      r.summary = [c.lang === 'hi' ? `पिछले ${s.windowDays} दिनों में ${o.incidents} मामले; सुलझे ${o.resolved}, समय पर ${o.resolutionCompliancePct ?? 'अज्ञात'}%। लक्ष्य से देर वाले खुले मामले: ${o.openBreached}।` : `Last ${s.windowDays} days: ${o.incidents} incidents, ${o.resolved} resolved${o.resolutionCompliancePct === null ? '' : `, ${o.resolutionCompliancePct}% within target`}. ${o.openBreached} open incident(s) are past their target and ${o.atRisk} are close to it.`];
      r.notes = s.notes; r.link = { to: '/sla', label: c.lang === 'hi' ? 'SLA पृष्ठ' : 'Open SLA monitoring' }; return r;
    } },
  { id: 'active_emergencies', title: 'Active emergencies', description: 'List emergencies that are active or contained, with checklist progress.', perm: 'incidents:read', schema: z.object({}),
    async run(_a, c) {
      const T = tr(c.lang); const r = base('active_emergencies', T.emg_title); const rows: any[] = await Emergency.find({ status: { $ne: 'closed' } }).sort({ createdAt: -1 }).limit(25).populate('incident', 'title ticketNo').lean();
      r.table = { columns: [{ key: 'ticket', label: T.cols.ticket }, { key: 'title', label: T.cols.title }, { key: 'level', label: 'Level' }, { key: 'status', label: T.cols.status }, { key: 'progress', label: 'Checklist' }], rows: rows.map((e) => ({ ticket: e.incident?.ticketNo ?? null, title: e.incident?.title ?? e.summary, level: e.level, status: e.status, progress: `${e.steps.filter((s: any) => s.status !== 'todo').length}/${e.steps.length}` })) };
      const act = rows.filter((e) => e.status === 'active').length; const con = rows.filter((e) => e.status === 'contained').length; r.facts = { active: act, contained: con };
      r.summary = [rows.length ? (c.lang === 'hi' ? `${act} सक्रिय और ${con} नियंत्रित आपात स्थितियाँ।` : `${act} active and ${con} contained emergenc${rows.length === 1 ? 'y' : 'ies'}.`) : (c.lang === 'hi' ? 'कोई सक्रिय आपात स्थिति नहीं।' : 'No active emergencies.')]; r.link = { to: '/emergency', label: c.lang === 'hi' ? 'आपात पृष्ठ' : 'Open emergency response' }; return r;
    } },
  { id: 'knowledge_answer', title: 'Knowledge base', description: 'Find passages in uploaded guidelines/standards/reports relevant to a question (retrieval, not generation).', perm: 'dashboard:read', schema: z.object({ question: z.string().min(3).max(500) }),
    async run(a, c) {
      const T = tr(c.lang); const r = base('knowledge_answer', T.kb_title); const k: any = await search(a.question, 4).catch(() => ({ hits: [], note: 'Search failed.' }));
      r.sources = k.hits.map((h: any) => ({ title: h.doc.title, publisher: h.doc.publisher, sourceUrl: h.doc.sourceUrl ?? null, excerpt: String(h.chunk?.text ?? '').replace(/\s+/g, ' ').slice(0, 420) }));
      r.facts = { passages: r.sources.length, retrieval: k.mode ?? 'bm25' }; r.summary = [r.sources.length ? (c.lang === 'hi' ? `${r.sources.length} संबंधित अंश मिले (नीचे, मूल पाठ में)।` : `${r.sources.length} relevant passage(s) found; shown verbatim below.`) : (k.note ?? T.none)];
      r.notes = ['Passages are quoted from your uploaded documents. They are general guidance, not facts about a specific asset.']; return r;
    } },
];
export const TOOLS = tools;
export const toolById = (id: string) => tools.find((t) => t.id === id);
export const allowed = (id: string, role: Role) => { const t = toolById(id); return !!t && can(role, t.perm); };
export async function runTool(id: string, raw: unknown, ctx: ToolCtx): Promise<{ ok: true; result: ToolResult } | { ok: false; code: 'unknown' | 'denied' | 'bad_args'; message: string }> {
  const t = toolById(id); if (!t) return { ok: false, code: 'unknown', message: `Unknown tool ${id}` };
  if (!can(ctx.role, t.perm)) return { ok: false, code: 'denied', message: tr(ctx.lang).denied };
  const p = t.schema.safeParse(raw ?? {}); if (!p.success) return { ok: false, code: 'bad_args', message: p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
  return { ok: true, result: await t.run(p.data, ctx) };
}
