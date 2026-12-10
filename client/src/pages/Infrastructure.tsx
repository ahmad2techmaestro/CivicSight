import { fmtNum } from '../lib/constants';
import { useState } from 'react';
import { LayoutGrid, Rows3 } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, qs, type Paged } from '../lib/api';
import { useAuth, hasPerm } from '../store/auth';
import { SensorPanel, LifecyclePanel } from '../components/AssetOps';
import { FieldPanel } from '../components/FieldPanel';
import { Badge, ErrorBox, Modal, Pager, Panel, Skeleton } from '../components/ui';
import { CATEGORIES, RISK_COLORS, SEV_COLORS, label } from '../lib/constants';

type Asset = { _id: string; assetId: string; name: string; category: string; condition: string; healthScore?: number; riskLevel: string; location: { coordinates: [number, number] }; isDemo?: boolean };

export default function Infrastructure() {
  const me = useAuth((s) => s.user); const [page, setPage] = useState(1);
  const [q, setQ] = useState(''); const [category, setCategory] = useState(''); const [risk, setRisk] = useState('');
  const [cards, setCards] = useState(false); const [creating, setCreating] = useState(false); const [selected, setSelected] = useState<string | null>(null);
  const { data, error, isLoading, refetch } = useQuery({ queryKey: ['assets', page, q, category, risk], queryFn: () => api<Paged<Asset>>(`/assets${qs({ page, limit: 15, q, category, risk })}`) });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="text-2xl font-bold">Infrastructure Management</h1>
        {hasPerm(me, 'assets:write') && <button className="btn" onClick={() => setCreating(true)}>+ Register asset</button>}</div>
      <Panel>
        <div className="mb-4 grid gap-3 sm:grid-cols-3">
          <input className="input" placeholder="Search name or asset ID" aria-label="Search" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
          <select className="input" aria-label="Category" value={category} onChange={(e) => { setCategory(e.target.value); setPage(1); }}><option value="">All categories</option>{CATEGORIES.map((c) => <option key={c} value={c}>{label(c)}</option>)}</select>
          <select className="input" aria-label="Risk" value={risk} onChange={(e) => { setRisk(e.target.value); setPage(1); }}><option value="">All risk levels</option>{Object.keys(RISK_COLORS).map((r) => <option key={r}>{r}</option>)}</select>
        </div>
        <div className="mb-3 flex justify-end gap-1" role="group" aria-label="View">
          <button className={`btn btn-ghost !h-8 !px-2.5 ${!cards ? 'liquid' : ''}`} aria-pressed={!cards} onClick={() => setCards(false)}><Rows3 size={15} />Table</button>
          <button className={`btn btn-ghost !h-8 !px-2.5 ${cards ? 'liquid' : ''}`} aria-pressed={cards} onClick={() => setCards(true)}><LayoutGrid size={15} />Health cards</button></div>
        {cards && data && data.items.length > 0 ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{data.items.map((a) => { const h = a.healthScore; const c = h == null ? '#64748b' : h >= 70 ? '#10b981' : h >= 40 ? '#f59e0b' : '#ef4444'; const st = h == null ? 'Not inspected' : h >= 70 ? 'Good' : h >= 40 ? 'Fair' : 'Poor'; const R = 26, C = 2 * Math.PI * R;
            return (<button key={a._id} onClick={() => setSelected(a._id)} className="glass glass-hover flex items-center gap-4 p-4 text-left">
              <svg width="64" height="64" viewBox="0 0 64 64" aria-hidden className="shrink-0"><circle cx="32" cy="32" r={R} fill="none" stroke="var(--border-strong)" strokeWidth="6" /><circle cx="32" cy="32" r={R} fill="none" stroke={c} strokeWidth="6" strokeLinecap="round" strokeDasharray={`${((h ?? 0) / 100) * C} ${C}`} transform="rotate(-90 32 32)" />
                <text x="32" y="36" textAnchor="middle" fontSize="15" fontWeight="600" fill="var(--text)" className="tnum">{h ?? '–'}</text></svg>
              <div className="min-w-0 flex-1"><div className="truncate font-medium">{a.name}</div><div className="muted truncate font-mono text-xs">{a.assetId} · {label(a.category)}</div>
                <div className="mt-1.5 flex items-center gap-2 text-xs"><span style={{ color: c }} className="font-medium">{st}</span><Badge text={a.riskLevel} color={RISK_COLORS[a.riskLevel]} /></div></div></button>); })}</div>
        ) : isLoading ? <Skeleton className="h-64" /> : error ? <ErrorBox message={(error as Error).message} onRetry={() => refetch()} /> : data!.items.length === 0 ? (
          <p className="muted py-10 text-center text-sm">No assets match. {hasPerm(me, 'assets:write') ? 'Register one to get started.' : ''}</p>) : (
          <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="muted text-xs uppercase"><tr><th className="py-2">Asset</th><th>Category</th><th>Health</th><th>Risk</th><th>Location</th></tr></thead>
            <tbody>{data!.items.map((a) => (
              <tr key={a._id} className="cursor-pointer border-t hover:chip" style={{ borderColor: 'var(--border)' }} onClick={() => setSelected(a._id)} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && setSelected(a._id)}>
                <td className="py-2.5"><div className="font-medium">{a.name}{a.isDemo && <span className="ml-2 text-[10px] text-amber-500">DEMO</span>}</div><div className="muted font-mono text-xs">{a.assetId}</div></td>
                <td>{label(a.category)}</td><td className="font-mono">{a.healthScore == null ? <span className="muted">not inspected</span> : fmtNum(a.healthScore)}</td>
                <td><Badge text={a.riskLevel} color={RISK_COLORS[a.riskLevel]} /></td>
                <td className="muted font-mono text-xs">{a.location.coordinates[1].toFixed(4)}, {a.location.coordinates[0].toFixed(4)}</td></tr>))}</tbody></table></div>)}
        {data && <Pager page={page} limit={data.limit} total={data.total} onPage={setPage} />}
      </Panel>
      {creating && <CreateAsset onClose={() => setCreating(false)} />}
      {selected && <AssetDetail id={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}

function CreateAsset({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ name: '', category: 'road', lat: '', lng: '', description: '' });
  const m = useMutation({
    mutationFn: () => api('/assets', { method: 'POST', body: { name: f.name, category: f.category, description: f.description || undefined, coordinates: [Number(f.lng), Number(f.lat)] } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['assets'] }); qc.invalidateQueries({ queryKey: ['dashboard'] }); onClose(); },
  });
  const set = (k: string) => (e: React.ChangeEvent<any>) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal title="Register asset" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <div><label className="mb-1 block text-xs" htmlFor="n">Name</label><input id="n" className="input" required minLength={2} value={f.name} onChange={set('name')} /></div>
        <div><label className="mb-1 block text-xs" htmlFor="c">Category</label><select id="c" className="input" value={f.category} onChange={set('category')}>{CATEGORIES.map((c) => <option key={c} value={c}>{label(c)}</option>)}</select></div>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="mb-1 block text-xs" htmlFor="la">Latitude</label><input id="la" className="input" required type="number" step="any" min={-90} max={90} value={f.lat} onChange={set('lat')} /></div>
          <div><label className="mb-1 block text-xs" htmlFor="lo">Longitude</label><input id="lo" className="input" required type="number" step="any" min={-180} max={180} value={f.lng} onChange={set('lng')} /></div></div>
        <div><label className="mb-1 block text-xs" htmlFor="d">Description</label><textarea id="d" className="input" rows={3} maxLength={2000} value={f.description} onChange={set('description')} /></div>
        {m.error && <p role="alert" className="text-sm text-red-500">{(m.error as Error).message}</p>}
        <button className="btn w-full" disabled={m.isPending}>{m.isPending ? 'Saving…' : 'Register'}</button>
      </form>
    </Modal>
  );
}

function AssetDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const me = useAuth((s) => s.user); const qc = useQueryClient();
  const { data, error, isLoading } = useQuery({ queryKey: ['asset', id], queryFn: () => api<{ asset: any; incidents: any[]; maintenance: any[] }>(`/assets/${id}`) });
  const [score, setScore] = useState(''); const [notes, setNotes] = useState('');
  const inspect = useMutation({
    mutationFn: () => api(`/assets/${id}/inspections`, { method: 'POST', body: { score: Number(score), notes: notes || undefined } }),
    onSuccess: () => { setScore(''); setNotes(''); ['asset', 'assets', 'dashboard'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); },
  });
  const a = data?.asset;
  return (
    <Modal title={a ? a.name : 'Asset'} onClose={onClose}>
      {isLoading ? <Skeleton className="h-40" /> : error ? <ErrorBox message={(error as Error).message} /> : a && (
        <div className="space-y-5 text-sm">
          <div className="flex flex-wrap items-center gap-2"><span className="font-mono text-xs">{a.assetId}</span><Badge text={a.category} /><Badge text={a.riskLevel} color={RISK_COLORS[a.riskLevel]} /><Badge text={`condition: ${a.condition}`} /></div>
          <div className="muted">Health score is the latest <b>inspector-recorded</b> value{a.healthScore == null ? ' — this asset has not been inspected yet.' : `: ${fmtNum(a.healthScore)}/100`}.</div>
          {a.healthHistory.length > 0 && <div><h4 className="mb-1 font-semibold">Score history</h4><div className="flex flex-wrap gap-2 font-mono text-xs">{a.healthHistory.map((h: any, i: number) => <span key={i} className="rounded chip px-2 py-1" title={new Date(h.at).toLocaleString()}>{fmtNum(h.score)}</span>)}</div></div>}
          <FieldPanel asset={a} /><SensorPanel assetId={id} /><LifecyclePanel asset={a} />
          {hasPerm(me, 'inspections:write') && (
            <form className="space-y-2 rounded-xl border p-3" style={{ borderColor: 'var(--border)' }} onSubmit={(e) => { e.preventDefault(); inspect.mutate(); }}>
              <h4 className="font-semibold">Record inspection</h4>
              <input className="input" type="number" min={0} max={100} required placeholder="Condition score 0–100" aria-label="Score" value={score} onChange={(e) => setScore(e.target.value)} />
              <input className="input" placeholder="Notes (optional)" aria-label="Notes" maxLength={4000} value={notes} onChange={(e) => setNotes(e.target.value)} />
              {inspect.error && <p role="alert" className="text-red-500">{(inspect.error as Error).message}</p>}
              <button className="btn" disabled={inspect.isPending}>Save inspection</button></form>)}
          <div><h4 className="mb-1 font-semibold">Inspections ({a.inspections.length})</h4>
            {a.inspections.length === 0 ? <p className="muted">None recorded.</p> : <ul className="space-y-1">{[...a.inspections].reverse().map((i: any) => <li key={i._id} className="flex justify-between gap-3"><span>{i.score} — {i.notes || 'no notes'}</span><span className="muted shrink-0 text-xs">{i.inspector?.name} · {new Date(i.inspectedAt).toLocaleDateString()}</span></li>)}</ul>}</div>
          <div><h4 className="mb-1 font-semibold">Related incidents ({data!.incidents.length})</h4>
            {data!.incidents.length === 0 ? <p className="muted">None.</p> : <ul className="space-y-1">{data!.incidents.map((i) => <li key={i._id} className="flex items-center justify-between"><span>{i.title}</span><span className="flex gap-2"><Badge text={i.severity} color={SEV_COLORS[i.severity]} /><Badge text={i.status} /></span></li>)}</ul>}</div>
          <div><h4 className="mb-1 font-semibold">Maintenance ({data!.maintenance.length})</h4>
            {data!.maintenance.length === 0 ? <p className="muted">None.</p> : <ul className="space-y-1">{data!.maintenance.map((t) => <li key={t._id} className="flex justify-between"><span>{t.title}</span><Badge text={t.status} /></li>)}</ul>}</div>
        </div>)}
    </Modal>
  );
}
