import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, qs, type Paged } from '../lib/api';
import { Badge, ErrorBox, Pager, Panel, Skeleton } from '../components/ui';
import { SEV_COLORS } from '../lib/constants';
import { useLive } from '../store/live';

type N = { _id: string; type: string; severity: string; title: string; body?: string; link?: string; readAt?: string; createdAt: string };
export default function Notifications() {
  const qc = useQueryClient(); const [page, setPage] = useState(1); const [unreadOnly, setUnreadOnly] = useState(false);
  const setUnread = useLive((s) => s.setUnread);
  const list = useQuery({ queryKey: ['notifications', page, unreadOnly], queryFn: () => api<Paged<N>>(`/notifications${qs({ page, limit: 15, unread: unreadOnly ? 'true' : undefined })}`) });
  const sync = async () => { await qc.invalidateQueries({ queryKey: ['notifications'] }); setUnread((await api<{ count: number }>('/notifications/unread-count')).count); };
  const read = useMutation({ mutationFn: (id: string) => api(`/notifications/${id}/read`, { method: 'POST' }), onSuccess: sync });
  const toast = useLive((s) => s.toast);
  const undo = (ids: string[]) => api('/notifications/mark-unread', { method: 'POST', body: { ids } }).then(sync);
  const all = useMutation({
    mutationFn: () => api<{ updated: number; ids: string[] }>('/notifications/read-all', { method: 'POST' }),
    onSuccess: async (r) => { await sync(); if (r.updated > 0) toast({ id: 'undo-read', title: `${r.updated} marked as read`, severity: 'info', ttl: 8000, action: { label: 'Undo', run: () => { void undo(r.ids); } } }); },
  });
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-2xl font-bold">Notifications</h1><p className="muted text-sm">Alerts addressed to you or your role. Kept for 90 days.</p></div>
        <div className="flex items-center gap-3 text-sm">
          <label className="flex items-center gap-2"><input type="checkbox" checked={unreadOnly} onChange={(e) => { setUnreadOnly(e.target.checked); setPage(1); }} />Unread only</label>
          <button className="btn btn-ghost" onClick={() => all.mutate()} disabled={all.isPending}>Mark all read</button>
        </div>
      </div>
      <Panel>
        {list.isLoading ? <Skeleton className="h-40" /> : list.error ? <ErrorBox message={(list.error as Error).message} onRetry={() => list.refetch()} /> : list.data!.items.length === 0 ? <p className="muted py-8 text-center text-sm">{unreadOnly ? 'No unread notifications.' : 'No notifications yet.'}</p> : (
          <ul className="divide-y" style={{ borderColor: 'var(--border)' }}>
            {list.data!.items.map((n) => (
              <li key={n._id} className="flex items-start gap-3 py-3 text-sm" style={{ opacity: n.readAt ? 0.6 : 1 }}>
                <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: SEV_COLORS[n.severity] ?? 'var(--accent)' }} aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className={n.readAt ? '' : 'font-semibold'}>{n.link ? <Link to={n.link} onClick={() => !n.readAt && read.mutate(n._id)} className="hover:underline">{n.title}</Link> : n.title}</div>
                  {n.body && <div className="muted text-xs">{n.body}</div>}
                  <div className="muted text-xs">{new Date(n.createdAt).toLocaleString()}</div>
                </div>
                <Badge text={n.severity} color={SEV_COLORS[n.severity]} />
                {!n.readAt && <button className="btn btn-ghost !py-1" onClick={() => read.mutate(n._id)}>Mark read</button>}
              </li>))}
          </ul>)}
        {list.data && <Pager page={page} limit={list.data.limit} total={list.data.total} onPage={setPage} />}
      </Panel>
    </div>
  );
}
