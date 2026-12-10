import { Download, FileText } from 'lucide-react';
import { Badge } from '../../components/ui';
import { SEV_COLORS, label } from '../../lib/constants';
import { SEV_RANK, worst, type Det, type Rec } from './types';

/** Overall status is a transparent rule over reviewed-and-pending boxes, not a model output. */
export function overall(dets: Det[]) {
  const live = dets.filter((d) => d.category !== 'traffic' && d.review !== 'rejected');
  if (!live.length) return { text: 'No defects flagged', color: '#10b981' };
  const w = worst(live) ?? 'low';
  return SEV_RANK[w] >= 3 ? { text: 'Needs attention', color: SEV_COLORS[w] } : { text: 'Minor findings', color: SEV_COLORS[w] };
}

const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
export function toCsv(rec: Rec) {
  const rows: string[][] = [['file', 'frame_time_s', 'class', 'confidence', 'severity_heuristic', 'review', 'x1', 'y1', 'x2', 'y2']];
  const push = (d: Det, t: string) => rows.push([rec.originalName ?? '', t, d.label, d.confidence.toFixed(3), d.severity ?? '', d.review, ...d.bboxNorm.map((n) => n.toFixed(4))]);
  if (rec.kind === 'image') rec.detections.forEach((d) => push(d, '')); else (rec.frames ?? []).forEach((f) => f.detections.forEach((d) => push(d, f.timestampS.toFixed(2))));
  return rows.map((r) => r.map(esc).join(',')).join('\n');
}
export function download(rec: Rec) {
  const u = URL.createObjectURL(new Blob([toCsv(rec)], { type: 'text/csv' })); const a = document.createElement('a');
  a.href = u; a.download = `detections-${(rec.originalName ?? rec._id).replace(/[^\w.-]+/g, '_')}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(u), 1000);
}

export default function Summary({ rec, src }: { rec: Rec; src: string | null }) {
  const dets = rec.kind === 'image' ? rec.detections : (rec.frames ?? []).flatMap((f) => f.detections);
  const by: Record<string, number> = {}; dets.forEach((d) => { by[d.label] = (by[d.label] ?? 0) + 1; });
  const entries = Object.entries(by).sort((a, b) => b[1] - a[1]);
  const avg = dets.length ? dets.reduce((a, d) => a + d.confidence, 0) / dets.length : null; const st = overall(dets);
  const report = () => {
    const w = window.open('', '_blank', 'width=820,height=900'); if (!w) return;
    const h = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
    w.document.write(`<!doctype html><title>Detection report</title><style>body{font:14px system-ui;margin:32px;color:#111}h1{font-size:22px}table{border-collapse:collapse;width:100%;margin-top:12px}td,th{border:1px solid #ccc;padding:6px 8px;text-align:left}img{max-width:100%;border:1px solid #ccc}small{color:#555}</style>
<h1>CivicSight detection report</h1><p><b>${h(rec.originalName ?? 'Upload')}</b> · ${new Date(rec.createdAt).toLocaleString()}<br><small>Model ${h(rec.modelName ?? '')} ${h(rec.modelVersion ?? '')} · overall: ${h(st.text)} (rule-based on heuristic severity)</small></p>
${src && rec.kind === 'image' ? `<img src="${src}" alt="">` : ''}<table><tr><th>Class</th><th>Count</th></tr>${entries.map(([k, v]) => `<tr><td>${h(label(k))}</td><td>${v}</td></tr>`).join('') || '<tr><td colspan=2>No detections</td></tr>'}</table>
<p><small>${dets.length} issues · average model confidence ${avg == null ? 'n/a' : Math.round(avg * 100) + '%'} (a model score, not accuracy). Severity is an uncalibrated heuristic. Model output must be confirmed by a person.</small></p><script>onload=()=>setTimeout(()=>print(),300)</script>`);
    w.document.close();
  };
  return (
    <div className="border-b px-4 py-3 text-sm" aria-label="Detection summary">
      <div className="flex items-center justify-between"><h3 className="text-[15px] font-semibold">Summary</h3><Badge text={st.text} color={st.color} /></div>
      <div className="mt-2 grid grid-cols-2 gap-3"><div><div className="tnum display text-3xl leading-none">{dets.length}</div><div className="muted mt-1 text-xs">issues detected</div></div>
        <div><div className="tnum display text-3xl leading-none">{avg == null ? '–' : `${Math.round(avg * 100)}%`}</div><div className="muted mt-1 text-xs">avg model confidence</div></div></div>
      {entries.length > 0 && <ul className="mt-3 grid grid-cols-2 gap-1.5">{entries.map(([k, v]) => <li key={k} className="flex items-center justify-between rounded-md px-2 py-1 text-xs" style={{ background: 'color-mix(in srgb, var(--accent) 10%, transparent)' }}><span className="capitalize">{label(k)}</span><b className="tnum">{v}</b></li>)}</ul>}
      <div className="mt-3 flex gap-2"><button className="btn btn-ghost !h-8 flex-1 !px-2 text-xs" onClick={() => download(rec)}><Download size={13} />CSV</button><button className="btn btn-ghost !h-8 flex-1 !px-2 text-xs" onClick={report}><FileText size={13} />Report (PDF)</button></div>
    </div>
  );
}
