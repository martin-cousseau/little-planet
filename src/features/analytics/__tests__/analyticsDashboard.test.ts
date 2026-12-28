// @vitest-environment happy-dom
import { createElement } from 'react';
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
});
