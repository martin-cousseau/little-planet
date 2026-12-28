import { normalizeJournalOverview } from '@/lib/supabase/features';
import type {
  JournalCalendarStatus,
  JournalDayStatus,
  JournalEntry,
  JournalMode,
  JournalOverview,
} from './types';

export { normalizeJournalOverview };

export type JournalDateKey = string; // YYYY-MM-DD

export interface JournalMonth {
  year: number;
  /** 1-12 */
  month: number;
}

export interface JournalDayCell {
  key: JournalDateKey;
  day: number;
  status: JournalCalendarStatus;
  isToday: boolean;
}

export interface JournalMonthGrid {
  month: JournalMonth;
  cells: Array<JournalDayCell | null>;
}

export const WEEKDAY_LABELS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'] as const;

export function formatDateKey(year: number, month: number, day: number): JournalDateKey {
  return [
    String(year).padStart(4, '0'),
    String(month).padStart(2, '0'),
    String(day).padStart(2, '0'),
  ].join('-');
}

export function formatMonthKey({ year, month }: JournalMonth): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

export function monthFromDateKey(key: JournalDateKey): JournalMonth {
  return {
    year: Number(key.slice(0, 4)),
    month: Number(key.slice(5, 7)),
  };
}

/** Formats e.g. "December 2026" in UTC so date-only keys never shift across timezones. */
export function formatMonthTitle({ year, month }: JournalMonth): string {
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString(undefined, {
    timeZone: 'UTC',
    month: 'long',
    year: 'numeric',
  });
}

/** Formats e.g. "December" in UTC. */
export function formatMonthName(month: number): string {
  return new Date(Date.UTC(2026, month - 1, 1)).toLocaleDateString(undefined, {
    timeZone: 'UTC',
    month: 'long',
  });
}

/** Formats e.g. "Monday, 28 December 2026" in UTC. */
export function formatJournalFullDate(key: JournalDateKey): string {
  return new Date(`${key}T00:00:00Z`).toLocaleDateString(undefined, {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

/** Builds a Monday-first 7-column calendar grid for a single month. */
export function buildJournalMonth(
  month: JournalMonth,
  statuses: ReadonlyMap<string, JournalDayStatus>,
  todayKey: string,
): JournalMonthGrid {
  const { year, month: monthNumber } = month;
  const first = new Date(Date.UTC(year, monthNumber - 1, 1));
  const leadingCells = (first.getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const cellCount = Math.ceil((leadingCells + daysInMonth) / 7) * 7;

  const cells: Array<JournalDayCell | null> = [];
  for (let i = 0; i < leadingCells; i++) {
    cells.push(null);
  }
  for (let day = 1; day <= daysInMonth; day++) {
    const key = formatDateKey(year, monthNumber, day);
    cells.push({
      key,
      day,
      status: statuses.get(key) ?? 'not_entered',
      isToday: key === todayKey,
    });
  }
  while (cells.length < cellCount) {
    cells.push(null);
  }

  return {
    month: { year, month: monthNumber },
    cells,
  };
}

/** Builds all 12 months (January through December) for `year`. */
export function buildJournalYear(
  year: number,
  statuses: ReadonlyMap<string, JournalDayStatus>,
  todayKey: string,
): JournalMonthGrid[] {
  const grids: JournalMonthGrid[] = [];
  for (let month = 1; month <= 12; month++) {
    grids.push(buildJournalMonth({ year, month }, statuses, todayKey));
  }
  return grids;
}

/**
 * Local owner aggregation using the same semantics as `get_member_journal_overview`:
 * shared takes precedence over private on mixed days; totals count entries, not days.
 */
export function aggregateOwnJournal(entries: readonly JournalEntry[]): JournalOverview {
  const days = new Map<string, JournalDayStatus>();
  let sharedCount = 0;

  for (const entry of entries) {
    if (entry.is_shared) {
      sharedCount += 1;
      days.set(entry.entry_date, 'shared');
    } else if (!days.has(entry.entry_date)) {
      days.set(entry.entry_date, 'private');
    }
  }

  let privateDayCount = 0;
  for (const status of days.values()) {
    if (status === 'private') privateDayCount += 1;
  }

  return {
    days,
    totalEntries: entries.length,
    sharedCount,
    privateDayCount,
  };
}

/** Deterministic reverse-chronological order matching Postgres: entry_date DESC, created_at DESC, id DESC. */
export function sortJournalEntries(entries: readonly JournalEntry[]): JournalEntry[] {
  return [...entries].sort(
    (a, b) =>
      b.entry_date.localeCompare(a.entry_date) ||
      b.created_at.localeCompare(a.created_at) ||
      b.id.localeCompare(a.id),
  );
}

/** Deduplicates by `id` (incoming wins) and sorts newest-first. */
export function mergeJournalEntries(
  existing: readonly JournalEntry[],
  incoming: readonly JournalEntry[],
): JournalEntry[] {
  const byId = new Map<string, JournalEntry>();
  for (const entry of existing) byId.set(entry.id, entry);
  for (const entry of incoming) byId.set(entry.id, entry);
  return sortJournalEntries([...byId.values()]);
}

export function statusLabelForMode(status: JournalCalendarStatus, mode: JournalMode): string {
  if (mode === 'self') {
    if (status === 'shared') return 'Shared';
    if (status === 'private') return 'Entered';
    return 'Not entered';
  }
  if (status === 'shared') return 'Entered (shared)';
  if (status === 'private') return 'Not shared / Private';
  return 'Not entered';
}

export function statusAccessibleLabel(status: JournalCalendarStatus, mode: JournalMode): string {
  if (mode === 'partner' && status === 'private') return 'Not shared, private';
  return statusLabelForMode(status, mode);
}
