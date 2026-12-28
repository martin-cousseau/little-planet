import { findGift } from '@/features/gym/rewards';
import {
  addDays,
  instantToDay,
  isDayInWindow,
  isFutureInstant,
  isValidDayKey,
} from './calendar';
import type {
  AnalyticsClock,
  CalendarWindow,
  DayKey,
  RoomDigestInput,
  TimeBucket,
} from './contracts';
import { aggregateSharedRoomProductivity } from './productivity';

export interface WeeklyDigestMilestone {
  day: DayKey;
  label: string;
}

export interface WeeklyDigest {
  start: DayKey;
  endExclusive: DayKey;
  sharedSessions: number;
  rewardedWorkouts: number;
  coinsEarned: number;
  sharedTasksCompleted: number;
  sharedGoalsAchieved: number;
  focusHours: number | null;
  top3HitRate: number | null;
  milestones: readonly WeeklyDigestMilestone[];
}

export interface RoomActivityBucket {
  key: DayKey;
  sharedSessions: number;
  rewardedWorkouts: number;
  coinsEarned: number;
  milestones: number;
}

export const FALLBACK_GIFT_LABEL = 'Room gift unlocked';

/** Returns whether `day` is a Sunday in the Gregorian calendar. */
export function isSunday(day: DayKey): boolean {
  if (!isValidDayKey(day)) throw new Error(`Invalid day key: ${day}`);
  return new Date(`${day}T00:00:00Z`).getUTCDay() === 0;
}

/** Most recent Sunday on or before `today`. */
export function latestSunday(today: DayKey): DayKey {
  if (!isValidDayKey(today)) throw new Error(`Invalid day key: ${today}`);
  const utcDay = new Date(`${today}T00:00:00Z`).getUTCDay();
  return utcDay === 0 ? today : addDays(today, -utcDay);
}

/**
 * Latest archived Monday–Sunday recap end date.
 * On Sunday, steps back one week so the archive never duplicates the live Sunday digest.
 */
export function latestArchiveSunday(today: DayKey): DayKey {
  const sunday = latestSunday(today);
  return sunday === today ? addDays(sunday, -7) : sunday;
}

/** Trailing seven local calendar days ending on `endInclusive` (inclusive). */
export function digestWindowEnding(endInclusive: DayKey): CalendarWindow {
  if (!isValidDayKey(endInclusive)) throw new Error(`Invalid day key: ${endInclusive}`);
  return {
    start: addDays(endInclusive, -6),
    endExclusive: addDays(endInclusive, 1),
  };
}

/** Moves a weekly digest window back by exactly seven calendar days. */
export function previousDigestWindow(current: CalendarWindow): CalendarWindow {
  return {
    start: addDays(current.start, -7),
    endExclusive: addDays(current.endExclusive, -7),
  };
}

/** Moves a weekly digest window forward by exactly seven calendar days. */
export function nextDigestWindow(current: CalendarWindow): CalendarWindow {
  return {
    start: addDays(current.start, 7),
    endExclusive: addDays(current.endExclusive, 7),
  };
}

/** Finds the earliest valid non-future shared-room event day for archive bounds. */
export function earliestSharedEventDay(
  input: RoomDigestInput,
  clock: AnalyticsClock,
): DayKey | null {
  let earliest: DayKey | null = null;
  const consider = (day: DayKey | null) => {
    if (!day || day > clock.today) return;
    if (earliest === null || day < earliest) earliest = day;
  };

  for (const session of input.sessions) {
    if (isValidDayKey(session.day)) consider(session.day);
  }
  for (const credit of input.credits) {
    if (!Number.isFinite(credit.delta) || credit.delta <= 0) continue;
    if (isFutureInstant(credit.createdAt, clock.nowMs)) continue;
    consider(instantToDay(credit.createdAt, clock.timeZone));
  }
  for (const gift of input.gifts) {
    if (isFutureInstant(gift.unlockedAt, clock.nowMs)) continue;
    consider(instantToDay(gift.unlockedAt, clock.timeZone));
  }
  for (const task of input.tasks ?? []) {
    if (task.sharedWithPartner !== true || !task.isCompleted || !task.completedAt) continue;
    if (isFutureInstant(task.completedAt, clock.nowMs)) continue;
    consider(instantToDay(task.completedAt, clock.timeZone));
  }
  for (const goal of input.goals ?? []) {
    if (goal.sharedWithPartner !== true || goal.status !== 'done' || !goal.completedAt) continue;
    if (isFutureInstant(goal.completedAt, clock.nowMs)) continue;
    consider(instantToDay(goal.completedAt, clock.timeZone));
  }

  return earliest;
}

/**
 * Builds a privacy-preserving weekly room digest exclusively from authorized shared feeds:
 * - `gym_sessions` (shared manual sessions)
 * - `space_currency_ledger` positive deltas (coins earned & rewarded workout credits)
 * - `space_gifts` (shared milestone unlocks)
 *
 * Manual shared sessions and rewarded tracker workouts are kept strictly separate.
 * Never receives journal, cycle, private workout, note, or member-identity data.
 */
export function buildWeeklyDigest(
  input: RoomDigestInput,
  window: CalendarWindow,
  clock: AnalyticsClock,
): WeeklyDigest {
  const sessionIds = new Set<string>();
  for (const session of input.sessions) {
    if (!session.id || !isValidDayKey(session.day)) continue;
    if (session.day > clock.today) continue;
    if (isDayInWindow(session.day, window)) {
      sessionIds.add(session.id);
    }
  }

  const creditsById = new Map<string, (typeof input.credits)[number]>();
  for (const credit of input.credits) {
    if (!credit.id) continue;
    if (!Number.isFinite(credit.delta) || credit.delta <= 0) continue;
    if (isFutureInstant(credit.createdAt, clock.nowMs)) continue;
    creditsById.set(credit.id, credit);
  }

  let rewardedWorkouts = 0;
  let coinsEarned = 0;

  for (const credit of creditsById.values()) {
    const day = instantToDay(credit.createdAt, clock.timeZone);
    if (!day || day > clock.today || !isDayInWindow(day, window)) continue;
    coinsEarned += credit.delta;
    if (credit.kind === 'gym_workout') {
      rewardedWorkouts += 1;
    }
  }

  const giftsById = new Map<string, { day: DayKey; unlockedAt: string; giftKey: string; id: string }>();
  for (const gift of input.gifts) {
    if (!gift.id) continue;
    if (isFutureInstant(gift.unlockedAt, clock.nowMs)) continue;
    const day = instantToDay(gift.unlockedAt, clock.timeZone);
    if (!day || day > clock.today || !isDayInWindow(day, window)) continue;
    giftsById.set(gift.id, {
      id: gift.id,
      day,
      unlockedAt: gift.unlockedAt,
      giftKey: gift.giftKey,
    });
  }

  const milestones: WeeklyDigestMilestone[] = [...giftsById.values()]
    .sort(
      (a, b) =>
        Date.parse(a.unlockedAt) - Date.parse(b.unlockedAt) || a.id.localeCompare(b.id),
    )
    .map((gift) => ({
      day: gift.day,
      label: findGift(gift.giftKey)?.label ?? FALLBACK_GIFT_LABEL,
    }));

  const sharedProductivity = aggregateSharedRoomProductivity(
    input.tasks ?? [],
    input.goals ?? [],
    window,
    clock,
  );

  return {
    start: window.start,
    endExclusive: window.endExclusive,
    sharedSessions: sessionIds.size,
    rewardedWorkouts,
    coinsEarned: Math.round(coinsEarned),
    sharedTasksCompleted: sharedProductivity.sharedTasksCompleted,
    sharedGoalsAchieved: sharedProductivity.sharedGoalsAchieved,
    focusHours: null,
    top3HitRate: null,
    milestones,
  };
}

/** Horizon-responsive shared room activity buckets for the chart beneath the digest. */
export function aggregateRoomActivityHistory(
  input: RoomDigestInput,
  buckets: readonly TimeBucket[],
  clock: AnalyticsClock,
): RoomActivityBucket[] {
  return buckets.map((bucket) => {
    const digest = buildWeeklyDigest(input, bucket, clock);
    return {
      key: bucket.key,
      sharedSessions: digest.sharedSessions,
      rewardedWorkouts: digest.rewardedWorkouts,
      coinsEarned: digest.coinsEarned,
      milestones: digest.milestones.length,
    };
  });
}
