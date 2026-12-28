import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JournalEntry, JournalOverviewRow } from '../client';
import { JOURNAL_COLUMNS, journalApi, type FeatureScope } from '../features';

interface RecordedCall {
  action?: string;
  method?: string;
  table?: string;
  name?: string;
  args?: Record<string, unknown>;
  beforeDate?: string;
  columns?: string[];
  filters?: { column: string; op: string; value: unknown }[];
  order?: { column: string; ascending: boolean }[];
  limit?: number;
  offset?: number;
  values?: Record<string, unknown>;
}

function stubProxy(handler: (call: RecordedCall) => unknown) {
  const calls: RecordedCall[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string) as RecordedCall;
    calls.push(body);
    const result = await handler(body);
    return Response.json(result);
  });
  return calls;
}

function makeEntry(overrides: Partial<JournalEntry> = {}): JournalEntry {
  return {
    id: crypto.randomUUID(),
    user_id: crypto.randomUUID(),
    space_id: crypto.randomUUID(),
    entry_date: '2026-12-28',
    title: 'Note',
    body: 'Entry body',
    tags: [],
    is_shared: false,
    created_at: '2026-12-28T10:00:00.000Z',
    updated_at: '2026-12-28T10:00:00.000Z',
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('journalApi', () => {
  it('filters owner list by user_id and stamps space_id and is_shared on insert', async () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const scope: FeatureScope = { spaceId, userId: viewerId };

    const calls = stubProxy((call) => {
      if (call.method === 'insert') return [call.values];
      return [];
    });

    await journalApi.list(scope);
    const row = makeEntry({ user_id: viewerId, space_id: spaceId, is_shared: true });
    const created = await journalApi.insert(scope, row);

    expect(calls[0]).toMatchObject({
      method: 'select',
      table: 'journal_entries',
      columns: [...JOURNAL_COLUMNS],
      filters: [{ column: 'user_id', op: 'eq', value: viewerId }],
    });
    expect(calls[1]).toMatchObject({
      method: 'insert',
      table: 'journal_entries',
      values: expect.objectContaining({
        user_id: viewerId,
        space_id: spaceId,
        is_shared: true,
      }),
    });
    expect(created.is_shared).toBe(true);
  });

  it('rejects an insert where a checked share flag was silently downgraded by the server', async () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const scope: FeatureScope = { spaceId, userId: viewerId };

    stubProxy((call) => [{ ...call.values, is_shared: false }]);

    await expect(
      journalApi.insert(scope, makeEntry({ user_id: viewerId, space_id: spaceId, is_shared: true })),
    ).rejects.toThrow('Sharing could not be saved.');
  });

  it('paginates more than 1,000 occupied overview dates without duplication and parses string bigints', async () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const scope: FeatureScope = { spaceId, userId: viewerId };

    // Generate 1,120 distinct descending dates starting from 2026-12-28.
    const allRows: JournalOverviewRow[] = [];
    const startMs = Date.UTC(2026, 11, 28);
    for (let i = 0; i < 1120; i++) {
      const d = new Date(startMs - i * 86_400_000);
      const dateKey = d.toISOString().slice(0, 10);
      allRows.push({
        out_entry_date: dateKey,
        out_status: i % 3 === 0 ? 'shared' : 'private',
        out_total_entries: '1400',
        out_shared_count: '420',
      });
    }

    const calls = stubProxy((call) => {
      expect(call.name).toBe('get_member_journal_overview');
      expect(call.args).toEqual({ p_space_id: spaceId, p_target_user_id: viewerId });
      const remaining = call.beforeDate
        ? allRows.filter((row) => row.out_entry_date < call.beforeDate!)
        : allRows;
      return remaining.slice(0, 500);
    });

    const overview = await journalApi.overview(scope, viewerId);
    expect(overview.days.size).toBe(1120);
    expect(overview.totalEntries).toBe(1400);
    expect(overview.sharedCount).toBe(420);
    expect(calls.length).toBe(4); // 500 + 500 + 120 + 0
  });

  it('rejects a non-advancing overview cursor safely', async () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const scope: FeatureScope = { spaceId, userId: viewerId };

    stubProxy(() => [
      {
        out_entry_date: '2026-12-28',
        out_status: 'private',
        out_total_entries: 1,
        out_shared_count: 0,
      },
    ]);

    await expect(journalApi.overview(scope, viewerId)).rejects.toThrow(
      'Journal overview pagination did not advance.',
    );
  });

  it('restarts overview pagination if repeated totals change between pages', async () => {
    const viewerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const scope: FeatureScope = { spaceId, userId: viewerId };

    let callIndex = 0;
    stubProxy((call) => {
      callIndex += 1;
      // Attempt 1: page 1 reports 2 entries, page 2 reports 3 entries (drift).
      if (callIndex === 1) {
        return [
          { out_entry_date: '2026-12-28', out_status: 'shared', out_total_entries: 2, out_shared_count: 1 },
        ];
      }
      if (callIndex === 2) {
        return [
          { out_entry_date: '2026-12-27', out_status: 'private', out_total_entries: 3, out_shared_count: 1 },
        ];
      }
      // Attempt 2: consistent totals across pages.
      if (!call.beforeDate) {
        return [
          { out_entry_date: '2026-12-28', out_status: 'shared', out_total_entries: 3, out_shared_count: 1 },
        ];
      }
      if (call.beforeDate === '2026-12-28') {
        return [
          { out_entry_date: '2026-12-27', out_status: 'private', out_total_entries: 3, out_shared_count: 1 },
        ];
      }
      return [];
    });

    const overview = await journalApi.overview(scope, viewerId);
    expect(overview.totalEntries).toBe(3);
    expect(overview.days.size).toBe(2);
  });

  it('requests partner history with target user, space, is_shared = true, date filters, and deterministic ordering', async () => {
    const viewerId = crypto.randomUUID();
    const partnerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const scope: FeatureScope = { spaceId, userId: viewerId };
    const sharedEntry = makeEntry({
      user_id: partnerId,
      space_id: spaceId,
      entry_date: '2026-12-15',
      is_shared: true,
    });

    const calls = stubProxy(() => [sharedEntry]);

    const rows = await journalApi.historyPage(scope, partnerId, {
      offset: 25,
      limit: 25,
      month: '2026-12',
    });

    expect(rows).toEqual([sharedEntry]);
    expect(calls[0]).toMatchObject({
      method: 'select',
      table: 'journal_entries',
      columns: [...JOURNAL_COLUMNS],
      offset: 25,
      limit: 25,
      order: [
        { column: 'entry_date', ascending: false },
        { column: 'created_at', ascending: false },
        { column: 'id', ascending: false },
      ],
      filters: [
        { column: 'user_id', op: 'eq', value: partnerId },
        { column: 'space_id', op: 'eq', value: spaceId },
        { column: 'is_shared', op: 'eq', value: true },
        { column: 'entry_date', op: 'gte', value: '2026-12-01' },
        { column: 'entry_date', op: 'lt', value: '2027-01-01' },
      ],
    });
  });

  it('defensively rejects unshared or mismatched rows in partner history responses', async () => {
    const viewerId = crypto.randomUUID();
    const partnerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const otherSpaceId = crypto.randomUUID();
    const scope: FeatureScope = { spaceId, userId: viewerId };

    stubProxy(() => [
      makeEntry({ user_id: partnerId, space_id: spaceId, is_shared: false }),
    ]);
    await expect(
      journalApi.historyPage(scope, partnerId, { offset: 0, limit: 25 }),
    ).rejects.toThrow('Invalid partner journal response.');

    stubProxy(() => [
      makeEntry({ user_id: partnerId, space_id: otherSpaceId, is_shared: true }),
    ]);
    await expect(
      journalApi.historyPage(scope, partnerId, { offset: 0, limit: 25 }),
    ).rejects.toThrow('Invalid partner journal response.');
  });
});
