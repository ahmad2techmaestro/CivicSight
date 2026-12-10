import { Detection } from '../../models/Detection.js';
import { HttpError } from '../../utils/errors.js';
import { storage } from '../../storage/index.js';
import { registerHandler } from '../../queue/index.js';
import { publishEvent } from '../../realtime/events.js';
import * as ai from './aiClient.js';

export const mapDet = (d: any) => ({ label: d.label, sourceLabel: d.source_label, category: d.category, confidence: d.confidence, bbox: d.bbox, bboxNorm: d.bbox_norm, areaRatio: d.area_ratio, severity: d.severity ?? null, severityBasis: d.severity_basis, damageGrade: d.damage_grade ?? null, polygonNorm: Array.isArray(d.polygon_norm) ? d.polygon_norm.flat() : undefined, measure: d.measure ?? undefined, trackId: d.track_id ?? undefined });

const RANK: Record<string, number> = { low: 1, medium: 2, high: 3, critical: 4 };
const worstSeverity = (ds: { severity?: string | null }[]) => ds.reduce<string | null>((w, d) => (d.severity && (!w || RANK[d.severity] > RANK[w]) ? d.severity : w), null);

/** Copies an AI-service result onto a Detection document (shared by the synchronous path and the background worker). */
export function applyResult(doc: InstanceType<typeof Detection>, kind: 'image' | 'video', result: any) {
  doc.set({
    modelId: result.model_id ?? doc.modelId, mmPerPixel: result.mm_per_pixel ?? doc.mmPerPixel, modelName: result.model_name, modelVersion: result.model_version, width: result.width, height: result.height, inferenceMs: result.inference_ms,
    detections: kind === 'image' ? result.detections.map(mapDet) : [],
    frames: kind === 'video' ? result.frames.map((fr: any) => ({ frameIndex: fr.frame_index, timestampS: fr.timestamp_s, traffic: fr.traffic, detections: fr.detections.map(mapDet) })) : [],
    summary: kind === 'video' ? { ...result.summary, frames_analyzed: result.frames_analyzed ?? result.frames.length, worst_severity: worstSeverity(result.frames.flatMap((fr: any) => fr.detections)) } : result.summary, traffic: result.traffic, skippedLabels: result.skipped_labels, status: 'completed', error: undefined, errorCode: undefined,
  });
  if (!doc.gps?.latitude && result.gps) doc.gps = { latitude: result.gps.latitude, longitude: result.gps.longitude, source: 'exif' } as any;
}

const link = (id: string) => '/detection';
async function finish(doc: InstanceType<typeof Detection>) {
  const worst = doc.detections.filter((d) => d.severity === 'high' || d.severity === 'critical').length;
  await publishEvent({
    type: 'detection.completed', severity: worst ? 'high' : 'info', link: link(doc.id),
    title: `Analysis of ${doc.originalName ?? 'upload'} finished: ${doc.kind === 'image' ? `${doc.detections.length} finding(s)` : `${doc.frames.length} frames analysed`}`,
    data: { detectionId: doc.id }, notify: { userIds: [String(doc.createdBy)] },
  });
}

/** Background job: analyse a stored upload. Permanent problems (model not ready, rejected media) fail at once and are NOT retried;
 *  transient ones (service down/timeout) are retried by BullMQ and only marked failed on the last attempt. */
registerHandler('detect', async ({ detectionId }, ctx) => {
  const doc = await Detection.findById(detectionId);
  if (!doc || doc.status === 'completed') return;
  doc.status = 'processing'; doc.attempts = ctx.attempt; await doc.save();
  try {
    const chunks: Buffer[] = []; for await (const c of storage.stream(doc.storageKey)) chunks.push(Buffer.from(c as Buffer));
    const result = await ai.detect(doc.kind as 'image' | 'video', Buffer.concat(chunks), doc.mimeType, `upload.${doc.storageKey.split('.').pop()}`, { modelId: doc.modelId ?? undefined, minConfidence: doc.minConfidence ?? undefined, mmPerPixel: doc.mmPerPixel ?? undefined });
    applyResult(doc, doc.kind as 'image' | 'video', result); await doc.save(); await finish(doc);
  } catch (e) {
    const permanent = e instanceof HttpError ? e.status < 500 || e.code === 'MODEL_NOT_READY' || e.code === 'AI_SERVICE_NOT_CONFIGURED' : false;
    const last = permanent || ctx.attempt >= ctx.maxAttempts;
    if (!last) { doc.status = 'queued'; await doc.save(); throw e; }
    doc.status = 'failed'; doc.error = (e as Error).message.slice(0, 500); doc.errorCode = e instanceof HttpError ? e.code : 'ERROR'; await doc.save();
    await publishEvent({ type: 'detection.failed', severity: 'medium', link: link(doc.id), title: `Analysis of ${doc.originalName ?? 'upload'} failed: ${doc.error}`, data: { detectionId: doc.id }, notify: { userIds: [String(doc.createdBy)] } });
    // permanent failures are final: swallow so BullMQ does not retry; transient final failures also end here.
  }
});
