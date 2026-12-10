import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Camera as CamIcon, Trash2, Video, VideoOff } from 'lucide-react';
import { api, apiForm } from '../../lib/api';
import { hasPerm, useAuth } from '../../store/auth';
import { Badge, Panel } from '../../components/ui';
import { SEV_COLORS, label } from '../../lib/constants';
import type { Rec } from '../detection/types';

type Cam = { _id: string; name: string; streamUrl?: string; streamType: 'image' | 'video'; asset?: { assetId: string; name: string } };
const DEVICE = 'device';

export default function Cameras() {
  const me = useAuth((s) => s.user); const qc = useQueryClient(); const canRun = hasPerm(me, 'detections:run'); const canAdmin = hasPerm(me, 'assets:write');
  const cams = useQuery({ queryKey: ['cameras'], queryFn: () => api<{ items: Cam[] }>('/ops/cameras') });
  const [sel, setSel] = useState(DEVICE); const [adding, setAdding] = useState(false); const [nf, setNf] = useState({ name: '', streamUrl: '', streamType: 'image' });
  const add = useMutation({ mutationFn: () => api('/ops/cameras', { method: 'POST', body: { name: nf.name, streamUrl: nf.streamUrl || undefined, streamType: nf.streamType } }), onSuccess: () => { setAdding(false); setNf({ name: '', streamUrl: '', streamType: 'image' }); qc.invalidateQueries({ queryKey: ['cameras'] }); } });
  const del = useMutation({ mutationFn: (id: string) => api(`/ops/cameras/${id}`, { method: 'DELETE' }), onSuccess: () => { setSel(DEVICE); qc.invalidateQueries({ queryKey: ['cameras'] }); } });
  const cam = cams.data?.items.find((c) => c._id === sel);

  return (
    <Panel title="Camera view" action={<select className="input !h-8 !w-auto text-xs" aria-label="Select camera" value={sel} onChange={(e) => setSel(e.target.value)}><option value={DEVICE}>This device's camera</option>{cams.data?.items.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}</select>}>
      {sel === DEVICE ? <DeviceCamera canRun={canRun} /> : cam ? (
        <div className="space-y-2">
          {cam.streamUrl ? (cam.streamType === 'video' ? <video src={cam.streamUrl} controls muted autoPlay playsInline className="w-full rounded-lg bg-black" /> : <img src={cam.streamUrl} alt={`Live view from ${cam.name}`} className="w-full rounded-lg bg-black" />) : <p className="muted text-sm">This camera has no stream URL.</p>}
          <div className="flex items-center justify-between text-xs"><span className="muted">{cam.name}{cam.asset ? ` · ${cam.asset.assetId}` : ''}. Shown straight from its https URL; CivicSight does not record or analyse external streams. Use "This device's camera" for live detection.</span>
            {canAdmin && <button className="btn btn-ghost !h-7 !px-2" aria-label={`Remove ${cam.name}`} onClick={() => del.mutate(cam._id)}><Trash2 size={13} /></button>}</div></div>) : null}
      {cams.data?.items.length === 0 && <p className="muted mt-2 text-xs">No cameras registered yet.</p>}
      {canAdmin && (adding ? (
        <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
          <input className="input" required minLength={2} placeholder="Camera name" aria-label="Camera name" value={nf.name} onChange={(e) => setNf({ ...nf, name: e.target.value })} />
          <input className="input" type="url" pattern="https://.*" placeholder="https:// stream or snapshot URL (optional)" aria-label="Stream URL" value={nf.streamUrl} onChange={(e) => setNf({ ...nf, streamUrl: e.target.value })} />
          <select className="input" aria-label="Stream type" value={nf.streamType} onChange={(e) => setNf({ ...nf, streamType: e.target.value })}><option value="image">Image / MJPEG</option><option value="video">Video file / stream</option></select>
          {add.error && <p role="alert" className="text-xs text-red-500">{(add.error as Error).message}</p>}
          <div className="flex gap-2"><button className="btn flex-1" disabled={add.isPending}>Register</button><button type="button" className="btn btn-ghost" onClick={() => setAdding(false)}>Cancel</button></div></form>
      ) : <button className="btn btn-ghost mt-3 w-full !h-8 text-xs" onClick={() => setAdding(true)}><CamIcon size={14} />Register camera</button>)}
    </Panel>
  );
}

function DeviceCamera({ canRun }: { canRun: boolean }) {
  const qc = useQueryClient(); const v = useRef<HTMLVideoElement>(null); const stream = useRef<MediaStream | null>(null); const busy = useRef(false);
  const [on, setOn] = useState(false); const [auto, setAuto] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [last, setLast] = useState<Rec | null>(null); const [n, setN] = useState(0);
  const stop = () => { stream.current?.getTracks().forEach((t) => t.stop()); stream.current = null; setOn(false); setAuto(false); };
  useEffect(() => stop, []);
  const start = async () => {
    setErr(null);
    try { const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 } }, audio: false }); stream.current = s; if (v.current) v.current.srcObject = s; setOn(true); }
    catch (e) { setErr(/denied|NotAllowed/i.test(String(e)) ? 'Camera permission was denied. Allow camera access in the browser and try again.' : 'No camera is available on this device or browser.'); }
  };
  const grab = async () => {
    const el = v.current; if (!el || !el.videoWidth || busy.current) return; busy.current = true; setErr(null);
    try {
      const c = document.createElement('canvas'); c.width = el.videoWidth; c.height = el.videoHeight; c.getContext('2d')!.drawImage(el, 0, 0);
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.85)); if (!blob) throw new Error('Could not capture a frame');
      const f = new FormData(); f.append('file', new File([blob], `webcam-${Date.now()}.jpg`, { type: 'image/jpeg' }));
      const r = await apiForm<{ detection: Rec }>('/detections', f); setLast(r.detection); setN((x) => x + 1);
      ['detections', 'det-stats', 'live-recent', 'review-queue'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    } catch (e) { setErr((e as Error).message); setAuto(false); } finally { busy.current = false; }
  };
  useEffect(() => { if (!auto) return; const t = setInterval(grab, 6000); return () => clearInterval(t); }, [auto]);
  const boxes = (last?.detections ?? []).filter((d) => d.category !== 'traffic' || true);
  return (
    <div className="space-y-2">
      <div className="relative overflow-hidden rounded-lg bg-black" style={{ aspectRatio: '16/10' }}>
        <video ref={v} muted playsInline autoPlay className="h-full w-full object-contain" />
        {!on && <div className="absolute inset-0 grid place-items-center p-4 text-center text-xs text-white/70">Camera is off. Nothing is captured until you start it.</div>}
        {on && <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>{boxes.map((d, i) => { const [x1, y1, x2, y2] = d.bboxNorm; const col = d.severity ? SEV_COLORS[d.severity] : '#4fc4ae';
          return <g key={i}><rect x={x1 * 100} y={y1 * 100} width={(x2 - x1) * 100} height={(y2 - y1) * 100} fill="none" stroke={col} strokeWidth="1.2" vectorEffect="non-scaling-stroke" /></g>; })}</svg>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {!on ? <button className="btn !h-8 text-xs" onClick={start}><Video size={14} />Start camera</button> : <button className="btn btn-ghost !h-8 text-xs" onClick={stop}><VideoOff size={14} />Stop</button>}
        {on && canRun && <><button className="btn !h-8 text-xs" onClick={grab}>Analyse this frame</button>
          <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />Every 6 s</label></>}
        {on && !canRun && <span className="muted text-xs">Your role can view the camera but not run analyses.</span>}
      </div>
      {last && <div className="text-xs"><b>{last.detections.length}</b> detection(s) in the latest frame · {n} frame(s) analysed this session · {[...new Set(last.detections.map((d) => label(d.label)))].join(', ') || 'nothing found'}</div>}
      <p className="muted text-xs">Frames are sent to the vision service one at a time (not a continuous stream) and each is saved as an analysis and appears in the Review Queue. This is sampled detection, not real-time tracking.</p>
      {err && <p role="alert" className="text-xs text-red-500">{err}</p>}
      <Badge text={on ? 'camera on' : 'camera off'} color={on ? '#10b981' : '#64748b'} />
    </div>
  );
}
