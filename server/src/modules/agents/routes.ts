import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { can } from '../../config/roles.js';
import { AgentRun } from '../../models/AgentRun.js';
import { Asset } from '../../models/Asset.js';
import { MaintenanceTask } from '../../models/MaintenanceTask.js';
import { KnowledgeDoc } from '../../models/Knowledge.js';
import { HttpError, badRequest, notFound } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';
import { pageParams } from '../../utils/pagination.js';
import { audit } from '../../utils/audit.js';
import { enqueue, queuesEnabled, registerHandler } from '../../queue/index.js';
import { publishEvent } from '../../realtime/events.js';
import { aiConfigured } from '../detections/aiClient.js';
import { logger } from '../../utils/logger.js';
import { ROSTER, planFor, runInvestigation } from './graph.js';
import { Detection } from '../../models/Detection.js';
import { nearbyEntities } from './tools.js';
import { llmConfigured } from './llm.js';
import { expensiveLimiter } from '../../middleware/rateLimit.js';

registerHandler('investigate', async ({ runId }: { runId: string }) => {
  try { await runInvestigation(runId); }
  catch (e) { logger.error({ err: e, runId }, 'investigation crashed'); await AgentRun.updateOne({ _id: runId }, { status: 'failed', error: (e as Error).message }); }
});

/** How each graph node maps to the team described to users. Tools are what the node actually calls. */
const TEAM: Record<string, { role: string; does: string; tools: string[]; needs?: string }> = {
  analysis: { role: 'Inspection Agent', does: 'Reads inspections, incidents and repairs for the asset.', tools: ['MongoDB records'] },
  detection: { role: 'Vision Agent', does: 'Summarises damage found (and reviewed) in linked photos and videos.', tools: ['Detection results'] },
  geospatial: { role: 'GIS Agent', does: 'Finds nearby assets, incidents and geofences.', tools: ['PostGIS / Mongo scan'] },
  traffic: { role: 'Traffic Agent', does: 'Reads vehicle counts from analysed footage.', tools: ['Detection traffic data'] },
  evidence_research: { role: 'Evidence Agent', does: 'Gets recorded weather evidence and cites guidance from the knowledge base (RAG).', tools: ['Weather evidence', 'Knowledge search'], needs: 'analytics:read' },
  risk_analysis: { role: 'Risk Analysis Agent', does: 'Scores deterioration, failure, flood and severity with the prototype risk model.', tools: ['Risk model service'], needs: 'analytics:read' },
  predictive: { role: 'Prediction Agent', does: 'Projects the health score from inspection history.', tools: ['Forecast service'], needs: 'analytics:read' },
  synthesis: { role: 'Synthesis step', does: 'Derives cause statements only where specific findings support them.', tools: [] },
  maintenance_planning: { role: 'Maintenance Agent', does: 'Drafts repair recommendations. Nothing is created without approval.', tools: ['Maintenance records'] },
  alert: { role: 'Alert Agent', does: 'Proposes a notification for critical situations. A person sends it.', tools: ['Notification proposal'] },
  supervisor_verify: { role: 'Supervisor Agent', does: 'Routes the specialists, then cross-checks their results before the report.', tools: ['LangGraph supervisor'] },
  civic_report: { role: 'Report Agent', does: 'Assembles the cited report.', tools: [] },
};
/** Decisions live in `claims` (atomic, per action); merge them over the proposed actions for display. */
const view = (r: any) => { const o = r.toObject ? r.toObject() : r; const c = o.claims ?? {}; o.proposedActions = (o.proposedActions ?? []).map((a: any) => c[a.id] ? { ...a, status: c[a.id].status, decidedBy: c[a.id].by, decidedAt: c[a.id].at, note: c[a.id].note, resultRef: c[a.id].resultRef, error: c[a.id].error } : a); return o; };
export const agentsRouter = Router();
agentsRouter.use(authenticate);

agentsRouter.get('/status', requirePermission('agents:run'), asyncHandler(async (req, res) => {
  const role = req.user!.role as any;
  res.json({
    orchestration: 'langgraph_supervisor', execution: queuesEnabled() ? 'queued_worker' : 'inline',
    agents: [...ROSTER, 'supervisor_verify', 'civic_report'].map((id) => ({ id, ...(TEAM[id] ?? {}) })),
    dependencies: { llm: llmConfigured() ? 'configured' : 'not_configured', analyticsService: aiConfigured() ? 'configured' : 'not_configured', knowledgeDocuments: await KnowledgeDoc.countDocuments() },
    canApprove: can(role, 'agents:approve'),
    guardrails: ['Agents only propose actions; a person must approve each one.', 'Approved maintenance tasks are created as "proposed" and still need maintenance approval.', 'Findings are classified; unsupported explanations are downgraded.', 'External data is fetched only when the requester explicitly allows it.'],
  });
}));

const startBody = z.object({ assetId: z.string(), question: z.string().trim().min(5).max(1000).default('Why does this asset keep getting damaged?'), allowExternalFetch: z.boolean().default(false), useLlm: z.boolean().default(true) });
agentsRouter.post('/investigations', requirePermission('agents:run'), expensiveLimiter('agents', 20), asyncHandler(async (req, res) => {
  const p = startBody.safeParse(req.body); if (!p.success) throw badRequest('Invalid request', p.error.flatten().fieldErrors);
  const asset = await Asset.findById(oid(p.data.assetId)).select('_id'); if (!asset) throw notFound('Asset not found');
  const { intent, plan } = planFor(p.data.question);
  const run = await AgentRun.create({ question: p.data.question, asset: asset._id, requestedBy: req.user!.id, requesterRole: req.user!.role, status: 'queued', options: { allowExternalFetch: p.data.allowExternalFetch, useLlm: p.data.useLlm }, intent, plan });
  await audit(req, 'agents.investigate', { resource: 'agent_run', resourceId: run.id, metadata: { asset: p.data.assetId } });
  const r = await enqueue('investigate', { runId: run.id });
  const fresh = await AgentRun.findById(run.id).lean();
  res.status(202).json({ ...fresh, execution: r.mode });
}));

/** Citizen/field photo workflow: start from an analysed upload. The asset is the one linked to it, else the nearest asset within 150 m of its GPS. */
agentsRouter.post('/investigations/from-detection', requirePermission('agents:run'), expensiveLimiter('agents', 20), asyncHandler(async (req, res) => {
  const p = z.object({ detectionId: z.string(), question: z.string().trim().min(5).max(1000).default('Assess the damage in this photo and recommend next steps.'), allowExternalFetch: z.boolean().default(false), useLlm: z.boolean().default(true) }).safeParse(req.body);
  if (!p.success) throw badRequest('Invalid request', p.error.flatten().fieldErrors);
  const det: any = await Detection.findById(oid(p.data.detectionId, 'detectionId')).lean(); if (!det) throw notFound('Upload not found');
  if (det.status !== 'completed') throw new HttpError(409, 'This upload has not finished analysis yet', 'CONFLICT');
  let assetId: string | undefined = det.asset ? String(det.asset) : undefined; let located = det.asset ? 'linked' : '';
  if (!assetId && det.gps?.latitude !== undefined) { const n = await nearbyEntities(det.gps.longitude, det.gps.latitude, 150); if (n.assets[0]) { assetId = n.assets[0].id; located = `nearest asset, ${n.assets[0].distanceMeters} m from the photo's GPS`; } }
  if (!assetId) throw new HttpError(422, det.gps?.latitude === undefined ? 'The upload has no linked asset and no GPS, so the agents cannot tell where it is. Link it to an asset first.' : 'No asset is recorded within 150 m of the upload\'s GPS. Link it to an asset first.', 'UNPROCESSABLE');
  const asset = await Asset.findById(assetId).select('_id'); if (!asset) throw notFound('Asset not found');
  const { intent, plan } = planFor(p.data.question);
  const run = await AgentRun.create({ question: p.data.question, asset: asset._id, requestedBy: req.user!.id, requesterRole: req.user!.role, status: 'queued', options: { allowExternalFetch: p.data.allowExternalFetch, useLlm: p.data.useLlm }, intent, plan, origin: { kind: 'detection', detection: det._id } });
  await audit(req, 'agents.investigate', { resource: 'agent_run', resourceId: run.id, metadata: { asset: String(asset._id), detection: p.data.detectionId, located } });
  const r = await enqueue('investigate', { runId: run.id });
  res.status(202).json({ ...(await AgentRun.findById(run.id).lean()), execution: r.mode, located });
}));

agentsRouter.get('/investigations', requirePermission('agents:run'), asyncHandler(async (req, res) => {
  const { page, limit, skip } = pageParams(req.query);
  const f: Record<string, unknown> = {}; if (typeof req.query.status === 'string') f.status = req.query.status; if (typeof req.query.assetId === 'string') f.asset = oid(req.query.assetId);
  const [items, total] = await Promise.all([AgentRun.find(f).sort({ createdAt: -1 }).skip(skip).limit(limit).select('question asset status intent createdAt updatedAt requestedBy proposedActions.id proposedActions.type claims narrative.status').populate('asset', 'name assetId').lean(), AgentRun.countDocuments(f)]);
  res.json({ items, total, page, limit });
}));

agentsRouter.get('/investigations/:id', requirePermission('agents:run'), asyncHandler(async (req, res) => {
  const run = await AgentRun.findById(oid(req.params.id)).populate('asset', 'name assetId category').lean(); if (!run) throw notFound('Investigation not found');
  res.json(view(run));
}));

agentsRouter.post('/investigations/:id/resume', requirePermission('agents:run'), asyncHandler(async (req, res) => {
  const run = await AgentRun.findById(oid(req.params.id)); if (!run) throw notFound('Investigation not found');
  if (run.status === 'running' && run.lastHeartbeat && Date.now() - +run.lastHeartbeat < 120_000) throw new HttpError(409, 'Investigation is still running', 'CONFLICT');
  if (run.status === 'completed' || run.status === 'awaiting_approval') throw new HttpError(409, 'Investigation already finished', 'CONFLICT');
  run.status = 'queued'; await run.save();
  await enqueue('investigate', { runId: run.id });
  res.status(202).json(await AgentRun.findById(run.id).lean());
}));

const decision = z.object({ decision: z.enum(['approve', 'reject']), note: z.string().trim().max(500).optional() });
agentsRouter.post('/investigations/:id/actions/:actionId/decision', requirePermission('agents:approve'), asyncHandler(async (req, res) => {
  const p = decision.safeParse(req.body); if (!p.success) throw badRequest('Invalid decision', p.error.flatten().fieldErrors);
  const run = await AgentRun.findById(oid(req.params.id)).lean(); if (!run) throw notFound('Investigation not found');
  const a: any = (run.proposedActions as any[]).find((x) => x.id === req.params.actionId); if (!a) throw notFound('Action not found');
  // Atomic claim: only one caller can move the action out of "pending", so a double click or two approvers can never execute it twice.
  const key = `claims.${a.id}`;
  const claim = await AgentRun.updateOne({ _id: run._id, [key]: { $exists: false } }, { $set: { [key]: { by: req.user!.id, at: new Date(), note: p.data.note, status: p.data.decision === 'approve' ? 'approved' : 'rejected' } } });
  if (claim.modifiedCount === 0 && claim.matchedCount === 0) throw new HttpError(409, 'Action was already decided', 'CONFLICT');
  let final: Record<string, unknown> = {};
  if (p.data.decision === 'approve') {
    try {
      if (a.type === 'maintenance_task') {
        if (!can(req.user!.role as any, 'maintenance:write')) throw new HttpError(403, 'You cannot create maintenance tasks', 'FORBIDDEN');
        const t = await MaintenanceTask.create({ asset: a.payload.assetId, title: a.payload.title, description: a.payload.description, priority: a.payload.priority, status: 'proposed', createdBy: req.user!.id });
        final = { [`${key}.status`]: 'executed', [`${key}.resultRef`]: `MaintenanceTask:${t.id}` };
      } else if (a.type === 'notification') {
        await publishEvent({ type: 'agent.notice', severity: a.payload.severity ?? 'high', title: a.payload.title, body: a.payload.body, link: `/agents?run=${run._id}`, data: { runId: String(run._id), assetId: a.payload.assetId }, notify: { roles: a.payload.roles, dedupeKey: `agent:${run._id}:${a.id}` } });
        final = { [`${key}.status`]: 'executed', [`${key}.resultRef`]: 'notification' };
      }
    } catch (e) { final = { [`${key}.status`]: 'failed', [`${key}.error`]: (e as Error).message }; }
    if (Object.keys(final).length) await AgentRun.updateOne({ _id: run._id }, { $set: final });
  }
  const fresh = await AgentRun.findById(run._id);
  const fv = view(fresh);
  if (fresh && !fv.proposedActions.some((x: any) => x.status === 'pending') && fresh.status === 'awaiting_approval') { fresh.status = (fresh.steps as any[]).some((s) => s.status === 'failed') ? 'partial' : 'completed'; await fresh.save(); }
    await audit(req, `agents.action.${p.data.decision}`, { resource: 'agent_run', resourceId: String(run._id), metadata: { action: a.id, type: a.type, result: a.status } });
  res.json(view(fresh!));
}));
