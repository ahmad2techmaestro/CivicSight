import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { hasPerm, useAuth } from '../store/auth';
import { Badge } from './ui';

type Fix = { lng: number; lat: number; accuracyM: number };
type Visit = { _id: string; status: 'on_site' | 'off_site' | 'low_accuracy'; distanceM: number; accuracyM?: number; createdAt: string; inspector?: { name: string } };
const VISIT: Record<string, [string, string]> = { on_site: ['Within 100 m of the recorded location', '#10b981'], off_site: ['Far from the recorded location', '#f59e0b'], low_accuracy: ['GPS too imprecise to judge', '#64748b'] };

/** GPS visits are reported by the person's own device. They help catch wrong coordinates; they are not proof that anyone was there. */
export function FieldPanel({ asset }: { asset: any }) {
  const me = useAuth((s) => s.user); const qc = useQueryClient(); const id = asset._id ?? asset.id;
  const [fix, setFix] = useState<Fix | null>(null); const [geoErr, setGeoErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState(''); const [msg, setMsg] = useState<string | null>(null);
  const visits = useQuery({ queryKey: ['visits', id], queryFn: () => api<{ items: Visit[] }>(`/field/visits?assetId=${id}&limit=5`) });
  const done = () => ['asset', 'assets', 'visits', 'twin', 'map-road-assets'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  const locate = () => {
    setGeoErr(null); setMsg(null);
    if (!navigator.geolocation) { setGeoErr('This browser cannot read a location.'); return; }
    setBusy(true);
    navigator.geolocation.getCurrentPosition((p) => { setBusy(false); setFix({ lng: p.coords.longitude, lat: p.coords.latitude, accuracyM: p.coords.accuracy }); },
      (e) => { setBusy(false); setGeoErr(e.code === 1 ? 'Location permission was denied. Allow it in the browser to record a visit.' : 'Could not get a location fix. Try again outdoors.'); }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  };
  const record = useMutation({ mutationFn: () => api<{ message: string }>('/field/visits', { method: 'POST', body: { assetId: id, lng: fix!.lng, lat: fix!.lat, accuracyM: fix!.accuracyM } }), onSuccess: (r) => { setMsg(r.message); done(); } });
  const move = useMutation({ mutationFn: () => api<{ movedM: number }>('/field/relocate', { method: 'POST', body: { assetId: id, lng: fix!.lng, lat: fix!.lat, reason } }), onSuccess: (r) => { setMsg(`Location updated (moved ${Math.round(r.movedM)} m). The change is in the history below.`); setReason(''); setFix(null); done(); } });
  const critical = useMutation({ mutationFn: () => api(`/assets/${id}`, { method: 'PATCH', body: { critical: !asset.critical } }), onSuccess: done });
  const hist = (asset.locationHistory ?? []) as { from: number[]; to: number[]; at: string; reason: string }[];
  const c = asset.location?.coordinates as number[] | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2"><h4 className="font-semibold">Location &amp; GPS inspection</h4>
        {hasPerm(me, 'assets:write') && <button className="text-xs underline-offset-2 hover:underline" aria-pressed={!!asset.critical} onClick={() => critical.mutate()}>{asset.critical ? 'Critical asset ✓ (unmark)' : 'Mark as critical'}</button>}</div>
      <div className="muted text-xs">Recorded at {c ? `${c[1].toFixed(5)}, ${c[0].toFixed(5)}` : 'no coordinates'}{asset.critical ? ' · marked critical by an operator' : ''}</div>
      {hasPerm(me, 'inspections:write') && (<>
        <button className="btn btn-ghost !h-8 text-xs" onClick={locate} disabled={busy}>{busy ? 'Reading GPS…' : fix ? 'Read GPS again' : 'Use my GPS'}</button>
        {fix && <div className="rounded-lg border p-2 text-xs" style={{ borderColor: 'var(--border)' }}>
          <div className="tnum">{fix.lat.toFixed(5)}, {fix.lng.toFixed(5)} · accuracy ±{Math.round(fix.accuracyM)} m</div>
          <div className="mt-2 flex flex-wrap gap-2"><button className="btn !h-8 text-xs" disabled={record.isPending} onClick={() => record.mutate()}>Record visit</button></div>
          {hasPerm(me, 'assets:write') && <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); move.mutate(); }}><input className="input" required minLength={5} placeholder="Why is the recorded location wrong?" aria-label="Reason for moving the asset" value={reason} onChange={(e) => setReason(e.target.value)} /><button className="btn btn-ghost !h-8 shrink-0 text-xs" disabled={move.isPending}>Move asset here</button></form>}
        </div>}
        {geoErr && <p role="alert" className="text-xs text-amber-500">{geoErr}</p>}
        {(record.error || move.error) && <p role="alert" className="text-xs text-red-500">{((record.error || move.error) as Error).message}</p>}
        {msg && <p role="status" className="text-xs">{msg}</p>}</>)}
      {(visits.data?.items.length ?? 0) > 0 && <ul className="space-y-1 text-xs">{visits.data!.items.map((v) => <li key={v._id} className="flex flex-wrap items-center gap-2"><Badge text={VISIT[v.status][0]} color={VISIT[v.status][1]} /><span className="muted">{Math.round(v.distanceM)} m away · {v.inspector?.name ?? 'inspector'} · {new Date(v.createdAt).toLocaleString()}</span></li>)}</ul>}
      {hist.length > 0 && <div><div className="muted text-xs">Location history</div><ul className="mt-1 space-y-1 text-xs">{hist.slice(-4).reverse().map((h, i) => <li key={i} className="muted">{new Date(h.at).toLocaleDateString()} · {h.reason}</li>)}</ul></div>}
    </div>
  );
}
