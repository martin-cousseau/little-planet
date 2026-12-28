import {
  instantToDay,
  isDayInWindow,
  isFutureInstant,
  isValidDayKey,
  normalizeTimeZone,
} from './calendar';
import type {
  AnalyticsClock,
  BodyweightMetric,
  CalendarWindow,
  DataSource,
  DayKey,
  FocusSlice,
  GoalMetric,
  SharedGoalMetric,
  SharedTaskMetric,
  TaskMetric,
  TimeBucket,
  Top3Metric,
} from './contracts';
import { calculateStreaks, mean } from './statistics';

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

export const ALL_CLEAR_MIN_COMPLETED = 3;

export interface TaskProductivityBucket {
  key: DayKey;
  soloCount: number;
  sharedCount: number;
  totalCount: number;
  goalLinkedCount: number;
}

export interface TodayFocusMetrics {
  completed: number;
  remaining: number;
  completionPct: number | null;
  isAllClear: boolean;
}

export interface TasksGoalsSummary {
  buckets: readonly TaskProductivityBucket[];
  totalCompleted: number;
  soloCompleted: number;
  sharedTeamworkCount: number;
  goalLinkedCompleted: number;
  goalFocusRatio: number | null;
  completionRate: number | null;
  allClearDays: number;
  goalsAchievedInWindow: number;
  sharedGoalsAchievedInWindow: number;
  activeGoalsCount: number;
  meanActiveGoalProgress: number | null;
  activeMomentumStreakDays: number;
  longestStreakInWindow: number;
  activeDaysInWindow: number;
  today: TodayFocusMetrics;
  activityByDay: ReadonlyMap<DayKey, number>;
}

export interface SharedTasksGoalsSummary {
  sharedTasksCompleted: number;
  sharedGoalsAchieved: number;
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

// --- Real Daily Tasks & Project Goals Multi-Horizon Analytics ---------------

function resolveCompletedDay(
  completedAt: string | null,
  clock: AnalyticsClock,
  tz: string,
): DayKey | null {
  if (!completedAt) return null;
  if (isFutureInstant(completedAt, clock.nowMs)) return null;
  const day = instantToDay(completedAt, tz);
  if (!day || day > clock.today) return null;
  return day;
}

function isVisibleToViewer(
  row: { userId?: string; sharedWithPartner: boolean },
  options: { viewerId?: string; sharedOnly?: boolean },
): boolean {
  if (options.sharedOnly) return row.sharedWithPartner === true;
  if (options.viewerId) {
    return row.userId === options.viewerId || row.sharedWithPartner === true;
  }
  return true;
}

/**
 * Finds the earliest valid non-future local completion day across visible tasks and
 * achieved goals so the `ALL` horizon anchors cleanly to real recorded history.
 */
export function findEarliestProductivityDay(
  tasks: readonly Pick<TaskMetric, 'id' | 'userId' | 'isCompleted' | 'completedAt' | 'sharedWithPartner'>[],
  goals: readonly Pick<GoalMetric, 'id' | 'userId' | 'status' | 'completedAt' | 'sharedWithPartner'>[],
  clock: AnalyticsClock,
  options: { viewerId?: string; sharedOnly?: boolean } = {},
): DayKey | null {
  const tz = normalizeTimeZone(clock.timeZone);
  let earliest: DayKey | null = null;

  const consider = (day: DayKey | null) => {
    if (!day || day > clock.today) return;
    if (earliest === null || day < earliest) earliest = day;
  };

  for (const task of tasks) {
    if (!task.id || !task.isCompleted) continue;
    if (!isVisibleToViewer(task, options)) continue;
    consider(resolveCompletedDay(task.completedAt, clock, tz));
  }

  for (const goal of goals) {
    if (!goal.id || goal.status !== 'done') continue;
    if (!isVisibleToViewer(goal, options)) continue;
    consider(resolveCompletedDay(goal.completedAt, clock, tz));
  }

  return earliest;
}

interface NormalizedTask {
  id: string;
  goalId: string | null;
  scheduledDate: DayKey | null;
  isCompleted: boolean;
  completedDay: DayKey | null;
  hasFutureCompletion: boolean;
  sharedWithPartner: boolean;
}

/**
 * Deterministic All-Clear day rule:
 * A local calendar day `D` inside `window` (`D <= clock.today`) is an All-Clear day iff:
 * 1. At least `ALL_CLEAR_MIN_COMPLETED` (3) visible tasks were completed on local day `D`
 *    (bucketed via `instantToDay(completedAt, clock.timeZone)`), AND
 * 2. Zero visible tasks scheduled for or carried into `D` (`scheduledDate !== null && scheduledDate <= D`)
 *    remained incomplete at the end of `D` — every such task was completed on or before `D`.
 *    Unscheduled goal backlog tasks (`scheduledDate === null`) and future-scheduled tasks
 *    (`scheduledDate > D`) never block All-Clear.
 */
function isTaskRemainingAtEndOfDay(task: NormalizedTask, day: DayKey): boolean {
  if (task.scheduledDate === null || task.scheduledDate > day) return false;
  if (!task.isCompleted) return true;
  if (task.hasFutureCompletion) return true;
  if (task.completedDay !== null) return task.completedDay > day;
  return false;
}

/**
 * Pure, deterministic multi-horizon productivity selector over `daily_tasks` and
 * `project_goals` metric rows across all horizons (`7D`, `30D`, `90D`, `1Y`, `ALL`).
 *
 * - Buckets task completions by local calendar date of `completedAt` in `clock.timeZone`.
 * - Ignores invalid, missing, and future timestamps safely across DST boundaries.
 * - Counts `sharedTeamworkCount` strictly as joint couple teamwork (never a user-vs-user scoreboard).
 * - Enforces defense-in-depth visibility filtering when `viewerId` or `sharedOnly` is provided.
 */
export function aggregateTasksAndGoals(params: {
  tasks: readonly TaskMetric[];
  goals: readonly GoalMetric[];
  window: CalendarWindow;
  buckets: readonly TimeBucket[];
  clock: AnalyticsClock;
  viewerId?: string;
  sharedOnly?: boolean;
}): TasksGoalsSummary {
  const { tasks, goals, window, buckets, clock, viewerId, sharedOnly } = params;
  const tz = normalizeTimeZone(clock.timeZone);
  const visibility = { viewerId, sharedOnly };

  const tasksById = new Map<string, TaskMetric>();
  for (const task of tasks) {
    if (!task.id) continue;
    if (!isVisibleToViewer(task, visibility)) continue;
    tasksById.set(task.id, task);
  }

  const goalsById = new Map<string, GoalMetric>();
  for (const goal of goals) {
    if (!goal.id) continue;
    if (!isVisibleToViewer(goal, visibility)) continue;
    goalsById.set(goal.id, goal);
  }

  const normalizedTasks: NormalizedTask[] = [];
  const allCompletedDays: DayKey[] = [];
  const windowCompletedTasks: Array<{
    day: DayKey;
    sharedWithPartner: boolean;
    goalLinked: boolean;
  }> = [];
  const activityByDay = new Map<DayKey, number>();

  let totalCompleted = 0;
  let soloCompleted = 0;
  let sharedTeamworkCount = 0;
  let goalLinkedCompleted = 0;
  let incompleteScheduledInWindow = 0;
  let todayCompleted = 0;
  let todayRemaining = 0;

  for (const task of tasksById.values()) {
    const scheduledDate = isValidDayKey(task.scheduledDate) ? task.scheduledDate : null;
    const hasFutureCompletion =
      task.isCompleted && task.completedAt !== null && isFutureInstant(task.completedAt, clock.nowMs);
    const completedDay = task.isCompleted ? resolveCompletedDay(task.completedAt, clock, tz) : null;

    const normalized: NormalizedTask = {
      id: task.id,
      goalId: task.goalId,
      scheduledDate,
      isCompleted: task.isCompleted,
      completedDay,
      hasFutureCompletion,
      sharedWithPartner: Boolean(task.sharedWithPartner),
    };
    normalizedTasks.push(normalized);

    if (completedDay !== null) {
      allCompletedDays.push(completedDay);
      if (completedDay === clock.today) {
        todayCompleted += 1;
      }
      if (isDayInWindow(completedDay, window)) {
        totalCompleted += 1;
        if (normalized.sharedWithPartner) sharedTeamworkCount += 1;
        else soloCompleted += 1;
        if (normalized.goalId !== null) goalLinkedCompleted += 1;

        activityByDay.set(completedDay, (activityByDay.get(completedDay) ?? 0) + 1);
        windowCompletedTasks.push({
          day: completedDay,
          sharedWithPartner: normalized.sharedWithPartner,
          goalLinked: normalized.goalId !== null,
        });
      }
    }

    if (
      scheduledDate !== null &&
      scheduledDate <= clock.today &&
      (!normalized.isCompleted || normalized.hasFutureCompletion)
    ) {
      todayRemaining += 1;
    }

    if (scheduledDate !== null && isDayInWindow(scheduledDate, window)) {
      const completedByWindowEnd =
        normalized.isCompleted &&
        !normalized.hasFutureCompletion &&
        (completedDay === null || completedDay < window.endExclusive);
      if (!completedByWindowEnd) {
        incompleteScheduledInWindow += 1;
      }
    }
  }

  // Evaluate All-Clear days across candidate days inside `window` with >= 3 completions.
  const scheduledTasks = normalizedTasks.filter((task) => task.scheduledDate !== null);
  let allClearDays = 0;
  for (const [day, completedCount] of activityByDay.entries()) {
    if (completedCount < ALL_CLEAR_MIN_COMPLETED || day > clock.today) continue;
    let hasRemaining = false;
    for (const task of scheduledTasks) {
      if (isTaskRemainingAtEndOfDay(task, day)) {
        hasRemaining = true;
        break;
      }
    }
    if (!hasRemaining) {
      allClearDays += 1;
    }
  }

  const taskBuckets: TaskProductivityBucket[] = buckets.map((bucket) => {
    let soloCount = 0;
    let sharedCount = 0;
    let goalLinkedCount = 0;

    for (const item of windowCompletedTasks) {
      if (item.day >= bucket.start && item.day < bucket.endExclusive) {
        if (item.sharedWithPartner) sharedCount += 1;
        else soloCount += 1;
        if (item.goalLinked) goalLinkedCount += 1;
      }
    }

    return {
      key: bucket.key,
      soloCount,
      sharedCount,
      totalCount: soloCount + sharedCount,
      goalLinkedCount,
    };
  });

  // Goal achievements inside window & current mean progress across active goals.
  let goalsAchievedInWindow = 0;
  let sharedGoalsAchievedInWindow = 0;
  const activeProgressValues: number[] = [];

  for (const goal of goalsById.values()) {
    if (goal.status === 'active') {
      if (Number.isFinite(goal.progressPct) && goal.progressPct >= 0 && goal.progressPct <= 100) {
        activeProgressValues.push(goal.progressPct);
      }
    } else if (goal.status === 'done') {
      const doneDay = resolveCompletedDay(goal.completedAt, clock, tz);
      if (doneDay !== null && isDayInWindow(doneDay, window)) {
        goalsAchievedInWindow += 1;
        if (goal.sharedWithPartner) {
          sharedGoalsAchievedInWindow += 1;
        }
      }
    }
  }

  const streaks = calculateStreaks(allCompletedDays, window, clock.today);
  const completionDenominator = totalCompleted + incompleteScheduledInWindow;
  const todayTotal = todayCompleted + todayRemaining;

  return {
    buckets: taskBuckets,
    totalCompleted,
    soloCompleted,
    sharedTeamworkCount,
    goalLinkedCompleted,
    goalFocusRatio: totalCompleted > 0 ? (goalLinkedCompleted / totalCompleted) * 100 : null,
    completionRate:
      completionDenominator > 0 ? (totalCompleted / completionDenominator) * 100 : null,
    allClearDays,
    goalsAchievedInWindow,
    sharedGoalsAchievedInWindow,
    activeGoalsCount: activeProgressValues.length,
    meanActiveGoalProgress: mean(activeProgressValues),
    activeMomentumStreakDays: streaks.current,
    longestStreakInWindow: streaks.longest,
    activeDaysInWindow: streaks.activeDays,
    today: {
      completed: todayCompleted,
      remaining: todayRemaining,
      completionPct: todayTotal > 0 ? (todayCompleted / todayTotal) * 100 : null,
      isAllClear: todayCompleted >= ALL_CLEAR_MIN_COMPLETED && todayRemaining === 0,
    },
    activityByDay,
  };
}

/**
 * Strictly shared-only selector for the Weekly Room Digest.
 * Filters exclusively to `sharedWithPartner === true` rows before computing anything
 * so private/solo tasks and goals can never leak into shared room metrics.
 */
export function aggregateSharedRoomProductivity(
  tasks: readonly Pick<SharedTaskMetric, 'id' | 'isCompleted' | 'completedAt' | 'sharedWithPartner'>[],
  goals: readonly Pick<SharedGoalMetric, 'id' | 'status' | 'completedAt' | 'sharedWithPartner'>[],
  window: CalendarWindow,
  clock: AnalyticsClock,
): SharedTasksGoalsSummary {
  const tz = normalizeTimeZone(clock.timeZone);

  const sharedTasksById = new Map<
    string,
    Pick<SharedTaskMetric, 'id' | 'isCompleted' | 'completedAt' | 'sharedWithPartner'>
  >();
  for (const task of tasks) {
    if (!task.id || task.sharedWithPartner !== true) continue;
    sharedTasksById.set(task.id, task);
  }

  let sharedTasksCompleted = 0;
  for (const task of sharedTasksById.values()) {
    if (!task.isCompleted) continue;
    const completedDay = resolveCompletedDay(task.completedAt, clock, tz);
    if (completedDay !== null && isDayInWindow(completedDay, window)) {
      sharedTasksCompleted += 1;
    }
  }

  const sharedGoalsById = new Map<
    string,
    Pick<SharedGoalMetric, 'id' | 'status' | 'completedAt' | 'sharedWithPartner'>
  >();
  for (const goal of goals) {
    if (!goal.id || goal.sharedWithPartner !== true) continue;
    sharedGoalsById.set(goal.id, goal);
  }

  let sharedGoalsAchieved = 0;
  for (const goal of sharedGoalsById.values()) {
    if (goal.status !== 'done') continue;
    const completedDay = resolveCompletedDay(goal.completedAt, clock, tz);
    if (completedDay !== null && isDayInWindow(completedDay, window)) {
      sharedGoalsAchieved += 1;
    }
  }

  return {
    sharedTasksCompleted,
    sharedGoalsAchieved,
  };
}
