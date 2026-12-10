import { env } from '../../config/env.js';
import { HttpError } from '../../utils/errors.js';
import { KnowledgeChunk, KnowledgeDoc } from '../../models/Knowledge.js';
import * as qdrant from './qdrant.js';

const STOP = new Set('a an and are as at be been but by for from has have in is it its of on or that the their there these this to was were will with which not no we you they he she his her than then so if into over also can may must should'.split(' '));
export const tokenize = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((t) => t.length > 1 && !STOP.has(t)).map((t) => (t.length > 4 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t));

/** ~800-character chunks on paragraph/sentence boundaries with 120-char overlap; keeps character offsets for citation. */
export function chunkText(text: string, size = 800, overlap = 120): { text: string; start: number; end: number }[] {
  const out: { text: string; start: number; end: number }[] = []; let i = 0;
  while (i < text.length) {
    let end = Math.min(text.length, i + size);
    if (end < text.length) { const cut = Math.max(text.lastIndexOf('\n\n', end), text.lastIndexOf('. ', end)); if (cut > i + size * 0.5) end = cut + 1; }
    const t = text.slice(i, end).trim(); if (t.length > 20) out.push({ text: t, start: i, end });
    if (end >= text.length) break; i = Math.max(end - overlap, i + 1);
  }
  return out;
}

export const embeddingsConfigured = () => !!env.EMBEDDINGS_URL && !!env.EMBEDDINGS_MODEL;
/** OpenAI-compatible /v1/embeddings. Throws HttpError with the real reason; callers decide how to degrade. */
export async function embed(inputs: string[]): Promise<number[][]> {
  if (!embeddingsConfigured()) throw new HttpError(503, 'Embeddings provider is not configured (EMBEDDINGS_URL, EMBEDDINGS_MODEL)', 'EMBEDDINGS_NOT_CONFIGURED');
  let res: Response;
  try { res = await fetch(`${env.EMBEDDINGS_URL!.replace(/\/$/, '')}/v1/embeddings`, { method: 'POST', signal: AbortSignal.timeout(env.EXTERNAL_TIMEOUT_MS * 2), headers: { 'Content-Type': 'application/json', ...(env.EMBEDDINGS_API_KEY ? { Authorization: `Bearer ${env.EMBEDDINGS_API_KEY}` } : {}) }, body: JSON.stringify({ model: env.EMBEDDINGS_MODEL, input: inputs }) }); }
  catch { throw new HttpError(502, 'Embeddings provider unreachable', 'EMBEDDINGS_UNAVAILABLE'); }
  if (!res.ok) throw new HttpError(502, `Embeddings provider returned HTTP ${res.status}`, 'EMBEDDINGS_ERROR');
  const j: any = await res.json().catch(() => null);
  const vecs = j?.data?.map((d: any) => d.embedding);
  if (!Array.isArray(vecs) || vecs.length !== inputs.length || vecs.some((v: unknown) => !Array.isArray(v) || !v.length)) throw new HttpError(502, 'Embeddings response had an unexpected shape', 'EMBEDDINGS_BAD_RESPONSE');
  return vecs;
}
const cosine = (a: number[], b: number[]) => { let d = 0, na = 0, nb = 0; for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; } return na && nb ? d / Math.sqrt(na * nb) : 0; };

export type Hit = { score: number; method: 'bm25' | 'hybrid'; doc: { id: string; title: string; publisher: string; docType: string; licence: string; sourceUrl?: string; docDate?: Date }; chunk: { id: string; idx: number; text: string; start: number; end: number }; citation: string };

/** BM25 over stored term counts; if embeddings are configured and every candidate has a vector, fuses with cosine ranking (reciprocal rank fusion). */
export async function search(query: string, limit = 5): Promise<{ hits: Hit[]; mode: 'bm25' | 'hybrid'; vectorEngine: 'qdrant' | 'in_process' | null; corpusChunks: number; note?: string }> {
  const q = [...new Set(tokenize(query))];
  const N = await KnowledgeChunk.countDocuments();
  if (!q.length || !N) return { hits: [], mode: 'bm25', vectorEngine: null, corpusChunks: N, note: N ? 'Query had no searchable terms.' : 'The knowledge base is empty — ingest documents first.' };
  const cands = await KnowledgeChunk.find({ termList: { $in: q } }).select('+terms doc idx text start end len').lean();
  const docs = await KnowledgeDoc.find().select('tokenCount chunkCount title publisher docType licence sourceUrl docDate').lean();
  const avgdl = Math.max(1, docs.reduce((s, d: any) => s + (d.tokenCount ?? 0), 0) / Math.max(1, docs.reduce((s, d: any) => s + (d.chunkCount ?? 0), 0)));
  const df: Record<string, number> = {}; for (const t of q) df[t] = await KnowledgeChunk.countDocuments({ termList: t });
  const k1 = 1.5, b = 0.75;
  let ranked = cands.map((c: any) => { let sc = 0; for (const t of q) { const tf = c.terms?.[t] ?? 0; if (!tf) continue; const idf = Math.log(1 + (N - df[t] + 0.5) / (df[t] + 0.5)); sc += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * c.len) / avgdl))); } return { c, sc }; }).filter((x) => x.sc > 0).sort((a, b2) => b2.sc - a.sc);
  let mode: 'bm25' | 'hybrid' = 'bm25'; let note: string | undefined; let vectorEngine: 'qdrant' | 'in_process' | null = null;
  if (embeddingsConfigured()) {
    try {
      const [qv] = await embed([query]);
      let sem: { c: any; s: number }[] | null = null;
      if (qdrant.qdrantConfigured()) {
        try {
          const pts = await qdrant.nearest(qv, 30, env.EMBEDDINGS_MODEL!);
          const rows = await KnowledgeChunk.find({ _id: { $in: pts.map((p) => p.chunk) } }).select('doc idx text start end len').lean();
          const by = new Map(rows.map((r: any) => [String(r._id), r]));   // a point whose chunk was deleted from MongoDB is dropped here
          const found = pts.filter((p) => by.has(p.chunk)).map((p) => ({ c: by.get(p.chunk), s: p.score }));
          if (found.length) { sem = found; vectorEngine = 'qdrant'; } else note = 'The Qdrant index returned nothing for this model; used the in-process vector search. Run a reindex if documents were added before Qdrant was connected.';
        } catch (e) { note = `Qdrant unavailable (${(e as Error).message}); used the in-process vector search instead.`; }
      }
      const withVec = sem ? [] : await KnowledgeChunk.find({ 'embedding.0': { $exists: true } }).select('+embedding doc idx text start end len').lean();
      if (sem || withVec.length) {
        if (!sem) { sem = withVec.map((c: any) => ({ c, s: cosine(qv, c.embedding) })).sort((a, b2) => b2.s - a.s).slice(0, 30); vectorEngine = 'in_process'; }
        const rrf = new Map<string, { c: any; sc: number }>(); const add = (arr: any[], key: (x: any) => any) => arr.forEach((x, r) => { const c = key(x); const id = String(c._id); const e = rrf.get(id) ?? { c, sc: 0 }; e.sc += 1 / (60 + r); rrf.set(id, e); });
        add(ranked.slice(0, 30), (x) => x.c); add(sem, (x) => x.c);
        ranked = [...rrf.values()].sort((a, b2) => b2.sc - a.sc); mode = 'hybrid';
      } else note = 'Embeddings are configured but no chunk has a vector yet; lexical results only.';
    } catch (e) { note = `Semantic search skipped: ${(e as Error).message}. Lexical results only.`; }
  }
  const dmap = new Map(docs.map((d: any) => [String(d._id), d]));
  const hits: Hit[] = ranked.slice(0, limit).map(({ c, sc }: any) => { const d: any = dmap.get(String(c.doc)); return { score: Math.round(sc * 1000) / 1000, method: mode, doc: { id: String(d._id), title: d.title, publisher: d.publisher, docType: d.docType, licence: d.licence, sourceUrl: d.sourceUrl, docDate: d.docDate }, chunk: { id: String(c._id), idx: c.idx, text: c.text, start: c.start, end: c.end }, citation: `${d.title} — ${d.publisher}, passage ${c.idx + 1}` }; });
  return { hits, mode, vectorEngine, corpusChunks: N, note };
}
