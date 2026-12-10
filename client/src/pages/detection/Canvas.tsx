import { useEffect, useRef, useState, type Ref } from 'react';
import { Film, ImageIcon, Maximize2, Tag, ZoomIn, ZoomOut, Square, ScanSearch } from 'lucide-react';
import type { Box } from './types';

type Props = {
  kind: 'image' | 'video' | null; src: string | null; boxes: Box[]; activeKey: string | null; onActive: (k: string | null) => void;
  showBoxes: boolean; showLabels: boolean; onToggleBoxes: () => void; onToggleLabels: () => void;
  videoRef?: Ref<HTMLVideoElement>; onTime?: (t: number) => void; caption?: string; busy?: boolean; empty: React.ReactNode;
  viewMin: number; onViewMin: (v: number) => void; hasResult: boolean;
};

const Tool = ({ label, onClick, pressed, children }: { label: string; onClick: () => void; pressed?: boolean; children: React.ReactNode }) => (
  <button type="button" onClick={onClick} aria-label={label} title={label} aria-pressed={pressed}
    className="grid h-8 w-8 place-items-center rounded-lg text-[var(--muted)] transition-colors hover:bg-[color-mix(in_srgb,var(--text)_9%,transparent)] hover:text-[var(--text)] aria-pressed:bg-[color-mix(in_srgb,var(--accent)_18%,transparent)] aria-pressed:text-[var(--accent)]">{children}</button>
);

/** Zoomable, pannable stage. Boxes are drawn in a normalised SVG so they stay locked to the media at any zoom. */
export default function Canvas(p: Props) {
  const stage = useRef<HTMLDivElement>(null);
  const [t, setT] = useState({ s: 1, x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const reset = () => setT({ s: 1, x: 0, y: 0 });
  const zoom = (f: number) => setT((v) => { const s = Math.min(8, Math.max(1, v.s * f)); return s === 1 ? { s, x: 0, y: 0 } : { ...v, s }; });
  useEffect(reset, [p.src]);
  useEffect(() => {
    const el = stage.current; if (!el) return;
    const wheel = (e: WheelEvent) => { if (!p.src) return; e.preventDefault(); zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12); };
    el.addEventListener('wheel', wheel, { passive: false }); return () => el.removeEventListener('wheel', wheel);
  }, [p.src]);

  const onKey = (e: React.KeyboardEvent) => { if (e.key === '+' || e.key === '=') zoom(1.25); else if (e.key === '-') zoom(0.8); else if (e.key === '0') reset(); };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-1 border-b px-3 py-2">
        <Tool label="Zoom out" onClick={() => zoom(0.8)}><ZoomOut size={16} /></Tool>
        <span className="tnum w-12 text-center text-xs text-[var(--muted)]">{Math.round(t.s * 100)}%</span>
        <Tool label="Zoom in" onClick={() => zoom(1.25)}><ZoomIn size={16} /></Tool>
        <Tool label="Fit to view" onClick={reset}><Maximize2 size={16} /></Tool>
        <span className="mx-1 h-5 w-px" style={{ background: 'var(--border-strong)' }} />
        <Tool label="Show bounding boxes" pressed={p.showBoxes} onClick={p.onToggleBoxes}><Square size={16} /></Tool>
        <Tool label="Show labels" pressed={p.showLabels} onClick={p.onToggleLabels}><Tag size={16} /></Tool>
        {p.hasResult && (
          <label className="ml-auto flex items-center gap-2 text-xs text-[var(--muted)]">
            <span>Show confidence ≥</span>
            <input type="range" min={5} max={95} step={5} value={Math.round(p.viewMin * 100)} onChange={(e) => p.onViewMin(Number(e.target.value) / 100)} className="range w-28" aria-label="Minimum confidence shown" />
            <span className="tnum w-9 text-right text-[var(--text)]">{Math.round(p.viewMin * 100)}%</span>
          </label>
        )}
      </div>
      <div ref={stage} tabIndex={0} onKeyDown={onKey} aria-label="Detection canvas. Scroll or press plus and minus to zoom."
        className="relative grid min-h-[360px] flex-1 place-items-center overflow-hidden outline-none" style={{ background: 'color-mix(in srgb, var(--bg) 70%, black 8%)', cursor: t.s > 1 ? 'grab' : 'default', touchAction: 'none' }}
        onPointerDown={(e) => { if (t.s > 1) { drag.current = { x: e.clientX, y: e.clientY, ox: t.x, oy: t.y }; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } }}
        onPointerMove={(e) => { const d = drag.current; if (d) setT((v) => ({ ...v, x: d.ox + e.clientX - d.x, y: d.oy + e.clientY - d.y })); }}
        onPointerUp={() => { drag.current = null; }}>
        <div className="pointer-events-none absolute inset-0 opacity-60" style={{ backgroundImage: 'linear-gradient(var(--border) 1px, transparent 1px), linear-gradient(90deg, var(--border) 1px, transparent 1px)', backgroundSize: '32px 32px', maskImage: 'radial-gradient(ellipse at center, black 30%, transparent 80%)', WebkitMaskImage: 'radial-gradient(ellipse at center, black 30%, transparent 80%)' }} />
        {p.src && p.kind ? (
          <div className="relative inline-block max-h-full max-w-full" style={{ transform: `translate(${t.x}px, ${t.y}px) scale(${t.s})`, transformOrigin: 'center', transition: drag.current ? 'none' : 'transform .12s ease-out' }}>
            {p.kind === 'image'
              ? <img src={p.src} alt="Uploaded media under analysis" draggable={false} className="block max-h-[62vh] max-w-full select-none" />
              : <video ref={p.videoRef} src={p.src} controls playsInline muted className="block max-h-[62vh] max-w-full" onTimeUpdate={(e) => p.onTime?.(e.currentTarget.currentTime)} onSeeked={(e) => p.onTime?.(e.currentTarget.currentTime)} />}
            {p.showBoxes && (
              <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden>
                {p.boxes.map((b) => { const [x1, y1, x2, y2] = b.bboxNorm; const on = p.activeKey === b.key;
                  if (b.polygon && b.polygon.length >= 6) return <polygon key={b.key} points={b.polygon.reduce<string[]>((a, v, i) => (i % 2 ? (a[a.length - 1] += `,${v}`, a) : [...a, `${v}`]), []).join(' ')} fill={`${b.color}${on ? '44' : '28'}`} stroke={b.color} vectorEffect="non-scaling-stroke" style={{ strokeWidth: on ? 3 : 1.75, opacity: b.rejected ? 0.35 : 1 }} />;
                  return <rect key={b.key} x={x1} y={y1} width={x2 - x1} height={y2 - y1} fill={on ? `${b.color}22` : 'none'} stroke={b.color} vectorEffect="non-scaling-stroke" style={{ strokeWidth: on ? 3 : 1.75, opacity: b.rejected ? 0.35 : 1, strokeDasharray: b.rejected ? '5 4' : undefined }} />; })}
              </svg>)}
            {p.showBoxes && p.showLabels && p.boxes.map((b) => (
              <button key={b.key} type="button" onMouseEnter={() => p.onActive(b.key)} onMouseLeave={() => p.onActive(null)} onFocus={() => p.onActive(b.key)} onBlur={() => p.onActive(null)}
                className="absolute whitespace-nowrap rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium leading-none text-white shadow"
                style={{ left: `${b.bboxNorm[0] * 100}%`, top: `${b.bboxNorm[1] * 100}%`, background: b.color, transform: `translateY(-100%) scale(${1 / t.s})`, transformOrigin: '0 100%', opacity: b.rejected ? 0.5 : 1 }}>{b.text}</button>))}
            {p.busy && <div className="absolute inset-0 overflow-hidden" aria-hidden><div className="scan absolute inset-x-0 h-24" /></div>}
          </div>
        ) : <div className="relative z-10 max-w-sm px-6 text-center">{p.empty}</div>}
        {p.src && p.kind && <span className="pointer-events-none absolute left-3 top-3 flex items-center gap-1.5 rounded-md px-2 py-1 text-xs" style={{ background: 'color-mix(in srgb, var(--panel-solid) 80%, transparent)' }}>{p.kind === 'video' ? <Film size={13} /> : <ImageIcon size={13} />}{p.caption}</span>}
        {p.busy && <span className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-lg px-3 py-1.5 text-sm" role="status" style={{ background: 'var(--panel-solid)', boxShadow: 'var(--shadow)' }}><ScanSearch size={15} className="text-[var(--accent)]" />Running the model…</span>}
      </div>
    </div>
  );
}
