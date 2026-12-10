import { Fragment, useState } from 'react';
import { fmtDateTime } from '../lib/constants';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { api, apiBlobUrl, qs } from '../lib/api';
import { ErrorBox, Pager, Panel, Skeleton } from '../components/ui';

type Row = { id: string; at: string; action: string; actor: string | null; resource: string | null; resourceId: string | null; ip: string | null; metadata: unknown };
const when = (d: string) => fmtDateTime(d, { year: true, seconds: true });

export default function Audit() {
  const [f, setF] = useState({ action: '', actor: '', resource: '', from: '', to: '' }); const [applied, setApplied] = useState(f); const [page, setPage] = useState(1); const [open, setOpen] = useState<string | null>(null); const [exporting, setExporting] = useState<string | null>(null);
  const filt = { action: applied.action || undefined, actor: applied.actor || undefined, resource: applied.resource || undefined, from: applied.from || undefined, to: applied.to || undefined };
  const list = useQuery({ queryKey: ['audit', applied, page], queryFn: () => api<{ items: Row[]; total: number; note: string }>(`/audit${qs({ ...filt, page, limit: 25 })}`) });
  const acts = useQuery({ queryKey: ['audit', 'actions'], queryFn: () => api<{ items: { action: string; count: number }[] }>('/audit/actions') });
  const families = [...new Set((acts.data?.items ?? []).map((a) => a.action.split('.')[0]))];
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  async function exportCsv() {
    setExporting(null);
    try { const u = await apiBlobUrl(`/audit/export.csv${qs(filt)}`); const a = document.createElement('a'); a.href = u; a.download = 'audit-log.csv'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 5000); }
    catch (e) { setExporting((e as Error).message); }
  }
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3"><div><h1>Audit Trail</h1><p className="muted mt-1 max-w-2xl text-sm">Who did what, and when. Entries are written by the platform as people act. They can't be edited or deleted here, and exporting the trail is recorded too.</p></div>
        <button className="btn btn-ghost" onClick={exportCsv}><Download size={15} />Export CSV</button></div>
      {exporting && <p role="alert" className="text-sm text-red-500">{exporting}</p>}
      <Panel>
        <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1.2fr_1.2fr_1.2fr_1fr_1fr_auto]" onSubmit={(e) => { e.preventDefault(); setPage(1); setApplied(f); }}>
          <label className="text-xs font-medium">Action<select className="input mt-1" value={f.action} onChange={set('action')}><option value="">All actions</option>{families.map((x) => <optgroup key={x} label={x}><option value={x}>Any {x} action</option>{(acts.data?.items ?? []).filter((a) => a.action.startsWith(x + '.')).map((a) => <option key={a.action} value={a.action}>{a.action} ({a.count})</option>)}</optgroup>)}</select></label>
          <label className="text-xs font-medium">Person<input className="input mt-1" placeholder="email contains" value={f.actor} onChange={set('actor')} /></label>
          <label className="text-xs font-medium">Resource<input className="input mt-1" placeholder="type or id" value={f.resource} onChange={set('resource')} /></label>
          <label className="text-xs font-medium">From<input className="input mt-1" type="date" value={f.from} onChange={set('from')} /></label>
          <label className="text-xs font-medium">To<input className="input mt-1" type="date" value={f.to} onChange={set('to')} /></label>
          <div className="flex items-end gap-2"><button className="btn !h-10">Apply</button><button type="button" className="btn btn-ghost !h-10" onClick={() => { const z = { action: '', actor: '', resource: '', from: '', to: '' }; setF(z); setApplied(z); setPage(1); }}>Clear</button></div>
        </form>
      </Panel>
      <Panel title={list.data ? `${list.data.total.toLocaleString('en-IN')} entries` : 'Entries'}>
        {list.isLoading ? <Skeleton className="h-64" /> : list.error ? <ErrorBox message={(list.error as Error).message} onRetry={() => list.refetch()} /> : list.data && (list.data.items.length === 0 ? <p className="muted text-sm">No entries match these filters.</p> : <>
          <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="muted text-xs"><tr><th className="pb-1.5 pr-4 font-medium">Time</th><th className="pr-4 font-medium">Action</th><th className="pr-4 font-medium">Person</th><th className="pr-4 font-medium">Resource</th><th className="font-medium">Network address</th></tr></thead><tbody>
            {list.data.items.map((r) => <Fragment key={r.id}>
              <tr className="cursor-pointer border-t align-top transition-colors hover:bg-[color-mix(in_srgb,var(--accent)_7%,transparent)]" style={{ borderColor: 'var(--border)' }} onClick={() => setOpen(open === r.id ? null : r.id)}>
                <td className="tnum whitespace-nowrap py-2 pr-4 align-top text-xs">{when(r.at)}</td><td className="py-2 pr-4 align-top"><button className="text-left font-mono text-xs underline-offset-2 hover:underline" aria-expanded={open === r.id} aria-label={`Details for ${r.action}`}>{r.action}</button></td>
                <td className="py-2 pr-4 align-top text-xs">{r.actor ?? <span className="muted">system</span>}</td><td className="py-2 pr-4 align-top text-xs">{r.resource ?? '—'}{r.resourceId && <div className="muted font-mono">{r.resourceId}</div>}</td><td className="tnum py-2 align-top text-xs">{r.ip ?? '—'}</td></tr>
              {open === r.id && <tr><td colSpan={5} className="pb-3"><pre className="max-h-56 overflow-auto rounded-lg p-3 text-xs" style={{ background: 'color-mix(in srgb, var(--panel-solid) 70%, transparent)' }}>{r.metadata ? JSON.stringify(r.metadata, null, 2) : 'No further details were recorded for this action.'}</pre></td></tr>}</Fragment>)}</tbody></table></div>
          <Pager page={page} limit={25} total={list.data.total} onPage={setPage} /></>)}
      </Panel>
    </div>);
}
