import { useDetectionImage } from '../lib/useDetectionImage';
import { useCallback, useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, X } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth, hasPerm } from '../store/auth';
import { ErrorBox, Panel, Skeleton, StatusNote } from '../components/ui';
import { SEV_COLORS, label } from '../lib/constants';
import type { Rec } from './detection/types';

function Thumb({ id, boxes }: { id: string; boxes: Rec['detections'] }) {
  const { src, missing: miss } = useDetectionImage(id);
  return (
    <div className="relative aspect-[4/3] overflow-hidden rounded-lg" style={{ background: 'var(--border)' }}>
      {miss && <span className="muted absolute inset-0 grid place-items-center text-xs">Image file unavailable</span>}
      {src && <img src={src} alt="Uploaded image under review" className="h-full w-full object-cover" />}
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-hidden>
        {boxes.filter((b) => b.review === 'pending').map((b, i) => { const [x1, y1, x2, y2] = b.bboxNorm; const c = b.severity ? SEV_COLORS[b.severity] : '#4fc4ae';
          return <rect key={i} x={x1 * 100} y={y1 * 100} width={(x2 - x1) * 100} height={(y2 - y1) * 100} fill="none" stroke={c} strokeWidth="1.2" vectorEffect="non-scaling-stroke" />; })}
      </svg>
    </div>
  );
}

export default function ReviewQueue() {
  const me = useAuth((s) => s.user); const canReview = hasPerm(me, 'incidents:write'); const qc = useQueryClient();
  const q = useQuery({ queryKey: ['review-queue'], queryFn: () => api<{ items: Rec[]; count: number }>('/detections/review-queue?limit=24') });
  const [sel, setSel] = useState<Set<string>>(new Set()); const [cursor, setCursor] = useState(0);
  const items = q.data?.items ?? [];

  const bulk = useMutation({
    mutationFn: (v: { ids: string[]; status: 'confirmed' | 'rejected' }) => api<{ updated: number; boxes: number }>('/detections/review-bulk', { method: 'POST', body: { items: v.ids.map((id) => ({ id, status: v.status })) } }),
    onSuccess: () => { setSel(new Set()); ['review-queue', 'det-stats', 'det-analytics', 'detections'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); },
  });
  const act = useCallback((status: 'confirmed' | 'rejected') => {
    if (!canReview || bulk.isPending) return;
    const ids = sel.size ? [...sel] : items[cursor] ? [items[cursor]._id] : []; if (ids.length) bulk.mutate({ ids, status });
  }, [sel, items, cursor, canReview, bulk]);
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });

  // Keyboard: arrows move, Space selects, C confirms, R rejects, A selects all.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement; if (t.closest('input,select,textarea') || e.metaKey || e.ctrlKey) return;
      if (e.key === 'ArrowRight') setCursor((c) => Math.min(c + 1, items.length - 1));
      else if (e.key === 'ArrowLeft') setCursor((c) => Math.max(c - 1, 0));
      else if (e.key === 'ArrowDown') setCursor((c) => Math.min(c + 3, items.length - 1));
      else if (e.key === 'ArrowUp') setCursor((c) => Math.max(c - 3, 0));
      else if (e.key === ' ' && items[cursor]) { e.preventDefault(); toggle(items[cursor]._id); }
      else if (e.key.toLowerCase() === 'c') act('confirmed');
      else if (e.key.toLowerCase() === 'r') act('rejected');
      else if (e.key.toLowerCase() === 'a') setSel(new Set(items.map((i) => i._id)));
      else if (e.key === 'Escape') setSel(new Set());
    };
    window.addEventListener('keydown', on); return () => window.removeEventListener('keydown', on);
  }, [items, cursor, act]);
  useEffect(() => { if (cursor >= items.length) setCursor(Math.max(0, items.length - 1)); }, [items.length, cursor]);

  if (q.isLoading) return <div className="grid gap-4 sm:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-60" />)}</div>;
  if (q.error) return <ErrorBox message={(q.error as Error).message} onRetry={() => q.refetch()} />;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1>Review queue</h1><p className="muted mt-1 max-w-2xl text-sm">Model detections waiting for a person. Confirming marks boxes as correct; rejecting marks them as false positives. Nothing becomes an incident until you confirm it and create one from the Detection Studio.</p></div>
        {canReview && <div className="flex items-center gap-2">
          <span className="muted text-sm">{sel.size ? `${sel.size} selected` : 'Acting on the highlighted image'}</span>
          <button className="btn btn-ghost" disabled={bulk.isPending || !items.length} onClick={() => act('rejected')}><X size={15} />Reject</button>
          <button className="btn" disabled={bulk.isPending || !items.length} onClick={() => act('confirmed')}><Check size={15} />Confirm</button></div>}
      </div>
      {!canReview && <Panel><p className="text-sm text-amber-500">Your role can view this queue but not record reviews.</p></Panel>}
      {bulk.error && <p role="alert" className="text-sm text-red-500">{(bulk.error as Error).message}</p>}
      {bulk.isSuccess && <p role="status" className="text-sm" style={{ color: 'var(--accent)' }}>Recorded {bulk.data.boxes} box review(s) on {bulk.data.updated} image(s).</p>}
      {items.length === 0 ? <Panel><StatusNote status="queue_empty" note="No unreviewed detections. New analyses from the Detection Studio appear here." /></Panel> : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {items.map((d, i) => { const pend = d.detections.filter((x) => x.review === 'pending'); const on = sel.has(d._id);
              return (
                <div key={d._id} role="button" tabIndex={0} aria-pressed={on} onClick={() => { setCursor(i); toggle(d._id); }} onKeyDown={(e) => { if (e.key === 'Enter') toggle(d._id); }}
                  className="glass cursor-pointer p-3 text-left" style={{ outline: i === cursor ? '2px solid var(--accent)' : on ? '2px solid color-mix(in srgb, var(--accent) 50%, transparent)' : 'none', outlineOffset: 2 }}>
                  <Thumb id={d._id} boxes={d.detections} />
                  <div className="mt-2 flex items-center justify-between text-sm"><span className="truncate font-medium">{d.originalName ?? 'Image'}</span>{on && <Check size={15} style={{ color: 'var(--accent)' }} />}</div>
                  <div className="muted mt-0.5 flex flex-wrap gap-x-3 text-xs"><span>{pend.length} to review</span><span>{[...new Set(pend.map((p) => label(p.label)))].slice(0, 3).join(', ')}</span><span>{new Date(d.createdAt).toLocaleDateString()}</span></div>
                </div>); })}
          </div>
          <p className="muted text-xs">Shortcuts: ←→↑↓ move · Space select · A select all · C confirm · R reject · Esc clear. Opens the first 24 oldest images.</p>
        </>)}
    </div>
  );
}
