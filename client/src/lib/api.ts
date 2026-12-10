import { useAuth } from '../store/auth';

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string, public details?: unknown) { super(message); }
}

let refreshing: Promise<boolean> | null = null;
export async function refresh(): Promise<boolean> {
  // Single-flight: concurrent 401s share one rotation (a second parallel rotate would look like token reuse).
  refreshing ??= (async () => {
    const r = await fetch('/api/auth/refresh', { method: 'POST', credentials: 'include' });
    if (!r.ok) { useAuth.getState().clear(); return false; }
    const d = await r.json();
    useAuth.getState().setSession(d.user, d.accessToken);
    return true;
  })().finally(() => { refreshing = null; });
  return refreshing;
}

export async function api<T>(path: string, opts: { method?: string; body?: unknown; retry?: boolean } = {}): Promise<T> {
  const token = useAuth.getState().accessToken;
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? 'GET', credentials: 'include',
    headers: { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401 && opts.retry !== false && !path.startsWith('/auth/')) {
    if (await refresh()) return api<T>(path, { ...opts, retry: false });
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data?.error?.message ?? res.statusText, data?.error?.code, data?.error?.details);
  return data as T;
}

export async function apiForm<T>(path: string, form: FormData): Promise<T> {
  const send = () => fetch(`/api${path}`, { method: 'POST', credentials: 'include', headers: { Authorization: `Bearer ${useAuth.getState().accessToken}` }, body: form });
  let res = await send();
  if (res.status === 401 && (await refresh())) res = await send();
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data?.error?.message ?? res.statusText, data?.error?.code, data?.error?.details);
  return data as T;
}
export async function apiBlobUrl(path: string): Promise<string> {
  const get = () => fetch(`/api${path}`, { credentials: 'include', headers: { Authorization: `Bearer ${useAuth.getState().accessToken}` } });
  let res = await get();
  if (res.status === 401 && (await refresh())) res = await get();
  if (!res.ok) throw new ApiError(res.status, 'Could not load media');
  return URL.createObjectURL(await res.blob());
}

export const authApi = {
  login: (b: { email: string; password: string }) => api<{ user: any; accessToken: string }>('/auth/login', { method: 'POST', body: b }),
  register: (b: { name: string; email: string; password: string }) => api<{ user: any; accessToken: string }>('/auth/register', { method: 'POST', body: b }),
  logout: () => api<void>('/auth/logout', { method: 'POST' }),
  // Skip the refresh call (and its 401 console noise) for visitors who never signed in on this browser.
  restore: async () => {
    let hinted = true;
    try { hinted = localStorage.getItem('cs-session') === '1'; } catch { /* storage blocked: just try */ }
    return hinted ? refresh() : false;
  },
};

export type Paged<T> = { items: T[]; total: number; page: number; limit: number };
export const qs = (o: Record<string, string | number | undefined | null>) => {
  const p = new URLSearchParams(); Object.entries(o).forEach(([k, v]) => v !== undefined && v !== null && v !== '' && p.set(k, String(v)));
  const s = p.toString(); return s ? `?${s}` : '';
};
