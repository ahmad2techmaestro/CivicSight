import { Link, NavLink, Outlet } from 'react-router-dom';
import Logo from '../../components/Logo';

const link = ({ isActive }: { isActive: boolean }) => `rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${isActive ? 'bg-[color-mix(in_srgb,var(--accent)_16%,transparent)] text-[var(--accent)]' : 'muted hover:text-[var(--text)]'}`;
/** Signed-out shell for residents. Lighter than the staff app: one column, big targets, no sidebar. */
export default function PublicLayout() {
  return (
    <div className="app-bg min-h-screen">
      <header className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-4">
        <Link to="/report" className="flex items-center gap-2.5" aria-label="CivicSight, report a problem"><Logo size={32} /><span className="font-semibold tracking-tight">CivicSight</span></Link>
        <nav className="flex items-center gap-1" aria-label="Citizen portal"><NavLink to="/report" className={link}>Report</NavLink><NavLink to="/track" className={link}>Track</NavLink><Link to="/login" className="muted ml-1 hidden px-2 text-xs underline-offset-4 hover:underline sm:inline">Staff sign in</Link></nav>
      </header>
      <main className="mx-auto max-w-3xl px-4 pb-16 pt-4 sm:pt-8"><Outlet /></main>
      <footer className="mx-auto max-w-3xl px-4 pb-10 text-xs muted">Reports are reviewed by city staff during working hours. This service is not for emergencies. <Link to="/login" className="underline underline-offset-4 sm:hidden">Staff sign in</Link></footer>
    </div>
  );
}
