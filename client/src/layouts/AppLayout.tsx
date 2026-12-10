import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { LayoutGrid, LogOut, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import Scene from '../components/Scene';
import Logo from '../components/Logo';
import Launcher from '../components/Launcher';
import AskPanel from '../components/AskPanel';
import ThemeSwitch from '../components/ThemeSwitch';
import { StatusDot, Bell_, Toasts } from '../components/RealtimeChrome';
import { startRealtime, stopRealtime } from '../lib/realtime';
import { useAuth, hasPerm } from '../store/auth';
import { useAsk } from '../store/ask';
import { NAV, MODULES, MODULE_OF, MODULE_ICON, navFor } from '../lib/nav';
import { authApi } from '../lib/api';

const greeting = () => { const h = new Date().getHours(); return h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const initials = (n = '') => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

export default function AppLayout() {
  const { user, clear } = useAuth(); const nav = useNavigate(); const qc = useQueryClient(); const { pathname } = useLocation();
  const openAsk = useAsk((s) => s.openWith);
  const [launcher, setLauncher] = useState(false); const [menu, setMenu] = useState(false); const [q, setQ] = useState(''); const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => { startRealtime(qc); return stopRealtime; }, [qc]);
  useEffect(() => { setMenu(false); }, [pathname]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setLauncher((v) => !v); } };
    const c = (e: MouseEvent) => { if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenu(false); };
    window.addEventListener('keydown', k); window.addEventListener('mousedown', c); return () => { window.removeEventListener('keydown', k); window.removeEventListener('mousedown', c); };
  }, []);
  const items = useMemo(() => NAV.filter((n) => !n.perm || hasPerm(user, n.perm)), [user]);
  const current = navFor(pathname); const activeModule = current ? MODULE_OF[current.path] : undefined;
  const modules = MODULES.map((m) => ({ m, pages: items.filter((n) => MODULE_OF[n.path] === m) })).filter((x) => x.pages.length);
  const dock = items.filter((n) => MODULE_OF[n.path] === activeModule);
  const canAsk = hasPerm(user, 'dashboard:read');
  const signOut = async () => { try { await authApi.logout(); } finally { clear(); qc.clear(); nav('/login'); } };
  const first = user?.name?.split(' ')[0] ?? '';

  return (
    <div className="app-bg min-h-screen"><Scene />
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[70] focus:rounded-full focus:bg-[var(--btn-bg)] focus:px-4 focus:py-2 focus:text-[var(--btn-fg)]">Skip to content</a>

      <div className="pointer-events-none fixed inset-0 z-30"><div className="relative mx-auto h-full max-w-[1600px]">
        {/* top bar */}
        <header className="pointer-events-auto absolute left-3 right-3 top-3 lg:left-[92px] lg:right-4">
          <div className="float flex h-14 items-center gap-3 rounded-full pl-2 pr-2.5">
            <div ref={menuRef} className="relative shrink-0">
              <button className="flex items-center gap-2.5 rounded-full py-1 pl-1 pr-3 transition-colors hover:bg-[var(--chip)]" onClick={() => setMenu((v) => !v)} aria-haspopup="menu" aria-expanded={menu} aria-label="Account and theme">
                <span className="grid h-10 w-10 place-items-center rounded-full text-sm font-semibold" style={{ background: 'var(--btn-bg)', color: 'var(--btn-fg)' }}>{initials(user?.name)}</span>
                <span className="hidden text-left leading-tight sm:block"><span className="block text-[13px] font-semibold">Welcome, {first}</span><span className="muted block text-[11px]">{user?.role.replace(/_/g, ' ')}</span></span>
              </button>
              {menu && <div role="menu" className="float absolute left-0 top-[3.6rem] z-10 w-72 p-4" style={{ borderRadius: 'var(--r-inner)' }}>
                <div className="truncate text-sm font-semibold">{user?.name}</div><div className="muted truncate text-xs">{user?.email}</div>
                <div className="muted mb-1.5 mt-4 text-xs font-medium">Theme</div><ThemeSwitch />
                <p className="muted mt-4 text-xs">Press <kbd className="rounded px-1 chip">Ctrl</kbd> <kbd className="rounded px-1 chip">K</kbd> to jump to any page.</p>
                <button className="btn btn-ghost mt-4 w-full" onClick={signOut}><LogOut size={15} />Sign out</button></div>}
            </div>
            {canAsk ? (
              <form className="mx-auto flex h-10 min-w-0 max-w-xl flex-1 items-center gap-2.5 rounded-full px-3.5 chip" style={{ boxShadow: 'inset 0 0 0 1px var(--border)' }} onSubmit={(e) => { e.preventDefault(); openAsk(q); setQ(''); }} role="search">
                <span className="orb h-5 w-5 shrink-0" aria-hidden />
                <input className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-[var(--muted)]" placeholder="Ask the city: which roads need repair first?" aria-label="Ask the City Assistant" maxLength={500} value={q} onChange={(e) => setQ(e.target.value)} onFocus={(e) => { if (window.innerWidth < 640) { e.target.blur(); openAsk(); } }} />
                <button type="button" className="muted hidden text-[11px] sm:block" onClick={() => openAsk()} aria-label="Open the assistant panel">Open</button>
              </form>) : <div className="flex-1" />}
            <div className="flex shrink-0 items-center gap-1.5"><span className="hidden md:block"><StatusDot /></span><Bell_ />
              <button className="btn btn-ghost !h-10 !w-10 !p-0 lg:hidden" onClick={() => setLauncher(true)} aria-label="All pages"><Search size={16} /></button></div>
          </div>
        </header>

        {/* left rail: one icon per module */}
        <nav aria-label="Modules" className="pointer-events-auto absolute left-3 top-[84px] hidden max-h-[calc(100%-190px)] lg:block">
          <div className="float flex max-h-full flex-col items-center gap-1 overflow-y-auto overflow-x-visible rounded-full px-2 py-3">
            <Link to="/" className="mb-1.5 grid place-items-center" aria-label="CivicSight home"><Logo size={30} /></Link>
            {modules.map(({ m, pages }) => { const Icon = MODULE_ICON[m]; const on = m === activeModule; return (
              <div key={m} className="group relative">
                <Link to={pages[0].path} aria-label={m} aria-current={on ? 'page' : undefined} className={`grid h-10 w-10 place-items-center rounded-full transition-all ${on ? 'liquid text-[var(--text)]' : 'text-[color-mix(in_srgb,var(--text)_62%,transparent)] hover:bg-[var(--chip)] hover:text-[var(--text)]'}`}><Icon size={18} strokeWidth={on ? 2 : 1.7} /></Link>
                <span role="tooltip" className="float pointer-events-none absolute left-[3.1rem] top-1/2 z-10 -translate-y-1/2 whitespace-nowrap rounded-full px-3 py-1 text-xs font-medium opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">{m}</span>
              </div>); })}
          </div>
        </nav>

        {/* bottom dock: the pages of the current module */}
        <nav aria-label={activeModule ?? 'Pages'} className="pointer-events-auto absolute inset-x-3 bottom-3 flex justify-center lg:bottom-4">
          <div className="float flex max-w-full items-center gap-1 rounded-full p-1.5">
            <div className="flex min-w-0 items-center gap-0.5 overflow-x-auto" style={{ scrollbarWidth: 'none' }}>
              {dock.map(({ path, label }) => (
                <NavLink key={path} to={path} end={path === '/'} className={({ isActive }) => `whitespace-nowrap rounded-full px-4 py-2 text-[13px] transition-colors ${isActive ? 'font-semibold' : 'muted hover:text-[var(--text)]'}`}
                  style={({ isActive }) => (isActive ? { background: 'var(--btn-bg)', color: 'var(--btn-fg)' } : undefined)}>{label}</NavLink>))}
            </div>
            <button className="grid h-10 w-10 shrink-0 place-items-center rounded-full chip transition-colors hover:bg-[var(--inner-fill)]" onClick={() => setLauncher(true)} aria-label="All pages (Ctrl K)" title="All pages (Ctrl K)"><LayoutGrid size={17} /></button>
          </div>
        </nav>
      </div></div>

      <Toasts />
      <div className="mx-auto max-w-[1600px] px-3 pb-28 pt-[84px] lg:pl-[92px] lg:pr-4">
        <main id="main" className="canvas min-h-[calc(100vh-13rem)] p-4 sm:p-6 lg:p-8"><div key={pathname} className="page-morph"><Outlet context={{ greeting: greeting() }} /></div></main>
      </div>
      {launcher && <Launcher items={items} onClose={() => setLauncher(false)} />}
      <AskPanel />
    </div>
  );
}
