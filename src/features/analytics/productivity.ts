import { isValidDayKey } from './calendar';
import type {
  BodyweightMetric,
  DataSource,
  DayKey,
  FocusSlice,
  TimeBucket,
  Top3Metric,
} from './contracts';

export interface FocusGoalSegment {
  goalId: string | null;
  label: string;
  seconds: number;
}

export interface FocusBucket {
  key: DayKey;
  totalSeconds: number;
  byGoal: readonly FocusGoalSegment[];
}

export interface Top3Bucket {
  key: DayKey;
  planned: number;
  completed: number;
  hitRate: number | null;
}

export const OTHER_GOAL_ID = '__other__';
const MAX_DISTINCT_GOALS = 4;

/** Production adapters return `not-tracked` without issuing any network requests. */
export function getBodyweightSource(): DataSource<readonly BodyweightMetric[]> {
  return { status: 'not-tracked' };
}

export function getFocusSource(): DataSource<readonly FocusSlice[]> {
  return { status: 'not-tracked' };
}

export function getTop3Source(): DataSource<readonly Top3Metric[]> {
  return { status: 'not-tracked' };
}

/** Converts focus duration in seconds to decimal hours. */
export function focusSecondsToHours(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return seconds / 3600;
}

/**
 * Computes weighted Top-3 completion percentage `100 * completed / planned`.
 * Returns `null` when `planned <= 0` or inputs are invalid.
 */
export function calculateHitRate(completed: number, planned: number): number | null {
  if (!Number.isFinite(completed) || !Number.isFinite(planned)) return null;
  if (planned <= 0 || completed < 0 || completed > planned) return null;
  return (100 * completed) / planned;
}

/** Validates a single day's Top-3 record: `0 <= completed <= planned <= 3`. */
export function isValidTop3Metric(row: Top3Metric): boolean {
  if (!isValidDayKey(row.day)) return false;
  if (!Number.isInteger(row.planned) || !Number.isInteger(row.completed)) return false;
  return row.completed >= 0 && row.planned >= 0 && row.planned <= 3 && row.completed <= row.planned;
}

/**
 * Aggregates day-sliced focus durations into `buckets`.
 * Preserves the four largest assigned goals as distinct segments, folds remaining
 * assigned goals into `Other`, and keeps unassigned (`goalId === null`) distinct.
 */
export function aggregateFocus(
  rows: readonly FocusSlice[],
  buckets: readonly TimeBucket[],
): FocusBucket[] {
  if (buckets.length === 0) return [];

  const assignedTotals = new Map<string, { label: string; seconds: number }>();
  const validRows: FocusSlice[] = [];

  const firstStart = buckets[0]!.start;
  const lastEnd = buckets[buckets.length - 1]!.endExclusive;

  for (const row of rows) {
    if (!isValidDayKey(row.day)) continue;
    if (row.day < firstStart || row.day >= lastEnd) continue;
    if (!Number.isFinite(row.seconds) || row.seconds <= 0) continue;
    validRows.push(row);

    if (row.goalId !== null) {
      const label = row.goalLabel.trim() || 'Goal';
      const prev = assignedTotals.get(row.goalId);
      if (prev) {
        prev.seconds += row.seconds;
        prev.label = label;
      } else {
        assignedTotals.set(row.goalId, { label, seconds: row.seconds });
      }
    }
  }

  const rankedGoals = [...assignedTotals.entries()].sort(
    (a, b) =>
      b[1].seconds - a[1].seconds ||
      a[1].label.localeCompare(b[1].label) ||
      a[0].localeCompare(b[0]),
  );

  const topGoals = rankedGoals.slice(0, MAX_DISTINCT_GOALS);
  const topGoalSet = new Set(topGoals.map(([id]) => id));
  const topGoalLabels = new Map(topGoals.map(([id, info]) => [id, info.label]));

  return buckets.map((bucket) => {
    const perGoal = new Map<string, number>();
    let otherSeconds = 0;
    let unassignedSeconds = 0;
    let totalSeconds = 0;

    for (const row of validRows) {
      if (row.day < bucket.start || row.day >= bucket.endExclusive) continue;
      totalSeconds += row.seconds;

      if (row.goalId === null) {
        unassignedSeconds += row.seconds;
      } else if (topGoalSet.has(row.goalId)) {
        perGoal.set(row.goalId, (perGoal.get(row.goalId) ?? 0) + row.seconds);
      } else {
        otherSeconds += row.seconds;
      }
    }

    const byGoal: FocusGoalSegment[] = [];
    for (const [goalId] of topGoals) {
      const seconds = perGoal.get(goalId) ?? 0;
      if (seconds > 0) {
        byGoal.push({
          goalId,
          label: topGoalLabels.get(goalId) ?? 'Goal',
          seconds,
        });
      }
    }
    if (otherSeconds > 0) {
      byGoal.push({ goalId: OTHER_GOAL_ID, label: 'Other', seconds: otherSeconds });
    }
    if (unassignedSeconds > 0) {
      byGoal.push({ goalId: null, label: 'Unassigned', seconds: unassignedSeconds });
    }

    return {
      key: bucket.key,
      totalSeconds,
      byGoal,
    };
  });
}

/**
 * Aggregates validated daily Top-3 completion counts into `buckets` using weighted totals.
 * Rejects rows violating `0 <= completed <= planned <= 3`.
 */
export function aggregateTop3(
  rows: readonly Top3Metric[],
  buckets: readonly TimeBucket[],
): Top3Bucket[] {
  if (buckets.length === 0) return [];

  const validByDay = new Map<DayKey, Top3Metric>();
  for (const row of rows) {
    if (!isValidTop3Metric(row)) continue;
    validByDay.set(row.day, row);
  }

  return buckets.map((bucket) => {
    let planned = 0;
    let completed = 0;
    for (const row of validByDay.values()) {
      if (row.day >= bucket.start && row.day < bucket.endExclusive) {
        planned += row.planned;
        completed += row.completed;
      }
    }
    return {
      key: bucket.key,
      planned,
      completed,
      hitRate: calculateHitRate(completed, planned),
    };
  });
}
