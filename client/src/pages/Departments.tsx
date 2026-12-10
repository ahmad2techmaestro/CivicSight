import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { hasPerm, useAuth } from '../store/auth';
import { Badge, ErrorBox, Modal, Panel, Skeleton } from '../components/ui';
import { CATEGORIES, label } from '../lib/constants';
import { useDepartments, type Dept } from '../components/Assign';

const STARTER = [
  { name: 'Roads & Transport', code: 'RD', categories: ['road', 'bridge', 'traffic'] },
  { name: 'Water & Drainage', code: 'WD', categories: ['drainage', 'pipeline'] },
  { name: 'Buildings & Public Works', code: 'BPW', categories: ['building', 'public_asset'] },
  { name: 'Street Lighting', code: 'SL', categories: ['streetlight'] },
];

export default function Departments() {
  const me = useAuth((s) => s.user); const canManage = hasPerm(me, 'users:manage'); const qc = useQueryClient();
  const q = useDepartments(); const [edit, setEdit] = useState<Dept | 'new' | null>(null);
  const seed = useMutation({ mutationFn: async () => { for (const d of STARTER) await api('/departments', { method: 'POST', body: d }).catch((e: Error) => { if (!/exists/i.test(e.message)) throw e; }); }, onSuccess: () => qc.invalidateQueries({ queryKey: ['departments'] }) });
  const toggle = useMutation({ mutationFn: (d: Dept) => api(`/departments/${d._id}`, { method: 'PATCH', body: { isActive: !d.isActive } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['departments'] }) });
  if (q.isLoading) return <div className="grid gap-4 sm:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-40" />)}</div>;
  if (q.error) return <ErrorBox message={(q.error as Error).message} onRetry={() => q.refetch()} />;
  const items = q.data!.items;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1>Departments</h1><p className="muted mt-1 max-w-2xl text-sm">Each department maintains certain asset types. New issues and work orders on those assets are routed to it automatically; an officer can change the routing.</p></div>
        {canManage && <button className="btn" onClick={() => setEdit('new')}>+ New department</button>}
      </div>
      {items.length === 0 ? (
        <Panel><div className="space-y-3 py-6 text-center"><p className="text-sm">No departments yet.</p>
          {canManage ? <><button className="btn mx-auto" disabled={seed.isPending} onClick={() => seed.mutate()}>Add four starter departments</button><p className="muted text-xs">Roads & Transport, Water & Drainage, Buildings & Public Works, Street Lighting. Rename or remove them afterwards.</p></> : <p className="muted text-xs">An administrator can create departments.</p>}
          {seed.error && <p role="alert" className="text-sm text-red-500">{(seed.error as Error).message}</p>}</div></Panel>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{items.map((d) => (
          <div key={d._id} className="glass p-5" style={d.isActive ? undefined : { opacity: 0.6 }}>
            <div className="flex items-start justify-between gap-2"><div><div className="font-medium">{d.name}</div><div className="muted font-mono text-xs">{d.code}{d.head ? ` · head ${d.head.name}` : ''}</div></div>{!d.isActive && <Badge text="inactive" />}</div>
            <div className="mt-3 flex flex-wrap gap-1.5">{d.categories.length ? d.categories.map((c) => <Badge key={c} text={label(c)} />) : <span className="muted text-xs">No asset types assigned: nothing is auto-routed here.</span>}</div>
            <dl className="mt-4 grid grid-cols-4 gap-2 text-center">{[['Staff', d.members], ['Open issues', d.openIncidents], ['Work orders', d.activeOrders], ['Overdue', d.overdueOrders]].map(([k, v]) => <div key={k as string}><dd className="tnum display text-2xl" style={k === 'Overdue' && (v as number) > 0 ? { color: '#ef4444' } : undefined}>{v}</dd><dt className="muted text-[11px]">{k}</dt></div>)}</dl>
            {(d.email || d.phone) && <div className="muted mt-3 truncate text-xs">{[d.email, d.phone].filter(Boolean).join(' · ')}</div>}
            {canManage && <div className="mt-4 flex gap-2"><button className="btn btn-ghost !h-8 text-xs" onClick={() => setEdit(d)}>Edit</button><button className="btn btn-ghost !h-8 text-xs" onClick={() => toggle.mutate(d)}>{d.isActive ? 'Deactivate' : 'Reactivate'}</button></div>}
          </div>))}</div>)}
      {edit && <Form dept={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function Form({ dept, onClose }: { dept: Dept | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ name: dept?.name ?? '', code: dept?.code ?? '', description: dept?.description ?? '', email: dept?.email ?? '', phone: dept?.phone ?? '', categories: dept?.categories ?? [] as string[] });
  const set = (k: string) => (e: React.ChangeEvent<any>) => setF({ ...f, [k]: e.target.value });
  const m = useMutation({ mutationFn: () => api(dept ? `/departments/${dept._id}` : '/departments', { method: dept ? 'PATCH' : 'POST', body: { ...f, description: f.description || undefined, phone: f.phone || undefined } }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['departments'] }); onClose(); } });
  const del = useMutation({ mutationFn: () => api(`/departments/${dept!._id}`, { method: 'DELETE' }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['departments'] }); onClose(); } });
  return (
    <Modal title={dept ? 'Edit department' : 'New department'} onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <div className="grid grid-cols-3 gap-3"><input className="input col-span-2" required minLength={2} placeholder="Name" aria-label="Name" value={f.name} onChange={set('name')} /><input className="input" required placeholder="Code" aria-label="Code" maxLength={12} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} /></div>
        <textarea className="input" rows={2} placeholder="What this department does (optional)" aria-label="Description" value={f.description} onChange={set('description')} />
        <div><div className="muted mb-1 text-xs">Asset types it maintains</div><div className="flex flex-wrap gap-1.5">{CATEGORIES.map((c) => { const on = f.categories.includes(c); return <button type="button" key={c} aria-pressed={on} onClick={() => setF({ ...f, categories: on ? f.categories.filter((x) => x !== c) : [...f.categories, c] })} className={`rounded-md border px-2 py-0.5 text-xs ${on ? 'border-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_14%,transparent)]' : ''}`}>{label(c)}</button>; })}</div></div>
        <div className="grid grid-cols-2 gap-3"><input className="input" type="email" placeholder="Contact email" aria-label="Email" value={f.email} onChange={set('email')} /><input className="input" placeholder="Phone" aria-label="Phone" value={f.phone} onChange={set('phone')} /></div>
        {(m.error ?? del.error) && <p role="alert" className="text-sm text-red-500">{((m.error ?? del.error) as Error).message}</p>}
        <div className="flex gap-2"><button className="btn flex-1" disabled={m.isPending}>{dept ? 'Save changes' : 'Create department'}</button>{dept && <button type="button" className="btn btn-ghost" onClick={() => del.mutate()}>Delete</button>}</div>
      </form>
    </Modal>
  );
}
