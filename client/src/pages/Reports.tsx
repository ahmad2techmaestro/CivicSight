import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, apiBlobUrl, qs, type Paged } from '../lib/api';
import { ErrorBox, Panel, Skeleton } from '../components/ui';
import { hasPerm, useAuth } from '../store/auth';

async function download(path: string, name: string) {
  const url = await apiBlobUrl(path); const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
function useDownload() {
  const [busy, setBusy] = useState<string | null>(null); const [err, setErr] = useState<string | null>(null);
  const run = async (key: string, path: string, name: string) => { setBusy(key); setErr(null); try { await download(path, name); } catch (e) { setErr((e as Error).message); } finally { setBusy(null); } };
  return { busy, err, run };
}

export default function Reports() {
  const me = useAuth((s) => s.user); const d = useDownload(); const [asset, setAsset] = useState(''); const [demo, setDemo] = useState(false);
  const assets = useQuery({ queryKey: ['assets-pick'], queryFn: () => api<Paged<{ _id: string; name: string; assetId: string }>>('/assets?limit=100') });
  const runs = useQuery({ queryKey: ['runs-report'], enabled: hasPerm(me, 'agents:run'), queryFn: () => api<Paged<{ _id: string; question: string; status: string; asset?: { name: string; assetId: string } }>>(`/agents/investigations${qs({ limit: 10 })}`) });
  return (
    <div className="space-y-6">
      <div><h1 className="text-2xl font-bold">Reports</h1><p className="muted text-sm">PDF exports built from stored records. Each report states its scope, labels predictions and AI findings as such, and lists missing data. Exports are audit-logged.</p></div>
      {d.err && <ErrorBox message={d.err} />}
      <Panel title="Portfolio summary">
        <p className="muted mb-3 text-sm">Assets by category and risk, lowest inspection scores and open incidents.</p>
        <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={demo} onChange={(e) => setDemo(e.target.checked)} />Include demo data (marked in the report)</label>
        <button className="btn btn-ghost" disabled={d.busy === 'p'} onClick={() => d.run('p', `/reports/portfolio.pdf${demo ? '?includeDemo=true' : ''}`, 'portfolio-summary.pdf')}>{d.busy === 'p' ? 'Building PDF…' : 'Download portfolio PDF'}</button>
      </Panel>
      <Panel title="Asset condition report">
        <div className="flex flex-wrap gap-2">
          <select className="input max-w-sm" aria-label="Asset" value={asset} onChange={(e) => setAsset(e.target.value)}><option value="">Select asset…</option>{assets.data?.items.map((a) => <option key={a._id} value={a._id}>{a.name} ({a.assetId})</option>)}</select>
          <button className="btn btn-ghost" disabled={!asset || d.busy === 'a'} onClick={() => d.run('a', `/reports/assets/${asset}.pdf`, 'asset-report.pdf')}>{d.busy === 'a' ? 'Building PDF…' : 'Download asset PDF'}</button>
        </div>
      </Panel>
      {hasPerm(me, 'agents:run') && (
        <Panel title="Investigation reports">
          {runs.isLoading ? <Skeleton className="h-16" /> : runs.error ? <ErrorBox message={(runs.error as Error).message} /> : !runs.data!.items.length ? <p className="muted text-sm">No investigations yet. Run one from the Agentic AI Center.</p> : (
            <ul className="divide-y" style={{ borderColor: 'var(--border)' }}>{runs.data!.items.map((r) => (
              <li key={r._id} className="flex items-center justify-between gap-3 py-2 text-sm"><span>{r.asset?.name} <span className="muted">— {r.question} ({r.status.replace('_', ' ')})</span></span>
                <button className="btn btn-ghost" disabled={d.busy === r._id} onClick={() => d.run(r._id, `/reports/investigations/${r._id}.pdf`, `investigation-${r.asset?.assetId ?? r._id}.pdf`)}>{d.busy === r._id ? 'Building…' : 'PDF'}</button></li>))}</ul>)}
        </Panel>)}
    </div>
  );
}
