import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Film, ImageIcon, ScanSearch } from 'lucide-react';
import { api, apiBlobUrl, apiForm, qs, type Paged } from '../lib/api';
import { useAuth, hasPerm } from '../store/auth';
import { Badge, ErrorBox, Pager, Skeleton } from '../components/ui';
import { SEV_COLORS, label } from '../lib/constants';
import Canvas from './detection/Canvas';
import Timeline from './detection/Timeline';
import { Findings } from './detection/Findings';
import Summary from './detection/Summary';
import InputPanel from './detection/InputPanel';
import { Compare } from './detection/Compare';
import { Coverage } from './detection/Coverage';
import { worst, type Box, type Det, type ModelsResp, type Rec } from './detection/types';

const boxFor = (d: Det, key: string): Box => ({ key, bboxNorm: d.bboxNorm, polygon: d.polygonNorm, color: d.severity ? SEV_COLORS[d.severity] : '#4fc4ae', text: `${label(d.label)} ${(d.confidence * 100).toFixed(0)}%`, rejected: d.review === 'rejected' });

export default function DetectionStudio() {
  const me = useAuth((s) => s.user); const qc = useQueryClient(); const canRun = hasPerm(me, 'detections:run');
  const [page, setPage] = useState(1); const [selected, setSelected] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(null); const [queued, setQueued] = useState<File[]>([]); const [batch, setBatch] = useState<{ name: string; state: 'waiting' | 'running' | 'done' | 'failed'; error?: string }[]>([]); const [preview, setPreview] = useState<string | null>(null);
  const [mmPerPixel, setMmPerPixel] = useState('');
  const [modelId, setModelId] = useState<string | null>(null); const [minConf, setMinConf] = useState<number | null>(null);
  const [assetId, setAssetId] = useState(''); const [lat, setLat] = useState(''); const [lng, setLng] = useState('');
  const [showBoxes, setShowBoxes] = useState(true); const [showLabels, setShowLabels] = useState(true); const [viewMin, setViewMin] = useState(0.05);
  const [activeKey, setActiveKey] = useState<string | null>(null); const [time, setTime] = useState(0);
  const videoRef = useRef<HTMLVideoElement>(null);

  const models = useQuery({ queryKey: ['det-models'], queryFn: () => api<ModelsResp>('/detections/models'), refetchInterval: 30_000 });
  const stats = useQuery({ queryKey: ['det-stats'], queryFn: () => api<{ total: number; last7d: number; labels: Record<string, any> }>('/detections/stats') });
  const assets = useQuery({ queryKey: ['assets', 'picker'], queryFn: () => api<Paged<{ _id: string; assetId: string; name: string }>>('/assets?limit=100'), enabled: canRun });
  const list = useQuery({ queryKey: ['detections', page], queryFn: () => api<Paged<Rec>>(`/detections${qs({ page, limit: 8 })}`),
    refetchInterval: (q) => (q.state.data?.items.some((d) => d.status === 'queued' || d.status === 'processing') ? 3000 : false) });
  const result = useQuery({ queryKey: ['detection', selected], enabled: !!selected, queryFn: () => api<{ detection: Rec }>(`/detections/${selected}`),
    refetchInterval: (q) => { const st = q.state.data?.detection.status; return st === 'queued' || st === 'processing' ? 2000 : false; } });
  const rec = selected ? result.data?.detection : undefined;

  // Defaults come from the service: the default model if it is ready, otherwise the first ready model.
  useEffect(() => {
    const m = models.data; if (!m?.models.length) return;
    if (!modelId || !m.models.some((x) => x.id === modelId && x.ready)) setModelId((m.models.find((x) => x.id === m.default && x.ready) ?? m.models.find((x) => x.ready))?.id ?? null);
    if (minConf === null && m.default_min_confidence) setMinConf(m.default_min_confidence);
  }, [models.data]);

  useEffect(() => { if (!file) { setPreview(null); return; } const u = URL.createObjectURL(file); setPreview(u); return () => URL.revokeObjectURL(u); }, [file]);
  const [stored, setStored] = useState<string | null>(null);
  useEffect(() => { setStored(null); if (!selected) return; let u: string | null = null; let live = true;
    apiBlobUrl(`/detections/${selected}/file`).then((x) => { u = x; if (live) setStored(x); }).catch(() => {}); return () => { live = false; if (u) URL.revokeObjectURL(u); }; }, [selected]);
  useEffect(() => { setTime(0); setActiveKey(null); }, [selected, file]);

  const run = useMutation({
    mutationFn: async () => {
      const files = [file!, ...queued]; let last: Rec | null = null; let ok = 0;
      setBatch(files.length > 1 ? files.map((f) => ({ name: f.name, state: 'waiting' as const })) : []);
      for (let i = 0; i < files.length; i++) {
        const set = (state: 'running' | 'done' | 'failed', error?: string) => files.length > 1 && setBatch((b) => b.map((x, j) => (j === i ? { ...x, state, error } : x)));
        set('running');
        try {
          const f = new FormData(); f.append('file', files[i]); if (modelId) f.append('modelId', modelId); if (minConf) f.append('minConfidence', String(minConf)); if (mmPerPixel) f.append('mmPerPixel', mmPerPixel);
          if (assetId) f.append('assetId', assetId); if (lat && lng) { f.append('latitude', lat); f.append('longitude', lng); }
          last = (await apiForm<{ detection: Rec }>('/detections', f)).detection; ok++; set('done');
        } catch (e) { set('failed', (e as Error).message.slice(0, 60)); if (files.length === 1) throw e; }
      }
      if (!last) throw new Error('No image in the batch could be analysed.');
      return { detection: last, ok, total: files.length };
    },
    onSuccess: (r) => { setFile(null); setQueued([]); setSelected(r.detection._id); ['detections', 'det-stats', 'dashboard', 'det-analytics', 'review-queue'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); },
  });

  const showingPreview = !!file && !run.isSuccess;
  const kind: 'image' | 'video' | null = showingPreview ? (file!.type.startsWith('video/') ? 'video' : 'image') : rec?.kind ?? null;
  const src = showingPreview ? preview : stored;
  const done = !showingPreview && rec && (rec.status === 'completed' || !rec.status);
  const frames = rec?.frames ?? [];
  const interval = frames.length > 1 ? Math.max(0.2, frames[1].timestampS - frames[0].timestampS) : 1;
  const frameIdx = useMemo(() => { let k = -1; frames.forEach((f, i) => { if (f.timestampS <= time + 0.05) k = i; }); return k >= 0 && time - frames[k].timestampS <= interval + 0.05 ? k : -1; }, [frames, time, interval]);

  const items = useMemo(() => {
    if (!done || !rec) return [];
    const src = rec.kind === 'image' ? rec.detections : frameIdx >= 0 ? frames[frameIdx].detections : [];
    return src.map((det, index) => ({ det, index })).filter((x) => x.det.confidence >= viewMin);
  }, [done, rec, frames, frameIdx, viewMin]);
  const prefix = rec?.kind === 'video' ? `f${frameIdx}-` : 'i-';
  const boxes = items.map(({ det, index }) => boxFor(det, `${prefix}${index}`));

  const seek = (i: number) => { const v = videoRef.current; if (v) { v.pause(); v.currentTime = frames[i].timestampS; } setTime(frames[i].timestampS); };
  const pending = rec && (rec.status === 'queued' || rec.status === 'processing');
  const failed = rec?.status === 'failed';
  const modelUnavailable = !models.isLoading && !models.data?.models.some((m) => m.ready);
  const dropFile = (f: File | null) => { setFile(f); setQueued([]); setBatch([]); if (f) { setSelected(null); run.reset(); } };
  const dropFiles = (fs: File[]) => { setFile(fs[0]); setQueued(fs.slice(1)); setBatch([]); setSelected(null); run.reset(); };
  const pos = list.data?.items.findIndex((d) => d._id === selected) ?? -1;
  const step = (to: 'first' | 'prev' | 'next' | 'last') => { const it = list.data?.items; if (!it?.length) return; const k = to === 'first' ? 0 : to === 'last' ? it.length - 1 : Math.min(Math.max((pos < 0 ? 0 : pos) + (to === 'next' ? 1 : -1), 0), it.length - 1); setFile(null); setSelected(it[k]._id); };

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div><h1>AI Detection Studio</h1><p className="muted mt-1 max-w-[62ch] text-sm">Model output is a suggestion. Nothing becomes an incident until a person confirms it.</p></div>
        <dl className="flex gap-6 text-sm">
          {[['Analyses', stats.data?.total ?? '–'], ['Last 7 days', stats.data?.last7d ?? '–'],
            ['Confirmed', Object.values(stats.data?.labels ?? {}).reduce((a: number, l: any) => a + l.confirmed, 0)], ['Rejected', Object.values(stats.data?.labels ?? {}).reduce((a: number, l: any) => a + l.rejected, 0)]].map(([k, v]) => (
            <div key={String(k)}><dd className="tnum text-xl font-medium leading-none">{v as any}</dd><dt className="muted mt-1 text-xs">{k}</dt></div>))}
        </dl>
      </header>

      <section className="glass grid overflow-hidden !p-0 lg:h-[calc(100vh-190px)] lg:min-h-[680px] lg:grid-cols-[300px_minmax(0,1fr)] xl:grid-cols-[320px_minmax(0,1fr)_340px]" aria-label="Detection workspace">
        <div className="min-h-0 border-b lg:border-b-0 lg:border-r">
          <InputPanel disabled={!canRun || modelUnavailable} canRun={canRun} file={file} onFile={dropFile} onFiles={dropFiles} queued={queued} batch={batch} models={models.data} modelsLoading={models.isLoading} modelId={modelId} onModel={setModelId}
            minConf={minConf ?? 0.25} onMinConf={setMinConf} assets={assets.data} assetId={assetId} onAsset={setAssetId} mmPerPixel={mmPerPixel} onMmPerPixel={setMmPerPixel} lat={lat} lng={lng} onLat={setLat} onLng={setLng}
            running={run.isPending} onRun={() => run.mutate()} error={run.error ? (run.error as Error).message : null} />
        </div>

        <div className="flex min-h-0 min-w-0 flex-col">
          <Canvas kind={kind} src={src} boxes={done ? boxes : []} activeKey={activeKey} onActive={setActiveKey} showBoxes={showBoxes} showLabels={showLabels}
            onToggleBoxes={() => setShowBoxes((v) => !v)} onToggleLabels={() => setShowLabels((v) => !v)} videoRef={videoRef} onTime={setTime} busy={run.isPending || !!pending}
            viewMin={viewMin} onViewMin={setViewMin} hasResult={!!done}
            caption={showingPreview ? `${file!.name} · not analysed yet` : rec ? `${rec.originalName ?? 'Upload'}${rec.kind === 'video' && frameIdx >= 0 ? ` · frame at ${frames[frameIdx].timestampS.toFixed(1)} s` : ''}` : undefined}
            empty={<><span className="mx-auto mb-4 grid h-12 w-12 place-items-center rounded-2xl" style={{ background: 'color-mix(in srgb, var(--accent) 14%, transparent)', color: 'var(--accent)' }}><ScanSearch size={22} /></span>
              <h2 className="display text-[1.7rem] leading-tight">{failed ? 'This analysis failed' : pending ? 'Analysis in progress' : 'Add media to begin'}</h2>
              <p className="muted mt-2 text-sm">{failed ? `${rec?.error ?? 'Unknown error'}. No results were recorded.` : pending ? 'The job runs in the background. This view updates when it finishes.' : canRun ? 'Choose an image or video on the left, pick a model, then start the analysis. Past analyses are listed below.' : 'Select a past analysis from the history below to inspect its results.'}</p></>} />
          {list.data && list.data.items.length > 0 && (
            <div className="flex items-center justify-between gap-3 border-t px-4 py-1.5 text-xs text-[var(--muted)]" aria-label="History navigation">
              <span>{pos >= 0 ? `Analysis ${pos + 1} of ${list.data.items.length} on this page` : 'Browse recent analyses'}</span>
              <span className="flex gap-1">{([['first', '«'], ['prev', '‹'], ['next', '›'], ['last', '»']] as const).map(([k, g]) => <button key={k} className="btn btn-ghost !h-7 !w-8 !px-0" aria-label={`${k} analysis`} onClick={() => step(k)}>{g}</button>)}</span>
            </div>)}
          {done && rec?.kind === 'video' && frames.length > 0 && <Timeline frames={frames} current={frameIdx >= 0 ? frameIdx : null} onSeek={(f) => seek(frames.indexOf(f))} />}
          {done && rec && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t px-4 py-2 text-xs text-[var(--muted)]">
              <span>Model <b className="font-medium text-[var(--text)]">{rec.modelId ? `${rec.modelId} · ` : ''}{rec.modelName}</b> <span className="font-mono">{rec.modelVersion}</span></span>
              {rec.inferenceMs ? <span className="tnum">{rec.inferenceMs} ms</span> : null}{rec.minConfidence ? <span>threshold {Math.round(rec.minConfidence * 100)}%</span> : null}
              {rec.gps && <span className="tnum">GPS {rec.gps.latitude.toFixed(5)}, {rec.gps.longitude.toFixed(5)} ({rec.gps.source})</span>}
              {rec.traffic && <span>{rec.traffic.vehicle_count} {rec.traffic.vehicle_count === 1 ? "vehicle" : "vehicles"}{rec.traffic.vehicles_by_type && Object.keys(rec.traffic.vehicles_by_type).length ? ` (${Object.entries(rec.traffic.vehicles_by_type).map(([k, v]) => `${v} ${k}`).join(', ')})` : ''}{rec.traffic.pedestrian_count ? ` · ${rec.traffic.pedestrian_count} pedestrian${rec.traffic.pedestrian_count === 1 ? '' : 's'}` : ''} · congestion {rec.traffic.congestion_level}</span>}
              {rec.skippedLabels && Object.keys(rec.skippedLabels).length > 0 && <span>Unmapped labels ignored: {Object.entries(rec.skippedLabels).map(([k, v]) => `${k}×${v}`).join(', ')}</span>}
            </div>)}
        </div>

        <aside className="flex min-h-[260px] min-w-0 flex-col border-t lg:col-span-2 xl:col-span-1 xl:border-l xl:border-t-0" aria-label="Detection results">
          {done && rec ? (
            <><Summary rec={rec} src={stored} /><Findings rec={rec} items={items} keyPrefix={prefix} activeKey={activeKey} onActive={setActiveKey}
              frameNote={rec.kind === 'video' ? `${frames.length} frames analysed. Boxes shown are from the nearest analysed frame${frameIdx >= 0 ? ` (${frames[frameIdx].timestampS.toFixed(1)} s)` : ''}. No tracking: counts are per frame, not unique objects.` : undefined} /></>
          ) : (
            <div className="grid flex-1 place-items-center p-8 text-center"><div><h3 className="text-[15px] font-semibold">Findings appear here</h3><p className="muted mx-auto mt-1.5 max-w-[30ch] text-sm">Each finding lists its class, confidence, a heuristic severity and your review decision.</p></div></div>)}
        </aside>
      </section>

      <Coverage />

      <Compare />

      <section className="glass p-5 sm:p-6" aria-labelledby="hist-h">
        <h2 id="hist-h" className="mb-4 text-[15px] font-semibold">Detection history</h2>
        {list.isLoading ? <Skeleton className="h-32" /> : list.error ? <ErrorBox message={(list.error as Error).message} /> : list.data!.items.length === 0 ? <p className="muted py-6 text-center text-sm">No analyses yet. Results from the workspace above are kept here.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-left text-sm"><thead><tr className="border-b"><th className="py-2 pr-3 font-medium">File</th><th className="pr-3 font-medium">Findings</th><th className="pr-3 font-medium">Worst severity</th><th className="pr-3 font-medium">Model</th><th className="font-medium">When</th></tr></thead>
              <tbody>{list.data!.items.map((d) => { const dets = d.kind === 'image' ? d.detections : (d.frames ?? []).flatMap((f) => f.detections); const w = d.kind === 'video' ? (d.summary?.worst_severity ?? worst(dets)) : worst(dets); const on = d._id === selected;
                const n = d.kind === 'image' ? d.detections.length : Object.values((d.summary?.detections_by_label ?? {}) as Record<string, number>).reduce((a, b) => a + b, 0);
                return (
                  <tr key={d._id} className="cursor-pointer border-b transition-colors last:border-0" style={{ background: on ? 'color-mix(in srgb, var(--accent) 9%, transparent)' : undefined }} onClick={() => { setFile(null); setSelected(d._id); }}>
                    <td className="py-3 pr-3"><button className="flex items-center gap-2.5 text-left" aria-label={`Open ${d.originalName}`} aria-current={on}>{d.kind === 'video' ? <Film size={15} className="shrink-0 text-[var(--muted)]" /> : <ImageIcon size={15} className="shrink-0 text-[var(--muted)]" />}<span className="max-w-[28ch] truncate">{d.originalName}</span></button></td>
                    <td className="pr-3 tnum">{d.status && d.status !== 'completed' ? <Badge text={d.status} color={d.status === 'failed' ? '#e5484d' : '#e5a13a'} /> : d.kind === 'video' ? `${n} across ${d.summary?.frames_analyzed ?? d.frames?.length ?? '?'} frames` : n}</td>
                    <td className="pr-3">{w ? <Badge text={w} color={SEV_COLORS[w]} /> : <span className="muted">{d.kind === 'video' && d.summary?.worst_severity === undefined && !dets.length && n ? 'Open to view' : 'None'}</span>}</td>
                    <td className="muted pr-3 font-mono text-xs">{d.modelId ? `${d.modelId} · ` : ''}{d.modelVersion}</td>
                    <td className="muted text-xs">{new Date(d.createdAt).toLocaleString()}</td></tr>); })}</tbody></table></div>)}
        {list.data && <Pager page={page} limit={list.data.limit} total={list.data.total} onPage={setPage} />}
      </section>
    </div>
  );
}
