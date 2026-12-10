import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { expensiveLimiter } from '../../middleware/rateLimit.js';
import { HttpError, notFound } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';
import { audit } from '../../utils/audit.js';
import { KnowledgeDoc } from '../../models/Knowledge.js';
import { search } from '../knowledge/search.js';
import { completeWithTools, llmConfigured, type Block, type Msg } from '../agents/llm.js';
import { detectLang, SUGGEST, tr, type Lang } from './i18n.js';
import { plan } from './nlu.js';
import { TOOLS, allowed, runTool, type ToolResult } from './tools.js';
import { analyzeDoc } from './docintel.js';

export const assistantRouter = Router();
assistantRouter.use(authenticate);

assistantRouter.get('/status', requirePermission('dashboard:read'), asyncHandler(async (req, res) => {
  const role = req.user!.role as any;
  res.json({ mode: llmConfigured() ? 'llm_tool_calling' : 'records_only', llm: llmConfigured() ? 'configured' : 'not_configured', languages: ['en', 'hi'], suggestions: SUGGEST,
    tools: TOOLS.map((t) => ({ id: t.id, title: t.title, description: t.description, allowed: allowed(t.id, role) })),
    note: llmConfigured() ? 'A language model chooses which tools to call and phrases the answer. Every number in its wording must appear in the tool results, or that sentence is dropped.' : 'No language model is configured. Questions are matched to the same data tools by a keyword router (English, Hindi, Hinglish) and answered from records. No sentence is generated.' });
}));

const askSchema = z.object({ question: z.string().trim().min(2).max(500), lang: z.enum(['auto', 'en', 'hi']).default('auto'), context: z.object({ tool: z.string(), args: z.record(z.string(), z.unknown()).default({}) }).nullish(), useLlm: z.boolean().default(true) });
const NUM = /\d[\d,]*(?:\.\d+)?/g; const norm = (s: string) => s.replace(/,/g, '');
/** Keep only sentences whose numbers all occur in the tool results. */
export function validateAnswer(text: string, results: ToolResult[]) {
  const corpus = norm(JSON.stringify(results.map((r) => [r.summary, r.facts, r.table?.rows, r.markdown])));
  const sentences = text.split(/(?<=[.!?।])\s+/).map((s) => s.trim()).filter(Boolean); let dropped = 0; const kept: string[] = [];
  for (const s of sentences) { const nums = (norm(s).match(NUM) ?? []); if (nums.every((n) => corpus.includes(n))) kept.push(s); else dropped++; }
  return { text: kept.join(' '), dropped };
}

assistantRouter.post('/ask', requirePermission('dashboard:read'), expensiveLimiter('assistant', 60), validateBody(askSchema), asyncHandler(async (req, res) => {
  const b = req.body as z.infer<typeof askSchema>; const lang: Lang = b.lang === 'auto' ? detectLang(b.question) : b.lang; const role = req.user!.role as any; const ctx = { role, userId: req.user!.id, lang };
  const base = { lang, mode: 'records_only' as 'records_only' | 'llm_tool_calling', plan: null as null | { tool: string; args: Record<string, unknown>; via: string }, results: [] as ToolResult[], answer: null as string | null, answerStatus: 'not_requested' as string, note: '' };
  if (llmConfigured() && b.useLlm) {
    const defs = TOOLS.filter((t) => allowed(t.id, role)).map((t) => ({ name: t.id, description: t.description, input_schema: (({ $schema, ...r }: any) => r)(z.toJSONSchema(t.schema)) }));
    const system = `You are the CivicSight City Assistant for city infrastructure managers. Call the provided tools to fetch data; never answer data questions from memory. Reply in ${lang === 'hi' ? 'Hindi (Devanagari)' : 'English'}. Use only numbers that tools returned. At most 5 sentences. If tools return nothing relevant, say so plainly. Say that figures are from recorded data and that predictions are not facts.`;
    const msgs: Msg[] = [{ role: 'user', content: b.question }]; const results: ToolResult[] = []; let final = '';
    try {
      for (let i = 0; i < 4; i++) {
        const r = await completeWithTools(system, msgs, defs); const uses = r.content.filter((x): x is Extract<Block, { type: 'tool_use' }> => x.type === 'tool_use');
        if (!uses.length) { final = r.content.filter((x): x is Extract<Block, { type: 'text' }> => x.type === 'text').map((x) => x.text).join(' '); break; }
        msgs.push({ role: 'assistant', content: r.content }); const out: Block[] = [];
        for (const u of uses) { const t = await runTool(u.name, u.input, ctx); if (t.ok) { results.push(t.result); out.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify({ summary: t.result.summary, facts: t.result.facts, rows: t.result.table?.rows?.slice(0, 15), sources: t.result.sources.map((s) => s.excerpt) }).slice(0, 6000) }); } else out.push({ type: 'tool_result', tool_use_id: u.id, content: t.message, is_error: true }); }
        msgs.push({ role: 'user', content: out });
      }
      const v = validateAnswer(final, results); await audit(req, 'assistant.ask', { resource: 'assistant', metadata: { mode: 'llm', tools: results.map((r) => r.tool), lang, chars: b.question.length } });
      return res.json({ ...base, mode: 'llm_tool_calling', results, answer: v.text || null, answerStatus: !final ? 'failed' : v.text ? 'ok' : 'rejected', note: !final ? 'The model returned no text; the tool results are shown.' : v.dropped ? `${v.dropped} sentence(s) removed because they contained numbers not found in the tool results.` : 'Generated from the tool results shown. Verify before acting.' });
    } catch (e) { base.note = `The language model was unavailable (${(e as Error).message}); answered from records instead.`; }
  }
  const p = plan(b.question, b.context ?? null, lang);
  if (!p) { const k = await search(b.question, 3).catch(() => null); const r = await runTool('knowledge_answer', { question: b.question }, ctx); await audit(req, 'assistant.ask', { resource: 'assistant', metadata: { mode: 'rules', tool: null, lang } });
    return res.json({ ...base, results: r.ok && k?.hits.length ? [r.result] : [], note: `${base.note} ${tr(lang).unmatched}`.trim() }); }
  const t = await runTool(p.tool, p.args, ctx);
  if (!t.ok) throw new HttpError(t.code === 'denied' ? 403 : 400, t.message, t.code === 'denied' ? 'FORBIDDEN' : 'BAD_REQUEST');
  await audit(req, 'assistant.ask', { resource: 'assistant', metadata: { mode: 'rules', tool: p.tool, lang, chars: b.question.length } });
  res.json({ ...base, plan: p, results: [t.result], note: base.note || (llmConfigured() ? '' : 'Answered from records by keyword routing; no language model is configured, so no sentence was generated.') });
}));

// ───── Document intelligence over the knowledge base ─────
assistantRouter.get('/documents/:id/analysis', requirePermission('dashboard:read'), asyncHandler(async (req, res) => {
  const doc: any = await KnowledgeDoc.findById(oid(req.params.id)).lean(); if (!doc) throw notFound('Document not found');
  const a = await analyzeDoc(String(doc._id)); if (!a) throw notFound('This document has no indexed text');
  res.json({ document: { id: String(doc._id), title: doc.title, publisher: doc.publisher, docType: doc.docType, licence: doc.licence }, ...a });
}));
assistantRouter.post('/documents/:id/ask', requirePermission('dashboard:read'), expensiveLimiter('assistant', 60), validateBody(z.object({ question: z.string().trim().min(3).max(500) })), asyncHandler(async (req, res) => {
  const doc: any = await KnowledgeDoc.findById(oid(req.params.id)).lean(); if (!doc) throw notFound('Document not found');
  const k = await search(req.body.question, 25); const hits = k.hits.filter((h) => h.doc.id === String(doc._id)).slice(0, 4);
  res.json({ document: doc.title, retrieval: k.mode, passages: hits.map((h) => ({ citation: h.citation, text: h.chunk.text })), note: hits.length ? 'Passages are quoted from this document. They are retrieved, not generated.' : 'No passage in this document matches the question.' });
}));
