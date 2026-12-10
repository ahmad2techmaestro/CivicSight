import { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { LocateFixed } from 'lucide-react';
maplibregl.setWorkerUrl(workerUrl);

const STYLE: maplibregl.StyleSpecification = { version: 8, sources: { osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19, attribution: '© OpenStreetMap contributors' } }, layers: [{ id: 'osm', type: 'raster', source: 'osm' }] };
/** Tap or drag the pin to say where the problem is. The pin is optional: the form also accepts a written location. */
export default function LocationPicker({ value, onChange }: { value: [number, number] | null; onChange: (c: [number, number] | null) => void }) {
  const box = useRef<HTMLDivElement>(null); const map = useRef<maplibregl.Map | null>(null); const marker = useRef<maplibregl.Marker | null>(null); const cb = useRef(onChange); cb.current = onChange;
  const [geoErr, setGeoErr] = useState('');
  useEffect(() => {
    const m = new maplibregl.Map({ container: box.current!, style: STYLE, center: value ?? [77.6, 12.97], zoom: value ? 16 : 11 }); map.current = m;
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    const place = (c: [number, number]) => {
      if (!marker.current) { marker.current = new maplibregl.Marker({ draggable: true, color: '#0c7b6c' }).setLngLat(c).addTo(m); marker.current.on('dragend', () => { const p = marker.current!.getLngLat(); cb.current([+p.lng.toFixed(6), +p.lat.toFixed(6)]); }); } else marker.current.setLngLat(c);
    };
    if (value) place(value);
    m.on('click', (e) => { const c: [number, number] = [+e.lngLat.lng.toFixed(6), +e.lngLat.lat.toFixed(6)]; place(c); cb.current(c); });
    return () => { m.remove(); map.current = null; marker.current = null; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function locate() {
    setGeoErr('');
    if (!navigator.geolocation) return setGeoErr('This browser cannot share your location. Tap the map instead.');
    navigator.geolocation.getCurrentPosition((p) => { const c: [number, number] = [+p.coords.longitude.toFixed(6), +p.coords.latitude.toFixed(6)]; onChange(c); map.current?.jumpTo({ center: c, zoom: 17 }); if (!marker.current) marker.current = new maplibregl.Marker({ draggable: true, color: '#0c7b6c' }).setLngLat(c).addTo(map.current!); else marker.current.setLngLat(c); },
      () => setGeoErr('Location was not shared. Tap the map to place the pin instead.'), { enableHighAccuracy: true, timeout: 10_000 });
  }
  return <div>
    <div ref={box} role="application" aria-label="Map. Tap to place a pin where the problem is." className="h-64 w-full overflow-hidden rounded-xl sm:h-72" style={{ boxShadow: 'inset 0 0 0 1px var(--border-strong)' }} />
    <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
      <button type="button" className="btn btn-ghost !h-8 text-xs" onClick={locate}><LocateFixed size={14} />Use my location</button>
      {value ? <><span className="tnum muted">Pinned at {value[1].toFixed(5)}, {value[0].toFixed(5)}</span><button type="button" className="underline underline-offset-4" onClick={() => { marker.current?.remove(); marker.current = null; onChange(null); }}>Remove pin</button></> : <span className="muted">Tap the map to drop a pin.</span>}
    </div>
    {geoErr && <p role="status" className="mt-1.5 text-xs text-amber-500">{geoErr}</p>}
  </div>;
}
