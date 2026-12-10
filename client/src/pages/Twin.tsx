import { fmtNum, ago } from '../lib/constants';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import * as Cesium from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import { api } from '../lib/api';
import { useLive } from '../store/live';
import { Badge, Panel } from '../components/ui';
import { RISK_COLORS, label } from '../lib/constants';
import type { Zone } from './map/ZonesPanel';

(window as any).CESIUM_BASE_URL = '/cesium';
Cesium.Ion.defaultAccessToken = ''; // no Cesium ion account is used; imagery is OpenStreetMap, terrain is the flat ellipsoid

type TAsset = { id: string; assetId: string; name: string; category: string; coordinates?: number[]; condition: string; healthScore: number | null; riskLevel: string; critical: boolean; openIncidents: number; worstOpenSeverity: string | null; lastObservedAt: string | null; freshness: 'fresh' | 'aging' | 'stale' | 'never_observed'; lastChangeAt: string | null };
type State = { generatedAt: string; revision: string | null; assets: TAsset[]; summary: { total: number; byFreshness: Record<string, number>; byRisk: Record<string, number>; openIncidents: number }; notes: string[] };
type Change = { _id: string; kind: string; summary: string; createdAt: string; asset?: { _id: string; name: string; assetId: string }; actor?: { name: string } };
const FRESH: Record<string, [string, string]> = { fresh: ['Observed within 30 days', '#10b981'], aging: ['Last observed 30–90 days ago', '#f59e0b'], stale: ['Last observed over 90 days ago', '#ef4444'], never_observed: ['Never observed (180-day window)', '#64748b'] };
// Column height is a deficit encoding: lower recorded health = taller. It is NOT the physical height of anything.
const heightOf = (a: TAsset) => (a.healthScore == null ? 18 : 18 + (100 - a.healthScore) * 3);

export default function Twin() {
  const box = useRef<HTMLDivElement>(null); const viewer = useRef<Cesium.Viewer | null>(null); const fitted = useRef(false);
  const [webgl, setWebgl] = useState<string | null>(null); const [sel, setSel] = useState<string | null>(null);
  const socket = useLive((s) => s.status);
  const st = useQuery({ queryKey: ['twin', 'state'], queryFn: () => api<State>('/twin/state'), refetchInterval: 60_000 });
  const ch = useQuery({ queryKey: ['twin', 'changes'], queryFn: () => api<{ items: Change[] }>('/twin/changes?limit=30'), refetchInterval: 60_000 });
  const zones = useQuery({ queryKey: ['zones'], queryFn: () => api<{ features: Zone[] }>('/geofences?counts=false') });
  const one = useQuery({ queryKey: ['twin', 'asset', sel], enabled: !!sel, queryFn: () => api<any>(`/twin/asset/${sel}`) });
  const assets = st.data?.assets ?? []; const byId = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);

  useEffect(() => {
    if (!box.current) return;
    try {
      const v = new Cesium.Viewer(box.current, {
        baseLayer: new Cesium.ImageryLayer(new Cesium.OpenStreetMapImageryProvider({ url: 'https://tile.openstreetmap.org/' })),
        baseLayerPicker: false, geocoder: false, animation: false, timeline: false, homeButton: false, navigationHelpButton: false, fullscreenButton: false, infoBox: false, sceneModePicker: false, requestRenderMode: false,
      });
      v.scene.globe.depthTestAgainstTerrain = false; viewer.current = v; if (import.meta.env.DEV) (window as any).__cesium = v;
      v.screenSpaceEventHandler.setInputAction((m: { position: Cesium.Cartesian2 }) => { const p = v.scene.pick(m.position); setSel(p?.id?.id ? String(p.id.id).replace(/^ring:/, '') : null); }, Cesium.ScreenSpaceEventType.LEFT_CLICK);
    } catch (e) { setWebgl((e as Error).message || 'WebGL is not available in this browser.'); }
    return () => { viewer.current?.destroy(); viewer.current = null; fitted.current = false; };
  }, []);

  // Sync entities with the recorded state: add, update in place, and remove what no longer exists.
  useEffect(() => {
    const v = viewer.current; if (!v) return; const keep = new Set<string>();
    // Columns are scaled with the extent of the city so they stay legible; the scale is uniform, so relative heights remain comparable.
    const sph = Cesium.BoundingSphere.fromPoints(assets.filter((a) => a.coordinates).map((a) => Cesium.Cartesian3.fromDegrees(a.coordinates![0], a.coordinates![1], 0))); const K = Math.max(1, sph.radius / 250);
    for (const a of assets) {
      if (!a.coordinates) continue; const [lng, lat] = a.coordinates; const h = heightOf(a) * K; keep.add(a.id);
      const color = Cesium.Color.fromCssColorString(RISK_COLORS[a.riskLevel] ?? '#64748b').withAlpha(a.freshness === 'stale' || a.freshness === 'never_observed' ? 0.45 : 0.92);
      const props = { position: Cesium.Cartesian3.fromDegrees(lng, lat, h / 2), cylinder: { length: h, topRadius: 10 * K, bottomRadius: 10 * K, material: color, outline: true, outlineColor: a.critical ? Cesium.Color.fromCssColorString('#e5a13a') : Cesium.Color.BLACK.withAlpha(0.5), outlineWidth: a.critical ? 3 : 1 } };
      const e = v.entities.getById(a.id);
      if (e) { e.position = new Cesium.ConstantPositionProperty(props.position); Object.assign(e.cylinder!, { length: h, material: new Cesium.ColorMaterialProperty(color), outlineColor: new Cesium.ConstantProperty(props.cylinder.outlineColor), outlineWidth: new Cesium.ConstantProperty(props.cylinder.outlineWidth) }); }
      else v.entities.add({ id: a.id, name: a.name, ...props });
      // A ring marks assets whose record changed in the last two minutes, so a live update is visible in the scene.
      const recent = a.lastChangeAt && Date.now() - +new Date(a.lastChangeAt) < 120_000; const rid = `ring:${a.id}`; keep.add(rid); v.entities.removeById(rid);
      if (recent) v.entities.add({ id: rid, position: Cesium.Cartesian3.fromDegrees(lng, lat), ellipse: { semiMajorAxis: 30 * K, semiMinorAxis: 30 * K, material: Cesium.Color.fromCssColorString('#e5a13a').withAlpha(0.35), outline: true, outlineColor: Cesium.Color.fromCssColorString('#e5a13a'), height: 0 } });
    }
    for (const z of zones.data?.features ?? []) { const id = `zone:${z.properties.id}`; keep.add(id); v.entities.removeById(id);
      if (z.properties.active) v.entities.add({ id, name: z.properties.name, polygon: { hierarchy: Cesium.Cartesian3.fromDegreesArray(z.geometry.coordinates[0].slice(0, -1).flat()), material: Cesium.Color.fromCssColorString(z.properties.kind === 'restricted' ? '#ef4444' : '#8b5cf6').withAlpha(0.15), outline: true, outlineColor: Cesium.Color.fromCssColorString('#8b5cf6'), height: 0 } }); }
    for (const e of [...v.entities.values]) if (!keep.has(String(e.id))) v.entities.remove(e);
    const pts = assets.filter((a) => a.coordinates).map((a) => Cesium.Cartesian3.fromDegrees(a.coordinates![0], a.coordinates![1], 0));
    if (!fitted.current && pts.length) { fitted.current = true; const sphere = Cesium.BoundingSphere.fromPoints(pts); v.camera.flyToBoundingSphere(sphere, { offset: new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-40), Math.max(sphere.radius * 2.6, 1200)), duration: 0 }); }
  }, [assets, zones.data]);

  const s = st.data?.summary; const a = sel ? byId.get(sel) : undefined;
  return (
    <div className="space-y-4">
      <div><h1 className="text-2xl font-bold">Digital Twin</h1><p className="muted max-w-3xl text-sm">A 3D view of the asset register that updates as records change. Every column is a recorded asset; nothing is simulated. Column height shows <b>how far recorded health is below 100</b>, not physical size.</p></div>
      <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
        <div className="space-y-3">
          <div className="glass relative overflow-hidden p-0">
            <div ref={box} className="h-[62vh] min-h-[420px] w-full" aria-label="3D digital twin of recorded infrastructure" />
            {webgl && <div role="alert" className="absolute inset-0 grid place-items-center p-6 text-center text-sm" style={{ background: 'var(--bg)' }}><div><p className="font-semibold">The 3D view needs WebGL</p><p className="muted mt-1">{webgl}</p><p className="muted mt-1">The sync status, change feed and asset details still work.</p></div></div>}
          </div>
          <Panel title="Legend"><div className="flex flex-wrap gap-x-5 gap-y-2 text-xs">
            {Object.entries(RISK_COLORS).map(([k, c]) => <span key={k} className="flex items-center gap-1.5"><i className="inline-block h-3 w-3 rounded-sm" style={{ background: c }} />{k} risk</span>)}
            <span className="flex items-center gap-1.5"><i className="inline-block h-3 w-3 rounded-full border-2" style={{ borderColor: '#e5a13a' }} />critical asset (operator-marked)</span>
            <span className="flex items-center gap-1.5"><i className="inline-block h-3 w-3 rounded-sm opacity-40" style={{ background: '#64748b' }} />faded = not observed in 90+ days</span>
            <span className="flex items-center gap-1.5"><i className="inline-block h-3 w-3 rounded-full" style={{ background: '#e5a13a', opacity: 0.4 }} />changed in the last 2 minutes</span></div></Panel>
        </div>
        <div className="space-y-4">
          <Panel title="Sync status">
            <div className="space-y-1.5 text-sm">
              <div className="flex items-center justify-between"><span>Live updates</span><Badge text={socket === 'online' ? 'connected' : socket === 'connecting' ? 'connecting' : 'paused'} color={socket === 'online' ? '#10b981' : '#f59e0b'} /></div>
              <div className="muted text-xs">{socket === 'online' ? 'Changes appear within a second of being recorded.' : 'Not receiving pushes. Refreshing every 60 s instead.'}</div>
              <div className="muted text-xs">State read {st.data ? ago(st.data.generatedAt) : '…'} · last recorded change {st.data?.revision ? ago(st.data.revision) : 'none yet'}</div>
              {s && <div className="muted text-xs">{s.total} assets · {s.openIncidents} open incidents</div>}
              {s && <ul className="mt-2 space-y-1 text-xs">{Object.entries(FRESH).map(([k, [t, c]]) => <li key={k} className="flex items-center justify-between gap-2"><span className="flex items-center gap-1.5"><i className="inline-block h-2 w-2 rounded-full" style={{ background: c }} />{t}</span><span className="tnum">{s.byFreshness[k] ?? 0}</span></li>)}</ul>}
              {st.error && <p role="alert" className="text-xs text-red-500">{(st.error as Error).message}</p>}
            </div>
          </Panel>
          {a && <Panel title={a.name} action={<button className="muted text-xs" onClick={() => setSel(null)}>close</button>}>
            <div className="space-y-1.5 text-sm"><div className="flex flex-wrap gap-1.5"><Badge text={label(a.category)} /><Badge text={`${a.riskLevel} risk`} color={RISK_COLORS[a.riskLevel]} /><Badge text={FRESH[a.freshness][0]} color={FRESH[a.freshness][1]} />{a.critical && <Badge text="critical asset" color="#e5a13a" />}</div>
              <div className="muted text-xs">Recorded health {a.healthScore == null ? 'not inspected' : `${fmtNum(a.healthScore)}/100`} · {a.openIncidents} open incident(s){a.lastObservedAt ? ` · last observed ${ago(a.lastObservedAt)}` : ''}</div>
              {one.data?.visits?.length > 0 && <div className="muted text-xs">{one.data.visits.length} recent GPS visit(s) · latest {ago(one.data.visits[0].createdAt)}</div>}
              {(one.data?.changes ?? []).slice(0, 5).map((c: Change) => <div key={c._id} className="text-xs"><span className="muted">{ago(c.createdAt)} · </span>{c.summary}</div>)}</div></Panel>}
          <Panel title="Change feed">
            {(ch.data?.items.length ?? 0) === 0 ? <p className="muted text-sm">No changes recorded yet. Inspections, incidents, sensor readings, GPS visits and repairs appear here as they happen.</p> :
              <ul className="max-h-[38vh] space-y-2 overflow-y-auto pr-1 text-sm">{ch.data!.items.map((c) => <li key={c._id}><button className="w-full text-left" onClick={() => c.asset && setSel(c.asset._id)}><div className="flex items-center justify-between gap-2"><Badge text={c.kind} /><span className="muted text-xs">{ago(c.createdAt)}</span></div><div className="mt-0.5 text-xs">{c.summary}</div>{c.actor && <div className="muted text-xs">by {c.actor.name}</div>}</button></li>)}</ul>}
          </Panel>
          <p className="muted text-xs">{st.data?.notes.join(' ')}</p>
        </div>
      </div>
    </div>
  );
}
