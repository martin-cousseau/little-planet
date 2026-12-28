// @vitest-environment happy-dom
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@/features/shared/__tests__/dom';
import { buildBuckets, resolveWindow } from '../calendar';
import { FocusSection } from '../FocusSection';
import { GymSection } from '../GymSection';
import {
  aggregateFocus,
  aggregateTop3,
  calculateHitRate,
  focusSecondsToHours,
  getBodyweightSource,
  getFocusSource,
  getTop3Source,
  isValidTop3Metric,
  OTHER_GOAL_ID,
} from '../productivity';
import { selectPersonalAnalytics } from '../selectors';
import { makeClock } from './fixtures';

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
