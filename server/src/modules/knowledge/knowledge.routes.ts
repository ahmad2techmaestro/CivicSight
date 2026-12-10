import { expensiveLimiter } from '../../middleware/rateLimit.js';
import { Router } from 'express';
import crypto from 'node:crypto';
import multer from 'multer';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { DOC_TYPES, KnowledgeChunk, KnowledgeDoc } from '../../models/Knowledge.js';
import { HttpError, badRequest, notFound } from '../../utils/errors.js';
import { oid } from '../../utils/objectId.js';
import { pageParams } from '../../utils/pagination.js';
import { audit } from '../../utils/audit.js';
import { chunkText, embed, embeddingsConfigured, search, tokenize } from './search.js';
import * as qdrant from './qdrant.js';
import { env } from '../../config/env.js';

export const knowledgeRouter = Router();
knowledgeRouter.use(authenticate);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 1024 * 1024, files: 1, fields: 12 } });
const MAX_CHUNKS = 400;

async function vectorIndex(expected: number) {
  if (!qdrant.qdrantConfigured()) return { engine: 'in_process', status: 'qdrant_not_configured', note: 'Vectors are searched inside the API process. Set QDRANT_URL to use a Qdrant vector database.' };
  try {
    const i = await qdrant.collectionInfo();
    if (i.status === 'missing') return { engine: 'qdrant', status: 'collection_missing', collection: env.QDRANT_COLLECTION, points: 0, expectedPoints: expected, note: 'Nothing has been indexed yet. Run a reindex to load existing vectors.' };
    return { engine: 'qdrant', status: i.points >= expected ? 'in_sync' : 'behind', collection: env.QDRANT_COLLECTION, points: i.points, expectedPoints: expected, dimension: i.dimension,
      note: i.points >= expected ? undefined : `${expected - i.points} stored vectors are not in Qdrant yet. Run a reindex.` };
  } catch (e) { return { engine: 'qdrant', status: 'unreachable', collection: env.QDRANT_COLLECTION, error: (e as Error).message, note: 'Searches fall back to the in-process vector search while Qdrant is unreachable.' }; }
}

knowledgeRouter.get('/status', requirePermission('incidents:read'), asyncHandler(async (_req, res) => {
  const [docs, chunks, vec] = await Promise.all([KnowledgeDoc.countDocuments(), KnowledgeChunk.countDocuments(), KnowledgeChunk.countDocuments({ 'embedding.0': { $exists: true } })]);
  const emb = embeddingsConfigured();
  res.json({ documents: docs, chunks, chunksWithEmbeddings: vec, retrieval: !emb ? 'bm25_only' : qdrant.qdrantConfigured() ? 'hybrid_bm25_plus_qdrant' : 'hybrid_bm25_plus_embeddings', embeddings: emb ? 'configured' : 'not_configured',
    vectorIndex: emb ? await vectorIndex(vec) : { engine: 'none', status: 'embeddings_not_configured', note: qdrant.qdrantConfigured() ? 'Qdrant is configured but has nothing to hold until an embeddings provider is set (EMBEDDINGS_URL, EMBEDDINGS_MODEL).' : 'Keyword search only. Vector search needs an embeddings provider.' },
    supportedFormats: ['.txt', '.md', 'text-based .pdf', 'pasted text'], notSupported: ['scanned/image-only PDFs (no OCR)', 'Word documents (convert to text or PDF first)'],
    note: 'The knowledge base starts empty and contains only documents your team ingests. Nothing is bundled or assumed.' });
}));


const MAX_PDF_PAGES = 300;
/** Text-layer extraction only (pdf.js via unpdf). Scanned PDFs have no text layer and are refused rather than guessed at. */
async function pdfText(buf: Buffer): Promise<string> {
  if (buf.subarray(0, 5).toString() !== '%PDF-') throw new HttpError(415, 'File is not a PDF', 'UNSUPPORTED_MEDIA');
  const { getDocumentProxy, extractText } = await import('unpdf');
  let pdf: any;
  try { pdf = await getDocumentProxy(new Uint8Array(buf)); } catch { throw new HttpError(422, 'The PDF could not be read (corrupt or encrypted)', 'PDF_UNREADABLE'); }
  try {
    if (pdf.numPages > MAX_PDF_PAGES) throw new HttpError(413, `PDF has too many pages (max ${MAX_PDF_PAGES})`, 'TOO_LARGE');
    const { text } = await extractText(pdf, { mergePages: true }); const t = String(text).replace(/[ \t]+\n/g, '\n').trim();
    if (t.replace(/\s/g, '').length < 50) throw new HttpError(422, 'No extractable text found. Scanned/image-only PDFs are not supported (no OCR).', 'PDF_NO_TEXT');
    return t;
  } finally { await pdf.destroy?.().catch?.(() => {}); }
}
const meta = z.object({ title: z.string().trim().min(3).max(200), publisher: z.string().trim().min(2).max(200), licence: z.string().trim().min(2).max(300), docType: z.enum(DOC_TYPES).default('other'), sourceUrl: z.string().url().max(1000).refine((u) => /^https?:\/\//i.test(u), 'http(s) only').optional().or(z.literal('').transform(() => undefined)), docDate: z.coerce.date().optional().or(z.literal('').transform(() => undefined)), text: z.string().max(1_000_000).optional() });
knowledgeRouter.post('/documents', requirePermission('knowledge:write'),
  (req, res, next) => upload.single('file')(req, res, (err) => err ? next(new HttpError(err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE' ? 413 : 400, err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE' ? 'File too large (max 1 MB)' : String(err.message), 'UPLOAD_ERROR')) : next()),
  asyncHandler(async (req, res) => {
    const p = meta.safeParse(req.body); if (!p.success) throw badRequest('Invalid document metadata', p.error.flatten().fieldErrors);
    let text = p.data.text;
    if (req.file) {
      if (/\.pdf$/i.test(req.file.originalname)) text = await pdfText(req.file.buffer);
      else {
        if (!/\.(txt|md)$/i.test(req.file.originalname)) throw new HttpError(415, 'Only .txt, .md and text-based .pdf files are accepted', 'UNSUPPORTED_MEDIA');
        if (req.file.buffer.includes(0)) throw new HttpError(415, 'File is not plain text', 'UNSUPPORTED_MEDIA');
        text = req.file.buffer.toString('utf8');
      }
    }
    text = text?.replace(/^﻿/, '').replace(/\r\n/g, '\n').trim(); if (!text || text.length < 50) throw badRequest('Document text is empty or too short (min 50 characters)');
    const sha = crypto.createHash('sha256').update(text).digest('hex');
    if (await KnowledgeDoc.exists({ sha256: sha })) throw new HttpError(409, 'This exact document is already in the knowledge base', 'DUPLICATE');
    const chunks = chunkText(text); if (chunks.length > MAX_CHUNKS) throw new HttpError(413, `Document is too large (max ${MAX_CHUNKS} passages)`, 'TOO_LARGE');
    const rows = chunks.map((c, idx) => { const toks = tokenize(c.text); const terms: Record<string, number> = {}; for (const t of toks) terms[t] = (terms[t] ?? 0) + 1; return { idx, ...c, len: toks.length, terms, termList: Object.keys(terms) }; });
    const bad = rows.find((r) => r.termList.some((t) => t.startsWith('$') || t.includes('.'))); if (bad) for (const r of rows) { const clean: Record<string, number> = {}; for (const [k, v] of Object.entries(r.terms)) if (!k.startsWith('$') && !k.includes('.')) clean[k] = v; r.terms = clean; r.termList = Object.keys(clean); }
    const doc = await KnowledgeDoc.create({ title: p.data.title, publisher: p.data.publisher, licence: p.data.licence, docType: p.data.docType, sourceUrl: p.data.sourceUrl, docDate: p.data.docDate, sha256: sha, charCount: text.length, chunkCount: rows.length, tokenCount: rows.reduce((s, r) => s + r.len, 0), uploadedBy: req.user!.id });
    let vectors: number[][] | null = null; let embStatus: 'none' | 'complete' | 'failed' = 'none'; let embError: string | undefined;
    if (embeddingsConfigured()) { try { vectors = []; for (let i = 0; i < rows.length; i += 32) vectors.push(...(await embed(rows.slice(i, i + 32).map((r) => r.text)))); embStatus = 'complete'; } catch (e) { vectors = null; embStatus = 'failed'; embError = (e as Error).message; } }
    const inserted = await KnowledgeChunk.insertMany(rows.map((r, i) => ({ doc: doc._id, ...r, embedding: vectors?.[i] })));
    let indexStatus: 'none' | 'indexed' | 'failed' = 'none'; let indexError: string | undefined;
    if (vectors && qdrant.qdrantConfigured()) { try { await qdrant.ensureCollection(vectors[0].length); await qdrant.upsert(inserted.map((c: any, i: number) => ({ chunk: String(c._id), doc: String(doc._id), idx: rows[i].idx, model: env.EMBEDDINGS_MODEL!, vector: vectors![i] }))); indexStatus = 'indexed'; } catch (e) { indexStatus = 'failed'; indexError = (e as Error).message; } }
    await KnowledgeDoc.updateOne({ _id: doc._id }, { $set: { embedding: { status: embStatus, model: embStatus === 'complete' ? process.env.EMBEDDINGS_MODEL : undefined, error: embError } } });
    await audit(req, 'knowledge.ingest', { resource: 'knowledge_doc', resourceId: doc.id, metadata: { chunks: rows.length, embedding: embStatus, qdrant: indexStatus } });
    res.status(201).json({ document: { ...doc.toObject(), embedding: { status: embStatus, error: embError }, vectorIndex: { status: indexStatus, error: indexError } }, warning: embStatus === 'failed' ? `Stored for keyword search only; embeddings failed: ${embError}` : indexStatus === 'failed' ? `Saved, but not added to Qdrant (${indexError}). Searches use the in-process vector search until you run a reindex.` : undefined });
  }));

knowledgeRouter.get('/documents', requirePermission('incidents:read'), asyncHandler(async (req, res) => {
  const { page, limit, skip } = pageParams(req.query);
  const [items, total] = await Promise.all([KnowledgeDoc.find().sort({ createdAt: -1 }).skip(skip).limit(limit).select('-sha256').lean(), KnowledgeDoc.countDocuments()]);
  res.json({ items, total, page, limit });
}));
knowledgeRouter.get('/documents/:id', requirePermission('incidents:read'), asyncHandler(async (req, res) => {
  const d = await KnowledgeDoc.findById(oid(req.params.id)).select('-sha256').lean(); if (!d) throw notFound('Document not found');
  res.json({ document: d, passages: await KnowledgeChunk.find({ doc: d._id }).sort({ idx: 1 }).limit(200).select('idx text start end').lean() });
}));
knowledgeRouter.delete('/documents/:id', requirePermission('knowledge:write'), asyncHandler(async (req, res) => {
  const d = await KnowledgeDoc.findById(oid(req.params.id)); if (!d) throw notFound('Document not found');
  let qdrantCleaned: boolean | null = null; if (qdrant.qdrantConfigured()) { try { await qdrant.removeDoc(String(d._id)); qdrantCleaned = true; } catch { qdrantCleaned = false; } }   // stale points are ignored by search, so a failure here is not fatal
  await KnowledgeChunk.deleteMany({ doc: d._id }); await d.deleteOne(); await audit(req, 'knowledge.delete', { resource: 'knowledge_doc', resourceId: d.id, metadata: { qdrantCleaned } }); res.status(204).end();
}));
knowledgeRouter.get('/search', requirePermission('incidents:read'), asyncHandler(async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : ''; if (q.length < 2 || q.length > 300) throw badRequest('q must be 2–300 characters');
  const r = await search(q, Math.min(10, Math.max(1, Number(req.query.limit) || 5)));
  res.json({ query: q, ...r, label: 'REFERENCE PASSAGES — quoted from ingested documents; they describe guidance or history, not facts about any specific asset' });
}));

/** Rebuilds the Qdrant index from the vectors already stored in MongoDB (no embeddings provider calls). Safe to repeat. */
knowledgeRouter.post('/reindex', requirePermission('knowledge:write'), expensiveLimiter('kreindex', 6), asyncHandler(async (req, res) => {
  if (!qdrant.qdrantConfigured()) throw new HttpError(503, 'Qdrant is not configured (set QDRANT_URL)', 'QDRANT_NOT_CONFIGURED');
  if (!embeddingsConfigured()) throw new HttpError(503, 'An embeddings provider is required: queries must be embedded with the same model as the stored vectors', 'EMBEDDINGS_NOT_CONFIGURED');
  const model = env.EMBEDDINGS_MODEL!; const docs = await KnowledgeDoc.find().select('embedding').lean();
  const okDocs = new Set(docs.filter((d: any) => d.embedding?.status === 'complete' && d.embedding?.model === model).map((d: any) => String(d._id)));
  let indexed = 0, otherModel = 0, noVector = 0; let dim = 0; const cursor = KnowledgeChunk.find({}).select('+embedding doc idx').lean().cursor(); let batch: qdrant.QPoint[] = [];
  const flush = async () => { if (!batch.length) return; if (!dim) { dim = batch[0].vector.length; await qdrant.ensureCollection(dim); } await qdrant.upsert(batch); indexed += batch.length; batch = []; };
  for await (const c of cursor as any) {
    if (!c.embedding?.length) { noVector++; continue; }
    if (!okDocs.has(String(c.doc))) { otherModel++; continue; }
    batch.push({ chunk: String(c._id), doc: String(c.doc), idx: c.idx, model, vector: c.embedding }); if (batch.length >= 256) await flush();
  }
  await flush();
  await audit(req, 'knowledge.reindex', { resource: 'knowledge_index', metadata: { indexed, otherModel, noVector, collection: env.QDRANT_COLLECTION } });
  res.json({ indexed, skipped: { embeddedWithAnotherModel: otherModel, noVector }, collection: env.QDRANT_COLLECTION, model,
    note: otherModel ? `${otherModel} passages were embedded with a different model and were not indexed; re-ingest those documents to use them.` : undefined });
}));
