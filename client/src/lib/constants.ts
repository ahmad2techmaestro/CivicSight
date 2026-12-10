export const CATEGORIES = ['road', 'bridge', 'building', 'drainage', 'pipeline', 'traffic', 'streetlight', 'public_asset'] as const;
export const RISK_COLORS: Record<string, string> = { low: '#10b981', moderate: '#f59e0b', high: '#f97316', critical: '#ef4444' };
export const SEV_COLORS: Record<string, string> = { low: '#10b981', medium: '#f59e0b', high: '#f97316', critical: '#ef4444' };
export const label = (s: string) => s.replace(/_/g, ' ');

/** Scores are stored as floats (e.g. 33.16263327926319). Show at most one decimal, none when whole. */
export const fmtNum = (n: number | null | undefined, digits = 1) => (n == null || !Number.isFinite(n) ? '—' : Number.isInteger(n) ? String(n) : n.toFixed(digits).replace(/\.0+$/, ''));

/** Relative time for lists and status lines. null means the thing has never happened. */
export const ago = (iso: string | null | undefined) => { if (!iso) return 'never'; const m = Math.max(0, Math.round((Date.now() - +new Date(iso)) / 60000)); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
export const fmtDateTime = (d: string | null | undefined, o: { year?: boolean; seconds?: boolean } = {}) => (d ? new Date(d).toLocaleString(undefined, { day: 'numeric', month: 'short', ...(o.year ? { year: 'numeric' } : {}), hour: '2-digit', minute: '2-digit', ...(o.seconds ? { second: '2-digit' } : {}) }) : null);
/** Recharts tooltip look shared by every chart. */
export const chartTip = { contentStyle: { background: 'var(--panel-solid)', border: '1px solid var(--border)', borderRadius: 12, color: 'var(--text)', fontSize: 12 } };
/** Sensor kinds and their units (matches the server's SENSOR_KINDS). */
export const SENSOR_UNITS: Record<string, string> = { temperature: '°C', humidity: '%', wind_speed: 'm/s', vibration: 'mm/s', strain: 'µε', water_level: 'cm', tilt: '°' };
