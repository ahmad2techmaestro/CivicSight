import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { CircleHelp, Download, Mic, Send } from 'lucide-react';
import { api } from '../lib/api';
import { Badge } from './ui';

type Col = { key: string; label: string };
type Result = { tool: string; title: string; summary: string[]; table?: { columns: Col[]; rows: Record<string, string | number | null>[] }; chart?: { labels: string[]; values: number[]; unit: string }; markdown?: string; facts: Record<string, unknown>; sources: { title: string; publisher: string; sourceUrl: string | null; excerpt: string }[]; notes: string[]; link?: { to: string; label: string } };
type Resp = { lang: 'en' | 'hi'; mode: 'records_only' | 'llm_tool_calling'; plan: { tool: string; args: Record<string, unknown>; via: string } | null; results: Result[]; answer: string | null; answerStatus: string; note: string };
export type Status = { mode: string; llm: 'configured' | 'not_configured'; suggestions: Record<'en' | 'hi', string[]>; tools: { id: string; title: string; description: string; allowed: boolean }[]; note: string };
type Turn = { q: string; r?: Resp; error?: string };
type Lang = 'auto' | 'en' | 'hi';
const LANGS: [Lang, string][] = [['auto', 'Auto'], ['en', 'English'], ['hi', 'हिन्दी']];

function Bars({ c }: { c: NonNullable<Result['chart']> }) {
  const max = Math.max(1, ...c.values);
  return (<ul className="space-y-1.5" aria-label={`Chart in ${c.unit}`}>{c.labels.map((l, i) => (
    <li key={l + i} className="grid grid-cols-[minmax(0,10rem)_1fr_3.5rem] items-center gap-3 text-xs">
      <span className="truncate" title={l}>{l}</span>
      <span className="h-2 rounded-full" style={{ background: 'var(--border)' }}><span className="block h-2 rounded-full" style={{ width: `${(c.values[i] / max) * 100}%`, background: 'var(--accent)' }} /></span>
      <span className="tnum text-right">{c.values[i].toLocaleString('en-IN')}</span></li>))}</ul>);
}
const download = (name: string, text: string) => { const u = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' })); const a = document.createElement('a'); a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 5000); };

function Card({ r }: { r: Result }) {
  return (
    <article className="rounded-xl border p-4" style={{ borderColor: 'var(--border)' }}>
      <header className="mb-2 flex flex-wrap items-center gap-2"><h4 className="text-sm font-semibold">{r.title}</h4><Badge text="from records" color="#10b981" />
        {r.link && <Link to={r.link.to} className="ml-auto text-xs underline underline-offset-2" style={{ color: 'var(--accent)' }}>{r.link.label}</Link>}</header>
      {r.summary.length > 0 && <ul className="mb-3 space-y-1 text-sm">{r.summary.map((s, i) => <li key={i}>{s}</li>)}</ul>}
      {r.chart && <div className="mb-3"><Bars c={r.chart} /></div>}
      {r.table && r.table.rows.length > 0 && (
        <div className="overflow-x-auto"><table className="w-full text-left text-xs"><thead><tr>{r.table.columns.map((c) => <th key={c.key} className="muted whitespace-nowrap pb-1.5 pr-4 font-medium">{c.label}</th>)}</tr></thead>
          <tbody>{r.table.rows.map((row, i) => <tr key={i} className="border-t" style={{ borderColor: 'var(--border)' }}>{r.table!.columns.map((c) => <td key={c.key} className="tnum py-1.5 pr-4 align-top">{row[c.key] ?? <span className="muted">—</span>}</td>)}</tr>)}</tbody></table></div>)}
      {r.markdown && <div className="mt-2"><pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-lg p-3 text-xs" style={{ background: 'color-mix(in srgb, var(--panel-solid) 70%, transparent)' }}>{r.markdown}</pre>
        <button className="btn btn-ghost mt-2 !h-8" onClick={() => download(`${r.tool}.md`, r.markdown!)}><Download size={14} />Download report (.md)</button></div>}
      {r.sources.length > 0 && <div className="mt-3"><div className="muted mb-1 text-xs font-medium">Quoted from the research library</div>
        <ul className="space-y-1.5 text-xs">{r.sources.map((s, k) => <li key={k}><b>{s.title}</b> <span className="muted">{s.publisher}</span><blockquote className="muted mt-0.5 border-l-2 pl-2" style={{ borderColor: 'var(--border-strong)' }}>{s.excerpt}…</blockquote></li>)}</ul></div>}
      {r.notes.length > 0 && <ul className="muted mt-3 space-y-0.5 text-xs">{r.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
    </article>);
}

export function Ask({ status, compact = false, seed }: { status: Status; compact?: boolean; seed?: { text: string; nonce: number } | null }) {
  const [turns, setTurns] = useState<Turn[]>([]); const [q, setQ] = useState(''); const [lang, setLang] = useState<Lang>('auto'); const end = useRef<HTMLDivElement>(null);
  const [listening, setListening] = useState(false); const [help, setHelp] = useState(false); const field = useRef<HTMLInputElement>(null);
  const ask = useMutation({
    mutationFn: (v: { question: string; context: Resp['plan'] }) => api<Resp>('/assistant/ask', { method: 'POST', body: { question: v.question, lang, context: v.context ? { tool: v.context.tool, args: v.context.args } : null } }),
    onSuccess: (r) => setTurns((t) => t.map((x, i) => (i === t.length - 1 ? { ...x, r } : x))),
    onError: (e) => setTurns((t) => t.map((x, i) => (i === t.length - 1 ? { ...x, error: (e as Error).message } : x))),
  });
  const last = [...turns].reverse().find((t) => t.r?.plan)?.r?.plan ?? null;
  const send = (text: string) => { const v = text.trim(); if (v.length < 2 || ask.isPending) return; setTurns((t) => [...t, { q: v }]); setQ(''); ask.mutate({ question: v, context: last }); };
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, [turns]);
  const seen = useRef(0);
  // The top command bar hands its question over through `seed`; each nonce is sent once.
  useEffect(() => { if (seed && seed.nonce !== seen.current) { seen.current = seed.nonce; send(seed.text); } // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed]);
  // Browser speech recognition (Chrome/Edge/Safari). Not available everywhere, so the mic only appears when it is.
  const SR = typeof window !== 'undefined' ? ((window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition) : undefined; // eslint-disable-line @typescript-eslint/no-explicit-any
  const listen = () => {
    if (!SR || listening) return;
    const rec = new SR(); rec.lang = lang === 'hi' ? 'hi-IN' : 'en-IN'; rec.interimResults = false;
    rec.onresult = (e: any) => setQ(String(e.results?.[0]?.[0]?.transcript ?? '').slice(0, 500)); // eslint-disable-line @typescript-eslint/no-explicit-any
    rec.onend = () => { setListening(false); field.current?.focus(); }; rec.onerror = () => setListening(false);
    setListening(true); rec.start();
  };
  const sug = status.suggestions[lang === 'hi' ? 'hi' : 'en'];
  return (
    <div className={compact ? 'flex h-full min-h-0 flex-col' : ''}>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div role="radiogroup" aria-label="Answer language" className="inline-flex rounded-lg border p-0.5" style={{ borderColor: 'var(--border-strong)' }}>
          {LANGS.map(([k, l]) => <button key={k} role="radio" aria-checked={lang === k} onClick={() => setLang(k)} className="rounded-md px-3 py-1 text-xs font-medium transition-colors" style={lang === k ? { background: 'var(--accent)', color: 'var(--on-accent)' } : { color: 'var(--muted)' }}>{l}</button>)}</div>
        <span className="muted text-xs">{status.llm === 'configured' ? 'Language model on: it picks the tools and words the answer.' : 'No language model: answers are built from records only.'}</span>
      </div>
      <div className={`space-y-5 overflow-y-auto pr-1 ${compact ? 'min-h-0 flex-1' : 'max-h-[56vh] min-h-[240px]'}`} aria-live="polite">
        {turns.length === 0 && <div className={compact ? 'grid h-full place-content-center px-1 text-center' : ''}>
          {compact && <><span className="orb mx-auto mb-4 h-12 w-12" aria-hidden /><h3 className="text-[22px] font-light leading-tight">Hi, I'm your<br />City Assistant.</h3>
            <p className="muted mx-auto mt-3 max-w-[22rem] text-[13px] leading-relaxed">{status.llm === 'configured' ? 'I read your platform records, pick the right tool and explain what I find.' : 'I read your platform records and show what they say: tables, scores and open work orders. No language model is writing these answers.'}</p></>}
          {!compact && <p className="muted mb-3 text-sm">{lang === 'hi' ? 'इनमें से कोई एक पूछें:' : 'Ask in English, Hindi or Hinglish. For example:'}</p>}
          <div className={`flex flex-wrap gap-2 ${compact ? 'mt-5 justify-center' : ''}`}>{sug.map((s) => <button key={s} className="btn btn-ghost !h-auto !whitespace-normal !py-1.5 text-left text-xs" onClick={() => send(s)}>{s}</button>)}</div></div>}
        {turns.map((t, i) => (
          <div key={i} className="space-y-2.5 text-sm">
            <div className="ml-auto w-fit max-w-[85%] rounded-xl px-3 py-2" style={{ background: 'color-mix(in srgb, var(--accent) 16%, transparent)' }}>{t.q}</div>
            {!t.r && !t.error && <div className="muted text-xs">Reading the records…</div>}
            {t.error && <p role="alert" className="text-red-500">{t.error}</p>}
            {t.r && <>
              {t.r.answer && <div><p className="whitespace-pre-wrap">{t.r.answer}</p><p className="muted mt-1 text-xs">Written by a language model; sentences with numbers not found in the records are removed.</p></div>}
              {t.r.results.map((r, k) => <Card key={k} r={r} />)}
              {t.r.results.length === 0 && <p className="muted">{t.r.note || 'Nothing matched.'}</p>}
              {t.r.results.length > 0 && t.r.note && <p className="muted text-xs">{t.r.note}</p>}
              {t.r.plan && <p className="muted text-xs">Tool used: <code>{t.r.plan.tool}</code>{t.r.plan.via ? ` (${t.r.plan.via.replace(/_/g, ' ')})` : ''}. A follow-up such as “what about bridges?” reuses it.</p>}
            </>}
          </div>))}
        <div ref={end} />
      </div>
      {help && <ul className="mt-3 max-h-40 space-y-1 overflow-y-auto rounded-xl p-3 text-xs chip">{status.tools.map((t) => <li key={t.id} className={t.allowed ? '' : 'muted line-through'}><b>{t.title}</b> <span className="muted">{t.allowed ? t.description : 'not allowed for your role'}</span></li>)}</ul>}
      <form className="mt-4 flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); send(q); }}>
        <button type="button" className={`btn btn-ghost !h-10 !w-10 shrink-0 !p-0 ${help ? 'liquid' : ''}`} onClick={() => setHelp((v) => !v)} aria-label="What can I ask?" aria-pressed={help}><CircleHelp size={16} /></button>
        <input ref={field} className="input" maxLength={500} placeholder={listening ? 'Listening…' : lang === 'hi' ? 'सवाल लिखें…' : 'Ask about roads, issues, budget, SLA…'} aria-label="Question" value={q} onChange={(e) => setQ(e.target.value)} />
        {SR && <button type="button" className={`btn btn-ghost !h-10 !w-10 shrink-0 !p-0 ${listening ? 'liquid' : ''}`} onClick={listen} aria-label="Speak your question" title="Speak your question"><Mic size={16} /></button>}
        <button className="btn shrink-0" disabled={ask.isPending || q.trim().length < 2}><Send size={15} /><span className="hidden sm:inline">{lang === 'hi' ? 'पूछें' : 'Ask'}</span></button></form>
    </div>);
}

