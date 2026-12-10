import { create } from 'zustand';

export type LiveEvent = { id: string; type: string; severity: string; title: string; link?: string; at: string; data?: Record<string, unknown> };
export type Toast = { id: string; title: string; body?: string; severity: string; link?: string; action?: { label: string; run: () => void }; ttl?: number };
type S = {
  status: 'offline' | 'connecting' | 'online'; lastEventAt: number | null;
  events: LiveEvent[]; unread: number; toasts: Toast[];
  setStatus: (s: S['status']) => void; addEvent: (e: LiveEvent) => void; setEvents: (e: LiveEvent[]) => void;
  setUnread: (n: number) => void; bump: () => void; toast: (t: Toast) => void; dismiss: (id: string) => void; reset: () => void;
};
export const useLive = create<S>((set) => ({
  status: 'offline', lastEventAt: null, events: [], unread: 0, toasts: [],
  setStatus: (status) => set({ status }),
  addEvent: (e) => set((s) => (s.events.some((x) => x.id === e.id) ? s : { events: [e, ...s.events].slice(0, 100), lastEventAt: Date.now() })),
  setEvents: (events) => set({ events }),
  setUnread: (unread) => set({ unread }), bump: () => set((s) => ({ unread: s.unread + 1 })),
  toast: (t) => { if (t.ttl) setTimeout(() => useLive.getState().dismiss(t.id), t.ttl); set((s) => ({ toasts: [...s.toasts.filter((x) => x.id !== t.id), t].slice(-4) })); },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  reset: () => set({ status: 'offline', events: [], unread: 0, toasts: [], lastEventAt: null }),
}));
