import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { authenticate, requirePermission } from '../../middleware/auth.js';
import { validateBody } from '../../middleware/validate.js';
import { badRequest } from '../../utils/errors.js';
import { audit } from '../../utils/audit.js';
import { Incident } from '../../models/Incident.js';
import { SlaPolicy, SLA_DEFAULTS } from '../../models/SlaPolicy.js';

export const slaRouter = Router(); slaRouter.use(authenticate);
const H = 3_600_000; const SEV = ['critical', 'high', 'medium', 'low'] as const;
export async function policies() { const rows: any[] = await SlaPolicy.find().lean(); return Object.fromEntries(SEV.map((s) => { const r = rows.find((x) => x.severity === s); return [s, r ? { respondHours: r.respondHours, resolveHours: r.resolveHours, source: 'custom' } : { ...SLA_DEFAULTS[s], source: 'default' }]; })) as Record<string, { respondHours: number; resolveHours: number; source: string }>; }
slaRouter.get('/policy', requirePermission('incidents:read'), asyncHandler(async (_req, res) => res.json({ policy: await policies(), note: 'Targets marked "default" are starting values chosen by this platform, not from any standard or regulation. Set the targets your department is actually held to.' })));
slaRouter.put('/policy/:severity', requirePermission('settings:manage'), validateBody(z.object({ respondHours: z.number().min(0.25).max(8760), resolveHours: z.number().min(0.5).max(8760) }).refine((b) => b.respondHours <= b.resolveHours, 'respondHours must not exceed resolveHours')), asyncHandler(async (req, res) => {
  const s = String(req.params.severity); if (!(SEV as readonly string[]).includes(s)) throw badRequest('Unknown severity');
  await SlaPolicy.findOneAndUpdate({ severity: s }, { ...req.body, setBy: req.user!.id }, { upsert: true, new: true }); await audit(req, 'sla.policy', { resource: 'sla', metadata: { severity: s, ...req.body } }); res.json({ policy: (await policies())[s] });
}));
const median = (a: number[]) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return Math.round((s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) * 10) / 10; };
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : null);
type Agg = { incidents: number; resolved: number; resolvedInTime: number; open: number; openBreached: number; atRisk: number; responded: number; respondedInTime: number; awaitingResponseBreached: number; responseUnknown: number; hours: number[] };
const blank = (): Agg => ({ incidents: 0, resolved: 0, resolvedInTime: 0, open: 0, openBreached: 0, atRisk: 0, responded: 0, respondedInTime: 0, awaitingResponseBreached: 0, responseUnknown: 0, hours: [] });
const fin = (a: Agg) => ({ incidents: a.incidents, resolved: a.resolved, resolutionCompliancePct: pct(a.resolvedInTime, a.resolved), medianResolveHours: median(a.hours), open: a.open, openBreached: a.openBreached, atRisk: a.atRisk, responseCompliancePct: pct(a.respondedInTime, a.responded), respondedCount: a.responded, awaitingResponseBreached: a.awaitingResponseBreached, responseTimeNotRecorded: a.responseUnknown });

export async function slaSummary(daysIn: number) {
  const days = Math.min(365, Math.max(7, daysIn || 90)); const now = Date.now(); const P = await policies();
  const rows: any[] = await Incident.find({ createdAt: { $gte: new Date(now - days * 24 * H) }, status: { $ne: 'dismissed' }, isDemo: { $ne: true } }).populate('department', 'code name').select('title ticketNo severity status createdAt resolvedAt firstResponseAt department').limit(20000).lean();
  const all = blank(); const bySev: Record<string, Agg> = {}; const byDept = new Map<string, { name: string; a: Agg }>(); const breached: any[] = [];
  for (const i of rows) {
    const p = P[i.severity]; if (!p) continue; const created = +new Date(i.createdAt); const dl = created + p.resolveHours * H; const dk = i.department?.code ?? '—'; const dn = i.department?.name ?? 'No department';
    const targets = [all, (bySev[i.severity] ??= blank()), (byDept.get(dk) ?? (byDept.set(dk, { name: dn, a: blank() }), byDept.get(dk)!)).a];
    for (const a of targets) {
      a.incidents++;
      if (i.status === 'resolved' && i.resolvedAt) { a.resolved++; const h = (+new Date(i.resolvedAt) - created) / H; a.hours.push(h); if (+new Date(i.resolvedAt) <= dl) a.resolvedInTime++; }
      else if (['open', 'investigating'].includes(i.status)) { a.open++; const el = (now - created) / (dl - created); if (now > dl) a.openBreached++; else if (el >= 0.8) a.atRisk++; }
      if (i.firstResponseAt) { a.responded++; if (+new Date(i.firstResponseAt) <= created + p.respondHours * H) a.respondedInTime++; }
      else if (i.status === 'open' && now > created + p.respondHours * H) a.awaitingResponseBreached++; else a.responseUnknown++;
    }
    if (['open', 'investigating'].includes(i.status) && now > dl) breached.push({ id: String(i._id), ticket: i.ticketNo, title: i.title, severity: i.severity, status: i.status, department: i.department?.code ?? null, overdueHours: Math.round((now - dl) / H), targetHours: p.resolveHours });
  }
  breached.sort((a, b) => b.overdueHours - a.overdueHours);
  return { windowDays: days, policy: P, overall: fin(all), bySeverity: SEV.filter((s) => bySev[s]).map((s) => ({ severity: s, ...fin(bySev[s]) })), byDepartment: [...byDept.entries()].map(([code, v]) => ({ code, name: v.name, ...fin(v.a) })).sort((a, b) => b.openBreached - a.openBreached || b.incidents - a.incidents), worstOpen: breached.slice(0, 10),
    notes: ['Resolution is measured from the incident\'s creation to its resolved time. Dismissed incidents are excluded.', 'First response = the first time a person moved the incident out of "open" or assigned it. Incidents handled before this was recorded have no response time and are counted as "not recorded", never as met or missed.', P.critical.source === 'default' || P.high.source === 'default' ? 'Some targets are platform defaults, not an official standard.' : 'All targets were set by your organisation.'] };
}
slaRouter.get('/summary', requirePermission('incidents:read'), asyncHandler(async (req, res) => res.json(await slaSummary(Number(req.query.days)))));
