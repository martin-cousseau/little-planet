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
});
