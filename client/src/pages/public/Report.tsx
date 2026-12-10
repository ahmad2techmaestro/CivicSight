import { Suspense, lazy, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Building2, Check, Construction, Copy, Droplets, Lightbulb, MapPin, PhoneCall, TrafficCone, Waves, Cable, type LucideIcon } from 'lucide-react';
import { publicApi } from '../../lib/publicApi';
const LocationPicker = lazy(() => import('./LocationPicker'));

const ICON: Record<string, LucideIcon> = { road_damage: Construction, streetlight: Lightbulb, drainage: Waves, water_leak: Droplets, bridge: Cable, traffic: TrafficCone, public_building: Building2, other: MapPin };
export default function Report() {
  const meta = useQuery({ queryKey: ['public-meta'], queryFn: publicApi.meta, staleTime: Infinity });
  const [f, setF] = useState({ category: '', description: '', locationText: '', contactName: '', contact: '', hazard: false, website: '' });
  const [pin, setPin] = useState<[number, number] | null>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [done, setDone] = useState<string | null>(null); const [copied, setCopied] = useState(false);
  const [photos, setPhotos] = useState<File[]>([]); const [photoMsg, setPhotoMsg] = useState('');
  const pickPhotos = (list: FileList | null) => { const ok = Array.from(list ?? []).filter((x) => /^image\/(jpeg|png|webp)$/.test(x.type) && x.size <= 5 * 1024 * 1024).slice(0, 3); setPhotos(ok); setPhotoMsg(list && ok.length < list.length ? 'Some files were skipped: only JPEG, PNG or WebP up to 5 MB, three at most.' : ''); };
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const ready = f.category && f.description.trim().length >= 10 && (pin || f.locationText.trim().length >= 3);

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setErr(''); setBusy(true);
    try {
      const r = await publicApi.submit({ category: f.category, description: f.description, coordinates: pin ?? undefined, locationText: f.locationText.trim() || undefined, contactName: f.contactName.trim() || undefined, contact: f.contact.trim() || undefined, hazard: f.hazard, website: f.website || undefined });
      let failed = 0;
      for (const ph of photos) { try { await publicApi.photo(r.trackingCode, ph); } catch { failed++; } }
      setPhotoMsg(failed ? `${failed} of ${photos.length} photo${photos.length > 1 ? 's' : ''} could not be uploaded. Your report itself was received.` : '');
      setDone(r.trackingCode);
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  }

  if (done) return (
    <section aria-live="polite" className="glass p-6 sm:p-8">
      <h1 className="display text-4xl leading-tight">We have your report</h1>
      <p className="muted mt-2 max-w-prose text-[15px]">Keep this code. It is the only way to check progress, and we cannot look it up for you later{f.contact ? '' : ' because you did not leave contact details'}.</p>
      <div className="mt-5 flex flex-wrap items-center gap-3"><span className="tnum rounded-xl px-4 py-3 font-mono text-2xl font-semibold tracking-wider" style={{ background: 'color-mix(in srgb, var(--accent) 12%, transparent)', boxShadow: 'inset 0 0 0 1px color-mix(in srgb, var(--accent) 40%, transparent)' }}>{done}</span>
        <button className="btn btn-ghost" onClick={() => navigator.clipboard?.writeText(done).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1800); })}>{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? 'Copied' : 'Copy code'}</button></div>
      {photoMsg && <p role="status" className="mt-4 text-sm text-amber-600">{photoMsg}</p>}
      <p className="muted mt-5 text-sm">A staff member will review it. Reports are checked by people and are not verified automatically, so the city may contact you if you left details.</p>
      <div className="mt-6 flex flex-wrap gap-3"><Link className="btn" to={`/track/${done}`}>Check status</Link><button className="btn btn-ghost" onClick={() => { setDone(null); setF({ category: '', description: '', locationText: '', contactName: '', contact: '', hazard: false, website: '' }); setPin(null); setPhotos([]); setPhotoMsg(''); }}>Report another problem</button></div>
    </section>
  );

  return (
    <form onSubmit={submit} noValidate className="space-y-7">
      <div><h1 className="display text-4xl leading-tight sm:text-5xl">Report a problem<br className="hidden sm:block" /> in your neighbourhood</h1>
        <p className="muted mt-3 max-w-prose text-[15px]">Potholes, broken streetlights, blocked drains. No account needed. It takes about two minutes.</p></div>

      <div role="note" className="flex gap-3 rounded-xl p-3.5 text-sm" style={{ background: 'rgba(217,154,43,.10)', boxShadow: 'inset 0 0 0 1px rgba(217,154,43,.35)' }}><PhoneCall size={18} className="mt-0.5 shrink-0 text-amber-500" aria-hidden /><p>{meta.data?.emergencyNote ?? 'If someone is in danger right now, call your local emergency number (112 in India) first. This form is not monitored around the clock.'}</p></div>

      <fieldset><legend className="mb-2 text-sm font-semibold">What is the problem?</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="radiogroup" aria-label="Problem type">
          {(meta.data?.categories ?? []).map((c) => <button type="button" key={c.key} role="radio" aria-checked={f.category === c.key} onClick={() => setF({ ...f, category: c.key })} className="rounded-xl p-3 text-left text-[13px] leading-snug transition-colors"
            style={{ background: f.category === c.key ? 'color-mix(in srgb, var(--accent) 14%, transparent)' : 'color-mix(in srgb, var(--panel-solid) 55%, transparent)', boxShadow: `inset 0 0 0 ${f.category === c.key ? 2 : 1}px ${f.category === c.key ? 'var(--accent)' : 'var(--border-strong)'}` }}>
            {(() => { const I = ICON[c.key] ?? MapPin; return <I size={22} strokeWidth={1.6} className="mb-1.5" style={{ color: f.category === c.key ? 'var(--accent)' : 'var(--muted)' }} aria-hidden />; })()}{c.label}</button>)}
          {meta.isLoading && Array.from({ length: 8 }, (_, i) => <div key={i} className="h-[84px] animate-pulse rounded-xl" style={{ background: 'var(--border)' }} />)}
        </div>
        {meta.error && <p role="alert" className="mt-2 text-sm text-red-500">Could not load the problem types. Refresh the page to try again.</p>}
      </fieldset>

      <div><label htmlFor="desc" className="text-sm font-semibold">Describe it</label>
        <textarea id="desc" className="input mt-2" rows={4} maxLength={2000} placeholder="What did you see? How big is it? Is it getting worse?" value={f.description} onChange={set('description')} aria-describedby="desc-n" />
        <div id="desc-n" className="muted mt-1 flex justify-between text-xs"><span>{f.description.trim().length < 10 ? 'At least 10 characters.' : ' '}</span><span className="tnum">{f.description.length}/2000</span></div></div>

      <div><label htmlFor="photos" className="text-sm font-semibold">Add photos <span className="muted font-normal">(optional, up to 3)</span></label>
        <input id="photos" type="file" accept="image/jpeg,image/png,image/webp" multiple className="input mt-2 !h-auto py-2 text-sm" onChange={(e) => pickPhotos(e.target.files)} aria-describedby="photo-n" />
        <p id="photo-n" className="muted mt-1 text-xs">{photos.length ? `${photos.length} selected. ` : ''}Only city staff see them. Photos can contain location details and faces, so avoid people where you can.{photoMsg && <span role="status" className="ml-1 text-amber-600">{photoMsg}</span>}</p></div>

      <fieldset><legend className="mb-2 text-sm font-semibold">Where is it?</legend>
        <Suspense fallback={<div className="h-64 animate-pulse rounded-xl" style={{ background: 'var(--border)' }} />}><LocationPicker value={pin} onChange={setPin} /></Suspense>
        <label className="mt-3 block text-xs font-medium">Or describe the place in words <span className="muted font-normal">{pin ? '(optional, helps the crew find it)' : '(required if you do not drop a pin)'}</span>
          <input className="input mt-1" maxLength={300} placeholder="e.g. Outside the bakery on 4th Cross, near the bus stop" value={f.locationText} onChange={set('locationText')} /></label></fieldset>

      <label className="flex cursor-pointer items-start gap-3 rounded-xl p-3.5 text-sm" style={{ boxShadow: `inset 0 0 0 1px ${f.hazard ? '#e5484d' : 'var(--border-strong)'}` }}>
        <input type="checkbox" className="mt-1 h-4 w-4" checked={f.hazard} onChange={(e) => setF({ ...f, hazard: e.target.checked })} />
        <span><span className="font-semibold">It is dangerous right now</span><span className="muted mt-0.5 block text-[13px]">For example an open manhole or a fallen wire. This puts your report in front of a manager sooner. It does not replace calling emergency services.</span></span></label>

      <fieldset className="space-y-3"><legend className="text-sm font-semibold">Contact details <span className="muted font-normal">(optional)</span></legend>
        <p className="muted -mt-1 text-[13px]">Only city staff handling this report can see them. Leave them out if you prefer; you can still track the report with your code.</p>
        <div className="grid gap-3 sm:grid-cols-2"><label className="text-xs font-medium">Your name<input className="input mt-1" autoComplete="name" maxLength={120} value={f.contactName} onChange={set('contactName')} /></label>
          <label className="text-xs font-medium">Phone or email<input className="input mt-1" autoComplete="email" maxLength={200} value={f.contact} onChange={set('contact')} /></label></div>
        {/* Honeypot: hidden from people and screen readers; automated form-fillers tend to complete it. */}
        <div aria-hidden="true" style={{ position: 'absolute', left: '-9999px', height: 0, overflow: 'hidden' }}><label>Website<input tabIndex={-1} autoComplete="off" value={f.website} onChange={set('website')} /></label></div></fieldset>

      {err && <div role="alert" className="rounded-xl p-3.5 text-sm" style={{ background: 'rgba(229,72,77,.10)', boxShadow: 'inset 0 0 0 1px rgba(229,72,77,.35)' }}>{err}</div>}
      <div className="flex flex-wrap items-center gap-4"><button className="btn !h-12 !px-7 !text-[15px]" disabled={!ready || busy}>{busy ? 'Sending…' : 'Send report'}</button>
        {!ready && <span className="muted text-xs">Choose a problem type, describe it, and say where it is.</span>}</div>
    </form>
  );
}
