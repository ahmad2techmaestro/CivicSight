// Signed-out calls for the citizen portal. Deliberately separate from api(): no token, no cookies, no refresh-and-retry.
export class PublicError extends Error { constructor(public status: number, message: string, public details?: { path: string; message: string }[]) { super(message); } }
async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try { res = await fetch(`/api/public${path}`, { credentials: 'omit', ...init }); } catch { throw new PublicError(0, 'Could not reach the server. Check your connection and try again.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = res.status === 429 ? 'Too many attempts from this connection. Please wait a while and try again.' : data?.error?.details?.[0]?.message ?? data?.error?.message ?? 'Something went wrong. Please try again.';
    throw new PublicError(res.status, msg, data?.error?.details);
  }
  return data as T;
}
export type PublicMeta = { categories: { key: string; label: string }[]; emergencyNote: string };
export type Tracked = { trackingCode: string; status: 'Received' | 'Being looked at' | 'Resolved' | 'Closed'; detail: string; category: string; department: string | null; receivedAt: string; firstResponseAt: string | null; resolvedAt: string | null; updatedAt: string };
export const publicApi = {
  meta: () => call<PublicMeta>('/meta'),
  submit: (body: unknown) => call<{ trackingCode: string; message: string }>('/complaints', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  photo: (code: string, file: File) => { const fd = new FormData(); fd.append('photo', file); return call<{ ok: boolean; photos: number }>(`/complaints/${encodeURIComponent(code)}/photo`, { method: 'POST', body: fd }); },
  track: (code: string) => call<Tracked>(`/complaints/${encodeURIComponent(code)}`),
};
