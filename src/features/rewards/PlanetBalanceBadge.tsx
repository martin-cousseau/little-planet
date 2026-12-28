'use client';

import { SunlitCoinArt } from './SunlitCoinArt';
import { SunlitCoinIcon } from './SunlitCoinIcon';

export { SunlitCoinArt, SunlitCoinIcon };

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
      <SunlitCoinArt size={compact ? 16 : 18} />
      <span>{formatted}</span>
    </span>
  );
}
