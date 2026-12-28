'use client';

/** A Sunlit Coin glyph matching the planet currency aesthetic. */
export function SunlitCoinIcon({ size = 18 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" className="shrink-0">
      <circle cx="12" cy="12" r="10" fill="#F59E0B" />
      <circle cx="12" cy="12" r="7.4" fill="none" stroke="#7A4A06" strokeWidth="1.2" />
      <path
        d="M12 9.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6M12 6.4v1M12 16.6v1M6.4 12h1M16.6 12h1"
        fill="none"
        stroke="#7A4A06"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

export interface PlanetBalanceBadgeProps {
  balance: number;
  compact?: boolean;
  label?: string;
}

/** Shared Planet Balance badge showing the space's Sunlit Coins. */
export function PlanetBalanceBadge({
  balance,
  compact = false,
  label = 'Shared Planet Balance',
}: PlanetBalanceBadgeProps) {
  const formatted = balance.toLocaleString('en-US');
  return (
    <span
      aria-label={`${label}: ${formatted} Sunlit Coins`}
      title={`${label}: ${formatted} Sunlit Coins`}
      className={`lp-tabular inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--lp-accent-honey)]/40 bg-[var(--lp-accent-honey)]/15 font-mono font-semibold text-[#F59E0B] ${
        compact ? 'h-8 px-2.5 text-xs' : 'px-3 py-1.5 text-sm'
      }`}
    >
      <SunlitCoinIcon size={compact ? 15 : 18} />
      <span>{formatted}</span>
    </span>
  );
}
