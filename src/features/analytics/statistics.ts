import { addDays, bucketKey, daysBetween, isDayInWindow, isValidDayKey } from './calendar';
import type { CalendarWindow, DayKey, TimeBucket } from './contracts';

export interface NumericPoint {
  day: DayKey;
  value: number | null;
}

export interface TrendPoint extends NumericPoint {
  rolling: number | null;
  sampleCount: number;
}

export interface GapRange {
  start: DayKey;
  endExclusive: DayKey;
  days: number;
}

export interface StreakSummary {
  current: number;
  longest: number;
  activeDays: number;
}

/** Arithmetic mean of finite numeric observations. Preserves zero; ignores null/NaN. */
export function mean(values: readonly (number | null)[]): number | null {
  let sum = 0;
  let count = 0;
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      sum += value;
      count += 1;
    }
  }
  return count > 0 ? sum / count : null;
}

/**
 * Trailing calendar-day rolling mean.
 * - Evaluates `[day - (windowDays - 1), day]` in calendar days, not sample indices.
 * - Ignores missing (`null`) days rather than coercing them to zero.
 * - Requires at least `minimumSamples` valid measurements in the calendar window.
 * - Preserves `rolling: null` when the point's own underlying day value is missing
 *   so displayed rolling paths never bridge across missing measurement days.
 */
export function rollingMean(
  points: readonly NumericPoint[],
  windowDays: number,
  minimumSamples: number,
): TrendPoint[] {
  if (points.length === 0) return [];
  const validWindow = Math.max(1, Math.floor(windowDays));
  const minSamples = Math.max(1, Math.floor(minimumSamples));

  const sorted = [...points]
    .filter((point) => isValidDayKey(point.day))
    .sort((a, b) => a.day.localeCompare(b.day));

  // Deduplicate same-day entries deterministically (last entry wins).
  const deduped: NumericPoint[] = [];
  for (const point of sorted) {
    const prev = deduped.at(-1);
    if (prev && prev.day === point.day) {
      deduped[deduped.length - 1] = point;
    } else {
      deduped.push(point);
    }
  }

  const validSamples: { day: DayKey; value: number }[] = [];
  let left = 0;
  const result: TrendPoint[] = [];

  for (const point of deduped) {
    const hasValue = typeof point.value === 'number' && Number.isFinite(point.value);
    if (hasValue) {
      validSamples.push({ day: point.day, value: point.value as number });
    }

    while (
      left < validSamples.length &&
      daysBetween(validSamples[left]!.day, point.day) >= validWindow
    ) {
      left += 1;
    }

    const sampleCount = validSamples.length - left;
    let rolling: number | null = null;
    if (hasValue && sampleCount >= minSamples) {
      let sum = 0;
      for (let i = left; i < validSamples.length; i++) {
        sum += validSamples[i]!.value;
      }
      rolling = sum / sampleCount;
    }

    result.push({
      day: point.day,
      value: hasValue ? (point.value as number) : null,
      rolling,
      sampleCount,
    });
  }

  return result;
}

export interface PeriodCountEntry {
  key: DayKey;
  value: number;
  partial: boolean;
}

/**
 * Computes a trailing N-complete-week mean for weekly count charts, including
 * confirmed empty weeks (`0`).
 * - Excludes partial weeks (`rolling: null`).
 * - Requires `windowWeeks` complete consecutive calendar weeks of available history
 *   starting from `historyStartWeek` (Monday key).
 */
export function rollingWeeklyCountMean(
  allCompleteWeeks: readonly { key: DayKey; count: number }[],
  targetBuckets: readonly TimeBucket[],
  windowWeeks = 4,
): (number | null)[] {
  const byWeek = new Map<DayKey, number>();
  let earliestCompleteWeek: DayKey | null = null;

  for (const item of allCompleteWeeks) {
    byWeek.set(item.key, item.count);
    if (earliestCompleteWeek === null || item.key < earliestCompleteWeek) {
      earliestCompleteWeek = item.key;
    }
  }

  const requiredSpanDays = (windowWeeks - 1) * 7;

  return targetBuckets.map((bucket) => {
    if (bucket.unit !== 'week' || bucket.partial) return null;
    if (earliestCompleteWeek === null) return null;
    const earliestNeeded = addDays(bucket.key, -requiredSpanDays);
    if (earliestNeeded < earliestCompleteWeek) return null;

    let sum = 0;
    for (let offset = 0; offset < windowWeeks; offset++) {
      const weekKey = addDays(bucket.key, -offset * 7);
      sum += byWeek.get(weekKey) ?? 0;
    }
    return sum / windowWeeks;
  });
}

/**
 * Detects interruptions of at least `minimumDays` consecutive calendar days
 * without an observation.
 * - Never emits a gap before the earliest valid observation (tracking start).
 * - Allows a trailing gap through yesterday (`endExclusive - 2`).
 * - Clips returned bands to `[window.start, window.endExclusive)` while preserving
 *   `days` as the true duration of the interruption.
 */
export function detectGaps(
  observedDays: readonly DayKey[],
  window: CalendarWindow,
  minimumDays: number,
): GapRange[] {
  if (window.start >= window.endExclusive) return [];
  const threshold = Math.max(1, Math.floor(minimumDays));

  const valid = [...new Set(observedDays.filter((d) => isValidDayKey(d) && d < window.endExclusive))]
    .sort();
  if (valid.length === 0) return [];

  const rawGaps: GapRange[] = [];

  for (let i = 1; i < valid.length; i++) {
    const start = addDays(valid[i - 1]!, 1);
    const endExclusive = valid[i]!;
    const days = daysBetween(start, endExclusive);
    if (days >= threshold) {
      rawGaps.push({ start, endExclusive, days });
    }
  }

  // Trailing gap through yesterday: exclusive end is today = endExclusive - 1.
  const trailingEndExclusive = addDays(window.endExclusive, -1);
  const last = valid.at(-1)!;
  if (last < trailingEndExclusive) {
    const start = addDays(last, 1);
    const days = daysBetween(start, trailingEndExclusive);
    if (days >= threshold) {
      rawGaps.push({ start, endExclusive: trailingEndExclusive, days });
    }
  }

  const clipped: GapRange[] = [];
  for (const gap of rawGaps) {
    const start = gap.start < window.start ? window.start : gap.start;
    const endExclusive = gap.endExclusive > window.endExclusive ? window.endExclusive : gap.endExclusive;
    if (start < endExclusive) {
      clipped.push({
        start,
        endExclusive,
        days: gap.days,
      });
    }
  }

  return clipped;
}

/**
 * Calculates daily streaks from occupied calendar days:
 * - Deduplicates multiple entries on the same calendar day.
 * - `current` uses full history up to `today` and stays live if the last occupied
 *   day is `today` or `yesterday`.
 * - `longest` and `activeDays` are computed strictly inside `window`.
 */
export function calculateStreaks(
  occupiedDays: readonly DayKey[],
  window: CalendarWindow,
  today: DayKey,
): StreakSummary {
  const allDays = [...new Set(occupiedDays.filter((d) => isValidDayKey(d) && d <= today))].sort();

  let current = 0;
  const last = allDays.at(-1);
  if (last) {
    const yesterday = addDays(today, -1);
    if (last === today || last === yesterday) {
      current = 1;
      for (let i = allDays.length - 1; i > 0; i--) {
        if (daysBetween(allDays[i - 1]!, allDays[i]!) === 1) {
          current += 1;
        } else {
          break;
        }
      }
    }
  }

  const windowDays = allDays.filter((day) => isDayInWindow(day, window));
  let longest = 0;
  let run = 0;
  for (let i = 0; i < windowDays.length; i++) {
    if (i > 0 && daysBetween(windowDays[i - 1]!, windowDays[i]!) === 1) {
      run += 1;
    } else {
      run = 1;
    }
    if (run > longest) longest = run;
  }

  return {
    current,
    longest,
    activeDays: windowDays.length,
  };
}

/**
 * Aggregates numeric daily points into `buckets` using `reducer`.
 * Only points within each bucket's clipped `[start, endExclusive)` contribute.
 */
export function aggregateNumericSeries(
  points: readonly NumericPoint[],
  buckets: readonly TimeBucket[],
  reducer: 'mean' | 'sum' | 'max' | 'last',
): NumericPoint[] {
  if (buckets.length === 0) return [];
  const unit = buckets[0]!.unit;

  const grouped = new Map<DayKey, { bucket: TimeBucket; values: number[] }>();
  for (const bucket of buckets) {
    grouped.set(bucket.key, { bucket, values: [] });
  }

  const sorted = [...points]
    .filter((point) => isValidDayKey(point.day))
    .sort((a, b) => a.day.localeCompare(b.day));

  for (const point of sorted) {
    if (typeof point.value !== 'number' || !Number.isFinite(point.value)) continue;
    const key = bucketKey(point.day, unit);
    const slot = grouped.get(key);
    if (!slot) continue;
    if (point.day >= slot.bucket.start && point.day < slot.bucket.endExclusive) {
      slot.values.push(point.value);
    }
  }

  return buckets.map((bucket) => {
    const values = grouped.get(bucket.key)?.values ?? [];
    if (values.length === 0) {
      return {
        day: bucket.key,
        value: reducer === 'sum' ? 0 : null,
      };
    }

    switch (reducer) {
      case 'mean':
        return { day: bucket.key, value: mean(values) };
      case 'sum':
        return { day: bucket.key, value: values.reduce((acc, v) => acc + v, 0) };
      case 'max':
        return { day: bucket.key, value: Math.max(...values) };
      case 'last':
        return { day: bucket.key, value: values.at(-1) ?? null };
    }
  });
}
