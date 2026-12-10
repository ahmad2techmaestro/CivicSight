import { Router } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { AgentRun } from '../../models/AgentRun.js';
import { Asset } from '../../models/Asset.js';
import { Incident } from '../../models/Incident.js';
import { MaintenanceTask } from '../../models/MaintenanceTask.js';
import { notFound } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';
import { audit } from '../../utils/audit.js';
import { buildPdf } from './pdf.js';

export const reportsRouter = Router();
reportsRouter.use(authenticate);
const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 60);
const send = (res: any, name: string, pdf: Buffer) => { res.setHeader('Content-Type', 'application/pdf'); res.setHeader('Content-Disposition', `attachment; filename="${safe(name)}.pdf"`); res.setHeader('Cache-Control', 'no-store'); res.end(pdf); };
const CLS: Record<string, string> = { verified_fact: 'Verified facts', historical_observation: 'Historical observations', model_prediction: 'Model predictions', probable_explanation: 'Probable explanations', unverified_hypothesis: 'Unverified hypotheses' };
const CLS_NOTE: Record<string, string> = { verified_fact: 'Confirmed by a person or a verified record.', historical_observation: 'What stored records show; not independently verified.', model_prediction: 'Statistical output. A prediction, not a fact.', probable_explanation: 'Supported by specific findings but not proven; association is not cause.', unverified_hypothesis: 'A possibility with little or no supporting data.' };

reportsRouter.get('/investigations/:id.pdf', requirePermission('agents:run'), asyncHandler(async (req, res) => {
  const r: any = await AgentRun.findById(oid(req.params.id)).populate('asset', 'name assetId category').lean(); if (!r) throw notFound('Investigation not found');
  const claims = r.claims ?? {};
  const actions = (r.proposedActions ?? []).map((a: any) => ({ ...a, status: claims[a.id]?.status ?? a.status }));
  const pdf = await buildPdf({
    title: `Investigation: ${r.asset?.name ?? 'asset'}`, subtitle: r.question,
    meta: [['Asset', `${r.asset?.name} (${r.asset?.assetId}, ${r.asset?.category})`], ['Run', String(r._id)], ['Status', r.status.replace('_', ' ')], ['Generated', stamp()]],
    banner: 'AI-assisted analysis. Findings are labelled by how well they are supported. This is not an official repair order or engineering certification; every proposed action needs a person\'s approval.',
    sections: [
      ...(r.narrative?.status === 'ok' ? [{ heading: 'AI summary', note: `Written by ${r.narrative.model}; sentences without valid citations were removed.`, items: [{ text: r.narrative.text }] }] : []),
      ...Object.keys(CLS).map((k) => ({ heading: CLS[k], note: CLS_NOTE[k], items: r.findings.filter((f: any) => f.cls === k).map((f: any) => ({ tag: f.id, text: f.text })), empty: 'None.' })),
      { heading: 'Missing data and limits', items: (r.gaps ?? []).map((g: any) => ({ text: `(${g.agent}) ${g.reason}` })), empty: 'No gaps reported.' },
      { heading: 'Reference passages', note: 'Quoted guidance text. These are not facts about this asset.', items: (r.references ?? []).map((x: any) => ({ tag: x.id, text: `${x.citation} — "${String(x.text).replace(/\s+/g, ' ').slice(0, 300)}…" (licence: ${x.licence})` })), empty: 'None cited.' },
      { heading: 'Proposed actions', note: 'Agents only propose; each action requires human approval.', items: actions.map((a: any) => ({ tag: a.id, text: `${a.title} — ${a.rationale} (status: ${a.status})` })), empty: 'None proposed.' },
    ], footer: `Investigation ${r._id}`,
  });
  await audit(req, 'reports.export', { resource: 'agent_run', resourceId: String(r._id) });
  send(res, `investigation-${r.asset?.assetId ?? r._id}`, pdf);
}));

reportsRouter.get('/assets/:id.pdf', requirePermission('assets:read'), asyncHandler(async (req, res) => {
  const a: any = await Asset.findById(oid(req.params.id)).lean(); if (!a) throw notFound('Asset not found');
  const [incs, tasks]: any[] = await Promise.all([Incident.find({ asset: a._id }).sort({ createdAt: -1 }).limit(50).lean(), MaintenanceTask.find({ asset: a._id }).sort({ createdAt: -1 }).limit(50).lean()]);
  const d = (x: any) => (x ? new Date(x).toISOString().slice(0, 10) : '—');
  const pdf = await buildPdf({
    title: `Asset condition report: ${a.name}`, subtitle: `${a.assetId} · ${a.category}`,
    meta: [['Risk level', a.riskLevel], ['Latest score', typeof a.healthScore === 'number' ? `${a.healthScore}/100` : 'no inspection recorded'], ['Location', a.location?.coordinates ? `${a.location.coordinates[1]}, ${a.location.coordinates[0]}` : 'not recorded'], ['Generated', stamp()]],
    banner: 'Compiled from stored records only. Scores are inspector-entered observations; nothing in this report is a model prediction.' + (a.isDemo ? ' This asset is DEMO data.' : ''),
    sections: [
      { heading: 'Inspection history', header: ['Date', 'Score', 'Notes'], rows: [...(a.inspections ?? [])].sort((x: any, y: any) => +new Date(y.inspectedAt) - +new Date(x.inspectedAt)).slice(0, 30).map((i: any) => [d(i.inspectedAt), String(i.score), (i.notes ?? '').slice(0, 120)]), empty: 'No inspections recorded.' },
      { heading: 'Incidents', header: ['Date', 'Severity', 'Status', 'Title'], rows: incs.map((i: any) => [d(i.createdAt), i.severity, i.status, i.title]), empty: 'No incidents recorded.' },
      { heading: 'Maintenance', header: ['Created', 'Status', 'Priority', 'Title'], rows: tasks.map((t: any) => [d(t.createdAt), t.status, t.priority, t.title]), empty: 'No maintenance tasks recorded.' },
    ], footer: `Asset ${a.assetId}`,
  });
  await audit(req, 'reports.export', { resource: 'asset', resourceId: String(a._id) });
  send(res, `asset-${a.assetId}`, pdf);
}));

reportsRouter.get('/portfolio.pdf', requirePermission('dashboard:read'), asyncHandler(async (req, res) => {
  const demo = req.query.includeDemo === 'true'; const f = demo ? {} : { isDemo: { $ne: true } };
  const [assets, open]: any[] = await Promise.all([Asset.find(f).select('assetId name category riskLevel healthScore').lean(), Incident.find({ ...f, status: { $in: ['open', 'investigating'] } }).sort({ createdAt: -1 }).limit(40).populate('asset', 'assetId name').lean()]);
  const count = (key: string) => Object.entries(assets.reduce((m: any, a: any) => ({ ...m, [a[key]]: (m[a[key]] ?? 0) + 1 }), {}));
  const worst = assets.filter((a: any) => typeof a.healthScore === 'number').sort((x: any, y: any) => x.healthScore - y.healthScore).slice(0, 15);
  const pdf = await buildPdf({
    title: 'Infrastructure portfolio summary', subtitle: `${assets.length} assets · ${open.length}${open.length === 40 ? '+' : ''} open incidents`,
    meta: [['Scope', demo ? 'includes demo data' : 'real records only (demo data excluded)'], ['Generated', stamp()]],
    banner: 'Counts come directly from stored records. Assets without an inspection score are not ranked.',
    sections: [
      { heading: 'Assets by category', header: ['Category', 'Count'], rows: count('category').map(([k, v]) => [k, String(v)]), empty: 'No assets.' },
      { heading: 'Assets by risk level', header: ['Risk', 'Count'], rows: count('riskLevel').map(([k, v]) => [k, String(v)]), empty: 'No assets.' },
      { heading: 'Lowest inspection scores', header: ['Asset', 'Category', 'Score', 'Risk'], rows: worst.map((a: any) => [`${a.name} (${a.assetId})`, a.category, String(a.healthScore), a.riskLevel]), empty: 'No scored assets.' },
      { heading: 'Open incidents', header: ['Date', 'Severity', 'Asset', 'Title'], rows: open.map((i: any) => [new Date(i.createdAt).toISOString().slice(0, 10), i.severity, i.asset ? `${i.asset.assetId}` : '—', i.title]), empty: 'No open incidents.' },
    ], footer: 'Portfolio summary',
  });
  await audit(req, 'reports.export', { resource: 'portfolio' });
  send(res, 'portfolio-summary', pdf);
}));
