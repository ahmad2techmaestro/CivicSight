import { Router } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { can } from '../../config/roles.js';
import { Asset } from '../../models/Asset.js';
import { Incident } from '../../models/Incident.js';
import { Detection } from '../../models/Detection.js';
import { aiConfigured } from '../detections/aiClient.js';
import { Prediction } from '../../models/Prediction.js';
import { AgentRun } from '../../models/AgentRun.js';
import { AuditLog } from '../../models/AuditLog.js';

export const dashboardRouter = Router();
dashboardRouter.use(authenticate, requirePermission('dashboard:read'));

/**
 * Every figure here is aggregated from the database at request time.
 * Subsystems that arrive in later phases report an explicit `not_configured` state instead of placeholder numbers.
 */
dashboardRouter.get('/summary', asyncHandler(async (req, res) => {
  const [detTotal, detWeek, detLabels, assetTotal, scoredCount, byCategory, byRisk, health, activeIncidents, criticalIncidents, recentIncidents, demoAssets, demoIncidents] = await Promise.all([
    Detection.countDocuments(),
    Detection.countDocuments({ createdAt: { $gte: new Date(Date.now() - 7 * 86_400_000) } }),
    Detection.aggregate([{ $unwind: '$detections' }, { $group: { _id: '$detections.review', n: { $sum: 1 } } }]),
    Asset.countDocuments(),
    Asset.countDocuments({ healthScore: { $gte: 0 } }),
    Asset.aggregate([{ $group: { _id: '$category', count: { $sum: 1 } } }]),
    Asset.aggregate([{ $group: { _id: '$riskLevel', count: { $sum: 1 } } }]),
    Asset.aggregate([{ $match: { healthScore: { $gte: 0 } } }, { $group: { _id: null, total: { $sum: '$healthScore' } } }]),
    Incident.countDocuments({ status: { $in: ['open', 'investigating'] } }),
    Incident.countDocuments({ status: { $in: ['open', 'investigating'] }, severity: 'critical' }),
    Incident.find().sort({ createdAt: -1 }).limit(8).populate('asset', 'assetId name category').lean(),
    Asset.countDocuments({ isDemo: true }),
    Incident.countDocuments({ isDemo: true }),
  ]);

  const recentActivity = can(req.user!.role, 'audit:read')
    ? (await AuditLog.find().sort({ createdAt: -1 }).limit(8).lean()).map((a) => ({ id: String(a._id), action: a.action, actor: a.actorEmail ?? null, at: (a as any).createdAt }))
    : null; // null = not permitted for this role (distinct from "no activity")

  const [predN, runN, awaitingN] = await Promise.all([Prediction.countDocuments({}), AgentRun.countDocuments({}), AgentRun.countDocuments({ status: 'awaiting_approval' })]);
  const predStatus = predN ? { status: 'available', alerts: [], note: `${predN} stored forecast(s). These are model predictions, not observations. Open Predictive Intelligence for methods, confidence and accuracy.` } : { status: 'no_forecasts_yet', alerts: [], note: 'No forecasts have been generated yet. Open Predictive Intelligence to check data readiness.' };
  const agentStatus = runN ? { status: awaitingN ? 'awaiting_approval' : 'available', items: [], note: `${runN} investigation(s) run; ${awaitingN} with proposed actions waiting for a person's decision. See the Agentic AI Center.` } : { status: 'no_investigations_yet', items: [], note: 'No investigations have been run. Start one in the Agentic AI Center.' };
  res.json({
    generatedAt: new Date().toISOString(),
    containsDemoData: demoAssets + demoIncidents > 0,
    assets: {
      total: assetTotal,
      byCategory: Object.fromEntries(byCategory.map((r) => [r._id, r.count])),
      riskDistribution: Object.fromEntries(byRisk.map((r) => [r._id, r.count])),
      averageHealthScore: health[0] && scoredCount > 0 ? Math.round((health[0].total / scoredCount) * 10) / 10 : null,
      scoredAssets: scoredCount,
    },
    incidents: {
      active: activeIncidents,
      critical: criticalIncidents,
      recent: recentIncidents.map((i: any) => ({
        id: String(i._id), title: i.title, severity: i.severity, status: i.status, source: i.source,
        asset: i.asset ? { assetId: i.asset.assetId, name: i.asset.name, category: i.asset.category } : null,
        createdAt: i.createdAt, isDemo: i.isDemo,
      })),
    },
    detections: {
      status: aiConfigured() ? 'service_configured' : 'ai_service_not_configured', total: detTotal, last7d: detWeek,
      review: Object.fromEntries(detLabels.map((r: any) => [r._id, r.n])),
      note: aiConfigured() ? 'Counts are model outputs; "confirmed"/"rejected" reflect human review.' : 'Vision service is not configured on this server. No detections are fabricated.',
    },
    predictions: predStatus, aiInsights: agentStatus,
    recentActivity,
  });
}));

/**
 * Analytics view: condition mix, incident severity/status, period-over-period change and the lowest-health assets.
 * All values are aggregates of stored records. Deltas compare the last `days` with the same-length period before it.
 */
dashboardRouter.get('/insights', asyncHandler(async (req, res) => {
  const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 365);
  const category = typeof req.query.category === 'string' && req.query.category ? req.query.category : undefined;
  const now = Date.now(); const cur = new Date(now - days * 86_400_000); const prev = new Date(now - 2 * days * 86_400_000);
  const assetMatch: Record<string, unknown> = category ? { category } : {};
  const [assets, incCur, incPrev, detCur, detPrev, lowest] = await Promise.all([
    Asset.find(assetMatch).select('condition healthScore category riskLevel').lean(),
    Incident.find({ createdAt: { $gte: cur } }).select('severity status createdAt').lean(),
    Incident.countDocuments({ createdAt: { $gte: prev, $lt: cur } }),
    Detection.countDocuments({ createdAt: { $gte: cur } }),
    Detection.countDocuments({ createdAt: { $gte: prev, $lt: cur } }),
    Asset.find({ ...assetMatch, healthScore: { $gte: 0 } }).sort({ healthScore: 1 }).limit(6).select('assetId name category healthScore riskLevel condition').lean(),
  ]);
  // Condition from the recorded field when present; otherwise banded from the health score (stated in `basis`).
  const band = (a: any) => (a.condition && a.condition !== 'unknown' ? (a.condition === 'critical' ? 'poor' : a.condition) : a.healthScore == null ? 'unknown' : a.healthScore >= 70 ? 'good' : a.healthScore >= 40 ? 'fair' : 'poor');
  const condition: Record<string, number> = { good: 0, fair: 0, poor: 0, unknown: 0 };
  for (const a of assets) condition[band(a)]++;
  const severity: Record<string, number> = { low: 0, medium: 0, high: 0, critical: 0 }; const status: Record<string, number> = {};
  const perDay: Record<string, number> = {}; for (let i = days - 1; i >= 0; i--) perDay[new Date(now - i * 86_400_000).toISOString().slice(0, 10)] = 0;
  for (const i of incCur as any[]) { severity[i.severity]++; status[i.status] = (status[i.status] ?? 0) + 1; const k = new Date(i.createdAt).toISOString().slice(0, 10); if (k in perDay) perDay[k]++; }
  const delta = (c: number, p: number) => (p === 0 ? null : Math.round(((c - p) / p) * 100));
  res.json({
    days, category: category ?? null, generatedAt: new Date().toISOString(),
    conditionBasis: 'Recorded condition if set, otherwise banded from health score (good ≥ 70, fair 40–69, poor < 40).',
    condition, assetsTotal: assets.length,
    incidents: { total: incCur.length, previous: incPrev, deltaPct: delta(incCur.length, incPrev), severity, status, perDay: Object.entries(perDay).map(([date, count]) => ({ date, count })) },
    detections: { total: detCur, previous: detPrev, deltaPct: delta(detCur, detPrev) },
    lowestHealth: lowest.map((a: any) => ({ id: String(a._id), assetId: a.assetId, name: a.name, category: a.category, healthScore: a.healthScore, riskLevel: a.riskLevel })),
    note: 'Percent change is null when the previous period had no records. Nothing here is a forecast.',
  });
}));
