import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, SkipForward, Undo2 } from 'lucide-react';
import { api } from '../lib/api';
import { Badge, ErrorBox, Modal, Panel, Skeleton } from '../components/ui';
import { hasPerm, useAuth } from '../store/auth';
import { SEV_COLORS, fmtDateTime } from '../lib/constants';

type Step = { key: string; label: string; status: 'todo' | 'done' | 'skipped'; note?: string; at?: string };
type Emg = { id: string; level: 'major' | 'severe'; status: 'active' | 'contained' | 'closed'; summary: string; steps: Step[]; timeline: { kind: string; text?: string; at: string; by?: string }[]; progress: { done: number; total: number }; incident: { _id: string; title: string; ticketNo?: string; severity: string } | null; asset: { name: string; assetId: string } | null; commander: { name: string } | null; declaredBy: { name: string } | null; createdAt: string; closedAt?: string };
const SC: Record<string, string> = { active: '#ef4444', contained: '#f59e0b', closed: '#64748b' };
const when = (d: string) => fmtDateTime(d);

function Declare({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient(); const [inc, setInc] = useState(''); const [level, setLevel] = useState<'major' | 'severe'>('major'); const [sum, setSum] = useState('');
  const list = useQuery({ queryKey: ['inc', 'hc-open'], queryFn: () => api<{ items: { id?: string; _id?: string; title: string; ticketNo?: string; severity: string }[] }>('/incidents?status=open,investigating&severity=high,critical&limit=50') });
  const go = useMutation({ mutationFn: () => api('/emergencies', { method: 'POST', body: { incidentId: inc, level, summary: sum } }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['emg'] }); onClose(); } });
  const items = list.data?.items ?? [];
  return (
    <Modal title="Declare an emergency" onClose={onClose}>
      <p className="muted mb-3 text-sm">This opens a response checklist and alerts managers inside CivicSight. It does not notify the public or call any service.</p>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); go.mutate(); }}>
        <label className="block text-sm">Issue<select className="input mt-1" required value={inc} onChange={(e) => setInc(e.target.value)}><option value="">Choose a high or critical open issue</option>{items.map((i) => <option key={i.id ?? i._id} value={i.id ?? i._id}>{i.ticketNo ?? ''} {i.title} ({i.severity})</option>)}</select></label>
        {list.data && items.length === 0 && <p className="muted text-xs">No open high or critical issues. Only those can be escalated.</p>}
        <label className="block text-sm">Level<select className="input mt-1" value={level} onChange={(e) => setLevel(e.target.value as 'major' | 'severe')}><option value="major">Major: serious, contained to one site</option><option value="severe">Severe: danger to people or wide disruption</option></select></label>
        <label className="block text-sm">What is happening<textarea className="input mt-1" rows={3} required minLength={10} maxLength={600} value={sum} onChange={(e) => setSum(e.target.value)} placeholder="Describe what was observed and what is at risk" /></label>
        {go.error && <p role="alert" className="text-sm text-red-500">{(go.error as Error).message}</p>}
        <div className="flex justify-end gap-2"><button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button><button className="btn" disabled={go.isPending || !inc || sum.trim().length < 10}>Declare emergency</button></div>
      </form>
    </Modal>);
}

function Detail({ id }: { id: string }) {
  const me = useAuth((s) => s.user); const qc = useQueryClient(); const mgr = hasPerm(me, 'maintenance:approve'); const staff = hasPerm(me, 'incidents:write');
  const q = useQuery({ queryKey: ['emg', id], queryFn: () => api<{ emergency: Emg }>(`/emergencies/${id}`) });
  const [skip, setSkip] = useState<{ key: string; note: string } | null>(null); const [note, setNote] = useState(''); const [closing, setClosing] = useState<{ status: 'contained' | 'closed'; note: string } | null>(null);
  const inv = () => { qc.invalidateQueries({ queryKey: ['emg'] }); };
  const step = useMutation({ mutationFn: (v: { key: string; status: string; note?: string }) => api(`/emergencies/${id}/steps/${v.key}`, { method: 'POST', body: { status: v.status, note: v.note || undefined } }), onSuccess: () => { setSkip(null); inv(); } });
  const addNote = useMutation({ mutationFn: () => api(`/emergencies/${id}/notes`, { method: 'POST', body: { text: note } }), onSuccess: () => { setNote(''); inv(); } });
  const status = useMutation({ mutationFn: () => api(`/emergencies/${id}/status`, { method: 'POST', body: closing }), onSuccess: () => { setClosing(null); inv(); } });
  if (q.isLoading) return <Skeleton className="h-96" />; if (q.error || !q.data) return <ErrorBox message={(q.error as Error)?.message ?? 'Not found'} />;
  const e = q.data.emergency; const open = e.status !== 'closed'; const err = (step.error ?? addNote.error ?? status.error) as Error | null;
  return (
    <div className="space-y-4">
      <Panel>
        <div className="flex flex-wrap items-center gap-2"><Badge text={e.status} color={SC[e.status]} /><Badge text={e.level} color={e.level === 'severe' ? '#ef4444' : '#f97316'} />{e.incident && <Badge text={e.incident.severity} color={SEV_COLORS[e.incident.severity]} />}<span className="muted ml-auto text-xs">Declared {when(e.createdAt)} by {e.declaredBy?.name ?? 'unknown'}</span></div>
        <h2 className="mt-2 text-lg font-semibold tracking-tight">{e.incident?.title ?? 'Emergency'}</h2>
        <p className="mt-1 text-sm">{e.summary}</p>
        <p className="muted mt-1 text-xs">{e.asset ? `${e.asset.name} (${e.asset.assetId}) · ` : ''}Commander: {e.commander?.name ?? 'not set'}</p>
        {open && mgr && <div className="mt-4 flex gap-2">{e.status === 'active' && <button className="btn btn-ghost !h-8 text-xs" onClick={() => setClosing({ status: 'contained', note: '' })}>Mark contained</button>}<button className="btn !h-8 text-xs" onClick={() => setClosing({ status: 'closed', note: '' })}>Close emergency</button></div>}
        {closing && <form className="mt-4 space-y-2" onSubmit={(ev) => { ev.preventDefault(); status.mutate(); }}>
          <label className="block text-xs font-semibold">Note for the record ({closing.status === 'closed' ? 'all steps must be done or skipped first' : 'what changed'})<textarea className="input mt-1" rows={2} required minLength={5} value={closing.note} onChange={(ev) => setClosing({ ...closing, note: ev.target.value })} /></label>
          <div className="flex gap-2"><button className="btn !h-8 text-xs" disabled={status.isPending || closing.note.trim().length < 5}>{closing.status === 'closed' ? 'Close emergency' : 'Mark contained'}</button><button type="button" className="btn btn-ghost !h-8 text-xs" onClick={() => setClosing(null)}>Cancel</button></div></form>}
      </Panel>
      {err && <p role="alert" className="text-sm text-red-500">{err.message}</p>}
      <Panel title={`Response checklist · ${e.progress.done} of ${e.progress.total} resolved`}>
        <ul className="divide-y" style={{ borderColor: 'var(--border)' }}>{e.steps.map((s) => (
          <li key={s.key} className="py-2.5 text-sm">
            <div className="flex items-start gap-3"><span aria-hidden className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full border text-[11px]" style={{ borderColor: s.status === 'done' ? '#10b981' : s.status === 'skipped' ? '#f59e0b' : 'var(--border-strong)', color: s.status === 'done' ? '#10b981' : '#f59e0b' }}>{s.status === 'done' ? '✓' : s.status === 'skipped' ? '–' : ''}</span>
              <div className="min-w-0 flex-1"><div className={s.status === 'todo' ? '' : 'muted'}>{s.label}</div>{s.note && <div className="muted text-xs">{s.status === 'skipped' ? 'Skipped: ' : ''}{s.note}</div>}</div>
              {open && staff && (s.status === 'todo' ? <div className="flex gap-1"><button className="btn btn-ghost !h-7 !px-2 text-xs" onClick={() => step.mutate({ key: s.key, status: 'done' })} disabled={step.isPending}><Check size={13} />Done</button><button className="btn btn-ghost !h-7 !px-2 text-xs" onClick={() => setSkip({ key: s.key, note: '' })}><SkipForward size={13} />Skip</button></div> : <button className="btn btn-ghost !h-7 !px-2 text-xs" aria-label={`Reopen ${s.label}`} onClick={() => step.mutate({ key: s.key, status: 'todo' })}><Undo2 size={13} />Reopen</button>)}</div>
            {skip?.key === s.key && <form className="mt-2 flex gap-2 pl-8" onSubmit={(ev) => { ev.preventDefault(); step.mutate({ key: s.key, status: 'skipped', note: skip.note }); }}><input className="input !h-8 text-xs" required autoFocus placeholder="Why is this step skipped?" aria-label="Reason for skipping" value={skip.note} onChange={(ev) => setSkip({ key: s.key, note: ev.target.value })} /><button className="btn !h-8 text-xs" disabled={!skip.note.trim()}>Skip step</button></form>}
          </li>))}</ul>
      </Panel>
      <Panel title="Timeline">
        <ol className="space-y-2 text-sm">{[...e.timeline].reverse().map((t, i) => <li key={i} className="grid grid-cols-[7.5rem_1fr] gap-3"><time className="muted tnum text-xs">{when(t.at)}</time><span>{t.kind === 'declared' ? 'Emergency declared' : t.text}</span></li>)}</ol>
        {open && staff && <form className="mt-4 flex gap-2" onSubmit={(ev) => { ev.preventDefault(); if (note.trim().length >= 2) addNote.mutate(); }}><input className="input" maxLength={1000} placeholder="Add a note to the record" aria-label="Note" value={note} onChange={(ev) => setNote(ev.target.value)} /><button className="btn" disabled={addNote.isPending || note.trim().length < 2}>Add note</button></form>}
      </Panel>
    </div>);
}

export default function Emergency() {
  const me = useAuth((s) => s.user); const mgr = hasPerm(me, 'maintenance:approve'); const [sp, setSp] = useSearchParams(); const [declare, setDeclare] = useState(false); const [f, setF] = useState<'active' | 'closed'>('active');
  const list = useQuery({ queryKey: ['emg', 'list', f], queryFn: () => api<{ items: Emg[] }>(`/emergencies?status=${f === 'active' ? 'active' : 'closed'}`) });
  const contained = useQuery({ queryKey: ['emg', 'list', 'contained'], queryFn: () => api<{ items: Emg[] }>('/emergencies?status=contained'), enabled: f === 'active' });
  const items = f === 'active' ? [...(list.data?.items ?? []), ...(contained.data?.items ?? [])] : list.data?.items ?? []; const sel = sp.get('id') ?? items[0]?.id;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3"><div><h1>Emergency Response</h1><p className="muted mt-1 max-w-2xl text-sm">A managed checklist for a serious incident. A manager declares it, field staff work the steps, and every action is logged. CivicSight does not send public alerts or contact emergency services.</p></div>
        {mgr && <button className="btn" onClick={() => setDeclare(true)}>Declare emergency</button>}</div>
      <div className="grid gap-4 lg:grid-cols-[20rem_1fr]">
        <Panel title="Emergencies" action={<div role="radiogroup" aria-label="Filter" className="inline-flex rounded-lg border p-0.5 text-xs" style={{ borderColor: 'var(--border-strong)' }}>{(['active', 'closed'] as const).map((k) => <button key={k} role="radio" aria-checked={f === k} onClick={() => setF(k)} className="rounded-md px-2.5 py-1 font-medium" style={f === k ? { background: 'var(--accent)', color: 'var(--on-accent)' } : { color: 'var(--muted)' }}>{k === 'active' ? 'Open' : 'Closed'}</button>)}</div>}>
          {list.isLoading ? <Skeleton className="h-24" /> : list.error ? <ErrorBox message={(list.error as Error).message} /> : items.length === 0 ? <p className="muted text-sm">{f === 'active' ? 'No open emergencies.' : 'No closed emergencies yet.'}{mgr && f === 'active' ? ' Declare one from a high or critical issue when it is warranted.' : ''}</p> :
            <ul className="space-y-1">{items.map((e) => <li key={e.id}><button onClick={() => setSp({ id: e.id })} aria-current={sel === e.id} className="w-full rounded-lg px-3 py-2 text-left text-sm transition-colors hover:bg-[color-mix(in_srgb,var(--accent)_10%,transparent)]" style={sel === e.id ? { background: 'color-mix(in srgb, var(--accent) 16%, transparent)' } : undefined}>
              <div className="flex items-center gap-2"><Badge text={e.status} color={SC[e.status]} /><span className="muted tnum text-xs">{e.progress.done}/{e.progress.total}</span></div><div className="mt-1 font-medium">{e.incident?.title ?? 'Emergency'}</div><div className="muted text-xs">{when(e.createdAt)}</div></button></li>)}</ul>}
        </Panel>
        {sel ? <Detail key={sel} id={sel} /> : <Panel><p className="muted text-sm">Select an emergency to see its checklist and timeline.</p></Panel>}
      </div>
      {declare && <Declare onClose={() => setDeclare(false)} />}
    </div>);
}
