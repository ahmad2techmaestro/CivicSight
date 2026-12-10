import { useQuery } from '@tanstack/react-query';
import { chartTip } from '../lib/constants';
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Link } from 'react-router-dom';
import { ArrowUpRight } from 'lucide-react';
import { useAuth } from '../store/auth';
import { api } from '../lib/api';
import { Badge, ErrorBox, Skeleton, Stat, StatusNote } from '../components/ui';

type Summary = {
  generatedAt: string; containsDemoData: boolean;
  assets: { total: number; byCategory: Record<string, number>; riskDistribution: Record<string, number>; averageHealthScore: number | null; scoredAssets: number };
  incidents: { active: number; critical: number; recent: { id: string; title: string; severity: string; status: string; asset: { assetId: string; name: string } | null; createdAt: string; isDemo: boolean }[] };
  detections: { status: string; total: number; last7d: number; review: Record<string, number>; note: string }; predictions: { status: string; note: string }; aiInsights: { status: string; note: string };
  recentActivity: { id: string; action: string; actor: string | null; at: string }[] | null;
};
const RISK_COLORS: Record<string, string> = { low: 'var(--good)', moderate: 'var(--warn)', high: '#e07a35', critical: 'var(--bad)' };
const SEV_COLORS: Record<string, string> = { low: 'var(--good)', medium: 'var(--warn)', high: '#e07a35', critical: 'var(--bad)' };
const tip = chartTip;

const hello = () => { const h = new Date().getHours(); return h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const since = (d: string) => { const m = Math.round((Date.now() - +new Date(d)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };

export default function Dashboard() {
  const user = useAuth((s) => s.user);
  const { data, error, isLoading, refetch, dataUpdatedAt } = useQuery({ queryKey: ['dashboard'], queryFn: () => api<Summary>('/dashboard/summary'), refetchInterval: 30_000 });

  if (isLoading) return <div className="space-y-4"><Skeleton className="h-12 w-72" /><div className="grid gap-4 lg:grid-cols-3"><Skeleton className="h-64" /><Skeleton className="h-64" /><Skeleton className="h-64" /></div><Skeleton className="h-72" /></div>;
  if (error || !data) return <ErrorBox message={(error as Error)?.message ?? 'No data'} onRetry={() => refetch()} />;

  const cats = Object.entries(data.assets.byCategory).map(([name, value]) => ({ name: name.replace('_', ' '), value })).sort((a, b) => b.value - a.value);
  const risk = Object.entries(data.assets.riskDistribution);
  const health = data.assets.averageHealthScore; const empty = data.assets.total === 0;
  const rv = data.detections.review; const reviewed = (rv.confirmed ?? 0) + (rv.rejected ?? 0); const rTotal = reviewed + (rv.pending ?? 0);
  const hTone = health == null ? 'var(--muted)' : health < 50 ? 'var(--bad)' : health < 70 ? 'var(--warn)' : 'var(--good)';

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1>{hello()}, {user?.name?.split(' ')[0]}</h1><p className="muted mt-1.5 text-sm">Live from the platform database · updated {new Date(dataUpdatedAt).toLocaleTimeString()}</p></div>
        {data.containsDemoData && <Badge text="Contains demo data (seed:demo)" color="#d9962a" />}
      </div>

      <div className="grid gap-4 xl:grid-cols-12">
        {/* headline card */}
        <section className="glass flex flex-col p-5 sm:p-6 xl:col-span-4" aria-label="Infrastructure health">
          <div className="muted text-[13px]">Average health score</div>
          <div className="tnum mt-2 flex items-baseline gap-2"><span className="text-[3.2rem] font-light leading-none tracking-tight" style={{ color: hTone }}>{health ?? '—'}</span>{health != null && <span className="muted text-sm">/ 100</span>}</div>
          <p className="muted mt-1 text-xs">{health == null ? 'No scored assets yet' : `${data.assets.scoredAssets} of ${data.assets.total} assets scored`}</p>
          <div className="mt-5 flex gap-2"><Link to="/infrastructure" className="btn flex-1"><ArrowUpRight size={15} />Registry</Link><Link to="/map" className="btn btn-ghost flex-1">Open map</Link></div>
          <div className="mt-5 grid grid-cols-3 gap-2">
            {cats.slice(0, 3).map((c) => <div key={c.name} className="rounded-2xl p-3 chip"><div className="muted truncate text-[11px] capitalize">{c.name}</div><div className="tnum mt-1 text-lg font-medium">{c.value}</div></div>)}
            {cats.length === 0 && <p className="muted col-span-3 text-xs">Register assets to see categories here.</p>}
          </div>
        </section>

        {/* KPI tiles */}
        <div className="grid grid-cols-2 gap-4 xl:col-span-4">
          <Stat feature label="Infrastructure assets" value={data.assets.total} hint={empty ? 'None registered yet' : `${Object.keys(data.assets.byCategory).length} categories`} />
          <Stat label="Active incidents" value={data.incidents.active} tone={data.incidents.active ? 'warn' : 'good'} delay={0.05} hint="open or investigating" />
          <Stat label="Critical incidents" value={data.incidents.critical} tone={data.incidents.critical ? 'danger' : 'good'} delay={0.1} />
          <Stat label="Detections, 7 days" value={data.detections.last7d} delay={0.15} hint={`${data.detections.total} analyses in total`} />
        </div>

        {/* chart */}
        <section className="glass p-5 sm:p-6 xl:col-span-4" aria-label="Assets by category">
          <h3 className="text-[15px] font-semibold tracking-tight">Assets by category</h3>
          {cats.length === 0 ? <div className="mt-4"><StatusNote status="no_data" note="Register assets to see the category breakdown." /></div> : (
            <div className="mt-3 h-[13.5rem]"><ResponsiveContainer><BarChart data={cats} margin={{ left: -22, right: 4, top: 8 }}><CartesianGrid vertical={false} stroke="var(--border)" />
              <XAxis dataKey="name" tick={{ fill: 'var(--muted)', fontSize: 10 }} axisLine={false} tickLine={false} interval={0} height={34} />
              <YAxis allowDecimals={false} tick={{ fill: 'var(--muted)', fontSize: 11 }} axisLine={false} tickLine={false} /><Tooltip {...tip} cursor={{ fill: 'var(--chip)' }} />
              <Bar dataKey="value" radius={[8, 8, 8, 8]} maxBarSize={26}>{cats.map((c, i) => <Cell key={c.name} fill={i === 0 ? 'var(--accent)' : 'var(--ink)'} />)}</Bar></BarChart></ResponsiveContainer></div>)}
          {risk.length > 0 && <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">{risk.map(([n, v]) => <span key={n} className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: RISK_COLORS[n] ?? 'var(--muted)' }} />{n} <b className="tnum font-medium">{v}</b></span>)}</div>}
        </section>

        {/* left: review progress + AI module status. right: recent incidents + activity */}
        <div className="space-y-4 xl:col-span-4">
          <section className="glass p-5 sm:p-6" aria-label="Human review of detections">
            <h3 className="text-[15px] font-semibold tracking-tight">Detections reviewed by people</h3>
            {rTotal === 0 ? <div className="mt-4"><StatusNote status={data.detections.status} note={data.detections.note} /></div> : <>
              <div className="mt-4 flex items-baseline justify-between"><span className="tnum text-2xl font-light">{reviewed}<span className="muted text-sm"> / {rTotal}</span></span><span className="muted text-xs">{rv.pending ?? 0} waiting</span></div>
              <div className="mt-2 h-2.5 overflow-hidden rounded-full" style={{ background: 'var(--border)' }} role="progressbar" aria-valuenow={reviewed} aria-valuemax={rTotal} aria-label="Reviewed detections"><div className="h-full rounded-full" style={{ width: `${(reviewed / rTotal) * 100}%`, background: 'var(--accent)' }} /></div>
              <p className="muted mt-3 text-xs">{rv.confirmed ?? 0} confirmed · {rv.rejected ?? 0} rejected. {data.detections.note}</p></>}
          </section>
          <section className="glass p-5 sm:p-6" aria-label="AI module status">
            <h3 className="mb-3 text-[15px] font-semibold tracking-tight">AI modules</h3>
            <div className="space-y-3"><StatusNote status={data.predictions.status} note={data.predictions.note} /><StatusNote status={data.aiInsights.status} note={data.aiInsights.note} /></div>
          </section>
        </div>

        <div className="space-y-4 xl:col-span-8">
          <section className="glass p-5 sm:p-6" aria-label="Recent incidents">
            <div className="mb-3 flex items-center justify-between"><h3 className="text-[15px] font-semibold tracking-tight">Recent incidents</h3><Link to="/incidents" className="muted text-xs underline underline-offset-4">All issues</Link></div>
            {data.incidents.recent.length === 0 ? <StatusNote status="no_incidents" note="No incidents have been recorded." /> : (
              <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr><th className="py-2 pr-4 font-medium">Issue</th><th className="pr-4 font-medium">Asset</th><th className="pr-4 font-medium">Severity</th><th className="pr-4 font-medium">Status</th><th className="pr-3 text-right font-medium">When</th></tr></thead>
                <tbody>{data.incidents.recent.map((i) => (
                  <tr key={i.id}><td className="max-w-[16rem] truncate py-2.5 pl-3 pr-4 font-medium">{i.title}</td><td className="muted pr-4 text-xs">{i.asset ? `${i.asset.assetId} · ${i.asset.name}` : 'No linked asset'}</td>
                    <td className="pr-4"><Badge text={i.severity} color={SEV_COLORS[i.severity] ?? 'var(--muted)'} /></td><td className="pr-4 text-xs capitalize">{i.status}</td><td className="muted pr-3 text-right text-xs">{since(i.createdAt)}</td></tr>))}</tbody></table></div>)}
          </section>
          <section className="glass p-5 sm:p-6" aria-label="Recent activity">
            <h3 className="mb-3 text-[15px] font-semibold tracking-tight">Recent activity</h3>
            {data.recentActivity === null ? <StatusNote status="restricted" note="Audit activity is visible to administrators." />
              : data.recentActivity.length === 0 ? <StatusNote status="no_activity" />
              : <ul className="space-y-2 text-sm">{data.recentActivity.map((a) => <li key={a.id} className="flex justify-between gap-3"><span className="font-mono text-xs">{a.action}</span><span className="muted truncate text-xs">{a.actor ?? 'system'} · {since(a.at)}</span></li>)}</ul>}
          </section>
        </div>
      </div>
    </div>
  );
}
