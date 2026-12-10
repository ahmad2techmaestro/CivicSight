// Creates clearly-flagged DEMO records (isDemo: true) so the UI can be explored. The UI labels them as demo data.
// Usage: npm run seed:demo   |   npm run seed:demo -- --clear
import mongoose from 'mongoose';
import { ensureGeoSchema, closePg } from '../geo/pg.js';
import { syncAsset, syncIncident } from '../geo/sync.js';
import { env } from '../config/env.js';
import { Asset, ASSET_CATEGORIES } from '../models/Asset.js';
import { Incident } from '../models/Incident.js';

await mongoose.connect(env.MONGODB_URI);
await ensureGeoSchema();
const oldA = await Asset.find({ isDemo: true }).select('_id'); const oldI = await Incident.find({ isDemo: true }).select('_id');
const { removeAsset, removeIncident } = await import('../geo/sync.js');
await Promise.all([...oldA.map((d) => removeAsset(d.id)), ...oldI.map((d) => removeIncident(d.id))]);
await Promise.all([Asset.deleteMany({ isDemo: true }), Incident.deleteMany({ isDemo: true })]);
if (process.argv.includes('--clear')) { console.log('Demo data cleared.'); await mongoose.disconnect(); await closePg(); process.exit(0); }

// Deterministic generator: the same demo data every run (no Math.random), so screenshots and tests are reproducible.
let seed = 20260101;
const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const DAY = 86_400_000; const now = Date.now();
const conds = ['good', 'fair', 'poor', 'critical'] as const;
const risks = ['low', 'moderate', 'high', 'critical'] as const;
const levelFor = (score: number) => (score >= 75 ? 0 : score >= 55 ? 1 : score >= 35 ? 2 : 3);

// 40 assets, each with 8 observed inspection scores about 3 weeks apart (about 21 weeks of history) that drift down at an asset-specific rate.
const N_INSP = 8;
const assets = [];
for (let i = 0; i < 40; i++) {
  const start = 70 + rnd() * 25; const rate = 1 + rnd() * 5;
  const healthHistory = Array.from({ length: N_INSP }, (_, k) => ({
    score: Math.max(5, Math.min(100, Math.round(start - rate * k + (rnd() - 0.5) * 6))),
    at: new Date(now - (N_INSP - 1 - k) * 21 * DAY - Math.floor(rnd() * 3) * DAY), source: 'inspection',
  }));
  if (i === 7) healthHistory[N_INSP - 1].score = 12;   // one deliberate outlier so anomaly detection has something to find
  const last = healthHistory[N_INSP - 1].score; const c = levelFor(last);
  assets.push({
    assetId: `DEMO-${String(i + 1).padStart(4, '0')}`, name: `Demo ${ASSET_CATEGORIES[i % 8]} ${i + 1}`, category: ASSET_CATEGORIES[i % 8],
    location: { type: 'Point', coordinates: [77.55 + (i % 8) * 0.02, 12.9 + Math.floor(i / 8) * 0.02] },
    condition: conds[c], healthScore: last, riskLevel: risks[c], healthHistory, isDemo: true,
  });
}
const created = await Asset.insertMany(assets);
for (const a of created) {
  await syncAsset({ id: String(a._id), assetId: a.assetId, name: a.name, category: a.category, riskLevel: a.riskLevel, healthScore: a.healthScore, isDemo: true, location: a.location });
}

// 72 located incidents spread over the last 20 weeks, with response/resolve times on some.
const sev = ['low', 'medium', 'high', 'critical'] as const;
const N_INC = 72;
const incs = await Incident.insertMany(Array.from({ length: N_INC }, (_, i) => {
  const a = created[(i * 3) % created.length]; const createdAt = new Date(now - Math.floor(((N_INC - i) / N_INC) * 20 * 7 * DAY) - Math.floor(rnd() * DAY));
  const status = i % 5 === 0 ? 'resolved' : i % 2 ? 'investigating' : 'open';
  const responded = status !== 'open' ? new Date(createdAt.getTime() + (1 + rnd() * 20) * 3_600_000) : undefined;
  return {
    title: `Demo incident ${i + 1}`, asset: a._id, location: a.location, severity: sev[i % 4], status, source: 'manual', isDemo: true, createdAt,
    firstResponseAt: responded, resolvedAt: status === 'resolved' && responded ? new Date(responded.getTime() + (1 + rnd() * 6) * DAY) : undefined,
  };
}));
for (const i of incs) {
  await syncIncident({ id: String(i._id), title: i.title, severity: i.severity, status: i.status, asset: i.asset, isDemo: true, createdAt: i.createdAt, location: i.location });
}
console.log(`Seeded ${created.length} demo assets (${N_INSP} inspections each) and ${incs.length} demo incidents over 20 weeks (isDemo=true).`);
console.log('In Predictive Intelligence, tick "Include demo-seeded data" to use them. Results on demo data are not real.');
await closePg(); await mongoose.disconnect();