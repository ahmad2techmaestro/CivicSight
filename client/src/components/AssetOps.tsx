import { useState } from 'react';
import { SENSOR_UNITS } from '../lib/constants';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import { hasPerm, useAuth } from '../store/auth';
import { Badge } from './ui';

const KINDS = SENSOR_UNITS;
type Sensors = { status: string; note: string; kinds: Record<string, { unit: string; latest: { value: number; at: string; source: string }; min: number; max: number; series: { at: string; value: number }[] }> };
type Life = { status: 'insufficient_data' | 'computed'; missing?: string[]; verdict?: string; reasons?: string[]; repairSpend: number; replacementCost?: number; repairToReplacementRatio?: number; ageYears?: number | null; designLifeYears?: number | null; note: string };
const VERDICT: Record<string, [string, string]> = { continue_repair: ['Continue repair', '#10b981'], monitor_closely: ['Monitor closely', '#f59e0b'], consider_replacement: ['Consider replacement', '#ef4444'] };

function Spark({ pts }: { pts: number[] }) {
  if (pts.length < 2) return null; const min = Math.min(...pts), max = Math.max(...pts), r = max - min || 1;
  const d = pts.map((v, i) => `${(i / (pts.length - 1)) * 100},${22 - ((v - min) / r) * 20}`).join(' ');
  return <svg viewBox="0 0 100 24" className="h-6 w-24" preserveAspectRatio="none" aria-hidden><polyline points={d} fill="none" stroke="var(--accent)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" /></svg>;
}

export function SensorPanel({ assetId }: { assetId: string }) {
  const me = useAuth((s) => s.user); const qc = useQueryClient();
  const q = useQuery({ queryKey: ['sensors', assetId], queryFn: () => api<Sensors>(`/ops/sensors/asset/${assetId}`) });
  const [kind, setKind] = useState('temperature'); const [value, setValue] = useState('');
  const add = useMutation({ mutationFn: () => api('/ops/sensors/readings', { method: 'POST', body: { assetId, readings: [{ kind, value: Number(value), source: 'manual entry' }] } }), onSuccess: () => { setValue(''); qc.invalidateQueries({ queryKey: ['sensors', assetId] }); } });
  const kinds = Object.entries(q.data?.kinds ?? {});
  return (
    <div><h4 className="mb-1 font-semibold">Sensor readings (last 24 h)</h4>
      {kinds.length === 0 ? <p className="muted">{q.data?.note ?? 'Loading…'}</p> : (
        <ul className="grid gap-2 sm:grid-cols-2">{kinds.map(([k, v]) => (
          <li key={k} className="rounded-lg border p-2" style={{ borderColor: 'var(--border)' }}><div className="muted text-xs capitalize">{k.replace('_', ' ')}</div>
            <div className="flex items-end justify-between"><span className="tnum display text-2xl">{v.latest.value}<span className="muted ml-1 text-xs">{v.unit}</span></span><Spark pts={v.series.map((s) => s.value)} /></div>
            <div className="muted text-xs">min {v.min} · max {v.max} · {v.latest.source}</div></li>))}</ul>)}
      {kinds.length > 0 && <p className="muted mt-1 text-xs">{q.data?.note}</p>}
      {hasPerm(me, 'inspections:write') && (
        <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
          <select className="input !w-40" aria-label="Sensor type" value={kind} onChange={(e) => setKind(e.target.value)}>{Object.keys(KINDS).map((k) => <option key={k} value={k}>{k.replace('_', ' ')} ({KINDS[k]})</option>)}</select>
          <input className="input" type="number" step="any" required placeholder="Measured value" aria-label="Value" value={value} onChange={(e) => setValue(e.target.value)} />
          <button className="btn" disabled={add.isPending}>Add reading</button></form>)}
      {add.error && <p role="alert" className="mt-1 text-red-500">{(add.error as Error).message}</p>}
    </div>
  );
}

export function LifecyclePanel({ asset }: { asset: any }) {
  const me = useAuth((s) => s.user); const qc = useQueryClient(); const canEdit = hasPerm(me, 'assets:write');
  const q = useQuery({ queryKey: ['lifecycle', asset._id], queryFn: () => api<Life>(`/ops/lifecycle/${asset._id}`) });
  const [f, setF] = useState({ lengthKm: asset.lengthKm ?? '', installedYear: asset.installedYear ?? '', designLifeYears: asset.designLifeYears ?? '', replacementCost: asset.replacementCost ?? '' });
  const save = useMutation({ mutationFn: () => api(`/assets/${asset._id}`, { method: 'PATCH', body: Object.fromEntries(Object.entries(f).filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)])) }),
    onSuccess: () => ['lifecycle', 'asset', 'assets', 'network'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })) });
  const l = q.data; const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <div><h4 className="mb-1 font-semibold">Lifecycle and repair-or-replace</h4>
      {l?.status === 'computed' && l.verdict && (
        <div className="mb-2 rounded-lg border p-3" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-2"><Badge text={VERDICT[l.verdict][0]} color={VERDICT[l.verdict][1]} /><span className="muted text-xs">rule-based screen</span></div>
          <div className="tnum mt-2 text-xs">Completed repair spend {l.repairSpend.toLocaleString()} of {l.replacementCost?.toLocaleString()} replacement ({Math.round((l.repairToReplacementRatio ?? 0) * 100)}%){l.ageYears != null ? ` · age ${l.ageYears} y` : ''}{l.designLifeYears ? ` of ${l.designLifeYears} y design life` : ''}</div>
          {l.reasons && l.reasons.length > 0 && <ul className="mt-1 list-disc pl-5 text-xs">{l.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}</div>)}
      {l?.status === 'insufficient_data' && <p className="muted mb-2 text-xs">Not enough data: add {l.missing?.join(' and ')} to see a recommendation.</p>}
      {l && <p className="muted mb-2 text-xs">{l.note}</p>}
      {canEdit && (
        <form className="grid grid-cols-2 gap-2" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          <input className="input" type="number" min={0} step="any" placeholder="Length (km)" aria-label="Length in km" value={f.lengthKm} onChange={set('lengthKm')} />
          <input className="input" type="number" min={1800} max={2200} placeholder="Installed (year)" aria-label="Installed year" value={f.installedYear} onChange={set('installedYear')} />
          <input className="input" type="number" min={1} placeholder="Design life (years)" aria-label="Design life" value={f.designLifeYears} onChange={set('designLifeYears')} />
          <input className="input" type="number" min={0} step="any" placeholder="Replacement cost" aria-label="Replacement cost" value={f.replacementCost} onChange={set('replacementCost')} />
          <button className="btn col-span-2" disabled={save.isPending}>Save lifecycle facts</button></form>)}
      {save.error && <p role="alert" className="mt-1 text-red-500">{(save.error as Error).message}</p>}
    </div>
  );
}
