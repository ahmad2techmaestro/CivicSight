import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { GitCompare } from 'lucide-react';
import { apiForm } from '../../lib/api';
import { hasPerm, useAuth } from '../../store/auth';
import { Badge } from '../../components/ui';
import type { CompareResp } from './types';

const useUrl = (f: File | null) => { const [u, setU] = useState<string | null>(null); useEffect(() => { if (!f) { setU(null); return; } const x = URL.createObjectURL(f); setU(x); return () => URL.revokeObjectURL(x); }, [f]); return u; };

/** Master vs current image: highlights where two same-view photos differ. Pure pixel difference, not a model. */
export function Compare() {
  const me = useAuth((s) => s.user); const can = hasPerm(me, 'detections:run');
  const [master, setMaster] = useState<File | null>(null); const [cur, setCur] = useState<File | null>(null); const [sens, setSens] = useState(40);
  const curUrl = useUrl(cur); const masterUrl = useUrl(master);
  const run = useMutation({ mutationFn: () => { const f = new FormData(); f.append('master', master!); f.append('current', cur!); f.append('sensitivity', String(sens)); return apiForm<CompareResp>('/detections/compare', f); } });
  const r = run.data;
  const pick = (set: (f: File | null) => void, name: string, f: File | null) => (
    <label className="block cursor-pointer rounded-xl border border-dashed p-3 text-sm" style={{ borderColor: 'var(--border-strong)' }}>
      <span className="font-medium">{name}</span> <span className="muted">{f ? f.name : 'Choose an image'}</span>
      <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" aria-label={`${name} image`} disabled={!can} onChange={(e) => { set(e.target.files?.[0] ?? null); run.reset(); }} />
    </label>);
  return (
    <section className="glass p-5 sm:p-6" aria-labelledby="cmp-h">
      <div className="flex items-center gap-2"><GitCompare size={16} className="text-[var(--accent)]" /><h2 id="cmp-h" className="text-[15px] font-semibold">Compare with master image</h2></div>
      <p className="muted mt-1 max-w-[70ch] text-sm">For a fixed viewpoint, for example a streetlight that was present in the master photo. It shows where two images differ. It cannot say what changed. Lighting, shadows and traffic also show up as differences.</p>
      {!can && <p className="mt-3 text-sm text-amber-500">Your role cannot run comparisons.</p>}
      <div className="mt-4 grid gap-3 sm:grid-cols-2">{pick(setMaster, 'Master', master)}{pick(setCur, 'Current', cur)}</div>
      <div className="mt-3 flex flex-wrap items-center gap-4">
        <label className="flex items-center gap-2 text-sm text-[var(--muted)]">Sensitivity <input type="range" className="range w-32" min={10} max={100} step={5} value={sens} onChange={(e) => setSens(Number(e.target.value))} aria-label="Difference sensitivity" /><span className="tnum w-8 text-[var(--text)]">{sens}</span></label>
        <span className="text-xs text-[var(--muted)]">Lower finds smaller differences and more noise.</span>
        <button className="btn ml-auto" disabled={!can || !master || !cur || run.isPending} onClick={() => run.mutate()}>{run.isPending ? 'Comparing' : 'Compare images'}</button>
      </div>
      {run.error && <p role="alert" className="mt-3 text-sm text-red-500">{(run.error as Error).message}</p>}
      {r && (
        <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_260px]">
          <div className="relative overflow-hidden rounded-xl" style={{ background: 'var(--border)' }}>
            {curUrl && <img src={curUrl} alt="Current image with changed regions outlined" className="block w-full" />}
            <svg viewBox="0 0 1 1" preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-hidden>
              {r.regions.map((g, i) => <rect key={i} x={g.bbox_norm[0]} y={g.bbox_norm[1]} width={g.bbox_norm[2] - g.bbox_norm[0]} height={g.bbox_norm[3] - g.bbox_norm[1]} fill="rgba(229,161,58,.18)" stroke="#e5a13a" vectorEffect="non-scaling-stroke" style={{ strokeWidth: 2 }} />)}
            </svg>
          </div>
          <div className="space-y-2 text-sm">
            <Badge text={r.verdict === 'changes_found' ? `${r.regions.length} changed region${r.regions.length === 1 ? '' : 's'}` : 'No significant change'} color={r.verdict === 'changes_found' ? '#e5a13a' : '#3cb179'} />
            <p className="tnum text-[var(--muted)]">{(r.changed_ratio * 100).toFixed(1)}% of pixels differ</p>
            {masterUrl && <img src={masterUrl} alt="Master image" className="w-full rounded-lg" />}
            <p className="text-xs text-[var(--muted)]">{r.note}</p>
          </div>
        </div>)}
    </section>
  );
}
