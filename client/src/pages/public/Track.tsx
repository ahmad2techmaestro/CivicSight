import { useState } from 'react';
import { fmtDateTime } from '../../lib/constants';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { publicApi, PublicError, type Tracked } from '../../lib/publicApi';

const STEPS = ['Received', 'Being looked at', 'Resolved'] as const;
const fmt = (d: string | null) => fmtDateTime(d, { year: true });
export default function Track() {
  const { code } = useParams(); const nav = useNavigate(); const [v, setV] = useState(code ?? '');
  const q = useQuery({ queryKey: ['track', code], queryFn: () => publicApi.track(code!), enabled: !!code, retry: false });
  const notFound = q.error instanceof PublicError && q.error.status === 404;
  return (
    <div className="space-y-7">
      <div><h1 className="display text-4xl leading-tight sm:text-5xl">Check on a report</h1><p className="muted mt-3 max-w-prose text-[15px]">Enter the code you were given when you sent it. It looks like CS-ABCDE-FGHJK.</p></div>
      <form className="flex flex-wrap gap-3" onSubmit={(e) => { e.preventDefault(); if (v.trim()) nav(`/track/${encodeURIComponent(v.trim())}`); }}>
        <label className="sr-only" htmlFor="code">Tracking code</label>
        <input id="code" className="input !h-12 min-w-0 flex-1 font-mono tracking-wider" autoCapitalize="characters" autoComplete="off" spellCheck={false} placeholder="CS-XXXXX-XXXXX" value={v} onChange={(e) => setV(e.target.value)} />
        <button className="btn !h-12 !px-6" disabled={!v.trim() || q.isFetching}>{q.isFetching ? 'Checking…' : 'Check status'}</button>
      </form>
      {code && q.isLoading && <div className="h-40 animate-pulse rounded-2xl" style={{ background: 'var(--border)' }} />}
      {code && q.error && <div role="alert" className="glass p-5 text-sm"><p className="font-semibold">{notFound ? 'We could not find a report with that code' : 'Could not check right now'}</p><p className="muted mt-1">{notFound ? 'Check for typos. Codes use letters and numbers but never 0, 1, O, I or L. The staff ticket number will not work here.' : (q.error as Error).message}</p></div>}
      {q.data && <Result t={q.data} />}
    </div>
  );
}
function Result({ t }: { t: Tracked }) {
  const closed = t.status === 'Closed'; const idx = STEPS.indexOf(t.status as (typeof STEPS)[number]);
  const when: (string | null)[] = [t.receivedAt, t.firstResponseAt, t.resolvedAt];
  return (
    <section className="glass p-6 sm:p-8" aria-live="polite">
      <div className="flex flex-wrap items-baseline justify-between gap-2"><h2 className="display text-3xl">{t.status}</h2><span className="tnum muted font-mono text-sm">{t.trackingCode}</span></div>
      <p className="mt-1 text-[15px]">{t.detail}</p>
      <p className="muted mt-1 text-sm">{t.category}{t.department ? ` · handled by ${t.department}` : ''}</p>
      {closed ? <p className="muted mt-5 border-t pt-4 text-sm" style={{ borderColor: 'var(--border)' }}>Received {fmt(t.receivedAt)}. Closed {fmt(t.updatedAt)}. If you think this was closed by mistake, send a new report with more detail.</p> : (
        <ol className="mt-6 space-y-0">{STEPS.map((s, i) => { const reached = i <= idx; return (
          <li key={s} className="relative flex gap-4 pb-6 last:pb-0">
            {i < STEPS.length - 1 && <span aria-hidden className="absolute left-[11px] top-6 h-[calc(100%-1.25rem)] w-px" style={{ background: i < idx ? 'var(--accent)' : 'var(--border-strong)' }} />}
            <span aria-hidden className="relative mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full text-[11px]" style={{ background: reached ? 'var(--accent)' : 'transparent', color: 'var(--on-accent)', boxShadow: reached ? 'none' : 'inset 0 0 0 2px var(--border-strong)' }}>{reached ? '✓' : ''}</span>
            <div><div className={reached ? 'font-semibold' : 'muted'}>{s}{i === idx && <span className="sr-only"> (current)</span>}</div><div className="tnum muted text-xs">{reached && when[i] ? fmt(when[i]) : reached ? 'Time not recorded' : 'Not yet'}</div></div>
          </li>); })}</ol>)}
    </section>
  );
}
