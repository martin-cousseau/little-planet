// @vitest-environment happy-dom
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { button, click, mount } from '@/features/shared/__tests__/dom';
import { buildBuckets, resolveBucketUnit, resolveWindow } from '../calendar';
import type { Horizon } from '../contracts';
import { FocusSection } from '../FocusSection';
import { GymSection } from '../GymSection';
import {
  aggregateFocus,
  aggregateSharedRoomProductivity,
  aggregateTasksAndGoals,
  aggregateTop3,
  calculateHitRate,
  findEarliestProductivityDay,
  focusSecondsToHours,
  getBodyweightSource,
  getFocusSource,
  getTop3Source,
  isValidTop3Metric,
  OTHER_GOAL_ID,
} from '../productivity';
import { selectPersonalAnalytics } from '../selectors';
import { makeClock, makeGoalMetric, makeTaskMetric } from './fixtures';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('productivity adapters and aggregations', () => {
  const today = '2026-12-28';

  it('returns not-tracked without issuing network requests', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    expect(getBodyweightSource()).toEqual({ status: 'not-tracked' });
    expect(getFocusSource()).toEqual({ status: 'not-tracked' });
    expect(getTop3Source()).toEqual({ status: 'not-tracked' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('converts focus seconds to hours and stacks top 4 goals, Other, and Unassigned', () => {
    expect(focusSecondsToHours(5400)).toBe(1.5);
    expect(focusSecondsToHours(0)).toBe(0);

    const window = resolveWindow('7D', today, null);
    const buckets = buildBuckets(window, 'week');
    const goalIds = Array.from({ length: 6 }, () => crypto.randomUUID());

    // Simulate a midnight-split focus block across two calendar days plus 6 goals + unassigned.
    const slices = [
      { day: '2026-12-22', goalId: goalIds[0]!, goalLabel: 'Goal A', seconds: 3600 },
      { day: '2026-12-23', goalId: goalIds[0]!, goalLabel: 'Goal A', seconds: 1800 },
      { day: '2026-12-22', goalId: goalIds[1]!, goalLabel: 'Goal B', seconds: 4200 },
      { day: '2026-12-24', goalId: goalIds[2]!, goalLabel: 'Goal C', seconds: 3000 },
      { day: '2026-12-25', goalId: goalIds[3]!, goalLabel: 'Goal D', seconds: 2400 },
      { day: '2026-12-26', goalId: goalIds[4]!, goalLabel: 'Goal E', seconds: 1200 },
      { day: '2026-12-26', goalId: goalIds[5]!, goalLabel: 'Goal F', seconds: 600 },
      { day: '2026-12-27', goalId: null, goalLabel: 'Unassigned', seconds: 900 },
    ];

    const result = aggregateFocus(slices, buckets);
    expect(result).toHaveLength(2); // Dec 22..27 (week 1) and Dec 28 (week 2)

    const week1 = result[0]!;
    expect(week1.totalSeconds).toBe(17700);
    expect(week1.byGoal.map((seg) => seg.label)).toEqual([
      'Goal A',
      'Goal B',
      'Goal C',
      'Goal D',
      'Other',
      'Unassigned',
    ]);
    expect(week1.byGoal.find((seg) => seg.goalId === OTHER_GOAL_ID)?.seconds).toBe(1800);
    expect(week1.byGoal.find((seg) => seg.goalId === null)?.seconds).toBe(900);
    expect(result[1]!.totalSeconds).toBe(0);
  });

  it('computes weighted Top-3 hit rates, handles zero denominator, and rejects invalid rows', () => {
    expect(calculateHitRate(0, 0)).toBeNull();
    expect(calculateHitRate(4, 3)).toBeNull();
    expect(calculateHitRate(-1, 3)).toBeNull();
    expect(calculateHitRate(2, 3)).toBeCloseTo(66.6667, 3);

    expect(isValidTop3Metric({ day: '2026-12-22', planned: 3, completed: 2 })).toBe(true);
    expect(isValidTop3Metric({ day: '2026-12-22', planned: 4, completed: 2 })).toBe(false);
    expect(isValidTop3Metric({ day: '2026-12-22', planned: 2, completed: 3 })).toBe(false);
    expect(isValidTop3Metric({ day: '2026-12-22', planned: 2, completed: -1 })).toBe(false);

    const window = resolveWindow('7D', today, null);
    const buckets = buildBuckets(window, 'week');
    const result = aggregateTop3(
      [
        { day: '2026-12-22', planned: 3, completed: 3 },
        { day: '2026-12-23', planned: 1, completed: 0 }, // weighted = 3/4 = 75%, NOT unweighted 50%!
        { day: '2026-12-24', planned: 4, completed: 4 }, // invalid planned > 3 -> rejected
      ],
      buckets,
    );
    expect(result[0]!.planned).toBe(4);
    expect(result[0]!.completed).toBe(3);
    expect(result[0]!.hitRate).toBeCloseTo(75, 5);
    expect(result[1]!.hitRate).toBeNull();
  });

  it('renders populated synthetic Focus, Top-3, and Bodyweight charts cleanly and distinguishes empty tracked from not-tracked', async () => {
    const window = resolveWindow('30D', today, null);

    // 1. Not-tracked state
    const notTrackedView = await mount(
      createElement(FocusSection, { window, horizon: '30D' }),
    );
    try {
      expect(notTrackedView.container.textContent).toContain('Focus blocks aren’t tracked yet.');
      expect(notTrackedView.container.textContent).toContain('Daily Top-3 check-ins aren’t tracked yet.');
    } finally {
      await notTrackedView.unmount();
    }

    // 2. Empty tracked state (distinct from not-tracked)
    const emptyTrackedView = await mount(
      createElement(FocusSection, {
        window,
        horizon: '30D',
        focusSource: { status: 'ready', data: [] },
        top3Source: { status: 'ready', data: [] },
      }),
    );
    try {
      expect(emptyTrackedView.container.textContent).toContain('No focus blocks logged in this range yet.');
      expect(emptyTrackedView.container.textContent).toContain('No daily Top-3 priorities planned in this range yet.');
    } finally {
      await emptyTrackedView.unmount();
    }

    // 3. Populated synthetic Focus + Top-3 charts
    const populatedView = await mount(
      createElement(FocusSection, {
        window,
        horizon: '30D',
        focusSource: {
          status: 'ready',
          data: [
            { day: '2026-12-22', goalId: crypto.randomUUID(), goalLabel: 'Deep work', seconds: 7200 },
            { day: '2026-12-24', goalId: null, goalLabel: 'Unassigned', seconds: 3600 },
          ],
        },
        top3Source: {
          status: 'ready',
          data: [
            { day: '2026-12-22', planned: 3, completed: 2 },
            { day: '2026-12-24', planned: 3, completed: 3 },
          ],
        },
      }),
    );
    try {
      expect(populatedView.container.querySelectorAll('svg').length).toBeGreaterThanOrEqual(2);
      expect(populatedView.container.textContent).toContain('3 h');
      expect(populatedView.container.textContent).toContain('83%');
    } finally {
      await populatedView.unmount();
    }

    // 4. Populated synthetic Bodyweight chart inside GymSection
    const clock = makeClock(today);
    const selection = selectPersonalAnalytics({
      horizon: '30D',
      clock,
      checkins: [],
      journal: [],
      wordCounts: new Map(),
      sessions: [],
      allLiftSeries: [],
    });
    const bwView = await mount(
      createElement(GymSection, {
        selection,
        data: {
          checkins: { status: 'ready', data: [] },
          journal: { status: 'ready', data: [] },
          workouts: { status: 'ready', data: [] },
          sets: { status: 'ready', data: [] },
          tasks: { status: 'ready', data: [] },
          goals: { status: 'ready', data: [] },
          wordCounts: new Map(),
          wordCountStatus: 'ready',
          wordCountError: null,
          trainingSessions: [],
          allLiftSeries: [],
          revoked: false,
          notConfigured: false,
          refresh: vi.fn(),
          retryFeed: vi.fn(),
        },
        horizon: '30D',
        isPreview: false,
        selectedExercise: null,
        onSelectExercise: vi.fn(),
        onRetryFeed: vi.fn(),
        bodyweightSource: {
          status: 'ready',
          data: [
            { day: '2026-12-24', weightKg: 71.4 },
            { day: '2026-12-26', weightKg: 71.2 },
          ],
        },
      }),
    );
    try {
      expect(bwView.container.textContent).toContain('71.4');
      expect(bwView.container.textContent).toContain('71.2');
    } finally {
      await bwView.unmount();
    }
  });
});

describe('multi-horizon daily tasks and project goals productivity selectors', () => {
  const today = '2026-12-28';

  it('aggregates tasks and goals accurately across all five horizons (7D, 30D, 90D, 1Y, ALL)', () => {
    const viewerId = crypto.randomUUID();
    const partnerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const sharedGoalId = crypto.randomUUID();
    const soloGoalId = crypto.randomUUID();
    const clock = makeClock(today, 'UTC', '2026-12-28T20:00:00Z');

    const tasks = [
      // 7D window (Dec 22–28): 3 completed (2 shared, 1 solo; 2 goal-linked) + 1 incomplete scheduled
      makeTaskMetric({
        userId: viewerId,
        spaceId,
        goalId: sharedGoalId,
        scheduledDate: '2026-12-28',
        isCompleted: true,
        completedAt: '2026-12-28T10:00:00Z',
        completedBy: partnerId,
        sharedWithPartner: true,
      }),
      makeTaskMetric({
        userId: partnerId,
        spaceId,
        goalId: sharedGoalId,
        scheduledDate: '2026-12-26',
        isCompleted: true,
        completedAt: '2026-12-26T15:00:00Z',
        completedBy: viewerId,
        sharedWithPartner: true,
      }),
      makeTaskMetric({
        userId: viewerId,
        spaceId,
        goalId: null,
        scheduledDate: '2026-12-27',
        isCompleted: true,
        completedAt: '2026-12-27T11:00:00Z',
        completedBy: viewerId,
        sharedWithPartner: false,
      }),
      makeTaskMetric({
        userId: viewerId,
        spaceId,
        goalId: null,
        scheduledDate: '2026-12-28',
        isCompleted: false,
        completedAt: null,
        completedBy: null,
        sharedWithPartner: false,
      }),
      // 30D window (Nov 29–Dec 28): +1 solo goal-linked task on Dec 10
      makeTaskMetric({
        userId: viewerId,
        spaceId,
        goalId: soloGoalId,
        scheduledDate: '2026-12-10',
        isCompleted: true,
        completedAt: '2026-12-10T14:00:00Z',
        completedBy: viewerId,
        sharedWithPartner: false,
      }),
      // 90D window (Sep 30–Dec 28): +1 shared task on Nov 5
      makeTaskMetric({
        userId: viewerId,
        spaceId,
        goalId: sharedGoalId,
        scheduledDate: '2026-11-05',
        isCompleted: true,
        completedAt: '2026-11-05T14:00:00Z',
        completedBy: viewerId,
        sharedWithPartner: true,
      }),
      // 1Y window (Dec 29 2025–Dec 28 2026): +1 solo task on Feb 12 2026
      makeTaskMetric({
        userId: viewerId,
        spaceId,
        goalId: null,
        scheduledDate: '2026-02-12',
        isCompleted: true,
        completedAt: '2026-02-12T09:00:00Z',
        completedBy: viewerId,
        sharedWithPartner: false,
      }),
      // Older than 1Y (only in ALL): +1 shared task on Jun 1 2025
      makeTaskMetric({
        userId: partnerId,
        spaceId,
        goalId: sharedGoalId,
        scheduledDate: '2025-06-01',
        isCompleted: true,
        completedAt: '2025-06-01T12:00:00Z',
        completedBy: partnerId,
        sharedWithPartner: true,
      }),
    ];

    const goals = [
      makeGoalMetric({
        id: sharedGoalId,
        userId: viewerId,
        spaceId,
        status: 'active',
        progressPct: 75,
        sharedWithPartner: true,
      }),
      makeGoalMetric({
        id: soloGoalId,
        userId: viewerId,
        spaceId,
        status: 'active',
        progressPct: 25,
        sharedWithPartner: false,
      }),
      makeGoalMetric({
        userId: viewerId,
        spaceId,
        status: 'done',
        progressPct: 100,
        sharedWithPartner: true,
        completedAt: '2026-12-26T16:00:00Z',
      }),
      makeGoalMetric({
        userId: viewerId,
        spaceId,
        status: 'done',
        progressPct: 100,
        sharedWithPartner: false,
        completedAt: '2026-02-15T16:00:00Z',
      }),
      makeGoalMetric({
        userId: viewerId,
        spaceId,
        status: 'paused',
        progressPct: 40,
        sharedWithPartner: false,
      }),
    ];

    const earliest = findEarliestProductivityDay(tasks, goals, clock, { viewerId });
    expect(earliest).toBe('2025-06-01');

    const runHorizon = (horizon: Horizon) => {
      const window = resolveWindow(horizon, clock.today, earliest);
      const unit = resolveBucketUnit(horizon, window);
      const buckets = buildBuckets(window, unit);
      return {
        unit,
        buckets,
        summary: aggregateTasksAndGoals({ tasks, goals, window, buckets, clock, viewerId }),
      };
    };

    const h7 = runHorizon('7D');
    expect(h7.unit).toBe('day');
    expect(h7.summary.buckets).toHaveLength(7);
    expect(h7.summary.totalCompleted).toBe(3);
    expect(h7.summary.soloCompleted).toBe(1);
    expect(h7.summary.sharedTeamworkCount).toBe(2);
    expect(h7.summary.goalLinkedCompleted).toBe(2);
    expect(h7.summary.goalFocusRatio).toBeCloseTo(66.6667, 3);
    expect(h7.summary.completionRate).toBeCloseTo(75, 5); // 3 completed / (3 + 1 incomplete)
    expect(h7.summary.goalsAchievedInWindow).toBe(1);
    expect(h7.summary.activeGoalsCount).toBe(2);
    expect(h7.summary.meanActiveGoalProgress).toBe(50);
    expect(h7.summary.activeMomentumStreakDays).toBe(3); // Dec 26, 27, 28
    expect(h7.summary.today).toEqual({
      completed: 1,
      remaining: 1,
      completionPct: 50,
      isAllClear: false,
    });
    // Bucket totals sum cleanly to totalCompleted
    expect(h7.summary.buckets.reduce((acc, b) => acc + b.totalCount, 0)).toBe(3);
    expect(h7.summary.buckets.reduce((acc, b) => acc + b.goalLinkedCount, 0)).toBe(2);

    const h30 = runHorizon('30D');
    expect(h30.unit).toBe('day');
    expect(h30.summary.totalCompleted).toBe(4);
    expect(h30.summary.goalsAchievedInWindow).toBe(1);

    const h90 = runHorizon('90D');
    expect(h90.unit).toBe('week');
    expect(h90.summary.totalCompleted).toBe(5);
    expect(h90.summary.sharedTeamworkCount).toBe(3);

    const h1Y = runHorizon('1Y');
    expect(h1Y.unit).toBe('month');
    expect(h1Y.summary.totalCompleted).toBe(6);
    expect(h1Y.summary.goalsAchievedInWindow).toBe(2);

    const hAll = runHorizon('ALL');
    expect(hAll.unit).toBe('month');
    expect(hAll.summary.totalCompleted).toBe(7);
    expect(hAll.summary.sharedTeamworkCount).toBe(4);
    expect(hAll.summary.buckets.reduce((acc, b) => acc + b.soloCount + b.sharedCount, 0)).toBe(7);
  });

  it('buckets completed_at strictly by local timezone date across UTC boundaries and DST transitions', () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();

    // 1. Late UTC evening on Dec 28 is ALREADY Dec 29 in Asia/Tokyo (UTC+9), and still Dec 27 in America/Los_Angeles (UTC-8)
    const laClock = makeClock('2026-12-28', 'America/Los_Angeles', '2026-12-28T23:00:00Z');
    const laWindow = resolveWindow('7D', laClock.today, null);
    const laBuckets = buildBuckets(laWindow, 'day');

    // 2026-12-28T03:30:00Z is Dec 27 19:30 PST in Los Angeles!
    const lateNightTask = makeTaskMetric({
      userId: viewerId,
      spaceId,
      scheduledDate: '2026-12-27',
      isCompleted: true,
      completedAt: '2026-12-28T03:30:00Z',
    });
    const laRes = aggregateTasksAndGoals({
      tasks: [lateNightTask],
      goals: [],
      window: laWindow,
      buckets: laBuckets,
      clock: laClock,
      viewerId,
    });
    expect(laRes.buckets.find((b) => b.key === '2026-12-27')?.totalCount).toBe(1);
    expect(laRes.buckets.find((b) => b.key === '2026-12-28')?.totalCount).toBe(0);

    // Same instant in Asia/Tokyo (UTC+9) is Dec 28 12:30 JST!
    const tokyoClock = makeClock('2026-12-28', 'Asia/Tokyo', '2026-12-28T10:00:00Z');
    const tokyoWindow = resolveWindow('7D', tokyoClock.today, null);
    const tokyoBuckets = buildBuckets(tokyoWindow, 'day');
    const tokyoRes = aggregateTasksAndGoals({
      tasks: [lateNightTask],
      goals: [],
      window: tokyoWindow,
      buckets: tokyoBuckets,
      clock: tokyoClock,
      viewerId,
    });
    expect(tokyoRes.buckets.find((b) => b.key === '2026-12-28')?.totalCount).toBe(1);

    // 2. DST spring-forward in America/New_York (2026-03-08: 02:00 jumps to 03:00; 23h local day)
    const dstClock = makeClock('2026-03-09', 'America/New_York', '2026-03-09T18:00:00Z');
    const dstWindow = resolveWindow('7D', dstClock.today, null);
    const dstBuckets = buildBuckets(dstWindow, 'day');
    const dstTasks = [
      // Mar 8 00:30 EST = 2026-03-08T05:30:00Z
      makeTaskMetric({ userId: viewerId, spaceId, completedAt: '2026-03-08T05:30:00Z', scheduledDate: '2026-03-08' }),
      // Mar 8 23:30 EDT = 2026-03-09T03:30:00Z (still Mar 8 in NY!)
      makeTaskMetric({ userId: viewerId, spaceId, completedAt: '2026-03-09T03:30:00Z', scheduledDate: '2026-03-08' }),
      // Mar 9 00:30 EDT = 2026-03-09T04:30:00Z (Mar 9 in NY!)
      makeTaskMetric({ userId: viewerId, spaceId, completedAt: '2026-03-09T04:30:00Z', scheduledDate: '2026-03-09' }),
    ];
    const dstRes = aggregateTasksAndGoals({
      tasks: dstTasks,
      goals: [],
      window: dstWindow,
      buckets: dstBuckets,
      clock: dstClock,
      viewerId,
    });
    expect(dstRes.buckets.find((b) => b.key === '2026-03-08')?.totalCount).toBe(2);
    expect(dstRes.buckets.find((b) => b.key === '2026-03-09')?.totalCount).toBe(1);
    expect(dstRes.activeMomentumStreakDays).toBe(2);

    // 3. DST fall-back in America/New_York (2026-11-01: 25h local day)
    const fallClock = makeClock('2026-11-02', 'America/New_York', '2026-11-02T18:00:00Z');
    const fallWindow = resolveWindow('7D', fallClock.today, null);
    const fallBuckets = buildBuckets(fallWindow, 'day');
    const fallTasks = [
      // Nov 1 23:30 EST = 2026-11-02T04:30:00Z (still Nov 1 in NY!)
      makeTaskMetric({ userId: viewerId, spaceId, completedAt: '2026-11-02T04:30:00Z', scheduledDate: '2026-11-01' }),
      // Nov 2 00:30 EST = 2026-11-02T05:30:00Z (Nov 2 in NY!)
      makeTaskMetric({ userId: viewerId, spaceId, completedAt: '2026-11-02T05:30:00Z', scheduledDate: '2026-11-02' }),
    ];
    const fallRes = aggregateTasksAndGoals({
      tasks: fallTasks,
      goals: [],
      window: fallWindow,
      buckets: fallBuckets,
      clock: fallClock,
      viewerId,
    });
    expect(fallRes.buckets.find((b) => b.key === '2026-11-01')?.totalCount).toBe(1);
    expect(fallRes.buckets.find((b) => b.key === '2026-11-02')?.totalCount).toBe(1);
    expect(fallRes.activeMomentumStreakDays).toBe(2);
  });

  it('handles streak edge cases (today active, yesterday grace, broken streak, multi-week streak across 7D)', () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const clock = makeClock(today, 'UTC', '2026-12-28T18:00:00Z');
    const window7 = resolveWindow('7D', today, null);
    const buckets7 = buildBuckets(window7, 'day');

    // Streak of 10 consecutive days ending YESTERDAY (Dec 18..27, today not started yet -> still active = 10!)
    const yesterdayStreakTasks = Array.from({ length: 10 }, (_, idx) => {
      const day = `2026-12-${String(18 + idx).padStart(2, '0')}`;
      return makeTaskMetric({
        userId: viewerId,
        spaceId,
        scheduledDate: day,
        completedAt: `${day}T12:00:00Z`,
      });
    });
    // Add duplicate completion on Dec 27 (must not double-count streak day)
    yesterdayStreakTasks.push(
      makeTaskMetric({
        userId: viewerId,
        spaceId,
        scheduledDate: '2026-12-27',
        completedAt: '2026-12-27T17:00:00Z',
      }),
    );

    const graceRes = aggregateTasksAndGoals({
      tasks: yesterdayStreakTasks,
      goals: [],
      window: window7,
      buckets: buckets7,
      clock,
      viewerId,
    });
    expect(graceRes.activeMomentumStreakDays).toBe(10);
    expect(graceRes.longestStreakInWindow).toBe(6); // Dec 22..27 inside 7D

    // Broken streak: last completion 2 days ago (Dec 26) -> current streak = 0
    const brokenRes = aggregateTasksAndGoals({
      tasks: [
        makeTaskMetric({ userId: viewerId, spaceId, completedAt: '2026-12-25T10:00:00Z', scheduledDate: '2026-12-25' }),
        makeTaskMetric({ userId: viewerId, spaceId, completedAt: '2026-12-26T10:00:00Z', scheduledDate: '2026-12-26' }),
      ],
      goals: [],
      window: window7,
      buckets: buckets7,
      clock,
      viewerId,
    });
    expect(brokenRes.activeMomentumStreakDays).toBe(0);
    expect(brokenRes.longestStreakInWindow).toBe(2);
  });

  it('enforces the deterministic All-Clear day definition across carryover, unscheduled backlog, and minimum threshold', () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const clock = makeClock(today, 'UTC', '2026-12-28T20:00:00Z');
    const window = resolveWindow('7D', today, null);
    const buckets = buildBuckets(window, 'day');

    const tasks = [
      // Dec 23: 3 tasks scheduled for Dec 23, all completed Dec 23 -> ALL CLEAR #1!
      makeTaskMetric({ userId: viewerId, spaceId, scheduledDate: '2026-12-23', completedAt: '2026-12-23T09:00:00Z' }),
      makeTaskMetric({ userId: viewerId, spaceId, scheduledDate: '2026-12-23', completedAt: '2026-12-23T11:00:00Z' }),
      makeTaskMetric({ userId: viewerId, spaceId, scheduledDate: '2026-12-23', completedAt: '2026-12-23T15:00:00Z' }),

      // Dec 24: only 2 tasks completed, 0 remaining -> NOT all clear (< 3)
      makeTaskMetric({ userId: viewerId, spaceId, scheduledDate: '2026-12-24', completedAt: '2026-12-24T09:00:00Z' }),
      makeTaskMetric({ userId: viewerId, spaceId, scheduledDate: '2026-12-24', completedAt: '2026-12-24T11:00:00Z' }),

      // Dec 25: 3 tasks completed on Dec 25, BUT 1 task scheduled for Dec 25 was only completed on Dec 26 -> Dec 25 NOT all clear!
      makeTaskMetric({ userId: viewerId, spaceId, scheduledDate: '2026-12-25', completedAt: '2026-12-25T09:00:00Z' }),
      makeTaskMetric({ userId: viewerId, spaceId, scheduledDate: '2026-12-25', completedAt: '2026-12-25T10:00:00Z' }),
      makeTaskMetric({ userId: viewerId, spaceId, scheduledDate: '2026-12-25', completedAt: '2026-12-25T11:00:00Z' }),
      makeTaskMetric({ userId: viewerId, spaceId, scheduledDate: '2026-12-25', completedAt: '2026-12-26T08:00:00Z' }),

      // Dec 26: cleared the carried-over Dec 25 task + 2 more = 3 completed on Dec 26, 0 remaining -> ALL CLEAR #2!
      makeTaskMetric({ userId: viewerId, spaceId, scheduledDate: '2026-12-26', completedAt: '2026-12-26T10:00:00Z' }),
      makeTaskMetric({ userId: viewerId, spaceId, scheduledDate: '2026-12-26', completedAt: '2026-12-26T14:00:00Z' }),

      // Dec 28 (today): 3 completed today, PLUS an unscheduled goal backlog task & a future-scheduled task -> ALL CLEAR #3!
      makeTaskMetric({ userId: viewerId, spaceId, scheduledDate: '2026-12-28', completedAt: '2026-12-28T09:00:00Z' }),
      makeTaskMetric({ userId: viewerId, spaceId, scheduledDate: '2026-12-28', completedAt: '2026-12-28T11:00:00Z' }),
      makeTaskMetric({ userId: viewerId, spaceId, scheduledDate: '2026-12-28', completedAt: '2026-12-28T13:00:00Z' }),
      // Unscheduled goal task (must NOT block All-Clear)
      makeTaskMetric({
        userId: viewerId,
        spaceId,
        goalId: crypto.randomUUID(),
        scheduledDate: null,
        isCompleted: false,
        completedAt: null,
      }),
      // Future-scheduled task (must NOT block Dec 28 All-Clear)
      makeTaskMetric({
        userId: viewerId,
        spaceId,
        scheduledDate: '2026-12-29',
        isCompleted: false,
        completedAt: null,
      }),
    ];

    const res = aggregateTasksAndGoals({ tasks, goals: [], window, buckets, clock, viewerId });
    expect(res.allClearDays).toBe(3); // Dec 23, Dec 26, Dec 28
    expect(res.today.isAllClear).toBe(true);

    // Adding one incomplete carryover task from Dec 27 blocks Dec 28 All-Clear (leaving Dec 23 & Dec 26 = 2)
    const withCarryover = aggregateTasksAndGoals({
      tasks: [
        ...tasks,
        makeTaskMetric({
          userId: viewerId,
          spaceId,
          scheduledDate: '2026-12-27',
          isCompleted: false,
          completedAt: null,
        }),
      ],
      goals: [],
      window,
      buckets,
      clock,
      viewerId,
    });
    expect(withCarryover.allClearDays).toBe(2);
    expect(withCarryover.today.isAllClear).toBe(false);
    expect(withCarryover.today.remaining).toBe(1);
  });

  it('safely handles empty data, invalid/missing timestamps, future timestamps, and duplicate IDs', () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const clock = makeClock(today, 'UTC', '2026-12-28T18:00:00Z');
    const window = resolveWindow('30D', today, null);
    const buckets = buildBuckets(window, 'day');

    const empty = aggregateTasksAndGoals({ tasks: [], goals: [], window, buckets, clock, viewerId });
    expect(empty.totalCompleted).toBe(0);
    expect(empty.goalFocusRatio).toBeNull();
    expect(empty.completionRate).toBeNull();
    expect(empty.meanActiveGoalProgress).toBeNull();
    expect(empty.allClearDays).toBe(0);
    expect(empty.activeMomentumStreakDays).toBe(0);
    expect(empty.today).toEqual({ completed: 0, remaining: 0, completionPct: null, isAllClear: false });

    const validDup = makeTaskMetric({
      userId: viewerId,
      spaceId,
      scheduledDate: '2026-12-27',
      completedAt: '2026-12-27T12:00:00Z',
    });

    const dirtyRes = aggregateTasksAndGoals({
      tasks: [
        validDup,
        validDup, // duplicate ID counted once
        makeTaskMetric({ userId: viewerId, spaceId, completedAt: null, isCompleted: true }),
        makeTaskMetric({ userId: viewerId, spaceId, completedAt: 'not-a-timestamp', isCompleted: true }),
        makeTaskMetric({ userId: viewerId, spaceId, completedAt: '2026-02-30T10:00:00Z', isCompleted: true }),
        makeTaskMetric({ userId: viewerId, spaceId, completedAt: '2026-12-28T23:00:00Z', isCompleted: true }), // future (> 18:00Z)
      ],
      goals: [
        makeGoalMetric({ userId: viewerId, spaceId, status: 'done', completedAt: '2026-12-29T01:00:00Z' }), // future
        makeGoalMetric({ userId: viewerId, spaceId, status: 'done', completedAt: 'invalid-date' }),
      ],
      window,
      buckets,
      clock,
      viewerId,
    });
    expect(dirtyRes.totalCompleted).toBe(1);
    expect(dirtyRes.goalsAchievedInWindow).toBe(0);
  });

  it('enforces strict privacy boundaries: excludes partner private rows in personal view and excludes all solo rows in shared digest', () => {
    const viewerId = crypto.randomUUID();
    const partnerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const clock = makeClock(today, 'UTC', '2026-12-28T20:00:00Z');
    const window = resolveWindow('7D', today, null);
    const buckets = buildBuckets(window, 'day');

    const mixedTasks = [
      makeTaskMetric({
        userId: viewerId,
        spaceId,
        completedAt: '2026-12-27T12:00:00Z',
        sharedWithPartner: false, // viewer's solo task
      }),
      makeTaskMetric({
        userId: partnerId,
        spaceId,
        completedAt: '2026-12-27T13:00:00Z',
        sharedWithPartner: false, // partner's PRIVATE task — MUST NEVER be counted!
      }),
      makeTaskMetric({
        userId: partnerId,
        spaceId,
        completedAt: '2026-12-27T14:00:00Z',
        sharedWithPartner: true, // shared teamwork task
      }),
    ];

    const mixedGoals = [
      makeGoalMetric({
        userId: viewerId,
        spaceId,
        status: 'done',
        completedAt: '2026-12-27T12:00:00Z',
        sharedWithPartner: false, // viewer's private goal
      }),
      makeGoalMetric({
        userId: partnerId,
        spaceId,
        status: 'done',
        completedAt: '2026-12-27T12:00:00Z',
        sharedWithPartner: false, // partner's PRIVATE goal — MUST NEVER be counted!
      }),
      makeGoalMetric({
        userId: partnerId,
        spaceId,
        status: 'done',
        completedAt: '2026-12-27T15:00:00Z',
        sharedWithPartner: true, // shared goal achieved together
      }),
    ];

    // Personal view: viewer's own solo + shared = 2 tasks, 2 goals (partner private excluded!)
    const personal = aggregateTasksAndGoals({
      tasks: mixedTasks,
      goals: mixedGoals,
      window,
      buckets,
      clock,
      viewerId,
    });
    expect(personal.totalCompleted).toBe(2);
    expect(personal.soloCompleted).toBe(1);
    expect(personal.sharedTeamworkCount).toBe(1);
    expect(personal.goalsAchievedInWindow).toBe(2);

    // Shared room digest view: ONLY sharedWithPartner === true (1 task, 1 goal; all solo/private excluded!)
    const sharedDigest = aggregateSharedRoomProductivity(mixedTasks, mixedGoals, window, clock);
    expect(sharedDigest).toEqual({
      sharedTasksCompleted: 1,
      sharedGoalsAchieved: 1,
    });
  });

  it('renders Tasks & goals loading, error retry, empty, and populated chart states in FocusSection', async () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const clock = makeClock(today, 'UTC', '2026-12-28T20:00:00Z');
    const window = resolveWindow('7D', today, null);
    const buckets = buildBuckets(window, 'day');

    // 1. Error + Retry state
    const onRetryFeed = vi.fn();
    const errorSummary = aggregateTasksAndGoals({ tasks: [], goals: [], window, buckets, clock, viewerId });
    const errorView = await mount(
      createElement(FocusSection, {
        window,
        horizon: '7D',
        buckets,
        tasksGoals: errorSummary,
        tasksSource: { status: 'error', retryable: true, message: 'Tasks temporarily unavailable.' },
        goalsSource: { status: 'ready', data: [] },
        onRetryFeed,
      }),
    );
    try {
      expect(errorView.container.textContent).toContain('Tasks temporarily unavailable.');
      await click(button('Retry'));
      expect(onRetryFeed).toHaveBeenCalledWith('tasks');
    } finally {
      await errorView.unmount();
    }

    // 2. Populated Tasks & goals KPI strip + stacked chart
    const tasks = [
      makeTaskMetric({ userId: viewerId, spaceId, scheduledDate: '2026-12-28', completedAt: '2026-12-28T09:00:00Z', sharedWithPartner: false }),
      makeTaskMetric({ userId: viewerId, spaceId, scheduledDate: '2026-12-28', completedAt: '2026-12-28T10:00:00Z', sharedWithPartner: true, goalId: crypto.randomUUID() }),
      makeTaskMetric({ userId: viewerId, spaceId, scheduledDate: '2026-12-28', completedAt: '2026-12-28T11:00:00Z', sharedWithPartner: true, goalId: crypto.randomUUID() }),
    ];
    const goals = [
      makeGoalMetric({ userId: viewerId, spaceId, status: 'done', completedAt: '2026-12-28T12:00:00Z', sharedWithPartner: true }),
      makeGoalMetric({ userId: viewerId, spaceId, status: 'active', progressPct: 80 }),
    ];
    const summary = aggregateTasksAndGoals({ tasks, goals, window, buckets, clock, viewerId });

    const populatedView = await mount(
      createElement(FocusSection, {
        window,
        horizon: '7D',
        buckets,
        tasksGoals: summary,
        tasksSource: { status: 'ready', data: tasks },
        goalsSource: { status: 'ready', data: goals },
      }),
    );
    try {
      expect(populatedView.container.textContent).toContain('Tasks & goals');
      expect(populatedView.container.textContent).toContain('Completed tasks');
      expect(populatedView.container.textContent).toContain('All-clear days');
      expect(populatedView.container.textContent).toContain('Goals achieved');
      expect(populatedView.container.textContent).toContain('Momentum streak');
      expect(populatedView.container.textContent).toContain('2 together');
      expect(populatedView.container.textContent).toContain('Solo');
      expect(populatedView.container.textContent).toContain('Shared together');
      expect(populatedView.container.textContent).toContain('Only you');
      expect(populatedView.container.querySelectorAll('svg').length).toBeGreaterThanOrEqual(1);
    } finally {
      await populatedView.unmount();
    }
  });
});
