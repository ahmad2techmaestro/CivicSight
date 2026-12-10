import { useRef, useState } from 'react';
import { Film, ImageIcon, UploadCloud, X, ScanSearch, CircleAlert } from 'lucide-react';
import type { Paged } from '../../lib/api';
import type { ModelInfo, ModelsResp } from './types';

export const MAX_IMAGE = 15 * 1024 * 1024, MAX_VIDEO = 200 * 1024 * 1024;
const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm'];
export function validateFile(f: File): string | null {
  if (!TYPES.includes(f.type)) return 'Unsupported file. Use JPEG, PNG or WebP images, or MP4/WebM video.';
  if (f.type.startsWith('image/') && f.size > MAX_IMAGE) return 'Images must be 15 MB or smaller.';
  if (f.size > MAX_VIDEO) return 'Videos must be 200 MB or smaller.';
  return null;
}
const size = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

type Props = {
  disabled: boolean; file: File | null; onFile: (f: File | null) => void; onFiles: (f: File[]) => void; queued: File[]; batch: { name: string; state: 'waiting' | 'running' | 'done' | 'failed'; error?: string }[]; models?: ModelsResp; modelsLoading: boolean; modelId: string | null; onModel: (id: string) => void;
  minConf: number; onMinConf: (v: number) => void; assets?: Paged<{ _id: string; assetId: string; name: string }>; assetId: string; onAsset: (v: string) => void;
  mmPerPixel: string; onMmPerPixel: (v: string) => void; lat: string; lng: string; onLat: (v: string) => void; onLng: (v: string) => void; running: boolean; onRun: () => void; error?: string | null; canRun: boolean;
};

export default function InputPanel(p: Props) {
  const [over, setOver] = useState(false); const [fileErr, setFileErr] = useState<string | null>(null); const input = useRef<HTMLInputElement>(null);
  const pick = (list: FileList | File[] | null | undefined) => {
    const fs = Array.from(list ?? []); if (!fs.length) return;
    const bad = fs.map(validateFile).find(Boolean) ?? null; if (bad) { setFileErr(bad); return; }
    if (fs.some((f) => f.type.startsWith('video/')) && fs.length > 1) { setFileErr('Analyse a video on its own, or select up to 10 images.'); return; }
    if (fs.length > 10) { setFileErr('Batch limit is 10 images at a time.'); return; }
    setFileErr(null); p.onFiles(fs);
  };
  const sel = p.models?.models.find((m) => m.id === p.modelId);
  const anyReady = !!p.models?.models.some((m) => m.ready);
  const isVideo = p.file?.type.startsWith('video/');

  return (
    <div className="flex min-h-0 flex-col gap-5 overflow-y-auto p-4">
      <section aria-labelledby="in-h">
        <h3 id="in-h" className="mb-2.5 text-[15px] font-semibold">Media</h3>
        {p.file ? (
          <div className="flex items-center gap-3 rounded-xl p-3" style={{ boxShadow: 'inset 0 0 0 1px var(--border-strong)' }}>
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg" style={{ background: 'color-mix(in srgb, var(--accent) 16%, transparent)', color: 'var(--accent)' }}>{isVideo ? <Film size={18} /> : <ImageIcon size={18} />}</span>
            <div className="min-w-0 flex-1"><div className="truncate text-sm font-medium">{p.file.name}</div><div className="text-xs text-[var(--muted)]">{isVideo ? 'Video' : 'Image'} · {size(p.file.size)}{p.queued.length ? ` · +${p.queued.length} more in batch` : ''}</div></div>
            <button type="button" className="grid h-8 w-8 place-items-center rounded-lg text-[var(--muted)] hover:text-[var(--text)]" aria-label="Remove file" onClick={() => { p.onFile(null); setFileErr(null); if (input.current) input.current.value = ''; }}><X size={16} /></button>
          </div>
        ) : (
          <button type="button" disabled={p.disabled} data-over={over} className="dropzone flex w-full flex-col items-center gap-2 rounded-xl border border-dashed px-4 py-6 text-center transition-colors hover:border-[var(--accent)] disabled:opacity-50"
            style={{ borderColor: 'var(--border-strong)' }} onClick={() => input.current?.click()}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); pick(e.dataTransfer.files); }}>
            <UploadCloud size={22} className="text-[var(--accent)]" /><span className="text-sm font-medium">Drop images or a video</span><span className="text-xs text-[var(--muted)]">or click to browse. Up to 10 images per batch. JPEG, PNG, WebP · MP4, WebM</span>
          </button>)}
        <input ref={input} type="file" multiple hidden accept={TYPES.join(',')} aria-label="Choose image or video" onChange={(e) => pick(e.target.files)} />
        {p.batch.length > 0 && (
          <ul className="mt-3 space-y-1 text-xs" aria-label="Batch progress">{p.batch.map((b, i) => (
            <li key={i} className="flex items-center gap-2"><i className="h-2 w-2 shrink-0 rounded-full" style={{ background: b.state === 'done' ? '#3cb179' : b.state === 'failed' ? '#e5484d' : b.state === 'running' ? 'var(--accent)' : 'var(--border-strong)' }} />
              <span className="min-w-0 flex-1 truncate">{b.name}</span><span className="muted">{b.state === 'failed' ? (b.error ?? 'failed') : b.state === 'done' ? 'Detected' : b.state}</span></li>))}</ul>)}
        {fileErr && <p role="alert" className="mt-2 flex items-center gap-1.5 text-xs text-[#e5484d]"><CircleAlert size={13} />{fileErr}</p>}
        {isVideo && <p className="mt-2 text-xs text-[var(--muted)]">Frames are sampled and analysed independently. Counts are per frame, not unique objects.</p>}
      </section>

      <section aria-labelledby="mdl-h">
        <h3 id="mdl-h" className="mb-2.5 text-[15px] font-semibold">Detection model</h3>
        {p.modelsLoading ? <div className="h-16 animate-pulse rounded-xl" style={{ background: 'var(--border)' }} /> : !p.models?.configured || p.models.models.length === 0 ? (
          <p className="rounded-xl p-3 text-sm" style={{ boxShadow: 'inset 0 0 0 1px rgba(229,161,58,.45)' }}>{p.models?.message ?? 'No models are configured.'} <span className="text-[var(--muted)]">Analysis stays disabled; nothing is simulated.</span></p>
        ) : (
          <div role="radiogroup" aria-label="Detection model" className="space-y-1.5">
            {p.models.models.map((m: ModelInfo) => { const on = m.id === p.modelId;
              return (
                <button key={m.id} type="button" role="radio" aria-checked={on} disabled={!m.ready} onClick={() => p.onModel(m.id)} title={m.ready ? undefined : m.message}
                  className="flex w-full items-start gap-3 rounded-xl p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60"
                  style={{ boxShadow: on ? 'inset 0 0 0 1.5px var(--accent)' : 'inset 0 0 0 1px var(--border-strong)', background: on ? 'color-mix(in srgb, var(--accent) 8%, transparent)' : undefined }}>
                  <span className="mt-1 h-2 w-2 shrink-0 rounded-full" style={{ background: m.ready ? '#3cb179' : '#e5a13a' }} />
                  <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{m.label}</span>
                    <span className="block truncate text-xs text-[var(--muted)]">{m.ready ? `${m.model_name ?? m.id} · ${m.model_version ?? ''}` : `Not available: ${m.status.replace(/_/g, ' ')}`}</span></span>
                </button>); })}
          </div>)}
        {sel && sel.ready && (sel.evaluation?.reported
          ? <p className="mt-2 text-xs leading-relaxed text-[var(--muted)]">Reported on “{sel.evaluation.dataset}” ({sel.evaluation.images} images): precision {sel.evaluation.precision}, recall {sel.evaluation.recall}. Re-validate on local imagery.</p>
          : <p className="mt-2 text-xs leading-relaxed text-amber-500">No evaluation report is attached to this model. Treat results as unvalidated.</p>)}
        {p.models?.configured && p.models.models.length > 0 && !anyReady && <p className="mt-2 text-xs text-[var(--muted)]">No model is loaded yet, so analysis is disabled. Set the weights path on the vision service.</p>}
      </section>

      <section aria-labelledby="thr-h">
        <div className="mb-2 flex items-baseline justify-between"><h3 id="thr-h" className="text-[15px] font-semibold">Detection threshold</h3><span className="tnum text-sm">{Math.round(p.minConf * 100)}%</span></div>
        <input type="range" className="range w-full" min={5} max={95} step={5} value={Math.round(p.minConf * 100)} onChange={(e) => p.onMinConf(Number(e.target.value) / 100)} aria-labelledby="thr-h" disabled={p.disabled} />
        <p className="mt-1.5 text-xs text-[var(--muted)]">Detections below this confidence are discarded by the service. Lower values find more, and include more false positives.</p>
      </section>

      <details className="group">
        <summary className="flex cursor-pointer list-none items-center justify-between text-[15px] font-semibold"><span>Location and asset</span><span className="text-xs font-normal text-[var(--muted)] group-open:hidden">Optional</span></summary>
        <div className="mt-3 space-y-2">
          <select className="input" aria-label="Linked asset" disabled={p.disabled} value={p.assetId} onChange={(e) => p.onAsset(e.target.value)}><option value="">No linked asset</option>{p.assets?.items.map((a) => <option key={a._id} value={a._id}>{a.assetId} · {a.name}</option>)}</select>
          <div className="grid grid-cols-2 gap-2"><input className="input" type="number" step="any" placeholder="Latitude" aria-label="Latitude" value={p.lat} onChange={(e) => p.onLat(e.target.value)} /><input className="input" type="number" step="any" placeholder="Longitude" aria-label="Longitude" value={p.lng} onChange={(e) => p.onLng(e.target.value)} /></div>
          <p className="text-xs text-[var(--muted)]">Without coordinates, GPS from the image’s EXIF data is used when present.</p>
        </div>
      </details>

      <details className="group">
        <summary className="flex cursor-pointer list-none items-center justify-between text-[15px] font-semibold"><span>Measurement scale</span><span className="text-xs font-normal text-[var(--muted)] group-open:hidden">Optional</span></summary>
        <div className="mt-3 space-y-2">
          <input className="input" type="number" step="any" min="0.001" placeholder="mm per pixel" aria-label="Millimetres per pixel" disabled={p.disabled} value={p.mmPerPixel} onChange={(e) => p.onMmPerPixel(e.target.value)} />
          <p className="text-xs text-[var(--muted)]">Boxes are sized in pixels. Enter a scale (for example from a ruler in frame) to also see millimetres. Only valid for a flat surface facing the camera. Depth and crack opening width are not measured.</p>
        </div>
      </details>

      <div className="mt-auto space-y-2">
        {p.error && <p role="alert" className="flex gap-1.5 rounded-lg p-2.5 text-sm" style={{ background: 'rgba(229,72,77,.1)', boxShadow: 'inset 0 0 0 1px rgba(229,72,77,.35)' }}><CircleAlert size={15} className="mt-0.5 shrink-0 text-[#e5484d]" />{p.error}</p>}
        <button className="btn !h-11 w-full" disabled={!p.canRun || p.disabled || !p.file || p.running || !sel?.ready} onClick={p.onRun}><ScanSearch size={17} />{p.running ? 'Analysing' : p.queued.length ? `Analyse ${p.queued.length + 1} images` : 'Start analysis'}</button>
        {!p.canRun && <p className="text-xs text-[var(--muted)]">Your role can view results but not run analyses.</p>}
      </div>
    </div>
  );
}
