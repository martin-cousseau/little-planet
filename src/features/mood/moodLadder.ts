/**
 * Pure ephemeral mood domain logic for LIT-101:
 * - Kiss-streak escalation ladder (exact mirror of SQL `public.kiss_streak_emoji`)
 * - 3-minute streak window & expiry lock (`kiss_streak` -> `kiss_locked`)
 * - Manual override precedence (holds through kisses 1-2, yields at kiss 3)
 * - Strict 3-minute 3-pet mood lift (`🐾` <-> `🥹`) + stale-day rollover reset
 * - Local-timezone daily reset and next-transition timer calculation
 */

import { localDateInTimeZone } from '@/lib/localDate';
import type { EphemeralMoodRow, EphemeralMoodSource } from '@/lib/supabase/client';

/** 3 minutes from last kiss before the streak resets to 0 and locks on the last emoji. */
export const KISS_STREAK_WINDOW_MS = 180_000;
/** Strict 3-minute window from pet #1 (never extended on subsequent pets). */
export const PET_STREAK_WINDOW_MS = 180_000;
/** Number of pet interactions required within the strict 3-minute window for a mood lift. */
export const PET_LIFT_THRESHOLD = 3;
/** Minimum gap between accepted kisses (matches SQL 3s rate limit). */
export const KISS_MIN_GAP_MS = 3_000;
/** Minimum gap between accepted pets (matches SQL 800ms debounce). */
export const PET_MIN_GAP_MS = 800;

export const PET_LIFT_EMOJIS = ['🐾', '🥹'] as const;

export const SPICY_OVERFLOW_EMOJIS = ['🌶️', '🍑', '🍆', '🔥', '💦'] as const;

export interface KissLadderTier {
  minStreak: number;
  maxStreak: number;
  emoji: string;
  label: string;
}

export const KISS_STREAK_LADDER: readonly KissLadderTier[] = [
  { minStreak: 1, maxStreak: 2, emoji: '😚', label: 'Sweet Peck' },
  { minStreak: 3, maxStreak: 4, emoji: '🥰', label: 'Smitten' },
  { minStreak: 5, maxStreak: 6, emoji: '😘', label: 'Heart-Flutter' },
  { minStreak: 7, maxStreak: 9, emoji: '💓', label: 'Heart Racing' },
  { minStreak: 10, maxStreak: 10, emoji: '🔞', label: 'PEGI 18' },
] as const;

/**
 * Resolves the emoji for a given kiss streak count.
 * Exact mirror of SQL `public.kiss_streak_emoji(p_streak int)`:
 * - 1-2: 😚
 * - 3-4: 🥰
 * - 5-6: 😘
 * - 7-9: 💓
 * - 10: 🔞
 * - 11+: ['🌶️', '🍑', '🍆', '🔥', '💦'][(n - 11) % 5]
 */
export function resolveKissStreakEmoji(streak: number): string | null {
  if (!Number.isFinite(streak) || streak <= 0) return null;
  const n = Math.floor(streak);
  if (n < 3) return '😚';
  if (n < 5) return '🥰';
  if (n < 7) return '😘';
  if (n < 10) return '💓';
  if (n === 10) return '🔞';
  return SPICY_OVERFLOW_EMOJIS[(n - 11) % SPICY_OVERFLOW_EMOJIS.length]!;
}

/** Raw stored ephemeral mood record (before lazy expiry/day rollover evaluation). */
export interface EphemeralMoodRecord {
  userId: string;
  spaceId: string | null;
  moodDate: string;
  ownerTimezone: string;
  emoji: string | null;
  source: EphemeralMoodSource;
  kissStreak: number;
  lastKissAtMs: number | null;
  streakExpiresAtMs: number | null;
  lockedAtMs: number | null;
  petCount: number;
  lastPetAtMs: number | null;
  petWindowExpiresAtMs: number | null;
  updatedAtMs: number;
}

/** Evaluated ephemeral mood ready for rendering and UI display. */
export interface EffectiveEphemeralMood {
  userId: string;
  moodDate: string;
  ownerToday: string;
  ownerTimezone: string;
  emoji: string | null;
  source: EphemeralMoodSource;
  kissStreak: number;
  streakExpiresAtMs: number | null;
  streakRemainingMs: number;
  lockedAtMs: number | null;
  petCount: number;
  petWindowExpiresAtMs: number | null;
  isSpicy: boolean;
  updatedAtMs: number;
}

export function isSpicyMoodState(
  state: Pick<EffectiveEphemeralMood, 'emoji' | 'source' | 'kissStreak'>,
): boolean {
  if (state.source !== 'kiss_streak' && state.source !== 'kiss_locked') return false;
  if (state.kissStreak >= 10) return true;
  if (!state.emoji) return false;
  return (
    state.emoji === '🔞' ||
    (SPICY_OVERFLOW_EMOJIS as readonly string[]).includes(state.emoji)
  );
}

function parseIsoMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/** Converts a normalized Supabase RPC / Realtime row into a store record. */
export function recordFromRow(
  row: EphemeralMoodRow,
  fallbackTimezone = 'UTC',
  fallbackNowMs = Date.now(),
): EphemeralMoodRecord {
  const ownerTimezone = row.owner_timezone || fallbackTimezone || 'UTC';
  const updatedAtMs = parseIsoMs(row.updated_at) ?? fallbackNowMs;
  const moodDate =
    row.mood_date || row.owner_today || localDateInTimeZone(ownerTimezone, new Date(fallbackNowMs));
  return {
    userId: row.user_id,
    spaceId: row.space_id || null,
    moodDate,
    ownerTimezone,
    emoji: row.emoji,
    source: row.source,
    kissStreak: Math.max(0, row.kiss_streak),
    lastKissAtMs: parseIsoMs(row.last_kiss_at),
    streakExpiresAtMs: parseIsoMs(row.streak_expires_at),
    lockedAtMs: parseIsoMs(row.locked_at),
    petCount: Math.max(0, row.pet_count),
    lastPetAtMs: null,
    petWindowExpiresAtMs: parseIsoMs(row.pet_window_expires_at),
    updatedAtMs,
  };
}

/**
 * Pure client mirror of SQL lazy evaluation:
 * - Clears stale-day rows (`moodDate < ownerToday`)
 * - Locks expired active kiss streaks (`kiss_streak` -> `kiss_locked`, `kissStreak = 0`)
 * - Clears expired hidden kiss streaks under manual moods without disturbing the manual emoji
 * - Resets expired pet-window counts to 0
 */
export function evaluateEffectiveMood(
  record: EphemeralMoodRecord | null | undefined,
  serverNowMs: number,
  options?: { userId?: string; ownerToday?: string; fallbackTimezone?: string },
): EffectiveEphemeralMood {
  const userId = record?.userId ?? options?.userId ?? '';
  const ownerTimezone = record?.ownerTimezone || options?.fallbackTimezone || 'UTC';
  const ownerToday =
    options?.ownerToday ?? localDateInTimeZone(ownerTimezone, new Date(serverNowMs));

  if (!record || !record.moodDate || record.moodDate < ownerToday) {
    return {
      userId,
      moodDate: ownerToday,
      ownerToday,
      ownerTimezone,
      emoji: null,
      source: 'manual',
      kissStreak: 0,
      streakExpiresAtMs: null,
      streakRemainingMs: 0,
      lockedAtMs: null,
      petCount: 0,
      petWindowExpiresAtMs: null,
      isSpicy: false,
      updatedAtMs: record?.updatedAtMs ?? serverNowMs,
    };
  }

  const streakExpired =
    record.streakExpiresAtMs !== null && serverNowMs >= record.streakExpiresAtMs;

  let source: EphemeralMoodSource = record.source;
  let kissStreak = record.kissStreak;
  let streakExpiresAtMs = record.streakExpiresAtMs;
  let lockedAtMs = record.lockedAtMs;

  if (streakExpired) {
    if (record.source === 'kiss_streak') {
      source = 'kiss_locked';
      lockedAtMs = record.streakExpiresAtMs;
    }
    kissStreak = 0;
    streakExpiresAtMs = null;
  }

  const streakRemainingMs =
    streakExpiresAtMs !== null ? Math.max(0, streakExpiresAtMs - serverNowMs) : 0;

  const petWindowActive =
    record.petWindowExpiresAtMs !== null &&
    serverNowMs < record.petWindowExpiresAtMs &&
    record.petCount > 0;

  const effective: EffectiveEphemeralMood = {
    userId,
    moodDate: record.moodDate,
    ownerToday,
    ownerTimezone,
    emoji: record.emoji,
    source,
    kissStreak,
    streakExpiresAtMs,
    streakRemainingMs,
    lockedAtMs,
    petCount: petWindowActive ? record.petCount : 0,
    petWindowExpiresAtMs: petWindowActive ? record.petWindowExpiresAtMs : null,
    isSpicy: false,
    updatedAtMs: record.updatedAtMs,
  };
  effective.isSpicy = isSpicyMoodState(effective);
  return effective;
}

/** Pure transition for manual mood selection or clear (`emoji = null`). */
export function applyManualMoodTransition(
  prev: EphemeralMoodRecord | null | undefined,
  input: {
    userId: string;
    spaceId: string | null;
    emoji: string | null;
    nowMs: number;
    ownerTimezone?: string;
  },
): EphemeralMoodRecord {
  const ownerTimezone = input.ownerTimezone || prev?.ownerTimezone || 'UTC';
  const today = localDateInTimeZone(ownerTimezone, new Date(input.nowMs));
  return {
    userId: input.userId,
    spaceId: input.spaceId,
    moodDate: today,
    ownerTimezone,
    emoji: input.emoji,
    source: 'manual',
    kissStreak: 0,
    lastKissAtMs: null,
    streakExpiresAtMs: null,
    lockedAtMs: null,
    petCount: 0,
    lastPetAtMs: null,
    petWindowExpiresAtMs: null,
    updatedAtMs: input.nowMs,
  };
}

/**
 * Pure transition for a completed kiss (exact mirror of SQL `record_kiss_ephemeral_mood`).
 * - Stale day resets cleanly and starts streak at 1 (`😚`).
 * - Manual mood holds through kisses 1-2 and yields at kiss 3 (`🥰`).
 * - Expired/locked streak restarts at 1 (`😚`).
 */
export function applyKissMoodTransition(
  prev: EphemeralMoodRecord | null | undefined,
  input: {
    userId: string;
    spaceId: string | null;
    nowMs: number;
    ownerTimezone?: string;
  },
): EphemeralMoodRecord {
  const ownerTimezone = input.ownerTimezone || prev?.ownerTimezone || 'UTC';
  const today = localDateInTimeZone(ownerTimezone, new Date(input.nowMs));
  const isStaleDay = !prev || !prev.moodDate || prev.moodDate < today;

  let nextStreak: number;
  let nextEmoji: string | null;
  let nextSource: EphemeralMoodSource;

  if (isStaleDay) {
    nextStreak = 1;
    nextEmoji = resolveKissStreakEmoji(1);
    nextSource = 'kiss_streak';
  } else {
    const manualPinned = prev.source === 'manual' && prev.emoji !== null;
    const withinWindow =
      prev.streakExpiresAtMs !== null && prev.streakExpiresAtMs > input.nowMs;
    nextStreak = withinWindow ? Math.min(999, prev.kissStreak + 1) : 1;

    if (manualPinned && nextStreak < 3) {
      nextEmoji = prev.emoji;
      nextSource = 'manual';
    } else {
      nextEmoji = resolveKissStreakEmoji(nextStreak);
      nextSource = 'kiss_streak';
    }
  }

  return {
    userId: input.userId,
    spaceId: input.spaceId,
    moodDate: today,
    ownerTimezone,
    emoji: nextEmoji,
    source: nextSource,
    kissStreak: nextStreak,
    lastKissAtMs: input.nowMs,
    streakExpiresAtMs: input.nowMs + KISS_STREAK_WINDOW_MS,
    lockedAtMs: null,
    petCount: isStaleDay ? 0 : (prev?.petCount ?? 0),
    lastPetAtMs: isStaleDay ? null : (prev?.lastPetAtMs ?? null),
    petWindowExpiresAtMs: isStaleDay ? null : (prev?.petWindowExpiresAtMs ?? null),
    updatedAtMs: input.nowMs,
  };
}

/**
 * Pure transition for a pet interaction (exact mirror of SQL `record_pet_ephemeral_mood`):
 * - Stale-day reset runs BEFORE counting the pet so yesterday's emoji never leaks into today.
 * - Strict 3-minute window from pet #1: `petWindowExpiresAtMs` is only set when count starts at 1
 *   and is NEVER extended by subsequent pets inside the same window.
 * - Lifts on the 3rd pet within the window ONLY when empty or already `pet_lift` (`🐾` <-> `🥹`);
 *   never overrides `manual`, active `kiss_streak`, or `kiss_locked`.
 */
export function applyPetMoodTransition(
  prev: EphemeralMoodRecord | null | undefined,
  input: {
    userId: string;
    spaceId: string | null;
    nowMs: number;
    ownerTimezone?: string;
  },
): { record: EphemeralMoodRecord; lifted: boolean } {
  const ownerTimezone = input.ownerTimezone || prev?.ownerTimezone || 'UTC';
  const today = localDateInTimeZone(ownerTimezone, new Date(input.nowMs));
  const isStaleDay = !prev || !prev.moodDate || prev.moodDate < today;

  // Step 1: Resolve clean base state (resetting stale-day rows BEFORE counting the pet).
  let baseEmoji: string | null;
  let baseSource: EphemeralMoodSource;
  let baseKissStreak: number;
  let baseLastKissAtMs: number | null;
  let baseStreakExpiresAtMs: number | null;
  let baseLockedAtMs: number | null;
  let basePetCount: number;
  let basePetWindowExpiresAtMs: number | null;

  if (isStaleDay) {
    baseEmoji = null;
    baseSource = 'manual';
    baseKissStreak = 0;
    baseLastKissAtMs = null;
    baseStreakExpiresAtMs = null;
    baseLockedAtMs = null;
    basePetCount = 0;
    basePetWindowExpiresAtMs = null;
  } else {
    baseEmoji = prev.emoji;
    baseLastKissAtMs = prev.lastKissAtMs;
    basePetCount = prev.petCount;
    basePetWindowExpiresAtMs = prev.petWindowExpiresAtMs;

    const streakExpired =
      prev.streakExpiresAtMs !== null && prev.streakExpiresAtMs <= input.nowMs;
    if (prev.source === 'kiss_streak' && streakExpired) {
      baseSource = 'kiss_locked';
      baseKissStreak = 0;
      baseStreakExpiresAtMs = null;
      baseLockedAtMs = prev.streakExpiresAtMs;
    } else if (streakExpired) {
      baseSource = prev.source;
      baseKissStreak = 0;
      baseStreakExpiresAtMs = null;
      baseLockedAtMs = prev.lockedAtMs;
    } else {
      baseSource = prev.source;
      baseKissStreak = prev.kissStreak;
      baseStreakExpiresAtMs = prev.streakExpiresAtMs;
      baseLockedAtMs = prev.lockedAtMs;
    }
  }

  // Step 2: Strict 3-minute pet window from pet #1 (do NOT extend on pet #2/#3).
  let nextPetCount: number;
  let nextPetWindowExpiresAtMs: number | null;
  if (
    basePetCount > 0 &&
    basePetWindowExpiresAtMs !== null &&
    basePetWindowExpiresAtMs > input.nowMs
  ) {
    nextPetCount = Math.min(99, basePetCount + 1);
    nextPetWindowExpiresAtMs = basePetWindowExpiresAtMs;
  } else {
    nextPetCount = 1;
    nextPetWindowExpiresAtMs = input.nowMs + PET_STREAK_WINDOW_MS;
  }

  // Step 3: Lift only if empty or already pet_lift.
  const canLift = baseEmoji === null || baseSource === 'pet_lift';
  let lifted = false;
  let nextEmoji = baseEmoji;
  let nextSource = baseSource;

  if (canLift && nextPetCount >= PET_LIFT_THRESHOLD) {
    lifted = true;
    nextPetCount = 0;
    nextPetWindowExpiresAtMs = null;
    nextEmoji = baseEmoji === PET_LIFT_EMOJIS[0] ? PET_LIFT_EMOJIS[1] : PET_LIFT_EMOJIS[0];
    nextSource = 'pet_lift';
  }

  return {
    lifted,
    record: {
      userId: input.userId,
      spaceId: input.spaceId,
      moodDate: today,
      ownerTimezone,
      emoji: nextEmoji,
      source: nextSource,
      kissStreak: baseKissStreak,
      lastKissAtMs: baseLastKissAtMs,
      streakExpiresAtMs: baseStreakExpiresAtMs,
      lockedAtMs: baseLockedAtMs,
      petCount: nextPetCount,
      lastPetAtMs: input.nowMs,
      petWindowExpiresAtMs: nextPetWindowExpiresAtMs,
      updatedAtMs: input.nowMs,
    },
  };
}

/**
 * Exact milliseconds from `nowMs` until the next local calendar day (`YYYY-MM-DD`)
 * in `timeZone`, handling DST transitions cleanly via binary search.
 */
export function msUntilNextLocalMidnight(nowMs: number, timeZone: string): number {
  const today = localDateInTimeZone(timeZone, new Date(nowMs));
  // 26h safely covers 25-hour fall-back DST days.
  let lo = Math.floor(nowMs / 1000);
  let hi = lo + 26 * 3600;
  if (localDateInTimeZone(timeZone, new Date(hi * 1000)) === today) {
    return 24 * 3600 * 1000;
  }
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (localDateInTimeZone(timeZone, new Date(mid * 1000)) === today) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return Math.max(1000, lo * 1000 - nowMs);
}

const MAX_TIMER_DELAY_MS = 2_147_483_000;

/**
 * Computes the earliest upcoming transition delay (in ms) across ALL tracked users
 * (both self and partner): kiss-streak expiry, pet-window expiry, or local midnight
 * day rollover. Returns `null` when no timer is needed.
 */
export function computeNextMoodTransitionDelayMs(
  records: readonly EphemeralMoodRecord[],
  serverNowMs: number,
): number | null {
  let earliestMs = Infinity;

  for (const record of records) {
    const tz = record.ownerTimezone || 'UTC';
    const today = localDateInTimeZone(tz, new Date(serverNowMs));
    if (!record.moodDate || record.moodDate < today) continue;

    if (record.streakExpiresAtMs !== null && record.streakExpiresAtMs > serverNowMs) {
      earliestMs = Math.min(earliestMs, record.streakExpiresAtMs - serverNowMs + 50);
    }

    if (record.petWindowExpiresAtMs !== null && record.petWindowExpiresAtMs > serverNowMs) {
      earliestMs = Math.min(earliestMs, record.petWindowExpiresAtMs - serverNowMs + 50);
    }

    const hasStateToRollOver =
      record.emoji !== null || record.kissStreak > 0 || record.petCount > 0;
    if (hasStateToRollOver) {
      const midnightDelay = msUntilNextLocalMidnight(serverNowMs, tz) + 50;
      earliestMs = Math.min(earliestMs, midnightDelay);
    }
  }

  if (!Number.isFinite(earliestMs)) return null;
  return Math.min(MAX_TIMER_DELAY_MS, Math.max(50, Math.ceil(earliestMs)));
}

/** Formats remaining streak milliseconds as `m:ss` (e.g. `2:14`). */
export function formatStreakCountdown(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${String(sec).padStart(2, '0')}`;
}
