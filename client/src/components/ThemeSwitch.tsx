import { THEMES, useTheme } from '../store/theme';
const DOT: Record<string, string> = { glass: 'linear-gradient(135deg,#f3e6d2,#b89d7f)', sage: 'linear-gradient(135deg,#f6f6f2,#4d7a5c)', night: 'linear-gradient(135deg,#2a3a38,#0b0e10)' };
/** Three-way theme picker. Each swatch previews its theme. */
export default function ThemeSwitch({ className = '' }: { className?: string }) {
  const { theme, set } = useTheme();
  return (
    <div role="radiogroup" aria-label="Theme" className={`inline-flex gap-1 rounded-full p-1 chip ${className}`} style={{ boxShadow: 'inset 0 0 0 1px var(--border)' }}>
      {THEMES.map((t) => (
        <button key={t.id} type="button" role="radio" aria-checked={theme === t.id} title={`${t.label}: ${t.hint}`} onClick={() => set(t.id)} className="flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors"
          style={theme === t.id ? { background: 'var(--btn-bg)', color: 'var(--btn-fg)' } : { color: 'var(--muted)' }}>
          <i className="h-3 w-3 rounded-full" style={{ background: DOT[t.id], boxShadow: 'inset 0 0 0 1px rgba(0,0,0,.25)' }} />{t.label}
        </button>))}
    </div>
  );
}
