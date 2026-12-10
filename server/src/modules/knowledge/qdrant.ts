import { env } from '../../config/env.js';
import { HttpError } from '../../utils/errors.js';

/** Optional Qdrant vector index for the knowledge base. MongoDB stays the system of record (text and vectors); Qdrant only accelerates and
 *  scales nearest-neighbour search and can always be rebuilt from MongoDB with a reindex. It uses Qdrant's REST API directly. */
export const qdrantConfigured = () => !!env.QDRANT_URL;
const base = () => env.QDRANT_URL!.replace(/\/$/, '');
const coll = () => encodeURIComponent(env.QDRANT_COLLECTION);

async function call(path: string, init: { method?: string; body?: unknown } = {}): Promise<{ status: number; body: any }> {
  if (!qdrantConfigured()) throw new HttpError(503, 'Qdrant is not configured (set QDRANT_URL)', 'QDRANT_NOT_CONFIGURED');
  let res: Response;
  try {
    res = await fetch(`${base()}${path}`, { method: init.method ?? 'GET', signal: AbortSignal.timeout(env.EXTERNAL_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json', ...(env.QDRANT_API_KEY ? { 'api-key': env.QDRANT_API_KEY } : {}) }, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  } catch { throw new HttpError(502, 'Qdrant is unreachable', 'QDRANT_UNAVAILABLE'); }
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 404) throw new HttpError(502, `Qdrant returned HTTP ${res.status}${body?.status?.error ? `: ${body.status.error}` : ''}`, 'QDRANT_ERROR');
  return { status: res.status, body };
}

/** Qdrant ids must be UUIDs or integers; a Mongo ObjectId (24 hex) maps to a UUID by zero-padding, which is reversible and collision-free. */
export const pointId = (objectId: string) => { const h = objectId.padStart(32, '0'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; };

export async function collectionInfo(): Promise<{ status: 'ok'; points: number; dimension: number } | { status: 'missing' }> {
  const r = await call(`/collections/${coll()}`);
  if (r.status === 404) return { status: 'missing' };
  const v = r.body?.result?.config?.params?.vectors;
  return { status: 'ok', points: r.body?.result?.points_count ?? 0, dimension: typeof v?.size === 'number' ? v.size : 0 };
}

/** Creates the collection on first use. A different vector size means the embeddings model changed; vectors of different sizes cannot share a collection. */
export async function ensureCollection(dimension: number) {
  const info = await collectionInfo();
  if (info.status === 'ok') {
    if (info.dimension !== dimension) throw new HttpError(409, `The Qdrant collection stores ${info.dimension}-dimensional vectors but the embeddings model returns ${dimension}. Point QDRANT_COLLECTION at a new collection and reindex.`, 'QDRANT_DIMENSION_MISMATCH');
    return;
  }
  await call(`/collections/${coll()}`, { method: 'PUT', body: { vectors: { size: dimension, distance: 'Cosine' } } });
  for (const field of ['doc', 'model']) await call(`/collections/${coll()}/index?wait=true`, { method: 'PUT', body: { field_name: field, field_schema: 'keyword' } });
}

export type QPoint = { chunk: string; doc: string; idx: number; model: string; vector: number[] };
export async function upsert(points: QPoint[]) {
  for (let i = 0; i < points.length; i += 64) {
    const batch = points.slice(i, i + 64);
    await call(`/collections/${coll()}/points?wait=true`, { method: 'PUT', body: { points: batch.map((p) => ({ id: pointId(p.chunk), vector: p.vector, payload: { chunk: p.chunk, doc: p.doc, idx: p.idx, model: p.model } })) } });
  }
}

/** Nearest chunks to the query vector, restricted to vectors made by the same embeddings model. */
export async function nearest(vector: number[], limit: number, model: string): Promise<{ chunk: string; score: number }[]> {
  const r = await call(`/collections/${coll()}/points/search`, { method: 'POST', body: { vector, limit, with_payload: true, filter: { must: [{ key: 'model', match: { value: model } }] } } });
  if (r.status === 404) throw new HttpError(404, 'The Qdrant collection does not exist yet; run a reindex.', 'QDRANT_COLLECTION_MISSING');
  return (r.body?.result ?? []).map((x: any) => ({ chunk: String(x.payload?.chunk), score: x.score }));
}

export async function removeDoc(docId: string) {
  const r = await call(`/collections/${coll()}/points/delete?wait=true`, { method: 'POST', body: { filter: { must: [{ key: 'doc', match: { value: docId } }] } } });
  return r.status !== 404;
}
