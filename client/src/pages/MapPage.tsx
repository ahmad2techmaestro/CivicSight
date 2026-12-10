import { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import type { GeoJSONSource, Map as MLMap } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

// Bundlers can't follow the library's internal worker path, so the emitted worker file is registered explicitly.
maplibregl.setWorkerUrl(workerUrl);
import 'maplibre-gl/dist/maplibre-gl.css';
import { useQuery } from '@tanstack/react-query';
import { api, apiBlobUrl, qs } from '../lib/api';
import { onLiveChange } from '../lib/bus';
import ZonesPanel, { type Draft, type Zone } from './map/ZonesPanel';
import ImageryPanel, { type Imagery, type ImageryState } from './map/ImageryPanel';
import { Badge, Panel } from '../components/ui';
import { CATEGORIES, RISK_COLORS, SEV_COLORS, label } from '../lib/constants';

type FC = GeoJSON.FeatureCollection;
const EMPTY: FC = { type: 'FeatureCollection', features: [] };
const LAYERS = ['assets', 'incidents', 'clusters', 'hotspots', 'riskZones'] as const;
const EXTRA = ['zones', 'critical'] as const; // fed from non-PostGIS endpoints
type LayerKey = (typeof LAYERS)[number] | (typeof EXTRA)[number];
const LAYER_LABEL: Record<LayerKey, string> = { assets: 'Assets', incidents: 'Incidents', clusters: 'Incident clusters', hotspots: 'Incident hotspots', riskZones: 'Risk zones (asset health)', zones: 'Geofences', critical: 'Critical infrastructure' };
type Nearby = { radiusMeters: number; assets: { id: string; assetId: string; name: string; category: string; riskLevel: string; distanceMeters: number }[]; incidents: { id: string; title: string; severity: string; status: string; distanceMeters: number }[] };

const OSM_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: { osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19, attribution: '© OpenStreetMap contributors' } },
  layers: [{ id: 'osm', type: 'raster', source: 'osm' }],
};

// Popups are built with textContent so record fields can never inject markup.
function popup(lines: [string, string][]) {
  const el = document.createElement('div'); el.style.cssText = 'font:12px Inter,sans-serif;color:#0f172a;max-width:220px';
  lines.forEach(([k, v], i) => { const d = document.createElement('div'); if (i === 0) d.style.fontWeight = '700'; d.textContent = k ? `${k}: ${v}` : v; el.appendChild(d); });
  return el;
}

export default function MapPage() {
  const box = useRef<HTMLDivElement>(null); const mapRef = useRef<MLMap | null>(null); const loaded = useRef(false);
  const [on, setOn] = useState<Record<LayerKey, boolean>>({ assets: true, incidents: true, clusters: false, hotspots: false, riskZones: false, zones: true, critical: true });
  const [cats, setCats] = useState<string[]>([]); const [risks, setRisks] = useState<string[]>([]);
  const [from, setFrom] = useState(''); const [to, setTo] = useState('');
  const [heatMode, setHeatMode] = useState<'all' | 'road'>('all'); const [live, setLive] = useState(0);
  const [drawing, setDrawing] = useState(false); const [draft, setDraft] = useState<Draft>([]); const drawRef = useRef(false);
  const [pickCorners, setPickCorners] = useState(false); const [corners, setCorners] = useState<[number, number][]>([]); const pickRef = useRef(false);
  const [imagery, setImagery] = useState<ImageryState>({ base: null, overlays: {} }); const overlayUrls = useRef<Record<string, string>>({});
  const [sevs, setSevs] = useState<string[]>([]); const [statuses, setStatuses] = useState<string[]>(['open', 'investigating']); const [heat, setHeat] = useState(false);
  const [selInc, setSelInc] = useState<string | null>(null);
  const activeOnly = !statuses.some((x) => x === 'resolved' || x === 'dismissed');
  const incQ = useQuery({ queryKey: ['map-incident', selInc], enabled: !!selInc, queryFn: () => api<{ incident: any }>(`/incidents/${selInc}`) });
  const [thumb, setThumb] = useState<string | null>(null); const detId = incQ.data?.incident?.detection as string | undefined;
  useEffect(() => { setThumb(null); if (!detId) return; let u: string | null = null; let live = true; apiBlobUrl(`/detections/${detId}/file`).then((x) => { u = x; if (live) setThumb(x); }).catch(() => {}); return () => { live = false; if (u) URL.revokeObjectURL(u); }; }, [detId]);
  const [err, setErr] = useState<string | null>(null); const [counts, setCounts] = useState<{ assets?: number; incidents?: number; truncated?: boolean }>({});
  const [nearby, setNearby] = useState<Nearby | null>(null); const [view, setView] = useState(0);
  const roadIds = useRef<Set<string>>(new Set()); const [heatInfo, setHeatInfo] = useState<{ used: number; total: number } | null>(null);
  const roadQ = useQuery({ queryKey: ['map-road-assets'], enabled: heatMode === 'road', queryFn: () => api<FC>('/gis/assets?category=road&limit=20000'), staleTime: 60_000 });
  roadIds.current = new Set((roadQ.data?.features ?? []).map((f) => String((f.properties as any).id)));
  const zonesQ = useQuery({ queryKey: ['zones'], queryFn: () => api<{ features: Zone[] }>('/geofences?all=true&counts=true') });
  const twinQ = useQuery({ queryKey: ['twin', 'state'], queryFn: () => api<{ assets: { id: string; name: string; critical: boolean; coordinates?: number[]; riskLevel: string; healthScore: number | null; category: string }[] }>('/twin/state') });
  const status = useQuery({ queryKey: ['gis-status'], queryFn: () => api<{ postgis: string; inSync?: boolean }>('/gis/status') });

  useEffect(() => {
    const map = new maplibregl.Map({ container: box.current!, style: OSM_STYLE, center: [77.6, 12.97], zoom: 11 });
    mapRef.current = map; if (import.meta.env.DEV) (window as any).__map = map; map.addControl(new maplibregl.NavigationControl(), 'top-right'); map.addControl(new maplibregl.ScaleControl());
    map.on('load', () => {
      for (const k of [...LAYERS, ...EXTRA, 'heatSrc', 'draft']) map.addSource(k, { type: 'geojson', data: EMPTY });
      map.addLayer({ id: 'riskZones', type: 'fill', source: 'riskZones', paint: { 'fill-color': ['interpolate', ['linear'], ['get', 'averageHealthScore'], 0, '#ef4444', 50, '#f59e0b', 100, '#10b981'], 'fill-opacity': 0.35, 'fill-outline-color': '#64748b' } });
      map.addLayer({ id: 'zones', type: 'fill', source: 'zones', paint: { 'fill-color': ['match', ['get', 'kind'], 'restricted', '#ef4444', 'inspection_zone', '#0ea5e9', '#8b5cf6'], 'fill-opacity': ['case', ['get', 'active'], 0.14, 0.04] } });
      map.addLayer({ id: 'zones-line', type: 'line', source: 'zones', paint: { 'line-color': ['match', ['get', 'kind'], 'restricted', '#ef4444', 'inspection_zone', '#0ea5e9', '#8b5cf6'], 'line-width': 2, 'line-dasharray': [3, 2] } });
      map.addLayer({ id: 'hotspots', type: 'fill', source: 'hotspots', paint: { 'fill-color': ['interpolate', ['linear'], ['get', 'severityWeightedScore'], 2, '#fde68a', 10, '#f97316', 25, '#dc2626'], 'fill-opacity': 0.5, 'fill-outline-color': '#7f1d1d' } });
      map.addLayer({ id: 'clusters', type: 'circle', source: 'clusters', paint: { 'circle-radius': ['+', 12, ['*', 3, ['sqrt', ['get', 'incidentCount']]]], 'circle-color': '#e5a13a', 'circle-opacity': 0.55, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
      map.addLayer({ id: 'heat', type: 'heatmap', source: 'heatSrc', layout: { visibility: 'none' }, paint: { 'heatmap-weight': ['match', ['get', 'severity'], 'critical', 1, 'high', 0.75, 'medium', 0.5, 0.25], 'heatmap-radius': 28, 'heatmap-intensity': 1, 'heatmap-opacity': 0.75,
        'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'], 0, 'rgba(0,0,0,0)', 0.25, '#fde68a', 0.55, '#f97316', 1, '#dc2626'] } });
      map.addLayer({ id: 'critical', type: 'circle', source: 'critical', paint: { 'circle-radius': 13, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#e5a13a', 'circle-stroke-width': 2.5, 'circle-stroke-opacity': 0.95 } });
      map.addLayer({ id: 'assets', type: 'circle', source: 'assets', paint: { 'circle-radius': 6, 'circle-color': ['match', ['get', 'riskLevel'], 'low', RISK_COLORS.low, 'moderate', RISK_COLORS.moderate, 'high', RISK_COLORS.high, RISK_COLORS.critical], 'circle-stroke-color': '#0b1224', 'circle-stroke-width': 1.5 } });
      map.addLayer({ id: 'incidents', type: 'circle', source: 'incidents', paint: { 'circle-radius': 5, 'circle-color': '#fff', 'circle-stroke-width': 3, 'circle-stroke-color': ['match', ['get', 'severity'], 'low', SEV_COLORS.low, 'medium', SEV_COLORS.medium, 'high', SEV_COLORS.high, SEV_COLORS.critical] } });
      map.addLayer({ id: 'draft-fill', type: 'fill', source: 'draft', filter: ['==', '$type', 'Polygon'], paint: { 'fill-color': '#e5a13a', 'fill-opacity': 0.2 } });
      map.addLayer({ id: 'draft-line', type: 'line', source: 'draft', paint: { 'line-color': '#e5a13a', 'line-width': 2.5 } });
      map.addLayer({ id: 'draft-pts', type: 'circle', source: 'draft', filter: ['==', '$type', 'Point'], paint: { 'circle-radius': 5, 'circle-color': '#fff', 'circle-stroke-color': '#e5a13a', 'circle-stroke-width': 2.5 } });
      loaded.current = true; setView((v) => v + 1);
    });
    map.on('moveend', () => setView((v) => v + 1));
    map.on('click', (e) => { if (drawRef.current) setDraft((d) => [...d, [Number(e.lngLat.lng.toFixed(6)), Number(e.lngLat.lat.toFixed(6))]]); else if (pickRef.current) setCorners((c) => (c.length < 4 ? [...c, [Number(e.lngLat.lng.toFixed(6)), Number(e.lngLat.lat.toFixed(6))]] : c)); });
    map.on('click', 'assets', (e) => { if (drawRef.current || pickRef.current) return; const f = e.features?.[0]; if (!f) return; const p = f.properties as any;
      new maplibregl.Popup().setLngLat((f.geometry as GeoJSON.Point).coordinates as [number, number]).setDOMContent(popup([[p.name, p.name], ['ID', p.assetId], ['Category', label(p.category)], ['Risk', p.riskLevel], ['Health (inspected)', p.healthScore ?? 'not inspected']])).addTo(map);
      const [lng, lat] = (f.geometry as GeoJSON.Point).coordinates; api<Nearby>(`/gis/nearby${qs({ lng, lat, radius: 500 })}`).then(setNearby).catch(() => {}); });
    map.on('click', 'incidents', (e) => { if (drawRef.current || pickRef.current) return; const f = e.features?.[0]; if (!f) return; const p = f.properties as any; setSelInc(p.id);
      new maplibregl.Popup().setLngLat((f.geometry as GeoJSON.Point).coordinates as [number, number]).setDOMContent(popup([[p.title, p.title], ['Severity', p.severity], ['Status', p.status], ['Reported', new Date(p.createdAt).toLocaleDateString()]])).addTo(map); });
    map.on('click', 'clusters', (e) => { const f = e.features?.[0]; if (!f) return; const p = f.properties as any;
      new maplibregl.Popup().setLngLat(e.lngLat).setDOMContent(popup([[`${p.incidentCount} incidents`, `${p.incidentCount} incidents`], ['Max severity', p.maxSeverity], ['', 'Observed grouping, not a prediction']])).addTo(map); });
    for (const l of ['assets', 'incidents', 'clusters']) { map.on('mouseenter', l, () => (map.getCanvas().style.cursor = 'pointer')); map.on('mouseleave', l, () => (map.getCanvas().style.cursor = '')); }
    return () => { map.remove(); mapRef.current = null; loaded.current = false; };
  }, []);

  // Visibility
  useEffect(() => { const m = mapRef.current; if (!m || !loaded.current) return; [...LAYERS, 'critical'].forEach((k) => m.setLayoutProperty(k, 'visibility', on[k as LayerKey] ? 'visible' : 'none')); (['zones', 'zones-line'] as const).forEach((k) => m.setLayoutProperty(k, 'visibility', on.zones ? 'visible' : 'none')); m.setLayoutProperty('heat', 'visibility', heat ? 'visible' : 'none'); }, [on, view, heat]);

  // Data: refetch whenever viewport or filters change
  useEffect(() => {
    const m = mapRef.current; if (!m || !loaded.current || status.data?.postgis !== 'up') return;
    const b = m.getBounds(); const bbox = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((n) => n.toFixed(5)).join(',');
    const timeQ = { from: from || undefined, to: to ? `${to}T23:59:59Z` : undefined };
    let cancelled = false;
    const load = async (k: LayerKey, path: string) => {
      try { const d = await api<FC & { meta?: any }>(path); if (cancelled) return; (m.getSource(k) as GeoJSONSource).setData(d); if (k === 'incidents') { const all = d.features; const use = heatMode === 'road' ? all.filter((f) => roadIds.current.has(String((f.properties as any).assetId))) : all; (m.getSource('heatSrc') as GeoJSONSource).setData({ type: 'FeatureCollection', features: use }); setHeatInfo({ used: use.length, total: all.length }); } if (k === 'assets' || k === 'incidents') setCounts((c) => ({ ...c, [k]: d.features.length, truncated: c.truncated || d.meta?.truncated })); setErr(null); }
      catch (e) { if (!cancelled) setErr((e as Error).message); }
    };
    setCounts((c) => ({ ...c, truncated: false }));
    const t = setTimeout(() => {
      if (on.assets) load('assets', `/gis/assets${qs({ bbox, category: cats.join(','), risk: risks.join(',') })}`);
      if (on.incidents || heat) load('incidents', `/gis/incidents${qs({ bbox, ...timeQ, status: statuses.join(','), severity: sevs.join(',') })}`);
      if (on.clusters) load('clusters', `/gis/clusters${qs({ ...timeQ, all: activeOnly ? '' : 'true' })}`);
      if (on.hotspots) load('hotspots', `/gis/hotspots${qs({ ...timeQ, all: activeOnly ? '' : 'true' })}`);
      if (on.riskZones) load('riskZones', `/gis/risk-zones`);
    }, 250);
    return () => { cancelled = true; clearTimeout(t); };
  }, [view, on, cats, risks, from, to, statuses, sevs, heat, heatMode, roadQ.data, live, status.data?.postgis]);

  // The server pushes changes over Socket.IO; refetch the viewport shortly after, not once per event.
  useEffect(() => { let t: ReturnType<typeof setTimeout> | undefined; const off = onLiveChange(() => { clearTimeout(t); t = setTimeout(() => setLive((v) => v + 1), 600); }); return () => { off(); clearTimeout(t); }; }, []);

  // Zones and critical assets come from MongoDB-backed endpoints, so they do not depend on PostGIS.
  useEffect(() => { const m = mapRef.current; if (!m || !loaded.current) return; (m.getSource('zones') as GeoJSONSource).setData({ type: 'FeatureCollection', features: (zonesQ.data?.features ?? []) as any }); }, [zonesQ.data, view]);
  const fitted = useRef(false);
  useEffect(() => { const m = mapRef.current; if (!m || !loaded.current || fitted.current) return; const pts = (twinQ.data?.assets ?? []).filter((x) => x.coordinates).map((x) => x.coordinates as [number, number]); if (!pts.length) return; fitted.current = true; const b = new maplibregl.LngLatBounds(pts[0], pts[0]); pts.forEach((c) => b.extend(c)); m.fitBounds(b, { padding: 70, maxZoom: 16, duration: 0 }); }, [twinQ.data, view]);
  useEffect(() => { const m = mapRef.current; if (!m || !loaded.current) return;
    const feats = (twinQ.data?.assets ?? []).filter((a) => a.critical && a.coordinates).map((a) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: a.coordinates! }, properties: { name: a.name } }));
    (m.getSource('critical') as GeoJSONSource).setData({ type: 'FeatureCollection', features: feats }); }, [twinQ.data, view]);

  // Drawing helpers (zone outline or overlay corners share one preview source).
  useEffect(() => { drawRef.current = drawing; pickRef.current = pickCorners; const m = mapRef.current; if (m) m.getCanvas().style.cursor = drawing || pickCorners ? 'crosshair' : ''; }, [drawing, pickCorners]);
  useEffect(() => { const m = mapRef.current; if (!m || !loaded.current) return; const pts: [number, number][] = drawing ? draft : pickCorners ? corners : [];
    const f: GeoJSON.Feature[] = pts.map((c) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: c }, properties: {} }));
    if (pts.length >= 2) f.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: pts.length >= 3 ? [...pts, pts[0]] : pts }, properties: {} });
    if (pts.length >= 3) f.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[...pts, pts[0]]] }, properties: {} });
    (m.getSource('draft') as GeoJSONSource).setData({ type: 'FeatureCollection', features: f }); }, [draft, corners, drawing, pickCorners, view]);

  // Imagery: custom basemap and georeferenced drone overlays. Overlay images are fetched with the user's token, then handed to MapLibre as blob URLs.
  const imgQ = useQuery({ queryKey: ['imagery'], queryFn: () => api<{ items: Imagery[] }>('/imagery') });
  useEffect(() => { const m = mapRef.current; if (!m || !loaded.current || !imgQ.data) return; let dead = false; const items = imgQ.data.items;
    const base = items.find((i) => i._id === imagery.base && i.kind === 'tile_source');
    if (m.getLayer('custom-base')) m.removeLayer('custom-base'); if (m.getSource('custom-base')) m.removeSource('custom-base');
    m.setLayoutProperty('osm', 'visibility', base ? 'none' : 'visible');
    if (base?.tileUrl) { m.addSource('custom-base', { type: 'raster', tiles: [base.tileUrl], tileSize: 256, minzoom: base.minZoom ?? 0, maxzoom: base.maxZoom ?? 19, attribution: base.attribution }); m.addLayer({ id: 'custom-base', type: 'raster', source: 'custom-base' }, 'zones'); }
    const want = imagery.overlays;
    for (const id of Object.keys(overlayUrls.current)) if (!(id in want)) { if (m.getLayer(`ov-${id}`)) m.removeLayer(`ov-${id}`); if (m.getSource(`ov-${id}`)) m.removeSource(`ov-${id}`); URL.revokeObjectURL(overlayUrls.current[id]); delete overlayUrls.current[id]; }
    for (const [id, opacity] of Object.entries(want)) {
      if (m.getLayer(`ov-${id}`)) { m.setPaintProperty(`ov-${id}`, 'raster-opacity', opacity); continue; }
      const it = items.find((i) => i._id === id); if (!it?.corners || it.corners.length !== 8 || overlayUrls.current[id]) continue; overlayUrls.current[id] = 'pending';
      apiBlobUrl(`/imagery/${id}/file`).then((url) => { if (dead || !mapRef.current) { URL.revokeObjectURL(url); delete overlayUrls.current[id]; return; } overlayUrls.current[id] = url; const c = it.corners!;
        m.addSource(`ov-${id}`, { type: 'image', url, coordinates: [[c[0], c[1]], [c[2], c[3]], [c[4], c[5]], [c[6], c[7]]] }); m.addLayer({ id: `ov-${id}`, type: 'raster', source: `ov-${id}`, paint: { 'raster-opacity': opacity, 'raster-fade-duration': 0 } }, 'zones'); })
        .catch((e) => { delete overlayUrls.current[id]; setErr((e as Error).message); });
    }
    return () => { dead = true; }; }, [imagery, imgQ.data, view]);
  const focusZone = (z: Zone) => { const m = mapRef.current; if (!m) return; const ring = z.geometry.coordinates[0]; const b = new maplibregl.LngLatBounds(ring[0] as [number, number], ring[0] as [number, number]); ring.forEach((c) => b.extend(c as [number, number])); m.fitBounds(b, { padding: 60, maxZoom: 17 }); };

  const toggle = (arr: string[], v: string, set: (a: string[]) => void) => set(arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);

  return (
    <div className="space-y-4">
      <div><h1 className="text-2xl font-bold">GIS Command Map</h1><p className="muted text-sm">PostGIS-backed spatial queries over MongoDB records. Clusters, hotspots and risk zones summarise <b>recorded</b> data — they are not predictions.</p></div>
      {status.data?.postgis === 'not_configured' && <Panel><p className="text-sm text-amber-500">PostGIS is not configured (set POSTGRES_URL on the server). The map shows the basemap only.</p></Panel>}
      {status.data?.inSync === false && <Panel><p className="text-sm text-amber-500">The spatial mirror is out of sync with MongoDB. Run <code>npm run geo:resync</code> on the server.</p></Panel>}
      {err && <Panel><p role="alert" className="text-sm text-red-500">{err}</p></Panel>}
      <div className="grid gap-4 xl:grid-cols-[1fr_320px]">
        <div className="glass overflow-hidden p-0"><div ref={box} className="h-[68vh] min-h-[420px] w-full" aria-label="Infrastructure map" /></div>
        <div className="space-y-4">
          <Panel title="Layers"><div className="space-y-2 text-sm">{LAYERS.map((k) => <label key={k} className="flex items-center gap-2"><input type="checkbox" checked={on[k]} onChange={() => setOn({ ...on, [k]: !on[k] })} />{LAYER_LABEL[k]}</label>)}</div>
            <p className="muted mt-3 text-xs">{counts.assets ?? 0} assets · {counts.incidents ?? 0} incidents in view{counts.truncated ? ' (result limit reached — zoom in)' : ''}</p></Panel>
          <Panel title="Filters">
            <div className="muted mb-1 text-xs">Category</div><div className="mb-3 flex flex-wrap gap-1.5">{CATEGORIES.map((c) => <button key={c} onClick={() => toggle(cats, c, setCats)} className={`rounded-md border px-2 py-0.5 text-xs ${cats.includes(c) ? 'bg-[color-mix(in_srgb,var(--accent)_18%,transparent)] text-[var(--accent)]' : 'muted'}`} style={{ borderColor: 'var(--border)' }} aria-pressed={cats.includes(c)}>{label(c)}</button>)}</div>
            <div className="muted mb-1 text-xs">Risk</div><div className="mb-3 flex flex-wrap gap-1.5">{Object.keys(RISK_COLORS).map((r) => <button key={r} onClick={() => toggle(risks, r, setRisks)} className={`rounded-md border px-2 py-0.5 text-xs ${risks.includes(r) ? 'bg-[color-mix(in_srgb,var(--accent)_18%,transparent)] text-[var(--accent)]' : 'muted'}`} style={{ borderColor: 'var(--border)' }} aria-pressed={risks.includes(r)}>{r}</button>)}</div>
            <div className="muted mb-1 text-xs">Historical window (incidents)</div><div className="mb-3 grid grid-cols-2 gap-2"><input type="date" className="input" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} /><input type="date" className="input" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} /></div>
            <div className="muted mb-1 text-xs">Incident severity</div><div className="mb-3 flex flex-wrap gap-1.5">{Object.keys(SEV_COLORS).map((r) => <button key={r} aria-pressed={sevs.includes(r)} onClick={() => toggle(sevs, r, setSevs)} className="rounded-md border px-2 py-0.5 text-xs capitalize" style={sevs.includes(r) ? { borderColor: SEV_COLORS[r], background: `${SEV_COLORS[r]}22` } : undefined}>{r}</button>)}</div>
            <div className="muted mb-1 text-xs">Incident status</div><div className="mb-3 flex flex-wrap gap-1.5">{['open', 'investigating', 'resolved', 'dismissed'].map((r) => <button key={r} aria-pressed={statuses.includes(r)} onClick={() => toggle(statuses, r, setStatuses)} className={`rounded-md border px-2 py-0.5 text-xs capitalize ${statuses.includes(r) ? 'border-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_14%,transparent)]' : ''}`}>{r}</button>)}</div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={heat} onChange={() => setHeat(!heat)} />Heatmap: severity-weighted density of recorded incidents</label>
            {heat && <div className="mt-2 space-y-1 text-xs"><div className="flex gap-1.5">{(['all', 'road'] as const).map((m) => <button key={m} aria-pressed={heatMode === m} onClick={() => setHeatMode(m)} className={`rounded-md border px-2 py-0.5 ${heatMode === m ? 'bg-[color-mix(in_srgb,var(--accent)_18%,transparent)]' : ''}`} style={{ borderColor: 'var(--border)' }}>{m === 'all' ? 'All incidents' : 'Road damage'}</button>)}</div>
              <p className="muted">{heatMode === 'road' ? `Road damage: only incidents linked to a road asset (${heatInfo?.used ?? 0} of ${heatInfo?.total ?? 0} in view). Incidents with no asset link are not counted.` : `${heatInfo?.used ?? 0} incidents in view. Density shows where reports were recorded, not where damage is.`}</p></div>}
          </Panel>
          <ZonesPanel draft={draft} setDraft={setDraft} drawing={drawing} setDrawing={(b) => { setDrawing(b); if (b) setPickCorners(false); }} onFocus={focusZone} />
          <ImageryPanel value={imagery} onChange={setImagery} pickCorners={pickCorners} setPickCorners={(b) => { setPickCorners(b); if (b) setDrawing(false); }} corners={corners} setCorners={setCorners} />
          {selInc && (() => { const i = incQ.data?.incident; const c = i?.location?.coordinates as number[] | undefined; return (
            <Panel title="Incident" action={<button className="muted text-xs" onClick={() => setSelInc(null)}>close</button>}>
              {!i ? <p className="muted text-sm">{incQ.error ? (incQ.error as Error).message : 'Loading…'}</p> : (
                <div className="space-y-2 text-sm">
                  {thumb && <img src={thumb} alt="Source image of the detection" className="w-full rounded-lg" />}
                  <div className="font-medium">{i.title}</div>
                  <div className="flex flex-wrap gap-1.5"><Badge text={i.severity} color={SEV_COLORS[i.severity]} /><Badge text={i.status} /><Badge text={i.source === 'detection' ? 'from AI detection, human-confirmed' : 'manual report'} /></div>
                  {i.asset && <div className="muted text-xs">{i.asset.assetId} · {i.asset.name}</div>}
                  <div className="muted text-xs">Reported {new Date(i.createdAt).toLocaleString()}{c ? ` · ${c[1].toFixed(5)}, ${c[0].toFixed(5)}` : ''}</div>
                  {c && <a className="btn btn-ghost !h-8 w-full text-xs" target="_blank" rel="noopener noreferrer" href={`https://www.google.com/maps/dir/?api=1&destination=${c[1]},${c[0]}`}>Navigate to location</a>}
                </div>)}
            </Panel>); })()}
          <Panel title="Nearby (500 m)" action={nearby && <button className="muted text-xs" onClick={() => setNearby(null)}>clear</button>}>
            {!nearby ? <p className="muted text-sm">Click an asset to list infrastructure and incidents within 500 m.</p> : (
              <div className="space-y-3 text-sm"><div><div className="muted mb-1 text-xs">Assets ({nearby.assets.length})</div>{nearby.assets.map((a) => <div key={a.id} className="flex justify-between gap-2"><span className="truncate">{a.name}</span><span className="muted shrink-0 text-xs">{a.distanceMeters} m</span></div>)}</div>
                <div><div className="muted mb-1 text-xs">Incidents ({nearby.incidents.length})</div>{nearby.incidents.map((i) => <div key={i.id} className="flex items-center justify-between gap-2"><span className="truncate">{i.title}</span><Badge text={i.severity} color={SEV_COLORS[i.severity]} /></div>)}</div></div>)}
          </Panel>
        </div>
      </div>
    </div>
  );
}
