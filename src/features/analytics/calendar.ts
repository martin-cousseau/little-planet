import { addDays as rawAddDays, daysBetween as rawDaysBetween } from '@/features/life/cycleMath';
import type { BucketUnit, CalendarWindow, DayKey, Horizon, TimeBucket } from './contracts';

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})(?:[T ]|$)/;

const formatterCache = new Map<string, Intl.DateTimeFormat>();

export function isValidDayKey(value: unknown): value is DayKey {
  if (typeof value !== 'string') return false;
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

/** Date-only UTC calendar addition. Reuses cycleMath without reading any cycle data. */
export function addDays(day: DayKey, count: number): DayKey {
  if (!isValidDayKey(day)) throw new Error(`Invalid day key: ${day}`);
  return rawAddDays(day, count);
}

/** Date-only UTC calendar day difference (`to - from`). */
export function daysBetween(from: DayKey, to: DayKey): number {
  if (!isValidDayKey(from) || !isValidDayKey(to)) {
    throw new Error(`Invalid day key range: ${from} -> ${to}`);
  }
  return rawDaysBetween(from, to);
}

function getDayFormatter(timeZone: string): Intl.DateTimeFormat {
  const key = timeZone.trim() || 'UTC';
  const cached = formatterCache.get(key);
  if (cached) return cached;

  try {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: key,
      calendar: 'gregory',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    formatterCache.set(key, formatter);
    return formatter;
  } catch {
    return getDayFormatter('UTC');
  }
}

/** Validates an IANA timezone string and falls back to UTC if unknown. */
export function normalizeTimeZone(timeZone: string): string {
  const key = timeZone.trim();
  if (!key) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: key, calendar: 'gregory' });
    return key;
  } catch {
    return 'UTC';
  }
}

function formatPartsToDayKey(formatter: Intl.DateTimeFormat, date: Date): DayKey | null {
  const parts = formatter.formatToParts(date);
  let year = '';
  let month = '';
  let day = '';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  const key = `${year.padStart(4, '0')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  return isValidDayKey(key) ? key : null;
}

/** Converts a UTC Unix millisecond timestamp to a local calendar DayKey in `timeZone`. */
export function msToDay(ms: number, timeZone: string): DayKey | null {
  if (!Number.isFinite(ms)) return null;
  return formatPartsToDayKey(getDayFormatter(timeZone), new Date(ms));
}

/**
 * Converts a `timestamptz` ISO string into a local `YYYY-MM-DD` day key in `timeZone`.
 * Rejects invalid timestamps and impossible calendar dates (e.g. `2026-02-30T10:00:00Z`).
 */
export function instantToDay(isoTimestamp: string, timeZone: string): DayKey | null {
  if (typeof isoTimestamp !== 'string') return null;
  const trimmed = isoTimestamp.trim();
  if (!trimmed) return null;

  // Reject impossible calendar dates that JS Date.parse silently rolls forward.
  const prefix = ISO_PREFIX_RE.exec(trimmed);
  if (!prefix || !isValidDayKey(prefix[1])) return null;

  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;

  return formatPartsToDayKey(getDayFormatter(timeZone), new Date(ms));
}

/** Returns whether an ISO timestamp represents a moment strictly in the future. */
export function isFutureInstant(isoTimestamp: string, nowMs: number): boolean {
  const ms = Date.parse(isoTimestamp);
  return !Number.isFinite(ms) || ms > nowMs;
}

/** Monday of the calendar week containing `day`. */
export function startOfWeek(day: DayKey): DayKey {
  if (!isValidDayKey(day)) throw new Error(`Invalid day key: ${day}`);
  const utcDay = new Date(`${day}T00:00:00Z`).getUTCDay();
  const daysFromMonday = (utcDay + 6) % 7;
  return addDays(day, -daysFromMonday);
}

/** First day (`YYYY-MM-01`) of the calendar month containing `day`. */
export function startOfMonth(day: DayKey): DayKey {
  if (!isValidDayKey(day)) throw new Error(`Invalid day key: ${day}`);
  return `${day.slice(0, 7)}-01`;
}

/** First day (`YYYY-MM-01`) of the calendar month following `day`. */
export function nextMonth(day: DayKey): DayKey {
  if (!isValidDayKey(day)) throw new Error(`Invalid day key: ${day}`);
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  const nextYear = month === 12 ? year + 1 : year;
  const nextM = month === 12 ? 1 : month + 1;
  return `${String(nextYear).padStart(4, '0')}-${String(nextM).padStart(2, '0')}-01`;
}

/**
 * Resolves a half-open `[start, endExclusive)` calendar window for `horizon`.
 * `1Y` is the trailing 365 local calendar days (today - 364 through today).
 * `ALL` begins at `earliestDay` (clamped to <= today), or today when empty.
 */
export function resolveWindow(
  horizon: Horizon,
  today: DayKey,
  earliestDay: DayKey | null,
): CalendarWindow {
  if (!isValidDayKey(today)) throw new Error(`Invalid today key: ${today}`);
  const endExclusive = addDays(today, 1);

  switch (horizon) {
    case '7D':
      return { start: addDays(today, -6), endExclusive };
    case '30D':
      return { start: addDays(today, -29), endExclusive };
    case '90D':
      return { start: addDays(today, -89), endExclusive };
    case '1Y':
      return { start: addDays(today, -364), endExclusive };
    case 'ALL': {
      if (earliestDay && isValidDayKey(earliestDay) && earliestDay <= today) {
        return { start: earliestDay, endExclusive };
      }
      return { start: today, endExclusive };
    }
  }
}

/** Default trend bucket unit for a horizon and resolved calendar window. */
export function resolveBucketUnit(horizon: Horizon, window: CalendarWindow): BucketUnit {
  switch (horizon) {
    case '7D':
    case '30D':
      return 'day';
    case '90D':
      return 'week';
    case '1Y':
      return 'month';
    case 'ALL': {
      const span = daysBetween(window.start, window.endExclusive);
      if (span <= 30) return 'day';
      if (span <= 120) return 'week';
      return 'month';
    }
  }
}

/** Canonical bucket start key for `day` at the given unit. */
export function bucketKey(day: DayKey, unit: BucketUnit): DayKey {
  if (!isValidDayKey(day)) throw new Error(`Invalid day key: ${day}`);
  switch (unit) {
    case 'day':
      return day;
    case 'week':
      return startOfWeek(day);
    case 'month':
      return startOfMonth(day);
  }
}

/** Builds chronological buckets clipped to `[window.start, window.endExclusive)`. */
export function buildBuckets(window: CalendarWindow, unit: BucketUnit): TimeBucket[] {
  if (!isValidDayKey(window.start) || !isValidDayKey(window.endExclusive)) {
    throw new Error('Invalid calendar window.');
  }
  if (window.start >= window.endExclusive) return [];

  const buckets: TimeBucket[] = [];

  if (unit === 'day') {
    let cursor = window.start;
    while (cursor < window.endExclusive) {
      const next = addDays(cursor, 1);
      buckets.push({
        key: cursor,
        start: cursor,
        endExclusive: next,
        unit: 'day',
        days: 1,
        partial: false,
      });
      cursor = next;
    }
    return buckets;
  }

  let periodStart = unit === 'week' ? startOfWeek(window.start) : startOfMonth(window.start);
  while (periodStart < window.endExclusive) {
    const periodEnd = unit === 'week' ? addDays(periodStart, 7) : nextMonth(periodStart);
    const clippedStart = periodStart < window.start ? window.start : periodStart;
    const clippedEnd = periodEnd > window.endExclusive ? window.endExclusive : periodEnd;
    const days = daysBetween(clippedStart, clippedEnd);
    if (days > 0) {
      buckets.push({
        key: periodStart,
        start: clippedStart,
        endExclusive: clippedEnd,
        unit,
        days,
        partial: clippedStart !== periodStart || clippedEnd !== periodEnd,
      });
    }
    periodStart = periodEnd;
  }

  return buckets;
}

export function isDayInWindow(day: DayKey, window: CalendarWindow): boolean {
  return day >= window.start && day < window.endExclusive;
}

export function enumerateDays(window: CalendarWindow): DayKey[] {
  if (window.start >= window.endExclusive) return [];
  const days: DayKey[] = [];
  let cursor = window.start;
  while (cursor < window.endExclusive) {
    days.push(cursor);
    cursor = addDays(cursor, 1);
  }
  return days;
}

/**
 * Finds the next local midnight instant in `timeZone` after `nowMs` via binary search
 * so DST spring-forward and fall-back transitions are handled accurately without
 * assuming 24-hour days.
 */
export function nextLocalMidnightMs(nowMs: number, timeZone: string): number {
  const tz = normalizeTimeZone(timeZone);
  const today = msToDay(nowMs, tz);
  if (!today) return nowMs + 60_000;
  const tomorrow = addDays(today, 1);

  let lo = nowMs;
  let hi = nowMs + 36 * 3600_000;
  while (hi - lo > 1000) {
    const mid = Math.floor((lo + hi) / 2);
    const midDay = msToDay(mid, tz);
    if (midDay && midDay >= tomorrow) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return hi;
}
