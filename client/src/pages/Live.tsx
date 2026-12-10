import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { Badge, Panel, Stat } from '../components/ui';
import { SEV_COLORS } from '../lib/constants';
import Cameras from './live/Cameras';
import RecentDetections from './live/RecentDetections';
import { useLive } from '../store/live';

type Status = { realtime: { transport: string; connectedClients: number }; redis: string; queues: { mode: string; workers?: string; note?: string; stats?: Record<string, Record<string, number>> }; detectionsInFlight: number };
const TYPE_LABEL: Record<string, string> = { 'incident.created': 'Incident', 'incident.status': 'Incident', 'asset.risk_escalated': 'Risk', 'maintenance.proposed': 'Maintenance', 'detection.completed': 'Detection', 'detection.failed': 'Detection' };

export default function Live() {
  const { events, status } = useLive();
  const st = useQuery({ queryKey: ['live-status'], queryFn: () => api<Status>('/live/status'), refetchInterval: 10_000 });
  const q = st.data?.queues; const detect = q?.stats?.detect; const notify = q?.stats?.notify;
  return (
    <div className="space-y-6">
      <div><h1 className="text-2xl font-bold">Live Monitoring</h1><p className="muted text-sm">Events published by this platform as they happen. Nothing here is simulated: an empty feed means nothing has happened yet.</p></div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Your connection" value={status === 'online' ? 'Live' : status === 'connecting' ? 'Connecting' : 'Offline'} tone={status === 'online' ? 'good' : 'warn'} hint="Socket.IO" />
        <Stat label="Connected clients" value={st.data?.realtime.connectedClients ?? '—'} hint="this API instance" />
        <Stat label="Analyses in flight" value={st.data?.detectionsInFlight ?? '—'} hint="queued or processing" />
        <Stat label="Failed jobs" value={st.data && q?.mode === 'bullmq' ? (detect?.failed ?? 0) + (notify?.failed ?? 0) : '—'} tone={(detect?.failed ?? 0) + (notify?.failed ?? 0) > 0 ? 'danger' : 'default'} hint="retained for inspection" />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Activity feed" className="lg:col-span-2">
          {events.length === 0 ? <p className="muted py-8 text-center text-sm">No events in the last 7 days.</p> : (
            <ul className="divide-y" style={{ borderColor: 'var(--border)' }}>
              {events.map((e) => (
                <li key={e.id} className="flex items-start gap-3 py-2.5 text-sm">
                  <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: SEV_COLORS[e.severity] ?? 'var(--accent)' }} aria-hidden />
                  <div className="min-w-0 flex-1">{e.link ? <Link to={e.link} className="hover:underline">{e.title}</Link> : e.title}<div className="muted text-xs">{new Date(e.at).toLocaleString()}</div></div>
                  <Badge text={TYPE_LABEL[e.type] ?? e.type} />
                </li>))}
            </ul>)}
        </Panel>
        <Panel title="Infrastructure status">
          <div className="space-y-3 text-sm">
            <div className="flex items-center justify-between">Redis <Badge text={st.data?.redis ?? 'unknown'} color={st.data?.redis === 'up' ? '#10b981' : st.data?.redis === 'down' ? '#ef4444' : '#f59e0b'} /></div>
            <div className="flex items-center justify-between">Job queue <Badge text={q?.mode ?? '—'} color={q?.mode === 'bullmq' ? '#10b981' : '#f59e0b'} /></div>
            {q?.mode === 'inline' && <p className="muted text-xs">{q.note}</p>}
            {q?.mode === 'bullmq' && (['detect', 'notify'] as const).map((n) => (
              <div key={n} className="rounded-lg border p-2 text-xs" style={{ borderColor: 'var(--border)' }}>
                <div className="mb-1 font-semibold capitalize">{n} queue · workers {q.workers === 'in_process' ? 'in API process' : 'external'}</div>
                <div className="muted font-mono">waiting {q.stats?.[n]?.waiting ?? 0} · active {q.stats?.[n]?.active ?? 0} · failed {q.stats?.[n]?.failed ?? 0} · done {q.stats?.[n]?.completed ?? 0}</div>
              </div>))}
          </div>
        </Panel>
      </div>
      <div className="grid gap-4 lg:grid-cols-2"><Cameras /><RecentDetections /></div>
    </div>
  );
}
