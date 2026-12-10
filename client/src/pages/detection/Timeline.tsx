import { SEV_COLORS } from '../../lib/constants';
import { worst, type Frame } from './types';

/** One bar per analysed frame. Height = number of findings, colour = worst heuristic severity in that frame. */
export default function Timeline({ frames, current, onSeek }: { frames: Frame[]; current: number | null; onSeek: (f: Frame) => void }) {
  const max = Math.max(1, ...frames.map((f) => f.detections.length));
  return (
    <div className="border-t px-4 py-3">
      <div className="mb-2 flex items-baseline justify-between text-xs text-[var(--muted)]"><span className="font-medium text-[var(--text)]">Frame timeline</span><span>{frames.length} sampled frames · click a bar to jump</span></div>
      <div className="flex h-14 items-end gap-[3px]" role="list">
        {frames.map((f, i) => { const n = f.detections.length; const sev = worst(f.detections); const on = current === i;
          return (
            <button key={f.frameIndex} role="listitem" type="button" onClick={() => onSeek(f)} title={`${f.timestampS.toFixed(1)} s · ${n} finding${n === 1 ? '' : 's'}${sev ? ` · worst ${sev} (heuristic)` : ''}`}
              aria-label={`Frame at ${f.timestampS.toFixed(1)} seconds, ${n} findings`} className="group relative flex h-full min-w-[5px] flex-1 items-end">
              <span className="w-full rounded-[3px] transition-all" style={{ height: n ? `${Math.max(18, (n / max) * 100)}%` : '6px', background: n ? (sev ? SEV_COLORS[sev] : 'var(--accent)') : 'var(--border-strong)', outline: on ? '2px solid var(--text)' : undefined, outlineOffset: 1, opacity: on || n ? 1 : 0.7 }} />
            </button>); })}
      </div>
      <div className="mt-1 flex justify-between text-[11px] text-[var(--muted)] tnum"><span>{frames[0]?.timestampS.toFixed(1)} s</span><span>{frames.at(-1)?.timestampS.toFixed(1)} s</span></div>
    </div>
  );
}
