import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { hasPerm, useAuth } from '../../store/auth';
import { Badge, Panel } from '../../components/ui';

export type Draft = [number, number][];
export type Zone = { type: 'Feature'; geometry: GeoJSON.Polygon; properties: { id: string; name: string; kind: string; active: boolean; minSeverity?: string; triggers: string[]; counts?: { assets: number; highRiskAssets: number; openIncidents: number; entries30d: number } } };
export const ZONE_KIND: Record<string, string> = { watch: 'Watch area', restricted: 'Restricted zone', inspection_zone: 'Inspection zone' };

/** Zones fire when something is RECORDED inside them (an incident, an asset, a GPS visit). Nothing tracks people or vehicles. */
export default function ZonesPanel({ draft, setDraft, drawing, setDrawing, onFocus }: { draft: Draft; setDraft: (d: Draft) => void; drawing: boolean; setDrawing: (b: boolean) => void; onFocus: (z: Zone) => void }) {
  const me = useAuth((s) => s.user); const canEdit = hasPerm(me, 'assets:write'); const qc = useQueryClient();
  const q = useQuery({ queryKey: ['zones'], queryFn: () => api<{ features: Zone[] }>('/geofences?all=true&counts=true') });
  const [name, setName] = useState(''); const [kind, setKind] = useState('watch'); const [minSev, setMinSev] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: ['zones'] });
  const save = useMutation({
    mutationFn: () => api('/geofences', { method: 'POST', body: { name, kind, minSeverity: minSev || undefined, coordinates: draft } }),
    onSuccess: () => { setName(''); setDraft([]); setDrawing(false); refresh(); },
  });
  const toggle = useMutation({ mutationFn: (z: Zone) => api(`/geofences/${z.properties.id}`, { method: 'PATCH', body: { active: !z.properties.active } }), onSuccess: refresh });
  const del = useMutation({ mutationFn: (z: Zone) => api(`/geofences/${z.properties.id}`, { method: 'DELETE' }), onSuccess: refresh });
  const zones = q.data?.features ?? [];
  return (
    <Panel title="Geofences">
      <p className="muted mb-2 text-xs">A zone raises an alert when an incident, asset or GPS inspection visit is <b>recorded</b> inside it. People and vehicles are not tracked.</p>
      {zones.length === 0 && !drawing && <p className="muted text-sm">No zones yet.{canEdit ? ' Draw one to get alerts for a neighbourhood or a restricted site.' : ''}</p>}
      <ul className="space-y-2 text-sm">{zones.map((z) => { const p = z.properties; return (
        <li key={p.id} className="rounded-lg border p-2" style={{ borderColor: 'var(--border)', opacity: p.active ? 1 : 0.6 }}>
          <div className="flex items-center justify-between gap-2"><button className="truncate text-left font-medium underline-offset-2 hover:underline" onClick={() => onFocus(z)}>{p.name}</button><Badge text={p.active ? ZONE_KIND[p.kind] ?? p.kind : 'paused'} /></div>
          {p.counts && <div className="muted mt-1 text-xs">{p.counts.assets} assets ({p.counts.highRiskAssets} high-risk) · {p.counts.openIncidents} open incidents · {p.counts.entries30d} alerts in 30 d</div>}
          {canEdit && <div className="mt-1.5 flex gap-3 text-xs"><button className="muted hover:underline" onClick={() => toggle.mutate(z)}>{p.active ? 'Pause' : 'Resume'}</button><button className="text-red-500 hover:underline" onClick={() => { if (confirm(`Delete zone "${p.name}"? Its alert history is kept for 90 days.`)) del.mutate(z); }}>Delete</button></div>}
        </li>); })}</ul>
      {canEdit && !drawing && <button className="btn btn-ghost mt-3 !h-8 w-full text-xs" onClick={() => { setDraft([]); setDrawing(true); }}>Draw a new zone</button>}
      {drawing && (
        <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <p className="text-xs" role="status">Click the map to place corners. <b>{draft.length}</b> placed{draft.length < 3 ? ' (at least 3)' : ''}.</p>
          <input className="input" required minLength={2} maxLength={80} placeholder="Zone name" aria-label="Zone name" value={name} onChange={(e) => setName(e.target.value)} />
          <div className="grid grid-cols-2 gap-2">
            <select className="input" aria-label="Zone type" value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(ZONE_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            <select className="input" aria-label="Minimum incident severity" value={minSev} onChange={(e) => setMinSev(e.target.value)}><option value="">Any severity</option>{['medium', 'high', 'critical'].map((s) => <option key={s} value={s}>{s} and above</option>)}</select>
          </div>
          <div className="flex gap-2"><button className="btn !h-8 flex-1 text-xs" disabled={draft.length < 3 || save.isPending}>Save zone</button>
            <button type="button" className="btn btn-ghost !h-8 text-xs" disabled={!draft.length} onClick={() => setDraft(draft.slice(0, -1))}>Undo</button>
            <button type="button" className="btn btn-ghost !h-8 text-xs" onClick={() => { setDraft([]); setDrawing(false); }}>Cancel</button></div>
          {save.error && <p role="alert" className="text-xs text-red-500">{(save.error as Error).message}</p>}
        </form>)}
    </Panel>
  );
}
