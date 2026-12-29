// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { button, click, mount } from '@/features/shared/__tests__/dom';
import { useWorldStore } from '@/store/worldStore';
import { AnalyticsDashboard } from '../AnalyticsDashboard';
import {
  makeCheckin,
  makeGoalMetric,
  makeJournal,
  makeScope,
  makeSet,
  makeSharedCredit,
  makeSharedGift,
  makeSharedGoalMetric,
  makeSharedSession,
  makeSharedTaskMetric,
  makeTaskMetric,
  makeWorkout,
} from './fixtures';

function stubSignedInScope(scope: { userId: string; spaceId: string }) {
  useWorldStore.setState({
    userId: scope.userId,
    spaceId: scope.spaceId,
  });
}

function createAnalyticsFetchMock(
  scope: { userId: string; spaceId: string },
  data: {
    checkins?: unknown[];
    journal?: unknown[];
    workouts?: unknown[];
    sets?: unknown[];
    tasks?: unknown[];
    goals?: unknown[];
    roomSessions?: unknown[];
    roomCredits?: unknown[];
    roomGifts?: unknown[];
    roomTasks?: unknown[];
    roomGoals?: unknown[];
    wordCountById?: Record<string, { updatedAt: string; words: number }>;
  },
) {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as {
      action: string;
      feed?: string;
      afterId?: string;
      entryIds?: string[];
    };

    if (body.action === 'journalWords') {
      const counts = (body.entryIds ?? []).flatMap((id) => {
        const hit = data.wordCountById?.[id];
        return hit ? [{ id, ...hit }] : [];
      });
      return Response.json({ viewerId: scope.userId, spaceId: scope.spaceId, counts });
    }

    if (body.afterId) {
      return Response.json({
        viewerId: scope.userId,
        spaceId: scope.spaceId,
        rows: [],
        nextAfterId: null,
      });
    }

    const rows = (data[body.feed as keyof typeof data] as unknown[] | undefined) ?? [];
    const lastId = rows.length > 0 ? (rows[rows.length - 1] as { id: string }).id : null;
    return Response.json({
      viewerId: scope.userId,
      spaceId: scope.spaceId,
      rows,
      nextAfterId: lastId,
    });
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-28T18:00:00Z'));
  useWorldStore.getState().resetStore();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useWorldStore.getState().resetStore();
});

describe('AnalyticsDashboard UI', () => {
  it('opens on Overview with 30D selected, switches all 5 horizons, preserves horizon across sections, preserves exercise selection, and browses digest archive', async () => {
    const scope = makeScope();
    stubSignedInScope(scope);

    const wOld = makeWorkout({ finishedAt: '2026-11-15T10:00:00Z', totalVolumeKg: 3000 });
    const wRecent = makeWorkout({ finishedAt: '2026-12-26T10:00:00Z', totalVolumeKg: 4200 });
    const jRecent = makeJournal({ day: '2026-12-26', isShared: true, tags: ['focus'] });

    const fetchMock = createAnalyticsFetchMock(scope, {
      checkins: [
        makeCheckin({ day: '2026-11-15', mood: 'calm', energy: 3, sleepHours: 6.5 }),
        makeCheckin({ day: '2026-12-26', mood: 'radiant', energy: 5, sleepHours: 8 }),
        makeCheckin({ day: '2026-12-27', mood: 'good', energy: 4, sleepHours: 7.5 }),
      ],
      journal: [jRecent],
      wordCountById: { [jRecent.id]: { updatedAt: jRecent.updatedAt, words: 140 } },
      workouts: [wOld, wRecent],
      sets: [
        makeSet({ workoutId: wOld.id, exerciseName: 'Back Squat', weightKg: 100, reps: 5 }),
        makeSet({ workoutId: wRecent.id, exerciseName: 'Bench Press', weightKg: 80, reps: 8 }),
        makeSet({ workoutId: wRecent.id, exerciseName: 'Back Squat', weightKg: 110, reps: 5 }),
      ],
      tasks: [
        makeTaskMetric({
          userId: scope.userId,
          spaceId: scope.spaceId,
          scheduledDate: '2026-12-27',
          completedAt: '2026-12-27T10:00:00Z',
          sharedWithPartner: true,
        }),
        makeTaskMetric({
          userId: scope.userId,
          spaceId: scope.spaceId,
          scheduledDate: '2026-12-28',
          completedAt: '2026-12-28T10:00:00Z',
          sharedWithPartner: false,
        }),
      ],
      goals: [
        makeGoalMetric({
          userId: scope.userId,
          spaceId: scope.spaceId,
          status: 'done',
          completedAt: '2026-12-27T12:00:00Z',
          sharedWithPartner: true,
        }),
      ],
      roomSessions: [
        makeSharedSession('2026-12-16'),
        makeSharedSession('2026-12-24'),
      ],
      roomCredits: [
        makeSharedCredit({ createdAt: '2026-12-16T12:00:00Z', delta: 50, kind: 'gym_workout' }),
        makeSharedCredit({ createdAt: '2026-12-24T12:00:00Z', delta: 75, kind: 'gym_workout' }),
      ],
      roomGifts: [
        makeSharedGift({ unlockedAt: '2026-12-24T12:05:00Z', giftKey: 'golden_dumbbell_trophy' }),
      ],
      roomTasks: [
        makeSharedTaskMetric({ completedAt: '2026-12-27T10:00:00Z', sharedWithPartner: true }),
      ],
      roomGoals: [
        makeSharedGoalMetric({ status: 'done', completedAt: '2026-12-27T12:00:00Z', sharedWithPartner: true }),
      ],
    });
    vi.stubGlobal('fetch', fetchMock);

    const view = await mount(createElement(AnalyticsDashboard, { onClose: vi.fn() }));
    try {
      const dialog = document.querySelector('[data-testid="analytics-dashboard"]');
      expect(dialog).not.toBeNull();

      // Default Overview & 30D
      expect(button('30D')?.getAttribute('aria-pressed')).toBe('true');
      expect(button('Overview')?.getAttribute('aria-selected')).toBe('true');
      for (const h of ['7D', '30D', '90D', '1Y', 'ALL']) {
        expect(button(h)).not.toBeNull();
      }

      // 30D has 2 check-in days; switching to 90D includes Nov 15 -> 3 check-in days!
      expect(dialog?.textContent).toContain('Nov 29 – Dec 28');
      await click(button('90D'));
      expect(button('90D')?.getAttribute('aria-pressed')).toBe('true');
      expect(dialog?.textContent).toContain('Sep 30 – Dec 28');

      // Switch to Check-ins & Journal -> horizon 90D is preserved!
      await click(button('Check-ins & Journal'));
      expect(button('90D')?.getAttribute('aria-pressed')).toBe('true');
      expect(dialog?.textContent).toContain('Current streak');
      expect(dialog?.textContent).toContain('Best streak in range');
      expect(dialog?.textContent).toContain('140');
      expect(dialog?.textContent).toContain('#focus');

      // Switch to Gym -> select Bench Press and verify selection survives horizon switch
      await click(button('Gym'));
      const select = document.querySelector<HTMLSelectElement>('select[aria-label="Select exercise"]');
      expect(select).not.toBeNull();
      select!.value = 'bench press';
      select!.dispatchEvent(new Event('change', { bubbles: true }));
      await click(button('30D'));
      expect(
        document.querySelector<HTMLSelectElement>('select[aria-label="Select exercise"]')?.value,
      ).toBe('bench press');
      expect(dialog?.textContent).toContain('Bodyweight measurements aren’t tracked yet.');

      // Switch to Focus & Top-3
      await click(button('Focus & Top-3'));
      expect(dialog?.textContent).toContain('Tasks & goals');
      expect(dialog?.textContent).toContain('Completed tasks');
      expect(dialog?.textContent).toContain('All-clear days');
      expect(dialog?.textContent).toContain('Goals achieved');
      expect(dialog?.textContent).toContain('Momentum streak');
      expect(dialog?.textContent).toContain('Focus blocks aren’t tracked yet.');
      expect(dialog?.textContent).toContain('Daily Top-3 check-ins aren’t tracked yet.');

      // Switch to Weekly Digest and browse Sunday recaps archive
      await click(button('Weekly Digest'));
      expect(dialog?.textContent).toContain('Last 7 days');
      expect(dialog?.textContent).toContain('Dec 22–28');
      expect(dialog?.textContent).toContain('Golden Dumbbell Trophy');
      expect(dialog?.textContent).toContain('Shared tasks together');
      expect(dialog?.textContent).toContain('Shared goals achieved');

      await click(button('Sunday recaps'));
      expect(dialog?.textContent).toContain('Dec 21–27');
      await click(button('Previous'));
      expect(dialog?.textContent).toContain('Dec 14–20');
      await click(button('Next'));
      expect(dialog?.textContent).toContain('Dec 21–27');
    } finally {
      await view.unmount();
    }
  });

  it('performs zero network requests in local preview mode and shows sign-in explanation', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const view = await mount(createElement(AnalyticsDashboard, { onClose: vi.fn() }));
    try {
      const dialog = document.querySelector('[data-testid="analytics-dashboard"]');
      expect(dialog?.textContent).toContain('Local preview');
      expect(fetchMock).not.toHaveBeenCalled();

      await click(button('Gym'));
      await click(button('Weekly Digest'));
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      await view.unmount();
    }
  });

  it('preserves responsive card headers, exercise selector layout, 44px phone filter targets, and compact-height tab keyboard navigation (LIT-131)', async () => {
    const scope = makeScope();
    stubSignedInScope(scope);

    const wOld = makeWorkout({ finishedAt: '2026-06-15T10:00:00Z', totalVolumeKg: 3000 });
    const wRecent = makeWorkout({ finishedAt: '2026-12-26T10:00:00Z', totalVolumeKg: 4200 });

    const fetchMock = createAnalyticsFetchMock(scope, {
      checkins: [
        makeCheckin({ day: '2026-06-15', mood: 'calm', energy: 3, sleepHours: 7 }),
        makeCheckin({ day: '2026-12-27', mood: 'good', energy: 4, sleepHours: 7.5 }),
      ],
      workouts: [wOld, wRecent],
      sets: [
        makeSet({ workoutId: wOld.id, exerciseName: 'Incline Dumbbell Press', weightKg: 32.5, reps: 8 }),
        makeSet({ workoutId: wRecent.id, exerciseName: 'Incline Dumbbell Press', weightKg: 35, reps: 8 }),
      ],
    });
    vi.stubGlobal('fetch', fetchMock);

    const view = await mount(createElement(AnalyticsDashboard, { onClose: vi.fn() }));
    try {
      const dialog = document.querySelector('[data-testid="analytics-dashboard"]');
      expect(dialog).not.toBeNull();

      // QA-23: Header stays outside .lp-analytics-main; horizon, tabs, and scroll panel are direct siblings inside it.
      const main = dialog!.querySelector('.lp-analytics-main');
      expect(main).not.toBeNull();
      const mainChildClasses = [...main!.children].map((el) => el.className);
      expect(mainChildClasses).toEqual([
        'lp-analytics-nav-horizon',
        'lp-analytics-nav-tabs',
        'lp-analytics-scroll',
      ]);

      // QA-23: Tablist keyboard navigation (ArrowRight, ArrowLeft, End, Home) stays intact.
      const overviewTab = document.querySelector<HTMLButtonElement>('#lp-analytics-tab-overview');
      const journalTab = document.querySelector<HTMLButtonElement>('#lp-analytics-tab-journal');
      const digestTab = document.querySelector<HTMLButtonElement>('#lp-analytics-tab-digest');
      expect(overviewTab).not.toBeNull();
      overviewTab!.focus();
      await act(async () => {
        overviewTab!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      });
      expect(journalTab?.getAttribute('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(journalTab);

      await act(async () => {
        journalTab!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      });
      expect(overviewTab?.getAttribute('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(overviewTab);

      await act(async () => {
        overviewTab!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
      });
      expect(digestTab?.getAttribute('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(digestTab);

      await act(async () => {
        digestTab!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
      });
      expect(overviewTab?.getAttribute('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(overviewTab);

      // QA-20 & QA-22 (Overview): Activity card header uses flex-[1_1_12rem] and >= 44px mobile filter chips.
      const activityGroup = dialog!.querySelector('[aria-label="Activity calendar source"]');
      expect(activityGroup).not.toBeNull();
      const activityHeader = activityGroup!.closest('section')?.firstElementChild;
      expect(activityHeader?.firstElementChild?.className).toContain('flex-[1_1_12rem]');
      expect(activityGroup!.parentElement?.className).toContain('max-w-full');
      for (const chip of activityGroup!.querySelectorAll('button')) {
        expect(chip.className).toContain('min-h-11');
        expect(chip.className).toContain('sm:min-h-9');
      }

      // QA-22 (ActivityHeatmap): Switch to 1Y so Earlier/Later pagination renders with 44px mobile targets.
      await click(button('1Y'));
      const earlierBtn = button('Earlier');
      const laterBtn = button('Later');
      expect(earlierBtn?.className).toContain('min-h-11');
      expect(earlierBtn?.className).toContain('sm:min-h-9');
      expect(laterBtn?.className).toContain('min-h-11');
      expect(laterBtn?.className).toContain('sm:min-h-9');

      // QA-21 & QA-22 (Gym): Exercise selector uses positive flex basis and stepper/filter controls meet 44px on mobile.
      await click(button('Gym'));
      const select = dialog!.querySelector<HTMLSelectElement>('select[aria-label="Select exercise"]');
      expect(select).not.toBeNull();
      const selectorLabel = select!.closest('label');
      expect(selectorLabel?.className).toContain('flex-[1_1_14rem]');
      expect(selectorLabel?.className).not.toMatch(/\bflex-1\b/);

      const decRef = dialog!.querySelector<HTMLButtonElement>('button[aria-label="Decrease weekly reference"]');
      const incRef = dialog!.querySelector<HTMLButtonElement>('button[aria-label="Increase weekly reference"]');
      expect(decRef?.className).toContain('h-11 w-11');
      expect(decRef?.className).toContain('sm:h-8 sm:w-8');
      expect(incRef?.className).toContain('h-11 w-11');
      expect(incRef?.className).toContain('sm:h-8 sm:w-8');

      for (const groupLabel of ['Frequency grouping', 'Lift metric mode']) {
        const group = dialog!.querySelector(`[aria-label="${groupLabel}"]`);
        expect(group).not.toBeNull();
        for (const btn of group!.querySelectorAll('button')) {
          expect(btn.className).toContain('min-h-11');
          expect(btn.className).toContain('sm:min-h-9');
        }
      }
    } finally {
      await view.unmount();
    }
  });
});
