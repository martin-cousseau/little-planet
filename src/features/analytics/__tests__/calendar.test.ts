import { describe, expect, it } from 'vitest';
import {
  addDays,
  bucketKey,
  buildBuckets,
  daysBetween,
  instantToDay,
  isFutureInstant,
  isValidDayKey,
  nextLocalMidnightMs,
  nextMonth,
  normalizeTimeZone,
  resolveBucketUnit,
  resolveWindow,
  startOfMonth,
  startOfWeek,
} from '../calendar';

describe('calendar utilities', () => {
  const today = '2026-12-28'; // Monday

  it('resolves exact 7D, 30D, 90D, and trailing 365-day 1Y windows', () => {
    const w7 = resolveWindow('7D', today, null);
    expect(w7).toEqual({ start: '2026-12-22', endExclusive: '2026-12-29' });
    expect(daysBetween(w7.start, w7.endExclusive)).toBe(7);

    const w30 = resolveWindow('30D', today, null);
    expect(w30).toEqual({ start: '2026-11-29', endExclusive: '2026-12-29' });
    expect(daysBetween(w30.start, w30.endExclusive)).toBe(30);

    const w90 = resolveWindow('90D', today, null);
    expect(w90).toEqual({ start: '2026-09-30', endExclusive: '2026-12-29' });
    expect(daysBetween(w90.start, w90.endExclusive)).toBe(90);

    const w1y = resolveWindow('1Y', today, null);
    expect(w1y).toEqual({ start: '2025-12-29', endExclusive: '2026-12-29' });
    expect(daysBetween(w1y.start, w1y.endExclusive)).toBe(365);
  });

  it('handles ALL with empty, valid, and future earliest dates', () => {
    expect(resolveWindow('ALL', today, null)).toEqual({
      start: today,
      endExclusive: '2026-12-29',
    });
    expect(resolveWindow('ALL', today, '2025-06-15')).toEqual({
      start: '2025-06-15',
      endExclusive: '2026-12-29',
    });
    // Future earliest day is ignored
    expect(resolveWindow('ALL', today, '2027-01-05')).toEqual({
      start: today,
      endExclusive: '2026-12-29',
    });
  });

  it('includes leap day accurately across Feb 28–Mar 1 in leap and non-leap years', () => {
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDays('2024-02-29', 1)).toBe('2024-03-01');
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');

    const leapWindow = resolveWindow('7D', '2024-03-02', null);
    expect(leapWindow).toEqual({ start: '2024-02-25', endExclusive: '2024-03-03' });
    expect(daysBetween(leapWindow.start, leapWindow.endExclusive)).toBe(7);

    const leapFebBuckets = buildBuckets(
      { start: '2024-02-01', endExclusive: '2024-03-01' },
      'month',
    );
    expect(leapFebBuckets).toHaveLength(1);
    expect(leapFebBuckets[0]).toMatchObject({ days: 29, partial: false });

    const nonLeapFebBuckets = buildBuckets(
      { start: '2026-02-01', endExclusive: '2026-03-01' },
      'month',
    );
    expect(nonLeapFebBuckets[0]).toMatchObject({ days: 28, partial: false });
  });

  it('handles December/January boundaries and 28/29/30/31-day months', () => {
    expect(nextMonth('2026-12-15')).toBe('2027-01-01');
    expect(nextMonth('2026-01-31')).toBe('2026-02-01');
    expect(startOfMonth('2026-12-31')).toBe('2026-12-01');

    const monthSpan = buildBuckets(
      { start: '2024-01-01', endExclusive: '2024-05-01' },
      'month',
    );
    expect(monthSpan.map((b) => b.days)).toEqual([31, 29, 31, 30]);
    expect(monthSpan.every((b) => !b.partial)).toBe(true);
  });

  it('uses Monday week start and Sunday week end across year boundaries', () => {
    // 2026-12-28 is Monday; 2026-12-27 is Sunday; 2027-01-01 is Friday
    expect(startOfWeek('2026-12-28')).toBe('2026-12-28');
    expect(startOfWeek('2026-12-27')).toBe('2026-12-21');
    expect(startOfWeek('2027-01-01')).toBe('2026-12-28');
    expect(bucketKey('2027-01-03', 'week')).toBe('2026-12-28');
    expect(bucketKey('2027-01-04', 'week')).toBe('2027-01-04');
  });

  it('clips first and last weekly and monthly buckets and marks them partial', () => {
    const w90 = resolveWindow('90D', today, null); // Wed 2026-09-30 .. Mon 2026-12-28
    const weeks = buildBuckets(w90, 'week');
    expect(weeks[0]).toMatchObject({
      key: '2026-09-28',
      start: '2026-09-30',
      endExclusive: '2026-10-05',
      days: 5,
      partial: true,
    });
    expect(weeks.at(-1)).toMatchObject({
      key: '2026-12-28',
      start: '2026-12-28',
      endExclusive: '2026-12-29',
      days: 1,
      partial: true,
    });
    expect(weeks.slice(1, -1).every((b) => b.days === 7 && !b.partial)).toBe(true);

    const w1y = resolveWindow('1Y', today, null); // 2025-12-29 .. 2026-12-28
    const months = buildBuckets(w1y, 'month');
    expect(months[0]).toMatchObject({
      key: '2025-12-01',
      start: '2025-12-29',
      endExclusive: '2026-01-01',
      days: 3,
      partial: true,
    });
    expect(months.at(-1)).toMatchObject({
      key: '2026-12-01',
      start: '2026-12-01',
      endExclusive: '2026-12-29',
      days: 28,
      partial: true,
    });
  });

  it('resolves adaptive bucket units for ALL', () => {
    expect(resolveBucketUnit('7D', resolveWindow('7D', today, null))).toBe('day');
    expect(resolveBucketUnit('30D', resolveWindow('30D', today, null))).toBe('day');
    expect(resolveBucketUnit('90D', resolveWindow('90D', today, null))).toBe('week');
    expect(resolveBucketUnit('1Y', resolveWindow('1Y', today, null))).toBe('month');

    expect(resolveBucketUnit('ALL', resolveWindow('ALL', today, '2026-12-01'))).toBe('day');
    expect(resolveBucketUnit('ALL', resolveWindow('ALL', today, '2026-10-01'))).toBe('week');
    expect(resolveBucketUnit('ALL', resolveWindow('ALL', today, '2026-01-01'))).toBe('month');
  });

  it('rejects invalid calendar dates and impossible timestamps', () => {
    expect(isValidDayKey('2026-02-29')).toBe(false);
    expect(isValidDayKey('2026-02-30')).toBe(false);
    expect(isValidDayKey('2026-13-01')).toBe(false);
    expect(isValidDayKey('2026-00-10')).toBe(false);
    expect(isValidDayKey('2026-1-5')).toBe(false);
    expect(isValidDayKey('2024-02-29')).toBe(true);

    expect(instantToDay('2026-02-30T10:00:00Z', 'UTC')).toBeNull();
    expect(instantToDay('not-a-timestamp', 'UTC')).toBeNull();
    expect(instantToDay('', 'UTC')).toBeNull();
  });

  it('converts UTC timestamps across local-day boundaries and handles invalid timezone fallback', () => {
    expect(instantToDay('2026-12-28T23:30:00Z', 'Asia/Tokyo')).toBe('2026-12-29');
    expect(instantToDay('2026-12-28T02:30:00Z', 'America/Los_Angeles')).toBe('2026-12-27');
    expect(instantToDay('2026-12-28T23:30:00Z', 'Not/A_Zone')).toBe('2026-12-28');
    expect(normalizeTimeZone('Invalid/Zone')).toBe('UTC');
    expect(normalizeTimeZone('Europe/Warsaw')).toBe('Europe/Warsaw');
  });

  it('handles spring-forward and fall-back DST transitions without 24-hour drift', () => {
    // Europe/Warsaw springs forward on 2026-03-29 (23h day) and falls back on 2026-10-25 (25h day).
    const springStart = Date.parse('2026-03-29T00:15:00+01:00');
    const nextSpringMidnight = nextLocalMidnightMs(springStart, 'Europe/Warsaw');
    expect(instantToDay(new Date(nextSpringMidnight - 2000).toISOString(), 'Europe/Warsaw')).toBe(
      '2026-03-29',
    );
    expect(instantToDay(new Date(nextSpringMidnight + 2000).toISOString(), 'Europe/Warsaw')).toBe(
      '2026-03-30',
    );
    // Elapsed time from 00:15 CET to midnight CEST is ~22h45m, strictly less than 23h45m.
    expect(nextSpringMidnight - springStart).toBeLessThan(23 * 3600_000);

    const fallStart = Date.parse('2026-10-25T00:15:00+02:00');
    const nextFallMidnight = nextLocalMidnightMs(fallStart, 'Europe/Warsaw');
    expect(instantToDay(new Date(nextFallMidnight - 2000).toISOString(), 'Europe/Warsaw')).toBe(
      '2026-10-25',
    );
    expect(instantToDay(new Date(nextFallMidnight + 2000).toISOString(), 'Europe/Warsaw')).toBe(
      '2026-10-26',
    );
    // Elapsed time from 00:15 CEST to midnight CET is ~24h45m, strictly greater than 24h.
    expect(nextFallMidnight - fallStart).toBeGreaterThan(24 * 3600_000);
  });

  it('detects future timestamps accurately', () => {
    const nowMs = Date.parse('2026-12-28T12:00:00Z');
    expect(isFutureInstant('2026-12-28T12:00:01Z', nowMs)).toBe(true);
    expect(isFutureInstant('2026-12-28T12:00:00Z', nowMs)).toBe(false);
    expect(isFutureInstant('invalid', nowMs)).toBe(true);
  });
});
