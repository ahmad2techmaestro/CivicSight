import { Fragment, useState } from 'react';
import { SENSOR_UNITS, ago } from '../lib/constants';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, KeyRound, Plus, Trash2 } from 'lucide-react';
import { api, type Paged } from '../lib/api';
import { useAuth, hasPerm } from '../store/auth';
import { Badge, ErrorBox, Modal, Panel, Skeleton, StatusNote } from '../components/ui';

const KINDS = Object.entries(SENSOR_UNITS);
const unit = (k: string) => KINDS.find((x) => x[0] === k)?.[1] ?? '';
const nice = (k: string) => k.replace('_', ' ');
type Th = { kind: string; op: 'above' | 'below'; value: number; severity: string };
type Dev = { id: string; name: string; asset: { id: string; assetId?: string; name?: string }; kinds: string[]; status: string; health: 'reporting' | 'silent' | 'never_seen' | 'revoked'; expectedIntervalMin: number; thresholds: Th[]; lastSeenAt: string | null; readingCount: number; keyHint: string };
const HEALTH: Record<Dev['health'], { text: string; color: string; hint: string }> = {
  reporting: { text: 'Reporting', color: '#2f9e6e', hint: 'Sent data within twice its expected interval' },
  silent: { text: 'Silent', color: '#d99a2b', hint: 'No data for more than twice its expected interval' },
  never_seen: { text: 'Waiting for first reading', color: '#64748b', hint: 'Registered, but nothing has arrived yet' },
  revoked: { text: 'Revoked', color: '#e5484d', hint: 'Its key no longer works' },
};

export default function Devices() {
  const user = useAuth((s) => s.user); const canWrite = hasPerm(user, 'assets:write'); const qc = useQueryClient();
  const mq = useQuery({ queryKey: ['mqtt-status'], queryFn: () => api<{ status: string; topic: string | null; accepted: number; rejected: number; lastError: string | null }>('/iot/mqtt/status'), refetchInterval: 30_000 });
  const q = useQuery({ queryKey: ['devices'], queryFn: () => api<{ items: Dev[]; note: string }>('/iot/devices'), refetchInterval: 30_000 });
  const [reg, setReg] = useState(false); const [edit, setEdit] = useState<Dev | null>(null); const [key, setKey] = useState<{ apiKey: string; title: string } | null>(null); const [open, setOpen] = useState<string | null>(null); const [err, setErr] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: ['devices'] });
  const rotate = useMutation({ mutationFn: (d: Dev) => api<{ apiKey: string }>(`/iot/devices/${d.id}/rotate-key`, { method: 'POST' }).then((r) => ({ ...r, title: `New key for ${d.name}` })), onSuccess: (r) => { setKey(r); refresh(); }, onError: (e) => setErr((e as Error).message) });
  const revoke = useMutation({ mutationFn: (d: Dev) => api(`/iot/devices/${d.id}/revoke`, { method: 'POST' }), onSuccess: refresh, onError: (e) => setErr((e as Error).message) });
  const items = q.data?.items ?? [];
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1>Sensors &amp; Devices</h1><p className="muted mt-1 max-w-2xl text-sm">Register a gateway or sensor against an asset and it can send readings with its own key. Alerts fire only from rules your team sets here; the platform never invents readings.</p>
          {mq.data && <div className="mt-2"><StatusNote status={mq.data.status} note={mq.data.status === 'not_configured' ? 'MQTT bridge off. Set MQTT_URL to accept readings over MQTT; HTTP ingest works either way.' : `MQTT ${mq.data.status} on ${mq.data.topic} · ${mq.data.accepted} accepted, ${mq.data.rejected} rejected${mq.data.lastError ? ` · last: ${mq.data.lastError}` : ''}`} /></div>}</div>
        {canWrite && <button className="btn" onClick={() => setReg(true)}><Plus size={15} />Register device</button>}
      </div>
      {err && <p role="alert" className="text-sm text-red-500">{err}</p>}
      <Panel title={`Registered devices${q.data ? ` (${items.length})` : ''}`}>
        {q.isLoading ? <Skeleton className="h-24" /> : q.error ? <ErrorBox message={(q.error as Error).message} onRetry={() => q.refetch()} /> : !items.length ? (
          <div className="py-8 text-center"><p className="font-medium">No devices registered yet</p><p className="muted mx-auto mt-1 max-w-md text-sm">{canWrite ? 'Register one to get an ingest key, then point your gateway at the endpoint shown with the key.' : 'A manager can register a device against an asset.'}</p></div>
        ) : (
          <div className="overflow-x-auto"><table className="w-full text-left text-sm">
            <thead className="muted text-xs"><tr><th className="py-2 pr-4 font-medium">Device</th><th className="pr-4 font-medium">Asset</th><th className="pr-4 font-medium">Measures</th><th className="pr-4 font-medium">Status</th><th className="pr-4 font-medium">Last reading</th><th className="pr-4 font-medium">Alert rules</th>{canWrite && <th />}</tr></thead>
            <tbody>{items.map((d) => { const h = HEALTH[d.health]; return (
              <Fragment key={d.id}>
                <tr className="border-t" style={{ borderColor: 'var(--border)' }}>
                  <td className="py-2.5 pr-4 align-top"><button className="text-left font-medium underline-offset-2 hover:underline" aria-expanded={open === d.id} onClick={() => setOpen(open === d.id ? null : d.id)}>{d.name}</button><div className="muted font-mono text-[11px]">{d.keyHint}</div></td>
                  <td className="pr-4 align-top text-xs">{d.asset.name ?? '—'}<div className="muted">{d.asset.assetId}</div></td>
                  <td className="pr-4 align-top text-xs">{d.kinds.map(nice).join(', ')}<div className="muted">every ~{d.expectedIntervalMin} min</div></td>
                  <td className="pr-4 align-top" title={h.hint}><Badge text={h.text} color={h.color} /></td>
                  <td className="tnum pr-4 align-top text-xs">{ago(d.lastSeenAt)}<div className="muted">{d.readingCount} stored</div></td>
                  <td className="pr-4 align-top text-xs">{d.thresholds.length ? d.thresholds.map((t, i) => <div key={i}>{nice(t.kind)} {t.op} {t.value}{unit(t.kind)}</div>) : <span className="muted">none</span>}</td>
                  {canWrite && <td className="whitespace-nowrap py-2 text-right align-top">{d.status === 'active' && <>
                    <button className="btn btn-ghost !h-8 !px-2.5 text-xs" onClick={() => setEdit(d)}>Rules</button>{' '}
                    <button className="btn btn-ghost !h-8 !px-2.5 text-xs" disabled={rotate.isPending} onClick={() => { if (confirm(`Rotate the key for ${d.name}? The current key stops working immediately.`)) rotate.mutate(d); }} aria-label={`Rotate key for ${d.name}`}><KeyRound size={13} /></button>{' '}
                    <button className="btn btn-ghost !h-8 !px-2.5 text-xs" disabled={revoke.isPending} onClick={() => { if (confirm(`Revoke ${d.name}? This cannot be undone; register a new device to reconnect it.`)) revoke.mutate(d); }} aria-label={`Revoke ${d.name}`}><Trash2 size={13} /></button></>}</td>}
                </tr>
                {open === d.id && <tr><td colSpan={canWrite ? 7 : 6} className="pb-3"><Readings id={d.id} /></td></tr>}
              </Fragment>); })}</tbody>
          </table></div>
        )}
      </Panel>
      {reg && <Register onClose={() => setReg(false)} onDone={(r) => { setReg(false); setKey(r); refresh(); }} />}
      {edit && <Rules dev={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); refresh(); }} />}
      {key && <KeyShown {...key} onClose={() => setKey(null)} />}
    </div>
  );
}

function Readings({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['device-readings', id], queryFn: () => api<{ items: { kind: string; value: number; unit: string; recordedAt: string }[] }>(`/iot/devices/${id}/readings`) });
  if (q.isLoading) return <Skeleton className="h-16" />;
  if (q.error) return <ErrorBox message={(q.error as Error).message} />;
  const rows = q.data!.items;
  if (!rows.length) return <p className="muted rounded-lg p-3 text-sm" style={{ background: 'color-mix(in srgb, var(--panel-solid) 70%, transparent)' }}>No readings received from this device yet.</p>;
  return <div className="max-h-56 overflow-auto rounded-lg p-3 text-xs" style={{ background: 'color-mix(in srgb, var(--panel-solid) 70%, transparent)' }}>
    <p className="muted mb-2">Newest {rows.length} readings</p>
    <table className="tnum w-full"><tbody>{rows.map((r, i) => <tr key={i}><td className="py-0.5 pr-4">{new Date(r.recordedAt).toLocaleString()}</td><td className="pr-4">{nice(r.kind)}</td><td className="font-medium">{r.value} {r.unit}</td></tr>)}</tbody></table>
  </div>;
}

function ThresholdEditor({ kinds, value, onChange }: { kinds: string[]; value: Th[]; onChange: (t: Th[]) => void }) {
  const up = (i: number, p: Partial<Th>) => onChange(value.map((t, j) => (j === i ? { ...t, ...p } : t)));
  return <div className="space-y-2">
    {value.map((t, i) => <div key={i} className="grid grid-cols-[1.3fr_.9fr_.9fr_1fr_auto] items-center gap-2">
      <select className="input" aria-label="Measurement" value={t.kind} onChange={(e) => up(i, { kind: e.target.value })}>{kinds.map((k) => <option key={k} value={k}>{nice(k)}</option>)}</select>
      <select className="input" aria-label="Direction" value={t.op} onChange={(e) => up(i, { op: e.target.value as Th['op'] })}><option value="above">above</option><option value="below">below</option></select>
      <input className="input" type="number" step="any" aria-label={`Limit (${unit(t.kind)})`} placeholder={unit(t.kind)} value={Number.isFinite(t.value) ? t.value : ''} onChange={(e) => up(i, { value: e.target.value === '' ? NaN : Number(e.target.value) })} />
      <select className="input" aria-label="Alert level" value={t.severity} onChange={(e) => up(i, { severity: e.target.value })}>{['low', 'medium', 'high', 'critical'].map((s) => <option key={s}>{s}</option>)}</select>
      <button type="button" className="btn btn-ghost !h-10 !px-2.5" aria-label="Remove rule" onClick={() => onChange(value.filter((_, j) => j !== i))}>✕</button>
    </div>)}
    <button type="button" className="btn btn-ghost !h-8 text-xs" disabled={!kinds.length} onClick={() => onChange([...value, { kind: kinds[0], op: 'above', value: NaN, severity: 'medium' }])}><Plus size={13} />Add alert rule</button>
    <p className="muted text-xs">An alert is raised when the newest reading crosses a limit. It notifies managers and appears in Live Monitoring. It does not open an issue by itself.</p>
  </div>;
}
const cleanTh = (t: Th[]) => t.filter((x) => Number.isFinite(x.value));

function Register({ onClose, onDone }: { onClose: () => void; onDone: (r: { apiKey: string; title: string }) => void }) {
  const assets = useQuery({ queryKey: ['assets-pick'], queryFn: () => api<Paged<{ _id: string; name: string; assetId: string }>>('/assets?limit=100') });
  const [f, setF] = useState({ name: '', assetId: '', interval: 60 }); const [kinds, setKinds] = useState<string[]>([]); const [th, setTh] = useState<Th[]>([]); const [err, setErr] = useState('');
  const m = useMutation({ mutationFn: () => api<{ apiKey: string }>('/iot/devices', { method: 'POST', body: { name: f.name, assetId: f.assetId, kinds, expectedIntervalMin: f.interval, thresholds: cleanTh(th) } }), onSuccess: (r) => onDone({ apiKey: r.apiKey, title: `Key for ${f.name}` }), onError: (e) => setErr((e as Error).message) });
  const valid = f.name.trim().length >= 2 && f.assetId && kinds.length > 0;
  return <Modal title="Register device" onClose={onClose}>
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); setErr(''); m.mutate(); }}>
      <label className="block text-xs font-medium">Name<input className="input mt-1" required minLength={2} placeholder="e.g. Canal Bridge gateway" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <label className="block text-xs font-medium">Asset it monitors<select className="input mt-1" required value={f.assetId} onChange={(e) => setF({ ...f, assetId: e.target.value })}><option value="">Choose an asset</option>{assets.data?.items.map((a) => <option key={a._id} value={a._id}>{a.assetId} · {a.name}</option>)}</select></label>
      <fieldset><legend className="text-xs font-medium">What it measures</legend><div className="mt-1.5 flex flex-wrap gap-2">{KINDS.map(([k, u]) => <label key={k} className="flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs" style={{ borderColor: kinds.includes(k) ? 'var(--accent)' : 'var(--border-strong)' }}><input type="checkbox" checked={kinds.includes(k)} onChange={() => { const n = kinds.includes(k) ? kinds.filter((x) => x !== k) : [...kinds, k]; setKinds(n); setTh(th.filter((t) => n.includes(t.kind))); }} />{nice(k)} <span className="muted">{u}</span></label>)}</div></fieldset>
      <label className="block text-xs font-medium">Expected reporting interval (minutes)<input className="input mt-1" type="number" min={1} max={10080} value={f.interval} onChange={(e) => setF({ ...f, interval: Math.max(1, Number(e.target.value) || 1) })} /><span className="muted mt-1 block font-normal">Used only to mark the device Silent when it goes quiet.</span></label>
      <div><div className="mb-1.5 text-xs font-medium">Alert rules <span className="muted font-normal">(optional)</span></div><ThresholdEditor kinds={kinds} value={th} onChange={setTh} /></div>
      {err && <p role="alert" className="text-sm text-red-500">{err}</p>}
      <button className="btn w-full" disabled={!valid || m.isPending}>{m.isPending ? 'Registering…' : 'Register and get key'}</button>
    </form></Modal>;
}

function Rules({ dev, onClose, onDone }: { dev: Dev; onClose: () => void; onDone: () => void }) {
  const [th, setTh] = useState<Th[]>(dev.thresholds); const [interval, setIv] = useState(dev.expectedIntervalMin); const [err, setErr] = useState('');
  const m = useMutation({ mutationFn: () => api(`/iot/devices/${dev.id}`, { method: 'PATCH', body: { thresholds: cleanTh(th), expectedIntervalMin: interval } }), onSuccess: onDone, onError: (e) => setErr((e as Error).message) });
  return <Modal title={`Rules for ${dev.name}`} onClose={onClose}>
    <div className="space-y-3">
      <ThresholdEditor kinds={dev.kinds} value={th} onChange={setTh} />
      <label className="block text-xs font-medium">Expected reporting interval (minutes)<input className="input mt-1" type="number" min={1} max={10080} value={interval} onChange={(e) => setIv(Math.max(1, Number(e.target.value) || 1))} /></label>
      {err && <p role="alert" className="text-sm text-red-500">{err}</p>}
      <button className="btn w-full" disabled={m.isPending} onClick={() => { setErr(''); m.mutate(); }}>{m.isPending ? 'Saving…' : 'Save rules'}</button>
    </div></Modal>;
}

function KeyShown({ apiKey, title, onClose }: { apiKey: string; title: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const url = `${location.origin}/api/iot/ingest`;
  const curl = `curl -X POST ${url} \\\n  -H "X-Device-Key: ${apiKey}" -H "Content-Type: application/json" \\\n  -d '{"readings":[{"kind":"vibration","value":2.4}]}'`;
  return <Modal title={title} onClose={onClose}>
    <p className="text-sm">Copy this key now. It is shown once and cannot be looked up later; if you lose it, rotate it.</p>
    <div className="mt-3 flex items-center gap-2"><code className="min-w-0 flex-1 break-all rounded-lg p-2.5 font-mono text-xs" style={{ background: 'color-mix(in srgb, var(--panel-solid) 70%, transparent)', boxShadow: 'inset 0 0 0 1px var(--border)' }}>{apiKey}</code>
      <button className="btn btn-ghost !h-9 !px-2.5" aria-label="Copy key" onClick={() => navigator.clipboard?.writeText(apiKey).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1800); })}>{copied ? <Check size={15} /> : <Copy size={15} />}</button></div>
    <p className="muted mt-4 text-xs">Send readings from the device or gateway like this (HTTPS only in production). The key belongs on the device, not in a web page.</p>
    <pre className="mt-1.5 overflow-x-auto rounded-lg p-3 text-[11px] leading-relaxed" style={{ background: 'color-mix(in srgb, var(--panel-solid) 70%, transparent)', boxShadow: 'inset 0 0 0 1px var(--border)' }}>{curl}</pre>
    <button className="btn mt-4 w-full" onClick={onClose}>I have saved the key</button>
  </Modal>;
}
