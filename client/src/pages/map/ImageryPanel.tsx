import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiForm } from '../../lib/api';
import { hasPerm, useAuth } from '../../store/auth';
import { Badge, Panel } from '../../components/ui';

export type Imagery = { _id: string; name: string; kind: 'drone_overlay' | 'tile_source'; source?: string; attribution?: string; capturedAt?: string; notes?: string; tileUrl?: string; minZoom?: number; maxZoom?: number; corners?: number[]; hasFile: boolean };
export type ImageryState = { base: string | null; overlays: Record<string, number> };

/** No satellite provider is bundled: licences and keys belong to the operator. Drone overlays are placed only by corner coordinates a person supplies. */
export default function ImageryPanel({ value, onChange, pickCorners, setPickCorners, corners, setCorners }: {
  value: ImageryState; onChange: (v: ImageryState) => void; pickCorners: boolean; setPickCorners: (b: boolean) => void; corners: [number, number][]; setCorners: (c: [number, number][]) => void;
}) {
  const me = useAuth((s) => s.user); const canEdit = hasPerm(me, 'assets:write'); const qc = useQueryClient();
  const q = useQuery({ queryKey: ['imagery'], queryFn: () => api<{ items: Imagery[]; note: string }>('/imagery') });
  const items = q.data?.items ?? []; const tiles = items.filter((i) => i.kind === 'tile_source'); const overlays = items.filter((i) => i.kind === 'drone_overlay');
  const [open, setOpen] = useState<'tile' | 'overlay' | null>(null);
  const [f, setF] = useState({ name: '', attribution: '', tileUrl: '', capturedAt: '', notes: '' }); const [file, setFile] = useState<File | null>(null);
  const done = () => { setOpen(null); setPickCorners(false); setCorners([]); setF({ name: '', attribution: '', tileUrl: '', capturedAt: '', notes: '' }); setFile(null); qc.invalidateQueries({ queryKey: ['imagery'] }); };
  const addTile = useMutation({ mutationFn: () => api('/imagery/tile-source', { method: 'POST', body: { name: f.name, attribution: f.attribution, tileUrl: f.tileUrl, notes: f.notes || undefined } }), onSuccess: done });
  const addOverlay = useMutation({
    mutationFn: () => { const fd = new FormData(); fd.set('name', f.name); fd.set('corners', JSON.stringify(corners)); if (f.attribution) fd.set('attribution', f.attribution); if (f.capturedAt) fd.set('capturedAt', new Date(f.capturedAt).toISOString()); if (f.notes) fd.set('notes', f.notes); fd.set('file', file!); return apiForm('/imagery/overlay', fd); },
    onSuccess: done,
  });
  const del = useMutation({ mutationFn: (i: Imagery) => api(`/imagery/${i._id}`, { method: 'DELETE' }), onSuccess: (_d, i) => { const o = { ...value.overlays }; delete o[i._id]; onChange({ base: value.base === i._id ? null : value.base, overlays: o }); qc.invalidateQueries({ queryKey: ['imagery'] }); } });
  const err = (addTile.error || addOverlay.error || del.error) as Error | null;
  return (
    <Panel title="Imagery">
      <div className="space-y-3 text-sm">
        <div><div className="muted mb-1 text-xs">Basemap</div>
          <select className="input" aria-label="Basemap" value={value.base ?? ''} onChange={(e) => onChange({ ...value, base: e.target.value || null })}>
            <option value="">OpenStreetMap (default)</option>{tiles.map((t) => <option key={t._id} value={t._id}>{t.name}</option>)}</select>
          {value.base && <div className="muted mt-1 text-xs">{tiles.find((t) => t._id === value.base)?.attribution}</div>}</div>
        <div><div className="muted mb-1 text-xs">Drone overlays</div>
          {overlays.length === 0 ? <p className="muted text-xs">None uploaded.</p> : <ul className="space-y-2">{overlays.map((o) => { const op = value.overlays[o._id]; return (
            <li key={o._id}><label className="flex items-center gap-2"><input type="checkbox" checked={op !== undefined} onChange={() => { const n = { ...value.overlays }; if (op === undefined) n[o._id] = 0.8; else delete n[o._id]; onChange({ ...value, overlays: n }); }} /><span className="truncate">{o.name}</span>
              {canEdit && <button type="button" className="ml-auto text-xs text-red-500 hover:underline" onClick={() => { if (confirm(`Delete overlay "${o.name}"?`)) del.mutate(o); }}>Delete</button>}</label>
              {o.capturedAt && <div className="muted ml-6 text-xs">Captured {new Date(o.capturedAt).toLocaleDateString()}{o.attribution ? ` · ${o.attribution}` : ''}</div>}
              {op !== undefined && <input type="range" min={0.1} max={1} step={0.05} value={op} aria-label={`Opacity of ${o.name}`} className="ml-6 w-[calc(100%-1.5rem)]" onChange={(e) => onChange({ ...value, overlays: { ...value.overlays, [o._id]: Number(e.target.value) } })} />}</li>); })}</ul>}</div>
        {canEdit && !open && <div className="flex gap-2"><button className="btn btn-ghost !h-8 flex-1 text-xs" onClick={() => setOpen('tile')}>Add tile source</button><button className="btn btn-ghost !h-8 flex-1 text-xs" onClick={() => { setOpen('overlay'); setPickCorners(true); setCorners([]); }}>Add drone overlay</button></div>}
        {open === 'tile' && (
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); addTile.mutate(); }}>
            <input className="input" required minLength={2} placeholder="Name, e.g. City survey 2026" aria-label="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
            <input className="input" required placeholder="https://…/{z}/{x}/{y}.png" aria-label="Tile URL" value={f.tileUrl} onChange={(e) => setF({ ...f, tileUrl: e.target.value })} />
            <input className="input" required placeholder="Attribution (required by most providers)" aria-label="Attribution" value={f.attribution} onChange={(e) => setF({ ...f, attribution: e.target.value })} />
            <p className="muted text-xs">The URL must be https, contain {'{z}/{x}/{y}'} and no credentials. It is shown to every map user, so use a source you are licensed to share.</p>
            <div className="flex gap-2"><button className="btn !h-8 flex-1 text-xs" disabled={addTile.isPending}>Save source</button><button type="button" className="btn btn-ghost !h-8 text-xs" onClick={done}>Cancel</button></div></form>)}
        {open === 'overlay' && (
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); addOverlay.mutate(); }}>
            <p className="text-xs" role="status">Click the map for the image's corners in order: <b>top-left, top-right, bottom-right, bottom-left</b>. {corners.length}/4 placed. Nothing is georeferenced automatically.</p>
            <input className="input" required minLength={2} placeholder="Name, e.g. Bridge flight 12 Nov" aria-label="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
            <input className="input" type="file" required accept="image/png,image/jpeg,image/webp" aria-label="Orthophoto image" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <div className="grid grid-cols-2 gap-2"><input className="input" type="date" aria-label="Captured on" value={f.capturedAt} onChange={(e) => setF({ ...f, capturedAt: e.target.value })} /><input className="input" placeholder="Attribution / operator" aria-label="Attribution" value={f.attribution} onChange={(e) => setF({ ...f, attribution: e.target.value })} /></div>
            <div className="flex gap-2"><button className="btn !h-8 flex-1 text-xs" disabled={corners.length !== 4 || !file || addOverlay.isPending}>Upload overlay</button><button type="button" className="btn btn-ghost !h-8 text-xs" disabled={!corners.length} onClick={() => setCorners(corners.slice(0, -1))}>Undo</button><button type="button" className="btn btn-ghost !h-8 text-xs" onClick={done}>Cancel</button></div></form>)}
        {err && <p role="alert" className="text-xs text-red-500">{err.message}</p>}
        <p className="muted text-xs"><Badge text="no bundled provider" /> {q.data?.note}</p>
      </div>
    </Panel>
  );
}
