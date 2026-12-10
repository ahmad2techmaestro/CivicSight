import { create } from 'zustand';
export type Theme = 'glass' | 'sage' | 'night';
export const THEMES: { id: Theme; label: string; hint: string }[] = [
  { id: 'glass', label: 'Glass', hint: 'Frosted panels over a warm blurred room' },
  { id: 'sage', label: 'Sage', hint: 'Soft white cards, sage green' },
  { id: 'night', label: 'Night', hint: 'Dark frosted glass' },
];
// Older builds stored 'dark' / 'light'; keep those users on the closest theme.
const read = (): Theme => { try { const v = localStorage.getItem('cs-theme'); if (v === 'sage' || v === 'night' || v === 'glass') return v; if (v === 'dark') return 'night'; if (v === 'light') return 'glass'; } catch { /* storage blocked */ } return 'glass'; };
const apply = (t: Theme) => { const el = document.documentElement; el.dataset.theme = t; el.classList.toggle('dark', t === 'night'); };
export const useTheme = create<{ theme: Theme; set: (t: Theme) => void }>((set) => {
  const t = read(); apply(t);
  return { theme: t, set: (n) => { apply(n); try { localStorage.setItem('cs-theme', n); } catch { /* ignore */ } set({ theme: n }); } };
});
