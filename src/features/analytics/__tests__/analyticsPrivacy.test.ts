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
  makeSharedCredit,
  makeSharedGoalMetric,
  makeSharedTaskMetric,
  makeTaskMetric,
} from './fixtures';

const SENTINELS = {
  journalTitle: 'SENTINEL_PRIVATE_JOURNAL_TITLE_X91',
  journalBody: 'SENTINEL_PRIVATE_JOURNAL_BODY_SECRET_Z77',
  checkinNote: 'SENTINEL_PRIVATE_CHECKIN_NOTE_Q42',
  cycleNote: 'SENTINEL_RAW_CYCLE_LOG_M88',
  privateTaskTitle: 'SENTINEL_SURPRISE_GIFT_TASK_TITLE_P19',
  privateGoalTitle: 'SENTINEL_PRIVATE_GOAL_TITLE_G54',
};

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

describe('analytics privacy invariants', () => {
  it('never renders injected private title, body, note, or cycle sentinels and requests only shared feeds for Weekly Digest', async () => {
    const scope = makeScope();
    useWorldStore.setState({ userId: scope.userId, spaceId: scope.spaceId });

    const entry = makeJournal({ day: '2026-12-27', isShared: false, tags: ['quiet'] });
    const requestedPayloads: Array<Record<string, unknown>> = [];

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requestedPayloads.push({ url, ...payload });

      if (payload.action === 'journalWords') {
        return Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          counts: [{ id: entry.id, updatedAt: entry.updatedAt, words: 55 }],
        });
      }

      if (payload.afterId) {
        return Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [],
          nextAfterId: null,
        });
      }

      // Inject extra sentinel fields into upstream mock responses to verify client normalization drops them!
      if (payload.feed === 'checkins') {
        const row = makeCheckin({ day: '2026-12-27', mood: 'calm', energy: 4, sleepHours: 7 });
        return Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [{ ...row, note: SENTINELS.checkinNote, cycleNote: SENTINELS.cycleNote }],
          nextAfterId: row.id,
        });
      }
      if (payload.feed === 'journal') {
        return Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [{ ...entry, title: SENTINELS.journalTitle, body: SENTINELS.journalBody }],
          nextAfterId: entry.id,
        });
      }
      if (payload.feed === 'tasks') {
        const partnerId = crypto.randomUUID();
        const ownSolo = makeTaskMetric({
          userId: scope.userId,
          spaceId: scope.spaceId,
          scheduledDate: '2026-12-27',
          completedAt: '2026-12-27T11:00:00Z',
          sharedWithPartner: false,
        });
        const partnerPrivate = makeTaskMetric({
          userId: partnerId,
          spaceId: scope.spaceId,
          scheduledDate: '2026-12-27',
          completedAt: '2026-12-27T12:00:00Z',
          sharedWithPartner: false,
        });
        return Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [
            { ...ownSolo, title: SENTINELS.privateTaskTitle },
            { ...partnerPrivate, title: SENTINELS.privateTaskTitle },
          ],
          nextAfterId: partnerPrivate.id,
        });
      }
      if (payload.feed === 'goals') {
        const ownGoal = makeGoalMetric({
          userId: scope.userId,
          spaceId: scope.spaceId,
          status: 'done',
          completedAt: '2026-12-27T13:00:00Z',
          sharedWithPartner: false,
        });
        return Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [{ ...ownGoal, title: SENTINELS.privateGoalTitle }],
          nextAfterId: ownGoal.id,
        });
      }
      if (payload.feed === 'roomCredits') {
        const credit = makeSharedCredit({ createdAt: '2026-12-27T12:00:00Z', delta: 50 });
        return Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [{ ...credit, metadata: { secret: SENTINELS.journalBody } }],
          nextAfterId: credit.id,
        });
      }
      if (payload.feed === 'roomTasks') {
        const sharedTask = makeSharedTaskMetric({
          completedAt: '2026-12-27T14:00:00Z',
          sharedWithPartner: true,
        });
        // Inject a solo row to verify Weekly Digest defensively excludes it!
        const injectedSolo = makeSharedTaskMetric({
          completedAt: '2026-12-27T15:00:00Z',
          sharedWithPartner: false,
        });
        return Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [
            { ...sharedTask, title: SENTINELS.privateTaskTitle },
            { ...injectedSolo, title: SENTINELS.privateTaskTitle },
          ],
          nextAfterId: injectedSolo.id,
        });
      }
      if (payload.feed === 'roomGoals') {
        const sharedGoal = makeSharedGoalMetric({
          status: 'done',
          completedAt: '2026-12-27T16:00:00Z',
          sharedWithPartner: true,
        });
        const injectedPrivateGoal = makeSharedGoalMetric({
          status: 'done',
          completedAt: '2026-12-27T16:30:00Z',
          sharedWithPartner: false,
        });
        return Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [
            { ...sharedGoal, title: SENTINELS.privateGoalTitle },
            { ...injectedPrivateGoal, title: SENTINELS.privateGoalTitle },
          ],
          nextAfterId: injectedPrivateGoal.id,
        });
      }

      return Response.json({
        viewerId: scope.userId,
        spaceId: scope.spaceId,
        rows: [],
        nextAfterId: null,
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const view = await mount(createElement(AnalyticsDashboard, { onClose: vi.fn() }));
    try {
      await click(button('Check-ins & Journal'));
      await click(button('Focus & Top-3'));
      // Focus counts only viewer's own task (1), never the injected partner-owned private task!
      const focusRegion = document.querySelector('[aria-label="Tasks and goals summary"]');
      expect(focusRegion?.textContent).toContain('Completed tasks1');

      const digestStartIndex = requestedPayloads.length;
      await click(button('Weekly Digest'));

      const digestPayloads = requestedPayloads.slice(digestStartIndex);
      const digestFeeds = new Set(digestPayloads.map((p) => p.feed));
      expect(digestFeeds).toEqual(
        new Set(['roomSessions', 'roomCredits', 'roomGifts', 'roomTasks', 'roomGoals']),
      );

      // Weekly Digest counts ONLY sharedWithPartner=true rows (1 task, 1 goal), ignoring injected solo/private rows!
      const sharedTasksRegion = document.querySelector('[aria-label="Shared tasks and goals"]');
      expect(sharedTasksRegion?.textContent).toContain('Shared tasks together1');
      expect(sharedTasksRegion?.textContent).toContain('Shared goals achieved1');

      // Never calls /api/supabase, get_member_journal_overview, or cycle_logs!
      for (const req of requestedPayloads) {
        expect(req.url).toBe('/api/analytics');
        expect(JSON.stringify(req)).not.toContain('get_member_journal_overview');
        expect(JSON.stringify(req)).not.toContain('cycle');
      }

      // Partner selection change never triggers partner journal fetches!
      const countBeforePartnerChange = requestedPayloads.length;
      await act(async () => {
        useWorldStore.setState({ partnerUserId: crypto.randomUUID() });
      });
      expect(requestedPayloads).toHaveLength(countBeforePartnerChange);

      // Rendered DOM, text, SVG, and attributes contain ZERO sentinel strings!
      const html = document.body.innerHTML;
      for (const sentinel of Object.values(SENTINELS)) {
        expect(html).not.toContain(sentinel);
      }
    } finally {
      await view.unmount();
    }
  });

  it('synchronously hides previous owner data on userId or spaceId transition', async () => {
    const scopeA = makeScope();
    const scopeB = makeScope();
    useWorldStore.setState({ userId: scopeA.userId, spaceId: scopeA.spaceId });

    const deferredB: Array<() => void> = [];
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body)) as {
        spaceId: string;
        feed?: string;
        afterId?: string;
      };
      if (payload.spaceId === scopeB.spaceId) {
        return new Promise<Response>((resolve) => {
          deferredB.push(() =>
            resolve(
              Response.json({
                viewerId: scopeB.userId,
                spaceId: scopeB.spaceId,
                rows: [],
                nextAfterId: null,
              }),
            ),
          );
        });
      }
      if (payload.afterId) {
        return Promise.resolve(
          Response.json({
            viewerId: scopeA.userId,
            spaceId: scopeA.spaceId,
            rows: [],
            nextAfterId: null,
          }),
        );
      }
      const rows =
        payload.feed === 'checkins'
          ? [
              makeCheckin({ day: '2026-12-27', mood: 'radiant', energy: 5, sleepHours: 8.5 }),
              makeCheckin({ day: '2026-12-28', mood: 'radiant', energy: 5, sleepHours: 8.5 }),
            ]
          : [];
      const lastId = rows.length > 0 ? rows[rows.length - 1]!.id : null;
      return Promise.resolve(
        Response.json({
          viewerId: scopeA.userId,
          spaceId: scopeA.spaceId,
          rows,
          nextAfterId: lastId,
        }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const view = await mount(createElement(AnalyticsDashboard, { onClose: vi.fn() }));
    try {
      const dialog = document.querySelector('[data-testid="analytics-dashboard"]')!;
      expect(dialog.textContent).toContain('8.5 h');

      // Switch to scope B while scope B's fetches remain unresolved: scope A's values vanish immediately!
      await act(async () => {
        useWorldStore.setState({ userId: scopeB.userId, spaceId: scopeB.spaceId });
      });
      expect(dialog.textContent).not.toContain('8.5 h');
      expect(dialog.textContent).toContain('Loading');
    } finally {
      for (const finish of deferredB) finish();
      await view.unmount();
    }
  });
});
