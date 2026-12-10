import { env } from '../../config/env.js';
import { HttpError } from '../../utils/errors.js';

export const aiConfigured = () => !!env.AI_SERVICE_URL && !!env.AI_SERVICE_TOKEN;

/** Thin client for the Python vision service. Maps every failure mode to an explicit, truthful HTTP error. */
async function call(path: string, init: RequestInit = {}) {
  if (!aiConfigured()) throw new HttpError(503, 'AI vision service is not configured (set AI_SERVICE_URL and AI_SERVICE_TOKEN)', 'AI_SERVICE_NOT_CONFIGURED');
  let res: Response;
  try {
    res = await fetch(`${env.AI_SERVICE_URL}${path}`, { ...init, headers: { 'X-Service-Token': env.AI_SERVICE_TOKEN!, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(env.AI_SERVICE_TIMEOUT_MS) });
  } catch (e) {
    const timeout = (e as Error)?.name === 'TimeoutError';
    throw new HttpError(timeout ? 504 : 502, timeout ? 'AI vision service timed out' : 'AI vision service is unreachable', timeout ? 'AI_SERVICE_TIMEOUT' : 'AI_SERVICE_UNAVAILABLE');
  }
  const body: any = await res.json().catch(() => ({}));
  if (res.status === 503 && body?.error === 'model_not_ready') throw new HttpError(503, body.readiness?.message ?? 'Detection model is not ready', 'MODEL_NOT_READY', body.readiness);
  if (res.status === 404 && /Unknown model/.test(body?.detail ?? '')) throw new HttpError(400, body.detail, 'UNKNOWN_MODEL');
  if (res.status === 404 && /No artifact|No deployed artifact/.test(body?.detail ?? '')) throw new HttpError(404, body.detail, 'MODEL_ARTIFACT_MISSING');
  if (res.status === 400 && body?.detail) throw new HttpError(400, body.detail, 'BAD_REQUEST');
  if (res.status === 415 || res.status === 413) throw new HttpError(res.status, body?.detail ?? 'Media rejected by vision service', 'MEDIA_REJECTED');
  if (!res.ok) throw new HttpError(502, 'AI vision service returned an error', 'AI_SERVICE_ERROR');
  return body;
}

export type DetectOpts = { modelId?: string; minConfidence?: number; mmPerPixel?: number };
export const readiness = (modelId?: string) => call(modelId ? `/ready?model_id=${encodeURIComponent(modelId)}` : '/ready');
export const models = () => call('/models');
export const capabilities = () => call('/capabilities');
export async function detect(kind: 'image' | 'video', data: Buffer, mime: string, filename: string, opts: DetectOpts = {}) {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(data)], { type: mime }), filename);
  if (opts.modelId) form.append('model_id', opts.modelId);
  if (opts.minConfidence !== undefined) form.append('min_confidence', String(opts.minConfidence));
  if (opts.mmPerPixel !== undefined) form.append('mm_per_pixel', String(opts.mmPerPixel));
  return call(kind === 'image' ? '/detect/image' : '/detect/video', { method: 'POST', body: form });
}
export async function compareImages(master: Buffer, current: Buffer, sensitivity?: number) {
  const form = new FormData();
  form.append('master', new Blob([new Uint8Array(master)]), 'master.img'); form.append('current', new Blob([new Uint8Array(current)]), 'current.img');
  if (sensitivity !== undefined) form.append('sensitivity', String(sensitivity));
  return call('/compare/images', { method: 'POST', body: form });
}
export async function ping(): Promise<'up' | 'down' | 'not_configured'> {
  if (!env.AI_SERVICE_URL) return 'not_configured';
  try { const r = await fetch(`${env.AI_SERVICE_URL}/health`, { signal: AbortSignal.timeout(2000) }); return r.ok ? 'up' : 'down'; } catch { return 'down'; }
}

/** Analytics endpoints of the Python service (Phase 6). Same auth and error mapping as detection calls. */
export const analytics = (path: string, body: unknown) => call(`/analytics/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
export const riskStatus = () => call('/analytics/risk/status');
