import { normalizeExerciseName } from '@/features/gym/prefill';
import {
  calculateWorkoutVolume,
  countCompletedSets,
  estimateOneRepMax,
} from '@/features/gym/rewards';
import {
  addDays,
  buildBuckets,
  daysBetween,
  instantToDay,
  isDayInWindow,
  isFutureInstant,
  startOfWeek,
} from './calendar';
import { buildMeasurementTrend, type MeasurementTrend } from './checkins';
import type {
  AnalyticsClock,
  BodyweightMetric,
  CalendarWindow,
  DayKey,
  SetMetric,
  TimeBucket,
  WorkoutMetric,
} from './contracts';
import { aggregateMuscleGroups, type MuscleGroup } from './muscleGroups';
import { detectGaps, rollingWeeklyCountMean, type GapRange } from './statistics';

export const DEFAULT_WEEKLY_GYM_REFERENCE = 4;
export const DAYS_PER_AVERAGE_MONTH = 365.2425 / 12;

export function equivalentMonthlyReference(weeklyReference: number): number {
  return (weeklyReference * DAYS_PER_AVERAGE_MONTH) / 7;
}

export interface TrainingSession {
  workout: WorkoutMetric;
  day: DayKey;
  sets: readonly SetMetric[];
}

export interface LiftPoint {
  workoutId: string;
  day: DayKey;
  finishedAt: string;
  e1rmKg: number;
  topWeightKg: number;
  topReps: number;
  weightPr: boolean;
  e1rmPr: boolean;
}

export interface LiftSeries {
  key: string;
  label: string;
  points: readonly LiftPoint[];
  bestE1rmKg: number | null;
  bestWeightKg: number | null;
  prCount: number;
}

export interface SessionVolume {
  key: string;
  label: string;
  completedSets: number;
  volumeKg: number;
}

export interface GymBucket {
  key: DayKey;
  sessions: number;
  completedSets: number;
  volumeKg: number;
  durationSeconds: number;
  bySession: readonly SessionVolume[];
  rollingSessions: number | null;
}

export interface GymSummary {
  totalSessions: number;
  sessionsPerWeek: number;
  sessionsPerMonth: number;
  totalDurationSeconds: number;
  completedSets: number;
  totalVolumeKg: number;
  buckets: readonly GymBucket[];
  weeklyBuckets: readonly GymBucket[];
  weeklyTimeBuckets: readonly TimeBucket[];
  monthlyBuckets: readonly GymBucket[];
  monthlyTimeBuckets: readonly TimeBucket[];
  sessionBreakdown: readonly SessionVolume[];
  muscleGroups: ReadonlyMap<MuscleGroup, number>;
  lifts: readonly LiftSeries[];
  activityByDay: ReadonlyMap<DayKey, number>;
  gaps: readonly GapRange[];
}

const PR_MARGIN = 1e-6;

/**
 * Joins authorized workouts with their completed sets, bucketing every set by
 * its parent workout's local completion day and dropping orphan, malformed or future rows.
 */
export function joinWorkoutSets(
  workouts: readonly WorkoutMetric[],
  sets: readonly SetMetric[],
  clock: AnalyticsClock,
): TrainingSession[] {
  const validWorkouts = new Map<string, { workout: WorkoutMetric; day: DayKey; finishedMs: number }>();

  for (const workout of workouts) {
    if (!workout.id) continue;
    if (isFutureInstant(workout.finishedAt, clock.nowMs)) continue;
    const day = instantToDay(workout.finishedAt, clock.timeZone);
    if (!day || day > clock.today) continue;
    const finishedMs = Date.parse(workout.finishedAt);
    if (!Number.isFinite(finishedMs)) continue;
    if (!Number.isFinite(workout.durationSeconds) || workout.durationSeconds < 0) continue;
    if (!Number.isFinite(workout.totalVolumeKg) || workout.totalVolumeKg < 0) continue;
    validWorkouts.set(workout.id, { workout, day, finishedMs });
  }

  const setsById = new Map<string, SetMetric>();
  for (const set of sets) {
    if (!set.id || !set.completed) continue;
    if (!validWorkouts.has(set.workoutId)) continue;
    if (!Number.isFinite(set.weightKg) || set.weightKg < 0) continue;
    if (!Number.isFinite(set.reps) || set.reps < 0) continue;
    setsById.set(set.id, set);
  }

  const setsByWorkout = new Map<string, SetMetric[]>();
  for (const set of setsById.values()) {
    const list = setsByWorkout.get(set.workoutId);
    if (list) list.push(set);
    else setsByWorkout.set(set.workoutId, [set]);
  }

  const sessions: { session: TrainingSession; finishedMs: number }[] = [];
  for (const { workout, day, finishedMs } of validWorkouts.values()) {
    const workoutSets = (setsByWorkout.get(workout.id) ?? []).sort(
      (a, b) => a.setIndex - b.setIndex || a.id.localeCompare(b.id),
    );
    sessions.push({
      session: { workout, day, sets: workoutSets },
      finishedMs,
    });
  }

  sessions.sort(
    (a, b) =>
      a.finishedMs - b.finishedMs || a.session.workout.id.localeCompare(b.session.workout.id),
  );

  return sessions.map((entry) => entry.session);
}

/**
 * Builds full-history lift progression and personal record series across all sessions.
 * Matches `estimateOneRepMax()` and `detectPersonalRecords()` semantics in O(n log n).
 * Sorted with most recently performed eligible exercise first.
 */
export function buildLiftSeries(sessions: readonly TrainingSession[]): LiftSeries[] {
  const ordered = [...sessions].sort(
    (a, b) =>
      Date.parse(a.workout.finishedAt) - Date.parse(b.workout.finishedAt) ||
      a.workout.id.localeCompare(b.workout.id),
  );

  interface Accumulator {
    key: string;
    label: string;
    bestWeightKg: number | null;
    bestE1rmKg: number | null;
    prCount: number;
    lastPerformedMs: number;
    points: LiftPoint[];
  }

  const map = new Map<string, Accumulator>();

  for (const session of ordered) {
    const byExercise = new Map<string, { label: string; sets: SetMetric[] }>();
    for (const set of session.sets) {
      if (!set.completed || set.weightKg <= 0 || set.reps <= 0) continue;
      const key = normalizeExerciseName(set.exerciseName);
      if (!key) continue;
      const existing = byExercise.get(key);
      if (existing) {
        existing.sets.push(set);
      } else {
        byExercise.set(key, { label: set.exerciseName.trim() || key, sets: [set] });
      }
    }

    const finishedMs = Date.parse(session.workout.finishedAt);

    for (const [key, { label, sets: exerciseSets }] of byExercise) {
      let maxE1rm = 0;
      for (const set of exerciseSets) {
        const est = estimateOneRepMax(set.weightKg, set.reps);
        if (est > maxE1rm) maxE1rm = est;
      }
      if (maxE1rm <= 0) continue;

      const sortedForTop = [...exerciseSets].sort(
        (a, b) =>
          b.weightKg - a.weightKg ||
          b.reps - a.reps ||
          a.setIndex - b.setIndex ||
          a.id.localeCompare(b.id),
      );
      const top = sortedForTop[0]!;

      let acc = map.get(key);
      if (!acc) {
        acc = {
          key,
          label,
          bestWeightKg: null,
          bestE1rmKg: null,
          prCount: 0,
          lastPerformedMs: finishedMs,
          points: [],
        };
        map.set(key, acc);
      }

      acc.label = label;
      acc.lastPerformedMs = Math.max(acc.lastPerformedMs, finishedMs);

      let weightPr = false;
      let e1rmPr = false;

      if (acc.bestWeightKg === null || acc.bestE1rmKg === null) {
        acc.bestWeightKg = top.weightKg;
        acc.bestE1rmKg = maxE1rm;
      } else {
        weightPr = top.weightKg > acc.bestWeightKg + PR_MARGIN;
        e1rmPr = maxE1rm > acc.bestE1rmKg + PR_MARGIN;
        if (weightPr) acc.bestWeightKg = top.weightKg;
        if (e1rmPr) acc.bestE1rmKg = maxE1rm;
      }

      if (weightPr || e1rmPr) {
        acc.prCount += 1;
      }

      acc.points.push({
        workoutId: session.workout.id,
        day: session.day,
        finishedAt: session.workout.finishedAt,
        e1rmKg: maxE1rm,
        topWeightKg: top.weightKg,
        topReps: top.reps,
        weightPr,
        e1rmPr,
      });
    }
  }

  return [...map.values()]
    .sort((a, b) => b.lastPerformedMs - a.lastPerformedMs || a.key.localeCompare(b.key))
    .map((acc) => ({
      key: acc.key,
      label: acc.label,
      points: acc.points,
      bestE1rmKg: acc.bestE1rmKg,
      bestWeightKg: acc.bestWeightKg,
      prCount: acc.prCount,
    }));
}

/** Filters precomputed lift series to `window`, preserving full-history PR flags. */
export function filterLiftSeriesToWindow(
  allSeries: readonly LiftSeries[],
  window: CalendarWindow,
): LiftSeries[] {
  const result: LiftSeries[] = [];
  for (const series of allSeries) {
    const visible = series.points.filter((point) => isDayInWindow(point.day, window));
    if (visible.length === 0) continue;

    let bestE1rmKg = 0;
    let bestWeightKg = 0;
    let prCount = 0;
    for (const point of visible) {
      if (point.e1rmKg > bestE1rmKg) bestE1rmKg = point.e1rmKg;
      if (point.topWeightKg > bestWeightKg) bestWeightKg = point.topWeightKg;
      if (point.weightPr || point.e1rmPr) prCount += 1;
    }

    result.push({
      key: series.key,
      label: series.label,
      points: visible,
      bestE1rmKg,
      bestWeightKg,
      prCount,
    });
  }
  return result;
}

function sessionGroupIdentity(workout: WorkoutMetric): { key: string; label: string } {
  const label = workout.sessionName.trim() || 'Workout';
  if (workout.sessionId) {
    return { key: workout.sessionId, label };
  }
  const normalized = normalizeExerciseName(label) || 'unnamed';
  return {
    key: `archived:${workout.programId ?? 'none'}:${normalized}`,
    label,
  };
}

function aggregateSessionVolumes(sessions: readonly TrainingSession[]): SessionVolume[] {
  const grouped = new Map<string, SessionVolume>();

  for (const session of sessions) {
    const { key, label } = sessionGroupIdentity(session.workout);
    const setsCount = countCompletedSets([{ sets: session.sets }]);
    const setVolume = calculateWorkoutVolume([{ sets: session.sets }]);
    const existing = grouped.get(key);
    if (existing) {
      existing.label = label;
      existing.completedSets += setsCount;
      existing.volumeKg = Math.round((existing.volumeKg + setVolume) * 100) / 100;
    } else {
      grouped.set(key, {
        key,
        label,
        completedSets: setsCount,
        volumeKg: setVolume,
      });
    }
  }

  return [...grouped.values()].sort(
    (a, b) =>
      b.completedSets - a.completedSets ||
      b.volumeKg - a.volumeKg ||
      a.label.localeCompare(b.label),
  );
}

function buildCompleteWeeklyHistory(
  sessions: readonly TrainingSession[],
  windowEndExclusive: DayKey,
): { key: DayKey; count: number }[] {
  if (sessions.length === 0) return [];
  const counts = new Map<DayKey, number>();
  let earliestDay: DayKey | null = null;

  for (const session of sessions) {
    if (session.day >= windowEndExclusive) continue;
    const wk = startOfWeek(session.day);
    counts.set(wk, (counts.get(wk) ?? 0) + 1);
    if (earliestDay === null || session.day < earliestDay) earliestDay = session.day;
  }

  if (!earliestDay) return [];
  const firstWeek = startOfWeek(earliestDay);
  const result: { key: DayKey; count: number }[] = [];
  let cursor = firstWeek;
  while (addDays(cursor, 7) <= windowEndExclusive) {
    result.push({ key: cursor, count: counts.get(cursor) ?? 0 });
    cursor = addDays(cursor, 7);
  }
  return result;
}

function buildGymBuckets(
  allSessions: readonly TrainingSession[],
  windowSessions: readonly TrainingSession[],
  buckets: readonly TimeBucket[],
  windowEndExclusive: DayKey,
): GymBucket[] {
  const unit = buckets[0]?.unit ?? 'day';
  const weeklyRolling =
    unit === 'week'
      ? rollingWeeklyCountMean(buildCompleteWeeklyHistory(allSessions, windowEndExclusive), buckets, 4)
      : null;

  const validHistoryDays = allSessions
    .filter((s) => s.day < windowEndExclusive)
    .map((s) => s.day)
    .sort();
  const earliestDay = validHistoryDays[0] ?? null;

  return buckets.map((bucket, index) => {
    const inBucket = windowSessions.filter(
      (session) => session.day >= bucket.start && session.day < bucket.endExclusive,
    );

    let totalDuration = 0;
    let totalVolume = 0;
    let completedSets = 0;
    for (const session of inBucket) {
      totalDuration += session.workout.durationSeconds;
      totalVolume += session.workout.totalVolumeKg;
      completedSets += countCompletedSets([{ sets: session.sets }]);
    }

    let rollingSessions: number | null = null;
    if (unit === 'week' && weeklyRolling) {
      rollingSessions = weeklyRolling[index] ?? null;
    } else if (unit === 'month' && !bucket.partial && earliestDay !== null) {
      // Trailing 28-day session count converted to equivalent average-month units.
      const monthEndInclusive = addDays(bucket.endExclusive, -1);
      const paceStart = addDays(monthEndInclusive, -27);
      if (paceStart >= earliestDay) {
        let count28 = 0;
        for (const session of allSessions) {
          if (session.day >= paceStart && session.day < bucket.endExclusive) {
            count28 += 1;
          }
        }
        rollingSessions = (count28 / 28) * DAYS_PER_AVERAGE_MONTH;
      }
    }

    return {
      key: bucket.key,
      sessions: inBucket.length,
      completedSets,
      volumeKg: Math.round(totalVolume * 100) / 100,
      durationSeconds: totalDuration,
      bySession: aggregateSessionVolumes(inBucket),
      rollingSessions,
    };
  });
}

/**
 * Aggregates owner-only detailed gym tracker history across `window` and `buckets`.
 * Pass precomputed `allLiftSeries` to avoid rebuilding historical PRs on horizon switches.
 */
export function aggregateGym(
  sessions: readonly TrainingSession[],
  window: CalendarWindow,
  buckets: readonly TimeBucket[],
  allLiftSeries?: readonly LiftSeries[],
): GymSummary {
  const eligible = sessions.filter((session) => session.day < window.endExclusive);
  const windowSessions = eligible.filter((session) => isDayInWindow(session.day, window));

  let totalDurationSeconds = 0;
  let totalVolumeKg = 0;
  let completedSets = 0;
  const activityByDay = new Map<DayKey, number>();
  const windowSets: SetMetric[] = [];

  for (const session of windowSessions) {
    totalDurationSeconds += session.workout.durationSeconds;
    totalVolumeKg += session.workout.totalVolumeKg;
    completedSets += countCompletedSets([{ sets: session.sets }]);
    activityByDay.set(session.day, (activityByDay.get(session.day) ?? 0) + 1);
    for (const set of session.sets) {
      if (set.completed) windowSets.push(set);
    }
  }

  const spanDays = Math.max(1, daysBetween(window.start, window.endExclusive));
  const totalSessions = windowSessions.length;
  const sessionsPerWeek = (totalSessions / spanDays) * 7;
  const sessionsPerMonth = (totalSessions / spanDays) * DAYS_PER_AVERAGE_MONTH;

  const weeklyTimeBuckets = buildBuckets(window, 'week');
  const monthlyTimeBuckets = buildBuckets(window, 'month');

  const computedBuckets = buildGymBuckets(eligible, windowSessions, buckets, window.endExclusive);
  const weeklyBuckets =
    buckets[0]?.unit === 'week'
      ? computedBuckets
      : buildGymBuckets(eligible, windowSessions, weeklyTimeBuckets, window.endExclusive);
  const monthlyBuckets =
    buckets[0]?.unit === 'month'
      ? computedBuckets
      : buildGymBuckets(eligible, windowSessions, monthlyTimeBuckets, window.endExclusive);

  const liftIndex = allLiftSeries ?? buildLiftSeries(eligible);

  return {
    totalSessions,
    sessionsPerWeek,
    sessionsPerMonth,
    totalDurationSeconds,
    completedSets,
    totalVolumeKg: Math.round(totalVolumeKg * 100) / 100,
    buckets: computedBuckets,
    weeklyBuckets,
    weeklyTimeBuckets,
    monthlyBuckets,
    monthlyTimeBuckets,
    sessionBreakdown: aggregateSessionVolumes(windowSessions),
    muscleGroups: aggregateMuscleGroups(windowSets),
    lifts: filterLiftSeriesToWindow(liftIndex, window),
    activityByDay,
    gaps: detectGaps(
      eligible.map((s) => s.day),
      window,
      7,
    ),
  };
}

/**
 * Future-ready bodyweight trend aggregator using the shared measurement contract.
 * Production adapter returns `{ status: 'not-tracked' }` until weigh-in logging exists.
 */
export function aggregateBodyweight(
  rows: readonly BodyweightMetric[],
  window: CalendarWindow,
  buckets: readonly TimeBucket[],
): MeasurementTrend {
  const points = rows
    .filter((row) => typeof row.weightKg === 'number' && Number.isFinite(row.weightKg) && row.weightKg > 0)
    .map((row) => ({ day: row.day, value: row.weightKg }));

  return buildMeasurementTrend(points, window, buckets, 3);
}
