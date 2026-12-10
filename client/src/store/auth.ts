import { create } from 'zustand';

export type Role = 'super_admin' | 'org_admin' | 'infrastructure_manager' | 'field_inspector' | 'data_analyst' | 'viewer';
export type User = { id: string; name: string; email: string; role: Role; permissions: string[] };

// The access token lives in memory only (not localStorage) to limit XSS exposure; the refresh cookie is httpOnly.
type S = { user: User | null; accessToken: string | null; ready: boolean; setSession: (u: User, t: string) => void; clear: () => void; setReady: () => void };
export const useAuth = create<S>((set) => ({
  user: null, accessToken: null, ready: false,
  // 'cs-session' is only a hint that a refresh cookie may exist (no secret); the cookie itself stays httpOnly.
  setSession: (user, accessToken) => { try { localStorage.setItem('cs-session', '1'); } catch { /* ignore */ } set({ user, accessToken }); },
  clear: () => { try { localStorage.removeItem('cs-session'); } catch { /* ignore */ } set({ user: null, accessToken: null }); },
  setReady: () => set({ ready: true }),
}));
export const hasPerm = (u: User | null, p: string) => !!u?.permissions.includes(p);
