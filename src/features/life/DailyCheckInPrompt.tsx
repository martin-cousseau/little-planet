'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { audioEngine } from '@/lib/audio';
import { useWorldStore } from '@/store/worldStore';
import { useTasksStore } from '@/stores/useTasksStore';
import { usePinStore } from '../pins/pinStore';
import { DAILY_CHECKIN_COIN_REWARD } from '../rewards/checkinRewards';
import { openDailyCheckIn, useFeatureUi } from '../shared/featureUi';
import { SunIcon } from '../shared/icons';
import { PRIMARY_BUTTON, QUIET, QUIET_BUTTON } from '../shared/ui';
import {
  DAILY_CHECKIN_PROMPT_ACTION_ATTR,
  getCurrentDailyCheckInVisitId,
  isDailyCheckInPromptHandledForVisit,
  markDailyCheckInPromptHandledForVisit,
  msUntilNextCheckInDay,
  recordDailyCheckInTabHidden,
  recordDailyCheckInTabVisible,
  resolveLocalDay,
  schedulePromptChime,
  shouldShowDailyCheckInPrompt,
  SYSTEM_DAILY_CHECKIN_CLOCK,
  type DailyCheckInClock,
  type PromptChimeAudio,
} from './dailyCheckInPrompt';
import { useLifeStore } from './lifeStore';

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

const WORLD_CONTROL_KEYS = new Set([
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
  't',
  'T',
]);

function getFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
    (el) => !el.hasAttribute('disabled') && el.getAttribute('aria-hidden') !== 'true',
  );
}

/** Tracks the current local calendar day with foreground and DST-aware midnight rollover. */
function useDailyCheckInDay(clock: DailyCheckInClock): string {
  const [, setTick] = useState(0);
  const { today, timeZone } = resolveLocalDay(clock);

  useEffect(() => {
    const syncDay = () => {
      const next = resolveLocalDay(clock);
      if (next.today !== today || next.timeZone !== timeZone) {
        setTick((value) => value + 1);
      }
    };

    const current = resolveLocalDay(clock);
    const delayMs = msUntilNextCheckInDay(current.nowMs, current.timeZone);
    const timer = window.setTimeout(syncDay, delayMs);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') syncDay();
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', syncDay);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', syncDay);
    };
  }, [clock, timeZone, today]);

  return today;
}

interface DailyCheckInPromptDialogProps {
  onCheckInNow: () => void;
  onLater: () => void;
}

function DailyCheckInPromptDialog({ onCheckInNow, onLater }: DailyCheckInPromptDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const checkInButtonRef = useRef<HTMLButtonElement | null>(null);
  const handledEscapeRef = useRef(false);
  const skipFocusRestoreRef = useRef(false);
  const titleId = useId();
  const descriptionId = useId();

  // Open as a native modal dialog, set initial focus, and restore opener focus on dismissal.
  useLayoutEffect(() => {
    const opener = document.activeElement;
    const dialog = dialogRef.current;
    if (dialog) {
      if (typeof dialog.showModal === 'function') {
        try {
          if (!dialog.open) dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      } else {
        dialog.setAttribute('open', '');
      }
    }
    checkInButtonRef.current?.focus({ preventScroll: true });

    return () => {
      if (dialog) {
        if (typeof dialog.close === 'function') {
          try {
            if (dialog.open) dialog.close();
          } catch {
            dialog.removeAttribute('open');
          }
        } else {
          dialog.removeAttribute('open');
        }
      }
      if (!skipFocusRestoreRef.current && opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  // Capture Escape, trap Tab/Shift+Tab inside the dialog, and keep world controls from moving.
  useEffect(() => {
    function onWindowKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        handledEscapeRef.current = true;
        queueMicrotask(() => {
          handledEscapeRef.current = false;
        });
        onLater();
        return;
      }

      if (event.key === 'Tab') {
        const dialog = dialogRef.current;
        const focusables = getFocusableElements(dialog);
        event.preventDefault();
        if (focusables.length === 0) {
          dialog?.focus({ preventScroll: true });
          return;
        }
        const active = document.activeElement as HTMLElement | null;
        const index = active ? focusables.indexOf(active) : -1;
        const nextIndex = event.shiftKey
          ? index <= 0
            ? focusables.length - 1
            : index - 1
          : index < 0 || index >= focusables.length - 1
            ? 0
            : index + 1;
        focusables[nextIndex]!.focus({ preventScroll: true });
        return;
      }

      if (
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        (WORLD_CONTROL_KEYS.has(event.code) || WORLD_CONTROL_KEYS.has(event.key))
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    }

    window.addEventListener('keydown', onWindowKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onWindowKeyDown, { capture: true });
  }, [onLater]);

  const handleCheckInNow = () => {
    skipFocusRestoreRef.current = true;
    onCheckInNow();
  };

  if (typeof document === 'undefined') return null;

  return createPortal(
    <dialog
      ref={dialogRef}
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      data-testid="daily-checkin-prompt"
      onCancel={(event) => {
        event.preventDefault();
        if (handledEscapeRef.current) return;
        onLater();
      }}
      onKeyDown={(event) => event.stopPropagation()}
      onKeyUp={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onTouchStart={(event) => event.stopPropagation()}
      onTouchEnd={(event) => event.stopPropagation()}
      className="lp-checkin-prompt-dialog"
    >
      <div className="lp-checkin-prompt-shell">
        <div className="lp-glass-panel lp-arrive lp-checkin-prompt-card flex w-full max-w-[360px] flex-col gap-4 rounded-[26px] p-5">
          <div className="flex items-start gap-3.5">
            <span
              aria-hidden="true"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border border-[var(--lp-accent-honey)]/30 bg-[var(--lp-accent-honey)]/15 text-[var(--lp-accent-honey)]"
            >
              <SunIcon size={22} />
            </span>
            <div className="min-w-0 flex-1">
              <h2
                id={titleId}
                className="text-[17px] font-semibold leading-snug tracking-[-0.015em]"
              >
                Daily check-in
              </h2>
              <p id={descriptionId} className={`mt-1 text-[13px] leading-relaxed ${QUIET}`}>
                How are you feeling today? Take a quick moment to check in and earn{' '}
                {DAILY_CHECKIN_COIN_REWARD} Sunlit Coins.
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-2.5 sm:flex-row">
            <button
              ref={checkInButtonRef}
              type="button"
              {...{ [DAILY_CHECKIN_PROMPT_ACTION_ATTR]: 'checkin' }}
              onClick={handleCheckInNow}
              className={`${PRIMARY_BUTTON} min-h-11 w-full sm:flex-1`}
            >
              Check in now
            </button>
            <button
              type="button"
              {...{ [DAILY_CHECKIN_PROMPT_ACTION_ATTR]: 'later' }}
              onClick={onLater}
              className={`${QUIET_BUTTON} min-h-11 w-full sm:w-auto sm:min-w-[104px]`}
            >
              Later
            </button>
          </div>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}

export interface DailyCheckInPromptProps {
  /** Defers the prompt while a competing surface (such as gym modal or inspector) is open. */
  blocked?: boolean;
  /** Optional clock override for deterministic tests. */
  clock?: DailyCheckInClock;
  /** Optional audio engine override for tests. */
  audio?: PromptChimeAudio;
  /** Optional override for the shared check-in navigation helper. */
  onOpenCheckIn?: () => void;
}

/**
 * Prompts signed-in users once per visit when today's Supabase-backed daily check-in
 * is not yet completed and no competing UI surface is active.
 * A new visit begins on a fresh page load or after returning from >= 30 minutes hidden.
 */
export function DailyCheckInPrompt({
  blocked = false,
  clock = SYSTEM_DAILY_CHECKIN_CLOCK,
  audio = audioEngine,
  onOpenCheckIn = openDailyCheckIn,
}: DailyCheckInPromptProps) {
  const userId = useWorldStore((state) => state.userId);
  const spaceId = useWorldStore((state) => state.spaceId);
  const activeSheet = useWorldStore((state) => state.activeSheet);
  const panel = useFeatureUi((state) => state.panel);
  const lifeTab = useFeatureUi((state) => state.lifeTab);
  const isQuickAddOpen = useTasksStore((state) => state.isQuickAddOpen);
  const pinPlacementMode = usePinStore((state) => state.placementMode);
  const checkins = useLifeStore((state) => state.checkins);
  const lifeOwnerId = useLifeStore((state) => state.ownerId);
  const lifeSpaceId = useLifeStore((state) => state.scopeSpaceId);
  const checkinsStatus = useLifeStore((state) => state.checkinsStatus);

  const today = useDailyCheckInDay(clock);
  const [visitId, setVisitId] = useState(getCurrentDailyCheckInVisitId);
  const [, setVisitTick] = useState(0);
  const scopeKey = `${spaceId ?? ''}:${userId ?? ''}`;
  const [awaitingFreshReadScope, setAwaitingFreshReadScope] = useState<string | null>(null);

  const isVisibleRef = useRef(false);
  const refreshTokenRef = useRef(0);

  // Opening the existing check-in menu counts as handling the prompt for the current visit.
  // No state bump is needed because panel === 'life' already suppresses the prompt until it closes.
  useEffect(() => {
    if (userId && spaceId && panel === 'life' && lifeTab === 'checkin') {
      markDailyCheckInPromptHandledForVisit(userId);
    }
  }, [lifeTab, panel, spaceId, userId, visitId]);

  // Track backgrounding via visibilitychange; >= 30 minutes hidden starts a new visit
  // and waits for a fresh Supabase check-in read before showing a previously dismissed prompt.
  useEffect(() => {
    let active = true;

    const onVisibilityChange = () => {
      const nowMs = clock.now().getTime();
      if (document.visibilityState === 'hidden') {
        recordDailyCheckInTabHidden(nowMs);
        return;
      }
      if (document.visibilityState !== 'visible') return;

      const { isNewVisit, visitId: nextVisitId } = recordDailyCheckInTabVisible(nowMs);
      if (!isNewVisit) return;

      setVisitId(nextVisitId);
      setVisitTick((value) => value + 1);

      const live = useWorldStore.getState();
      if (!live.spaceId || !live.userId) return;

      // If the existing check-in menu is already open upon return, mark this visit handled.
      const featureUi = useFeatureUi.getState();
      if (featureUi.panel === 'life' && featureUi.lifeTab === 'checkin') {
        markDailyCheckInPromptHandledForVisit(live.userId);
        void useLifeStore.getState().refresh();
        return;
      }

      // If the prompt is already open, keep it steady instead of reshuffling, while still
      // refreshing in the background so a check-in saved on another device closes it.
      if (isVisibleRef.current) {
        void useLifeStore.getState().refresh();
        return;
      }

      const token = ++refreshTokenRef.current;
      const pendingScope = `${live.spaceId}:${live.userId}`;
      setAwaitingFreshReadScope(pendingScope);
      void useLifeStore
        .getState()
        .refresh()
        .finally(() => {
          if (active && refreshTokenRef.current === token) {
            setAwaitingFreshReadScope((current) => (current === pendingScope ? null : current));
          }
        });
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [clock]);

  const awaitingFreshRead = awaitingFreshReadScope === scopeKey;
  const handledForVisit = userId ? isDailyCheckInPromptHandledForVisit(userId) : false;

  const blockedByUi = Boolean(
    blocked || panel !== 'none' || activeSheet !== 'none' || isQuickAddOpen || pinPlacementMode,
  );

  const shouldShow = shouldShowDailyCheckInPrompt({
    userId,
    spaceId,
    lifeOwnerId,
    lifeSpaceId,
    checkinsStatus,
    checkins,
    today,
    handledForVisit,
    awaitingFreshRead,
    blockedByUi,
  });

  useEffect(() => {
    isVisibleRef.current = shouldShow;
  }, [shouldShow]);

  const appearanceKey = shouldShow && userId ? `${userId}:${today}` : null;
  const playedAppearanceKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!appearanceKey) {
      playedAppearanceKeyRef.current = null;
      return;
    }
    if (playedAppearanceKeyRef.current === appearanceKey) return;
    return schedulePromptChime(audio, {
      onPlayed: () => {
        playedAppearanceKeyRef.current = appearanceKey;
      },
    });
  }, [appearanceKey, audio]);

  const handleLater = useCallback(() => {
    if (!userId) return;
    markDailyCheckInPromptHandledForVisit(userId);
    setVisitTick((value) => value + 1);
  }, [userId]);

  const handleCheckInNow = useCallback(() => {
    if (userId) {
      markDailyCheckInPromptHandledForVisit(userId);
      setVisitTick((value) => value + 1);
    }
    onOpenCheckIn();
  }, [onOpenCheckIn, userId]);

  if (!shouldShow) return null;

  return (
    <DailyCheckInPromptDialog onCheckInNow={handleCheckInNow} onLater={handleLater} />
  );
}
