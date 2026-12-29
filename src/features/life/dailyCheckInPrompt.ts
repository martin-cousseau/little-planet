import { nextLocalMidnightMs, normalizeTimeZone } from '@/features/analytics/calendar';
import {
  audioEngine,
  computeBusTargets,
  UNLOCK_EVENTS,
  type AudioEngineMode,
  type AudioPrefs,
  type ExtendedAudioContextState,
  type PlayingSound,
  type SoundId,
} from '@/lib/audio';
import { deviceTimeZone, localDateInTimeZone } from '@/lib/localDate';
import type { CheckinsLoadStatus } from './lifeStore';
import type { DailyCheckin } from './types';

export const DAILY_CHECKIN_PROMPT_ACTION_ATTR = 'data-daily-checkin-prompt-action';
/** Returning after being hidden/backgrounded at least 30 minutes starts a new visit. */
export const NEW_VISIT_HIDDEN_THRESHOLD_MS = 30 * 60 * 1000;

const CAPTURE_PASSIVE: AddEventListenerOptions = { capture: true, passive: true };
const noop = () => {};

/**
 * Module-level per-visit state: survives React component remounts within one page load,
 * resets automatically on a fresh page load / reload, and tracks dismissals per user.
 */
let currentVisitId = 0;
const handledVisitByUser = new Map<string, number>();
let hiddenSinceMs: number | null = null;

export interface DailyCheckInClock {
  now: () => Date;
  timeZone?: () => string;
}

export const SYSTEM_DAILY_CHECKIN_CLOCK: DailyCheckInClock = {
  now: () => new Date(),
  timeZone: deviceTimeZone,
};

export interface ResolvedLocalDay {
  today: string;
  timeZone: string;
  nowMs: number;
}

/** Resolves the current local calendar day (`YYYY-MM-DD`) and IANA timezone from an injectable clock. */
export function resolveLocalDay(clock: DailyCheckInClock = SYSTEM_DAILY_CHECKIN_CLOCK): ResolvedLocalDay {
  const now = clock.now();
  const nowMs = now.getTime();
  const timeZone = normalizeTimeZone((clock.timeZone ?? deviceTimeZone)());
  const today = localDateInTimeZone(timeZone, now);
  return { today, timeZone, nowMs };
}

/** Milliseconds until just after the next DST-aware local midnight. */
export function msUntilNextCheckInDay(nowMs: number, timeZone: string): number {
  const nextMidnight = nextLocalMidnightMs(nowMs, timeZone);
  return Math.max(1_000, Math.min(24 * 3_600_000, nextMidnight - nowMs + 250));
}

export function getCurrentDailyCheckInVisitId(): number {
  return currentVisitId;
}

/** Marks the prompt as handled for `userId` during the current visit only. */
export function markDailyCheckInPromptHandledForVisit(userId: string): void {
  if (!userId) return;
  handledVisitByUser.set(userId, currentVisitId);
}

/** True when `userId` already handled (dismissed or opened check-in) during the current visit. */
export function isDailyCheckInPromptHandledForVisit(userId: string): boolean {
  if (!userId) return false;
  return handledVisitByUser.get(userId) === currentVisitId;
}

/** Records when the tab/PWA became hidden. Preserves the earliest timestamp until visible again. */
export function recordDailyCheckInTabHidden(nowMs: number): void {
  if (!Number.isFinite(nowMs)) return;
  if (hiddenSinceMs === null) {
    hiddenSinceMs = nowMs;
  }
}

/**
 * Evaluates foreground return after hiding. Advances the visit counter when hidden for at least
 * `NEW_VISIT_HIDDEN_THRESHOLD_MS` (30 minutes).
 */
export function recordDailyCheckInTabVisible(
  nowMs: number,
  thresholdMs: number = NEW_VISIT_HIDDEN_THRESHOLD_MS,
): { isNewVisit: boolean; visitId: number } {
  if (hiddenSinceMs === null || !Number.isFinite(nowMs)) {
    hiddenSinceMs = null;
    return { isNewVisit: false, visitId: currentVisitId };
  }
  const elapsed = nowMs - hiddenSinceMs;
  hiddenSinceMs = null;
  if (elapsed >= thresholdMs) {
    currentVisitId += 1;
    return { isNewVisit: true, visitId: currentVisitId };
  }
  return { isNewVisit: false, visitId: currentVisitId };
}

/** Resets per-visit module memory (simulates a fresh page load in tests). */
export function resetDailyCheckInPromptVisit(): void {
  currentVisitId = 0;
  handledVisitByUser.clear();
  hiddenSinceMs = null;
}

/** Authoritative completion predicate matching `CheckInPanel` and `useDailyRewardStatus`. */
export function hasCompletedDailyCheckIn(
  checkins: readonly Pick<DailyCheckin, 'user_id' | 'checkin_date'>[],
  userId: string,
  today: string,
): boolean {
  return checkins.some((row) => row.user_id === userId && row.checkin_date === today);
}

export interface DailyCheckInPromptEligibilityInput {
  userId: string | null;
  spaceId: string | null;
  lifeOwnerId: string;
  lifeSpaceId: string | null;
  checkinsStatus: CheckinsLoadStatus;
  checkins: readonly Pick<DailyCheckin, 'user_id' | 'checkin_date'>[];
  today: string;
  handledForVisit: boolean;
  awaitingFreshRead?: boolean;
  blockedByUi: boolean;
}

/**
 * Pure visibility predicate for the daily check-in prompt:
 * requires an authenticated space/user whose Supabase-backed check-ins loaded cleanly,
 * no matching check-in for today, not yet handled during the current visit,
 * not waiting on a fresh post-background read, and no competing HUD/modal UI.
 */
export function shouldShowDailyCheckInPrompt(input: DailyCheckInPromptEligibilityInput): boolean {
  if (!input.userId || !input.spaceId) return false;
  if (input.lifeOwnerId !== input.userId || input.lifeSpaceId !== input.spaceId) return false;
  if (input.checkinsStatus !== 'ready') return false;
  if (input.awaitingFreshRead) return false;
  if (input.blockedByUi) return false;
  if (input.handledForVisit) return false;
  if (hasCompletedDailyCheckIn(input.checkins, input.userId, input.today)) return false;
  return true;
}

// --- Chime playback with autoplay-blocked first-interaction deferral ---------

export interface PromptChimeAudio {
  getMode(): AudioEngineMode;
  getContextState(): ExtendedAudioContextState | 'none';
  getPrefs(): AudioPrefs;
  unlock(options?: { fromGesture?: boolean }): Promise<boolean>;
  play(id: SoundId): PlayingSound | null;
}

export interface SchedulePromptChimeOptions {
  target?: EventTarget | null;
  onPlayed?: () => void;
}

export function isPromptChimeAudible(prefs: Readonly<AudioPrefs>): boolean {
  if (prefs.muted) return false;
  const targets = computeBusTargets(prefs);
  return targets.master > 0 && targets.sfx > 0;
}

function isDocumentVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

function isClosingInteraction(event: Event): boolean {
  if (event.type === 'keydown') {
    const key = (event as KeyboardEvent).key;
    if (key === 'Escape') return true;
    if (
      (key === 'Enter' || key === ' ') &&
      event.target instanceof Element &&
      event.target.closest(`[${DAILY_CHECKIN_PROMPT_ACTION_ATTR}]`) !== null
    ) {
      return true;
    }
    return false;
  }
  return (
    event.target instanceof Element &&
    event.target.closest(`[${DAILY_CHECKIN_PROMPT_ACTION_ATTR}]`) !== null
  );
}

/**
 * Plays `checkin.promptChime` once for a prompt appearance.
 * If browser autoplay blocks immediate playback, defers playback to the first
 * non-closing user interaction, rechecks mute/volume prefs at playback time,
 * cancels cleanly if the prompt closes first, and never throws.
 */
export function schedulePromptChime(
  engine: PromptChimeAudio = audioEngine,
  options: SchedulePromptChimeOptions = {},
): () => void {
  if (engine.getMode() === 'unsupported') return noop;

  let cancelled = false;
  let played = false;
  let armed = false;
  const target =
    options.target !== undefined
      ? options.target
      : typeof window !== 'undefined'
        ? window
        : null;

  const disarm = () => {
    if (!armed || !target) return;
    armed = false;
    for (const type of UNLOCK_EVENTS) {
      target.removeEventListener(type, handleInteraction, CAPTURE_PASSIVE);
    }
  };

  const playNowIfAllowed = (): boolean => {
    if (cancelled || played) return true;
    if (!isDocumentVisible()) return false;
    if (!isPromptChimeAudible(engine.getPrefs())) {
      played = true;
      disarm();
      return true;
    }
    if (engine.getContextState() !== 'running') return false;
    played = true;
    disarm();
    try {
      engine.play('checkin.promptChime');
    } catch {
      // Fail silently if audio playback fails unexpectedly.
    }
    options.onPlayed?.();
    return true;
  };

  const handleInteraction = (event: Event) => {
    if (cancelled || played) {
      disarm();
      return;
    }
    if (isClosingInteraction(event)) return;
    if (!isDocumentVisible()) return;
    if (!isPromptChimeAudible(engine.getPrefs())) {
      played = true;
      disarm();
      return;
    }
    if (engine.getMode() === 'unsupported') {
      disarm();
      return;
    }
    let gestureUnlock: Promise<boolean>;
    try {
      gestureUnlock = engine.unlock({ fromGesture: true });
    } catch {
      disarm();
      return;
    }
    if (playNowIfAllowed()) return;
    void gestureUnlock.then(
      (running) => {
        if (cancelled || played) return;
        if (engine.getMode() === 'unsupported') {
          disarm();
          return;
        }
        if (running) playNowIfAllowed();
      },
      noop,
    );
  };

  const arm = () => {
    if (armed || cancelled || played || !target) return;
    if (engine.getMode() === 'unsupported') return;
    armed = true;
    for (const type of UNLOCK_EVENTS) {
      target.addEventListener(type, handleInteraction, CAPTURE_PASSIVE);
    }
  };

  if (!isPromptChimeAudible(engine.getPrefs())) {
    return noop;
  }

  if (!isDocumentVisible()) {
    arm();
    return () => {
      cancelled = true;
      disarm();
    };
  }

  if (engine.getContextState() === 'running') {
    playNowIfAllowed();
    return () => {
      cancelled = true;
      disarm();
    };
  }

  let initialUnlock: Promise<boolean>;
  try {
    initialUnlock = engine.unlock({ fromGesture: false });
  } catch {
    return noop;
  }

  if (playNowIfAllowed()) {
    return () => {
      cancelled = true;
      disarm();
    };
  }

  arm();
  void initialUnlock.then(
    (running) => {
      if (cancelled || played) return;
      if (engine.getMode() === 'unsupported') {
        disarm();
        return;
      }
      if (running) playNowIfAllowed();
    },
    noop,
  );

  return () => {
    cancelled = true;
    disarm();
  };
}
