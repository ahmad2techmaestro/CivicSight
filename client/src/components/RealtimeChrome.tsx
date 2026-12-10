import { Link } from 'react-router-dom';
import { Bell, X } from 'lucide-react';
import { useLive } from '../store/live';
import { SEV_COLORS } from '../lib/constants';

export function StatusDot() {
  const status = useLive((s) => s.status);
  const c = status === 'online' ? '#10b981' : status === 'connecting' ? '#f59e0b' : '#ef4444';
  return <span className="inline-flex items-center gap-1.5 text-xs" role="status" aria-label={`Realtime ${status}`}><span className="h-2 w-2 rounded-full" style={{ background: c }} />{status === 'online' ? 'Live' : status === 'connecting' ? 'Connecting' : 'Offline'}</span>;
}
export function Bell_() {
  const unread = useLive((s) => s.unread);
  return (
    <Link to="/notifications" className="btn btn-ghost relative !p-2" aria-label={`Notifications, ${unread} unread`}>
      <Bell size={17} />
      {unread > 0 && <span className="absolute -right-1 -top-1 grid min-w-[18px] place-items-center rounded-full bg-red-500 px-1 text-[10px] font-bold text-white">{unread > 99 ? '99+' : unread}</span>}
    </Link>
  );
}
export function Toasts() {
  const { toasts, dismiss } = useLive();
  return (
    <div className="pointer-events-none fixed right-4 top-20 z-[60] flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className="glass pointer-events-auto flex gap-2 p-3 text-sm" role="alert" style={{ borderLeft: `3px solid ${SEV_COLORS[t.severity] ?? 'var(--accent)'}`, background: 'var(--panel-solid)' }}>
          <div className="min-w-0 flex-1">{t.link ? <Link to={t.link} onClick={() => dismiss(t.id)} className="font-semibold hover:underline">{t.title}</Link> : <div className="font-semibold">{t.title}</div>}{t.body && <div className="muted mt-0.5 text-xs">{t.body}</div>}</div>
          {t.action && <button className="btn !h-7 shrink-0 !px-3 text-xs" onClick={() => { t.action!.run(); dismiss(t.id); }}>{t.action.label}</button>}
          <button aria-label="Dismiss" onClick={() => dismiss(t.id)} className="muted"><X size={14} /></button>
        </div>
      ))}
    </div>
  );
}
