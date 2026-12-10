import { fmtNum } from '../lib/constants';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api, qs, type Paged } from '../lib/api';
import { Badge, ErrorBox, Panel, Skeleton } from '../components/ui';
import { hasPerm, useAuth } from '../store/auth';
import RiskOutlook from './predictive/RiskOutlook';

type Ready = { ready: boolean; reason?: string };
type Dataset = { includeDemo: boolean; excludedDemo: { assets: number; incidents: number }; assets: { total: number; withScore: number; forecastable: number }; inspections: { total: number; trainingPairs: number; from: string | null; to: string | null }; incidents: { total: number; withLocation: number }; readiness: Record<'healthForecast' | 'incidentTrend' | 'anomalies' | 'geoRisk' | 'modelTraining', Ready> };
type Insufficient = { status: 'insufficient_data'; reason: string };
type Fc = { id: string; asset: { assetId: string; name: string }; status: string; reason?: string; method?: string; slope_per_30d?: number; n_points?: number; forecasts?: { horizon_days: number; predicted_score: number; interval_80: number[] }[]; confidence?: { level: string; basis: string }; threshold_crossing?: { status: string; days_estimate?: number; days_range_80?: (number | null)[]; threshold: number }; last_observed?: { score: number; at: string }; mlEstimate?: { predicted_next_score: number; interval_80: number[] } | null; caveat?: string };
type Prio = { method: string; caveat: string; items: { asset: { id: string; assetId: string; name: string }; priorityScore: number; scheduled: boolean; components: { factor: string; points: number; detail: string }[] }[] };
type Trend = Insufficient | { status: 'ok'; verdict: string; p_value: number; recent_4w: number; previous_4w: number; weekly: { week_start: string; count: number }[]; caveat: string };
type Anom = Insufficient | { status: 'ok'; caveat: string; items: { id: string; asset: { assetId: string; name: string }; anomaly_score: number; flagged: boolean; drivers: { feature: string; value: number; peer_median: number }[] }[] };
type Geo = Insufficient | { status: 'ok'; caveat: string; cells: { risk_index: number; incident_count: number; last_incident: string; center: number[] }[]; backtest: { status: string; reason?: string; hit_rate_recency_weighted?: number; share_of_occupied_cells?: number; test_incidents?: number; top_cells?: number } };
type Run = { _id: string; status: string; version?: string; createdAt: string; nPairs?: number; nAssets?: number; metrics?: Record<string, number>; decision?: string; reason?: string; includesDemoData: boolean };
const lvl: Record<string, string> = { very_low: '#ef4444', low: '#f59e0b', medium: '#10b981' };
const FEATURE: Record<string, string> = { healthForecast: 'Health forecast', incidentTrend: 'Incident trend', anomalies: 'Anomaly detection', geoRisk: 'Geographic risk', modelTraining: 'Model training' };

const Pending = ({ x, children }: { x: Insufficient | { status: string }; children: React.ReactNode }) => (x.status === 'insufficient_data' ? <p className="muted py-3 text-sm" role="status">Not enough data: {(x as Insufficient).reason}</p> : <>{children}</>);

export default function Predictive() {
  const me = useAuth((s) => s.user); const qc = useQueryClient(); const [demo, setDemo] = useState(false); const [view, setView] = useState<'recorded' | 'risk'>('recorded');
  const canRun = hasPerm(me, 'predictions:run'); const q = demo ? '?includeDemo=true' : '';
  const ds = useQuery({ queryKey: ['pred', 'dataset', demo], queryFn: () => api<Dataset>(`/predictive/dataset${q}`) });
  const status = useQuery({ queryKey: ['pred', 'status'], queryFn: () => api<{ aiService: string; activeModel: { version: string } | null }>('/predictive/status') });
  const aiOk = status.data?.aiService === 'up';
  if (view === 'risk') return (
    <div className="space-y-6"><div><h1 className="text-2xl font-bold">Predictive Intelligence</h1><ViewTabs view={view} setView={setView} /></div><RiskOutlook /></div>);
  return (
    <div className="space-y-6">
      <div><h1 className="text-2xl font-bold">Predictive Intelligence</h1><ViewTabs view={view} setView={setView} />
        <p className="muted text-sm"><b>Predictions are projections from recorded data, not observations.</b> Each one shows its method, data used, interval and confidence. Where there is not enough data, it says so instead of guessing.</p></div>
      {status.data && !aiOk && <div className="glass p-4 text-sm" role="status" style={{ borderColor: '#f59e0b66' }}><Badge text={status.data.aiService.replace('_', ' ')} color="#f59e0b" /> The analytics service is not available, so forecasts, trends, anomaly detection and geo-risk cannot run. Priorities still work from recorded data.</div>}
      <Panel title="Historical dataset" action={<label className="muted flex items-center gap-2 text-xs"><input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} />Include demo-seeded data</label>}>
        {ds.isLoading ? <Skeleton className="h-24" /> : ds.error ? <ErrorBox message={(ds.error as Error).message} /> : (
          <div className="space-y-3 text-sm">
            <div className="muted">{ds.data!.assets.total} assets · {ds.data!.inspections.total} inspections ({ds.data!.inspections.trainingPairs} consecutive pairs) · {ds.data!.incidents.total} incidents ({ds.data!.incidents.withLocation} located)
              {!demo && (ds.data!.excludedDemo.assets > 0 || ds.data!.excludedDemo.incidents > 0) && <> · <b>excluded demo data:</b> {ds.data!.excludedDemo.assets} assets, {ds.data!.excludedDemo.incidents} incidents</>}{demo && <> · <b className="text-amber-500">demo data included — results are not real</b></>}</div>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">{(Object.keys(FEATURE) as (keyof Dataset['readiness'])[]).map((k) => { const r = ds.data!.readiness[k]; return (
              <div key={k} className="rounded-lg border p-2 text-xs" style={{ borderColor: 'var(--border)' }}><div className="mb-1 flex items-center justify-between font-semibold">{FEATURE[k]}<Badge text={r.ready ? 'ready' : 'needs data'} color={r.ready ? '#10b981' : '#f59e0b'} /></div>{!r.ready && <div className="muted">{r.reason}</div>}</div>); })}</div>
          </div>)}
      </Panel>
      <Priorities demo={demo} />
      {aiOk && <><Forecasts demo={demo} canRun={canRun} onDone={() => qc.invalidateQueries({ queryKey: ['pred', 'history'] })} /><div className="grid gap-4 lg:grid-cols-2"><TrendPanel demo={demo} /><AnomalyPanel demo={demo} /></div><GeoPanel demo={demo} /><ModelPanel demo={demo} canRun={canRun} /></>}
      <History />
    </div>
  );
}

function Priorities({ demo }: { demo: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const r = useQuery({ queryKey: ['pred', 'prio', demo], queryFn: () => api<Prio>(`/predictive/priorities${demo ? '?includeDemo=true' : ''}`) });
  return (
    <Panel title="Maintenance priority (rule-based ranking)">
      {r.isLoading ? <Skeleton className="h-32" /> : r.error ? <ErrorBox message={(r.error as Error).message} /> : r.data!.items.length === 0 ? <p className="muted py-4 text-sm">No assets recorded yet.</p> : (
        <><table className="w-full text-left text-sm"><thead className="muted text-xs uppercase"><tr><th className="py-2">Asset</th><th>Score</th><th>Why</th></tr></thead><tbody>
          {r.data!.items.slice(0, 10).map((i) => (<tr key={i.asset.id} className="cursor-pointer border-t align-top hover:chip" style={{ borderColor: 'var(--border)' }} onClick={() => setOpen(open === i.asset.id ? null : i.asset.id)}>
            <td className="py-2.5">{i.asset.name}<div className="muted text-xs">{i.asset.assetId}{i.scheduled && ' · maintenance already open'}</div></td><td className="font-mono">{i.priorityScore}</td>
            <td className="text-xs">{open === i.asset.id ? <ul className="space-y-0.5">{i.components.map((c) => <li key={c.factor}><span className="font-mono">{c.points > 0 ? '+' : ''}{c.points}</span> {c.detail}</li>)}</ul> : <span className="muted">{i.components.filter((c) => c.points > 0).slice(0, 2).map((c) => c.detail).join(' · ') || '—'} (click for breakdown)</span>}</td></tr>))}</tbody></table>
          <p className="muted mt-2 text-xs">{r.data!.caveat}</p></>)}
    </Panel>
  );
}

function Forecasts({ demo, canRun, onDone }: { demo: boolean; canRun: boolean; onDone: () => void }) {
  const m = useMutation({ mutationFn: () => api<{ items: Fc[]; stored: number; label: string }>('/predictive/forecast', { method: 'POST', body: { includeDemo: demo } }), onSuccess: onDone });
  const [all, setAll] = useState(false);
  const okAll = (m.data?.items.filter((i) => i.status === 'ok') ?? []).sort((a, b) => (a.threshold_crossing?.days_estimate ?? 1e9) - (b.threshold_crossing?.days_estimate ?? 1e9));
  const ok = all ? okAll : okAll.slice(0, 8); const thin = m.data?.items.filter((i) => i.status !== 'ok') ?? [];
  return (
    <Panel title="Health forecast" action={canRun && <button className="btn !py-1" onClick={() => m.mutate()} disabled={m.isPending}>{m.isPending ? 'Running…' : 'Generate & store forecasts'}</button>}>
      {!m.data && !m.error && <p className="muted text-sm">Linear trend of each asset's recorded inspection scores, restarted after the last completed repair. Generating stores the forecasts so they can later be compared with real inspections.</p>}
      {m.error && <ErrorBox message={(m.error as Error).message} />}
      {m.data && <div className="space-y-3">
        <div className="text-xs font-semibold text-amber-500">{m.data.label} · {m.data.stored} stored</div>
        {ok.length === 0 && <p className="muted text-sm">No asset has enough inspections to forecast.</p>}
        {ok.map((f) => (<div key={f.id} className="rounded-xl border p-3 text-sm" style={{ borderColor: 'var(--border)' }}>
          <div className="flex flex-wrap items-center justify-between gap-2"><b>{f.asset.name}</b><span className="flex gap-2"><Badge text={`confidence: ${f.confidence!.level.replace('_', ' ')}`} color={lvl[f.confidence!.level]} /><Badge text="prediction" color="#5b8def" /></span></div>
          <div className="muted text-xs">Last observed {fmtNum(f.last_observed!.score)} · trend {fmtNum(f.slope_per_30d, 2)} / 30 d · {f.confidence!.basis}</div>
          <div className="mt-2 flex flex-wrap gap-3">{f.forecasts!.map((x) => <div key={x.horizon_days} className="rounded-lg border px-3 py-1.5 text-xs" style={{ borderColor: 'var(--border)' }}><div className="muted">+{x.horizon_days} d</div><div className="font-mono text-base">{x.predicted_score}</div><div className="muted">80% range {x.interval_80[0]}–{x.interval_80[1]}</div></div>)}
            {f.mlEstimate && <div className="rounded-lg border px-3 py-1.5 text-xs" style={{ borderColor: '#5b8def' }}><div className="muted">Trained model (next inspection)</div><div className="font-mono text-base">{f.mlEstimate.predicted_next_score}</div><div className="muted">{f.mlEstimate.interval_80[0]}–{f.mlEstimate.interval_80[1]}</div></div>}</div>
          <div className="mt-2 text-xs">{f.threshold_crossing!.status === 'projected' && (f.threshold_crossing!.days_estimate ?? 0) <= 730 ? <>Trend crosses {f.threshold_crossing!.threshold} in about <b>{f.threshold_crossing!.days_estimate} days</b> (80% range {f.threshold_crossing!.days_range_80?.join('–')}).</> : f.threshold_crossing!.status === 'already_below' ? <>Already at or below {f.threshold_crossing!.threshold}.</> : <span className="muted">No threshold crossing projected within 2 years (trend flat, not clearly downward, or too slow).</span>}</div></div>))}
        {okAll.length > 8 && <button className="btn btn-ghost !py-1 text-xs" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${okAll.length} (sorted by soonest projected decline)`}</button>}
        {thin.length > 0 && <details className="text-xs"><summary className="muted cursor-pointer">{thin.length} asset(s) without a forecast</summary><ul className="muted mt-1 space-y-0.5">{thin.map((f) => <li key={f.id}>{f.asset.name}: {f.reason}</li>)}</ul></details>}
      </div>}
    </Panel>
  );
}

function TrendPanel({ demo }: { demo: boolean }) {
  const r = useQuery({ queryKey: ['pred', 'trend', demo], queryFn: () => api<Trend>(`/predictive/trends${demo ? '?includeDemo=true' : ''}`) });
  return (
    <Panel title="Incident trend">
      {r.isLoading ? <Skeleton className="h-40" /> : r.error ? <ErrorBox message={(r.error as Error).message} /> : <Pending x={r.data!}>{r.data!.status === 'ok' && (() => { const t = r.data as Extract<Trend, { status: 'ok' }>; return (<>
        <div className="mb-2 flex items-center gap-2 text-sm"><Badge text={t.verdict.replace(/_/g, ' ')} color={t.verdict === 'increasing' ? '#ef4444' : t.verdict === 'decreasing' ? '#10b981' : '#64748b'} /><span className="muted text-xs">p = {t.p_value} · last 4 weeks {t.recent_4w} vs previous {t.previous_4w}</span></div>
        <div className="h-40"><ResponsiveContainer><BarChart data={t.weekly.map((w) => ({ w: w.week_start.slice(5, 10), n: w.count }))}><CartesianGrid strokeDasharray="3 3" opacity={0.2} /><XAxis dataKey="w" tick={{ fontSize: 10 }} /><YAxis allowDecimals={false} width={28} tick={{ fontSize: 10 }} /><Tooltip /><Bar dataKey="n" fill="var(--accent)" radius={[3, 3, 0, 0]} /></BarChart></ResponsiveContainer></div>
        <p className="muted mt-2 text-xs">{t.caveat}</p></>); })()}</Pending>}
    </Panel>
  );
}
function AnomalyPanel({ demo }: { demo: boolean }) {
  const r = useQuery({ queryKey: ['pred', 'anom', demo], queryFn: () => api<Anom>(`/predictive/anomalies${demo ? '?includeDemo=true' : ''}`) });
  return (
    <Panel title="Unusual assets (vs peers)">
      {r.isLoading ? <Skeleton className="h-40" /> : r.error ? <ErrorBox message={(r.error as Error).message} /> : <Pending x={r.data!}>{r.data!.status === 'ok' && (() => { const a = r.data as Extract<Anom, { status: 'ok' }>; const fl = a.items.filter((i) => i.flagged); return (<>
        {fl.length === 0 ? <p className="muted text-sm">No asset is flagged.</p> : <ul className="space-y-2 text-sm">{fl.map((i) => <li key={i.id}><b>{i.asset.name}</b> <span className="muted text-xs">score {i.anomaly_score}</span><div className="muted text-xs">{i.drivers.map((d) => `${d.feature.replace(/_/g, ' ')}: ${d.value} (peers ${d.peer_median})`).join(' · ')}</div></li>)}</ul>}
        <p className="muted mt-2 text-xs">{a.caveat}</p></>); })()}</Pending>}
    </Panel>
  );
}
function GeoPanel({ demo }: { demo: boolean }) {
  const r = useQuery({ queryKey: ['pred', 'geo', demo], queryFn: () => api<Geo>(`/predictive/geo-risk${demo ? '?includeDemo=true' : ''}`) });
  return (
    <Panel title="Geographic risk index">
      {r.isLoading ? <Skeleton className="h-32" /> : r.error ? <ErrorBox message={(r.error as Error).message} /> : <Pending x={r.data!}>{r.data!.status === 'ok' && (() => { const g = r.data as Extract<Geo, { status: 'ok' }>; const b = g.backtest; return (<>
        <div className="mb-3 rounded-lg border p-2 text-xs" style={{ borderColor: 'var(--border)' }}><b>Backtest:</b> {b.status === 'ok' ? <>the {b.top_cells} highest-index cells held {Math.round(b.hit_rate_recency_weighted! * 100)}% of the {b.test_incidents} hidden recent incidents; they make up {Math.round(b.share_of_occupied_cells! * 100)}% of occupied cells (random picking would catch about that share).</> : <span className="text-amber-500">not possible — {b.reason}</span>}</div>
        <table className="w-full text-left text-sm"><thead className="muted text-xs uppercase"><tr><th className="py-1">Cell centre (lng, lat)</th><th>Index</th><th>Incidents</th><th>Last</th></tr></thead><tbody>{g.cells.slice(0, 8).map((c, i) => <tr key={i} className="border-t" style={{ borderColor: 'var(--border)' }}><td className="py-1.5 font-mono text-xs">{c.center[0]}, {c.center[1]}</td><td>{c.risk_index}</td><td>{c.incident_count}</td><td className="muted text-xs">{new Date(c.last_incident).toLocaleDateString()}</td></tr>)}</tbody></table>
        <p className="muted mt-2 text-xs">{g.caveat}</p></>); })()}</Pending>}
    </Panel>
  );
}
type Readiness = { status: 'no_model' | 'ok'; reason?: string; champion?: { version: string; trainedAt: string; nPairs: number; cvMae: number | null; includesDemoData: boolean }; since?: { newPairs: number; newAssets: number; totalPairsNow: number };
  forwardCheck?: { status: string; reason?: string; n_pairs?: number; metrics?: { mae_model: number; mae_baseline_last_value: number; mae_baseline_trend: number } }; pendingCandidates?: number; recommendation?: { action: 'retrain' | 'wait' | 'not_needed'; reasons: string[]; rule: string } };
type RunX = Run & { retrainOf?: string; decisionNote?: string; deployedAt?: string };
const RCOL: Record<string, string> = { deployed: '#10b981', candidate: '#6366f1', superseded: '#64748b', declined: '#64748b', rejected: '#f59e0b', insufficient_data: '#64748b' };
const ACOL = { retrain: '#f59e0b', wait: '#64748b', not_needed: '#10b981' } as const; const ALBL = { retrain: 'Retrain recommended', wait: 'Wait for more inspections', not_needed: 'No retrain needed' } as const;

function ModelPanel({ demo, canRun }: { demo: boolean; canRun: boolean }) {
  const qc = useQueryClient(); const me = useAuth((x) => x.user); const canDecide = hasPerm(me, 'maintenance:approve');
  const runs = useQuery({ queryKey: ['pred', 'models'], queryFn: () => api<{ items: RunX[] }>('/predictive/models') });
  const rd = useQuery({ queryKey: ['pred', 'readiness', demo], queryFn: () => api<Readiness>(`/predictive/retrain/readiness${qs({ includeDemo: demo ? 'true' : undefined })}`) });
  const [decision, setDecision] = useState<{ id: string; kind: 'promote' | 'decline'; note: string } | null>(null);
  const done = () => { for (const k of ['models', 'status', 'readiness', 'history']) qc.invalidateQueries({ queryKey: ['pred', k] }); };
  const first = useMutation({ mutationFn: () => api('/predictive/train', { method: 'POST', body: { includeDemo: demo } }), onSuccess: done });
  const re = useMutation({ mutationFn: () => api<{ status?: string; reason?: string; next?: string; run?: RunX }>('/predictive/retrain', { method: 'POST', body: { includeDemo: demo } }), onSuccess: done });
  const decide = useMutation({ mutationFn: (v: NonNullable<typeof decision>) => api(`/predictive/retrain/${v.id}/${v.kind}`, { method: 'POST', body: { note: v.note } }), onSuccess: () => { setDecision(null); done(); } });
  const r = rd.data; const items = runs.data?.items ?? []; const f = r?.forwardCheck; const rec = r?.recommendation;
  const metric = (m?: { mae_model: number; mae_baseline_last_value: number; mae_baseline_trend: number }) => m ? `${m.mae_model} / ${m.mae_baseline_last_value} / ${m.mae_baseline_trend}` : '';
  return (
    <Panel title="Retraining from inspection history" action={canRun && (r?.status === 'no_model' ? <button className="btn !py-1" onClick={() => first.mutate()} disabled={first.isPending}>{first.isPending ? 'Training…' : 'Train first model'}</button> : <button className="btn !py-1" onClick={() => re.mutate()} disabled={re.isPending || r?.status !== 'ok'}>{re.isPending ? 'Training…' : 'Train a new candidate'}</button>)}>
      <p className="muted mb-4 max-w-3xl text-xs">A retrain only produces a candidate. It is used for forecasts after a manager promotes it, and an earlier version can be restored. A version must beat both simple baselines (last value, trend) by 10% in cross-validation to be saved at all.</p>
      {(first.error || re.error || decide.error) && <ErrorBox message={((first.error ?? re.error ?? decide.error) as Error).message} />}
      {re.data && (re.data.status === 'no_change' || re.data.status === 'already_pending' || re.data.next) && <p role="status" className="mb-3 text-sm">{re.data.reason ?? re.data.next}</p>}
      {rd.isLoading ? <Skeleton className="h-28" /> : rd.error ? <ErrorBox message={(rd.error as Error).message} /> : r?.status === 'no_model' ? <p className="muted text-sm">{r.reason}</p> : r && rec && (
        <div className="mb-5 grid gap-4 lg:grid-cols-[1fr_1fr]">
          <div className="rounded-xl border p-4" style={{ borderColor: 'var(--border)' }}>
            <div className="flex flex-wrap items-center gap-2"><Badge text={ALBL[rec.action]} color={ACOL[rec.action]} />{!!r.pendingCandidates && <Badge text={`${r.pendingCandidates} awaiting decision`} color="#6366f1" />}</div>
            <ul className="mt-2 space-y-1 text-sm">{rec.reasons.map((x) => <li key={x}>{x}</li>)}</ul>
            <p className="muted mt-3 text-xs">{rec.rule}</p>
          </div>
          <div className="rounded-xl border p-4 text-sm" style={{ borderColor: 'var(--border)' }}>
            <div className="font-medium">Active model <span className="font-mono text-xs">{r.champion!.version}</span></div>
            <p className="muted mt-1 text-xs">Trained {new Date(r.champion!.trainedAt).toLocaleDateString()} on {r.champion!.nPairs} inspection pairs. {r.since!.newPairs} new pairs from {r.since!.newAssets} assets since.</p>
            <div className="mt-3 font-medium">On inspections it has never seen</div>
            {f?.status === 'ok' ? <><p className="tnum mt-1">{metric(f.metrics)}</p><p className="muted text-xs">Average error in score points: model / last value / trend, over {f.n_pairs} pairs. Lower is better.</p></> : <p className="muted mt-1 text-xs">{f?.reason ?? 'Not available.'}</p>}
          </div>
        </div>)}
      {runs.isLoading ? <Skeleton className="h-20" /> : items.length === 0 ? <p className="muted text-sm">No training attempts yet.</p> : (
        <table className="w-full text-left text-sm"><thead className="muted text-xs"><tr><th className="py-1 font-medium">When</th><th className="font-medium">Status</th><th className="font-medium">Version</th><th className="font-medium">Data</th><th className="font-medium">Cross-validated error: model / last value / trend</th><th /></tr></thead><tbody>{items.map((x) => (
          <tr key={x._id} className="border-t align-top" style={{ borderColor: 'var(--border)' }}>
            <td className="py-1.5 text-xs">{new Date(x.createdAt).toLocaleString()}</td>
            <td><Badge text={x.status.replace('_', ' ')} color={RCOL[x.status]} />{x.includesDemoData && <Badge text="demo data" color="#ef4444" />}</td>
            <td className="font-mono text-xs">{x.version ?? '—'}{x.retrainOf && <div className="muted">from {x.retrainOf}</div>}</td>
            <td className="tnum text-xs">{x.nPairs ?? '—'} pairs{x.nAssets ? ` · ${x.nAssets} assets` : ''}</td>
            <td className="text-xs">{x.metrics ? metric(x.metrics as any) : <span className="muted">{x.reason}</span>}{x.decisionNote && <div className="muted mt-0.5">“{x.decisionNote}”</div>}</td>
            <td className="text-right text-xs">{canDecide && x.status === 'candidate' && <><button className="mr-2 underline underline-offset-2" onClick={() => setDecision({ id: x._id, kind: 'promote', note: '' })}>Promote</button><button className="underline underline-offset-2" onClick={() => setDecision({ id: x._id, kind: 'decline', note: '' })}>Decline</button></>}
              {canDecide && x.status === 'superseded' && <button className="underline underline-offset-2" onClick={() => setDecision({ id: x._id, kind: 'promote', note: '' })}>Restore</button>}</td></tr>))}</tbody></table>)}
      {decision && <form className="mt-4 space-y-2 rounded-xl border p-4" style={{ borderColor: 'var(--border-strong)' }} onSubmit={(e) => { e.preventDefault(); decide.mutate(decision); }}>
        <label className="block text-xs font-semibold">{decision.kind === 'promote' ? 'Reason for using this version (recorded in the audit log)' : 'Reason for declining'}<textarea className="input mt-1" rows={2} required minLength={10} maxLength={500} autoFocus value={decision.note} onChange={(e) => setDecision({ ...decision, note: e.target.value })} /></label>
        <div className="flex gap-2"><button className="btn !h-8 text-xs" disabled={decide.isPending || decision.note.trim().length < 10}>{decision.kind === 'promote' ? 'Use this version' : 'Decline candidate'}</button><button type="button" className="btn btn-ghost !h-8 text-xs" onClick={() => setDecision(null)}>Cancel</button></div></form>}
      {!canDecide && <p className="muted mt-3 text-xs">Promoting, declining or restoring a version needs a manager.</p>}
    </Panel>);
}

type Hist = { _id: string; asset: { assetId: string; name: string }; horizonDays: number; targetDate: string; predictedScore: number; interval80: number[]; confidence: { level: string }; generatedAt: string; outcome: { status: string; actual?: number; error?: number; withinInterval?: boolean } };
function History() {
  const [page, setPage] = useState(1);
  const acc = useQuery({ queryKey: ['pred', 'acc'], queryFn: () => api<{ status: string; evaluated: number; due: number; mae?: number; intervalCoverage?: number; nominalCoverage?: number; note?: string }>('/predictive/accuracy') });
  const h = useQuery({ queryKey: ['pred', 'history', page], queryFn: () => api<Paged<Hist>>(`/predictive/history${qs({ page, limit: 8 })}`) });
  return (
    <Panel title="Prediction history & realised accuracy">
      <div className="mb-3 text-sm">{acc.data?.status === 'ok' ? <>Of {acc.data.evaluated} predictions with a real inspection near the target date: mean absolute error <b>{acc.data.mae}</b> points; actual score fell inside the 80% range {Math.round(acc.data.intervalCoverage! * 100)}% of the time (nominal {Math.round(acc.data.nominalCoverage! * 100)}%).</> : <span className="muted">{acc.data?.note ?? '…'}</span>}</div>
      {h.isLoading ? <Skeleton className="h-24" /> : h.error ? <ErrorBox message={(h.error as Error).message} /> : h.data!.items.length === 0 ? <p className="muted text-sm">No stored predictions yet.</p> : (
        <table className="w-full text-left text-sm"><thead className="muted text-xs uppercase"><tr><th className="py-1">Asset</th><th>Target date</th><th>Predicted (80%)</th><th>Observed later</th></tr></thead><tbody>{h.data!.items.map((p) => (
          <tr key={p._id} className="border-t" style={{ borderColor: 'var(--border)' }}><td className="py-1.5">{p.asset?.name}</td><td className="text-xs">{new Date(p.targetDate).toLocaleDateString()} (+{p.horizonDays} d)</td><td className="font-mono text-xs">{p.predictedScore} ({p.interval80[0]}–{p.interval80[1]})</td>
            <td className="text-xs">{p.outcome.status === 'observed' ? <>{p.outcome.actual} · error {p.outcome.error} {p.outcome.withinInterval ? '✓ in range' : '✗ outside range'}</> : <span className="muted">{p.outcome.status === 'pending' ? 'not yet due' : 'no inspection near target'}</span>}</td></tr>))}</tbody></table>)}
      {h.data && h.data.total > h.data.limit && <div className="mt-2 flex gap-2 text-xs"><button className="btn btn-ghost !py-1" disabled={page === 1} onClick={() => setPage(page - 1)}>Prev</button><button className="btn btn-ghost !py-1" disabled={page * h.data.limit >= h.data.total} onClick={() => setPage(page + 1)}>Next</button></div>}
    </Panel>
  );
}

function ViewTabs({ view, setView }: { view: 'recorded' | 'risk'; setView: (v: 'recorded' | 'risk') => void }) {
  return (<div className="mt-2 flex gap-2" role="tablist">{([['recorded', 'Forecasts from recorded data'], ['risk', 'Risk outlook (prototype)']] as const).map(([k, t]) => <button key={k} role="tab" aria-selected={view === k} onClick={() => setView(k)} className={`rounded-lg border px-3 py-1.5 text-sm ${view === k ? 'font-semibold' : 'muted'}`} style={{ borderColor: view === k ? 'var(--accent)' : 'var(--border)' }}>{t}</button>)}</div>);
}
