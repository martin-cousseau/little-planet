import { describe, expect, it } from 'vitest';
import {
  aggregateOwnJournal,
  buildJournalMonth,
  buildJournalYear,
  formatDateKey,
  formatMonthKey,
  normalizeJournalOverview,
  sortJournalEntries,
} from '../journalCalendar';
import type { JournalDayStatus, JournalEntry } from '../types';

function makeEntry(overrides: Partial<JournalEntry> = {}): JournalEntry {
  return {
    id: crypto.randomUUID(),
    user_id: crypto.randomUUID(),
    space_id: crypto.randomUUID(),
    entry_date: '2026-03-10',
    title: '',
    body: 'Thought',
    tags: [],
    is_shared: false,
    created_at: '2026-03-10T10:00:00.000Z',
    updated_at: '2026-03-10T10:00:00.000Z',
    ...overrides,
  };
}

describe('journalCalendar', () => {
  it('handles leap-year February 2024 (29 days) and non-leap February 2025 (28 days)', () => {
    const empty = new Map<string, JournalDayStatus>();
    const feb2024 = buildJournalMonth({ year: 2024, month: 2 }, empty, '2024-02-29');
    const feb2025 = buildJournalMonth({ year: 2025, month: 2 }, empty, '2025-02-15');

    const days2024 = feb2024.cells.filter((cell) => cell !== null);
    const days2025 = feb2025.cells.filter((cell) => cell !== null);

    expect(days2024).toHaveLength(29);
    expect(days2024.at(-1)).toMatchObject({ key: '2024-02-29', day: 29, isToday: true });
    expect(days2025).toHaveLength(28);
    expect(days2025.at(-1)).toMatchObject({ key: '2025-02-28', day: 28, isToday: false });
  });

  it('uses Monday-first offsets across 4-, 5-, and 6-week months including Sunday starts', () => {
    const empty = new Map<string, JournalDayStatus>();

    // Feb 2021 started on Monday and had 28 days -> exactly 4 weeks (28 cells).
    const feb2021 = buildJournalMonth({ year: 2021, month: 2 }, empty, '2021-02-01');
    expect(feb2021.cells).toHaveLength(28);
    expect(feb2021.cells[0]?.day).toBe(1);

    // March 2026 starts on Sunday -> 6 leading padding cells + 31 days = 6 weeks (42 cells).
    const mar2026 = buildJournalMonth({ year: 2026, month: 3 }, empty, '2026-03-29');
    expect(mar2026.cells).toHaveLength(42);
    expect(mar2026.cells.slice(0, 6)).toEqual([null, null, null, null, null, null]);
    expect(mar2026.cells[6]).toMatchObject({ key: '2026-03-01', day: 1 });

    // December 2026 starts on Tuesday (1 leading pad) + 31 days -> 5 weeks (35 cells).
    const dec2026 = buildJournalMonth({ year: 2026, month: 12 }, empty, '2026-12-28');
    expect(dec2026.cells).toHaveLength(35);
    expect(dec2026.cells[0]).toBeNull();
    expect(dec2026.cells[1]).toMatchObject({ key: '2026-12-01', day: 1 });
  });

  it('builds all 12 months in order and keeps zero-padded keys across year and DST boundaries', () => {
    const statuses = new Map<string, JournalDayStatus>([
      ['2026-01-01', 'shared'],
      ['2026-03-29', 'private'],
      ['2026-12-31', 'shared'],
    ]);
    const year = buildJournalYear(2026, statuses, '2026-12-31');
    expect(year).toHaveLength(12);
    expect(year.map((grid) => grid.month.month)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(formatDateKey(2026, 1, 5)).toBe('2026-01-05');
    expect(formatMonthKey({ year: 2026, month: 1 })).toBe('2026-01');

    const jan1 = year[0]!.cells.find((c) => c?.key === '2026-01-01');
    const dstDay = year[2]!.cells.find((c) => c?.key === '2026-03-29');
    const dec31 = year[11]!.cells.find((c) => c?.key === '2026-12-31');
    const emptyDay = year[11]!.cells.find((c) => c?.key === '2026-12-30');

    expect(jan1?.status).toBe('shared');
    expect(dstDay?.status).toBe('private');
    expect(dec31).toMatchObject({ status: 'shared', isToday: true });
    expect(emptyDay?.status).toBe('not_entered');
  });

  it('gives shared precedence over private on mixed days regardless of insertion order', () => {
    const firstOrder = aggregateOwnJournal([
      makeEntry({ entry_date: '2026-12-10', is_shared: false }),
      makeEntry({ entry_date: '2026-12-10', is_shared: true }),
      makeEntry({ entry_date: '2026-12-10', is_shared: true }),
      makeEntry({ entry_date: '2026-12-11', is_shared: false }),
    ]);

    const reverseOrder = aggregateOwnJournal([
      makeEntry({ entry_date: '2026-12-10', is_shared: true }),
      makeEntry({ entry_date: '2026-12-10', is_shared: false }),
      makeEntry({ entry_date: '2026-12-10', is_shared: true }),
      makeEntry({ entry_date: '2026-12-11', is_shared: false }),
    ]);

    for (const overview of [firstOrder, reverseOrder]) {
      expect(overview.days.get('2026-12-10')).toBe('shared');
      expect(overview.days.get('2026-12-11')).toBe('private');
      expect(overview.days.size).toBe(2);
      expect(overview.totalEntries).toBe(4);
      expect(overview.sharedCount).toBe(2);
      expect(overview.privateDayCount).toBe(1);
    }
  });

  it('normalizes RPC overview rows for self and partner without inferring partner private entry totals', () => {
    const emptySelf = normalizeJournalOverview([], 'self');
    expect(emptySelf).toEqual({
      days: new Map(),
      totalEntries: 0,
      sharedCount: 0,
      privateDayCount: 0,
    });

    const emptyPartner = normalizeJournalOverview([], 'partner');
    expect(emptyPartner).toEqual({
      days: new Map(),
      totalEntries: null,
      sharedCount: 0,
      privateDayCount: 0,
    });

    const partnerOverview = normalizeJournalOverview(
      [
        { out_entry_date: '2026-12-12', out_status: 'shared', out_total_entries: null, out_shared_count: '5' },
        { out_entry_date: '2026-12-11', out_status: 'private', out_total_entries: null, out_shared_count: '5' },
        { out_entry_date: '2026-12-10', out_status: 'private', out_total_entries: null, out_shared_count: '5' },
      ],
      'partner',
    );
    expect(partnerOverview.totalEntries).toBeNull();
    expect(partnerOverview.sharedCount).toBe(5);
    expect(partnerOverview.privateDayCount).toBe(2);
    expect(partnerOverview.days.get('2026-12-12')).toBe('shared');
    expect(partnerOverview.days.get('2026-12-11')).toBe('private');

    expect(() =>
      normalizeJournalOverview(
        [{ out_entry_date: '2026-12-12', out_status: 'shared', out_total_entries: 9, out_shared_count: 1 }],
        'partner',
      ),
    ).toThrow();

    expect(() =>
      normalizeJournalOverview(
        [{ out_entry_date: '2026-02-30', out_status: 'private', out_total_entries: 1, out_shared_count: 0 }],
        'self',
      ),
    ).toThrow();
  });

  it('sorts entries deterministically by entry_date DESC, created_at DESC, id DESC', () => {
    const sorted = sortJournalEntries([
      makeEntry({ id: 'b', entry_date: '2026-12-10', created_at: '2026-12-10T09:00:00Z' }),
      makeEntry({ id: 'a', entry_date: '2026-12-11', created_at: '2026-12-11T08:00:00Z' }),
      makeEntry({ id: 'c', entry_date: '2026-12-10', created_at: '2026-12-10T09:00:00Z' }),
      makeEntry({ id: 'd', entry_date: '2026-12-10', created_at: '2026-12-10T12:00:00Z' }),
    ]);
    expect(sorted.map((item) => item.id)).toEqual(['a', 'd', 'c', 'b']);
  });
});
