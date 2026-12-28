import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchAnalyticsPage,
  loadAnalyticsFeed,
  loadJournalWordCounts,
} from '../analytics';

afterEach(() => {
  vi.unstubAllGlobals();
});

function sortedUuids(count: number): string[] {
  return Array.from({ length: count }, (_, i) => {
    const tail = String(i + 1).padStart(12, '0');
    return `00000000-0000-4000-8000-${tail}`;
  });
}

describe('analytics client pagination and validation', () => {
  it('loads multi-page feeds until exhaustion, deduplicates by ID, and parses numeric strings', async () => {
    const scope = { userId: crypto.randomUUID(), spaceId: crypto.randomUUID() };
    const ids = sortedUuids(3);

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [
            { id: ids[0], day: '2026-12-26', mood: 'good', energy: '4', sleepHours: '7.25' },
            { id: ids[1], day: '2026-12-27', mood: 'calm', energy: '3', sleepHours: null },
          ],
          nextAfterId: ids[1],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [
            // Duplicate ID from page 1 should deduplicate cleanly
            { id: ids[1], day: '2026-12-27', mood: 'calm', energy: 3, sleepHours: null },
            { id: ids[2], day: '2026-12-28', mood: 'radiant', energy: 5, sleepHours: '0' },
          ],
          nextAfterId: ids[2],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [],
          nextAfterId: null,
        }),
      );

    vi.stubGlobal('fetch', fetchMock);

    const rows = await loadAnalyticsFeed(scope, 'checkins', new AbortController().signal);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(rows).toHaveLength(3);
    expect(rows[0]!.sleepHours).toBe(7.25);
    expect(rows[1]!.sleepHours).toBeNull();
    expect(rows[2]!.sleepHours).toBe(0);
  });

  it('rejects repeated or non-advancing pagination cursors', async () => {
    const scope = { userId: crypto.randomUUID(), spaceId: crypto.randomUUID() };
    const [id1] = sortedUuids(1);

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [{ id: id1, day: '2026-12-28' }],
          nextAfterId: id1,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [{ id: id1, day: '2026-12-28' }],
          nextAfterId: id1, // repeated cursor!
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      loadAnalyticsFeed(scope, 'roomSessions', new AbortController().signal),
    ).rejects.toThrow(/cursor/i);
  });

  it('rejects responses with mismatched viewerId or spaceId', async () => {
    const scope = { userId: crypto.randomUUID(), spaceId: crypto.randomUUID() };

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(
        Response.json({
          viewerId: crypto.randomUUID(), // wrong viewer!
          spaceId: scope.spaceId,
          rows: [],
          nextAfterId: null,
        }),
      ),
    );

    await expect(
      fetchAnalyticsPage(scope, 'journal', undefined, new AbortController().signal),
    ).rejects.toThrow(/scope mismatch/i);
  });

  it('aborts cleanly when signal is already aborted', async () => {
    const scope = { userId: crypto.randomUUID(), spaceId: crypto.randomUUID() };
    const controller = new AbortController();
    controller.abort();

    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(loadAnalyticsFeed(scope, 'workouts', controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('batches journal word-count requests at 50 IDs per call and rejects unexpected IDs', async () => {
    const scope = { userId: crypto.randomUUID(), spaceId: crypto.randomUUID() };
    const entries = Array.from({ length: 65 }, () => ({
      id: crypto.randomUUID(),
      day: '2026-12-28',
      isShared: false,
      tags: [],
      updatedAt: '2026-12-28T20:00:00Z',
    }));

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { entryIds: string[] };
      return Response.json({
        viewerId: scope.userId,
        spaceId: scope.spaceId,
        counts: body.entryIds.map((id) => ({
          id,
          updatedAt: '2026-12-28T20:00:00Z',
          words: 42,
        })),
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const counts = await loadJournalWordCounts(scope, entries, new AbortController().signal);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(counts).toHaveLength(65);

    const firstBody = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body)) as {
      entryIds: string[];
    };
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1]![1]?.body)) as {
      entryIds: string[];
    };
    expect(firstBody.entryIds).toHaveLength(50);
    expect(secondBody.entryIds).toHaveLength(15);
  });

  it('paginates tasks, goals, roomTasks, and roomGoals feeds, normalizes fields, and strips extra columns like title', async () => {
    const scope = { userId: crypto.randomUUID(), spaceId: crypto.randomUUID() };
    const [t1, t2, g1, rt1, rg1] = sortedUuids(5);

    const fetchMock = vi
      .fn()
      // tasks page 1 & 2
      .mockResolvedValueOnce(
        Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [
            {
              id: t1,
              userId: scope.userId,
              spaceId: scope.spaceId,
              goalId: g1,
              scheduledDate: '2026-12-27',
              isCompleted: true,
              completedAt: '2026-12-27T12:00:00Z',
              completedBy: scope.userId,
              sharedWithPartner: true,
              createdAt: '2026-12-27T08:00:00Z',
              title: 'SHOULD_BE_STRIPPED',
            },
          ],
          nextAfterId: t1,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [
            {
              id: t2,
              userId: scope.userId,
              spaceId: scope.spaceId,
              goalId: null,
              scheduledDate: null,
              isCompleted: false,
              completedAt: null,
              completedBy: null,
              sharedWithPartner: false,
              createdAt: '2026-12-28T08:00:00Z',
            },
          ],
          nextAfterId: null,
        }),
      )
      // goals
      .mockResolvedValueOnce(
        Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [
            {
              id: g1,
              userId: scope.userId,
              spaceId: scope.spaceId,
              status: 'active',
              progressPct: '65',
              sharedWithPartner: true,
              completedAt: null,
              createdAt: '2026-12-01T08:00:00Z',
              title: 'STRIP_GOAL_TITLE',
            },
          ],
          nextAfterId: null,
        }),
      )
      // roomTasks
      .mockResolvedValueOnce(
        Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [
            {
              id: rt1,
              goalId: rg1,
              scheduledDate: '2026-12-28',
              isCompleted: true,
              completedAt: '2026-12-28T11:00:00Z',
              sharedWithPartner: true,
              createdAt: '2026-12-28T08:00:00Z',
              userId: scope.userId,
              title: 'STRIP_ROOM_TASK_TITLE',
            },
          ],
          nextAfterId: null,
        }),
      )
      // roomGoals
      .mockResolvedValueOnce(
        Response.json({
          viewerId: scope.userId,
          spaceId: scope.spaceId,
          rows: [
            {
              id: rg1,
              status: 'done',
              progressPct: '100',
              sharedWithPartner: true,
              completedAt: '2026-12-28T12:00:00Z',
              createdAt: '2026-12-01T08:00:00Z',
              title: 'STRIP_ROOM_GOAL_TITLE',
            },
          ],
          nextAfterId: null,
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const tasks = await loadAnalyticsFeed(scope, 'tasks', new AbortController().signal);
    expect(tasks).toHaveLength(2);
    expect('title' in tasks[0]!).toBe(false);
    expect(tasks[0]!.goalId).toBe(g1);
    expect(tasks[1]!.scheduledDate).toBeNull();

    const goals = await loadAnalyticsFeed(scope, 'goals', new AbortController().signal);
    expect(goals).toHaveLength(1);
    expect(goals[0]!.progressPct).toBe(65);
    expect('title' in goals[0]!).toBe(false);

    const roomTasks = await loadAnalyticsFeed(scope, 'roomTasks', new AbortController().signal);
    expect(roomTasks).toHaveLength(1);
    expect('title' in roomTasks[0]!).toBe(false);
    expect('userId' in roomTasks[0]!).toBe(false);

    const roomGoals = await loadAnalyticsFeed(scope, 'roomGoals', new AbortController().signal);
    expect(roomGoals).toHaveLength(1);
    expect(roomGoals[0]!.progressPct).toBe(100);
    expect('title' in roomGoals[0]!).toBe(false);
  });
});
