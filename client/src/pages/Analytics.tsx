import { fmtNum, chartTip } from '../lib/constants';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowDownRight, ArrowUpRight, Download, Minus } from 'lucide-react';
import { api, qs } from '../lib/api';
import { ErrorBox, Panel, Skeleton, StatusNote } from '../components/ui';
import { CATEGORIES, SEV_COLORS, label } from '../lib/constants';

type Insights = {
  days: number; conditionBasis: string; condition: Record<string, number>; assetsTotal: number;
  incidents: { total: number; previous: number; deltaPct: number | null; severity: Record<string, number>; status: Record<string, number>; perDay: { date: string; count: number }[] };
  detections: { total: number; previous: number; deltaPct: number | null };
  lowestHealth: { id: string; assetId: string; name: string; category: string; healthScore: number; riskLevel: string }[]; note: string;
};
type DetAnalytics = {
  analyses: number; boxes: number; avgConfidence: number | null; bySeverity: Record<string, number>; histogram: { date: string; count: number }[]; note: string;
  classes: { label: string; total: number; confirmed: number; rejected: number; pending: number; avgConfidence: number | null; reviewerPrecision: number | null; reviewed: number }[];
};
const PERIODS: [number, string][] = [[7, '7D'], [30, '30D'], [90, '3M'], [180, '6M'], [365, '12M']];
const csvCell = (v: unknown) => { let t = String(v ?? ''); if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; /* stop spreadsheet formula injection */ return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
function exportCsv(d: Insights, dd?: DetAnalytics) {
  const rows: unknown[][] = [['section', 'key', 'value'], ['meta', 'period_days', d.days], ['meta', 'generated_from', 'stored records (not a forecast)']];
  rows.push(...Object.entries(d.condition).map(([k, v]) => ['asset_condition', k, v]));
  rows.push(...Object.entries(d.incidents.severity).map(([k, v]) => ['incident_severity', k, v]));
  rows.push(...Object.entries(d.incidents.status).map(([k, v]) => ['incident_status', k, v]));
  rows.push(...d.incidents.perDay.map((p) => ['incidents_per_day', p.date, p.count]));
  if (dd) rows.push(['detections', 'analyses', dd.analyses], ['detections', 'boxes', dd.boxes], ...dd.classes.map((c) => ['detection_class', c.label, c.total]));
  const blob = new Blob([rows.map((r) => r.map(csvCell).join(',')).join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `civicsight-analytics-${d.days}d.csv`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
const COND_COLORS: Record<string, string> = { good: '#10b981', fair: '#f59e0b', poor: '#ef4444', unknown: '#64748b' };
const tip = chartTip;
const tick = { fill: 'var(--muted)', fontSize: 11 };

function Delta({ pct, goodWhenDown = true }: { pct: number | null; goodWhenDown?: boolean }) {
  if (pct === null) return <span className="muted text-xs">no previous period data</span>;
  if (pct === 0) return <span className="muted inline-flex items-center gap-1 text-xs"><Minus size={12} />unchanged</span>;
  const up = pct > 0; const good = up !== goodWhenDown;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return <span className="inline-flex items-center gap-1 text-xs font-medium" style={{ color: good ? '#10b981' : '#f97316' }}><Icon size={13} />{Math.abs(pct)}% vs previous period</span>;
}
const Kpi = ({ name, value, children }: { name: string; value: React.ReactNode; children?: React.ReactNode }) => (
  <div className="glass p-4"><div className="muted text-xs">{name}</div><div className="tnum display mt-1 text-4xl">{value}</div><div className="mt-1">{children}</div></div>
);

export default function Analytics() {
  const [days, setDays] = useState(30); const [category, setCategory] = useState('');
  const ins = useQuery({ queryKey: ['insights', days, category], queryFn: () => api<Insights>(`/dashboard/insights${qs({ days, category })}`) });
  const net = useQuery({ queryKey: ['network'], queryFn: () => api<{ assetsWithLength: number; totalKm: number; byCategory: Record<string, number>; byCondition: Record<string, number>; cost: { planned: number; completed: number }; note: string }>('/ops/network') });
  const det = useQuery({ queryKey: ['det-analytics', days], queryFn: () => api<DetAnalytics>(`/detections/analytics${qs({ days })}`) });

  if (ins.isLoading) return <div className="space-y-4"><Skeleton className="h-10 w-64" /><div className="grid gap-4 sm:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-28" />)}</div><Skeleton className="h-72" /></div>;
  if (ins.error || !ins.data) return <ErrorBox message={(ins.error as Error)?.message ?? 'No data'} onRetry={() => ins.refetch()} />;
  const d = ins.data; const dd = det.data;
  const condTotal = d.assetsTotal || 1;
  const sev = Object.entries(d.incidents.severity).map(([name, value]) => ({ name, value })).filter((s) => s.value > 0);
  const defectTotal = Object.values(d.incidents.severity).reduce((a, b) => a + b, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1>Analytics</h1><p className="muted mt-1 text-sm">Recorded condition, incidents and detections over the last {days} days. Nothing on this page is a forecast.</p></div>
        <div className="flex flex-wrap gap-2">
          <select className="input !w-auto" aria-label="Asset category" value={category} onChange={(e) => setCategory(e.target.value)}><option value="">All categories</option>{CATEGORIES.map((c) => <option key={c} value={c}>{label(c)}</option>)}</select>
          <div className="glass flex p-0.5" role="group" aria-label="Period">{PERIODS.map(([n, name]) => <button key={n} onClick={() => setDays(n)} aria-pressed={days === n} title={`Last ${n} days`} className={`rounded-lg px-3 py-1.5 text-sm ${days === n ? 'liquid font-medium' : 'muted'}`}>{name}</button>)}</div>
          <button className="btn" onClick={() => exportCsv(d, dd)}><Download size={15} />Export CSV</button>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi name="Incidents reported" value={d.incidents.total}><Delta pct={d.incidents.deltaPct} /></Kpi>
        <Kpi name="AI analyses run" value={d.detections.total}><Delta pct={d.detections.deltaPct} goodWhenDown={false} /></Kpi>
        <Kpi name="Detected issues" value={dd?.boxes ?? '—'}><span className="muted text-xs">{dd ? `across ${dd.analyses} analyses` : 'loading'}</span></Kpi>
        <Kpi name="Average model confidence" value={dd?.avgConfidence != null ? `${Math.round(dd.avgConfidence * 100)}%` : '—'}><span className="muted text-xs">Model score, not accuracy</span></Kpi>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Asset condition" className="lg:col-span-1">
          {d.assetsTotal === 0 ? <StatusNote status="no_data" note="No assets match this filter." /> : (
            <div className="space-y-3">
              {(['good', 'fair', 'poor', 'unknown'] as const).filter((k) => k !== 'unknown' || d.condition.unknown > 0).map((k) => (
                <div key={k}><div className="mb-1 flex justify-between text-sm"><span className="capitalize">{k === 'unknown' ? 'Not yet scored' : k}</span><span className="tnum muted">{d.condition[k]} · {Math.round((d.condition[k] / condTotal) * 100)}%</span></div>
                  <div className="h-2.5 overflow-hidden rounded-full" style={{ background: 'var(--border)' }}><div className="h-full rounded-full" style={{ width: `${(d.condition[k] / condTotal) * 100}%`, background: COND_COLORS[k] }} /></div></div>))}
              <p className="muted pt-1 text-xs">{d.conditionBasis}</p>
            </div>)}
        </Panel>
        <Panel title="Incidents by severity" className="lg:col-span-1">
          {defectTotal === 0 ? <StatusNote status="no_incidents" note="No incidents in this period." /> : (
            <div className="flex items-center gap-4"><div className="relative h-40 w-40 shrink-0"><ResponsiveContainer><PieChart><Pie data={sev} dataKey="value" nameKey="name" innerRadius={46} outerRadius={70} paddingAngle={2} stroke="none">{sev.map((s) => <Cell key={s.name} fill={SEV_COLORS[s.name]} />)}</Pie><Tooltip {...tip} /></PieChart></ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 grid place-items-center"><div className="text-center"><div className="tnum display text-2xl">{defectTotal}</div><div className="muted text-[11px]">incidents</div></div></div></div>
              <ul className="flex-1 space-y-1.5 text-sm">{Object.entries(d.incidents.severity).map(([k, v]) => <li key={k} className="flex items-center gap-2"><i className="h-2.5 w-2.5 rounded-sm" style={{ background: SEV_COLORS[k] }} /><span className="flex-1 capitalize">{k}</span><span className="tnum muted">{v}</span></li>)}</ul></div>)}
        </Panel>
        <Panel title="Lowest health assets" className="lg:col-span-1">
          {d.lowestHealth.length === 0 ? <StatusNote status="no_data" note="Assets need an inspection score to appear here." /> : (
            <ul className="divide-y" style={{ borderColor: 'var(--border)' }}>{d.lowestHealth.map((a) => (
              <li key={a.id} className="flex items-center gap-3 py-2 text-sm"><div className="min-w-0 flex-1"><div className="truncate font-medium">{a.name}</div><div className="muted truncate text-xs">{a.assetId} · {label(a.category)}</div></div>
                <span className="tnum rounded-md px-2 py-0.5 text-xs font-semibold" style={{ background: `${a.healthScore < 40 ? '#ef4444' : a.healthScore < 70 ? '#f59e0b' : '#10b981'}22`, color: a.healthScore < 40 ? '#ef4444' : a.healthScore < 70 ? '#f59e0b' : '#10b981' }}>{fmtNum(a.healthScore)}</span></li>))}</ul>)}
        </Panel>
      </div>

      <Panel title="Incidents per day">
        <div className="h-52"><ResponsiveContainer><BarChart data={d.incidents.perDay}><CartesianGrid vertical={false} stroke="var(--border)" /><XAxis dataKey="date" tick={tick} tickFormatter={(v: string) => v.slice(5)} interval="preserveStartEnd" axisLine={false} tickLine={false} />
          <YAxis allowDecimals={false} tick={tick} axisLine={false} tickLine={false} width={28} /><Tooltip {...tip} cursor={{ fill: 'rgba(148,163,184,.08)' }} /><Bar isAnimationActive={false} dataKey="count" name="Incidents" fill="var(--accent)" radius={[3, 3, 0, 0]} maxBarSize={18} /></BarChart></ResponsiveContainer></div>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-5">
        <Panel title="Detections by class" className="lg:col-span-3">
          {!dd || dd.classes.length === 0 ? <StatusNote status="no_data" note="Run an analysis in the Detection Studio to see class counts." /> : (
            <div className="grid gap-2 sm:grid-cols-2">{dd.classes.map((c) => (
              <div key={c.label} className="rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}>
                <div className="flex items-baseline justify-between"><span className="text-sm font-medium capitalize">{label(c.label)}</span><span className="tnum display text-2xl">{c.total}</span></div>
                <div className="muted mt-1 text-xs">{c.avgConfidence != null ? `avg confidence ${Math.round(c.avgConfidence * 100)}%` : ''} · {c.confirmed} confirmed · {c.rejected} rejected · {c.pending} pending</div>
                <div className="mt-1.5 text-xs">{c.reviewerPrecision != null ? <span style={{ color: 'var(--accent)' }}>Reviewers confirmed {Math.round(c.reviewerPrecision * 100)}% of {c.reviewed} reviewed boxes</span> : <span className="muted">Reviewer agreement appears after 5 reviewed boxes</span>}</div>
              </div>))}</div>)}
          {dd && <p className="muted mt-3 text-xs">{dd.note}</p>}
        </Panel>
        <Panel title="Detections over time" className="lg:col-span-2">
          {!dd || dd.boxes === 0 ? <StatusNote status="no_data" note="No detections in this period." /> : (
            <div className="h-56"><ResponsiveContainer><BarChart data={dd.histogram}><CartesianGrid vertical={false} stroke="var(--border)" /><XAxis dataKey="date" tick={tick} tickFormatter={(v: string) => v.slice(5)} interval="preserveStartEnd" axisLine={false} tickLine={false} />
              <YAxis allowDecimals={false} tick={tick} axisLine={false} tickLine={false} width={28} /><Tooltip {...tip} cursor={{ fill: 'rgba(148,163,184,.08)' }} /><Bar isAnimationActive={false} dataKey="count" name="Detected issues" fill="#6aa7e0" radius={[3, 3, 0, 0]} maxBarSize={18} /></BarChart></ResponsiveContainer></div>)}
        </Panel>
      </div>
      <Panel title="Network length and maintenance spend">
        {!net.data || net.data.assetsWithLength === 0 ? <StatusNote status="no_data" note={net.data?.note ?? 'Loading…'} /> : (
          <div className="grid gap-6 md:grid-cols-3">
            <div><div className="tnum display text-4xl">{net.data.totalKm}<span className="muted ml-1 text-sm">km</span></div><div className="muted text-xs">across {net.data.assetsWithLength} assets with a recorded length</div>
              <div className="muted mt-3 text-xs">Maintenance cost entered: planned {net.data.cost.planned.toLocaleString()} · completed {net.data.cost.completed.toLocaleString()}</div></div>
            <div className="space-y-2 text-sm">{(['good', 'fair', 'poor', 'unknown'] as const).filter((k) => net.data!.byCondition[k] > 0).map((k) => <div key={k}><div className="flex justify-between"><span className="capitalize">{k === 'unknown' ? 'Not yet scored' : k}</span><span className="tnum muted">{Math.round(net.data!.byCondition[k] * 100) / 100} km</span></div><div className="h-2 overflow-hidden rounded-full" style={{ background: 'var(--border)' }}><div className="h-full" style={{ width: `${(net.data!.byCondition[k] / net.data!.totalKm) * 100}%`, background: COND_COLORS[k] }} /></div></div>)}</div>
            <ul className="space-y-1 text-sm">{Object.entries(net.data.byCategory).map(([k, v]) => <li key={k} className="flex justify-between"><span className="capitalize">{label(k)}</span><span className="tnum muted">{Math.round(v * 100) / 100} km</span></li>)}</ul>
          </div>)}
        <p className="muted mt-3 text-xs">Lengths and costs are values entered by users.</p>
      </Panel>
      <p className="muted text-xs">{d.note}</p>
    </div>
  );
}
