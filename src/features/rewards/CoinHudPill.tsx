'use client';

import Image from 'next/image';
import { useEffect, useRef, useState, type Ref } from 'react';
import {
  selectDisplayedPlanetBalance,
  usePlanetRewardsStore,
} from './checkinRewards';
import { SunlitCoinIcon } from './SunlitCoinIcon';
import { useAnimatedBalance } from './useAnimatedBalance';

const CELEBRATION_MS = 460;
const DEFAULT_COMPACT_THRESHOLD = 100_000;
const MAX_DIGIT_SLOTS = 7;
const COIN_IMAGE_SRC = '/assets/ui/sunlit-coin-3d.png';

/**
 * Formats coin balances for the compact top-left HUD trigger without wrapping or width jitter.
 * The full unabridged balance is always preserved in `aria-label`, `title`, and the popover.
 */
export function formatCoinPillValue(
  value: number,
  compactThreshold = DEFAULT_COMPACT_THRESHOLD,
): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round(value);
  const abs = Math.abs(rounded);
  if (abs < compactThreshold) {
    return rounded.toLocaleString('en-US');
  }
  const thousands = rounded / 1_000;
  if (Math.abs(Math.round(thousands * 10) / 10) < 1_000) {
    return `${Number(thousands.toFixed(1))}K`;
  }
  const millions = rounded / 1_000_000;
  if (Math.abs(Math.round(millions * 10) / 10) < 1_000) {
    const decimals = Math.abs(millions) < 100 ? 2 : 1;
    return `${Number(millions.toFixed(decimals))}M`;
  }
  const billions = rounded / 1_000_000_000;
  if (Math.abs(Math.round(billions * 10) / 10) < 1_000) {
    const decimals = Math.abs(billions) < 100 ? 2 : 1;
    return `${Number(billions.toFixed(decimals))}B`;
  }
  return rounded < 0 ? '-999B+' : '999B+';
}

export interface CoinHudPillProps {
  expanded: boolean;
  controlsId: string;
  onToggle: () => void;
  ref?: Ref<HTMLButtonElement>;
}

/**
 * Permanent top-left Sunlit Coin HUD trigger.
 * Subscribes only to primitive rewards store fields so world movement frames never re-render it.
 */
export function CoinHudPill({ expanded, controlsId, onToggle, ref }: CoinHudPillProps) {
  const balance = usePlanetRewardsStore((state) => state.balance);
  const localGymBalance = usePlanetRewardsStore((state) => state.localGymBalance);
  const mode = usePlanetRewardsStore((state) => state.mode);
  const hasBalance = usePlanetRewardsStore((state) => state.hasBalance);
  const balanceError = usePlanetRewardsStore((state) => state.balanceError);
  const spaceId = usePlanetRewardsStore((state) => state.spaceId);
  const userId = usePlanetRewardsStore((state) => state.userId);
  const toastId = usePlanetRewardsStore((state) => state.toast?.id ?? null);

  const displayedTotal = selectDisplayedPlanetBalance({
    balance,
    localGymBalance,
    mode,
    spaceId,
    userId,
  });

  const scopeKey = `${mode}:${spaceId ?? ''}:${userId ?? ''}`;
  const isLoadingInitial = mode === 'remote' && !hasBalance && !balanceError;
  const isUnavailable = mode === 'remote' && !hasBalance && balanceError;

  const { displayedValue } = useAnimatedBalance({
    value: displayedTotal,
    scopeKey,
    ready: hasBalance,
  });

  const [celebrating, setCelebrating] = useState(false);
  const [gleamKey, setGleamKey] = useState(0);
  const [imageFailed, setImageFailed] = useState(false);

  const lastScopeRef = useRef(scopeKey);
  const lastToastIdRef = useRef<number | null>(toastId);

  // Trigger a short bump + gleam sweep only when a fresh personal coin award lands.
  useEffect(() => {
    if (lastScopeRef.current !== scopeKey) {
      lastScopeRef.current = scopeKey;
      lastToastIdRef.current = toastId;
      setCelebrating(false);
      return;
    }
    if (toastId === null || toastId === lastToastIdRef.current) return;
    lastToastIdRef.current = toastId;
    setCelebrating(true);
    setGleamKey((prev) => prev + 1);
    const timer = window.setTimeout(() => setCelebrating(false), CELEBRATION_MS);
    return () => window.clearTimeout(timer);
  }, [scopeKey, toastId]);

  const fullFormatted = displayedTotal.toLocaleString('en-US');
  const ariaLabel = isLoadingInitial
    ? 'Planet rewards, loading Sunlit Coins'
    : isUnavailable
      ? 'Planet rewards, Sunlit Coin balance unavailable'
      : `Planet rewards, ${fullFormatted} Sunlit Coins`;

  const visibleValue =
    isLoadingInitial || isUnavailable
      ? '—'
      : formatCoinPillValue(displayedValue);
  const targetValue =
    isLoadingInitial || isUnavailable
      ? '—'
      : formatCoinPillValue(displayedTotal);
  const digitSlots = Math.min(
    MAX_DIGIT_SLOTS,
    Math.max(2, visibleValue.length, targetValue.length),
  );

  return (
    <button
      ref={ref}
      type="button"
      data-testid="coin-hud-pill"
      data-celebrating={celebrating ? 'true' : undefined}
      aria-label={ariaLabel}
      title={ariaLabel}
      aria-expanded={expanded}
      aria-haspopup="dialog"
      aria-controls={expanded ? controlsId : undefined}
      onClick={onToggle}
      className="lp-coin-pill pointer-events-auto min-h-[40px] bg-transparent border-0 shadow-none backdrop-blur-none"
    >
      <span
        aria-hidden="true"
        className="lp-coin-emblem"
        data-celebrating={celebrating ? 'true' : undefined}
        data-fallback={imageFailed ? 'true' : undefined}
      >
        {imageFailed ? (
          <SunlitCoinIcon size={32} />
        ) : (
          <Image
            src={COIN_IMAGE_SRC}
            alt=""
            width={128}
            height={128}
            unoptimized
            loading="eager"
            draggable={false}
            className="block h-full w-full object-contain"
            onError={() => setImageFailed(true)}
          />
        )}
        {celebrating && (
          <span aria-hidden="true" className="lp-coin-gleam-mask">
            <span key={gleamKey} aria-hidden="true" className="lp-coin-gleam" />
          </span>
        )}
      </span>

      <span
        aria-hidden="true"
        className="lp-tabular lp-coin-value font-mono"
        style={{ inlineSize: `calc(${digitSlots}ch + 4px)` }}
      >
        {visibleValue}
      </span>
    </button>
  );
}
