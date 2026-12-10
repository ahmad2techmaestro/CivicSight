import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiBlobUrl, qs, type Paged } from '../lib/api';
import { useAuth, hasPerm } from '../store/auth';
import { Badge, ErrorBox, Modal, Pager, Panel, Skeleton } from '../components/ui';
import { SEV_COLORS } from '../lib/constants';
import { AssigneeSelect, DepartmentSelect, useDepartments } from '../components/Assign';

type Inc = { _id: string; title: string; severity: string; status: string; source: string; ticketNo?: string; channel?: string; locationText?: string; citizenHazard?: boolean; routing?: string; department?: { _id: string; name: string; code: string }; assignedTo?: { _id: string; name: string }; createdAt: string; isDemo?: boolean; photos?: { mime: string }[]; asset?: { assetId: string; name: string } };
const NEXT: Record<string, string[]> = { open: ['investigating', 'resolved', 'dismissed'], investigating: ['open', 'resolved', 'dismissed'], resolved: ['open'], dismissed: ['open'] };

export default function Incidents() {
  const me = useAuth((s) => s.user); const qc = useQueryClient();
  const [page, setPage] = useState(1); const [status, setStatus] = useState(''); const [severity, setSeverity] = useState(''); const [viewing, setViewing] = useState<Inc | null>(null); const [creating, setCreating] = useState(false);
  const [dept, setDept] = useState(''); const [mine, setMine] = useState(false); const [src, setSrc] = useState(''); const deps = useDepartments();
  const { data, error, isLoading, refetch } = useQuery({ queryKey: ['incidents', page, status, severity, dept, mine, src], queryFn: () => api<Paged<Inc>>(`/incidents${qs({ page, limit: 15, status, severity, departmentId: dept, source: src, mine: mine ? 'true' : '' })}`) });
  const move = useMutation({ mutationFn: (v: { id: string; status: string }) => api(`/incidents/${v.id}`, { method: 'PATCH', body: { status: v.status } }), onSuccess: () => ['incidents', 'dashboard', 'assets'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })) });
  const assign = useMutation({ mutationFn: (v: { id: string; departmentId?: string | null; assignedToId?: string | null }) => api(`/incidents/${v.id}`, { method: 'PATCH', body: { departmentId: v.departmentId, assignedToId: v.assignedToId } }), onSuccess: () => ['incidents', 'departments'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })) });
  const canWrite = hasPerm(me, 'incidents:write');
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3"><div><h1>Issue management</h1><p className="muted mt-1 text-sm">Detected problems and civic complaints, routed to a department and assigned to a person.</p></div>{canWrite && <button className="btn" onClick={() => setCreating(true)}>+ Log issue or complaint</button>}</div>
      <Panel>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <select className="input" aria-label="Department filter" value={dept} onChange={(e) => { setDept(e.target.value); setPage(1); }}><option value="">All departments</option>{deps.data?.items.map((d) => <option key={d._id} value={d._id}>{d.name}</option>)}</select>
          <select className="input" aria-label="Source filter" value={src} onChange={(e) => { setSrc(e.target.value); setPage(1); }}><option value="">All sources</option><option value="complaint">Civic complaints</option><option value="detection">AI detections</option><option value="manual">Staff reports</option></select>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={mine} onChange={() => { setMine(!mine); setPage(1); }} />Assigned to me</label>
          <select className="input" aria-label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">All statuses</option>{Object.keys(NEXT).map((s) => <option key={s}>{s}</option>)}</select>
          <select className="input" aria-label="Severity" value={severity} onChange={(e) => { setSeverity(e.target.value); setPage(1); }}><option value="">All severities</option>{Object.keys(SEV_COLORS).map((s) => <option key={s}>{s}</option>)}</select></div>
        {isLoading ? <Skeleton className="h-64" /> : error ? <ErrorBox message={(error as Error).message} onRetry={() => refetch()} /> : data!.items.length === 0 ? <p className="muted py-10 text-center text-sm">No incidents match.</p> : (
          <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="muted text-xs uppercase"><tr><th className="py-2">Incident</th><th>Department</th><th>Assigned to</th><th>Severity</th><th>Status</th><th>Reported</th>{canWrite && <th>Action</th>}</tr></thead>
            <tbody>{data!.items.map((i) => (
              <tr key={i._id} className="border-t" style={{ borderColor: 'var(--border)' }}>
                <td className="py-2.5"><div className="font-medium">{i.title}{i.isDemo && <span className="ml-2 text-[10px] text-amber-500">DEMO</span>}</div><div className="muted text-xs">{i.ticketNo && <span className="font-mono">{i.ticketNo} · </span>}{i.source === 'complaint' && <Badge text={i.channel === 'citizen_app' ? 'citizen report · unverified' : `complaint${i.channel ? ` · ${i.channel.replace('_', ' ')}` : ''}`} color="#6aa7e0" />} {i.citizenHazard && <Badge text="reporter says dangerous" color="#e5484d" />}{!!i.photos?.length && <button className="chip ml-1 px-2 py-0.5 text-[11px]" onClick={() => setViewing(i)}>{i.photos.length} photo{i.photos.length > 1 ? 's' : ''}</button>} {i.asset ? `${i.asset.assetId} · ${i.asset.name}` : 'Unlinked'} · {i.source}</div>{i.locationText && <div className="muted text-xs">Location given: {i.locationText}</div>}</td>
                <td className="text-xs">{canWrite ? <DeptCell i={i} onPick={(v) => assign.mutate({ id: i._id, departmentId: v || null })} /> : (i.department?.name ?? '—')}{i.routing === 'auto' && <div className="muted">auto-routed</div>}</td>
                <td className="text-xs">{canWrite ? <AssigneeSelect className="!h-8 !w-36 !py-0 text-xs" value={i.assignedTo?._id ?? ''} departmentId={i.department?._id} onChange={(v) => assign.mutate({ id: i._id, assignedToId: v || null })} /> : (i.assignedTo?.name ?? 'Unassigned')}</td>
                <td><Badge text={i.severity} color={SEV_COLORS[i.severity]} /></td><td><Badge text={i.status} /></td><td className="muted whitespace-nowrap pr-3 text-xs">{new Date(i.createdAt).toLocaleDateString()}</td>
                {canWrite && <td><select className="input !w-auto !py-1" aria-label={`Change status of ${i.title}`} value="" onChange={(e) => e.target.value && move.mutate({ id: i._id, status: e.target.value })}><option value="">Move to…</option>{NEXT[i.status].map((s) => <option key={s}>{s}</option>)}</select></td>}</tr>))}</tbody></table></div>)}
        {(move.error ?? assign.error) && <p role="alert" className="mt-3 text-sm text-red-500">{((move.error ?? assign.error) as Error).message}</p>}
        {data && <Pager page={page} limit={data.limit} total={data.total} onPage={setPage} />}
      </Panel>
      {viewing && <PhotoModal inc={viewing} onClose={() => setViewing(null)} />}
      {creating && <Create onClose={() => setCreating(false)} />}
    </div>
  );
}

function PhotoModal({ inc, onClose }: { inc: Inc; onClose: () => void }) {
  const [urls, setUrls] = useState<(string | null)[]>([]);
  useEffect(() => {
    let dead = false; const made: string[] = [];
    Promise.all((inc.photos ?? []).map((_, n) => apiBlobUrl(`/incidents/${inc._id}/photos/${n}`).then((u) => { made.push(u); return u; }).catch(() => null))).then((u) => { if (!dead) setUrls(u); });
    return () => { dead = true; made.forEach((u) => URL.revokeObjectURL(u)); };
  }, [inc]);
  return (
    <Modal title={`Photos from the reporter · ${inc.ticketNo ?? ''}`} onClose={onClose}>
      <p className="muted mb-3 text-xs">Sent by the public and not verified. They may contain faces or location details; do not share them outside the case.</p>
      <div className="grid gap-3 sm:grid-cols-2">{(inc.photos ?? []).map((_, n) => urls[n] ? <img key={n} src={urls[n]!} alt={`Reporter photo ${n + 1} for ${inc.title}`} className="max-h-72 w-full rounded-xl object-contain" /> : <div key={n} className="muted grid h-40 place-items-center rounded-xl text-xs chip">{urls.length ? 'Could not load' : 'Loading…'}</div>)}</div>
    </Modal>
  );
}

function DeptCell({ i, onPick }: { i: Inc; onPick: (v: string) => void }) {
  return <DepartmentSelect className="!h-8 !w-36 !py-0 text-xs" empty="Unrouted" value={i.department?._id ?? ''} onChange={onPick} />;
}

function Create({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const assets = useQuery({ queryKey: ['assets', 'picker'], queryFn: () => api<Paged<{ _id: string; assetId: string; name: string }>>('/assets?limit=100') });
  const [f, setF] = useState({ title: '', severity: 'medium', assetId: '', lat: '', lng: '', description: '', complaint: false, channel: 'phone', reporterName: '', reporterContact: '', departmentId: '', assignedToId: '' });
  const set = (k: string) => (e: React.ChangeEvent<any>) => setF({ ...f, [k]: e.target.value });
  const m = useMutation({
    mutationFn: () => api('/incidents', { method: 'POST', body: { title: f.title, severity: f.severity, description: f.description || undefined, assetId: f.assetId || undefined, coordinates: f.lat && f.lng ? [Number(f.lng), Number(f.lat)] : undefined, departmentId: f.departmentId || undefined, assignedToId: f.assignedToId || undefined, ...(f.complaint ? { source: 'complaint', channel: f.channel, reporterName: f.reporterName || undefined, reporterContact: f.reporterContact || undefined } : {}) } }),
    onSuccess: () => { ['incidents', 'dashboard', 'assets'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); onClose(); },
  });
  return (
    <Modal title="Log issue or complaint" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
        <div className="grid grid-cols-2 gap-2" role="group" aria-label="Type">{[[false, 'Staff or detected issue'], [true, 'Civic complaint']].map(([v, l]) => <button type="button" key={String(l)} aria-pressed={f.complaint === v} onClick={() => setF({ ...f, complaint: v as boolean })} className={`btn btn-ghost !h-9 text-xs ${f.complaint === v ? 'liquid' : ''}`}>{l as string}</button>)}</div>
        {f.complaint && <div className="space-y-3 rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}>
          <select className="input" aria-label="How it arrived" value={f.channel} onChange={set('channel')}>{[['phone', 'Phone call'], ['walk_in', 'Walk-in'], ['email', 'Email'], ['social', 'Social media'], ['citizen_app', 'Citizen app'], ['staff', 'Staff on behalf']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          <div className="grid grid-cols-2 gap-3"><input className="input" placeholder="Reporter name" aria-label="Reporter name" value={f.reporterName} onChange={set('reporterName')} /><input className="input" placeholder="Phone or email" aria-label="Reporter contact" value={f.reporterContact} onChange={set('reporterContact')} /></div>
          <p className="muted text-xs">Name or contact is required so an officer can follow up. Details are recorded as given and not verified.</p></div>}
        <input className="input" required minLength={3} placeholder="Title" aria-label="Title" value={f.title} onChange={set('title')} />
        <select className="input" aria-label="Severity" value={f.severity} onChange={set('severity')}>{Object.keys(SEV_COLORS).map((s) => <option key={s}>{s}</option>)}</select>
        <select className="input" aria-label="Linked asset" value={f.assetId} onChange={set('assetId')}><option value="">No linked asset (enter coordinates)</option>{assets.data?.items.map((a) => <option key={a._id} value={a._id}>{a.assetId} · {a.name}</option>)}</select>
        {!f.assetId && <div className="grid grid-cols-2 gap-3"><input className="input" required type="number" step="any" placeholder="Latitude" aria-label="Latitude" value={f.lat} onChange={set('lat')} /><input className="input" required type="number" step="any" placeholder="Longitude" aria-label="Longitude" value={f.lng} onChange={set('lng')} /></div>}
        <div className="grid grid-cols-2 gap-3"><DepartmentSelect value={f.departmentId} onChange={(v) => setF({ ...f, departmentId: v, assignedToId: '' })} /><AssigneeSelect value={f.assignedToId} departmentId={f.departmentId || undefined} onChange={(v) => setF({ ...f, assignedToId: v })} /></div>
        <textarea className="input" rows={3} placeholder="Description" aria-label="Description" value={f.description} onChange={set('description')} />
        {m.error && <p role="alert" className="text-sm text-red-500">{(m.error as Error).message}</p>}
        <button className="btn w-full" disabled={m.isPending}>{m.isPending ? 'Saving…' : 'Report'}</button>
      </form>
    </Modal>
  );
}
