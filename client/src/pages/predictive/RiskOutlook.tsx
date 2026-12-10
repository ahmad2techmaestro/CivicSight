import { Fragment, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, qs } from '../../lib/api';
import { Badge, ErrorBox, Panel, Skeleton, StatusNote } from '../../components/ui';
import { hasPerm, useAuth } from '../../store/auth';
import { label } from '../../lib/constants';

type Score = { index: number; score: number; band: 'low' | 'elevated' | 'high'; drivers: { factor: string; effect: number }[] };
type Sev = { classes: string[]; probabilities: number[]; p_high_or_worse: number; expected_class: string; drivers: { factor: string; effect: number }[] };
type Item = { asset: { id: string; assetId: string; name: string; category: string; critical: boolean }; deterioration30d: Score | null; flood30d: Score | null; failure90d: Score | null; maintenance90d: Score | null; severity: Sev | null; inputs: Record<string, number | string | null>; coverage: number; missingExternal: string[] };
const TARGETS = [['deterioration', 'Road / asset deterioration, 30 days', 'deterioration30d'], ['failure', 'Infrastructure failure, 90 days', 'failure90d'], ['flood', 'Flood / waterlogging, 30 days', 'flood30d'], ['severity', 'Damage severity', 'severity'], ['maintenance', 'Maintenance needed, 90 days', 'maintenance90d']] as const;
const BAND: Record<string, string> = { low: '#10b981', elevated: '#f59e0b', high: '#ef4444' };
const SECTIONS = [['outlook', 'Risk outlook'], ['maintenance', 'Maintenance forecast'], ['budget', 'Budget'], ['priorities', 'Repair priority'], ['model', 'Model & evidence']] as const;
type Section = (typeof SECTIONS)[number][0];
const FACTOR_LABEL: Record<string, string> = { age_ratio: 'Age vs design life', health: 'Latest health score', health_slope_30d: 'Health trend / 30 d', days_since_inspection: 'Days since inspection', incidents_90d: 'Incidents 90 d', incidents_365d: 'Incidents 12 mo', max_sev_365d: 'Worst severity (0-4)', repairs_365d: 'Repairs 12 mo', days_since_repair: 'Days since repair', traffic_load: 'Traffic load index', rain_30d_mm: 'Peak 72 h rain, 30 d (mm)', heavy_rain_days_30d: 'Heavy-rain observations', drainage_health: 'Nearby drainage health', waterlog_incidents_365d: 'Waterlogging incidents 12 mo' };
const fmt = (v: unknown) => (v === null || v === undefined ? <span className="muted">not recorded</span> : typeof v === 'number' ? Math.round(v * 100) / 100 : String(v));

export default function RiskOutlook() {
  const [sec, setSec] = useState<Section>('outlook'); const me = useAuth((s) => s.user); const canRun = hasPerm(me, 'predictions:run'); const qc = useQueryClient();
  const st = useQuery({ queryKey: ['risk', 'status'], queryFn: () => api<any>('/risk/status') });
  const train = useMutation({ mutationFn: () => api('/risk/train', { method: 'POST', body: { n: 2000 } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['risk'] }) });
  const ready = st.data?.status === 'prototype';
  return (
    <div className="space-y-4">
      <div role="note" className="glass p-3 text-sm" style={{ borderColor: '#f59e0b66' }}><Badge text="prototype" color="#f59e0b" /> These scores come from models trained on a <b>simulated city</b>. They rank assets by how risky their recorded condition looks under the simulator's rules. They are <b>not</b> measured likelihoods and have not been validated on real outcomes; the Model tab shows how that will be measured.</div>
      {st.isLoading ? <Skeleton className="h-24" /> : st.error ? <ErrorBox message={(st.error as Error).message} /> : !ready ? (
        <Panel title="No risk model yet"><p className="muted text-sm">{st.data?.reason ?? 'Train the prototype model to see risk scores.'}</p>
          {canRun && st.data?.status === 'no_model' && <button className="btn mt-3 !h-9" disabled={train.isPending} onClick={() => train.mutate()}>{train.isPending ? 'Training on 2,000 simulated assets…' : 'Train prototype on simulated data'}</button>}
          {train.error && <p role="alert" className="mt-2 text-xs text-red-500">{(train.error as Error).message}</p>}</Panel>
      ) : (<>
        <div className="flex flex-wrap gap-x-6 gap-y-1 border-b" style={{ borderColor: 'var(--border)' }} role="tablist">{SECTIONS.map(([k, t]) => <button key={k} role="tab" aria-selected={sec === k} onClick={() => setSec(k)} className={`-mb-px border-b-2 pb-2.5 pt-1 text-sm transition-colors ${sec === k ? 'font-semibold' : 'muted hover:text-[var(--text)]'}`} style={{ borderColor: sec === k ? 'var(--accent)' : 'transparent' }}>{t}</button>)}</div>
        {sec === 'outlook' && <Outlook status={st.data} />}{sec === 'maintenance' && <Maintenance />}{sec === 'budget' && <Budget canRun={canRun} />}{sec === 'priorities' && <Priorities />}{sec === 'model' && <ModelEvidence status={st.data} canRun={canRun} onTrain={() => train.mutate()} training={train.isPending} />}
      </>)}
    </div>
  );
}


const BAND_OF = (idx: number) => (idx >= 45 ? 'high' : idx >= 20 ? 'elevated' : 'low');
const BAND_LABEL: Record<string, string> = { low: 'Low', elevated: 'Elevated', high: 'High' };
const idxOf = (i: Item, key: string): number | null => { const v: any = (i as any)[key]; if (!v) return null; return key === 'severity' ? Math.round(v.p_high_or_worse * 100) : v.index; };
const SHORT: Record<string, string> = { deterioration: 'Deterioration', failure: 'Failure', flood: 'Flood', severity: 'Severity', maintenance: 'Maintenance' };
const CATS = ['road', 'bridge', 'building', 'drainage', 'pipeline', 'traffic', 'streetlight', 'public_asset'];
const DEPLOY_KEY: Record<string, string> = { deterioration30d: 'deterioration_30d', flood30d: 'flood_30d', failure90d: 'failure_90d', maintenance90d: 'maintenance_90d', severity: 'severity' };

/** A drawing-office scale: the track is tinted by band zone (cut-offs at 20 and 45) and a tick marks the asset. Position carries the value, so colour is never the only signal. */
function Ruler({ v, big = false }: { v: number; big?: boolean }) {
  const band = BAND_OF(v); const h = big ? 8 : 6;
  return (<div className="relative w-full" style={{ height: h + 10 }} role="img" aria-label={`${v} of 100, ${band}`}>
    <div className="absolute inset-x-0 top-1/2 flex -translate-y-1/2 overflow-hidden rounded-full" style={{ height: h }}>
      <i style={{ width: '20%', background: `${BAND.low}30` }} /><i style={{ width: '25%', background: `${BAND.elevated}30` }} /><i style={{ width: '55%', background: `${BAND.high}30` }} /></div>
    <div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-sm" style={{ left: `${Math.min(99, Math.max(1, v))}%`, width: 3, height: h + 10, background: BAND[band], boxShadow: `0 0 0 2px var(--panel-solid)` }} />
  </div>);
}

function Outlook({ status }: { status: any }) {
  const [sort, setSort] = useState<string>('deterioration'); const [cat, setCat] = useState(''); const [band, setBand] = useState(''); const [text, setText] = useState(''); const [openId, setOpenId] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['risk', 'assets', 'all'], queryFn: () => api<{ items: Item[]; total: number }>(`/risk/assets${qs({ sort: 'deterioration', limit: 500 })}`) });
  const key = TARGETS.find((t) => t[0] === sort)![2]; const deployed = (k: string) => status.deployed?.includes(DEPLOY_KEY[k]);
  const all = q.data?.items ?? [];
  const rows = useMemo(() => all.filter((i) => (!cat || i.asset.category === cat) && (!text || `${i.asset.name} ${i.asset.assetId}`.toLowerCase().includes(text.toLowerCase())) && (!band || BAND_OF(idxOf(i, key) ?? 0) === band))
    .sort((a, b) => (idxOf(b, key) ?? -1) - (idxOf(a, key) ?? -1)), [all, cat, text, band, key]);
  const scoped = useMemo(() => all.filter((i) => !cat || i.asset.category === cat), [all, cat]);
  const dist = useMemo(() => { const d = { low: 0, elevated: 0, high: 0 }; for (const i of scoped) { const v = idxOf(i, key); if (v !== null) d[BAND_OF(v) as keyof typeof d]++; } return d; }, [scoped, key]);
  const total = dist.low + dist.elevated + dist.high;
  const matrix = useMemo(() => CATS.map((c) => { const items = all.filter((i) => i.asset.category === c); return { c, n: items.length, cells: TARGETS.map(([k, , tk]) => { const vals = items.map((i) => idxOf(i, tk)).filter((x): x is number => x !== null); return { k, high: vals.filter((x) => BAND_OF(x) === 'high').length, n: vals.length }; }) }; }).filter((r) => r.n > 0), [all]);
  const insights = useMemo(() => {
    const out: { tone: 'warn' | 'info'; text: string }[] = []; const hi = scoped.filter((i) => (idxOf(i, key) ?? 0) >= 45);
    if (hi.length) { const by: Record<string, number> = {}; hi.forEach((i) => (by[i.asset.category] = (by[i.asset.category] ?? 0) + 1)); const [c, n] = Object.entries(by).sort((a, b) => b[1] - a[1])[0]; if (hi.length >= 3 && n / hi.length >= 0.5) out.push({ tone: 'info', text: `${n} of the ${hi.length} high-band assets are ${label(c).toLowerCase()}s, so the risk is concentrated in one asset type.` }); }
    const crit = hi.filter((i) => i.asset.critical); if (crit.length) out.push({ tone: 'warn', text: `${crit.length} critical asset${crit.length > 1 ? 's are' : ' is'} in the high band: ${crit.slice(0, 3).map((i) => i.asset.name).join(', ')}${crit.length > 3 ? '…' : ''}.` });
    const miss = scoped.filter((i) => i.missingExternal.length > 0).length; if (scoped.length && miss / scoped.length >= 0.5) out.push({ tone: 'info', text: `${Math.round((miss / scoped.length) * 100)}% of assets have no traffic, rainfall or nearby-drainage data. Their scores rely on inspections and incidents only; recording those inputs would make the ranking better informed.` });
    return out.slice(0, 3);
  }, [scoped, key]);
  const open = all.find((i) => i.asset.id === openId) ?? null;
  const flip = (b: string) => setBand(band === b ? '' : b);
  return (
    <div className="space-y-4">
      {q.isLoading ? <Skeleton className="h-44" /> : q.error ? <ErrorBox message={(q.error as Error).message} /> : (<>
      <section className="glass grid gap-6 p-5 sm:p-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]" aria-label="Portfolio overview">
        <div className="space-y-4">
          <div><div className="display text-[3.2rem] leading-none tnum">{dist.high}<span className="muted text-2xl"> / {total}</span></div>
            <p className="mt-1 text-sm">{cat ? label(cat).toLowerCase() + ' assets' : 'assets'} in the <b>high</b> band for {SHORT[sort].toLowerCase()} risk</p></div>
          <div role="group" aria-label="Filter by band"><div className="flex h-3 overflow-hidden rounded-full" style={{ background: 'var(--border)' }}>
            {(['high', 'elevated', 'low'] as const).map((b) => dist[b] > 0 && <button key={b} aria-pressed={band === b} aria-label={`${BAND_LABEL[b]}: ${dist[b]} assets`} title={`${BAND_LABEL[b]}: ${dist[b]}`} onClick={() => flip(b)} className="h-full transition-opacity" style={{ width: `${(dist[b] / total) * 100}%`, background: BAND[b], opacity: band && band !== b ? 0.25 : 1 }} />)}</div>
            <div className="mt-2 flex gap-4 text-xs">{(['high', 'elevated', 'low'] as const).map((b) => <button key={b} onClick={() => flip(b)} className={`flex items-center gap-1.5 ${band === b ? 'font-semibold' : 'muted'}`}><i className="h-2 w-2 rounded-sm" style={{ background: BAND[b] }} />{BAND_LABEL[b]} <span className="tnum">{dist[b]}</span></button>)}</div></div>
          {insights.length > 0 && <ul className="space-y-1.5 border-t pt-3 text-[13px]" style={{ borderColor: 'var(--border)' }}>{insights.map((s) => <li key={s.text} className="flex gap-2"><i className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: s.tone === 'warn' ? '#e5a13a' : 'var(--accent)' }} /><span>{s.text}</span></li>)}
            <li className="muted text-[11px]">Notes above are counted from the scores on this page by fixed rules, not written by a model.</li></ul>}
        </div>
        <div className="min-w-0"><div className="muted mb-2 text-xs">High-band assets by type and risk. Select a cell to filter.</div>
          <div className="overflow-x-auto"><table className="w-full text-xs"><thead><tr className="muted"><th className="py-1 text-left font-normal">Type</th>{TARGETS.map(([k]) => <th key={k} className="px-1 text-center font-normal">{SHORT[k]}</th>)}</tr></thead><tbody>
            {matrix.map((r) => <tr key={r.c}><td className="py-0.5 pr-2">{label(r.c)} <span className="muted tnum">{r.n}</span></td>{r.cells.map((c, n) => { const share = c.n ? c.high / c.n : 0; const on = cat === r.c && sort === c.k; const off = !deployed(TARGETS[n][2]);
              return <td key={c.k} className="p-0.5"><button disabled={off} aria-label={`${label(r.c)} ${SHORT[c.k]}: ${c.high} high`} onClick={() => { setCat(on ? '' : r.c); setSort(c.k); setBand(on ? '' : 'high'); }} className="tnum h-8 w-full rounded-md text-center transition-shadow disabled:opacity-30" style={{ background: off ? 'transparent' : `color-mix(in srgb, ${BAND.high} ${Math.round(share * 70)}%, var(--border))`, boxShadow: on ? 'inset 0 0 0 2px var(--accent)' : undefined }}>{off ? '–' : c.high}</button></td>; })}</tr>)}</tbody></table></div></div>
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Risk type" className="flex rounded-xl border p-0.5" style={{ borderColor: 'var(--border-strong)' }}>{TARGETS.map(([k, t, tk]) => <button key={k} role="tab" aria-selected={sort === k} disabled={!deployed(tk)} title={deployed(tk) ? t : `${t}: not deployed (model did not beat the baseline)`} onClick={() => setSort(k)} className={`rounded-lg px-3 py-1.5 text-xs transition-colors disabled:opacity-35 ${sort === k ? 'font-semibold' : 'muted'}`} style={sort === k ? { background: 'color-mix(in srgb, var(--accent) 18%, transparent)' } : undefined}>{SHORT[k]}</button>)}</div>
        <input className="input !h-9 max-w-56 text-sm" type="search" placeholder="Find an asset" aria-label="Find an asset" value={text} onChange={(e) => setText(e.target.value)} />
        <select aria-label="Asset type" className="input !h-9 max-w-40 text-sm" value={cat} onChange={(e) => setCat(e.target.value)}><option value="">All types</option>{CATS.map((c) => <option key={c} value={c}>{label(c)}</option>)}</select>
        {(band || cat || text) && <button className="muted text-xs underline-offset-2 hover:underline" onClick={() => { setBand(''); setCat(''); setText(''); }}>Clear filters</button>}
        <span className="muted ml-auto text-xs tnum">{rows.length} shown</span>
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_400px]">
        <section className="glass overflow-hidden" aria-label="Ranked assets">
          {rows.length === 0 ? <p className="muted p-6 text-sm">{all.length === 0 ? 'No assets to score yet. Add assets and record inspections first.' : 'No assets match these filters.'}</p> : (
            <ol className="max-h-[720px] divide-y overflow-y-auto" style={{ borderColor: 'var(--border)' }}>{rows.map((i, n) => { const v = idxOf(i, key) ?? 0; const b = BAND_OF(v); const sel = openId === i.asset.id;
              return (<li key={i.asset.id}><button onClick={() => setOpenId(sel ? null : i.asset.id)} aria-pressed={sel} className="grid w-full grid-cols-[2rem_minmax(0,1fr)_minmax(7rem,11rem)_3rem] items-center gap-3 px-4 py-3 text-left transition-colors hover:chip" style={sel ? { background: 'color-mix(in srgb, var(--accent) 10%, transparent)', boxShadow: 'inset 3px 0 0 var(--accent)' } : undefined}>
                <span className="muted tnum text-xs">{n + 1}</span>
                <span className="min-w-0"><span className="block truncate text-sm font-medium">{i.asset.name}{i.asset.critical && <span title="critical asset" className="ml-1 text-amber-400">◆</span>}</span>
                  <span className="muted block truncate text-xs">{i.asset.assetId} · {label(i.asset.category)} · {Math.round(i.coverage * 100)}% of inputs recorded</span></span>
                <Ruler v={v} /><span className="tnum text-right text-base font-semibold" style={{ color: BAND[b] }}>{v}</span></button></li>); })}</ol>)}
          <p className="muted border-t px-4 py-2 text-[11px]" style={{ borderColor: 'var(--border)' }}>Scale 0–100 from the prototype model's score. Zones: low under 20, elevated 20–44, high 45 and over. A ranking aid, not a probability.</p>
        </section>
        <aside className="xl:sticky xl:top-4 xl:self-start" aria-label="Asset detail">{open ? <Detail item={open} onClose={() => setOpenId(null)} /> : (
          <div className="glass p-6 text-sm"><div className="display text-xl">Select an asset</div><p className="muted mt-1">See all five estimates on one scale, what moves each one, and which of the 14 inputs were actually recorded.</p></div>)}</aside>
      </div></>)}
    </div>
  );
}

function Detail({ item, onClose }: { item: Item; onClose: () => void }) {
  const [t, setT] = useState('deterioration'); const tk = TARGETS.find((x) => x[0] === t)![2]; const v: any = (item as any)[tk];
  const drivers: { factor: string; effect: number }[] = v?.drivers ?? []; const maxE = Math.max(0.01, ...drivers.map((d) => Math.abs(d.effect)));
  const recorded = Object.keys(FACTOR_LABEL).filter((k) => item.inputs[k] !== null && item.inputs[k] !== undefined);
  return (<div className="glass space-y-4 p-5">
    <header className="flex items-start justify-between gap-2"><div className="min-w-0"><h3 className="display truncate text-2xl leading-tight">{item.asset.name}</h3><div className="muted text-xs">{item.asset.assetId} · {label(item.asset.category)}{item.asset.critical && ' · critical asset'}</div></div><button className="muted text-xs" onClick={onClose} aria-label="Close detail">Close</button></header>
    <div className="space-y-2.5">{TARGETS.map(([k, , tk2]) => { const x = idxOf(item, tk2); return (<button key={k} onClick={() => x !== null && setT(k)} disabled={x === null} aria-pressed={t === k} className="grid w-full grid-cols-[5.5rem_1fr_2rem] items-center gap-2 rounded-lg px-1.5 py-0.5 text-left disabled:opacity-40" style={t === k ? { background: 'color-mix(in srgb, var(--accent) 12%, transparent)' } : undefined}>
      <span className="text-xs">{SHORT[k]}</span>{x === null ? <span className="muted text-xs">not deployed</span> : <Ruler v={x} />}<span className="tnum text-right text-sm font-semibold" style={{ color: x === null ? undefined : BAND[BAND_OF(x)] }}>{x ?? ''}</span></button>); })}</div>
    {v && <div className="border-t pt-3" style={{ borderColor: 'var(--border)' }}>
      <div className="mb-2 text-xs font-medium">What moves the {SHORT[t].toLowerCase()} score</div>
      {t === 'severity' && v.classes && <div className="mb-3"><div className="flex h-2.5 overflow-hidden rounded-full">{v.classes.map((c: string, n: number) => <i key={c} title={`${c} ${Math.round(v.probabilities[n] * 100)}%`} style={{ width: `${v.probabilities[n] * 100}%`, background: ['#10b981', '#84cc16', '#f59e0b', '#ef4444'][n] }} />)}</div>
        <div className="muted mt-1 flex justify-between text-[11px]">{v.classes.map((c: string, n: number) => <span key={c}>{c} <span className="tnum">{Math.round(v.probabilities[n] * 100)}%</span></span>)}</div></div>}
      {drivers.length === 0 ? <p className="muted text-xs">No single input moves this score by a noticeable amount.</p> : <ul className="space-y-1.5">{drivers.map((d) => <li key={d.factor} className="grid grid-cols-[minmax(0,1fr)_7rem_3.2rem] items-center gap-2 text-xs"><span className="muted truncate">{d.factor}</span>
        <span className="relative h-2 rounded-full" style={{ background: 'var(--border)' }}><i className="absolute inset-y-0 left-1/2 w-px" style={{ background: 'var(--border-strong)' }} /><i className="absolute inset-y-0 rounded-full" style={{ background: d.effect > 0 ? '#f97316' : '#10b981', width: `${(Math.abs(d.effect) / maxE) * 50}%`, [d.effect > 0 ? 'left' : 'right']: '50%' }} /></span>
        <span className="tnum text-right" style={{ color: d.effect > 0 ? '#f97316' : '#10b981' }}>{d.effect > 0 ? '+' : '−'}{Math.abs(Math.round(d.effect * 100))}</span></li>)}</ul>}
      <p className="muted mt-2 text-[11px]">Points on the 0–100 scale if that input were set to a typical value. Describes the model, not a cause.</p></div>}
    <div className="border-t pt-3" style={{ borderColor: 'var(--border)' }}>
      <div className="mb-2 flex items-baseline justify-between text-xs"><span className="font-medium">Inputs recorded</span><span className="tnum muted">{recorded.length} of {Object.keys(FACTOR_LABEL).length}</span></div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-1">{Object.entries(FACTOR_LABEL).map(([k, l]) => { const have = item.inputs[k] !== null && item.inputs[k] !== undefined; return (<div key={k} className="flex items-center justify-between gap-2 text-[11px]" title={have ? undefined : 'Not recorded; left missing, not guessed'}>
        <span className="flex min-w-0 items-center gap-1.5"><i className="h-2 w-2 shrink-0 rounded-sm" style={have ? { background: 'var(--accent)' } : { boxShadow: 'inset 0 0 0 1px var(--muted)' }} /><span className={`truncate ${have ? '' : 'muted'}`}>{l}</span></span><span className="tnum">{have ? fmt(item.inputs[k]) : ''}</span></div>); })}</div></div>
    <div className="flex gap-2 border-t pt-3" style={{ borderColor: 'var(--border)' }}>
      <Link className="btn !h-9 flex-1 text-xs" to={`/agents?asset=${item.asset.id}`}>Investigate with agents</Link>
      <Link className="btn btn-ghost !h-9 text-xs" to={`/infrastructure?asset=${item.asset.id}`}>Open asset</Link></div>
  </div>);
}

function Maintenance() {
  const [win, setWin] = useState('');
  const q = useQuery({ queryKey: ['risk', 'maint'], queryFn: () => api<any>('/risk/maintenance-forecast') });
  if (q.isLoading) return <Skeleton className="h-40" />; if (q.error) return <ErrorBox message={(q.error as Error).message} />;
  const d = q.data; if (d.status === 'target_not_deployed') return <Panel title="Maintenance forecast"><p className="text-sm">{d.reason}</p></Panel>;
  const W: [string, string][] = [['within_30_days', 'Within 30 days'], ['within_90_days', 'Within 90 days'], ['within_180_days', 'Within 180 days'], ['no_near_term_need', 'No near-term need']];
  return (<Panel title="When maintenance is likely to be needed">
    <div className="mb-4"><div className="flex h-3 overflow-hidden rounded-full" style={{ background: 'var(--border)' }} role="group" aria-label="Filter by window">{W.map(([k, l], n) => (d.summary[k] ?? 0) > 0 && <button key={k} aria-pressed={win === k} aria-label={`${l}: ${d.summary[k]} assets`} onClick={() => setWin(win === k ? '' : k)} className="h-full transition-opacity" style={{ width: `${((d.summary[k] ?? 0) / Math.max(1, d.items.length)) * 100}%`, background: ['#ef4444', '#f59e0b', '#0ea5e9', '#64748b'][n], opacity: win && win !== k ? 0.25 : 1 }} />)}</div>
      <div className="mt-2 grid gap-2 sm:grid-cols-4">{W.map(([k, l], n) => <button key={k} onClick={() => setWin(win === k ? '' : k)} className={`rounded-lg border p-2.5 text-left transition-colors ${win === k ? '' : 'hover:chip'}`} style={{ borderColor: win === k ? 'var(--accent)' : 'var(--border)' }}><div className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-sm" style={{ background: ['#ef4444', '#f59e0b', '#0ea5e9', '#64748b'][n] }} /><span className="muted text-xs">{l}</span></div><div className="display tnum mt-1 text-3xl leading-none">{d.summary[k] ?? 0}</div></button>)}</div></div>
    <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="muted text-xs"><tr><th className="py-2">Asset</th><th>30 d</th><th>90 d</th><th>180 d</th><th>Window</th><th>Trend says</th></tr></thead><tbody>
      {d.items.filter((i: any) => !win || i.window === win).slice(0, 40).map((i: any) => <tr key={i.asset.id} className="border-t" style={{ borderColor: 'var(--border)' }}><td className="py-2">{i.asset.name}{i.alreadyScheduled && <Badge text="scheduled" color="#0ea5e9" />}</td><td className="tnum">{Math.round(i.p30 * 100)}%</td><td className="tnum">{Math.round(i.p90 * 100)}%</td><td className="tnum">{Math.round(i.p180 * 100)}%</td><td className="text-xs">{label(i.window)}</td>
        <td className="text-xs">{i.trendCrossing ? `health may cross ${i.trendCrossing.thresholdScore} in ~${i.trendCrossing.daysEstimate} d` : <span className="muted">no significant trend</span>}</td></tr>)}</tbody></table></div>
    <p className="muted mt-2 text-xs">{d.method}</p></Panel>);
}

function Budget({ canRun }: { canRun: boolean }) {
  const [h, setH] = useState(90); const qc = useQueryClient();
  const b = useQuery({ queryKey: ['risk', 'budget', h], queryFn: () => api<any>(`/risk/budget?horizon=${h}`) }); const c = useQuery({ queryKey: ['risk', 'costs'], queryFn: () => api<any>('/risk/costs') });
  const [edit, setEdit] = useState<{ cat: string; median: string; p25: string; p75: string; note: string } | null>(null);
  const save = useMutation({ mutationFn: () => api(`/risk/costs/${edit!.cat}`, { method: 'PUT', body: { median: Number(edit!.median), ...(edit!.p25 && edit!.p75 ? { p25: Number(edit!.p25), p75: Number(edit!.p75) } : {}), note: edit!.note || undefined } }), onSuccess: () => { setEdit(null); qc.invalidateQueries({ queryKey: ['risk'] }); } });
  const d = b.data; const money = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 0 });
  return (<div className="space-y-4"><div className="grid gap-4 xl:grid-cols-[1fr_380px]">
    <Panel title="Maintenance budget forecast" action={<select aria-label="Horizon" className="input !h-8 text-xs" value={h} onChange={(e) => setH(Number(e.target.value))}>{[30, 90, 180, 365].map((x) => <option key={x} value={x}>Next {x} days</option>)}</select>}>
      {b.isLoading ? <Skeleton className="h-32" /> : b.error ? <ErrorBox message={(b.error as Error).message} /> : d.status === 'target_not_deployed' ? <p className="text-sm">{d.reason}</p> : d.status === 'insufficient_data' ? (<div className="text-sm"><p>{d.reason}</p><p className="muted mt-1 text-xs">Enter a unit cost for the categories on the right. Left out so far: {Object.entries(d.excluded_no_cost ?? {}).map(([k, v]) => `${label(k)} (${v})`).join(', ') || 'none'}.</p></div>) : (<div className="space-y-3 text-sm">
        <div className="grid grid-cols-3 gap-2 text-center">{[['Low (P10)', d.p10], ['Expected', d.expected], ['High (P90)', d.p90]].map(([l, v]) => <div key={l as string} className="rounded-lg border p-2" style={{ borderColor: 'var(--border)' }}><div className="tnum text-xl font-semibold">{money(v as number)}</div><div className="muted text-xs">{l}</div></div>)}</div>
        <div className="muted text-xs">{d.assets_included} assets included · about {d.expected_assets_needing_maintenance} expected to need maintenance in {d.horizon_days} days · committed (already scheduled, not included): {money(d.committed)}</div>
        <table className="w-full text-xs"><tbody>{Object.entries(d.by_category).map(([k, v]: any) => <tr key={k} className="border-t" style={{ borderColor: 'var(--border)' }}><td className="py-1">{label(k)}</td><td className="muted">{v.assets} assets</td><td className="tnum text-right">{money(v.expected)}</td><td className="muted pl-2">{d.costBasis[k]}</td></tr>)}</tbody></table>
        {Object.keys(d.excluded_no_cost).length > 0 && <p className="text-xs text-amber-500">Not included, no cost basis: {Object.entries(d.excluded_no_cost).map(([k, v]) => `${label(k)} (${v})`).join(', ')}. The total is therefore an undercount.</p>}
        <ul className="muted list-disc space-y-0.5 pl-4 text-xs">{d.assumptions.map((a: string) => <li key={a}>{a}</li>)}</ul></div>)}
    </Panel>
    <Panel title="Unit costs">
      <p className="muted mb-2 text-xs">{c.data?.note}</p>
      <ul className="space-y-1 text-xs">{Object.entries(c.data?.costs ?? {}).map(([k, v]: any) => <li key={k} className="flex items-center justify-between gap-2"><span>{label(k)}</span><span className="muted">{v.median ? `${Math.round(v.median).toLocaleString()} · ${v.source}` : 'no cost basis'}</span>
        {canRun && <button className="underline-offset-2 hover:underline" onClick={() => setEdit({ cat: k, median: v.median ? String(Math.round(v.median)) : '', p25: v.p25 ? String(Math.round(v.p25)) : '', p75: v.p75 ? String(Math.round(v.p75)) : '', note: v.note ?? '' })}>set</button>}</li>)}</ul>
      {edit && <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <div className="text-xs font-semibold">Typical repair cost for {label(edit.cat)}</div>
        <div className="grid grid-cols-3 gap-2"><input className="input" required type="number" min={1} placeholder="Median" aria-label="Median cost" value={edit.median} onChange={(e) => setEdit({ ...edit, median: e.target.value })} /><input className="input" type="number" min={1} placeholder="Low (P25)" aria-label="25th percentile cost" value={edit.p25} onChange={(e) => setEdit({ ...edit, p25: e.target.value })} /><input className="input" type="number" min={1} placeholder="High (P75)" aria-label="75th percentile cost" value={edit.p75} onChange={(e) => setEdit({ ...edit, p75: e.target.value })} /></div>
        <input className="input" placeholder="Where this number comes from" aria-label="Source of the cost" value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} />
        <div className="flex gap-2"><button className="btn !h-8 flex-1 text-xs" disabled={save.isPending}>Save cost</button><button type="button" className="btn btn-ghost !h-8 text-xs" onClick={() => setEdit(null)}>Cancel</button></div>{save.error && <p role="alert" className="text-xs text-red-500">{(save.error as Error).message}</p>}</form>}
    </Panel></div>
    <Optimizer />
  </div>);
}

type OptRes = { status: string; reason?: string; budget: number; selected: { assetId: string; code: string; name: string; category: string; priorityScore: number; cost: number; cumulative: number; costSource: string }[]; notSelected: { assetId: string; name: string; category: string; priorityScore: number; cost: number; reason: string }[]; totals: { spend: number; remaining: number; selectedCount: number; candidates: number; valueCaptured: number; valueShare: number; upperQuartileOverBudget: boolean; spendIfUpperQuartile: number }; versus: { method: string; spend: number; valueCaptured: number; gain: number }; sensitivity: { budget: number; valueCaptured: number }[]; excluded: { alreadyScheduled: number; noCostBasis: Record<string, number> }; disclosure: string };
function Optimizer() {
  const me = useAuth((s) => s.user); const canPropose = hasPerm(me, 'maintenance:write'); const qc = useQueryClient(); const [budget, setBudget] = useState('500000'); const [picked, setPicked] = useState<Set<string>>(new Set());
  const run = useMutation({ mutationFn: () => api<OptRes>('/risk/optimize', { method: 'POST', body: { budget: Number(budget) } }), onSuccess: (r) => setPicked(new Set(r.selected?.map((x) => x.assetId) ?? [])) });
  const propose = useMutation({ mutationFn: () => api<{ created: string[]; skipped: { reason: string }[] }>('/risk/optimize/propose', { method: 'POST', body: { budget: Number(budget), assetIds: [...picked] } }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['risk'] }); qc.invalidateQueries({ queryKey: ['maintenance'] }); } });
  const r = run.data; const ok = r?.status === 'ok'; const money = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 0 });
  return (
    <Panel title="Spend a fixed budget where it matters most" action={<Badge text="recommendation" color="#6366f1" />}>
      <p className="muted mb-3 max-w-3xl text-xs">Given a budget, this picks the set of assets with the highest total repair-priority score whose typical repair costs fit, using exact optimisation (0/1 knapsack), and compares it with simply funding the highest scores first. Nothing is scheduled until you propose work orders and a manager approves them.</p>
      <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); propose.reset(); run.mutate(); }}>
        <label className="text-xs font-medium">Budget<input className="input mt-1 !w-48" type="number" min={1} required value={budget} onChange={(e) => setBudget(e.target.value)} /></label>
        <button className="btn !h-10" disabled={run.isPending || !(Number(budget) > 0)}>{run.isPending ? 'Calculating…' : 'Find best set'}</button></form>
      {run.error && <p role="alert" className="mt-3 text-sm text-red-500">{(run.error as Error).message}</p>}
      {r && !ok && <div className="mt-4"><StatusNote status={r.status} note={r.reason} /></div>}
      {ok && r && <div className="mt-5 space-y-4">
        <div className="grid gap-3 sm:grid-cols-4 text-sm">{[['Assets selected', `${r.totals.selectedCount} of ${r.totals.candidates}`], ['Spend', `${money(r.totals.spend)} (left ${money(r.totals.remaining)})`], ['Score captured', `${r.totals.valueCaptured} (${Math.round(r.totals.valueShare * 100)}% of all)`], ['Versus top scores first', r.versus.gain > 0 ? `+${r.versus.gain} better` : r.versus.gain === 0 ? 'same result' : `${r.versus.gain}`]].map(([l, v]) => <div key={l} className="rounded-lg border p-3" style={{ borderColor: 'var(--border)' }}><div className="muted text-xs">{l}</div><div className="tnum mt-1 font-medium">{v}</div></div>)}</div>
        {r.totals.upperQuartileOverBudget && <p className="text-xs text-amber-500">If every selected repair costs the upper-quartile figure, spend would be {money(r.totals.spendIfUpperQuartile)}, above the budget. Keep a contingency.</p>}
        {r.selected.length === 0 ? <p className="muted text-sm">No unscheduled asset with a known repair cost fits this budget.</p> :
          <table className="w-full text-left text-sm"><thead className="muted text-xs"><tr><th className="w-8" /><th className="pb-1.5 font-medium">Asset</th><th className="font-medium">Score</th><th className="font-medium">Cost</th><th className="text-right font-medium">Running total</th></tr></thead><tbody>
            {r.selected.map((x) => <tr key={x.assetId} className="border-t" style={{ borderColor: 'var(--border)' }}><td className="py-2">{canPropose && <input type="checkbox" aria-label={`Include ${x.name}`} checked={picked.has(x.assetId)} onChange={() => setPicked((p) => { const n = new Set(p); n.has(x.assetId) ? n.delete(x.assetId) : n.add(x.assetId); return n; })} />}</td><td>{x.name}<div className="muted text-xs">{label(x.category)} · cost from {x.costSource}</div></td><td className="tnum">{x.priorityScore}</td><td className="tnum">{money(x.cost)}</td><td className="tnum text-right">{money(x.cumulative)}</td></tr>)}</tbody></table>}
        {canPropose && r.selected.length > 0 && <div className="flex flex-wrap items-center gap-3"><button className="btn" disabled={propose.isPending || picked.size === 0 || !!propose.data} onClick={() => propose.mutate()}>{propose.isPending ? 'Creating…' : `Propose ${picked.size} work order${picked.size === 1 ? '' : 's'}`}</button><span className="muted text-xs">Creates proposals only. Approval stays with a manager in Work Orders.</span></div>}
        {propose.error && <p role="alert" className="text-sm text-red-500">{(propose.error as Error).message}</p>}
        {propose.data && <p role="status" className="text-sm">{propose.data.created.length} proposed{propose.data.skipped.length ? `, ${propose.data.skipped.length} skipped (${[...new Set(propose.data.skipped.map((s) => s.reason))].join('; ')})` : ''}. <Link className="underline underline-offset-2" to="/maintenance">Open Work Orders</Link></p>}
        <details className="text-xs"><summary className="muted cursor-pointer">Left out, sensitivity and exclusions</summary>
          <div className="mt-2 space-y-2"><p>{r.versus.method}: spend {money(r.versus.spend)}, score {r.versus.valueCaptured}.</p>
            <p>Budget {money(r.sensitivity[0].budget)} would capture {r.sensitivity[0].valueCaptured}; {money(r.sensitivity[1].budget)} would capture {r.sensitivity[1].valueCaptured}.</p>
            <p>Excluded: {r.excluded.alreadyScheduled} already scheduled{Object.keys(r.excluded.noCostBasis).length ? `; no cost basis for ${Object.entries(r.excluded.noCostBasis).map(([k, v]) => `${label(k)} (${v})`).join(', ')}` : ''}.</p>
            {r.notSelected.length > 0 && <ul className="space-y-0.5">{r.notSelected.map((x) => <li key={x.assetId}>{x.name}: score {x.priorityScore}, cost {money(x.cost)}, {x.reason}</li>)}</ul>}</div></details>
        <p className="muted text-xs">{r.disclosure}</p></div>}
    </Panel>);
}

const KIND: Record<string, string> = { observation: '#10b981', operator: '#e5a13a', prediction: '#f59e0b', policy: '#64748b' };
function Priorities() {
  const q = useQuery({ queryKey: ['risk', 'prio'], queryFn: () => api<any>('/risk/priorities?limit=30') }); const [open, setOpen] = useState<string | null>(null);
  if (q.isLoading) return <Skeleton className="h-40" />; if (q.error) return <ErrorBox message={(q.error as Error).message} />;
  return (<Panel title="Repair priority: what to look at first">
    <table className="w-full text-left text-sm"><thead className="muted text-xs"><tr><th className="py-2">Asset</th><th>Score</th><th>Of which prediction</th><th></th></tr></thead><tbody>
      {q.data.items.map((i: any) => <Fragment key={i.asset.id}><tr className="border-t" style={{ borderColor: 'var(--border)' }}><td className="py-2">{i.asset.name}{i.scheduled && <Badge text="scheduled" color="#0ea5e9" />}</td><td className="tnum font-semibold">{i.priorityScore}</td><td className="tnum text-xs">{i.predictionPoints}</td><td><button className="text-xs underline-offset-2 hover:underline" aria-expanded={open === i.asset.id} onClick={() => setOpen(open === i.asset.id ? null : i.asset.id)}>why</button></td></tr>
        {open === i.asset.id && <tr><td colSpan={4} className="pb-2"><ul className="space-y-0.5 text-xs">{i.components.map((c: any) => <li key={c.factor} className="flex items-center gap-2"><span className="tnum w-12 text-right">{c.points > 0 ? '+' : ''}{c.points}</span><Badge text={c.kind} color={KIND[c.kind]} /><span className="muted">{c.detail}</span></li>)}</ul></td></tr>}</Fragment>)}</tbody></table>
    <p className="muted mt-2 text-xs">{q.data.caveat}</p></Panel>);
}

function ModelEvidence({ status, canRun, onTrain, training }: { status: any; canRun: boolean; onTrain: () => void; training: boolean }) {
  const acc = useQuery({ queryKey: ['risk', 'acc'], queryFn: () => api<any>('/risk/accuracy') });
  return (<div className="space-y-4">
    <Panel title="How the prototype was built" action={canRun && <button className="btn btn-ghost !h-8 text-xs" disabled={training} onClick={onTrain}>{training ? 'Retraining…' : 'Retrain on new simulated data'}</button>}>
      <p className="text-sm">{status.disclosure}</p><p className="muted mt-1 text-xs">Version {status.version} · scikit-learn {status.libraries?.sklearn}{status.libraries?.xgboost ? ' · XGBoost' : ''} · trained in {status.seconds}s on {status.targets?.deterioration_30d ? '' : ''}simulated rows. Four algorithms compete per risk type (logistic regression, random forest, histogram gradient boosting, XGBoost); the best by cross-validated AUC is calibrated. A model is deployed only if it beats a prevalence-only baseline on held-out data.</p>
      <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-xs"><thead className="muted"><tr><th className="py-1">Risk type</th><th>Selected</th><th>Cross-validated AUC by algorithm</th><th>Held-out AUC</th><th>Brier gain vs baseline</th><th>Deployed</th></tr></thead><tbody>
        {Object.entries(status.targets ?? {}).map(([k, v]: any) => <tr key={k} className="border-t align-top" style={{ borderColor: 'var(--border)' }}><td className="py-1.5">{label(k)}<div className="muted">{v.rule}</div></td><td>{label(v.selected)}</td><td>{v.candidates.map((c: any) => `${label(c.model)} ${c.cv_auc}`).join(' · ')}</td><td className="tnum">{v.holdout_auc}</td><td className="tnum">{Math.round(v.brier_gain_vs_baseline * 100)}%</td><td><Badge text={v.deployed ? 'yes' : 'no'} color={v.deployed ? '#10b981' : '#ef4444'} /></td></tr>)}</tbody></table></div>
      <p className="muted mt-2 text-xs">The "rule" under each name is the hand-written formula that generated the simulated outcomes. Because the data was made by those rules, a simple logistic model often wins: it can recover them exactly. These numbers show the pipeline works. They say nothing about real-world accuracy. PyTorch is not used: a neural network adds nothing on this amount of tabular data and would only add something to explain.</p></Panel>
    <Panel title="Measured on real outcomes">
      {acc.isLoading ? <Skeleton className="h-16" /> : acc.error ? <ErrorBox message={(acc.error as Error).message} /> : (<div className="space-y-1 text-sm">
        <div className="flex items-center gap-2"><Badge text={acc.data.status.replace('_', ' ')} color={acc.data.status === 'measured' ? '#10b981' : '#64748b'} /><span className="muted text-xs">{acc.data.storedPredictions} predictions stored · {acc.data.matured} have a follow-up inspection</span></div>
        {acc.data.status === 'measured' ? <p>AUC <b className="tnum">{acc.data.auc}</b> (0.5 = no better than chance) · Brier <b className="tnum">{acc.data.brier}</b> vs baseline <b className="tnum">{acc.data.baselineBrier}</b>. <span className="muted text-xs">{acc.data.note}</span></p> : <p className="text-xs">{acc.data.reason}</p>}
        <p className="muted text-xs">Outcome: {acc.data.outcomeDefinition} Every score shown on this page is stored with its inputs, so this number fills in by itself as inspections are recorded. Only this number, never the simulated one, tells you how well the model works for your city.</p></div>)}
    </Panel>
    <Panel title="Data the risk factors come from"><dl className="grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">{Object.entries(status.factors ?? {}).map(([k, v]: any) => <div key={k}><dt className="font-medium">{v.label}</dt><dd className="muted">{v.source}{status.factorCoverage?.[k] !== undefined && <> · recorded for {status.factorCoverage[k]} of {status.realAssets} assets</>}</dd></div>)}</dl></Panel>
  </div>);
}
