import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiForm, qs, type Paged } from '../lib/api';
import { Badge, ErrorBox, Modal, Pager, Panel, Skeleton } from '../components/ui';
import { hasPerm, useAuth } from '../store/auth';

type Status = { orchestration: string; execution: string; agents: { id: string; role?: string; does?: string; tools?: string[]; needs?: string }[]; dependencies: { llm: string; analyticsService: string; knowledgeDocuments: number }; canApprove: boolean; guardrails: string[] };
type Finding = { id: string; agent: string; cls: string; text: string };
type Action = { id: string; type: string; title: string; rationale: string; supportFindings: string[]; status: string; resultRef?: string; error?: string };
type Verification = { verdict: string; checks: { id: string; label: string; status: 'pass' | 'warn' | 'fail'; detail: string }[] };
type Run = { _id: string; verification?: Verification; origin?: { kind: string }; question: string; status: string; asset: { _id: string; name: string; assetId: string }; intent?: string; createdAt: string; steps: { agent: string; status: string; summary?: string; error?: string }[]; findings: Finding[]; gaps: { agent: string; reason: string }[]; references: { id: string; citation: string; text: string; licence: string }[]; proposedActions: Action[]; report?: { markdown: string }; narrative?: { status: string; text?: string; note?: string; model?: string }; error?: string };
type Row = { _id: string; question: string; status: string; asset: { name: string; assetId: string }; createdAt: string };
const CLS: Record<string, [string, string]> = { verified_fact: ['Verified fact', '#10b981'], historical_observation: ['Historical observation', '#5eb5c9'], model_prediction: ['Model prediction', '#5b8def'], probable_explanation: ['Probable explanation', '#f59e0b'], unverified_hypothesis: ['Unverified hypothesis', '#94a3b8'] };
const SCOL: Record<string, string> = { completed: '#10b981', awaiting_approval: '#f59e0b', running: '#5eb5c9', queued: '#64748b', partial: '#f97316', failed: '#ef4444', ok: '#10b981', skipped: '#64748b' };

const VERDICT: Record<string, [string, string]> = { consistent: ['Consistent', '#10b981'], review_recommended: ['Review recommended', '#f59e0b'], needs_attention: ['Needs attention', '#ef4444'] };
const CHECK_COL: Record<string, string> = { pass: '#10b981', warn: '#f59e0b', fail: '#ef4444' };
const ORDER = ['analysis', 'detection', 'geospatial', 'traffic', 'evidence_research', 'risk_analysis', 'predictive', 'synthesis', 'maintenance_planning', 'alert', 'supervisor_verify', 'civic_report'];

/** The agent team as a flow: the supervisor routes work to specialists, then verifies. Shows only what the code does. */
function Team({ agents }: { agents: Status['agents'] }) {
  const sup = agents.find((a) => a.id === 'supervisor_verify'); const rest = ORDER.filter((id) => id !== 'supervisor_verify').map((id) => agents.find((a) => a.id === id)).filter(Boolean) as Status['agents'];
  return (<section className="glass p-5 sm:p-6" aria-label="Agent team">
    <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2"><h2 className="display text-2xl">The agent team</h2><p className="muted text-xs">Each agent reads only what the requester's role may see. None of them can change a record.</p></div>
    {sup && <div className="mb-3 rounded-xl border px-4 py-3" style={{ borderColor: 'color-mix(in srgb, var(--accent) 55%, var(--border))', background: 'color-mix(in srgb, var(--accent) 8%, transparent)' }}>
      <div className="flex flex-wrap items-center justify-between gap-2"><div><span className="text-sm font-semibold">{sup.role}</span><span className="muted text-xs"> · {sup.does}</span></div><span className="muted text-xs">routes → specialists → verifies → report → a person decides</span></div></div>}
    <ol className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">{rest.map((a, n) => (<li key={a.id} className="rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}>
      <div className="flex items-baseline gap-2"><span className="muted tnum text-[11px]">{n + 1}</span><span className="text-sm font-medium">{a.role ?? a.id}</span></div>
      <p className="muted mt-1 text-xs leading-snug">{a.does}</p>
      {!!a.tools?.length && <div className="mt-2 flex flex-wrap gap-1">{a.tools.map((t) => <span key={t} className="rounded px-1.5 py-0.5 text-[10px]" style={{ background: 'var(--border)' }}>{t}</span>)}</div>}</li>))}</ol></section>);
}

/** What this run did, in order, with each agent's outcome. */
function Pipeline({ steps, agents }: { steps: Run['steps']; agents: Status['agents'] }) {
  const name = (id: string) => agents.find((a) => a.id === id)?.role ?? id.replace(/_/g, ' ');
  const sorted = [...steps].sort((a, b) => ORDER.indexOf(a.agent) - ORDER.indexOf(b.agent));
  return (<ol className="space-y-1.5">{sorted.map((s) => (<li key={s.agent} className="grid grid-cols-[0.9rem_minmax(0,1fr)] gap-2.5 text-xs"><i className="mt-1 h-2.5 w-2.5 rounded-full" style={{ background: SCOL[s.status] ?? '#64748b', boxShadow: s.status === 'running' ? `0 0 0 4px ${SCOL.running}33` : undefined }} />
    <span><b className="font-medium">{name(s.agent)}</b> <span className="muted">· {s.status}{s.summary ? ` · ${s.summary}` : ''}</span>{s.error && <span className="block text-red-400">{s.error}</span>}</span></li>))}</ol>);
}
function Verdict({ v }: { v: Verification }) {
  const [lbl, col] = VERDICT[v.verdict] ?? [v.verdict, '#64748b'];
  return (<section className="rounded-xl border p-3" style={{ borderColor: `${col}66` }}><div className="mb-2 flex items-center justify-between gap-2"><h3 className="font-semibold">Supervisor check</h3><Badge text={lbl} color={col} /></div>
    <ul className="space-y-1.5 text-xs">{v.checks.map((c) => <li key={c.id} className="grid grid-cols-[3.2rem_minmax(0,1fr)] gap-2"><span className="font-mono text-[10px] uppercase" style={{ color: CHECK_COL[c.status] }}>{c.status}</span><span><b className="font-medium">{c.label}.</b> <span className="muted">{c.detail}</span></span></li>)}</ul>
    <p className="muted mt-2 text-[11px]">Fixed rules over the agents' output. They point a reviewer to what to look at first; they do not approve anything.</p></section>);
}

export default function Agents() {
  const [tab, setTab] = useState<'inv' | 'kb'>('inv');
  const status = useQuery({ queryKey: ['agents-status'], queryFn: () => api<Status>('/agents/status') });
  return (
    <div className="space-y-6">
      <div><h1 className="text-2xl font-bold">Agentic AI Center</h1><p className="muted text-sm">Specialist agents read your stored records and explain what they can and cannot support. They only <b>propose</b> actions — a person approves each one.</p></div>
      {status.error ? <ErrorBox message={(status.error as Error).message} /> : status.data && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Badge text={`orchestration: ${status.data.orchestration}`} /><Badge text={`execution: ${status.data.execution}`} />
          <Badge text={`LLM narrative: ${status.data.dependencies.llm.replace('_', ' ')}`} color={status.data.dependencies.llm === 'configured' ? '#10b981' : '#f59e0b'} />
          <Badge text={`analytics service: ${status.data.dependencies.analyticsService.replace('_', ' ')}`} color={status.data.dependencies.analyticsService === 'configured' ? '#10b981' : '#f59e0b'} />
          <Badge text={`${status.data.dependencies.knowledgeDocuments} knowledge docs`} />
        </div>)}
      <div className="flex gap-2" role="tablist">{([['inv', 'Investigations'], ['kb', 'Knowledge base']] as const).map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'btn' : 'btn btn-ghost'} onClick={() => setTab(k)}>{l}</button>)}</div>
      {tab === 'inv' && status.data && <Team agents={status.data.agents} />}
      {tab === 'inv' ? <Investigations canApprove={!!status.data?.canApprove} /> : <Knowledge />}
    </div>
  );
}

function Investigations({ canApprove }: { canApprove: boolean }) {
  const qc = useQueryClient(); const [page, setPage] = useState(1); const [sp, setSp] = useSearchParams(); const [open, setOpen] = useState<string | null>(sp.get('run')); const [show, setShow] = useState(!!sp.get('asset')); const preset = sp.get('asset') ?? '';
  useEffect(() => { if (sp.get('run') || sp.get('asset')) setSp({}, { replace: true }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const list = useQuery({ queryKey: ['runs', page], queryFn: () => api<Paged<Row>>(`/agents/investigations${qs({ page, limit: 8 })}`), refetchInterval: (q) => (q.state.data?.items.some((r) => r.status === 'queued' || r.status === 'running') ? 3000 : false) });
  return (
    <Panel title="Investigations" action={<button className="btn btn-ghost" onClick={() => setShow(true)}>New investigation</button>}>
      {list.isLoading ? <Skeleton className="h-24" /> : list.error ? <ErrorBox message={(list.error as Error).message} /> : !list.data!.items.length ? <p className="muted text-sm">No investigations yet. Start one for an asset to see what the agents can and cannot conclude.</p> : (
        <ul className="divide-y" style={{ borderColor: 'var(--border)' }}>{list.data!.items.map((r) => (
          <li key={r._id}><button className="flex w-full items-center justify-between gap-3 py-3 text-left" onClick={() => setOpen(r._id)}>
            <span><span className="block text-sm font-medium">{r.asset?.name} <span className="muted">({r.asset?.assetId})</span></span><span className="muted block text-xs">{r.question}</span></span>
            <Badge text={r.status.replace('_', ' ')} color={SCOL[r.status]} /></button></li>))}</ul>)}
      {list.data && <Pager page={page} limit={8} total={list.data.total} onPage={setPage} />}
      {show && <NewRun preset={preset} onClose={() => setShow(false)} onDone={(id) => { setShow(false); qc.invalidateQueries({ queryKey: ['runs'] }); setOpen(id); }} />}
      {open && <RunView id={open} canApprove={canApprove} onClose={() => setOpen(null)} />}
    </Panel>
  );
}

function NewRun({ preset = '', onClose, onDone }: { preset?: string; onClose: () => void; onDone: (id: string) => void }) {
  const me = useAuth((s) => s.user); const [assetId, setAssetId] = useState(preset); const [question, setQuestion] = useState('Why does this road keep getting damaged?'); const [ext, setExt] = useState(false); const [llm, setLlm] = useState(true);
  const assets = useQuery({ queryKey: ['assets-pick'], queryFn: () => api<Paged<{ _id: string; name: string; assetId: string }>>('/assets?limit=100') });
  const m = useMutation({ mutationFn: () => api<{ _id: string }>('/agents/investigations', { method: 'POST', body: { assetId, question, allowExternalFetch: ext, useLlm: llm } }), onSuccess: (r) => onDone(r._id) });
  return (
    <Modal title="New investigation" onClose={onClose}>
      <div className="space-y-3">
        <select className="input" aria-label="Asset" value={assetId} onChange={(e) => setAssetId(e.target.value)}><option value="">Select asset…</option>{assets.data?.items.map((a) => <option key={a._id} value={a._id}>{a.name} ({a.assetId})</option>)}</select>
        <textarea className="input" aria-label="Question" rows={3} value={question} onChange={(e) => setQuestion(e.target.value)} />
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={ext} disabled={!hasPerm(me, 'evidence:write')} onChange={(e) => setExt(e.target.checked)} /><span>Allow fetching external weather history for this run<span className="muted block text-xs">Off by default. Contacts Open-Meteo only if checked.</span></span></label>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={llm} onChange={(e) => setLlm(e.target.checked)} /><span>Add an LLM-written summary if configured<span className="muted block text-xs">Validated against findings; the deterministic report is always produced.</span></span></label>
        {m.error && <ErrorBox message={(m.error as Error).message} />}
        <button className="btn w-full" disabled={!assetId || question.trim().length < 5 || m.isPending} onClick={() => m.mutate()}>{m.isPending ? 'Running agents…' : 'Run investigation'}</button>
      </div>
    </Modal>
  );
}

function RunView({ id, canApprove, onClose }: { id: string; canApprove: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['run', id], queryFn: () => api<Run>(`/agents/investigations/${id}`), refetchInterval: (s) => (s.state.data && ['queued', 'running'].includes(s.state.data.status) ? 2500 : false) });
  const decide = useMutation({ mutationFn: (v: { a: string; d: 'approve' | 'reject' }) => api(`/agents/investigations/${id}/actions/${v.a}/decision`, { method: 'POST', body: { decision: v.d } }), onSettled: () => { qc.invalidateQueries({ queryKey: ['run', id] }); qc.invalidateQueries({ queryKey: ['runs'] }); } });
  const resume = useMutation({ mutationFn: () => api(`/agents/investigations/${id}/resume`, { method: 'POST' }), onSettled: () => qc.invalidateQueries({ queryKey: ['run', id] }) });
  const r = q.data; const ag = useQuery({ queryKey: ['agents-status'], queryFn: () => api<Status>('/agents/status') }).data?.agents ?? [];
  return (
    <Modal title={r ? `${r.asset.name} — investigation` : 'Investigation'} onClose={onClose}>
      {q.isLoading ? <Skeleton className="h-40" /> : q.error ? <ErrorBox message={(q.error as Error).message} /> : r && (
        <div className="space-y-5 text-sm">
          <div><div className="muted text-xs">Question</div>{r.question}<div className="mt-1"><Badge text={r.status.replace('_', ' ')} color={SCOL[r.status]} /></div></div>
          {r.error && <ErrorBox message={r.error} />}
          {['failed', 'partial', 'queued', 'running'].includes(r.status) && <button className="btn btn-ghost" disabled={resume.isPending} onClick={() => resume.mutate()}>Resume (re-runs only unfinished agents)</button>}
          <section><h3 className="mb-2 font-semibold">What the agents did{r.origin?.kind === 'detection' && <span className="muted text-xs"> · started from an uploaded photo</span>}</h3><Pipeline steps={r.steps} agents={ag} /></section>
          {r.verification && <Verdict v={r.verification} />}
          {r.narrative?.status === 'ok' && <section className="rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}><h3 className="font-semibold">AI summary <span className="muted text-xs">({r.narrative.model}; sentences without valid citations were removed)</span></h3><p className="mt-1">{r.narrative.text}</p></section>}
          {r.narrative && r.narrative.status !== 'ok' && r.narrative.status !== 'not_requested' && <p className="muted text-xs">LLM summary: {r.narrative.status.replace('_', ' ')}. {r.narrative.note}</p>}
          {Object.entries(CLS).map(([k, [label, color]]) => { const fs = r.findings.filter((f) => f.cls === k); return (
            <section key={k}><h3 className="mb-1 flex items-center gap-2 font-semibold"><Badge text={label} color={color} /> <span className="muted text-xs">{fs.length}</span></h3>
              {fs.length ? <ul className="space-y-1.5">{fs.map((f) => <li key={f.id}><b className="mr-1">[{f.id}]</b>{f.text} <span className="muted text-xs">— {f.agent.replace('_', ' ')}</span></li>)}</ul> : <p className="muted text-xs">None.</p>}</section>); })}
          <section><h3 className="mb-1 font-semibold">Missing data and limits</h3>{r.gaps.length ? <ul className="muted list-disc space-y-1 pl-5 text-xs">{r.gaps.map((g, i) => <li key={i}>{g.reason}</li>)}</ul> : <p className="muted text-xs">None reported.</p>}</section>
          {!!r.references.length && <section><h3 className="mb-1 font-semibold">Reference passages <span className="muted text-xs">(guidance text, not facts about this asset)</span></h3><ul className="space-y-1.5 text-xs">{r.references.map((x) => <li key={x.id}><b>[{x.id}]</b> {x.citation} — “{x.text.slice(0, 220)}…”</li>)}</ul></section>}
          <section><h3 className="mb-1 font-semibold">Proposed actions — need a person</h3>
            {!r.proposedActions.length ? <p className="muted text-xs">None proposed.</p> : <ul className="space-y-2">{r.proposedActions.map((a) => (
              <li key={a.id} className="rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}>
                <div className="flex items-start justify-between gap-2"><div><b>[{a.id}]</b> {a.title}<div className="muted text-xs">{a.rationale} · supported by {a.supportFindings.join(', ') || 'no finding'}</div></div><Badge text={a.status} color={a.status === 'pending' ? '#f59e0b' : a.status === 'executed' ? '#10b981' : a.status === 'failed' ? '#ef4444' : '#64748b'} /></div>
                {a.error && <div className="mt-1 text-xs text-red-400">{a.error}</div>}
                {a.status === 'pending' && (canApprove ? <div className="mt-2 flex gap-2"><button className="btn btn-ghost" disabled={decide.isPending} onClick={() => decide.mutate({ a: a.id, d: 'approve' })}>Approve</button><button className="btn btn-ghost" disabled={decide.isPending} onClick={() => decide.mutate({ a: a.id, d: 'reject' })}>Reject</button></div> : <div className="muted mt-1 text-xs">Your role cannot approve agent actions.</div>)}
                {a.type === 'maintenance_task' && a.status === 'executed' && <div className="muted mt-1 text-xs">Created as a “proposed” task. It still needs normal maintenance approval.</div>}
              </li>))}</ul>}
            {decide.error && <ErrorBox message={(decide.error as Error).message} />}
          </section>
        </div>)}
    </Modal>
  );
}

type Doc = { _id: string; title: string; publisher: string; docType: string; licence: string; sourceUrl?: string; chunkCount: number; embedding?: { status: string }; createdAt: string };
type VIdx = { engine: string; status: string; points?: number; expectedPoints?: number; collection?: string; note?: string; error?: string };
type KStatus = { documents: number; chunks: number; retrieval: string; embeddings: string; vectorIndex: VIdx; note: string; supportedFormats: string[]; notSupported: string[] };
function Knowledge() {
  const me = useAuth((s) => s.user); const qc = useQueryClient(); const canWrite = hasPerm(me, 'knowledge:write');
  const [page, setPage] = useState(1); const [q, setQ] = useState(''); const [term, setTerm] = useState(''); const [add, setAdd] = useState(false);
  const st = useQuery({ queryKey: ['kb-status'], queryFn: () => api<KStatus>('/knowledge/status') });
  const docs = useQuery({ queryKey: ['kb-docs', page], queryFn: () => api<Paged<Doc>>(`/knowledge/documents${qs({ page, limit: 8 })}`) });
  const hits = useQuery({ queryKey: ['kb-search', term], enabled: term.length >= 2, queryFn: () => api<{ label: string; hits: { citation: string; chunk: { text: string } }[] }>(`/knowledge/search${qs({ q: term })}`) });
  const reindex = useMutation({ mutationFn: () => api<{ indexed: number; note?: string }>('/knowledge/reindex', { method: 'POST' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['kb-status'] }) });
  const del = useMutation({ mutationFn: (id: string) => api(`/knowledge/documents/${id}`, { method: 'DELETE' }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['kb-docs'] }); qc.invalidateQueries({ queryKey: ['kb-status'] }); } });
  return (
    <div className="space-y-4">
      <Panel title="Knowledge base" action={canWrite && <button className="btn btn-ghost" onClick={() => setAdd(true)}>Add document</button>}>
        {st.data && <p className="muted mb-3 text-xs">{st.data.documents} documents · {st.data.chunks} passages · retrieval: {st.data.retrieval.replace(/_/g, ' ')} · embeddings {st.data.embeddings.replace('_', ' ')}. {st.data.note} Accepts {st.data.supportedFormats.join(', ')}; not supported: {st.data.notSupported.join(', ')}.</p>}
        {st.data && <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2 text-xs" style={{ borderColor: 'var(--border)' }}><span><b>Vector search:</b> {st.data.vectorIndex.engine === 'qdrant' ? `Qdrant, ${st.data.vectorIndex.status.replace(/_/g, ' ')}${st.data.vectorIndex.points !== undefined ? ` (${st.data.vectorIndex.points} of ${st.data.vectorIndex.expectedPoints} passages indexed)` : ''}` : st.data.vectorIndex.status.replace(/_/g, ' ')}</span>{st.data.vectorIndex.note && <span className="muted">{st.data.vectorIndex.note}</span>}{canWrite && st.data.vectorIndex.engine === 'qdrant' && <button className="btn btn-ghost !h-7 ml-auto text-xs" onClick={() => reindex.mutate()} disabled={reindex.isPending}>{reindex.isPending ? 'Reindexing…' : 'Reindex'}</button>}{reindex.error && <span role="alert" className="text-red-500">{(reindex.error as Error).message}</span>}{reindex.data && <span role="status">Indexed {reindex.data.indexed} passages. {reindex.data.note}</span>}</div>}
        {docs.isLoading ? <Skeleton className="h-20" /> : docs.error ? <ErrorBox message={(docs.error as Error).message} /> : !docs.data!.items.length ? <p className="muted text-sm">Empty. Add guideline or standards text you are licensed to use; agents will cite it as reference passages.</p> : (
          <ul className="divide-y" style={{ borderColor: 'var(--border)' }}>{docs.data!.items.map((d) => <li key={d._id} className="flex items-center justify-between gap-3 py-2 text-sm"><span><b>{d.title}</b> <span className="muted">— {d.publisher} · {d.docType} · {d.chunkCount} passages · licence: {d.licence}</span></span>{canWrite && <button className="btn btn-ghost" onClick={() => confirm(`Delete "${d.title}"?`) && del.mutate(d._id)}>Delete</button>}</li>)}</ul>)}
        {docs.data && <Pager page={page} limit={8} total={docs.data.total} onPage={setPage} />}
      </Panel>
      <Panel title="Search passages">
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setTerm(q.trim()); }}><input className="input" aria-label="Search" placeholder="e.g. drainage before pothole repair" value={q} onChange={(e) => setQ(e.target.value)} /><button className="btn">Search</button></form>
        {hits.data && <div className="mt-3 space-y-2 text-sm"><p className="muted text-xs">{hits.data.label}</p>{hits.data.hits.length ? hits.data.hits.map((h, i) => <div key={i} className="rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}><div className="text-xs font-semibold">{h.citation}</div><div className="muted text-xs">{h.chunk.text.slice(0, 400)}</div></div>) : <p className="muted">No matching passage.</p>}</div>}
      </Panel>
      {add && <AddDoc onClose={() => setAdd(false)} onDone={() => { setAdd(false); qc.invalidateQueries({ queryKey: ['kb-docs'] }); qc.invalidateQueries({ queryKey: ['kb-status'] }); }} />}
    </div>
  );
}

function AddDoc({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ title: '', publisher: '', licence: '', docType: 'guideline', sourceUrl: '', text: '' }); const [file, setFile] = useState<File | null>(null);
  const m = useMutation({ mutationFn: () => { const fd = new FormData(); Object.entries(f).forEach(([k, v]) => { if (v && !(k === 'text' && file)) fd.append(k, v); }); if (file) fd.append('file', file); return apiForm('/knowledge/documents', fd); }, onSuccess: onDone });
  const set = (k: string) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal title="Add knowledge document" onClose={onClose}>
      <div className="space-y-3">
        <input className="input" aria-label="Title" placeholder="Title" value={f.title} onChange={set('title')} />
        <input className="input" aria-label="Publisher" placeholder="Publisher / authority" value={f.publisher} onChange={set('publisher')} />
        <input className="input" aria-label="Licence" placeholder="Licence or permission to use" value={f.licence} onChange={set('licence')} />
        <input className="input" aria-label="Source URL" placeholder="Source URL (optional)" value={f.sourceUrl} onChange={set('sourceUrl')} />
        <input type="file" accept=".txt,.md,.pdf" aria-label="File" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        {!file && <textarea className="input" aria-label="Text" rows={6} placeholder="…or paste text" value={f.text} onChange={set('text')} />}
        {m.error && <ErrorBox message={(m.error as Error).message} />}
        <button className="btn w-full" disabled={m.isPending || !f.title || !f.publisher || !f.licence || (!file && f.text.length < 50)} onClick={() => m.mutate()}>{m.isPending ? 'Indexing…' : 'Add to knowledge base'}</button>
      </div>
    </Modal>
  );
}
