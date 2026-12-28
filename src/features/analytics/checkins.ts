import { MOOD_LADDER } from '@/features/life/lifeStore';
import { addDays, enumerateDays, isDayInWindow, isValidDayKey } from './calendar';
import type { CalendarWindow, CheckinMetric, DayKey, TimeBucket } from './contracts';
import {
  detectGaps,
  mean,
  rollingMean,
  type GapRange,
  type NumericPoint,
  type TrendPoint,
} from './statistics';

export interface MeasurementTrend {
  daily: readonly TrendPoint[];
  display: readonly TrendPoint[];
  baseline: number | null;
  latest: number | null;
  observedDays: number;
  gaps: readonly GapRange[];
}

export interface CheckinSummary {
  checkinDays: number;
  mood: MeasurementTrend;
  energy: MeasurementTrend;
  sleep: MeasurementTrend;
}

export interface MoodLevel {
  score: number;
  id: string;
  label: string;
}

const MOOD_DISPLAY_NAMES: Record<string, string> = {
  stressed: 'Stressed',
  low: 'Low',
  tired: 'Tired',
  calm: 'Calm',
  good: 'Good',
  radiant: 'Radiant',
};

export const MOOD_LEVELS: readonly MoodLevel[] = MOOD_LADDER.map((id, index) => ({
  score: index + 1,
  id,
  label: MOOD_DISPLAY_NAMES[id] ?? id,
}));

/** Maps known check-in moods to the 1–6 ordinal mood scale. Unknown moods return null. */
export function moodScore(mood: string): number | null {
  const index = (MOOD_LADDER as readonly string[]).indexOf(mood);
  return index >= 0 ? index + 1 : null;
}

export function moodLabelForScore(score: number): string {
  const clamped = Math.min(MOOD_LEVELS.length, Math.max(1, Math.round(score)));
  return MOOD_LEVELS[clamped - 1]?.label ?? 'Calm';
}

/**
 * Shared measurement trend builder for mood, energy, sleep and future bodyweight.
 * Computes 7-day calendar rolling averages using pre-horizon history, observation-weighted
 * baselines (suppressed below 2 samples), raw-date gaps, and bucketed display series.
 */
export function buildMeasurementTrend(
  observations: readonly NumericPoint[],
  window: CalendarWindow,
  buckets: readonly TimeBucket[],
  gapThresholdDays = 3,
): MeasurementTrend {
  const validByDay = new Map<DayKey, number>();

  for (const obs of observations) {
    if (!isValidDayKey(obs.day)) continue;
    if (obs.day >= window.endExclusive) continue;
    if (typeof obs.value === 'number' && Number.isFinite(obs.value)) {
      validByDay.set(obs.day, obs.value);
    }
  }

  const allObservedDays = [...validByDay.keys()].sort();
  const rollingHistoryStart = addDays(window.start, -6);

  const combined: NumericPoint[] = [];
  for (const day of allObservedDays) {
    if (day >= rollingHistoryStart && day < window.start) {
      combined.push({ day, value: validByDay.get(day) ?? null });
    }
  }

  const windowDays = enumerateDays(window);
  for (const day of windowDays) {
    combined.push({ day, value: validByDay.get(day) ?? null });
  }

  const rolled = rollingMean(combined, 7, 3);
  const daily = rolled.filter((point) => isDayInWindow(point.day, window));

  const observedValues: number[] = [];
  let latest: number | null = null;
  for (const point of daily) {
    if (point.value !== null) {
      observedValues.push(point.value);
      latest = point.value;
    }
  }

  const observedDays = observedValues.length;
  const baseline = observedDays >= 2 ? mean(observedValues) : null;
  const gaps = detectGaps(allObservedDays, window, gapThresholdDays);

  const unit = buckets[0]?.unit ?? 'day';
  let display: TrendPoint[];

  if (unit === 'day') {
    const byDay = new Map(daily.map((point) => [point.day, point]));
    display = buckets.map(
      (bucket) =>
        byDay.get(bucket.key) ?? {
          day: bucket.key,
          value: null,
          rolling: null,
          sampleCount: 0,
        },
    );
  } else {
    display = buckets.map((bucket) => {
      const inBucket = daily.filter(
        (point) => point.day >= bucket.start && point.day < bucket.endExclusive,
      );
      const values = inBucket.map((point) => point.value);
      const rollingValues = inBucket.map((point) => point.rolling);
      const count = inBucket.reduce((acc, point) => acc + (point.value !== null ? 1 : 0), 0);
      return {
        day: bucket.key,
        value: mean(values),
        rolling: count > 0 ? mean(rollingValues) : null,
        sampleCount: count,
      };
    });
  }

  return {
    daily,
    display,
    baseline,
    latest,
    observedDays,
    gaps,
  };
}

/**
 * Aggregates owner-only daily check-ins across `window` and `buckets`.
 * Preserves valid energy and sleep (including 0 hours) even when a historical
 * mood string is unrecognized.
 */
export function aggregateCheckins(
  rows: readonly CheckinMetric[],
  window: CalendarWindow,
  buckets: readonly TimeBucket[],
): CheckinSummary {
  const byDay = new Map<DayKey, CheckinMetric>();

  for (const row of rows) {
    if (!isValidDayKey(row.day)) continue;
    if (row.day >= window.endExclusive) continue;
    byDay.set(row.day, row);
  }

  const moodPoints: NumericPoint[] = [];
  const energyPoints: NumericPoint[] = [];
  const sleepPoints: NumericPoint[] = [];
  let checkinDays = 0;

  for (const row of byDay.values()) {
    if (isDayInWindow(row.day, window)) {
      checkinDays += 1;
    }

    const mood = moodScore(row.mood);
    if (mood !== null) {
      moodPoints.push({ day: row.day, value: mood });
    }

    if (typeof row.energy === 'number' && Number.isFinite(row.energy) && row.energy >= 1 && row.energy <= 5) {
      energyPoints.push({ day: row.day, value: row.energy });
    }

    if (
      typeof row.sleepHours === 'number' &&
      Number.isFinite(row.sleepHours) &&
      row.sleepHours >= 0 &&
      row.sleepHours <= 24
    ) {
      sleepPoints.push({ day: row.day, value: row.sleepHours });
    }
  }

  return {
    checkinDays,
    mood: buildMeasurementTrend(moodPoints, window, buckets, 3),
    energy: buildMeasurementTrend(energyPoints, window, buckets, 3),
    sleep: buildMeasurementTrend(sleepPoints, window, buckets, 3),
  };
}
