import { useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { FileSearch } from 'lucide-react';
import { api } from '../lib/api';
import { Badge, ErrorBox, Panel, Skeleton } from '../components/ui';
import { type Status } from '../components/AskChat';
import { useAsk } from '../store/ask';

function Documents() {
  const list = useQuery({ queryKey: ['kdocs'], queryFn: () => api<{ items: { _id: string; title: string; publisher: string; docType: string }[]; total: number }>('/knowledge/documents?limit=50') });
  const [id, setId] = useState<string>(''); const [q, setQ] = useState('');
  const an = useQuery({ queryKey: ['kdoc', id], enabled: !!id, queryFn: () => api<any>(`/assistant/documents/${id}/analysis`) });
  const ask = useMutation({ mutationFn: (question: string) => api<{ passages: { citation: string; text: string }[]; note: string }>(`/assistant/documents/${id}/ask`, { method: 'POST', body: { question } }) });
  const items = list.data?.items ?? []; const f = an.data?.facts as Record<string, { count: number; examples: string[] }> | undefined;
  const FL: Record<string, string> = useMemo(() => ({ dates: 'Dates', amounts: 'Amounts', measurements: 'Measurements', standards: 'Standard references' }), []);
  return (
    <div className="grid gap-4 lg:grid-cols-[18rem_1fr]">
      <Panel title="Library documents">
        {list.isLoading ? <Skeleton className="h-32" /> : list.error ? <ErrorBox message={(list.error as Error).message} /> : items.length === 0 ? <p className="muted text-sm">No documents yet. Add standards or manuals in Research & Evidence, then analyse them here.</p> :
          <ul className="space-y-1">{items.map((d) => <li key={d._id}><button onClick={() => { setId(d._id); ask.reset(); }} aria-current={id === d._id} className="w-full rounded-lg px-3 py-2 text-left text-sm transition-colors hover:bg-[color-mix(in_srgb,var(--accent)_10%,transparent)]" style={id === d._id ? { background: 'color-mix(in srgb, var(--accent) 16%, transparent)' } : undefined}><div className="font-medium">{d.title}</div><div className="muted text-xs">{d.publisher}</div></button></li>)}</ul>}
      </Panel>
      <div className="space-y-4">
        {!id ? <Panel><p className="muted flex items-center gap-2 text-sm"><FileSearch size={16} />Pick a document to see its key sentences, headings and the dates, amounts and measurements it states.</p></Panel> :
          an.isLoading ? <Skeleton className="h-64" /> : an.error ? <ErrorBox message={(an.error as Error).message} /> : an.data && <>
            <Panel title={an.data.document.title} action={<Badge text="extractive" color="#6366f1" />}>
              <p className="muted mb-3 text-xs">{an.data.method}</p>
              <h4 className="mb-1 text-sm font-semibold">Key sentences, quoted</h4>
              <ul className="space-y-2 text-sm">{an.data.summary.map((s: string, i: number) => <li key={i} className="border-l-2 pl-3" style={{ borderColor: 'var(--accent)' }}>{s}</li>)}</ul>
              {an.data.headings?.length > 0 && <><h4 className="mb-1 mt-4 text-sm font-semibold">Headings found</h4><p className="muted text-xs">{an.data.headings.join(' · ')}</p></>}
            </Panel>
            <Panel title="Stated in the text">
              <div className="grid gap-4 sm:grid-cols-2">{f && Object.entries(f).map(([k, v]) => <div key={k}><div className="text-sm font-medium">{FL[k] ?? k} <span className="muted tnum">({v.count})</span></div>
                {v.examples.length ? <p className="muted mt-1 text-xs">{v.examples.join(' · ')}</p> : <p className="muted mt-1 text-xs">None matched.</p>}</div>)}</div>
            </Panel>
            <Panel title="Ask this document">
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (q.trim().length >= 3) ask.mutate(q.trim()); }}>
                <input className="input" maxLength={500} aria-label="Question about this document" placeholder="e.g. What compaction level is required?" value={q} onChange={(e) => setQ(e.target.value)} />
                <button className="btn" disabled={ask.isPending || q.trim().length < 3}>Search</button></form>
              {ask.error && <p role="alert" className="mt-3 text-sm text-red-500">{(ask.error as Error).message}</p>}
              {ask.data && <div className="mt-3 space-y-2 text-sm"><p className="muted text-xs">{ask.data.note}</p>{ask.data.passages.map((p, i) => <blockquote key={i} className="border-l-2 pl-3" style={{ borderColor: 'var(--border-strong)' }}>{p.text}<div className="muted mt-0.5 text-xs">{p.citation}</div></blockquote>)}</div>}
            </Panel></>}
      </div>
    </div>);
}

export default function Assistant() {
  const [tab, setTab] = useState<'docs' | 'tools'>('docs'); const openAsk = useAsk((s) => s.openWith);
  const st = useQuery({ queryKey: ['assistant', 'status'], queryFn: () => api<Status>('/assistant/status') });
  return (
    <div className="space-y-5">
      <div><h1>City Assistant</h1><p className="muted mt-1 max-w-2xl text-sm">Questions about damage, complaints, budget, SLA and emergencies are answered in the assistant panel (English, Hindi or Hinglish), from this platform's records. This page is for reading documents and seeing what the assistant can look at.</p><button className="btn mt-3" onClick={() => openAsk()}>Open the assistant</button></div>
      <div role="tablist" className="flex gap-5 border-b" style={{ borderColor: 'var(--border)' }}>
        {([['docs', 'Documents'], ['tools', 'What it can read']] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className="-mb-px border-b-2 pb-2 text-sm font-medium" style={{ borderColor: tab === k ? 'var(--accent)' : 'transparent', color: tab === k ? 'var(--text)' : 'var(--muted)' }}>{l}</button>)}</div>
      {st.isLoading ? <Skeleton className="h-64" /> : st.error ? <ErrorBox message={(st.error as Error).message} onRetry={() => st.refetch()} /> : st.data && (
        tab === 'docs' ? <Documents /> :
        <Panel title="Data tools"><p className="muted mb-3 text-sm">{st.data.note}</p>
          <ul className="divide-y" style={{ borderColor: 'var(--border)' }}>{st.data.tools.map((t) => <li key={t.id} className="flex items-start justify-between gap-4 py-2.5 text-sm"><div><div className="font-medium">{t.title}</div><div className="muted text-xs">{t.description}</div></div>{!t.allowed && <Badge text="not for your role" color="#f59e0b" />}</li>)}</ul></Panel>)}
    </div>);
}
