import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyDailyTasksClearReward,
  applyGoalCompletedReward,
  applyTaskCompletedReward,
  usePlanetRewardsStore,
} from '@/features/rewards/checkinRewards';
import { buildTaskToggleRewardToast, getRewardReasonLabel, REWARD_REASONS } from '@/features/rewards/rewardReasons';
import { mockProxy, SCOPE, type Call } from '@/features/shared/__tests__/server';
import {
  addDaysToIsoDate,
  applyGoalSharingToTasks,
  computeGoalProgress,
  computeNextStreak,
  formatLocalDate,
  formatTodayBadge,
  getTodayBadgeState,
  getTodayIncompleteCount,
  isCarryoverTask,
  isRowVisibleToUser,
  isTodayIncompleteTask,
  resolveTaskSharing,
  selectCarryoverTasks,
  selectGoalTasks,
  selectStandaloneTasks,
  selectTodayCompletedTasks,
  selectTodayIncompleteTasks,
  STREAK_PITCH_LADDER,
} from '@/features/tasks/helpers';
import {
  COLOR_PALETTE,
  COLOR_TOKENS,
  GOAL_EMOJI_PALETTE,
  isColorToken,
  resolveColorToken,
  TASK_EMOJI_PALETTE,
} from '@/features/tasks/palette';
import {
  buildTasksChannelName,
  TasksRealtimeChannel,
  type TasksRealtimeClient,
} from '@/features/tasks/tasksRealtime';
import type { DailyTask, ProjectGoal, ToggleDailyTaskResult } from '@/lib/supabase/client';
import { useTasksStore } from '@/stores/useTasksStore';

const TODAY = '2026-06-15';
const YESTERDAY = '2026-06-14';
const TOMORROW = '2026-06-16';

const store = useTasksStore.getState;

function makeTask(overrides: Partial<DailyTask> = {}): DailyTask {
  return {
    id: overrides.id ?? crypto.randomUUID(),
    space_id: overrides.space_id ?? SCOPE.spaceId,
    user_id: overrides.user_id ?? SCOPE.userId,
    goal_id: overrides.goal_id ?? null,
    title: overrides.title ?? 'Water the plants',
    emoji: overrides.emoji ?? '🌱',
    color_token: overrides.color_token ?? 'sage',
    scheduled_date: overrides.scheduled_date === undefined ? TODAY : overrides.scheduled_date,
    is_completed: overrides.is_completed ?? false,
    completed_at: overrides.completed_at ?? null,
    completed_by: overrides.completed_by ?? null,
    shared_with_partner: overrides.shared_with_partner ?? false,
    sort_order: overrides.sort_order ?? 0,
    created_at: overrides.created_at ?? '2026-06-15T08:00:00.000Z',
    updated_at: overrides.updated_at ?? '2026-06-15T08:00:00.000Z',
  };
}

function makeGoal(overrides: Partial<ProjectGoal> = {}): ProjectGoal {
  return {
    id: overrides.id ?? crypto.randomUUID(),
    space_id: overrides.space_id ?? SCOPE.spaceId,
    user_id: overrides.user_id ?? SCOPE.userId,
    title: overrides.title ?? 'Autumn Trip',
    category: overrides.category ?? 'travel',
    status: overrides.status ?? 'active',
    progress_pct: overrides.progress_pct ?? 0,
    target_date: overrides.target_date ?? null,
    shared_with_partner: overrides.shared_with_partner ?? true,
    emoji: overrides.emoji ?? '✈️',
    color_token: overrides.color_token ?? 'amber',
    completed_at: overrides.completed_at ?? null,
    completed_by: overrides.completed_by ?? null,
    created_at: overrides.created_at ?? '2026-06-10T08:00:00.000Z',
    updated_at: overrides.updated_at ?? '2026-06-15T08:00:00.000Z',
  };
}

function makeDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  store().reset();
  usePlanetRewardsStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// 1. Palettes & Pure Helpers
// ---------------------------------------------------------------------------

describe('palette definitions', () => {
  it('defines the exact 7 curated WCAG-AA color tokens and 8-emoji task/goal strips', () => {
    expect(COLOR_TOKENS).toEqual([
      'amber',
      'sage',
      'sky',
      'rose',
      'lavender',
      'terracotta',
      'slate',
    ]);
    expect(Object.keys(COLOR_PALETTE)).toEqual([...COLOR_TOKENS]);
    for (const token of COLOR_TOKENS) {
      const spec = COLOR_PALETTE[token];
      expect(spec.token).toBe(token);
      expect(spec.accent).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(spec.lightText).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(spec.darkText).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(spec.softBg).toContain('rgba(');
    }

    expect(TASK_EMOJI_PALETTE).toHaveLength(8);
    expect(GOAL_EMOJI_PALETTE).toHaveLength(8);
    expect(isColorToken('slate')).toBe(true);
    expect(isColorToken('neon-pink')).toBe(false);
    expect(resolveColorToken('lavender')).toBe('lavender');
    expect(resolveColorToken('unknown', 'sage')).toBe('sage');
  });
});

describe('local date & carryover selectors', () => {
  it('formats local dates cleanly and performs DST-safe calendar date arithmetic', () => {
    const instant = new Date('2026-06-15T23:30:00.000Z');
    expect(formatLocalDate(instant, 'UTC')).toBe('2026-06-15');
    expect(formatLocalDate(instant, 'Asia/Tokyo')).toBe('2026-06-16');
    expect(addDaysToIsoDate('2026-06-15', 1)).toBe('2026-06-16');
    expect(addDaysToIsoDate('2026-02-28', 1)).toBe('2026-03-01');
    expect(addDaysToIsoDate('2026-06-15', -1)).toBe('2026-06-14');
  });

  it('includes scheduled_date <= localToday in Today, identifies carryover, and excludes future & unscheduled tasks', () => {
    const carried = makeTask({ id: 'carried', scheduled_date: YESTERDAY, sort_order: 2 });
    const dueToday = makeTask({ id: 'today', scheduled_date: TODAY, sort_order: 1 });
    const future = makeTask({ id: 'future', scheduled_date: TOMORROW, sort_order: 0 });
    const unscheduledGoalTask = makeTask({
      id: 'backlog',
      goal_id: 'g1',
      scheduled_date: null,
      sort_order: 0,
    });
    const completedToday = makeTask({
      id: 'done-today',
      scheduled_date: TODAY,
      is_completed: true,
      completed_at: '2026-06-15T10:00:00.000Z',
    });
    const completedYesterday = makeTask({
      id: 'done-yesterday',
      scheduled_date: YESTERDAY,
      is_completed: true,
      completed_at: '2026-06-14T18:00:00.000Z',
    });

    const all = [
      carried,
      dueToday,
      future,
      unscheduledGoalTask,
      completedToday,
      completedYesterday,
    ];

    expect(isCarryoverTask(carried, TODAY)).toBe(true);
    expect(isCarryoverTask(dueToday, TODAY)).toBe(false);
    expect(isCarryoverTask(completedYesterday, TODAY)).toBe(false);
    expect(isTodayIncompleteTask(future, TODAY)).toBe(false);
    expect(isTodayIncompleteTask(unscheduledGoalTask, TODAY)).toBe(false);

    expect(selectCarryoverTasks(all, TODAY).map((t) => t.id)).toEqual(['carried']);
    expect(selectTodayIncompleteTasks(all, TODAY).map((t) => t.id)).toEqual(['today', 'carried']);
    expect(selectTodayCompletedTasks(all, TODAY, 'UTC').map((t) => t.id)).toEqual(['done-today']);
    expect(selectGoalTasks(all, 'g1').map((t) => t.id)).toEqual(['backlog']);
    expect(selectStandaloneTasks(all).some((t) => t.id === 'backlog')).toBe(false);
  });
});

describe('Today incomplete badge count & formatter', () => {
  it('excludes completed, future, and unscheduled backlog tasks and formats 0, 1–9, 9+', () => {
    expect(formatTodayBadge(0)).toBeNull();
    expect(formatTodayBadge(-3)).toBeNull();
    expect(formatTodayBadge(1)).toBe('1');
    expect(formatTodayBadge(9)).toBe('9');
    expect(formatTodayBadge(10)).toBe('9+');
    expect(formatTodayBadge(42)).toBe('9+');

    expect(getTodayBadgeState(0, 0)).toEqual({ kind: 'fresh', count: 0, label: null });
    expect(getTodayBadgeState(0, 2)).toEqual({ kind: 'all_clear', count: 0, label: null });
    expect(getTodayBadgeState(4, 1)).toEqual({ kind: 'active', count: 4, label: '4' });
    expect(getTodayBadgeState(12, 3)).toEqual({ kind: 'overflow', count: 12, label: '9+' });

    const tasks = [
      ...Array.from({ length: 10 }, (_, idx) =>
        makeTask({ id: `t-${idx}`, scheduled_date: idx === 0 ? YESTERDAY : TODAY }),
      ),
      makeTask({ id: 'future', scheduled_date: TOMORROW }),
      makeTask({ id: 'backlog', goal_id: 'g1', scheduled_date: null }),
      makeTask({ id: 'done', scheduled_date: TODAY, is_completed: true }),
    ];

    const count = getTodayIncompleteCount(tasks, TODAY);
    expect(count).toBe(10);
    expect(formatTodayBadge(count)).toBe('9+');
  });
});

describe('auto-progression calculation', () => {
  it('preserves manual fallback when 0 tasks are linked', () => {
    const goal = makeGoal({ status: 'active', progress_pct: 45 });
    const res = computeGoalProgress(goal, []);
    expect(res).toMatchObject({
      totalTasks: 0,
      completedTasks: 0,
      progress_pct: 45,
      status: 'active',
      isTaskDriven: false,
      justCompleted: false,
    });
  });

  it('rounds partial progress, auto-completes at 100%, preserves paused <100%, and reopens on uncheck', () => {
    const nowIso = '2026-06-15T12:00:00.000Z';
    const goal = makeGoal({ status: 'active', progress_pct: 0 });

    const oneOfThree = computeGoalProgress(
      goal,
      [{ is_completed: true }, { is_completed: false }, { is_completed: false }],
      { actorId: 'u1', nowIso },
    );
    expect(oneOfThree).toMatchObject({
      progress_pct: 33,
      status: 'active',
      completed_at: null,
      completed_by: null,
      isTaskDriven: true,
      justCompleted: false,
    });

    const twoOfThree = computeGoalProgress(
      { ...goal, status: 'paused' },
      [{ is_completed: true }, { is_completed: true }, { is_completed: false }],
      { actorId: 'u1', nowIso },
    );
    expect(twoOfThree).toMatchObject({
      progress_pct: 67,
      status: 'paused',
      justCompleted: false,
    });

    const allDone = computeGoalProgress(
      goal,
      [{ is_completed: true }, { is_completed: true }, { is_completed: true }],
      { actorId: 'u2', nowIso },
    );
    expect(allDone).toMatchObject({
      progress_pct: 100,
      status: 'done',
      completed_at: nowIso,
      completed_by: 'u2',
      justCompleted: true,
    });

    const reopened = computeGoalProgress(
      {
        ...goal,
        status: 'done',
        progress_pct: 100,
        completed_at: nowIso,
        completed_by: 'u2',
      },
      [{ is_completed: true }, { is_completed: false }, { is_completed: true }],
      { actorId: 'u2', nowIso },
    );
    expect(reopened).toMatchObject({
      progress_pct: 67,
      status: 'active',
      completed_at: null,
      completed_by: null,
      justCompleted: false,
    });
  });
});

describe('shared inheritance & streak helpers', () => {
  it('resolves inherited sharing and cascades goal sharing toggles across child tasks', () => {
    const sharedGoal = makeGoal({ id: 'g-shared', user_id: 'owner', shared_with_partner: true });
    const privateGoal = makeGoal({ id: 'g-priv', user_id: 'owner', shared_with_partner: false });

    expect(resolveTaskSharing({ shared_with_partner: false }, sharedGoal)).toBe(true);
    expect(resolveTaskSharing({ shared_with_partner: true }, privateGoal)).toBe(false);
    expect(resolveTaskSharing({ shared_with_partner: false }, null)).toBe(false);

    const t1 = makeTask({ id: 't1', goal_id: 'g-shared', user_id: 'partner', shared_with_partner: true });
    const t2 = makeTask({ id: 't2', goal_id: null, user_id: 'partner', shared_with_partner: true });

    const privatized = applyGoalSharingToTasks(
      { t1, t2 },
      { id: 'g-shared', user_id: 'owner', shared_with_partner: false },
      '2026-06-15T12:00:00.000Z',
    );
    // Child task loses sharing and consolidates ownership to goal creator; standalone untouched.
    expect(privatized.t1).toMatchObject({ shared_with_partner: false, user_id: 'owner' });
    expect(privatized.t2).toMatchObject({ shared_with_partner: true, user_id: 'partner' });
    expect(isRowVisibleToUser(privatized.t1!, 'partner')).toBe(false);
    expect(isRowVisibleToUser(privatized.t1!, 'owner')).toBe(true);
  });

  it('escalates consecutive check-off streak pitch within 8s and resets after >8s', () => {
    const first = computeNextStreak(0, 0, 1000);
    expect(first).toEqual({ streakCount: 0, pitch: STREAK_PITCH_LADDER[0] });

    const second = computeNextStreak(first.streakCount, 1000, 3500);
    expect(second).toEqual({ streakCount: 1, pitch: STREAK_PITCH_LADDER[1] });

    const capped = computeNextStreak(7, 3500, 5000);
    expect(capped).toEqual({ streakCount: 7, pitch: STREAK_PITCH_LADDER[7] });

    const reset = computeNextStreak(5, 5000, 15_000);
    expect(reset).toEqual({ streakCount: 0, pitch: STREAK_PITCH_LADDER[0] });
  });
});

// ---------------------------------------------------------------------------
// 2. Reward Reason Labels & Pure Idempotency / Anti-Farming Rules
// ---------------------------------------------------------------------------

describe('reward reasons & anti-farming idempotency', () => {
  it('maps reward reasons and builds banner toasts for milestones while suppressing task-only banners', () => {
    expect(getRewardReasonLabel('task_completed')).toBe(REWARD_REASONS.task_completed.label);
    expect(getRewardReasonLabel('daily_tasks_clear')).toBe("Today's tasks all clear!");
    expect(getRewardReasonLabel('goal_completed')).toBe('Goal achieved!');

    expect(buildTaskToggleRewardToast({ taskCoins: 3, goalCoins: 0, allClearCoins: 0 })).toBeNull();
    expect(
      buildTaskToggleRewardToast({ taskCoins: 3, goalCoins: 0, allClearCoins: 0 }, { includeTaskOnly: true }),
    ).toMatchObject({ amount: 3 });
    expect(buildTaskToggleRewardToast({ taskCoins: 3, goalCoins: 0, allClearCoins: 10 })).toMatchObject({
      amount: 10,
      message: expect.stringContaining("Today's tasks all clear!"),
    });
    expect(buildTaskToggleRewardToast({ taskCoins: 3, goalCoins: 20, allClearCoins: 0 })).toMatchObject({
      amount: 20,
      message: expect.stringContaining('Goal achieved!'),
    });
    expect(buildTaskToggleRewardToast({ taskCoins: 3, goalCoins: 20, allClearCoins: 10 })).toMatchObject({
      amount: 30,
    });
  });

  it('enforces task_completed idempotency (+3 once per task) and 10/UTC-day cap', () => {
    let ledger: readonly import('@/features/rewards/checkinRewards').SharedCoinLedgerEntry[] = [];
    const createdAt = '2026-06-15T10:00:00.000Z';

    const first = applyTaskCompletedReward(ledger, {
      spaceId: 's1',
      userId: 'u1',
      taskId: 'task-1',
      createdAt,
    });
    expect(first).toMatchObject({ awarded: true, delta: 3, capReached: false, balance: 3 });
    ledger = first.ledger;

    // Duplicate claim (uncheck & recheck) pays 0.
    const repeat = applyTaskCompletedReward(ledger, {
      spaceId: 's1',
      userId: 'u1',
      taskId: 'task-1',
      createdAt,
    });
    expect(repeat).toMatchObject({ awarded: false, delta: 0, reason: 'already_claimed', balance: 3 });

    // 9 more distinct tasks reach the cap of 10 (+30 total).
    for (let i = 2; i <= 10; i += 1) {
      const res = applyTaskCompletedReward(ledger, {
        spaceId: 's1',
        userId: 'u1',
        taskId: `task-${i}`,
        createdAt,
      });
      expect(res.awarded).toBe(true);
      ledger = res.ledger;
    }
    expect(ledger).toHaveLength(10);

    // 11th task same UTC day hits daily cap.
    const capped = applyTaskCompletedReward(ledger, {
      spaceId: 's1',
      userId: 'u1',
      taskId: 'task-11',
      createdAt,
    });
    expect(capped).toMatchObject({
      awarded: false,
      delta: 0,
      capReached: true,
      reason: 'daily_cap_reached',
      balance: 30,
    });

    // Next UTC day resets cap.
    const nextDay = applyTaskCompletedReward(ledger, {
      spaceId: 's1',
      userId: 'u1',
      taskId: 'task-11',
      createdAt: '2026-06-16T00:05:00.000Z',
    });
    expect(nextDay).toMatchObject({ awarded: true, delta: 3, capReached: false, balance: 33 });
  });

  it('enforces goal_completed work-proof eligibility, once-per-goal idempotency, and 3/space/day cap', () => {
    const createdAt = '2026-06-15T10:00:00.000Z';
    let ledger: readonly import('@/features/rewards/checkinRewards').SharedCoinLedgerEntry[] = [];

    const ineligible = applyGoalCompletedReward(ledger, {
      spaceId: 's1',
      userId: 'u1',
      goalId: 'g0',
      eligible: false,
      createdAt,
    });
    expect(ineligible).toMatchObject({ awarded: false, delta: 0, reason: 'ineligible' });

    for (let i = 1; i <= 3; i += 1) {
      const res = applyGoalCompletedReward(ledger, {
        spaceId: 's1',
        userId: 'u1',
        goalId: `g-${i}`,
        eligible: true,
        createdAt,
      });
      expect(res).toMatchObject({ awarded: true, delta: 20 });
      ledger = res.ledger;
    }

    // Re-claiming g-1 or claiming a 4th goal on the same UTC day pays 0.
    const dup = applyGoalCompletedReward(ledger, {
      spaceId: 's1',
      userId: 'u1',
      goalId: 'g-1',
      eligible: true,
      createdAt,
    });
    expect(dup.awarded).toBe(false);

    const fourth = applyGoalCompletedReward(ledger, {
      spaceId: 's1',
      userId: 'u1',
      goalId: 'g-4',
      eligible: true,
      createdAt,
    });
    expect(fourth).toMatchObject({ awarded: false, delta: 0, eligible: false, balance: 60 });
  });

  it('enforces daily_tasks_clear criteria & once-per-user-per-date idempotency', () => {
    const notMet = applyDailyTasksClearReward([], {
      spaceId: 's1',
      userId: 'u1',
      localDate: TODAY,
      criteriaMet: false,
    });
    expect(notMet).toMatchObject({ awarded: false, delta: 0, reason: 'criteria_not_met' });

    const first = applyDailyTasksClearReward([], {
      spaceId: 's1',
      userId: 'u1',
      localDate: TODAY,
      criteriaMet: true,
    });
    expect(first).toMatchObject({ awarded: true, delta: 10, balance: 10 });

    const second = applyDailyTasksClearReward(first.ledger, {
      spaceId: 's1',
      userId: 'u1',
      localDate: TODAY,
      criteriaMet: true,
    });
    expect(second).toMatchObject({ awarded: false, delta: 0, reason: 'already_claimed', balance: 10 });
  });
});

// ---------------------------------------------------------------------------
// 3. Zustand Store: Local Preview Mode, Shared Inheritance, CRUD & Rewards
// ---------------------------------------------------------------------------

describe('useTasksStore — local preview CRUD, auto-progression, inheritance & rewards', () => {
  it('supports CRUD, reorder, attach/detach, shared inheritance, and local coin rewards end-to-end', async () => {
    await store().hydrate({ spaceId: null, userId: null });
    expect(store().status).toBe('ready');

    // Create a shared goal (+5 goal_created reward).
    const goal = await store().createGoal({
      title: 'Plan Kyoto Trip',
      emoji: '✈️',
      color_token: 'sky',
      shared_with_partner: true,
    });
    expect(goal).not.toBeNull();
    expect(usePlanetRewardsStore.getState().balance).toBe(5);

    // Add 3 standalone private tasks (default shared_with_partner = false).
    const t1 = await store().addTask({ title: 'Book flights', scheduled_date: TODAY });
    const t2 = await store().addTask({ title: 'Reserve hotel', scheduled_date: TODAY });
    const t3 = await store().addTask({ title: 'Buy rail pass', scheduled_date: TODAY });
    expect(t1?.shared_with_partner).toBe(false);
    expect(t2?.sort_order).toBe(1);
    expect(t3?.sort_order).toBe(2);

    // Reorder tasks.
    expect(await store().reorderTasks([t3!.id, t1!.id, t2!.id])).toBe(true);
    expect(store().tasksById[t3!.id]!.sort_order).toBe(0);
    expect(store().tasksById[t1!.id]!.sort_order).toBe(1);

    // Attaching standalone tasks to shared goal inherits shared_with_partner = true.
    expect(await store().attachTaskToGoal(t1!.id, goal!.id)).toBe(true);
    expect(await store().attachTaskToGoal(t2!.id, goal!.id)).toBe(true);
    expect(await store().attachTaskToGoal(t3!.id, goal!.id)).toBe(true);
    expect(store().tasksById[t1!.id]!.shared_with_partner).toBe(true);

    // Toggle task 1 -> 33%, +3 coins (inline reward event, no banner toast overwrite).
    usePlanetRewardsStore.getState().dismissToast();
    const res1 = await store().toggleTask(t1!.id, true, TODAY);
    expect(res1?.goal).toMatchObject({ progress_pct: 33, status: 'active', just_completed: false });
    expect(res1?.rewards).toMatchObject({ task_coins: 3, goal_coins: 0, all_clear_coins: 0, total_delta: 3 });
    expect(usePlanetRewardsStore.getState().balance).toBe(8);
    expect(usePlanetRewardsStore.getState().toast).toBeNull();
    expect(store().lastRewardEvent).toMatchObject({ taskId: t1!.id, taskCoins: 3 });

    // Uncheck & re-check task 1 -> reopens/updates cleanly, NO duplicate coins!
    await store().toggleTask(t1!.id, false, TODAY);
    expect(store().goalsById[goal!.id]!.progress_pct).toBe(0);
    const recheck1 = await store().toggleTask(t1!.id, true, TODAY);
    expect(recheck1?.rewards.total_delta).toBe(0);
    expect(usePlanetRewardsStore.getState().balance).toBe(8);

    // Toggle task 2 -> 67%, +3 coins.
    const res2 = await store().toggleTask(t2!.id, true, TODAY);
    expect(res2?.goal).toMatchObject({ progress_pct: 67, status: 'active' });
    expect(usePlanetRewardsStore.getState().balance).toBe(11);

    // Toggle task 3 -> 100% auto-complete (+3 task + +20 goal (>=3 tasks) + +10 all-clear = +33!).
    const res3 = await store().toggleTask(t3!.id, true, TODAY);
    expect(res3?.goal).toMatchObject({ progress_pct: 100, status: 'done', just_completed: true });
    expect(res3?.rewards).toMatchObject({
      task_coins: 3,
      goal_coins: 20,
      all_clear_coins: 10,
      total_delta: 33,
      new_balance: 44,
    });
    expect(usePlanetRewardsStore.getState().balance).toBe(44);
    expect(usePlanetRewardsStore.getState().toast).toMatchObject({
      amount: 30,
      balance: 44,
    });

    // Uncheck task 3 -> goal auto-reopens to 'active' (67%), re-checking pays 0!
    await store().toggleTask(t3!.id, false, TODAY);
    expect(store().goalsById[goal!.id]).toMatchObject({
      status: 'active',
      progress_pct: 67,
      completed_at: null,
      completed_by: null,
    });
    const reComplete = await store().toggleTask(t3!.id, true, TODAY);
    expect(reComplete?.rewards.total_delta).toBe(0);
    expect(usePlanetRewardsStore.getState().balance).toBe(44);

    // Toggling goal sharing cascades to all linked tasks.
    expect(await store().updateGoal(goal!.id, { shared_with_partner: false })).toBe(true);
    expect(store().tasksById[t1!.id]!.shared_with_partner).toBe(false);
    expect(store().tasksById[t2!.id]!.shared_with_partner).toBe(false);

    // Detaching a task from a goal preserves visibility (guarantees scheduled_date).
    const unscheduled = await store().addTask({ title: 'Pack adapter', goal_id: goal!.id });
    expect(unscheduled?.scheduled_date).toBeNull();
    expect(await store().detachTaskFromGoal(unscheduled!.id)).toBe(true);
    expect(store().tasksById[unscheduled!.id]!.goal_id).toBeNull();
    expect(store().tasksById[unscheduled!.id]!.scheduled_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    // Deleting a goal mirrors FK ON DELETE SET NULL without deleting child tasks.
    expect(await store().deleteGoal(goal!.id)).toBe(true);
    expect(store().goalsById[goal!.id]).toBeUndefined();
    expect(store().tasksById[t1!.id]!.goal_id).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 4. Remote Mode: Optimistic Toggle, Rollback on RPC Failure & Coin Sync
// ---------------------------------------------------------------------------

describe('useTasksStore — remote optimistic toggle, rollback & coin sync', () => {
  it('optimistically updates task & parent goal, locks pendingTaskIds, and reconciles authoritative RPC response', async () => {
    const goal = makeGoal({ id: 'g-live', status: 'active', progress_pct: 50 });
    const t1 = makeTask({ id: 't-done', goal_id: 'g-live', is_completed: true });
    const t2 = makeTask({ id: 't-open', goal_id: 'g-live', is_completed: false });

    const deferred = makeDeferred<ToggleDailyTaskResult>();
    let serverBalance = 100;
    mockProxy((call: Call) => {
      if (call.action === 'rest' && call.method === 'select' && call.table === 'daily_tasks') {
        return [t1, t2];
      }
      if (call.action === 'rest' && call.method === 'select' && call.table === 'project_goals') {
        return [goal];
      }
      if (call.action === 'rpc' && call.name === 'get_space_coin_balance') {
        return serverBalance;
      }
      if (call.action === 'rpc' && call.name === 'toggle_daily_task') {
        return deferred.promise;
      }
      return undefined;
    });

    await usePlanetRewardsStore.getState().hydrate({ spaceId: SCOPE.spaceId, userId: SCOPE.userId });
    await store().hydrate({ spaceId: SCOPE.spaceId, userId: SCOPE.userId });
    expect(Object.keys(store().tasksById)).toHaveLength(2);

    const togglePromise = store().toggleTask('t-open', true, TODAY);

    // Immediately optimistic before RPC resolves!
    expect(store().tasksById['t-open']!.is_completed).toBe(true);
    expect(store().goalsById['g-live']).toMatchObject({ progress_pct: 100, status: 'done' });
    expect(store().pendingTaskIds['t-open']).toBe(true);
    expect(store().pendingGoalIds['g-live']).toBe(true);

    // Realtime stale echo arriving while pending is suppressed!
    store().applyTaskRealtimeEvent('UPDATE', { ...t2, is_completed: false }, SCOPE.userId);
    expect(store().tasksById['t-open']!.is_completed).toBe(true);

    // Resolve RPC with server-authoritative timestamps and +23 coins (task +3, goal +20).
    serverBalance = 123;
    deferred.resolve({
      task: {
        id: 't-open',
        is_completed: true,
        completed_at: '2026-06-15T14:00:00.000Z',
        completed_by: SCOPE.userId,
        updated_at: '2026-06-15T14:00:00.000Z',
      },
      goal: {
        id: 'g-live',
        progress_pct: 100,
        status: 'done',
        completed_at: '2026-06-15T14:00:00.000Z',
        completed_by: SCOPE.userId,
        just_completed: true,
      },
      rewards: {
        total_delta: 23,
        task_coins: 3,
        goal_coins: 20,
        all_clear_coins: 0,
        cap_reached: false,
        new_balance: 123,
      },
    });

    const result = await togglePromise;
    await vi.waitFor(() => {
      expect(usePlanetRewardsStore.getState().balance).toBe(123);
    });
    expect(result?.rewards.new_balance).toBe(123);
    expect(store().pendingTaskIds['t-open']).toBeUndefined();
    expect(store().pendingGoalIds['g-live']).toBeUndefined();
    expect(store().tasksById['t-open']!.completed_at).toBe('2026-06-15T14:00:00.000Z');
    expect(store().coinsEarnedToday).toBe(23);
    expect(usePlanetRewardsStore.getState()).toMatchObject({
      balance: 123,
      mode: 'remote',
      toast: {
        amount: 20,
        balance: 123,
      },
    });
  });

  it('rolls back task and parent goal cleanly when toggle_daily_task RPC fails', async () => {
    const goal = makeGoal({ id: 'g-fail', status: 'active', progress_pct: 50 });
    const t1 = makeTask({ id: 't1', goal_id: 'g-fail', is_completed: true });
    const t2 = makeTask({ id: 't2', goal_id: 'g-fail', is_completed: false });

    mockProxy((call: Call) => {
      if (call.action === 'rest' && call.method === 'select' && call.table === 'daily_tasks') {
        return [t1, t2];
      }
      if (call.action === 'rest' && call.method === 'select' && call.table === 'project_goals') {
        return [goal];
      }
      if (call.action === 'rpc' && call.name === 'toggle_daily_task') {
        throw 500;
      }
      return undefined;
    });

    await store().hydrate({ spaceId: SCOPE.spaceId, userId: SCOPE.userId });

    const res = await store().toggleTask('t2', true, TODAY);
    expect(res).toBeNull();
    expect(store().tasksById['t2']!.is_completed).toBe(false);
    expect(store().tasksById['t2']!.completed_at).toBeNull();
    expect(store().goalsById['g-fail']).toMatchObject({ progress_pct: 50, status: 'active' });
    expect(store().pendingTaskIds['t2']).toBeUndefined();
    expect(store().pendingGoalIds['g-fail']).toBeUndefined();
    expect(store().notice).toContain('wasn’t saved');
  });

  it('sends explicit target_date: null when clearing/normalizing empty dates, preserves date when omitted, and resists stale refresh overwrites', async () => {
    let persisted = makeGoal({ id: 'g-date', target_date: '2026-09-10' });
    const staleRefresh = makeDeferred<ProjectGoal[]>();
    let selectGoalsCount = 0;

    const calls = mockProxy((call: Call) => {
      if (call.table === 'daily_tasks' && call.method === 'select') return [];
      if (call.table === 'project_goals' && call.method === 'select') {
        selectGoalsCount += 1;
        if (selectGoalsCount === 2) return staleRefresh.promise;
        return [persisted];
      }
      if (call.table === 'project_goals' && call.method === 'update') {
        persisted = { ...persisted, ...(call.values as Partial<ProjectGoal>) };
        return [persisted];
      }
      if (call.table === 'project_goals' && call.method === 'insert') {
        return [call.values];
      }
      return undefined;
    });

    await store().hydrate({ spaceId: SCOPE.spaceId, userId: SCOPE.userId });
    expect(store().goalsById['g-date']!.target_date).toBe('2026-09-10');

    // Updating another field omits target_date and preserves existing value.
    expect(await store().updateGoal('g-date', { progress_pct: 50 })).toBe(true);
    expect(store().goalsById['g-date']!.target_date).toBe('2026-09-10');
    const progressPatch = calls.filter((c) => c.table === 'project_goals' && c.method === 'update')[0]!;
    expect(Object.prototype.hasOwnProperty.call(progressPatch.values, 'target_date')).toBe(false);

    // Start a refresh BEFORE clearing target_date so its response carries the stale pre-clear date.
    const inFlightRefresh = store().refresh();

    // Clear target_date explicitly to null while refresh is in flight.
    expect(await store().updateGoal('g-date', { target_date: null })).toBe(true);
    expect(store().goalsById['g-date']!.target_date).toBeNull();
    const clearPatch = calls.filter((c) => c.table === 'project_goals' && c.method === 'update')[1]!;
    expect(Object.prototype.hasOwnProperty.call(clearPatch.values, 'target_date')).toBe(true);
    expect(clearPatch.values!.target_date).toBeNull();
    expect(persisted.target_date).toBeNull();

    // Even when the earlier refresh resolves AFTER updateGoal finished, stale target_date must NOT return!
    staleRefresh.resolve([makeGoal({ id: 'g-date', target_date: '2026-09-10', progress_pct: 50 })]);
    await inFlightRefresh;
    expect(store().goalsById['g-date']!.target_date).toBeNull();

    // Re-setting date and clearing via empty string "" also normalizes to explicit null.
    expect(await store().updateGoal('g-date', { target_date: '2026-10-01' })).toBe(true);
    expect(store().goalsById['g-date']!.target_date).toBe('2026-10-01');
    expect(await store().updateGoal('g-date', { target_date: '' })).toBe(true);
    expect(store().goalsById['g-date']!.target_date).toBeNull();
    const emptyStrPatch = calls.filter((c) => c.table === 'project_goals' && c.method === 'update')[3]!;
    expect(emptyStrPatch.values!.target_date).toBeNull();

    // createGoal with empty string target_date normalizes to null before insert.
    const created = await store().createGoal({ title: 'No date goal', target_date: '   ' });
    expect(created?.target_date).toBeNull();
    const insertCall = calls.find((c) => c.table === 'project_goals' && c.method === 'insert')!;
    expect(insertCall.values!.target_date).toBeNull();

    // Subsequent fresh reload from server keeps target_date: null.
    await store().refresh();
    expect(store().goalsById['g-date']!.target_date).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 5. Realtime Echo Suppression, Privacy Eviction & Channel Bridge
// ---------------------------------------------------------------------------

describe('Realtime sync — echo suppression, privacy eviction & TasksRealtimeChannel', () => {
  it('evicts non-owner tasks & goals immediately when shared_with_partner flips to false', async () => {
    const partnerGoal = makeGoal({
      id: 'g-partner',
      user_id: 'partner-user',
      shared_with_partner: true,
    });
    const partnerTask = makeTask({
      id: 't-partner',
      goal_id: 'g-partner',
      user_id: 'partner-user',
      shared_with_partner: true,
    });
    const standaloneShared = makeTask({
      id: 't-standalone',
      goal_id: null,
      user_id: 'partner-user',
      shared_with_partner: true,
    });

    mockProxy((call: Call) => {
      if (call.table === 'daily_tasks' && call.method === 'select') {
        return [partnerTask, standaloneShared];
      }
      if (call.table === 'project_goals' && call.method === 'select') {
        return [partnerGoal];
      }
      return undefined;
    });

    await store().hydrate({ spaceId: SCOPE.spaceId, userId: 'me-user' });
    expect(store().tasksById['t-standalone']).toBeDefined();
    expect(store().goalsById['g-partner']).toBeDefined();
    expect(store().tasksById['t-partner']).toBeDefined();

    // Partner privatizes standalone task -> evicted from viewer's store!
    store().applyTaskRealtimeEvent(
      'UPDATE',
      { ...standaloneShared, shared_with_partner: false },
      'me-user',
    );
    expect(store().tasksById['t-standalone']).toBeUndefined();

    // Partner privatizes goal -> goal AND its non-owner child tasks are evicted!
    store().applyGoalRealtimeEvent(
      'UPDATE',
      { ...partnerGoal, shared_with_partner: false },
      'me-user',
    );
    expect(store().goalsById['g-partner']).toBeUndefined();
    expect(store().tasksById['t-partner']).toBeUndefined();

    // Partner inserts a shared task -> appears; then deletes it -> removed!
    const freshShared = makeTask({
      id: 't-fresh',
      user_id: 'partner-user',
      shared_with_partner: true,
    });
    store().applyTaskRealtimeEvent('INSERT', freshShared, 'me-user');
    expect(store().tasksById['t-fresh']).toBeDefined();

    store().applyTaskRealtimeEvent('DELETE', { id: 't-fresh' }, 'me-user');
    expect(store().tasksById['t-fresh']).toBeUndefined();
  });

  it('wires TasksRealtimeChannel to daily_tasks & project_goals postgres_changes including DELETE', () => {
    type PgHandler = (payload: Record<string, unknown>) => void;
    const listeners: { table: string; filter: string; handler: PgHandler }[] = [];
    const fakeChannel = {
      on(
        _type: string,
        filter: { table: string; filter: string },
        handler: PgHandler,
      ) {
        listeners.push({ table: filter.table, filter: filter.filter, handler });
        return fakeChannel;
      },
      subscribe(cb: (status: string) => void) {
        cb('SUBSCRIBED');
        return fakeChannel;
      },
    };
    const removeChannel = vi.fn();
    const fakeClient = {
      channel: vi.fn(() => fakeChannel),
      removeChannel,
    } as unknown as TasksRealtimeClient;

    const taskEvents: { eventType: string; id: string }[] = [];
    const goalEvents: { eventType: string; id: string }[] = [];
    const onSubscribed = vi.fn();

    const channel = new TasksRealtimeChannel({
      client: fakeClient,
      spaceId: 'space-rt',
      userId: 'user-rt',
      onTaskEvent: (eventType, row) => taskEvents.push({ eventType, id: row.id }),
      onGoalEvent: (eventType, row) => goalEvents.push({ eventType, id: row.id }),
      onSubscribed,
    });

    expect(channel.getChannelName()).toBe(buildTasksChannelName('space-rt'));
    channel.connect();
    expect(channel.isSubscribed()).toBe(true);
    expect(onSubscribed).toHaveBeenCalledOnce();
    expect(listeners.map((l) => [l.table, l.filter])).toEqual([
      ['daily_tasks', 'space_id=eq.space-rt'],
      ['project_goals', 'space_id=eq.space-rt'],
    ]);

    const taskListener = listeners.find((l) => l.table === 'daily_tasks')!;
    const goalListener = listeners.find((l) => l.table === 'project_goals')!;

    taskListener.handler({
      eventType: 'INSERT',
      new: { id: 't-1', space_id: 'space-rt', user_id: 'u2', title: 'Hi', shared_with_partner: true },
    });
    taskListener.handler({
      eventType: 'DELETE',
      old: { id: 't-1', space_id: 'space-rt' },
    });
    // Cross-space row ignored defensively.
    taskListener.handler({
      eventType: 'INSERT',
      new: { id: 't-other', space_id: 'other-space', user_id: 'u2', title: 'Nope' },
    });

    goalListener.handler({
      eventType: 'UPDATE',
      new: { id: 'g-1', space_id: 'space-rt', user_id: 'u2', title: 'Goal', progress_pct: 50 },
    });
    goalListener.handler({
      eventType: 'DELETE',
      old: { id: 'g-1', space_id: 'space-rt' },
    });

    expect(taskEvents).toEqual([
      { eventType: 'INSERT', id: 't-1' },
      { eventType: 'DELETE', id: 't-1' },
    ]);
    expect(goalEvents).toEqual([
      { eventType: 'UPDATE', id: 'g-1' },
      { eventType: 'DELETE', id: 'g-1' },
    ]);

    channel.disconnect();
    expect(channel.isSubscribed()).toBe(false);
    expect(removeChannel).toHaveBeenCalledOnce();
  });
});
