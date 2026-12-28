import { deviceTimeZone, localDateInTimeZone } from '@/lib/localDate';
import type { DailyTask, GoalStatus, ProjectGoal } from '@/lib/supabase/client';

export const TASK_TITLE_MAX_LENGTH = 160;
export const GOAL_TITLE_MAX_LENGTH = 120;
export const GOAL_CATEGORY_MAX_LENGTH = 40;
export const EMOJI_MAX_LENGTH = 8;

export const TASK_COMPLETED_COIN_REWARD = 3;
export const TASK_COMPLETED_DAILY_CAP = 10;
export const DAILY_TASKS_CLEAR_COIN_REWARD = 10;
export const DAILY_TASKS_CLEAR_MIN_COMPLETED = 3;
export const GOAL_COMPLETED_COIN_REWARD = 20;
export const GOAL_COMPLETED_DAILY_CAP = 3;
export const GOAL_COMPLETED_MIN_TASKS = 3;
export const GOAL_COMPLETED_MIN_AGE_MS = 24 * 60 * 60 * 1000;

export const STREAK_WINDOW_MS = 8000;
export const STREAK_PITCH_LADDER = [
  1.0,
  1.059,
  1.122,
  1.189,
  1.26,
  1.335,
  1.414,
  1.498,
] as const;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Formats `date` as `YYYY-MM-DD` in `timeZone` (defaults to the device's local timezone). */
export function formatLocalDate(date: Date = new Date(), timeZone?: string): string {
  return localDateInTimeZone(timeZone ?? deviceTimeZone(), date);
}

/** Pure calendar-day arithmetic on a `YYYY-MM-DD` string without DST drift. */
export function addDaysToIsoDate(isoDate: string, days: number): string {
  const match = ISO_DATE_RE.exec(isoDate.trim());
  if (!match) {
    throw new Error(`Invalid ISO date "${isoDate}"`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day + Math.trunc(days)));
  return utc.toISOString().slice(0, 10);
}

/** Returns true when an ISO timestamp falls on `localDate` (`YYYY-MM-DD`) in `timeZone`. */
export function isIsoTimestampOnLocalDate(
  isoTimestamp: string | null | undefined,
  localDate: string,
  timeZone?: string,
): boolean {
  if (!isoTimestamp) return false;
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) return false;
  return formatLocalDate(parsed, timeZone) === localDate;
}

/** Incomplete task scheduled strictly before `localToday` (gentle zero-cron carryover). */
export function isCarryoverTask(
  task: Pick<DailyTask, 'is_completed' | 'scheduled_date'>,
  localToday: string,
): boolean {
  return !task.is_completed && task.scheduled_date !== null && task.scheduled_date < localToday;
}

/**
 * Actionable Today task: incomplete AND scheduled on or before `localToday`.
 * Excludes future tasks (`> localToday`), unscheduled goal backlog (`null`), and completed tasks.
 */
export function isTodayIncompleteTask(
  task: Pick<DailyTask, 'is_completed' | 'scheduled_date'>,
  localToday: string,
): boolean {
  return !task.is_completed && task.scheduled_date !== null && task.scheduled_date <= localToday;
}

/** Completed task that was finished on `localToday` (for Today's collapsible completed section). */
export function isTodayCompletedTask(
  task: Pick<DailyTask, 'is_completed' | 'completed_at' | 'scheduled_date'>,
  localToday: string,
  timeZone?: string,
): boolean {
  if (!task.is_completed) return false;
  if (task.completed_at) {
    return isIsoTimestampOnLocalDate(task.completed_at, localToday, timeZone);
  }
  return task.scheduled_date === localToday;
}

function compareTasksForOrder(a: DailyTask, b: DailyTask): number {
  return (
    a.sort_order - b.sort_order ||
    (a.scheduled_date ?? '9999-99-99').localeCompare(b.scheduled_date ?? '9999-99-99') ||
    a.created_at.localeCompare(b.created_at) ||
    a.id.localeCompare(b.id)
  );
}

/** Selects Today's incomplete tasks (`scheduled_date <= localToday`), deterministically sorted. */
export function selectTodayIncompleteTasks(
  tasks: readonly DailyTask[],
  localToday: string,
): DailyTask[] {
  return tasks
    .filter((task) => isTodayIncompleteTask(task, localToday))
    .sort(compareTasksForOrder);
}

/** Selects incomplete tasks carried over from prior days (`scheduled_date < localToday`). */
export function selectCarryoverTasks(
  tasks: readonly DailyTask[],
  localToday: string,
): DailyTask[] {
  return tasks
    .filter((task) => isCarryoverTask(task, localToday))
    .sort(compareTasksForOrder);
}

/** Selects tasks completed today, newest completion first. */
export function selectTodayCompletedTasks(
  tasks: readonly DailyTask[],
  localToday: string,
  timeZone?: string,
): DailyTask[] {
  return tasks
    .filter((task) => isTodayCompletedTask(task, localToday, timeZone))
    .sort(
      (a, b) =>
        (b.completed_at ?? b.updated_at).localeCompare(a.completed_at ?? a.updated_at) ||
        a.id.localeCompare(b.id),
    );
}

/** Selects tasks belonging to one goal, incomplete first then by `sort_order`. */
export function selectGoalTasks(tasks: readonly DailyTask[], goalId: string): DailyTask[] {
  return tasks
    .filter((task) => task.goal_id === goalId)
    .sort((a, b) => Number(a.is_completed) - Number(b.is_completed) || compareTasksForOrder(a, b));
}

/** Selects standalone tasks (`goal_id === null`), incomplete first then by `sort_order`. */
export function selectStandaloneTasks(tasks: readonly DailyTask[]): DailyTask[] {
  return tasks
    .filter((task) => task.goal_id === null)
    .sort((a, b) => Number(a.is_completed) - Number(b.is_completed) || compareTasksForOrder(a, b));
}

/** Strict Today-only HUD badge count (`is_completed === false && scheduled_date <= localToday`). */
export function getTodayIncompleteCount(tasks: readonly DailyTask[], localToday: string): number {
  let count = 0;
  for (const task of tasks) {
    if (isTodayIncompleteTask(task, localToday)) count += 1;
  }
  return count;
}

/** Formats Today's incomplete count for the HUD badge: `0` -> null (hidden), `1–9` -> `"1".."9"`, `10+` -> `"9+"`. */
export function formatTodayBadge(count: number): string | null {
  if (!Number.isFinite(count) || count <= 0) return null;
  const whole = Math.floor(count);
  if (whole <= 0) return null;
  return whole > 9 ? '9+' : String(whole);
}

export type TodayBadgeStateKind = 'fresh' | 'all_clear' | 'active' | 'overflow';

export interface TodayBadgeState {
  kind: TodayBadgeStateKind;
  count: number;
  label: string | null;
}

/** Computes the 4-state HUD badge model (fresh, all_clear, active 1..9, overflow 9+). */
export function getTodayBadgeState(
  incompleteCount: number,
  completedTodayCount: number,
): TodayBadgeState {
  const safeIncomplete = Math.max(0, Math.floor(Number.isFinite(incompleteCount) ? incompleteCount : 0));
  const safeCompleted = Math.max(0, Math.floor(Number.isFinite(completedTodayCount) ? completedTodayCount : 0));

  if (safeIncomplete === 0) {
    return {
      kind: safeCompleted > 0 ? 'all_clear' : 'fresh',
      count: 0,
      label: null,
    };
  }
  if (safeIncomplete <= 9) {
    return {
      kind: 'active',
      count: safeIncomplete,
      label: String(safeIncomplete),
    };
  }
  return {
    kind: 'overflow',
    count: safeIncomplete,
    label: '9+',
  };
}

export interface ComputedGoalProgress {
  totalTasks: number;
  completedTasks: number;
  progress_pct: number;
  status: GoalStatus;
  completed_at: string | null;
  completed_by: string | null;
  isTaskDriven: boolean;
  justCompleted: boolean;
}

/**
 * Deterministic goal auto-progression formula matching Postgres `recompute_goal_progress`:
 * - 0 linked tasks: manual fallback (preserves goal's manual `progress_pct` & `status`).
 * - >0 linked tasks: `Math.round((completed / total) * 100)`:
 *   - 100% auto-completes to `'done'` and stamps `completed_at` / `completed_by`.
 *   - <100% reopens `'done'` to `'active'` and clears `completed_at` / `completed_by`,
 *     while preserving `'active'` or `'paused'` otherwise.
 */
export function computeGoalProgress(
  goal: Pick<ProjectGoal, 'user_id' | 'status' | 'progress_pct' | 'completed_at' | 'completed_by'>,
  linkedTasks: readonly Pick<DailyTask, 'is_completed'>[],
  options: { actorId?: string | null; nowIso?: string } = {},
): ComputedGoalProgress {
  const totalTasks = linkedTasks.length;
  if (totalTasks === 0) {
    return {
      totalTasks: 0,
      completedTasks: 0,
      progress_pct: goal.progress_pct,
      status: goal.status,
      completed_at: goal.completed_at ?? null,
      completed_by: goal.completed_by ?? null,
      isTaskDriven: false,
      justCompleted: false,
    };
  }

  let completedTasks = 0;
  for (const task of linkedTasks) {
    if (task.is_completed) completedTasks += 1;
  }

  const progressPct = Math.round((completedTasks / totalTasks) * 100);
  const nowIso = options.nowIso ?? new Date().toISOString();

  let status: GoalStatus = goal.status;
  if (progressPct === 100) {
    status = 'done';
  } else if (goal.status === 'done') {
    status = 'active';
  }

  const completedAt = progressPct === 100 ? (goal.completed_at ?? nowIso) : null;
  const completedBy =
    progressPct === 100 ? (goal.completed_by ?? options.actorId ?? goal.user_id) : null;

  return {
    totalTasks,
    completedTasks,
    progress_pct: progressPct,
    status,
    completed_at: completedAt,
    completed_by: completedBy,
    isTaskDriven: true,
    justCompleted: status === 'done' && goal.status !== 'done',
  };
}

/**
 * Resolves effective `shared_with_partner` for a task:
 * linked tasks strictly inherit their parent goal's sharing state; standalone tasks keep their own.
 */
export function resolveTaskSharing(
  task: Pick<DailyTask, 'shared_with_partner'>,
  goal: Pick<ProjectGoal, 'shared_with_partner'> | null | undefined,
): boolean {
  if (goal) return Boolean(goal.shared_with_partner);
  return Boolean(task.shared_with_partner);
}

/**
 * Cascades a goal's `shared_with_partner` change across all linked tasks in `tasksById`.
 * Matches Postgres `handle_project_goals_sync_sharing()`: privatizing also consolidates
 * child task `user_id` to the goal owner so partner rows drop cleanly.
 */
export function applyGoalSharingToTasks(
  tasksById: Readonly<Record<string, DailyTask>>,
  goal: Pick<ProjectGoal, 'id' | 'user_id' | 'shared_with_partner'>,
  nowIso: string = new Date().toISOString(),
): Record<string, DailyTask> {
  let changed = false;
  const next: Record<string, DailyTask> = { ...tasksById };

  for (const [id, task] of Object.entries(tasksById)) {
    if (task.goal_id !== goal.id) continue;
    const nextShared = Boolean(goal.shared_with_partner);
    const nextUserId = nextShared ? task.user_id : goal.user_id;
    if (task.shared_with_partner !== nextShared || task.user_id !== nextUserId) {
      next[id] = {
        ...task,
        shared_with_partner: nextShared,
        user_id: nextUserId,
        updated_at: nowIso,
      };
      changed = true;
    }
  }

  return changed ? next : { ...tasksById };
}

/** Client-side privacy mirror matching RLS: visible only to creator or when shared. */
export function isRowVisibleToUser(
  row: { user_id: string; shared_with_partner: boolean },
  currentUserId: string,
): boolean {
  return row.user_id === currentUserId || row.shared_with_partner === true;
}

/** Computes consecutive check-off pitch escalation within the 8-second streak window. */
export function computeNextStreak(
  prevStreak: number,
  lastCheckAtMs: number,
  nowMs: number,
): { streakCount: number; pitch: number } {
  const withinWindow = lastCheckAtMs > 0 && nowMs - lastCheckAtMs <= STREAK_WINDOW_MS;
  const maxIndex = STREAK_PITCH_LADDER.length - 1;
  const streakCount = withinWindow ? Math.min(prevStreak + 1, maxIndex) : 0;
  return {
    streakCount,
    pitch: STREAK_PITCH_LADDER[streakCount] ?? 1.0,
  };
}
