import { useForm, type UseFormRegisterReturn } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, Check, Eye, EyeOff, TriangleAlert } from 'lucide-react';
import Scene from '../components/Scene';
import ThemeSwitch from '../components/ThemeSwitch';
import Logo from '../components/Logo';
import { authApi, ApiError } from '../lib/api';
import { useAuth } from '../store/auth';

const login = z.object({ email: z.string().email('Enter a valid email address'), password: z.string().min(1, 'Enter your password') });
const register = z.object({
  name: z.string().trim().min(2, 'Enter your full name'), email: z.string().email('Enter a valid email address'),
  password: z.string().min(10, 'Use at least 10 characters').regex(/[a-z]/, 'Add a lowercase letter').regex(/[A-Z]/, 'Add an uppercase letter').regex(/[0-9]/, 'Add a number'),
});

const RULES: [string, (p: string) => boolean][] = [
  ['10 or more characters', (p) => p.length >= 10], ['A lowercase letter', (p) => /[a-z]/.test(p)],
  ['An uppercase letter', (p) => /[A-Z]/.test(p)], ['A number', (p) => /[0-9]/.test(p)],
];

function Field({ id, label, type = 'text', auto, reg, error, aside, children }: { id: string; label: string; type?: string; auto?: string; reg: UseFormRegisterReturn; error?: string; aside?: ReactNode; children?: ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between"><label htmlFor={id} className="text-[13px] font-medium">{label}</label>{aside}</div>
      <div className="relative">
        <input id={id} type={type} autoComplete={auto} className="input !h-11 !text-[15px]" style={children ? { paddingRight: '2.75rem' } : undefined}
          aria-invalid={!!error} aria-describedby={error ? `${id}-err` : undefined} {...reg} />
        {children}
      </div>
      {error && <p id={`${id}-err`} className="mt-1.5 flex items-center gap-1.5 text-[13px] text-[#e5484d]"><AlertCircle size={13} />{error}</p>}
    </div>
  );
}

/** Illustrative survey sheet: a road network is drawn, then one segment is flagged. Clearly labelled as a sample. */
function Sheet() {
  const road = { fill: 'none', strokeLinecap: 'round' as const, pathLength: 1 };
  const d = (s: number) => ({ '--len': 1, '--d': `${s}s` }) as React.CSSProperties;
  return (
    <div className="relative w-full max-w-[500px]" aria-hidden>
      <svg viewBox="0 0 640 420" className="block w-full">
        <g stroke="currentColor" className="text-[var(--muted)]" strokeWidth="1.4" opacity=".55">
          <path className="draw" style={d(0)} {...road} d="M120 60 C150 150 190 250 210 400" />
          <path className="draw" style={d(.15)} {...road} d="M60 180 C200 190 340 170 470 210 S580 300 625 330" />
          <path className="draw" style={d(.3)} {...road} d="M400 20 C410 120 380 200 360 400" />
          <path className="draw" style={d(.45)} {...road} d="M500 40 C490 140 540 240 560 400" />
          <path className="draw" style={d(.6)} {...road} d="M20 90 C120 100 260 70 400 60 S560 30 625 20" />
        </g>
        <path className="draw" style={d(.8)} {...road} stroke="currentColor" strokeWidth="5" opacity=".9" d="M30 340 C150 300 230 250 330 230 S520 150 620 90" />
        <path className="draw" style={d(.8)} {...road} stroke="var(--bg)" strokeWidth="1.2" strokeDasharray="0.012 0.02" d="M30 340 C150 300 230 250 330 230 S520 150 620 90" />
        {[[210, 400], [470, 210], [400, 60], [120, 60], [560, 400]].map(([x, y], i) => <circle key={i} cx={x} cy={y} r="3" fill="var(--muted)" opacity=".7" />)}
        <g className="reveal" style={{ '--d': '1.9s' } as React.CSSProperties}>
          <path d="M350 214 L392 96" stroke="var(--accent)" strokeWidth="1" />
          <rect x="308" y="214" width="42" height="32" fill="none" stroke="var(--accent)" strokeWidth="1.5" rx="2" />
          <circle className="ping" cx="329" cy="230" r="9" fill="none" stroke="var(--accent)" strokeWidth="1.5" />
          <circle cx="329" cy="230" r="3.5" fill="var(--accent)" />
        </g>
      </svg>
      <div className="glass reveal absolute p-3.5 text-left" style={{ left: "54%", top: "-6%", width: "min(230px, 46%)", '--d': '2.2s' } as React.CSSProperties}>
        <div className="flex items-center justify-between gap-2"><span className="text-[13px] font-semibold">Pothole cluster</span><span className="rounded-md px-1.5 py-0.5 text-[11px] font-medium" style={{ background: 'color-mix(in srgb,#5b8def 18%,transparent)', color: '#5b8def' }}>Model prediction</span></div>
        <p className="muted mt-1.5 text-xs leading-relaxed">Segment R-204, three detections. Estimated confidence 0.82. Not yet confirmed by a field crew.</p>
        <p className="mt-2 border-t pt-2 text-[11px] text-[var(--muted)]">Illustration with sample data</p>
      </div>
    </div>
  );
}

const PRINCIPLES: [string, string][] = [
  ['Every finding is labelled', 'Fact, observation, prediction or hypothesis. They are never blended.'],
  ['People make the decisions', 'Agents propose actions. A named user approves or rejects each one.'],
  ['Gaps are stated plainly', 'Missing data shows as not configured, not as a guess.'],
];

export default function AuthPage({ mode }: { mode: 'login' | 'register' }) {
  const isLogin = mode === 'login';
  const { register: reg, handleSubmit, watch, formState: { errors, isSubmitting } } = useForm<any>({ resolver: zodResolver(isLogin ? login : register), mode: 'onTouched' });
  const [error, setError] = useState<string | null>(null);
  const [show, setShow] = useState(false);
  const [caps, setCaps] = useState(false);
  const setSession = useAuth((s) => s.setSession);
    const nav = useNavigate(); const loc = useLocation() as { state?: { from?: string } };
  const pw: string = watch('password') ?? '';
  const met = RULES.filter(([, f]) => f(pw)).length;
  const level = !pw ? 0 : met < 3 ? 1 : met < 4 ? 2 : pw.length >= 14 ? 4 : 3;
  const levelText = ['', 'Weak', 'Fair', 'Meets requirements', 'Strong'][level];
  const levelColor = ['', '#e5484d', '#e5a13a', '#3cb179', '#3cb179'][level];

  const submit = handleSubmit(async (v) => {
    setError(null);
    try {
      const r = isLogin ? await authApi.login(v) : await authApi.register(v);
      setSession(r.user, r.accessToken);
      nav(loc.state?.from ?? '/', { replace: true });
    } catch (e) { setError(e instanceof ApiError ? e.message : 'Cannot reach the server. Check your connection and try again.'); }
  });

  const pwField = reg('password');
  return (
    <div className="app-bg grid min-h-screen lg:grid-cols-[1.2fr_1fr]"><Scene />
      {/* Left: the product, shown rather than described */}
      <section className="relative hidden flex-col justify-between gap-8 border-r p-10 lg:flex xl:px-16 xl:py-12" style={{ background: 'color-mix(in srgb, var(--bg-2) 70%, transparent)' }}>
        <div className="flex items-center gap-3"><Logo size={34} /><span className="text-[15px] font-semibold tracking-tight">CivicSight AI</span></div>
        <div>
          <h1 className="display max-w-[16ch] text-[3.2rem] leading-[1.02] xl:text-[3.7rem]">Know which road fails next, and why.</h1>
          <p className="muted mt-4 max-w-[46ch] text-base leading-relaxed">Detection, spatial risk and forecasts for the teams who maintain a city's roads, bridges, drains and lights.</p>
        </div>
        <Sheet />
        <dl className="grid grid-cols-3 gap-8">
          {PRINCIPLES.map(([t, b]) => <div key={t} className="border-t pt-4" style={{ borderColor: 'var(--border-strong)' }}><dt className="text-sm font-semibold">{t}</dt><dd className="muted mt-1.5 text-[13px] leading-relaxed">{b}</dd></div>)}
        </dl>
      </section>

      {/* Right: the form */}
      <section className="relative flex flex-col px-6 py-6 sm:px-12">
        <div className="flex items-center justify-between lg:justify-end">
          <div className="flex items-center gap-3 lg:hidden"><Logo size={30} /><span className="font-semibold tracking-tight">CivicSight AI</span></div>
          <ThemeSwitch />
        </div>
        <div className="mx-auto flex w-full max-w-[400px] flex-1 flex-col justify-center py-10">
          <h2 className="display text-[2.6rem] leading-none">{isLogin ? 'Sign in' : 'Create your account'}</h2>
          <p className="muted mt-3 text-[15px]">{isLogin ? 'Use the email your administrator registered for you.' : 'Use your work email. You can start exploring right away.'}</p>

          <form onSubmit={submit} className="mt-8 space-y-5" noValidate>
            {!isLogin && <Field id="name" label="Full name" auto="name" reg={reg('name')} error={errors.name?.message as string} />}
            <Field id="email" label="Work email" type="email" auto="email" reg={reg('email')} error={errors.email?.message as string} />
            <Field id="password" label="Password" type={show ? 'text' : 'password'} auto={isLogin ? 'current-password' : 'new-password'} error={errors.password?.message as string}
              reg={{ ...pwField, onKeyUp: ((e: React.KeyboardEvent) => setCaps(e.getModifierState?.('CapsLock') ?? false)) } as any}>
              <button type="button" onClick={() => setShow((s) => !s)} className="absolute right-1.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-md text-[var(--muted)] hover:text-[var(--text)]" aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show}>
                {show ? <EyeOff size={16} /> : <Eye size={16} />}</button>
            </Field>
            {caps && <p className="-mt-3 flex items-center gap-1.5 text-[13px] text-[#e5a13a]" role="status"><TriangleAlert size={13} />Caps Lock is on.</p>}

            {!isLogin && (
              <div className="-mt-1" aria-live="polite">
                <div className="flex gap-1.5" aria-hidden>{[1, 2, 3, 4].map((i) => <span key={i} className="h-1 flex-1 rounded-full transition-colors" style={{ background: i <= level ? levelColor : 'var(--border-strong)' }} />)}</div>
                <p className="mt-2 text-[13px]" style={{ color: level ? levelColor : 'var(--muted)' }}>{levelText || 'Choose a password'}</p>
                <ul className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1.5">
                  {RULES.map(([t, f]) => { const ok = f(pw); return <li key={t} className="flex items-center gap-2 text-[13px]" style={{ color: ok ? 'var(--text)' : 'var(--muted)' }}>
                    <span className="grid h-4 w-4 place-items-center rounded-full" style={{ background: ok ? 'var(--accent)' : 'transparent', boxShadow: ok ? 'none' : 'inset 0 0 0 1px var(--border-strong)', color: 'var(--on-accent)' }}>{ok && <Check size={11} strokeWidth={3} />}</span>{t}</li>; })}
                </ul>
              </div>
            )}

            {error && <div role="alert" className="flex gap-2.5 rounded-[10px] p-3 text-sm" style={{ background: 'rgba(229,72,77,.10)', boxShadow: 'inset 0 0 0 1px rgba(229,72,77,.35)', color: 'var(--text)' }}><AlertCircle size={17} className="mt-0.5 shrink-0 text-[#e5484d]" /><span>{error}</span></div>}

            <button className="btn !h-11 w-full !text-[15px]" disabled={isSubmitting}>{isSubmitting ? (isLogin ? 'Signing in' : 'Creating account') : isLogin ? 'Sign in' : 'Create account'}</button>
          </form>

          <p className="muted mt-6 text-sm">{isLogin ? <>New to CivicSight? <Link className="font-medium text-[var(--accent)] underline-offset-4 hover:underline" to="/register">Create an account</Link></> : <>Already have an account? <Link className="font-medium text-[var(--accent)] underline-offset-4 hover:underline" to="/login">Sign in</Link></>}</p>
          <p className="muted mt-3 text-sm">Resident with a problem to report? <Link className="font-medium text-[var(--accent)] underline-offset-4 hover:underline" to="/report">Report it here, no account needed</Link></p>
          {!isLogin && <p className="muted mt-5 border-t pt-4 text-[13px] leading-relaxed">New accounts start with read-only Viewer access. An administrator grants higher roles.</p>}
        </div>
      </section>
    </div>
  );
}
