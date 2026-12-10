import { env } from '../../config/env.js';
import { HttpError } from '../../utils/errors.js';

export type FetchCtx = { lat: number; lng: number; days: number; at?: Date; radiusM?: number; resourceId?: string; filters?: Record<string, string> };
export type Normalized = { kind: 'weather' | 'air_quality' | 'flood' | 'geospatial' | 'dataset'; title: string; summary: string; observedAt: Date; period?: { from: Date; to: Date }; stats?: Record<string, unknown>; records: unknown[]; requestUrl: string };
export type AdapterState = 'configured' | 'not_configured' | 'disabled';
export interface Adapter {
  id: string; name: string; category: 'environmental' | 'geographic' | 'government'; homepage: string; licence: string; attribution: string; modelled?: boolean;
  needs: string[];                                            // human-readable requirements, e.g. env var names
  state(): { state: AdapterState; reason?: string };
  fetch(ctx: FetchCtx): Promise<Normalized>;
}

const MAX_BYTES = 2_000_000, MAX_RECORDS = 2000;
async function getJson(url: string, init: RequestInit = {}): Promise<any> {
  let res: Response;
  try { res = await fetch(url, { ...init, signal: AbortSignal.timeout(env.EXTERNAL_TIMEOUT_MS), headers: { 'User-Agent': 'CivicSightAI/1.0 (infrastructure monitoring)', Accept: 'application/json', ...(init.headers ?? {}) } }); }
  catch (e) { const t = (e as Error)?.name === 'TimeoutError'; throw new HttpError(t ? 504 : 502, t ? 'External source timed out' : 'External source is unreachable from this server', t ? 'EXTERNAL_SOURCE_TIMEOUT' : 'EXTERNAL_SOURCE_UNAVAILABLE'); }
  if (!res.ok) throw new HttpError(502, `External source returned HTTP ${res.status}`, 'EXTERNAL_SOURCE_ERROR');
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new HttpError(502, 'External response too large', 'EXTERNAL_SOURCE_BAD_RESPONSE');
  try { return JSON.parse(text); } catch { throw new HttpError(502, 'External source returned invalid JSON', 'EXTERNAL_SOURCE_BAD_RESPONSE'); }
}
const bad = (what: string) => new HttpError(502, `External source response had an unexpected shape (${what})`, 'EXTERNAL_SOURCE_BAD_RESPONSE');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const enabled = () => (env.EXTERNAL_DATA_ENABLED === 'true' ? { state: 'configured' as const } : { state: 'disabled' as const, reason: 'EXTERNAL_DATA_ENABLED=false' });
const q = (o: Record<string, string | number>) => new URLSearchParams(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]))).toString();
const sum = (a: (number | null)[]) => a.reduce<number>((s, v) => s + (v ?? 0), 0);

/** Pulls hourly series, trims to <= now (past data only for observations), and returns the parallel arrays. */
function hourly(j: any, fields: string[]) {
  const h = j?.hourly; if (!h || !Array.isArray(h.time)) throw bad('hourly.time');
  for (const f of fields) if (!Array.isArray(h[f]) || h[f].length !== h.time.length) throw bad(`hourly.${f}`);
  const now = Date.now(); const idx: number[] = [];
  h.time.forEach((t: string, i: number) => { const ms = Date.parse(t + (t.endsWith('Z') ? '' : 'Z')); if (Number.isFinite(ms) && ms <= now) idx.push(i); });
  if (!idx.length) throw bad('no past hourly values');
  return { times: idx.map((i) => Date.parse(h.time[i] + 'Z')), col: (f: string) => idx.map((i) => num(h[f][i])) };
}
const iso = (ms: number) => new Date(ms).toISOString();

const weather: Adapter = {
  id: 'open_meteo_weather', name: 'Open-Meteo Weather (temperature, rainfall)', category: 'environmental', homepage: 'https://open-meteo.com/en/docs',
  licence: 'CC BY 4.0 (free for non-commercial use; commercial use needs an Open-Meteo plan)', attribution: 'Weather data by Open-Meteo.com', needs: [], state: enabled,
  async fetch({ lat, lng, days, at }) {
    const url = `${env.OPEN_METEO_URL}/v1/forecast?${q({ latitude: lat, longitude: lng, hourly: 'temperature_2m,precipitation', past_days: Math.min(days, 92), forecast_days: 1, timezone: 'UTC' })}`;
    const { times, col } = hourly(await getJson(url), ['temperature_2m', 'precipitation']);
    const t = col('temperature_2m'), p = col('precipitation');
    const ref = at ? Math.min(at.getTime(), times[times.length - 1]) : times[times.length - 1];
    const within = (h: number) => times.map((ms, i) => (ms <= ref && ms > ref - h * 3600_000 ? i : -1)).filter((i) => i >= 0);
    const rain = (h: number) => Math.round(sum(within(h).map((i) => p[i])) * 10) / 10;
    const temps = within(24).map((i) => t[i]).filter((v): v is number => v !== null);
    const stats = { reference_time: iso(ref), rain_24h_before_mm: rain(24), rain_72h_before_mm: rain(72), max_temp_24h_c: temps.length ? Math.max(...temps) : null, min_temp_24h_c: temps.length ? Math.min(...temps) : null };
    return { kind: 'weather', title: `Weather around ${iso(ref).slice(0, 16)}Z`, summary: `Rain ${stats.rain_24h_before_mm} mm in the 24 h and ${stats.rain_72h_before_mm} mm in the 72 h up to the reference time.`,
      observedAt: new Date(times[times.length - 1]), period: { from: new Date(times[0]), to: new Date(times[times.length - 1]) }, stats, requestUrl: url,
      records: times.slice(-MAX_RECORDS).map((ms, k) => { const i = times.length - Math.min(times.length, MAX_RECORDS) + k; return { time: iso(ms), temperature_c: t[i], precipitation_mm: p[i] }; }) };
  },
};
const air: Adapter = {
  id: 'open_meteo_air_quality', name: 'Open-Meteo Air Quality (PM2.5, PM10, AQI)', category: 'environmental', homepage: 'https://open-meteo.com/en/docs/air-quality-api', modelled: true,
  licence: 'CC BY 4.0 (non-commercial); modelled data (CAMS), not station readings', attribution: 'Air quality data by Open-Meteo.com (Copernicus CAMS)', needs: [], state: enabled,
  async fetch({ lat, lng, days }) {
    const url = `${env.OPEN_METEO_AIR_QUALITY_URL}/v1/air-quality?${q({ latitude: lat, longitude: lng, hourly: 'pm10,pm2_5,us_aqi', past_days: Math.min(days, 92), forecast_days: 1, timezone: 'UTC' })}`;
    const { times, col } = hourly(await getJson(url), ['pm10', 'pm2_5', 'us_aqi']);
    const pm25 = col('pm2_5'), pm10 = col('pm10'), aqi = col('us_aqi'); const v = (a: (number | null)[]) => a.filter((x): x is number => x !== null);
    const stats = { pm2_5_max: v(pm25).length ? Math.max(...v(pm25)) : null, pm10_max: v(pm10).length ? Math.max(...v(pm10)) : null, us_aqi_max: v(aqi).length ? Math.max(...v(aqi)) : null, basis: 'US AQI scale, modelled' };
    return { kind: 'air_quality', title: 'Modelled air quality', summary: `Peak PM2.5 ${stats.pm2_5_max} µg/m³, peak US AQI ${stats.us_aqi_max} (modelled, not a CPCB station reading).`, observedAt: new Date(times[times.length - 1]), period: { from: new Date(times[0]), to: new Date(times[times.length - 1]) }, stats, requestUrl: url,
      records: times.slice(-MAX_RECORDS).map((ms, k) => { const i = times.length - Math.min(times.length, MAX_RECORDS) + k; return { time: iso(ms), pm2_5: pm25[i], pm10: pm10[i], us_aqi: aqi[i] }; }) };
  },
};
const flood: Adapter = {
  id: 'open_meteo_flood', name: 'Open-Meteo Flood (modelled river discharge)', category: 'environmental', homepage: 'https://open-meteo.com/en/docs/flood-api', modelled: true,
  licence: 'CC BY 4.0 (non-commercial); GloFAS model output', attribution: 'Flood data by Open-Meteo.com (GloFAS / Copernicus Emergency Management Service)', needs: [], state: enabled,
  async fetch({ lat, lng, days }) {
    const url = `${env.OPEN_METEO_FLOOD_URL}/v1/flood?${q({ latitude: lat, longitude: lng, daily: 'river_discharge', past_days: Math.min(days, 92), forecast_days: 7 })}`;
    const j = await getJson(url); const d = j?.daily; if (!d || !Array.isArray(d.time) || !Array.isArray(d.river_discharge) || d.time.length !== d.river_discharge.length || !d.time.length) throw bad('daily.river_discharge');
    const vals: (number | null)[] = d.river_discharge.map(num); const present = vals.filter((x): x is number => x !== null);
    if (!present.length) throw new HttpError(404, 'No modelled river discharge exists for this location (not near a modelled river)', 'NO_DATA');
    const stats = { discharge_max_m3s: Math.max(...present), discharge_mean_m3s: Math.round((present.reduce((a, b) => a + b, 0) / present.length) * 100) / 100, includes_forecast_days: 7, basis: 'modelled river discharge, not a gauge reading' };
    return { kind: 'flood', title: 'Modelled river discharge', summary: `Peak modelled discharge ${stats.discharge_max_m3s} m³/s over the window (model output, not a flood warning).`, observedAt: new Date(Date.parse(d.time[d.time.length - 1] + 'T00:00:00Z')), period: { from: new Date(Date.parse(d.time[0] + 'T00:00:00Z')), to: new Date(Date.parse(d.time[d.time.length - 1] + 'T00:00:00Z')) }, stats, requestUrl: url,
      records: d.time.map((t: string, i: number) => ({ date: t, river_discharge_m3s: vals[i] })) };
  },
};
const osm: Adapter = {
  id: 'osm_overpass', name: 'OpenStreetMap roads and bridges (Overpass)', category: 'geographic', homepage: 'https://wiki.openstreetmap.org/wiki/Overpass_API',
  licence: 'ODbL 1.0', attribution: '© OpenStreetMap contributors', needs: [], state: enabled,
  async fetch({ lat, lng, radiusM = 500 }) {
    const r = Math.min(Math.max(radiusM, 50), 2000);
    const ql = `[out:json][timeout:20];(way(around:${r},${lat},${lng})[highway~"^(motorway|trunk|primary|secondary|tertiary)$"];way(around:${r},${lat},${lng})[bridge=yes];node(around:${r},${lat},${lng})[man_made=bridge];);out tags center 100;`;
    const j = await getJson(env.OVERPASS_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ data: ql }).toString() });
    if (!Array.isArray(j?.elements)) throw bad('elements');
    const records = j.elements.slice(0, 100).map((e: any) => ({ osm: `${e.type}/${e.id}`, name: e.tags?.name ?? null, highway: e.tags?.highway ?? null, bridge: e.tags?.bridge === 'yes' || e.tags?.man_made === 'bridge', surface: e.tags?.surface ?? null, maxspeed: e.tags?.maxspeed ?? null, lat: num(e.center?.lat ?? e.lat), lng: num(e.center?.lon ?? e.lon) }));
    const stats = { radius_m: r, features: records.length, bridges: records.filter((x: any) => x.bridge).length, note: 'Crowd-sourced; may be incomplete or out of date.' };
    return { kind: 'geospatial', title: `Mapped roads/bridges within ${r} m`, summary: `${records.length} mapped feature(s), ${stats.bridges} bridge(s) within ${r} m (OpenStreetMap, crowd-sourced).`, observedAt: new Date(j?.osm3s?.timestamp_osm_base ?? Date.now()), stats, records, requestUrl: `${env.OVERPASS_URL} (Overpass QL, ${r} m around ${lat.toFixed(4)},${lng.toFixed(4)})` };
  },
};
const dgi: Adapter = {
  id: 'data_gov_in', name: 'data.gov.in Open Government Data (resource API)', category: 'government', homepage: 'https://data.gov.in/apis',
  licence: 'Per dataset — usually Government Open Data License (GODL) India; check the dataset page', attribution: 'Source: data.gov.in (Open Government Data Platform India), publishing ministry/department as listed on the dataset', needs: ['DATA_GOV_IN_API_KEY', 'a resource id per request'],
  state: () => (env.EXTERNAL_DATA_ENABLED !== 'true' ? { state: 'disabled', reason: 'EXTERNAL_DATA_ENABLED=false' } : env.DATA_GOV_IN_API_KEY ? { state: 'configured' } : { state: 'not_configured', reason: 'Set DATA_GOV_IN_API_KEY (free key from data.gov.in)' }),
  async fetch({ resourceId, filters }) {
    if (!resourceId || !/^[0-9a-f-]{20,}$/i.test(resourceId)) throw new HttpError(400, 'resourceId (UUID of a data.gov.in resource) is required', 'BAD_REQUEST');
    const f = Object.fromEntries(Object.entries(filters ?? {}).slice(0, 5).map(([k, v]) => [`filters[${k}]`, v]));
    const base = `${env.DATA_GOV_IN_URL}/resource/${resourceId}`; const params = { format: 'json', limit: 100, ...f };
    const j = await getJson(`${base}?${q({ 'api-key': env.DATA_GOV_IN_API_KEY!, ...params })}`);
    if (!Array.isArray(j?.records)) throw bad('records');
    const updated = j.updated_date ? new Date(typeof j.updated_date === 'number' ? j.updated_date * 1000 : j.updated_date) : null;
    return { kind: 'dataset', title: j.title ?? `data.gov.in resource ${resourceId}`, summary: `${j.records.length} record(s) of ${j.total ?? '?'} from ${j.org?.join?.(' / ') ?? 'data.gov.in'}.`, observedAt: updated && !isNaN(+updated) ? updated : new Date(), stats: { total: j.total ?? null, count: j.records.length, sector: j.sector ?? null, observed_time_is: updated && !isNaN(+updated) ? 'dataset updated_date' : 'retrieval time (dataset gave no date)' }, records: j.records.slice(0, MAX_RECORDS), requestUrl: `${base}?${q(params)}` };
  },
};
export const ADAPTERS: Adapter[] = [weather, air, flood, osm, dgi];
export const adapterById = (id: string) => ADAPTERS.find((a) => a.id === id);

/** Sources named in the blueprint that this build does NOT integrate, with the honest reason. Data from them can still be added via dataset import. */
export const NOT_INTEGRATED = [
  { id: 'imd', name: 'India Meteorological Department', reason: 'No open, documented public API for station/gridded data without registration or agreement. Import published datasets via /evidence/import.' },
  { id: 'cpcb', name: 'CPCB air quality', reason: 'Official station feeds are exposed through data.gov.in resources or CPCB portal exports; use the data.gov.in adapter with the right resource id or import a CSV.' },
  { id: 'bhuvan', name: 'ISRO Bhuvan', reason: 'OGC services/APIs require a registered account and per-service terms; not integrated.' },
  { id: 'india_wris', name: 'India-WRIS', reason: 'Data is distributed through its portal/exports; no stable public API integrated. Import exports via /evidence/import.' },
  { id: 'morth', name: 'MoRTH', reason: 'Publishes reports/datasets (often via data.gov.in); no direct API integrated.' },
  { id: 'copernicus_dataspace', name: 'Copernicus Data Space', reason: 'Requires an account/token and large raster handling; not integrated. (Open-Meteo air-quality/flood use Copernicus-derived models.)' },
] as const;
