import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { AgentRun, FINDING_CLASSES } from '../../models/AgentRun.js';
import { Asset } from '../../models/Asset.js';
import { logger } from '../../utils/logger.js';
import * as A from './agents.js';
import { complete, llmConfigured } from './llm.js';
import { buildReport } from './report.js';
import type { AgentOut, Ctx, Finding, Proposal, Reference } from './types.js';
import { env } from '../../config/env.js';

export const ROSTER = ['analysis', 'detection', 'geospatial', 'traffic', 'evidence_research', 'risk_analysis', 'predictive', 'synthesis', 'maintenance_planning', 'alert'] as const;
const FN: Record<string, (c: Ctx) => Promise<AgentOut> | AgentOut> = { analysis: A.analysis, detection: A.detection, geospatial: A.geospatial, traffic: A.traffic, evidence_research: A.evidenceResearch, risk_analysis: A.riskAnalysis, predictive: A.predictive, synthesis: A.deriveFactors, maintenance_planning: A.maintenancePlanning, alert: A.alerting };

/** Deterministic keyword intent router: decides which specialists the supervisor dispatches. */
export function planFor(question: string): { intent: string; plan: string[] } {
  const q = question.toLowerCase();
  if (/(forecast|predict|future|deteriorat|will .* (fail|worsen))/.test(q)) return { intent: 'forecast', plan: ['analysis', 'risk_analysis', 'predictive', 'synthesis', 'maintenance_planning'] };
  if (/(traffic|vehicle|load|congestion)/.test(q) && !/(why|repeat|recurr|damage)/.test(q)) return { intent: 'traffic', plan: ['analysis', 'traffic', 'synthesis'] };
  return { intent: 'investigate', plan: [...ROSTER] };
}

const S = Annotation.Root({
  tried: Annotation<string[]>({ reducer: (a, b) => [...a, ...b], default: () => [] }),
  next: Annotation<string>({ reducer: (_a, b) => b, default: () => '' }),
});

/** Guardrails applied to every finding before it is stored. */
export function validateFindings(raw: NonNullable<AgentOut['findings']>, existingIds: Set<string>) {
  const kept: typeof raw = []; const notes: string[] = [];
  for (const f of raw) {
    if (!(FINDING_CLASSES as readonly string[]).includes(f.cls)) { notes.push('finding with unknown class dropped'); continue; }
    if (!f.text?.trim()) continue;
    const support = (f.support ?? []).filter((s) => s.type !== 'finding' || existingIds.has(s.id));
    let cls = f.cls;
    if (cls === 'probable_explanation' && support.length === 0) { cls = 'unverified_hypothesis'; notes.push('unsupported explanation downgraded to hypothesis'); }
    if (cls === 'verified_fact' && support.length === 0) { cls = 'historical_observation'; notes.push('unsupported fact downgraded'); }
    kept.push({ ...f, cls, support });
  }
  return { kept, notes };
}

export type Check = { id: string; label: string; status: 'pass' | 'warn' | 'fail'; detail: string };
/** Supervisor verification: deterministic cross-checks over what the specialists produced. It never edits findings; it reports what a reviewer should look at first. */
export function verify(findings: Finding[], gaps: { agent: string; reason: string }[], props: Proposal[], steps: { agent: string; status?: string }[]) {
  const checks: Check[] = []; const ids = new Set(findings.map((f) => f.id)); const byId = new Map(findings.map((f) => [f.id, f]));
  const bad = steps.filter((s) => s.status === 'failed'); const skipped = steps.filter((s) => s.status === 'skipped');
  checks.push({ id: 'agents_ran', label: 'Specialists completed', status: bad.length ? 'fail' : skipped.length ? 'warn' : 'pass', detail: bad.length ? `Failed: ${bad.map((s) => s.agent).join(', ')}.` : skipped.length ? `Skipped for permissions: ${skipped.map((s) => s.agent).join(', ')}.` : 'Every dispatched agent returned.' });
  const dangling = props.flatMap((p) => p.supportFindings.filter((id) => !ids.has(id)).map((id) => `${p.id}→${id}`));
  const unsupported = props.filter((p) => p.supportFindings.length === 0).map((p) => p.id);
  checks.push({ id: 'citations', label: 'Every proposal cites existing findings', status: dangling.length || unsupported.length ? 'fail' : 'pass', detail: dangling.length || unsupported.length ? `Problem: ${[...dangling, ...unsupported.map((x) => `${x} has no support`)].join(', ')}.` : props.length ? `${props.length} proposal(s) all cite findings that exist.` : 'No proposals to check.' });
  const weak = props.filter((p) => p.supportFindings.length && p.supportFindings.every((id) => ['model_prediction', 'unverified_hypothesis'].includes(byId.get(id)?.cls ?? '')));
  checks.push({ id: 'basis', label: 'Proposals rest on more than a prediction', status: weak.length ? 'warn' : 'pass', detail: weak.length ? `${weak.map((p) => p.id).join(', ')} rest only on model predictions or hypotheses. Confirm with an inspection before approving.` : 'Each proposal has at least one record-based finding behind it.' });
  const fact = findings.filter((f) => f.cls === 'verified_fact' || f.cls === 'historical_observation').length; const pred = findings.filter((f) => f.cls === 'model_prediction').length;
  checks.push({ id: 'evidence_mix', label: 'Records back the predictions', status: fact === 0 && pred > 0 ? 'warn' : 'pass', detail: fact === 0 && pred > 0 ? `${pred} prediction(s) but no recorded fact or observation to compare against.` : `${fact} record-based finding(s), ${pred} prediction(s).` });
  const decl = findings.find((f) => /^PREDICTION/.test(f.text) && /Trend would cross/.test(f.text)); const stable = findings.find((f) => /^PROTOTYPE RISK/.test(f.text) && /deterioration 30 d index \d+\/100 \(low\)/.test(f.text));
  checks.push({ id: 'consistency', label: 'Forecast and risk model agree', status: decl && stable ? 'warn' : 'pass', detail: decl && stable ? `The inspection trend forecast (${decl.id}) projects decline while the risk model rates deterioration low (${stable.id}). They use different evidence; a person should look at both.` : 'No contradiction between the trend forecast and the risk model.' });
  const worst = checks.some((c) => c.status === 'fail') ? 'fail' : checks.some((c) => c.status === 'warn') ? 'warn' : 'pass';
  return { checks, verdict: worst === 'pass' ? 'consistent' : worst === 'warn' ? 'review_recommended' : 'needs_attention', generatedAt: new Date() };
}

export async function runInvestigation(runId: string) {
  const first = await AgentRun.findById(runId); if (!first) return;
  const asset: any = await Asset.findById(first.asset).lean();
  const plan = first.plan.length ? [...first.plan] : planFor(first.question).plan;
  if (!first.plan.length) { first.plan = plan as any; first.intent = planFor(first.question).intent; }
  first.status = 'running'; first.error = undefined; first.lastHeartbeat = new Date(); await first.save();

  let findings = (first.findings ?? []) as Finding[]; let gaps = (first.gaps ?? []) as any[]; let refs = (first.references ?? []) as Reference[]; let props = (first.proposedActions ?? []) as Proposal[];
  const nextId = (p: string, arr: { id: string }[]) => `${p}${arr.reduce((m, x) => Math.max(m, Number(x.id.slice(1)) || 0), 0) + 1}`;
  const ctx = (): Ctx => ({ runId, assetId: String(first.asset), userId: String(first.requestedBy), role: first.requesterRole ?? '', question: first.question, options: { allowExternalFetch: !!first.options?.allowExternalFetch, useLlm: first.options?.useLlm !== false }, findings });
  const doneSet = () => new Set<string>(first.done as string[]);
  const step = (name: string) => { let s = (first.steps as any[]).find((x) => x.agent === name); if (!s) { (first.steps as any[]).push({ agent: name }); s = (first.steps as any[])[first.steps.length - 1]; } return s; };

  const persist = async () => { first.findings = findings as any; first.gaps = gaps; first.references = refs as any; first.proposedActions = props as any; first.lastHeartbeat = new Date(); first.markModified('steps'); first.markModified('findings'); first.markModified('gaps'); first.markModified('references'); first.markModified('proposedActions'); await first.save(); };

  const agentNode = (name: string) => async () => {
    const s = step(name); Object.assign(s, { status: 'running', startedAt: new Date(), error: undefined }); await persist();
    let out: AgentOut | null = null; let err: Error | null = null; let attempts = 0; let skipped = false;
    for (attempts = 1; attempts <= 3; attempts++) {
      try { out = await FN[name](ctx()); err = null; break; }
      catch (e) { if (e instanceof A.Skip) { skipped = true; gaps.push({ agent: name, reason: e.message }); out = null; err = null; break; } err = e as Error; logger.warn({ run: runId, agent: name, attempt: attempts, err: err.message }, 'agent attempt failed'); }
    }
    s.attempts = Math.min(attempts, 3); s.finishedAt = new Date();
    if (skipped) { s.status = 'skipped'; s.summary = 'skipped (permission)'; first.done.push(name); }
    else if (err || !out) { s.status = 'failed'; s.error = err?.message ?? 'no output'; gaps.push({ agent: name, reason: `Agent failed after ${s.attempts} attempts: ${s.error}. Its findings are missing.` }); }
    else {
      const ids = new Set(findings.map((f) => f.id)); const v = validateFindings(out.findings ?? [], ids);
      for (const f of v.kept) findings.push({ ...f, id: nextId('F', findings), agent: name });
      for (const g of out.gaps ?? []) gaps.push({ agent: name, reason: g });
      for (const n of v.notes) gaps.push({ agent: name, reason: `Guardrail: ${n}.` });
      for (const r of out.references ?? []) refs.push({ ...r, id: nextId('R', refs) });
      for (const p of out.proposals ?? []) props.push({ ...p, id: nextId('P', props), status: 'pending' });
      s.status = 'ok'; s.summary = out.summary; first.done.push(name);
    }
    await persist();
    return { tried: [name] };
  };

  const g = new StateGraph(S).addNode('supervisor', (st) => { const d = doneSet(); const t = new Set(st.tried); return { next: plan.find((p) => !d.has(p) && !t.has(p)) ?? 'finalize' }; });
  for (const n of ROSTER) g.addNode(n, agentNode(n));
  g.addNode('finalize', async () => ({}));
  g.addEdge(START, 'supervisor');
  g.addConditionalEdges('supervisor', (st) => st.next, [...ROSTER, 'finalize'] as any);
  for (const n of ROSTER) g.addEdge(n as any, 'supervisor');
  g.addEdge('finalize' as any, END);
  await g.compile().invoke({}, { recursionLimit: 60 });

  // Supervisor verification (deterministic): runs after every specialist, before the report is written.
  const vs = step('supervisor_verify'); Object.assign(vs, { status: 'running', startedAt: new Date() });
  const verification = verify(findings, gaps, props, first.steps as any[]);
  (first as any).verification = verification; first.markModified('verification');
  Object.assign(vs, { status: 'ok', finishedAt: new Date(), attempts: 1, summary: verification.verdict });

  // Civic Report Agent (deterministic)
  const rs = step('civic_report'); Object.assign(rs, { status: 'running', startedAt: new Date() });
  first.report = { markdown: buildReport({ runId, asset, question: first.question, findings, gaps, references: refs, proposals: props, steps: first.steps as any[], verification }), generatedAt: new Date() } as any;
  Object.assign(rs, { status: 'ok', finishedAt: new Date(), attempts: 1, summary: 'report assembled' });
  await persist();

  // Optional LLM narrative: constrained to cited findings, validated, never replaces the deterministic report.
  if (first.options?.useLlm !== false) {
    if (!llmConfigured()) first.narrative = { status: 'not_configured', note: 'No LLM key is configured; showing the deterministic report only.' } as any;
    else { try { first.narrative = await narrative(findings, gaps, first.question) as any; } catch (e) { first.narrative = { status: 'failed', note: (e as Error).message } as any; } }
  } else first.narrative = { status: 'not_requested' } as any;

  const anyFailed = (first.steps as any[]).some((s) => s.status === 'failed');
  first.status = props.some((p) => p.status === 'pending') ? 'awaiting_approval' : anyFailed ? 'partial' : 'completed';
  await persist();
}

export async function narrative(findings: Finding[], gaps: { agent: string; reason: string }[], question: string) {
  const ids = new Set(findings.map((f) => f.id));
  const sys = 'You summarise an infrastructure investigation for a city manager. Use ONLY the numbered findings given. Every sentence must end with one or more citations like [F3]. Do not add numbers, causes or recommendations that are not in the findings. Keep predictions and hypotheses worded as such. Max 6 sentences.';
  const user = `Question: ${question}\n\nFindings:\n${findings.map((f) => `[${f.id}] (${f.cls}) ${f.text}`).join('\n')}\n\nKnown gaps:\n${gaps.map((x) => `- ${x.reason}`).join('\n')}`;
  const text = await complete(sys, user, 600);
  const corpus = findings.map((f) => f.text).join(' ');
  const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z])/).map((s) => s.trim()).filter(Boolean);
  const kept: string[] = []; let dropped = 0;
  for (const s of sentences) {
    const cites = [...s.matchAll(/\[(F\d+)\]/g)].map((m) => m[1]);
    const nums = (s.replace(/\[F\d+\]/g, '').match(/\d+(?:\.\d+)?/g) ?? []);
    if (!cites.length || cites.some((c) => !ids.has(c)) || nums.some((n) => !corpus.includes(n))) { dropped++; continue; }
    kept.push(s);
  }
  if (!kept.length) return { status: 'rejected', model: env.LLM_MODEL, note: 'The model output failed validation (uncited or unsupported statements) and was discarded.' };
  return { status: 'ok', model: env.LLM_MODEL, text: kept.join(' '), note: dropped ? `${dropped} sentence(s) removed by validation.` : undefined };
}
