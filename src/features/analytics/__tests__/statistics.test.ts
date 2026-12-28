import { describe, expect, it } from 'vitest';
import { buildBuckets, resolveWindow } from '../calendar';
import {
  aggregateNumericSeries,
  calculateStreaks,
  detectGaps,
  mean,
  rollingMean,
  rollingWeeklyCountMean,
} from '../statistics';

describe('statistical primitives', () => {
  it('computes mean preserving zeroes and returning null when empty', () => {
    expect(mean([])).toBeNull();
    expect(mean([null, null])).toBeNull();
    expect(mean([0])).toBe(0);
    expect(mean([0, null, 6])).toBe(3);
    expect(mean([4, 5, 6])).toBe(5);
  });

  it('computes trailing 7-calendar-day rolling means without coercing missing days to zero', () => {
    // 7 calendar days differ from 7 recorded samples when days are skipped.
    const points = [
      { day: '2026-12-01', value: 2 },
      { day: '2026-12-02', value: 4 },
      { day: '2026-12-03', value: null },
      { day: '2026-12-04', value: 6 },
      { day: '2026-12-09', value: 8 }, // 2026-12-01 and 12-02 have fallen outside [12-03..12-09]!
    ];

    const rolled = rollingMean(points, 7, 3);
    expect(rolled[0]!.rolling).toBeNull(); // 1 sample
    expect(rolled[1]!.rolling).toBeNull(); // 2 samples
    expect(rolled[2]!.value).toBeNull();
    expect(rolled[2]!.rolling).toBeNull(); // Missing underlying day stays null!
    expect(rolled[3]!.rolling).toBeCloseTo(4, 5); // mean(2, 4, 6) = 4
    expect(rolled[3]!.sampleCount).toBe(3);
    // On Dec 9, window is Dec 3..Dec 9 -> only Dec 4 (6) and Dec 9 (8) = 2 samples < 3!
    expect(rolled[4]!.sampleCount).toBe(2);
    expect(rolled[4]!.rolling).toBeNull();
  });

  it('uses pre-horizon history for rolling averages on early visible points', () => {
    const points = [
      { day: '2026-12-20', value: 4 },
      { day: '2026-12-21', value: 5 },
      { day: '2026-12-22', value: 6 }, // first day of 7D window ending 2026-12-28
    ];
    const rolled = rollingMean(points, 7, 3);
    const dec22 = rolled.find((p) => p.day === '2026-12-22');
    expect(dec22?.rolling).toBeCloseTo(5, 5);
  });

  it('computes 4-week rolling averages including confirmed zero weeks and excluding partial weeks', () => {
    const window = resolveWindow('30D', '2026-12-28', null);
    const buckets = buildBuckets(window, 'week');
    // History starts 2026-11-16 (Monday)
    const completeWeeks = [
      { key: '2026-11-16', count: 4 },
      { key: '2026-11-23', count: 0 }, // confirmed empty week
      { key: '2026-11-30', count: 2 },
      { key: '2026-12-07', count: 2 },
      { key: '2026-12-14', count: 4 },
      { key: '2026-12-21', count: 0 },
    ];
    const rolling = rollingWeeklyCountMean(completeWeeks, buckets, 4);

    // First bucket (2026-11-23) is partial -> null
    expect(buckets[0]!.partial).toBe(true);
    expect(rolling[0]).toBeNull();

    // 2026-11-30: only 3 weeks since 2026-11-16 -> null
    expect(rolling[1]).toBeNull();

    // 2026-12-07: (4 + 0 + 2 + 2) / 4 = 2.0
    expect(rolling[2]).toBeCloseTo(2.0, 5);

    // 2026-12-14: (0 + 2 + 2 + 4) / 4 = 2.0
    expect(rolling[3]).toBeCloseTo(2.0, 5);

    // 2026-12-21: (2 + 2 + 4 + 0) / 4 = 2.0
    expect(rolling[4]).toBeCloseTo(2.0, 5);

    // 2026-12-28 is partial (1 day) -> excluded (null)
    expect(buckets[5]!.partial).toBe(true);
    expect(rolling[5]).toBeNull();
  });

  it('detects gap threshold boundaries, avoids pre-tracking gaps, and handles trailing & clipped gaps', () => {
    const window = resolveWindow('30D', '2026-12-28', null); // Nov 29 .. Dec 28

    // No observations -> no gap before tracking begins
    expect(detectGaps([], window, 3)).toEqual([]);

    // First observation on Dec 15 -> no gap before Dec 15; gap Dec 16-17 (2 days < 3) ignored;
    // gap Dec 19-21 (3 days >= 3) included; trailing Dec 23-27 (5 days through yesterday) included!
    const gaps = detectGaps(['2026-12-15', '2026-12-18', '2026-12-22'], window, 3);
    expect(gaps).toEqual([
      { start: '2026-12-19', endExclusive: '2026-12-22', days: 3 },
      { start: '2026-12-23', endExclusive: '2026-12-28', days: 5 },
    ]);

    // Pre-window observation creates a gap clipped to window.start
    const clipped = detectGaps(['2026-11-25', '2026-12-02', '2026-12-28'], window, 3);
    expect(clipped).toEqual([
      { start: '2026-11-29', endExclusive: '2026-12-02', days: 6 },
      { start: '2026-12-03', endExclusive: '2026-12-28', days: 25 },
    ]);
  });

  it('calculates streaks across multiple same-day entries, yesterday ending, year and leap boundaries', () => {
    const window = resolveWindow('7D', '2024-03-02', null); // Feb 25 .. Mar 2
    // Streak spans Feb 22 -> Mar 1 (9 days continuous across Feb 29 leap day!), ending yesterday
    const days = [
      '2024-02-22',
      '2024-02-23',
      '2024-02-24',
      '2024-02-25',
      '2024-02-25', // duplicate same-day entry
      '2024-02-26',
      '2024-02-27',
      '2024-02-28',
      '2024-02-29',
      '2024-03-01',
    ];
    const summary = calculateStreaks(days, window, '2024-03-02');
    expect(summary.current).toBe(9); // continuous across horizon boundary & ends yesterday!
    expect(summary.longest).toBe(6); // Feb 25..Mar 1 inside 7D window
    expect(summary.activeDays).toBe(6);

    // Resets current streak to 0 if last occupied day is before yesterday
    const broken = calculateStreaks(['2024-02-27', '2024-02-28'], window, '2024-03-02');
    expect(broken.current).toBe(0);
    expect(broken.longest).toBe(2);

    // Year boundary Dec 30 -> Jan 2
    const nyWindow = resolveWindow('7D', '2027-01-02', null);
    const ny = calculateStreaks(
      ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'],
      nyWindow,
      '2027-01-02',
    );
    expect(ny.current).toBe(4);
    expect(ny.longest).toBe(4);
  });

  it('aggregates numeric series cleanly with mean, sum, max, and last reducers', () => {
    const window = { start: '2026-12-21', endExclusive: '2026-12-28' };
    const buckets = buildBuckets(window, 'week');
    const points = [
      { day: '2026-12-21', value: 2 },
      { day: '2026-12-23', value: 6 },
      { day: '2026-12-26', value: 4 },
    ];
    expect(aggregateNumericSeries(points, buckets, 'mean')).toEqual([
      { day: '2026-12-21', value: 4 },
    ]);
    expect(aggregateNumericSeries(points, buckets, 'sum')).toEqual([
      { day: '2026-12-21', value: 12 },
    ]);
    expect(aggregateNumericSeries(points, buckets, 'max')).toEqual([
      { day: '2026-12-21', value: 6 },
    ]);
    expect(aggregateNumericSeries(points, buckets, 'last')).toEqual([
      { day: '2026-12-21', value: 4 },
    ]);
  });
});
