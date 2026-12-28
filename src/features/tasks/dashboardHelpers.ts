/**
 * Pure view-model helpers for the responsive Goals & Tasks Dashboard (Phase 3 / LIT-116).
 * Keeps goal splitting, summary metrics, dynamic partner attribution, and coin tooltips
 * deterministic and cleanly unit-testable without DOM or hardcoded names.
 */

import type { DailyTask, GoalStatus, ProjectGoal } from '@/lib/supabase/client';
import type { SpaceMemberSummary } from '@/store/worldStore';
import type { CoinsBreakdownToday } from '@/stores/useTasksStore';
import {
  getTodayIncompleteCount,
  isRowVisibleToUser,
  selectTodayCompletedTasks,
  TASK_COMPLETED_COIN_REWARD,
  TASK_COMPLETED_DAILY_CAP,
} from './helpers';

const STATUS_ORDER: Readonly<Record<GoalStatus, number>> = {
  active: 0,
  paused: 1,
  done: 2,
};

/** Manual progress quick-steps rendered ONLY when a goal has 0 linked tasks. */
export const MANUAL_PROGRESS_STEPS = [0, 25, 50, 75, 100] as const;

export interface SplitGoalsResult {
  privateMine: ProjectGoal[];
  shared: ProjectGoal[];
  hasOwn: boolean;
}

/**
 * Splits visible goals into the viewer's private goals and all shared goals (whoever wrote them).
 * Preserves 100% of LIT-105 shared-goals semantics: active -> paused -> done ordering,
 * private partner goals strictly excluded even if accidentally present.
 */
export function splitGoals(
  goals: readonly ProjectGoal[],
  ownerId: string,
): SplitGoalsResult {
  const byStatus = [...goals].sort(
    (a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status],
  );
  return {
    privateMine: byStatus.filter(
      (goal) => goal.user_id === ownerId && !goal.shared_with_partner,
    ),
    shared: byStatus.filter((goal) => goal.shared_with_partner),
    hasOwn: byStatus.some((goal) => goal.user_id === ownerId),
  };
}

export interface TaskAttribution {
  readonly isSelf: boolean;
  readonly displayName: string;
  readonly initial: string;
  readonly shortLabel: string;
  readonly ariaLabel: string;
}

function firstInitial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return 'P';
  const match = /[A-Za-z0-9\p{L}\p{N}]/u.exec(trimmed);
  return (match ? match[0] : trimmed.slice(0, 1)).toUpperCase();
}

/**
 * Resolves dynamic attribution for a completed task (`completed_by`) without any hardcoded names.
 * Prefers the matching space member's display name when present, falling back to `partnerNickname`.
 */
export function resolveTaskAttribution(
  completedBy: string | null | undefined,
  ownerId: string,
  partnerNickname: string,
  spaceMembers: readonly Pick<SpaceMemberSummary, 'userId' | 'displayName'>[] = [],
): TaskAttribution | null {
  if (!completedBy) return null;
  if (completedBy === ownerId) {
    return {
      isSelf: true,
      displayName: 'You',
      initial: 'Y',
      shortLabel: 'You',
      ariaLabel: 'Completed by you',
    };
  }

  const member = spaceMembers.find((item) => item.userId === completedBy);
  const resolvedName =
    (partnerNickname && partnerNickname.trim()) ||
    member?.displayName?.trim() ||
    'Partner';
  const initial = firstInitial(resolvedName);
  return {
    isSelf: false,
    displayName: resolvedName,
    initial,
    shortLabel: initial,
    ariaLabel: `Completed by ${resolvedName}`,
  };
}

export interface DashboardSummaryStats {
  todayIncomplete: number;
  todayCompleted: number;
  todayTotal: number;
  todayPct: number;
  isAllClear: boolean;
  activeSharedGoals: number;
  activePersonalGoals: number;
  activeTotalGoals: number;
}

/** Computes Top Summary Strip stats from visible tasks & goals for `localToday`. */
export function computeDashboardSummary(
  tasks: readonly DailyTask[],
  goals: readonly ProjectGoal[],
  ownerId: string,
  localToday: string,
): DashboardSummaryStats {
  const visibleTasks = tasks.filter((task) => isRowVisibleToUser(task, ownerId));
  const todayIncomplete = getTodayIncompleteCount(visibleTasks, localToday);
  const todayCompleted = selectTodayCompletedTasks(visibleTasks, localToday).length;
  const todayTotal = todayIncomplete + todayCompleted;
  const todayPct = todayTotal > 0 ? Math.round((todayCompleted / todayTotal) * 100) : 0;
  const isAllClear = todayIncomplete === 0 && todayCompleted > 0;

  let activeSharedGoals = 0;
  let activePersonalGoals = 0;
  for (const goal of goals) {
    if (!isRowVisibleToUser(goal, ownerId) || goal.status !== 'active') continue;
    if (goal.shared_with_partner) activeSharedGoals += 1;
    else if (goal.user_id === ownerId) activePersonalGoals += 1;
  }

  return {
    todayIncomplete,
    todayCompleted,
    todayTotal,
    todayPct,
    isAllClear,
    activeSharedGoals,
    activePersonalGoals,
    activeTotalGoals: activeSharedGoals + activePersonalGoals,
  };
}

/** Formats the Today coin summary breakdown tooltip/title. */
export function buildTodayCoinsTooltip(
  coinsToday: number,
  breakdown: CoinsBreakdownToday,
  dailyCapReached: boolean,
): string {
  const maxDailyTaskCoins = TASK_COMPLETED_DAILY_CAP * TASK_COMPLETED_COIN_REWARD;
  if (coinsToday <= 0) {
    return `Earn Sunlit Coins today: +3 per task (up to +${maxDailyTaskCoins}/day), +10 All Clear, +5 new goal, +20 goal achieved`;
  }

  const parts: string[] = [];
  if (breakdown.taskCoins > 0 || dailyCapReached) {
    parts.push(
      `Tasks ${breakdown.taskCoins}/${maxDailyTaskCoins}${dailyCapReached ? ' (daily cap)' : ''}`,
    );
  }
  if (breakdown.allClearCoins > 0) {
    parts.push(`All Clear +${breakdown.allClearCoins}`);
  }
  if (breakdown.goalCreatedCoins > 0) {
    parts.push(`New Goals +${breakdown.goalCreatedCoins}`);
  }
  if (breakdown.goalCoins > 0) {
    parts.push(`Goals Achieved +${breakdown.goalCoins}`);
  }

  if (parts.length === 0) {
    return `+${coinsToday} Sunlit Coins earned today`;
  }
  return parts.join(' · ');
}

/** Selects standalone tasks eligible to attach to `goal` (respecting goal privacy). */
export function selectAttachableStandaloneTasks(
  tasks: readonly DailyTask[],
  goal: Pick<ProjectGoal, 'user_id' | 'shared_with_partner'>,
  ownerId: string,
): DailyTask[] {
  return tasks
    .filter((task) => {
      if (task.goal_id !== null) return false;
      if (!isRowVisibleToUser(task, ownerId)) return false;
      if (!goal.shared_with_partner && task.user_id !== goal.user_id) return false;
      return true;
    })
    .sort(
      (a, b) =>
        Number(a.is_completed) - Number(b.is_completed) ||
        a.sort_order - b.sort_order ||
        a.created_at.localeCompare(b.created_at) ||
        a.id.localeCompare(b.id),
    );
}

/** Formats an ISO `YYYY-MM-DD` target date concisely (`12 Oct` or `12 Oct 2027` across years). */
export function formatGoalTargetDate(targetDate: string, localToday: string): string {
  const parsed = new Date(`${targetDate}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return targetDate;
  const sameYear = targetDate.slice(0, 4) === localToday.slice(0, 4);
  return parsed.toLocaleDateString(undefined, {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}
