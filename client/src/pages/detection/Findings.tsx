import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, X } from 'lucide-react';
import { api } from '../../lib/api';
import { hasPerm, useAuth } from '../../store/auth';
import { Badge } from '../../components/ui';
import { SEV_COLORS, label } from '../../lib/constants';
import { SEV_RANK, type Det, type Rec } from './types';

const REVIEW_COLOR = { confirmed: '#3cb179', rejected: '#e5484d', pending: '#8b999d' } as const;

export function Findings({ rec, items, keyPrefix, activeKey, onActive, frameNote }: { rec: Rec; items: { det: Det; index: number }[]; keyPrefix: string; activeKey: string | null; onActive: (k: string | null) => void; frameNote?: string }) {
  const me = useAuth((s) => s.user); const qc = useQueryClient();
  const canWrite = hasPerm(me, 'incidents:write'); const isImage = rec.kind === 'image';
  const refresh = () => ['detection', 'detections', 'det-stats', 'dashboard', 'incidents'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  const review = useMutation({ mutationFn: (v: { index: number; status: string }) => api(`/detections/${rec._id}/review`, { method: 'POST', body: { reviews: [v] } }), onSuccess: refresh });
  const [loc, setLoc] = useState({ lat: '', lng: '' });
  const mk = useMutation({ mutationFn: () => api(`/detections/${rec._id}/create-incident`, { method: 'POST', body: loc.lat && loc.lng ? { latitude: Number(loc.lat), longitude: Number(loc.lng) } : {} }), onSuccess: refresh });
  const nav = useNavigate(); const canAgents = hasPerm(me, 'agents:run');
  const wf = useMutation({ mutationFn: () => api<{ _id: string }>('/agents/investigations/from-detection', { method: 'POST', body: { detectionId: rec._id } }), onSuccess: (r) => nav(`/agents?run=${r._id}`) });
  const sorted = [...items].sort((a, b) => b.det.confidence - a.det.confidence);
  const sevCounts = Object.keys(SEV_RANK).map((s) => ({ s, n: items.filter((x) => x.det.severity === s).length }));
  const total = items.length || 1;

  return (
    <div className="flex min-h-0 flex-1 flex-col text-sm">
      <div className="border-b px-4 py-3">
        <div className="flex items-baseline justify-between"><h3 className="text-[15px] font-semibold">Findings</h3><span className="tnum text-[var(--muted)]">{items.length} shown</span></div>
        <div className="mt-2.5 flex h-1.5 overflow-hidden rounded-full" style={{ background: 'var(--border-strong)' }} aria-hidden>
          {sevCounts.map((c) => <span key={c.s} style={{ width: `${(c.n / total) * 100}%`, background: SEV_COLORS[c.s] }} />)}</div>
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--muted)]">
          {sevCounts.map((c) => <span key={c.s} className="inline-flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: SEV_COLORS[c.s] }} />{c.s} <b className="tnum text-[var(--text)]">{c.n}</b></span>)}</div>
        {frameNote && <p className="mt-2 text-xs text-[var(--muted)]">{frameNote}</p>}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {sorted.length === 0 ? <p className="muted px-2 py-6 text-center text-sm">{isImage ? 'Nothing at or above this confidence. This does not prove the surface is undamaged.' : 'No findings in the current frame.'}</p> : (
          <ul className="space-y-1">{sorted.map(({ det: x, index }) => { const k = `${keyPrefix}${index}`; const on = activeKey === k; const c = x.severity ? SEV_COLORS[x.severity] : 'var(--accent)';
            return (
              <li key={k} onMouseEnter={() => onActive(k)} onMouseLeave={() => onActive(null)} className="rounded-xl p-3 transition-colors" style={{ background: on ? 'color-mix(in srgb, var(--text) 7%, transparent)' : undefined, boxShadow: on ? `inset 2px 0 0 ${c}` : undefined }}>
                <button type="button" className="block w-full text-left" onFocus={() => onActive(k)} onBlur={() => onActive(null)}>
                  <div className="flex items-center justify-between gap-2"><span className="font-medium">{label(x.label)}</span><span className="tnum text-xs">{(x.confidence * 100).toFixed(0)}%</span></div>
                  <div className="mt-1.5 h-1 overflow-hidden rounded-full" style={{ background: 'var(--border-strong)' }} role="meter" aria-valuenow={Math.round(x.confidence * 100)} aria-valuemin={0} aria-valuemax={100} aria-label="Model confidence">
                    <div className="h-full rounded-full" style={{ width: `${x.confidence * 100}%`, background: 'var(--accent)' }} /></div>
                </button>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {x.damageGrade && <Badge text={`${x.damageGrade} damage`} color={SEV_COLORS[x.damageGrade === 'minor' ? 'low' : x.damageGrade === 'moderate' ? 'medium' : 'high']} />}
                  {x.severity ? <Badge text={`${x.severity} · heuristic`} color={SEV_COLORS[x.severity]} /> : <span className="text-xs text-[var(--muted)]">No severity for this class</span>}
                  {isImage && x.category !== 'traffic' && <Badge text={x.review} color={REVIEW_COLOR[x.review]} />}
                </div>
                {x.measure && <p className="mt-1.5 text-xs text-[var(--muted)]">{x.measure.width_mm !== undefined ? `Box ${x.measure.width_mm} × ${x.measure.height_mm} mm` : `Box ${Math.round(x.measure.width_px)} × ${Math.round(x.measure.height_px)} px`}{x.trackId ? ` · track ${x.trackId}` : ''}</p>}
                {x.measure && on && <p className="mt-1 text-xs text-[var(--muted)]">{x.measure.basis}. Not a depth or crack-width measurement.</p>}
                {x.severityBasis && on && <p className="mt-1.5 text-xs text-[var(--muted)]">{x.severityBasis}</p>}
                {isImage && canWrite && x.category !== 'traffic' && !rec.incident && (
                  <div className="mt-2 flex gap-1.5">
                    <button className="btn btn-ghost !h-8 !px-2.5 !text-xs" onClick={() => review.mutate({ index, status: 'confirmed' })} aria-pressed={x.review === 'confirmed'}><Check size={13} />Confirm</button>
                    <button className="btn btn-ghost !h-8 !px-2.5 !text-xs" onClick={() => review.mutate({ index, status: 'rejected' })} aria-pressed={x.review === 'rejected'}><X size={13} />Reject</button>
                  </div>)}
              </li>); })}</ul>)}
      </div>

      <div className="space-y-3 border-t px-4 py-3">
        {items.some((x) => x.det.severity) && <p className="text-xs leading-relaxed text-[var(--muted)]">Severity is an uncalibrated heuristic from box size and confidence. A human inspector must assess real severity.</p>}
        {isImage && canWrite && !rec.incident && rec.detections.some((x) => x.review === 'confirmed' && x.category !== 'traffic') && (
          <div className="space-y-2">
            {!rec.gps && !rec.asset && <div className="space-y-2"><p className="text-xs text-amber-500">No GPS or linked asset on this media. Enter a location to create an incident.</p>
              <div className="grid grid-cols-2 gap-2"><input className="input" type="number" step="any" placeholder="Latitude" aria-label="Incident latitude" value={loc.lat} onChange={(e) => setLoc({ ...loc, lat: e.target.value })} /><input className="input" type="number" step="any" placeholder="Longitude" aria-label="Incident longitude" value={loc.lng} onChange={(e) => setLoc({ ...loc, lng: e.target.value })} /></div></div>}
            <button className="btn w-full" onClick={() => mk.mutate()} disabled={mk.isPending || (!rec.gps && !rec.asset && !(loc.lat && loc.lng))}>Create incident from confirmed</button></div>)}
        {isImage && canAgents && rec.status === 'completed' && (<div className="space-y-1"><button className="btn btn-ghost w-full" disabled={wf.isPending} onClick={() => wf.mutate()}>{wf.isPending ? 'Starting agents…' : 'Run agent workflow on this photo'}</button>
          <p className="text-xs text-[var(--muted)]">Agents assess the linked (or nearest) asset and only propose actions. A person approves each one.</p></div>)}
        {rec.incident && <p className="text-sm text-[#3cb179]">An incident was created from this analysis.</p>}
        {(review.error || mk.error || wf.error) && <p role="alert" className="text-sm text-[#e5484d]">{((review.error ?? mk.error ?? wf.error) as Error).message}</p>}
      </div>
    </div>
  );
}
