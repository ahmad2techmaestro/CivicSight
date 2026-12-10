import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search } from 'lucide-react';
import { MODULES, MODULE_OF, type NavItem } from '../lib/nav';

/** Every page in one searchable sheet (Ctrl/Cmd+K). The only way to reach all pages on a phone. */
export default function Launcher({ items, onClose }: { items: NavItem[]; onClose: () => void }) {
  const nav = useNavigate(); const [q, setQ] = useState(''); const [i, setI] = useState(0); const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const groups = useMemo(() => MODULES.map((m) => ({ m, list: items.filter((n) => MODULE_OF[n.path] === m && (!q || `${n.label} ${m}`.toLowerCase().includes(q.toLowerCase()))) })).filter((g) => g.list.length), [items, q]);
  const flat = groups.flatMap((g) => g.list);
  const go = (p: string) => { nav(p); onClose(); };
  return (
    <div className="fixed inset-0 z-[57] grid place-items-start justify-center bg-[color-mix(in_srgb,var(--text)_30%,transparent)] p-3 pt-[8vh] backdrop-blur-md" onMouseDown={onClose} role="dialog" aria-modal="true" aria-label="All pages">
      <div className="float w-full max-w-2xl overflow-hidden" style={{ borderRadius: 'calc(var(--r) + 4px)' }} onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => { if (e.key === 'Escape') onClose(); else if (e.key === 'ArrowDown') { e.preventDefault(); setI((x) => Math.min(flat.length - 1, x + 1)); } else if (e.key === 'ArrowUp') { e.preventDefault(); setI((x) => Math.max(0, x - 1)); } else if (e.key === 'Enter' && flat[i]) go(flat[i].path); }}>
        <div className="flex items-center gap-3 border-b px-5 py-3.5" style={{ borderColor: 'var(--border)' }}><Search size={17} className="muted" aria-hidden />
          <input ref={ref} className="min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-[var(--muted)]" placeholder="Jump to a page" aria-label="Search pages" value={q} onChange={(e) => { setQ(e.target.value); setI(0); }} /><kbd className="muted rounded-md px-1.5 py-0.5 text-[11px] chip">Esc</kbd></div>
        <div className="max-h-[62vh] overflow-y-auto p-3">
          {groups.length === 0 && <p className="muted p-6 text-center text-sm">No page matches “{q}”.</p>}
          {groups.map((g) => <section key={g.m} className="mb-2" aria-label={g.m}><h3 className="muted px-3 pb-1 pt-2 text-[11px] font-medium">{g.m}</h3>
            <ul className="grid gap-1 sm:grid-cols-2">{g.list.map(({ path, label, icon: Icon }) => { const active = flat[i]?.path === path; return (
              <li key={path}><button onClick={() => go(path)} onMouseEnter={() => setI(flat.findIndex((x) => x.path === path))} className="flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left text-sm transition-colors" style={active ? { background: 'var(--inner-fill)', boxShadow: 'inset 0 0 0 1px var(--border-strong)' } : undefined}>
                <span className="grid h-8 w-8 place-items-center rounded-full chip"><Icon size={16} strokeWidth={1.7} /></span>{label}</button></li>); })}</ul></section>)}
        </div>
      </div>
    </div>
  );
}
