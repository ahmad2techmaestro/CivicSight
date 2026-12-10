import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, qs, type Paged } from '../lib/api';
import { useAuth, hasPerm } from '../store/auth';
import { AssigneeSelect, DepartmentSelect, useDepartments } from '../components/Assign';
import { Badge, ErrorBox, Modal, Pager, Panel, Skeleton } from '../components/ui';

type Task = { workOrderNo?: string; department?: { _id: string; name: string; code: string }; assignedTo?: { _id: string; name: string }; estimatedCost?: number; _id: string; title: string; priority: string; status: string; dueDate?: string; asset?: { assetId: string; name: string } };
const PRI: Record<string, string> = { low: '#10b981', medium: '#f59e0b', high: '#f97316', urgent: '#ef4444' };
const NEXT: Record<string, string[]> = { approved: ['in_progress', 'cancelled'], in_progress: ['completed', 'cancelled'], proposed: ['cancelled'] };

export default function Maintenance() {
  const me = useAuth((s) => s.user); const qc = useQueryClient();
  const [page, setPage] = useState(1); const [status, setStatus] = useState(''); const [creating, setCreating] = useState(false);
  const [dept, setDept] = useState(''); const [mine, setMine] = useState(false); const deps = useDepartments();
  const { data, error, isLoading, refetch } = useQuery({ queryKey: ['maintenance', page, status, dept, mine], queryFn: () => api<Paged<Task>>(`/maintenance${qs({ page, limit: 15, status, departmentId: dept, mine: mine ? 'true' : '' })}`) });
  const inv = () => qc.invalidateQueries({ queryKey: ['maintenance'] });
  const approve = useMutation({ mutationFn: (id: string) => api(`/maintenance/${id}/approve`, { method: 'POST' }), onSuccess: inv });
  const move = useMutation({ mutationFn: (v: { id: string; status: string }) => api(`/maintenance/${v.id}`, { method: 'PATCH', body: { status: v.status } }), onSuccess: inv });
  const assign = useMutation({ mutationFn: (v: { id: string; departmentId?: string | null; assignedToId?: string | null }) => api(`/maintenance/${v.id}`, { method: 'PATCH', body: { departmentId: v.departmentId, assignedToId: v.assignedToId } }), onSuccess: () => { inv(); qc.invalidateQueries({ queryKey: ['departments'] }); } });
  const err = (approve.error ?? move.error ?? assign.error) as Error | null;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3"><div><h1>Work orders</h1><p className="muted text-sm">Tasks start as <b>proposed</b> and need explicit human approval before work begins.</p></div>
        {hasPerm(me, 'maintenance:write') && <button className="btn" onClick={() => setCreating(true)}>+ Propose work order</button>}</div>
      <Schedule />
      <Panel>
        <div className="mb-4 flex flex-wrap items-center gap-3">
        <select className="input !w-auto" aria-label="Department filter" value={dept} onChange={(e) => { setDept(e.target.value); setPage(1); }}><option value="">All departments</option>{deps.data?.items.map((d) => <option key={d._id} value={d._id}>{d.name}</option>)}</select>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={mine} onChange={() => { setMine(!mine); setPage(1); }} />Assigned to me</label></div>
        <select className="input mb-4 !w-auto" aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All statuses</option>{['proposed', 'approved', 'in_progress', 'completed', 'cancelled'].map((s) => <option key={s}>{s}</option>)}</select>
        {isLoading ? <Skeleton className="h-48" /> : error ? <ErrorBox message={(error as Error).message} onRetry={() => refetch()} /> : data!.items.length === 0 ? <p className="muted py-10 text-center text-sm">No maintenance tasks.</p> : (
          <ul className="divide-y" style={{ borderColor: 'var(--border)' }}>{data!.items.map((t) => (
            <li key={t._id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
              <div className="min-w-0 flex-1"><div className="font-medium">{t.title}</div><div className="muted font-mono text-[11px]">{t.workOrderNo}</div><div className="muted text-xs">{t.asset ? `${t.asset.assetId} · ${t.asset.name}` : ''}{t.dueDate ? ` · due ${new Date(t.dueDate).toLocaleDateString()}` : ''}</div></div>
              {hasPerm(me, 'maintenance:write') ? <><DepartmentSelect className="!h-8 !w-36 !py-0 text-xs" empty="Unrouted" value={t.department?._id ?? ''} onChange={(v) => assign.mutate({ id: t._id, departmentId: v || null })} />
                <AssigneeSelect className="!h-8 !w-36 !py-0 text-xs" departmentId={t.department?._id} value={t.assignedTo?._id ?? ''} onChange={(v) => assign.mutate({ id: t._id, assignedToId: v || null })} /></> : <span className="muted text-xs">{t.department?.code ?? '—'} · {t.assignedTo?.name ?? 'Unassigned'}</span>}
              <Badge text={t.priority} color={PRI[t.priority]} /><Badge text={t.status} />
              {t.status === 'proposed' && hasPerm(me, 'maintenance:approve') && <button className="btn !py-1" onClick={() => approve.mutate(t._id)}>Approve</button>}
              {hasPerm(me, 'maintenance:write') && NEXT[t.status] && <select className="input !w-auto !py-1" aria-label={`Move ${t.title}`} value="" onChange={(e) => e.target.value && move.mutate({ id: t._id, status: e.target.value })}><option value="">Move to…</option>{NEXT[t.status].map((s) => <option key={s}>{s}</option>)}</select>}
            </li>))}</ul>)}
        {err && <p role="alert" className="mt-3 text-sm text-red-500">{err.message}</p>}
        {data && <Pager page={page} limit={data.limit} total={data.total} onPage={setPage} />}
      </Panel>
      {creating && <Create onClose={() => { setCreating(false); inv(); }} />}
    </div>
  );
}
function Create({ onClose }: { onClose: () => void }) {
  const assets = useQuery({ queryKey: ['assets', 'picker'], queryFn: () => api<Paged<{ _id: string; assetId: string; name: string }>>('/assets?limit=100') });
  const [f, setF] = useState({ assetId: '', title: '', priority: 'medium', dueDate: '', estimatedCost: '', departmentId: '', assignedToId: '' });
  const set = (k: string) => (e: React.ChangeEvent<any>) => setF({ ...f, [k]: e.target.value });
  const m = useMutation({ mutationFn: () => api('/maintenance', { method: 'POST', body: { ...f, dueDate: f.dueDate || undefined, estimatedCost: f.estimatedCost ? Number(f.estimatedCost) : undefined, departmentId: f.departmentId || undefined, assignedToId: f.assignedToId || undefined } }), onSuccess: onClose });
  return (
    <Modal title="Propose work order" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <select className="input" required aria-label="Asset" value={f.assetId} onChange={set('assetId')}><option value="">Select asset…</option>{assets.data?.items.map((a) => <option key={a._id} value={a._id}>{a.assetId} · {a.name}</option>)}</select>
        <input className="input" required minLength={3} placeholder="Title" aria-label="Title" value={f.title} onChange={set('title')} />
        <div className="grid grid-cols-2 gap-3"><select className="input" aria-label="Priority" value={f.priority} onChange={set('priority')}>{Object.keys(PRI).map((p) => <option key={p}>{p}</option>)}</select><input className="input" type="date" aria-label="Due date" value={f.dueDate} onChange={set('dueDate')} /></div>
        <div className="grid grid-cols-2 gap-3"><DepartmentSelect value={f.departmentId} onChange={(v) => setF({ ...f, departmentId: v, assignedToId: '' })} /><AssigneeSelect value={f.assignedToId} departmentId={f.departmentId || undefined} onChange={(v) => setF({ ...f, assignedToId: v })} /></div>
        <input className="input" type="number" min={0} step="any" placeholder="Estimated cost (optional)" aria-label="Estimated cost" value={f.estimatedCost} onChange={set('estimatedCost')} />
        {m.error && <p role="alert" className="text-sm text-red-500">{(m.error as Error).message}</p>}
        <button className="btn w-full" disabled={m.isPending}>Propose</button>
      </form>
    </Modal>
  );
}

type Net = { upcoming: { id: string; title: string; dueDate: string; priority: string; asset: { assetId: string; name: string } | null; estimatedCost: number | null }[]; cost: { planned: number; completed: number } };
function Schedule() {
  const q = useQuery({ queryKey: ['network'], queryFn: () => api<Net>('/ops/network') });
  const u = q.data?.upcoming ?? [];
  return (
    <Panel title="Preventive maintenance schedule">
      {u.length === 0 ? <p className="muted text-sm">No approved tasks with a future due date. Approve a task and set its due date to see it here.</p> : (
        <ul className="divide-y" style={{ borderColor: 'var(--border)' }}>{u.map((t) => (
          <li key={t.id} className="flex items-center gap-3 py-2 text-sm"><span className="tnum w-24 shrink-0 text-xs">{new Date(t.dueDate).toLocaleDateString()}</span><span className="min-w-0 flex-1 truncate">{t.title}<span className="muted"> · {t.asset?.name}</span></span><Badge text={t.priority} color={PRI[t.priority]} />{t.estimatedCost != null && <span className="tnum muted text-xs">{t.estimatedCost.toLocaleString()}</span>}</li>))}</ul>)}
      {q.data && (q.data.cost.planned > 0 || q.data.cost.completed > 0) && <p className="muted mt-2 text-xs">Entered costs: planned {q.data.cost.planned.toLocaleString()} · completed {q.data.cost.completed.toLocaleString()}</p>}
    </Panel>
  );
}
