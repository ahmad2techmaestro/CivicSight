import { useDetectionImage } from '../../lib/useDetectionImage';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api, qs, type Paged } from '../../lib/api';
import { Badge, Panel } from '../../components/ui';
import { SEV_COLORS, label } from '../../lib/constants';
import { worst, type Rec } from '../detection/types';

function Thumb({ id }: { id: string }) {
  const { src: s } = useDetectionImage(id);
  return <div className="h-12 w-16 shrink-0 overflow-hidden rounded-md" style={{ background: 'var(--border)' }}>{s && <img src={s} alt="" className="h-full w-full object-cover" />}</div>;
}
export default function RecentDetections() {
  const q = useQuery({ queryKey: ['live-recent'], queryFn: () => api<Paged<Rec>>(`/detections${qs({ limit: 6, status: 'completed' })}`), refetchInterval: 10_000 });
  const items = q.data?.items ?? [];
  return (
    <Panel title="Latest detections" action={<Link to="/detection" className="muted text-xs hover:underline">Open studio</Link>}>
      {items.length === 0 ? <p className="muted text-sm">No analyses yet.</p> : (
        <ul className="space-y-2">{items.map((d) => { const w = worst(d.detections); const n = d.detections.length;
          return (<li key={d._id} className="flex items-center gap-3 text-sm"><Thumb id={d._id} /><div className="min-w-0 flex-1"><div className="truncate">{d.originalName ?? 'Upload'}</div>
            <div className="muted truncate text-xs">{d.kind === 'image' ? `${n} found${n ? `: ${[...new Set(d.detections.map((x) => label(x.label)))].slice(0, 2).join(', ')}` : ''}` : 'video'} · {new Date(d.createdAt).toLocaleTimeString()}{d.gps ? ` · ${d.gps.latitude.toFixed(4)}, ${d.gps.longitude.toFixed(4)}` : ''}</div></div>
            {w && <Badge text={w} color={SEV_COLORS[w]} />}</li>); })}</ul>)}
    </Panel>
  );
}
