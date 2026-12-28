'use client';

import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { CloseIcon } from '@/hud/icons';
import { useWorldStore } from '@/store/worldStore';
import {
  MOOD_TOAST_DURATION_MS,
  MoodBoostToast,
} from '../interactions/MoodBoostToast';
import { usePinStore } from '../pins/pinStore';
import { ICON_BUTTON } from '../shared/ui';
import { usePlanetRewardsStore, type PlanetRewardToast } from './checkinRewards';
import { SunlitCoinArt } from './SunlitCoinArt';

export const REWARD_TOAST_DURATION_MS = 4500;

export interface RewardToastProps {
  toast: PlanetRewardToast | null;
  onDismiss: () => void;
  /** When true, keeps the expiration timer running without painting over competing modals/popovers. */
  hidden?: boolean;
}

/**
 * Warm gold-accented frosted espresso toast announcing earned Sunlit Coins.
 * Mounted at the world level so it remains visible and properly timed even when drawers close.
 */
export function RewardToast({ toast, onDismiss, hidden = false }: RewardToastProps) {
  const toastId = toast?.id ?? null;

  useEffect(() => {
    if (toastId === null) return;
    const timer = window.setTimeout(onDismiss, REWARD_TOAST_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [toastId, onDismiss]);

  if (!toast || hidden) return null;

  const unit = toast.amount === 1 ? 'Sunlit Coin' : 'Sunlit Coins';
  const shortPrefix = `+${toast.amount} ${unit}`;
  const hasMatchingPrefix = toast.message.startsWith(shortPrefix);
  const trailingMessage = hasMatchingPrefix ? toast.message.slice(shortPrefix.length) : '';

  const content = (
    <div className="lp-reward-toast-wrap pointer-events-none fixed z-30">
      <div
        role="status"
        aria-live="polite"
        data-testid="reward-toast"
        className="lp-glass-panel lp-arrive lp-reward-toast pointer-events-auto flex items-center gap-2.5 py-1.5 pl-3 pr-1.5"
      >
        <SunlitCoinArt size={24} />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
          {hasMatchingPrefix ? (
            <>
              <span className="lp-tabular font-mono font-semibold text-[var(--lp-coin-light)]">
                +{toast.amount}
              </span>{' '}
              <span>{unit}</span>
              {trailingMessage && <span className="sr-only">{trailingMessage}</span>}
            </>
          ) : (
            toast.message
          )}
        </span>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss reward notice"
          className={ICON_BUTTON}
        >
          <CloseIcon size={14} />
        </button>
      </div>
    </div>
  );

  return typeof document === 'undefined' ? content : createPortal(content, document.body);
}

/**
 * Single world-level notification coordinator for floating HUD toasts.
 * Ensures at most one toast occupies the lane beneath the header:
 * - Prioritizes a fresh Sunlit Coin award over a simultaneous mood boost toast.
 * - Expires suppressed toasts on schedule so stale notifications never replay later.
 * - Hides floating toasts when an overlapping popover, sheet, or inspector owns the lane.
 */
export function LiveWorldNotices({ suppressed = false }: { suppressed?: boolean }) {
  const reward = usePlanetRewardsStore((state) => state.toast);
  const dismissReward = usePlanetRewardsStore((state) => state.dismissToast);

  const mood = useWorldStore((state) => state.moodToast);
  const dismissMood = useWorldStore((state) => state.dismissMoodToast);
  const activeSheet = useWorldStore((state) => state.activeSheet);
  const pinPlacementMode = usePinStore((state) => state.placementMode);

  const sheetBlocksLane =
    activeSheet === 'rewards' ||
    activeSheet === 'hub-switcher' ||
    activeSheet === 'settings' ||
    activeSheet === 'wardrobe' ||
    activeSheet === 'mood-picker';
  const laneHidden = suppressed || sheetBlocksLane || pinPlacementMode;

  // Keep mood toast expiry active even while a reward toast or popover owns the lane.
  const moodVisible = Boolean(mood) && !reward && !laneHidden;
  const moodId = mood?.id ?? null;

  useEffect(() => {
    if (moodId === null || moodVisible) return;
    const timer = window.setTimeout(dismissMood, MOOD_TOAST_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [moodId, moodVisible, dismissMood]);

  return (
    <>
      <RewardToast toast={reward} onDismiss={dismissReward} hidden={laneHidden} />
      {moodVisible && <MoodBoostToast toast={mood} onDismiss={dismissMood} />}
    </>
  );
}
