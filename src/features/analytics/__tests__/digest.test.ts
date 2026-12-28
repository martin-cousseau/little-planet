import { describe, expect, it } from 'vitest';
import type { RoomDigestInput } from '../contracts';
import {
  buildWeeklyDigest,
  digestWindowEnding,
  earliestSharedEventDay,
  FALLBACK_GIFT_LABEL,
  isSunday,
  latestArchiveSunday,
  latestSunday,
  nextDigestWindow,
  previousDigestWindow,
} from '../digest';
import {
  makeClock,
  makeSharedCredit,
  makeSharedGift,
  makeSharedGoalMetric,
  makeSharedSession,
  makeSharedTaskMetric,
} from './fixtures';

describe('weekly room digest', () => {
  it('computes live 7-day windows, Monday-to-Sunday archived windows, and avoids duplicating Sunday live card', () => {
    // Monday 2026-12-28
    expect(isSunday('2026-12-28')).toBe(false);
    expect(digestWindowEnding('2026-12-28')).toEqual({
      start: '2026-12-22',
      endExclusive: '2026-12-29',
    });
    expect(latestSunday('2026-12-28')).toBe('2026-12-27');
    expect(latestArchiveSunday('2026-12-28')).toBe('2026-12-27');

    const latestRecap = digestWindowEnding(latestArchiveSunday('2026-12-28'));
    expect(latestRecap).toEqual({ start: '2026-12-21', endExclusive: '2026-12-28' });

    const prevRecap = previousDigestWindow(latestRecap);
    expect(prevRecap).toEqual({ start: '2026-12-14', endExclusive: '2026-12-21' });
    expect(nextDigestWindow(prevRecap)).toEqual(latestRecap);

    // Sunday 2026-12-27: live card is Dec 21..27, so archive starts at Dec 14..20 (no duplicate!)
    expect(isSunday('2026-12-27')).toBe(true);
    expect(latestSunday('2026-12-27')).toBe('2026-12-27');
    expect(latestArchiveSunday('2026-12-27')).toBe('2026-12-20');
  });

  it('navigates cleanly across year boundaries', () => {
    const newYearWeek = digestWindowEnding('2027-01-03'); // Mon Dec 28, 2026 – Sun Jan 3, 2027
    expect(newYearWeek).toEqual({ start: '2026-12-28', endExclusive: '2027-01-04' });
    expect(previousDigestWindow(newYearWeek)).toEqual({
      start: '2026-12-21',
      endExclusive: '2026-12-28',
    });
    expect(nextDigestWindow(newYearWeek)).toEqual({
      start: '2027-01-04',
      endExclusive: '2027-01-11',
    });
  });

  it('counts positive credits once, excludes spending, keeps manual sessions separate from rewarded workouts, and formats gifts', () => {
    const clock = makeClock('2026-12-28', 'UTC', '2026-12-28T20:00:00Z');
    const window = digestWindowEnding('2026-12-27'); // Dec 21–27

    const dupWorkoutCredit = makeSharedCredit({
      createdAt: '2026-12-23T15:00:00Z',
      delta: 120,
      kind: 'gym_workout',
    });

    const input: RoomDigestInput = {
      sessions: [
        makeSharedSession('2026-12-22'),
        makeSharedSession('2026-12-24'),
        makeSharedSession('2026-12-10'), // outside window
      ],
      credits: [
        dupWorkoutCredit,
        dupWorkoutCredit, // duplicate ID counted once
        makeSharedCredit({ createdAt: '2026-12-25T09:00:00Z', delta: 25, kind: 'other' }),
        makeSharedCredit({ createdAt: '2026-12-25T10:00:00Z', delta: -40, kind: 'other' }), // spending excluded
        makeSharedCredit({ createdAt: '2026-12-29T10:00:00Z', delta: 100, kind: 'gym_workout' }), // future excluded
      ],
      gifts: [
        makeSharedGift({ unlockedAt: '2026-12-23T15:01:00Z', giftKey: 'golden_dumbbell_trophy' }),
        makeSharedGift({ unlockedAt: '2026-12-26T18:00:00Z', giftKey: 'unknown_future_gift' }),
      ],
    };

    const digest = buildWeeklyDigest(input, window, clock);
    expect(digest.sharedSessions).toBe(2);
    expect(digest.rewardedWorkouts).toBe(1);
    expect(digest.coinsEarned).toBe(145);
    expect(digest.focusHours).toBeNull();
    expect(digest.top3HitRate).toBeNull();
    expect(digest.milestones).toEqual([
      { day: '2026-12-23', label: 'Golden Dumbbell Trophy' },
      { day: '2026-12-26', label: FALLBACK_GIFT_LABEL },
    ]);

    expect(earliestSharedEventDay(input, clock)).toBe('2026-12-10');

    // Empty intermediate week preserved honestly
    const emptyWeek = buildWeeklyDigest(input, digestWindowEnding('2026-12-20'), clock);
    expect(emptyWeek.sharedSessions).toBe(0);
    expect(emptyWeek.rewardedWorkouts).toBe(0);
    expect(emptyWeek.coinsEarned).toBe(0);
    expect(emptyWeek.milestones).toEqual([]);
  });

  it('counts shared tasks and goals in window, excludes private/solo rows, and omits member identity', () => {
    const clock = makeClock('2026-12-28', 'UTC', '2026-12-28T20:00:00Z');
    const window = digestWindowEnding('2026-12-28'); // Dec 22–28

    const input: RoomDigestInput = {
      sessions: [],
      credits: [],
      gifts: [],
      tasks: [
        makeSharedTaskMetric({ completedAt: '2026-12-23T10:00:00Z', sharedWithPartner: true }),
        makeSharedTaskMetric({ completedAt: '2026-12-27T16:00:00Z', sharedWithPartner: true }),
        // Solo/private task MUST be ignored even if passed directly into digest!
        makeSharedTaskMetric({ completedAt: '2026-12-27T17:00:00Z', sharedWithPartner: false }),
        // Incomplete shared task excluded
        makeSharedTaskMetric({ isCompleted: false, completedAt: null, sharedWithPartner: true }),
        // Outside window (too old) and future excluded
        makeSharedTaskMetric({ completedAt: '2026-12-10T10:00:00Z', sharedWithPartner: true }),
        makeSharedTaskMetric({ completedAt: '2026-12-29T10:00:00Z', sharedWithPartner: true }),
      ],
      goals: [
        makeSharedGoalMetric({ status: 'done', completedAt: '2026-12-25T14:00:00Z', sharedWithPartner: true }),
        // Private goal MUST be ignored!
        makeSharedGoalMetric({ status: 'done', completedAt: '2026-12-25T15:00:00Z', sharedWithPartner: false }),
        // Active shared goal not yet done
        makeSharedGoalMetric({ status: 'active', progressPct: 60, completedAt: null, sharedWithPartner: true }),
      ],
    };

    const digest = buildWeeklyDigest(input, window, clock);
    expect(digest.sharedTasksCompleted).toBe(2);
    expect(digest.sharedGoalsAchieved).toBe(1);
    expect(earliestSharedEventDay(input, clock)).toBe('2026-12-10');
  });

  it('produces zero private journal, cycle, member-identity, or metadata fields in output', () => {
    const clock = makeClock('2026-12-28');
    const window = digestWindowEnding('2026-12-28');
    const digest = buildWeeklyDigest({ sessions: [], credits: [], gifts: [] }, window, clock);

    expect(Object.keys(digest).sort()).toEqual([
      'coinsEarned',
      'endExclusive',
      'focusHours',
      'milestones',
      'rewardedWorkouts',
      'sharedGoalsAchieved',
      'sharedSessions',
      'sharedTasksCompleted',
      'start',
      'top3HitRate',
    ]);
  });
});
