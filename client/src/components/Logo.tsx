/** Survey benchmark mark: a ring with four ticks and a centre point. */
export default function Logo({ size = 36 }: { size?: number }) {
  return (
    <span className="grid shrink-0 place-items-center rounded-[10px]" style={{ width: size, height: size, background: 'var(--accent)', color: 'var(--on-accent)', boxShadow: 'inset 0 1px 0 rgba(255,255,255,.3), 0 1px 2px rgba(0,0,0,.3)' }}>
      <svg width={size * 0.62} height={size * 0.62} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
        <circle cx="12" cy="12" r="5.5" /><path d="M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4" /><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
      </svg>
    </span>
  );
}
