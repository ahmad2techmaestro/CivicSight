import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiForm, qs, type Paged } from '../lib/api';
import { Badge, ErrorBox, Modal, Pager, Panel, Skeleton } from '../components/ui';
import { hasPerm, useAuth } from '../store/auth';

type Source = { id: string; name: string; category: string; homepage: string; licence: string; attribution: string; modelled: boolean; needs: string[]; state: 'configured' | 'not_configured' | 'disabled'; reason?: string };
type Sources = { externalDataEnabled: boolean; integrated: Source[]; notIntegrated: { id: string; name: string; reason: string }[]; note: string };
type Ev = {
  _id: string; kind: string; title: string; summary?: string; origin: 'api' | 'import'; verification: 'unverified' | 'verified' | 'rejected'; verificationNote?: string; verifiedBy?: { name: string }; verifiedAt?: string;
  source: { name: string; url: string; licence: string; attribution: string; modelled?: boolean }; retrievedAt: string; observedAt: string; period?: { from: string; to: string };
  stats?: Record<string, unknown>; records?: Record<string, unknown>[]; recordCount: number; incident?: { _id: string; title: string }; asset?: { _id: string; name: string };
};
type Ctx = { incident: { title: string; at: string }; evidenceCount: number; flags: { code: string; text: string }[]; disclaimer: string; missing: string[]; byVerification: { verified: number; unverified: number } };
const VCOLOR = { unverified: '#f59e0b', verified: '#10b981', rejected: '#ef4444' };
const STATE_COLOR = { configured: '#10b981', not_configured: '#f59e0b', disabled: '#64748b' };

export default function Research() {
  const me = useAuth((s) => s.user); const qc = useQueryClient();
  const [page, setPage] = useState(1); const [filter, setFilter] = useState({ kind: '', verification: '' }); const [open, setOpen] = useState<string | null>(null);
  const sources = useQuery({ queryKey: ['evidence-sources'], queryFn: () => api<Sources>('/evidence/sources') });
  const list = useQuery({ queryKey: ['evidence', page, filter], queryFn: () => api<Paged<Ev>>(`/evidence${qs({ page, limit: 10, kind: filter.kind || undefined, verification: filter.verification || undefined })}`) });
  const canWrite = hasPerm(me, 'evidence:write');
  const refresh = () => qc.invalidateQueries({ queryKey: ['evidence'] });
  return (
    <div className="space-y-6">
      <div><h1 className="text-2xl font-bold">Research & Evidence</h1><p className="muted text-sm">External references with provenance. Every record shows its source, licence, when it was fetched and when the data is from. Nothing is verified until a person verifies it.</p></div>
      <Panel title="Sources">
        {sources.isLoading ? <Skeleton className="h-24" /> : sources.error ? <ErrorBox message={(sources.error as Error).message} /> : (
          <div className="grid gap-3 md:grid-cols-2">
            {sources.data!.integrated.map((s) => (
              <div key={s.id} className="rounded-xl border p-3 text-sm" style={{ borderColor: 'var(--border)' }}>
                <div className="flex items-start justify-between gap-2"><a href={s.homepage} target="_blank" rel="noreferrer" className="font-semibold hover:underline">{s.name}</a><Badge text={s.state.replace('_', ' ')} color={STATE_COLOR[s.state]} /></div>
                <div className="muted mt-1 text-xs">{s.licence}{s.modelled ? ' · modelled data' : ''}</div>
                {s.reason && <div className="mt-1 text-xs text-amber-500">{s.reason}</div>}
              </div>))}
            <details className="rounded-xl border p-3 text-sm md:col-span-2" style={{ borderColor: 'var(--border)' }}>
              <summary className="cursor-pointer font-semibold">Not integrated ({sources.data!.notIntegrated.length}) — and why</summary>
              <ul className="muted mt-2 space-y-1 text-xs">{sources.data!.notIntegrated.map((s) => <li key={s.id}><b>{s.name}:</b> {s.reason}</li>)}</ul>
            </details>
          </div>)}
      </Panel>
      {canWrite && <div className="grid gap-4 lg:grid-cols-2"><FetchForm sources={sources.data?.integrated ?? []} onDone={refresh} /><ImportForm onDone={refresh} /></div>}
      <IncidentContext />
      <Panel title="Evidence library" action={
        <div className="flex gap-2 text-sm">
          <select className="input !py-1" aria-label="Kind" value={filter.kind} onChange={(e) => { setFilter({ ...filter, kind: e.target.value }); setPage(1); }}><option value="">All kinds</option>{['weather', 'air_quality', 'flood', 'geospatial', 'dataset'].map((k) => <option key={k}>{k}</option>)}</select>
          <select className="input !py-1" aria-label="Verification" value={filter.verification} onChange={(e) => { setFilter({ ...filter, verification: e.target.value }); setPage(1); }}><option value="">Any status</option>{['unverified', 'verified', 'rejected'].map((k) => <option key={k}>{k}</option>)}</select>
        </div>}>
        {list.isLoading ? <Skeleton className="h-32" /> : list.error ? <ErrorBox message={(list.error as Error).message} /> : list.data!.items.length === 0 ? <p className="muted py-6 text-center text-sm">No evidence yet. Fetch from a configured source or import a dataset.</p> : (
          <table className="w-full text-left text-sm"><thead className="muted text-xs uppercase"><tr><th className="py-2">Title</th><th>Kind</th><th>Source</th><th>Data from</th><th>Status</th></tr></thead>
            <tbody>{list.data!.items.map((e) => (
              <tr key={e._id} className="cursor-pointer border-t hover:chip" style={{ borderColor: 'var(--border)' }} onClick={() => setOpen(e._id)}>
                <td className="py-2.5">{e.title}{e.incident && <span className="muted"> · {e.incident.title}</span>}</td><td>{e.kind}</td><td className="muted text-xs">{e.source.name}{e.origin === 'import' ? ' (imported)' : ''}</td>
                <td className="muted text-xs">{new Date(e.observedAt).toLocaleDateString()}</td><td><Badge text={e.verification} color={VCOLOR[e.verification]} /></td></tr>))}</tbody></table>)}
        {list.data && <Pager page={page} limit={list.data.limit} total={list.data.total} onPage={setPage} />}
      </Panel>
      {open && <Detail id={open} onClose={() => setOpen(null)} onChanged={refresh} />}
    </div>
  );
}

function FetchForm({ sources, onDone }: { sources: Source[]; onDone: () => void }) {
  const [adapter, setAdapter] = useState('open_meteo_weather'); const [lat, setLat] = useState(''); const [lng, setLng] = useState(''); const [days, setDays] = useState('3'); const [incidentId, setIncidentId] = useState(''); const [resourceId, setResourceId] = useState('');
  const incidents = useQuery({ queryKey: ['incidents', 'picker'], queryFn: () => api<Paged<{ _id: string; title: string }>>('/incidents?limit=50') });
  const sel = sources.find((s) => s.id === adapter); const unavailable = sel && sel.state !== 'configured';
  const m = useMutation({ mutationFn: () => api<{ cached: boolean; evidence: Ev }>('/evidence/fetch', { method: 'POST', body: { adapter, days: Number(days), ...(lat && lng ? { latitude: Number(lat), longitude: Number(lng) } : {}), ...(incidentId ? { incidentId } : {}), ...(adapter === 'data_gov_in' ? { resourceId } : {}) } }), onSuccess: onDone });
  return (
    <Panel title="Fetch from a source">
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <select className="input sm:col-span-2" aria-label="Source" value={adapter} onChange={(e) => setAdapter(e.target.value)}>{sources.map((s) => <option key={s.id} value={s.id}>{s.name}{s.state !== 'configured' ? ` — ${s.state.replace('_', ' ')}` : ''}</option>)}</select>
        {adapter === 'data_gov_in' ? <input className="input sm:col-span-2" placeholder="data.gov.in resource id (UUID)" aria-label="Resource id" value={resourceId} onChange={(e) => setResourceId(e.target.value)} /> : <>
          <select className="input sm:col-span-2" aria-label="Link to incident" value={incidentId} onChange={(e) => setIncidentId(e.target.value)}><option value="">No incident (use coordinates)</option>{incidents.data?.items.map((i) => <option key={i._id} value={i._id}>{i.title}</option>)}</select>
          <input className="input" type="number" step="any" placeholder="Latitude" aria-label="Latitude" value={lat} onChange={(e) => setLat(e.target.value)} /><input className="input" type="number" step="any" placeholder="Longitude" aria-label="Longitude" value={lng} onChange={(e) => setLng(e.target.value)} />
          <label className="muted text-xs sm:col-span-2">History window (days, max 92) <input className="input ml-2 !w-24" type="number" min={1} max={92} value={days} onChange={(e) => setDays(e.target.value)} /></label></>}
        {unavailable && <p role="status" className="text-xs text-amber-500 sm:col-span-2">{sel!.reason ?? sel!.state}</p>}
        {m.error && <p role="alert" className="text-sm text-red-500 sm:col-span-2">{(m.error as Error).message}</p>}
        {m.data && <p role="status" className="text-sm text-emerald-500 sm:col-span-2">{m.data.cached ? 'Recent identical result reused.' : 'Fetched and stored.'} {m.data.evidence.summary}</p>}
        <button className="btn sm:col-span-2" disabled={!!unavailable || m.isPending}>{m.isPending ? 'Fetching…' : 'Fetch evidence'}</button>
      </form>
    </Panel>
  );
}

function ImportForm({ onDone }: { onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null); const [f, setF] = useState({ title: '', sourceName: '', sourceUrl: '', licence: '', attribution: '', observedAt: '' });
  const m = useMutation({ mutationFn: () => { const fd = new FormData(); fd.append('file', file!); Object.entries(f).forEach(([k, v]) => fd.append(k, v)); return apiForm<{ evidence: Ev }>('/evidence/import', fd); }, onSuccess: () => { setFile(null); onDone(); } });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const ok = file && Object.values(f).every(Boolean);
  return (
    <Panel title="Import a dataset (CSV / JSON)">
      <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <input type="file" className="input sm:col-span-2" accept=".csv,.json" aria-label="Dataset file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <input className="input sm:col-span-2" placeholder="Title" aria-label="Title" value={f.title} onChange={set('title')} />
        <input className="input" placeholder="Source name (e.g. MoRTH)" aria-label="Source name" value={f.sourceName} onChange={set('sourceName')} /><input className="input" type="url" placeholder="Source URL" aria-label="Source URL" value={f.sourceUrl} onChange={set('sourceUrl')} />
        <input className="input" placeholder="Licence" aria-label="Licence" value={f.licence} onChange={set('licence')} /><input className="input" type="date" aria-label="Data date" title="Date the data refers to" value={f.observedAt} onChange={set('observedAt')} />
        <input className="input sm:col-span-2" placeholder="Attribution text" aria-label="Attribution" value={f.attribution} onChange={set('attribution')} />
        <p className="muted text-xs sm:col-span-2">Flat table, ≤ 500 rows, ≤ 2 MB. Imported data stays “unverified” until a manager verifies it.</p>
        {m.error && <p role="alert" className="text-sm text-red-500 sm:col-span-2">{(m.error as Error).message}</p>}
        {m.isSuccess && <p role="status" className="text-sm text-emerald-500 sm:col-span-2">Imported {m.data.evidence.recordCount} records.</p>}
        <button className="btn sm:col-span-2" disabled={!ok || m.isPending}>{m.isPending ? 'Importing…' : 'Import'}</button>
      </form>
    </Panel>
  );
}

function IncidentContext() {
  const [id, setId] = useState('');
  const incidents = useQuery({ queryKey: ['incidents', 'picker'], queryFn: () => api<Paged<{ _id: string; title: string }>>('/incidents?limit=50') });
  const ctx = useQuery({ queryKey: ['evidence', 'context', id], enabled: !!id, queryFn: () => api<Ctx>(`/evidence/incident/${id}/context`) });
  return (
    <Panel title="Incident context">
      <select className="input" aria-label="Incident" value={id} onChange={(e) => setId(e.target.value)}><option value="">Select an incident…</option>{incidents.data?.items.map((i) => <option key={i._id} value={i._id}>{i.title}</option>)}</select>
      {ctx.data && (
        <div className="mt-3 space-y-2 text-sm">
          <div className="muted text-xs">{ctx.data.evidenceCount} linked evidence record(s) · {ctx.data.byVerification.verified} verified, {ctx.data.byVerification.unverified} unverified</div>
          {ctx.data.flags.map((f) => <div key={f.code} className="rounded-lg border p-2" style={{ borderColor: 'var(--border)' }}>{f.text}</div>)}
          {ctx.data.missing.map((m) => <div key={m} className="text-xs text-amber-500">{m}</div>)}
          <p className="muted text-xs">{ctx.data.disclaimer}</p>
        </div>)}
    </Panel>
  );
}

function Detail({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const me = useAuth((s) => s.user); const qc = useQueryClient(); const [note, setNote] = useState('');
  const q = useQuery({ queryKey: ['evidence', 'one', id], queryFn: () => api<{ evidence: Ev }>(`/evidence/${id}`) });
  const v = useMutation({ mutationFn: (status: string) => api(`/evidence/${id}/verify`, { method: 'POST', body: { status, note: note || undefined } }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['evidence', 'one', id] }); onChanged(); } });
  const e = q.data?.evidence;
  return (
    <Modal title={e?.title ?? 'Evidence'} onClose={onClose}>
      {q.isLoading ? <Skeleton className="h-40" /> : q.error ? <ErrorBox message={(q.error as Error).message} /> : e && (
        <div className="space-y-3 text-sm">
          <div className="flex flex-wrap gap-2"><Badge text={e.verification} color={VCOLOR[e.verification]} /><Badge text={e.origin === 'api' ? 'fetched via API' : 'imported'} />{e.source.modelled && <Badge text="modelled, not observed" color="#5b8def" />}</div>
          {e.summary && <p>{e.summary}</p>}
          <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-1 text-xs">
            <dt className="muted">Source</dt><dd>{e.source.name}</dd>
            <dt className="muted">URL</dt><dd className="break-all">{/^https?:\/\//.test(e.source.url) ? <a href={e.source.url} target="_blank" rel="noreferrer" className="underline">{e.source.url}</a> : e.source.url}</dd>
            <dt className="muted">Licence</dt><dd>{e.source.licence}</dd><dt className="muted">Attribution</dt><dd>{e.source.attribution}</dd>
            <dt className="muted">Retrieved</dt><dd>{new Date(e.retrievedAt).toLocaleString()}</dd><dt className="muted">Data timestamp</dt><dd>{new Date(e.observedAt).toLocaleString()}</dd>
            {e.verifiedAt && <><dt className="muted">Verified</dt><dd>{e.verifiedBy?.name} · {new Date(e.verifiedAt).toLocaleString()}{e.verificationNote ? ` · ${e.verificationNote}` : ''}</dd></>}
          </dl>
          {e.stats && <pre className="overflow-auto rounded-lg p-2 text-xs" style={{ background: 'var(--border)' }}>{JSON.stringify(e.stats, null, 2)}</pre>}
          {e.records && e.records.length > 0 && <div className="max-h-48 overflow-auto text-xs"><table className="w-full"><thead className="muted"><tr>{Object.keys(e.records[0]).map((k) => <th key={k} className="text-left">{k}</th>)}</tr></thead><tbody>{e.records.slice(0, 20).map((r, i) => <tr key={i}>{Object.values(r).map((x, j) => <td key={j}>{String(x ?? '')}</td>)}</tr>)}</tbody></table><div className="muted mt-1">Showing {Math.min(20, e.records.length)} of {e.recordCount} records.</div></div>}
          {hasPerm(me, 'evidence:verify') && (
            <div className="flex flex-wrap items-center gap-2 border-t pt-3" style={{ borderColor: 'var(--border)' }}>
              <input className="input flex-1" placeholder="Verification note (e.g. what you checked it against)" aria-label="Note" value={note} onChange={(x) => setNote(x.target.value)} />
              <button className="btn" onClick={() => v.mutate('verified')} disabled={v.isPending}>Verify</button><button className="btn btn-ghost" onClick={() => v.mutate('rejected')} disabled={v.isPending}>Reject</button>
            </div>)}
          {v.error && <p role="alert" className="text-sm text-red-500">{(v.error as Error).message}</p>}
        </div>)}
    </Modal>
  );
}
