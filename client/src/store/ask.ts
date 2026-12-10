import { create } from 'zustand';
/** The Ask panel is opened from the top command bar or the launcher; `seed` carries the first question. */
export const useAsk = create<{ open: boolean; used: boolean; seed: { text: string; nonce: number } | null; openWith: (q?: string) => void; close: () => void }>((set) => ({
  open: false, used: false, seed: null,
  openWith: (q) => set((s) => ({ open: true, used: true, seed: q && q.trim().length >= 2 ? { text: q.trim(), nonce: (s.seed?.nonce ?? 0) + 1 } : s.seed })),
  close: () => set({ open: false }),
}));
