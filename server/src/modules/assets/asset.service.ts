import { Asset } from '../../models/Asset.js';
import { Incident } from '../../models/Incident.js';
import { effectiveRisk } from '../../utils/health.js';
import { publishEvent, MANAGER_ROLES, type Sev } from '../../realtime/events.js';
import { syncAsset } from '../../geo/sync.js';
import { recordChange } from '../twin/twin.js';

const RANK: Record<string, number> = { unknown: 0, low: 1, medium: 2, high: 3, critical: 4 };

/** Re-derives and persists risk from the latest observed score + open critical incidents, then refreshes the PostGIS mirror. */
export async function recomputeAssetRisk(assetObjectId: unknown) {
  if (!assetObjectId) return;
  const asset = await Asset.findById(assetObjectId);
  if (!asset) return;
  const hasCritical = (await Incident.countDocuments({ asset: asset._id, severity: 'critical', status: { $in: ['open', 'investigating'] } })) > 0;
  const risk = effectiveRisk(asset.healthScore ?? undefined, hasCritical);
  if (risk !== asset.riskLevel) {
    const prev = asset.riskLevel; asset.riskLevel = risk; await asset.save();
    await recordChange({ assetId: asset._id, kind: 'risk', summary: `${asset.name} risk ${prev} → ${risk}`, data: { from: prev, to: risk } });
    if (RANK[risk] > RANK[prev as string] && RANK[risk] >= RANK.high) {
      await publishEvent({ type: 'asset.risk_escalated', severity: risk as Sev, title: `${asset.name} risk rose ${prev} → ${risk}`, link: '/infrastructure', data: { assetId: asset.id }, notify: { roles: MANAGER_ROLES, dedupeKey: `risk:${asset.id}:${risk}` } });
    }
  }
  await syncAsset(asset);
}

export const genAssetId = (category: string) =>
  `${category.slice(0, 3).toUpperCase()}-${Date.now().toString(36).toUpperCase()}${Math.floor(Math.random() * 1296).toString(36).toUpperCase().padStart(2, '0')}`;
