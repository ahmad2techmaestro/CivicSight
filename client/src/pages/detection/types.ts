export type Det = { label: string; sourceLabel: string; category: string; confidence: number; bboxNorm: number[]; severity: string | null; severityBasis?: string; damageGrade?: 'minor' | 'moderate' | 'severe' | null; polygonNorm?: number[]; measure?: { width_px: number; height_px: number; width_mm?: number; height_mm?: number; basis: string }; trackId?: number; review: 'pending' | 'confirmed' | 'rejected' };
export type Frame = { frameIndex: number; timestampS: number; detections: Det[]; traffic?: { vehicle_count: number; congestion_level: string; basis: string; vehicles_by_type?: Record<string, number>; pedestrian_count?: number } };
export type Rec = {
  _id: string; status?: 'queued' | 'processing' | 'completed' | 'failed'; error?: string; errorCode?: string; kind: 'image' | 'video';
  modelId?: string; minConfidence?: number; modelName?: string; modelVersion?: string; width?: number; height?: number; inferenceMs?: number;
  detections: Det[]; frames?: Frame[]; summary?: any; traffic?: any; skippedLabels?: Record<string, number>;
  gps?: { latitude: number; longitude: number; source: string }; incident?: string; createdAt: string; originalName?: string; asset?: { assetId: string; name: string };
};
export type Evaluation = { reported: boolean; note?: string; precision?: number; recall?: number; dataset?: string; images?: number };
export type ModelInfo = { id: string; label: string; default: boolean; ready: boolean; status: string; message?: string; model_name?: string; model_version?: string; labels?: string[]; inference_verified?: boolean; evaluation?: Evaluation };
export type ModelsResp = { configured: boolean; default: string | null; models: ModelInfo[]; default_min_confidence?: number; message?: string };
export type Box = { key: string; bboxNorm: number[]; polygon?: number[]; color: string; text: string; rejected?: boolean };
export const SEV_RANK: Record<string, number> = { low: 1, medium: 2, high: 3, critical: 4 };
export const worst = (ds: { severity: string | null }[]) => ds.reduce<string | null>((w, d) => (d.severity && (!w || SEV_RANK[d.severity] > SEV_RANK[w]) ? d.severity : w), null);

export type Capability = { id: string; title: string; status: 'available' | 'model_missing' | 'no_model_ready'; message: string; labels: string[]; served_by: { model_id: string; labels: string[] }[]; needs: string; datasets: string[] };
export type CapabilitiesResp = { configured: boolean; capabilities: Capability[]; available: number; total: number; note?: string; message?: string };
export type CompareResp = { width: number; height: number; changed_ratio: number; regions: { bbox_norm: number[]; area_ratio: number }[]; verdict: 'no_significant_change' | 'changes_found'; note: string };
