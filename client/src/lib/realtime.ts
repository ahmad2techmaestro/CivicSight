import { io, type Socket } from 'socket.io-client';
import type { QueryClient } from '@tanstack/react-query';
import { useAuth } from '../store/auth';
import { useLive } from '../store/live';
import { api, refresh } from './api';
import { emitLiveChange } from './bus';

let socket: Socket | null = null;
const INVALIDATE: Record<string, string[]> = {
  'incident.created': ['incidents', 'dashboard', 'map', 'twin'], 'incident.status': ['incidents', 'dashboard', 'map', 'twin'],
  'asset.risk_escalated': ['assets', 'dashboard'], 'maintenance.proposed': ['maintenance'],
  'evidence.added': ['evidence'], 'geofence.entry': ['zones', 'twin'],
  'detection.completed': ['detections', 'detection', 'det-stats', 'dashboard'], 'detection.failed': ['detections', 'detection'],
};

/** Opens one authenticated Socket.IO connection. The token is read on every (re)connect; the server drops sockets at access-token
 *  expiry, so we refresh the token first and reconnect rather than staying on a stale identity. */
export function startRealtime(qc: QueryClient) {
  if (socket) return;
  if (import.meta.env.VITE_REALTIME === 'off') return;   // hosts without WebSocket support (e.g. API on Vercel functions): stay in the offline state, no retry loop
  const live = useLive.getState();
  live.setStatus('connecting');
  socket = io({ path: '/socket.io', transports: ['websocket', 'polling'], auth: (cb) => cb({ token: useAuth.getState().accessToken }), reconnectionDelay: 1000, reconnectionDelayMax: 15000 });
  socket.on('system:hello', () => useLive.getState().setStatus('online'));
  socket.on('disconnect', (reason) => {
    useLive.getState().setStatus('offline');
    if (reason === 'io server disconnect') refresh().then((ok) => { if (ok) socket?.connect(); });
  });
  socket.on('connect_error', (err) => {
    useLive.getState().setStatus('offline');
    if (err.message === 'unauthorized') refresh().then((ok) => { if (ok) setTimeout(() => socket?.connect(), 500); });
  });
  socket.on('live:event', (e) => { useLive.getState().addEvent(e); (INVALIDATE[e.type] ?? []).forEach((k) => qc.invalidateQueries({ queryKey: [k] })); if (/^(incident|asset|geofence|maintenance)\./.test(e.type)) emitLiveChange(); });
  // The digital twin's change feed: one message per recorded change to an asset.
  socket.on('twin:change', () => { qc.invalidateQueries({ queryKey: ['twin'] }); qc.invalidateQueries({ queryKey: ['assets'] }); emitLiveChange(); });
  socket.on('notification:new', (n) => {
    const s = useLive.getState(); s.bump(); s.toast({ id: n.id, title: n.title, body: n.body, severity: n.severity, link: n.link });
    qc.invalidateQueries({ queryKey: ['notifications'] });
    setTimeout(() => useLive.getState().dismiss(n.id), 8000);
  });
  // Initial state comes from the API (the socket only delivers what happens from now on).
  api<{ count: number }>('/notifications/unread-count').then((r) => useLive.getState().setUnread(r.count)).catch(() => {});
  api<{ items: any[] }>('/live/recent').then((r) => useLive.getState().setEvents(r.items.map((e) => ({ id: e._id, type: e.type, severity: e.severity, title: e.title, link: e.link, at: e.createdAt, data: e.data })))).catch(() => {});
}
export function stopRealtime() { socket?.close(); socket = null; useLive.getState().reset(); }
