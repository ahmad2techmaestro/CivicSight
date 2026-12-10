import { type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'framer-motion';

export const Panel = ({ title, action, children, className = '' }: { title?: string; action?: ReactNode; children: ReactNode; className?: string }) => (
  <section className={`glass p-5 sm:p-6 ${className}`}>
    {(title || action) && <header className="mb-4 flex items-center justify-between gap-3"><h3 className="text-[15px] font-semibold tracking-tight">{title}</h3>{action}</header>}
    {children}
  </section>
);

/** KPI tile. `feature` fills it with the accent (the reference's green headline tile). */
export const Stat = ({ label, value, hint, tone = 'default', delay = 0, feature = false }: { label: string; value: ReactNode; hint?: string; tone?: 'default' | 'warn' | 'danger' | 'good'; delay?: number; feature?: boolean }) => {
  const color = { default: 'var(--accent)', warn: 'var(--warn)', danger: 'var(--bad)', good: 'var(--good)' }[tone];
  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay, duration: 0.25 }} className="glass glass-hover relative overflow-hidden p-4 sm:p-5"
      style={feature ? { background: 'linear-gradient(135deg, color-mix(in srgb, var(--accent) 92%, white), var(--accent-2))', color: 'var(--on-accent)', borderColor: 'transparent' } : undefined}>
      <div className="flex items-center gap-2 text-[13px]" style={feature ? { opacity: .85 } : { color: 'var(--muted)' }}>{!feature && <i className="h-2 w-2 rounded-full" style={{ background: color }} />}{label}</div>
      <div className="tnum mt-3 text-[2rem] font-light leading-none tracking-tight">{value}</div>
      {hint && <div className="mt-2 text-xs" style={feature ? { opacity: .8 } : { color: 'var(--muted)' }}>{hint}</div>}
    </motion.div>
  );
};

export const StatusNote = ({ status, note }: { status: string; note?: string }) => (
  <div className="rounded-2xl p-4 text-sm" style={{ background: 'var(--chip)', boxShadow: 'inset 0 0 0 1px var(--border)' }}>
    <span className="rounded-full px-2.5 py-0.5 font-mono text-[11px]" style={/not|^no_|restricted|error|unavailable/.test(status) ? { background: 'color-mix(in srgb, var(--warn) 18%, transparent)', color: 'color-mix(in srgb, var(--warn) 80%, var(--text))' } : { background: 'color-mix(in srgb, var(--accent) 14%, transparent)', color: 'color-mix(in srgb, var(--accent) 80%, var(--text))' }}>{status.replace(/_/g, ' ')}</span>
    {note && <p className="muted mt-2">{note}</p>}
  </div>
);

export const ErrorBox = ({ message, onRetry }: { message: string; onRetry?: () => void }) => (
  <div role="alert" className="glass p-5 text-sm"><p className="font-semibold text-red-500">Something went wrong</p><p className="muted mt-1">{message}</p>
    {onRetry && <button className="btn btn-ghost mt-3" onClick={onRetry}>Retry</button>}</div>
);
export const Skeleton = ({ className = '' }: { className?: string }) => <div className={`animate-pulse rounded-lg ${className}`} style={{ background: 'var(--border)' }} />;

export const Badge = ({ text, color = '#64748b' }: { text: string; color?: string }) => (
  <span className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium" style={{ background: `color-mix(in srgb, ${color} 16%, transparent)`, color: `color-mix(in srgb, ${color} 78%, var(--text))` }}>
    <i className="h-1.5 w-1.5 rounded-full" style={{ background: color }} />{text.replace(/_/g, ' ')}</span>
);
// Portalled to <body>: the page transition creates a stacking context, which would otherwise trap the overlay under the floating dock.
export const Modal = ({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) => createPortal(
  <div className="fixed inset-0 z-[55] grid place-items-center bg-[color-mix(in_srgb,var(--text)_35%,transparent)] p-4 backdrop-blur-md" onMouseDown={onClose} role="dialog" aria-modal="true" aria-label={title}>
    <div className="glass max-h-[90vh] w-full max-w-lg overflow-y-auto p-6" style={{ background: 'var(--panel-solid)' }} onMouseDown={(e) => e.stopPropagation()}>
      <div className="mb-4 flex items-center justify-between"><h2 className="display text-2xl">{title}</h2><button className="btn btn-ghost !px-2 !py-1" onClick={onClose} aria-label="Close">✕</button></div>
      {children}
    </div>
  </div>, document.body);
export const Pager = ({ page, limit, total, onPage }: { page: number; limit: number; total: number; onPage: (p: number) => void }) => {
  const pages = Math.max(1, Math.ceil(total / limit));
  return <div className="mt-4 flex items-center justify-between text-sm"><span className="muted">{total} total</span>
    <div className="flex items-center gap-2"><button className="btn btn-ghost !py-1" disabled={page <= 1} onClick={() => onPage(page - 1)}>Prev</button><span>{page} / {pages}</span>
      <button className="btn btn-ghost !py-1" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button></div></div>;
};
