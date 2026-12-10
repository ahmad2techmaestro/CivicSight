import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { Badge, ErrorBox, Panel, Skeleton, Stat } from '../components/ui';
import { hasPerm, useAuth } from '../store/auth';
import { SEV_COLORS } from '../lib/constants';

type Agg = { incidents: number; resolved: number; resolutionCompliancePct: number | null; medianResolveHours: number | null; open: number; openBreached: number; atRisk: number; responseCompliancePct: number | null; respondedCount: number; awaitingResponseBreached: number; responseTimeNotRecorded: number };
type Summary = { windowDays: number; policy: Record<string, { respondHours: number; resolveHours: number; source: string }>; overall: Agg; bySeverity: (Agg & { severity: string })[]; byDepartment: (Agg & { code: string; name: string })[]; worstOpen: { id: string; ticket: string; title: string; severity: string; status: string; department: string | null; overdueHours: number; targetHours: number }[]; notes: string[] };
const pct = (v: number | null) => (v === null ? <span className="muted">no data</span> : `${v}%`);
const dur = (h: number) => (h >= 48 ? `${Math.round(h / 24)} d` : `${h} h`);

function Policy({ s }: { s: Summary }) {
  const me = useAuth((x) => x.user); const can = hasPerm(me, 'settings:manage'); const qc = useQueryClient(); const [edit, setEdit] = useState<{ sev: string; r: string; s: string } | null>(null);
  const save = useMutation({ mutationFn: () => api(`/sla/policy/${edit!.sev}`, { method: 'PUT', body: { respondHours: Number(edit!.r), resolveHours: Number(edit!.s) } }), onSuccess: () => { setEdit(null); qc.invalidateQueries({ queryKey: ['sla'] }); } });
  const base = useQuery({ queryKey: ['sla', 'policy'], queryFn: () => api<{ note: string }>('/sla/policy') });
  return (
    <Panel title="Targets">
      <p className="muted mb-3 text-xs">{base.data?.note}</p>
      <table className="w-full text-left text-sm"><thead className="muted text-xs"><tr><th className="pb-1.5 font-medium">Severity</th><th className="font-medium">Respond within</th><th className="font-medium">Resolve within</th><th /></tr></thead><tbody>
        {['critical', 'high', 'medium', 'low'].map((k) => { const p = s.policy[k]; return (
          <tr key={k} className="border-t" style={{ borderColor: 'var(--border)' }}><td className="py-2"><Badge text={k} color={SEV_COLORS[k]} /></td><td className="tnum">{dur(p.respondHours)}</td><td className="tnum">{dur(p.resolveHours)}</td>
            <td className="text-right text-xs"><span className="muted mr-2">{p.source}</span>{can && <button className="underline-offset-2 hover:underline" onClick={() => setEdit({ sev: k, r: String(p.respondHours), s: String(p.resolveHours) })}>Edit</button>}</td></tr>); })}</tbody></table>
      {edit && <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <div className="text-xs font-semibold">Targets for {edit.sev} issues, in hours</div>
        <div className="grid grid-cols-2 gap-2"><input className="input" type="number" step="0.25" min={0.25} required aria-label="Respond within, hours" value={edit.r} onChange={(e) => setEdit({ ...edit, r: e.target.value })} /><input className="input" type="number" step="0.5" min={0.5} required aria-label="Resolve within, hours" value={edit.s} onChange={(e) => setEdit({ ...edit, s: e.target.value })} /></div>
        <div className="flex gap-2"><button className="btn !h-8 flex-1 text-xs" disabled={save.isPending}>Save targets</button><button type="button" className="btn btn-ghost !h-8 text-xs" onClick={() => setEdit(null)}>Cancel</button></div>
        {save.error && <p role="alert" className="text-xs text-red-500">{(save.error as Error).message}</p>}</form>}
      {!can && <p className="muted mt-3 text-xs">Only a super admin can change targets.</p>}
    </Panel>);
}

export default function Sla() {
  const [days, setDays] = useState(90);
  const q = useQuery({ queryKey: ['sla', 'summary', days], queryFn: () => api<Summary>(`/sla/summary?days=${days}`) });
  if (q.isLoading) return <div className="space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-28" /><Skeleton className="h-64" /></div>;
  if (q.error || !q.data) return <ErrorBox message={(q.error as Error)?.message ?? 'Could not load SLA data'} onRetry={() => q.refetch()} />;
  const s = q.data; const o = s.overall;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3"><div><h1>SLA Monitoring</h1><p className="muted mt-1 max-w-2xl text-sm">How quickly issues get a first response and get resolved, against the targets below. Open issues past their target are counted as breached, not hidden.</p></div>
        <select aria-label="Window" className="input !h-9 !w-auto text-sm" value={days} onChange={(e) => setDays(Number(e.target.value))}>{[30, 90, 180, 365].map((d) => <option key={d} value={d}>Last {d} days</option>)}</select></div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Resolved within target" value={pct(o.resolutionCompliancePct)} hint={`${o.resolved} resolved of ${o.incidents} issues`} tone={o.resolutionCompliancePct !== null && o.resolutionCompliancePct < 70 ? 'warn' : 'good'} />
        <Stat label="Responded within target" value={pct(o.responseCompliancePct)} hint={`${o.respondedCount} with a recorded response · ${o.responseTimeNotRecorded} not recorded`} />
        <Stat label="Open and past target" value={o.openBreached} hint={`${o.open} open · ${o.atRisk} at risk (80%+ of time used)`} tone={o.openBreached ? 'danger' : 'good'} delay={0.05} />
        <Stat label="Median time to resolve" value={o.medianResolveHours === null ? <span className="muted text-lg">no data</span> : dur(o.medianResolveHours)} hint={o.awaitingResponseBreached ? `${o.awaitingResponseBreached} still waiting for a first response` : 'no issue is waiting past its response target'} delay={0.1} />
      </div>
      <div className="grid gap-4 xl:grid-cols-[1fr_380px]">
        <div className="space-y-4">
          <Panel title="Most overdue open issues">
            {s.worstOpen.length === 0 ? <p className="muted text-sm">No open issue is past its resolve target.</p> :
              <table className="w-full text-left text-sm"><thead className="muted text-xs"><tr><th className="pb-1.5 font-medium">Issue</th><th className="font-medium">Severity</th><th className="font-medium">Target</th><th className="text-right font-medium">Overdue</th></tr></thead><tbody>
                {s.worstOpen.map((i) => <tr key={i.id} className="border-t" style={{ borderColor: 'var(--border)' }}><td className="py-2"><Link className="underline-offset-2 hover:underline" to={`/incidents?focus=${i.id}`}>{i.ticket ?? ''} {i.title}</Link><div className="muted text-xs">{i.status}{i.department ? ` · ${i.department}` : ''}</div></td><td><Badge text={i.severity} color={SEV_COLORS[i.severity]} /></td><td className="tnum">{dur(i.targetHours)}</td><td className="tnum text-right font-medium text-red-500">{dur(i.overdueHours)}</td></tr>)}</tbody></table>}
          </Panel>
          <Panel title="By severity">
            <table className="w-full text-left text-sm"><thead className="muted text-xs"><tr><th className="pb-1.5 font-medium">Severity</th><th className="font-medium">Issues</th><th className="font-medium">Resolved on time</th><th className="font-medium">Responded on time</th><th className="text-right font-medium">Breached</th></tr></thead><tbody>
              {s.bySeverity.map((r) => <tr key={r.severity} className="border-t" style={{ borderColor: 'var(--border)' }}><td className="py-2"><Badge text={r.severity} color={SEV_COLORS[r.severity]} /></td><td className="tnum">{r.incidents}</td><td className="tnum">{pct(r.resolutionCompliancePct)}</td><td className="tnum">{pct(r.responseCompliancePct)}</td><td className="tnum text-right">{r.openBreached}</td></tr>)}</tbody></table>
          </Panel>
          <Panel title="By department">
            {s.byDepartment.length === 0 ? <p className="muted text-sm">No issues in this window.</p> :
              <table className="w-full text-left text-sm"><thead className="muted text-xs"><tr><th className="pb-1.5 font-medium">Department</th><th className="font-medium">Issues</th><th className="font-medium">Resolved on time</th><th className="text-right font-medium">Breached</th></tr></thead><tbody>
                {s.byDepartment.map((r) => <tr key={r.code} className="border-t" style={{ borderColor: 'var(--border)' }}><td className="py-2">{r.name}</td><td className="tnum">{r.incidents}</td><td className="tnum">{pct(r.resolutionCompliancePct)}</td><td className="tnum text-right">{r.openBreached}</td></tr>)}</tbody></table>}
          </Panel>
        </div>
        <div className="space-y-4"><Policy s={s} />
          <Panel title="How this is measured"><ul className="muted list-disc space-y-1.5 pl-4 text-xs">{s.notes.map((n) => <li key={n}>{n}</li>)}</ul></Panel></div>
      </div>
    </div>);
}
