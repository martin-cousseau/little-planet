'use client';

import { useEffect, useId, useRef, type RefObject } from 'react';
import { CheckIcon, CloseIcon } from '@/hud/icons';
import { ICON_BUTTON, PRIMARY_BUTTON, QUIET, QUIET_BUTTON } from '../shared/ui';
import {
  DAILY_CHECKIN_COIN_REWARD,
  selectDisplayedPlanetBalance,
  usePlanetRewardsStore,
} from './checkinRewards';
import { SunlitCoinArt } from './SunlitCoinArt';
import { useDailyRewardStatus } from './useDailyRewardStatus';

const MOVEMENT_KEYS = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'w',
  'a',
  's',
  'd',
  'W',
  'A',
  'S',
  'D',
]);

export interface RewardsPopoverProps {
  id: string;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onOpenCheckIn: () => void;
}

/**
 * Compact warm frosted-glass Sunlit Rewards popover anchored beneath the top-left coin pill.
 * Displays the live shared planet balance, today's personal daily check-in reward status,
 * and a direct jump into Daily check-in.
 */
export function RewardsPopover({
  id,
  triggerRef,
  onClose,
  onOpenCheckIn,
}: RewardsPopoverProps) {
  const headingId = useId();
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const skipFocusRestoreRef = useRef(false);

  const balance = usePlanetRewardsStore((state) => state.balance);
  const localGymBalance = usePlanetRewardsStore((state) => state.localGymBalance);
  const mode = usePlanetRewardsStore((state) => state.mode);
  const hasBalance = usePlanetRewardsStore((state) => state.hasBalance);
  const balanceError = usePlanetRewardsStore((state) => state.balanceError);
  const balanceStale = usePlanetRewardsStore((state) => state.balanceStale);
  const spaceId = usePlanetRewardsStore((state) => state.spaceId);
  const userId = usePlanetRewardsStore((state) => state.userId);

  const displayedBalance = selectDisplayedPlanetBalance({
    balance,
    localGymBalance,
    mode,
    spaceId,
    userId,
  });

  const { status: dailyStatus, checkedIn, refresh: refreshDailyStatus } =
    useDailyRewardStatus(true);

  const isLoadingBalance = mode === 'remote' && !hasBalance && !balanceError;
  const isBalanceUnavailable = mode === 'remote' && !hasBalance && balanceError;
  const isBalanceStale = mode === 'remote' && hasBalance && (balanceStale || balanceError);

  // Refresh the canonical balance whenever the popover opens.
  useEffect(() => {
    const store = usePlanetRewardsStore.getState();
    if (store.mode === 'remote') {
      void store.refresh();
    } else {
      store.syncLocalGymBalance();
    }
  }, []);

  // Move focus into the dialog on open and restore it to the coin pill on ordinary dismissal.
  useEffect(() => {
    const trigger = triggerRef.current;
    const wrapper = wrapperRef.current;
    panelRef.current?.focus({ preventScroll: true });

    return () => {
      if (skipFocusRestoreRef.current) return;
      const active = document.activeElement;
      const focusWasInside =
        !active ||
        active === document.body ||
        Boolean(wrapper && wrapper.contains(active));
      if (focusWasInside && trigger?.isConnected) {
        trigger.focus({ preventScroll: true });
      }
    };
  }, [triggerRef]);

  // Close on Escape.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // Keep world movement keys from walking the avatar while focus is inside the popover.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const blockMovement = (event: KeyboardEvent) => {
      if (MOVEMENT_KEYS.has(event.code) || MOVEMENT_KEYS.has(event.key)) {
        event.stopPropagation();
      }
    };
    panel.addEventListener('keydown', blockMovement);
    panel.addEventListener('keyup', blockMovement);
    return () => {
      panel.removeEventListener('keydown', blockMovement);
      panel.removeEventListener('keyup', blockMovement);
    };
  }, []);

  const handleOpenCheckIn = () => {
    skipFocusRestoreRef.current = true;
    onOpenCheckIn();
  };

  const handleRetryBalance = () => {
    void usePlanetRewardsStore.getState().refresh();
    void refreshDailyStatus();
  };

  const formattedBalance = displayedBalance.toLocaleString('en-US');
  const isClaimed = dailyStatus === 'claimed';
  const ctaLabel = isClaimed || checkedIn ? 'View check-in' : 'Check in';

  return (
    <div ref={wrapperRef} className="pointer-events-none fixed inset-0 z-20">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close rewards popover"
        onClick={onClose}
        className="pointer-events-auto fixed inset-0 cursor-default"
      />
      <section
        id={id}
        ref={panelRef}
        role="dialog"
        aria-labelledby={headingId}
        tabIndex={-1}
        data-testid="rewards-popover"
        className="lp-glass-panel lp-arrive lp-rewards-popover pointer-events-auto fixed z-30 p-4 outline-none"
        style={{
          top: 'var(--lp-hud-overlay-top)',
          left: 'calc(var(--safe-left) + var(--lp-hud-edge))',
        }}
      >
        <div className="flex items-center gap-2">
          <h2
            id={headingId}
            className="min-w-0 flex-1 text-[17px] font-semibold tracking-[-0.015em] text-[var(--lp-glass-ink)]"
          >
            Planet rewards
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close planet rewards"
            className={ICON_BUTTON}
          >
            <CloseIcon size={16} />
          </button>
        </div>

        <div className="mt-3.5">
          <p className={`text-[11px] font-semibold uppercase tracking-[0.06em] ${QUIET}`}>
            Shared planet balance
          </p>
          {isLoadingBalance ? (
            <div className="mt-2 flex items-center gap-3">
              <SunlitCoinArt size={34} />
              <p role="status" className={`text-[13px] ${QUIET}`}>
                Loading balance…
              </p>
            </div>
          ) : isBalanceUnavailable ? (
            <div className="mt-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <SunlitCoinArt size={30} />
                <p className={`text-[13px] ${QUIET}`}>Balance unavailable</p>
              </div>
              <button
                type="button"
                onClick={handleRetryBalance}
                className={`${QUIET_BUTTON} min-h-11 px-3 text-xs sm:min-h-8`}
              >
                Retry
              </button>
            </div>
          ) : (
            <div className="mt-2 space-y-2">
              <div className="flex items-center gap-3">
                <SunlitCoinArt size={36} />
                <div className="min-w-0">
                  <p className="lp-tabular font-mono text-[26px] font-semibold leading-none tracking-[-0.02em] text-[var(--lp-coin-light)]">
                    {formattedBalance}
                  </p>
                  <p className={`mt-1 text-xs ${QUIET}`}>Sunlit Coins</p>
                </div>
              </div>
              {isBalanceStale && (
                <div className="flex items-center justify-between gap-2">
                  <p role="status" className={`text-xs ${QUIET}`}>
                    Balance may be out of date
                  </p>
                  <button
                    type="button"
                    onClick={handleRetryBalance}
                    className={`${QUIET_BUTTON} min-h-11 px-3 text-xs sm:min-h-8`}
                  >
                    Retry
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="my-4 border-t border-[var(--lp-glass-border)]" />

        <div className="space-y-3.5">
          <div>
            <p className={`text-[11px] font-semibold uppercase tracking-[0.06em] ${QUIET}`}>
              Daily check-in
            </p>
            <div className="mt-1.5 flex items-center gap-2 text-[13px] font-medium text-[var(--lp-glass-ink)]">
              {dailyStatus === 'loading' && (
                <span role="status" className={QUIET}>
                  Checking today’s reward…
                </span>
              )}

              {dailyStatus === 'available' && (
                <>
                  <SunlitCoinArt size={18} />
                  <span>
                    <strong className="lp-tabular font-semibold text-[var(--lp-coin-light)]">
                      +{DAILY_CHECKIN_COIN_REWARD} Sunlit Coins
                    </strong>{' '}
                    available
                  </span>
                </>
              )}

              {dailyStatus === 'claimed' && (
                <>
                  <span
                    aria-hidden="true"
                    className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--lp-accent-sage)]/25 text-[var(--lp-live)]"
                  >
                    <CheckIcon size={12} />
                  </span>
                  <span>
                    <strong className="lp-tabular font-semibold text-[var(--lp-live)]">
                      +{DAILY_CHECKIN_COIN_REWARD} Sunlit Coins
                    </strong>{' '}
                    claimed
                  </span>
                </>
              )}

              {dailyStatus === 'unconfirmed' && (
                <span className={QUIET}>Check-in saved · Reward unconfirmed</span>
              )}

              {dailyStatus === 'unavailable' && (
                <div className="flex w-full items-center justify-between gap-2">
                  <span className={QUIET}>Reward status unavailable</span>
                  <button
                    type="button"
                    onClick={() => void refreshDailyStatus()}
                    className={`${QUIET_BUTTON} min-h-11 px-3 text-xs sm:min-h-8`}
                  >
                    Retry
                  </button>
                </div>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={handleOpenCheckIn}
            className={`${PRIMARY_BUTTON} w-full`}
          >
            {ctaLabel}
          </button>

          <p className={`text-xs leading-relaxed ${QUIET}`}>
            {isClaimed
              ? 'A new reward is available on your next day. Adding a goal earns +5 Sunlit Coins.'
              : 'Adding a goal earns +5 Sunlit Coins. Workouts earn coins and unlock room gifts.'}
          </p>
        </div>
      </section>
    </div>
  );
}
