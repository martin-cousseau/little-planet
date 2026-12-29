import { create } from 'zustand';
import {
  applyDailyTasksClearReward,
  applyGoalCompletedReward,
  applyTaskCompletedReward,
  getSpaceBalance,
  GOAL_CREATED_COIN_REWARD,
  usePlanetRewardsStore,
} from '@/features/rewards/checkinRewards';
import { LOCAL_OWNER, newId, syncMessage } from '@/features/shared/sync';
import {
  applyGoalSharingToTasks,
  computeGoalProgress,
  computeNextStreak,
  DAILY_TASKS_CLEAR_MIN_COMPLETED,
  EMOJI_MAX_LENGTH,
  formatLocalDate,
  getTodayIncompleteCount,
  GOAL_CATEGORY_MAX_LENGTH,
  GOAL_COMPLETED_MIN_AGE_MS,
  GOAL_COMPLETED_MIN_TASKS,
  GOAL_TITLE_MAX_LENGTH,
  isRowVisibleToUser,
  resolveTaskSharing,
  selectTodayCompletedTasks,
  TASK_TITLE_MAX_LENGTH,
} from '@/features/tasks/helpers';
import {
  decideAddTaskSounds,
  decideToggleFollowupSounds,
  decideToggleImmediateSounds,
  playTaskSounds,
} from '@/features/tasks/taskSounds';
import {
  DEFAULT_GOAL_COLOR_TOKEN,
  DEFAULT_GOAL_EMOJI,
  isColorToken,
  resolveColorToken,
} from '@/features/tasks/palette';
import {
  isNotConfigured,
  normalizeDailyTaskRow,
  normalizeProjectGoalRow,
  type ColorToken,
  type DailyTask,
  type GoalStatus,
  type ProjectGoal,
  type ToggleDailyTaskResult,
} from '@/lib/supabase/client';
import { goalsApi, tasksApi, type FeatureScope } from '@/lib/supabase/features';
import { useWorldStore } from '@/store/worldStore';

export interface CreateTaskInput {
  title: string;
  goal_id?: string | null;
  emoji?: string | null;
  color_token?: ColorToken | null;
  /** Defaults to `formatLocalDate()` when standalone (`goal_id` is null). */
  scheduled_date?: string | null;
  /** Defaults to `false` when standalone; strictly inherited from parent goal when linked. */
  shared_with_partner?: boolean;
  sort_order?: number;
}

export type UpdateTaskPatch = Partial<
  Pick<
    DailyTask,
    'title' | 'emoji' | 'color_token' | 'scheduled_date' | 'shared_with_partner' | 'goal_id' | 'sort_order'
  >
>;

export interface CreateGoalInput {
  title: string;
  category?: string;
  status?: GoalStatus;
  progress_pct?: number;
  target_date?: string | null;
  shared_with_partner?: boolean;
  emoji?: string;
  color_token?: ColorToken;
}

export type UpdateGoalPatch = Partial<
  Pick<
    ProjectGoal,
    'title' | 'category' | 'status' | 'progress_pct' | 'target_date' | 'shared_with_partner' | 'emoji' | 'color_token'
  >
>;

export interface TaskRewardEvent {
  id: number;
  taskId: string;
  totalDelta: number;
  taskCoins: number;
  goalCoins: number;
  allClearCoins: number;
  capReached: boolean;
  newBalance: number;
  goalJustCompleted: boolean;
  streakPitch: number;
}

export type RealtimeEventType = 'INSERT' | 'UPDATE' | 'DELETE';

export interface CoinsBreakdownToday {
  taskCoins: number;
  goalCoins: number;
  allClearCoins: number;
  goalCreatedCoins: number;
}

export interface TasksStoreState {
  spaceId: string | null;
  userId: string | null;
  ownerId: string;
  status: 'idle' | 'loading' | 'ready';
  notice: string | null;

  tasksById: Record<string, DailyTask>;
  goalsById: Record<string, ProjectGoal>;
  /** Per-row in-flight mutation locks used for Realtime echo suppression. */
  pendingTaskIds: Record<string, true>;
  pendingGoalIds: Record<string, true>;

  isQuickAddOpen: boolean;
  streakCount: number;
  lastCheckAtMs: number;
  coinsEarnedToday: number;
  coinsEarnedDate: string | null;
  coinsBreakdownToday: CoinsBreakdownToday;
  dailyTaskCapReached: boolean;
  lastRewardEvent: TaskRewardEvent | null;
}

export interface TasksStoreActions {
  // Lifecycle & Hydration
  hydrate: (scope: Pick<FeatureScope, 'spaceId' | 'userId'>) => Promise<void>;
  hydrateForSpace: (spaceId: string | null, userId?: string | null) => Promise<void>;
  refresh: () => Promise<void>;
  reset: () => void;

  // Realtime sync (with echo suppression & client-side privacy eviction)
  applyTaskRealtimeEvent: (
    eventType: RealtimeEventType,
    row: DailyTask | Pick<DailyTask, 'id'>,
    currentUserId?: string,
  ) => void;
  applyGoalRealtimeEvent: (
    eventType: RealtimeEventType,
    row: ProjectGoal | Pick<ProjectGoal, 'id'>,
    currentUserId?: string,
  ) => void;
  /** Spec 5.1 alias for `applyTaskRealtimeEvent`. */
  applyRealtimeTaskEvent: (
    eventType: RealtimeEventType,
    row: DailyTask | Pick<DailyTask, 'id'>,
    currentUserId?: string,
  ) => void;
  /** Spec 5.1 alias for `applyGoalRealtimeEvent`. */
  applyRealtimeGoalEvent: (
    eventType: RealtimeEventType,
    row: ProjectGoal | Pick<ProjectGoal, 'id'>,
    currentUserId?: string,
  ) => void;

  // Task CRUD & Optimistic Toggle
  addTask: (draft: CreateTaskInput) => Promise<DailyTask | null>;
  toggleTask: (
    taskId: string,
    completed?: boolean,
    localDate?: string,
  ) => Promise<ToggleDailyTaskResult | null>;
  updateTask: (taskId: string, patch: UpdateTaskPatch) => Promise<boolean>;
  deleteTask: (taskId: string) => Promise<boolean>;
  reorderTasks: (orderedTaskIds: readonly string[]) => Promise<boolean>;
  attachTaskToGoal: (taskId: string, goalId: string | null) => Promise<boolean>;
  detachTaskFromGoal: (taskId: string) => Promise<boolean>;

  // Goal CRUD
  createGoal: (draft: CreateGoalInput) => Promise<ProjectGoal | null>;
  updateGoal: (goalId: string, patch: UpdateGoalPatch) => Promise<boolean>;
  deleteGoal: (goalId: string) => Promise<boolean>;

  // UI & notice helpers
  setQuickAddOpen: (open: boolean) => void;
  toggleQuickAdd: () => void;
  setNotice: (notice: string | null) => void;
  clearLastRewardEvent: () => void;
}

export type TasksStore = TasksStoreState & TasksStoreActions;

const NO_SCOPE: FeatureScope = { spaceId: null, userId: null, worldId: null };

const EMPTY_COINS_BREAKDOWN: CoinsBreakdownToday = {
  taskCoins: 0,
  goalCoins: 0,
  allClearCoins: 0,
  goalCreatedCoins: 0,
};

function initialState(): TasksStoreState {
  return {
    spaceId: null,
    userId: null,
    ownerId: LOCAL_OWNER,
    status: 'idle',
    notice: null,
    tasksById: {},
    goalsById: {},
    pendingTaskIds: {},
    pendingGoalIds: {},
    isQuickAddOpen: false,
    streakCount: 0,
    lastCheckAtMs: 0,
    coinsEarnedToday: 0,
    coinsEarnedDate: null,
    coinsBreakdownToday: { ...EMPTY_COINS_BREAKDOWN },
    dailyTaskCapReached: false,
    lastRewardEvent: null,
  };
}

function clampProgress(value: number): number {
  return Math.min(100, Math.max(0, Math.round(value)));
}

function cleanOptionalEmoji(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, EMOJI_MAX_LENGTH);
}

function cleanGoalEmoji(value: string | null | undefined): string {
  return cleanOptionalEmoji(value) ?? DEFAULT_GOAL_EMOJI;
}

function cleanOptionalDate(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function nextSortOrder(tasksById: Readonly<Record<string, DailyTask>>, goalId: string | null): number {
  let maxOrder = -1;
  for (const task of Object.values(tasksById)) {
    if (task.goal_id === goalId && task.sort_order > maxOrder) {
      maxOrder = task.sort_order;
    }
  }
  return maxOrder + 1;
}

function linkedTasksFor(
  tasksById: Readonly<Record<string, DailyTask>>,
  goalId: string,
): DailyTask[] {
  const list: DailyTask[] = [];
  for (const task of Object.values(tasksById)) {
    if (task.goal_id === goalId) list.push(task);
  }
  return list;
}

function recomputeGoalRecord(
  goal: ProjectGoal,
  tasksById: Readonly<Record<string, DailyTask>>,
  actorId: string,
  nowIso: string,
): { goal: ProjectGoal; justCompleted: boolean } {
  const linked = linkedTasksFor(tasksById, goal.id);
  const computed = computeGoalProgress(goal, linked, { actorId, nowIso });
  if (!computed.isTaskDriven) {
    return { goal, justCompleted: false };
  }
  return {
    goal: {
      ...goal,
      progress_pct: computed.progress_pct,
      status: computed.status,
      completed_at: computed.completed_at,
      completed_by: computed.completed_by,
      updated_at: nowIso,
    },
    justCompleted: computed.justCompleted,
  };
}

function isLiveScope(scope: FeatureScope): scope is { spaceId: string; userId: string; worldId: null } {
  return Boolean(scope.spaceId && scope.userId);
}

export const useTasksStore = create<TasksStore>()((set, get) => {
  let scope: FeatureScope = NO_SCOPE;
  let session = 0;
  let revision = 0;
  let rewardEventSeq = 0;
  const pendingTaskCounts = new Map<string, number>();
  const pendingGoalCounts = new Map<string, number>();
  const mutatedTaskRevisions = new Map<string, number>();
  const mutatedGoalRevisions = new Map<string, number>();

  function markMutated(taskIds: readonly string[], goalIds: readonly string[]) {
    revision++;
    for (const id of taskIds) mutatedTaskRevisions.set(id, revision);
    for (const id of goalIds) mutatedGoalRevisions.set(id, revision);
  }

  function retainPendingTasks(ids: readonly string[]) {
    if (ids.length === 0) return;
    set((state) => {
      const next = { ...state.pendingTaskIds };
      for (const id of ids) {
        pendingTaskCounts.set(id, (pendingTaskCounts.get(id) ?? 0) + 1);
        next[id] = true;
      }
      return { pendingTaskIds: next };
    });
  }

  function releasePendingTasks(ids: readonly string[]) {
    if (ids.length === 0) return;
    set((state) => {
      const next = { ...state.pendingTaskIds };
      let changed = false;
      for (const id of ids) {
        const remaining = (pendingTaskCounts.get(id) ?? 1) - 1;
        if (remaining <= 0) {
          pendingTaskCounts.delete(id);
          if (id in next) {
            delete next[id];
            changed = true;
          }
        } else {
          pendingTaskCounts.set(id, remaining);
        }
      }
      return changed ? { pendingTaskIds: next } : {};
    });
  }

  function retainPendingGoals(ids: readonly string[]) {
    if (ids.length === 0) return;
    set((state) => {
      const next = { ...state.pendingGoalIds };
      for (const id of ids) {
        pendingGoalCounts.set(id, (pendingGoalCounts.get(id) ?? 0) + 1);
        next[id] = true;
      }
      return { pendingGoalIds: next };
    });
  }

  function releasePendingGoals(ids: readonly string[]) {
    if (ids.length === 0) return;
    set((state) => {
      const next = { ...state.pendingGoalIds };
      let changed = false;
      for (const id of ids) {
        const remaining = (pendingGoalCounts.get(id) ?? 1) - 1;
        if (remaining <= 0) {
          pendingGoalCounts.delete(id);
          if (id in next) {
            delete next[id];
            changed = true;
          }
        } else {
          pendingGoalCounts.set(id, remaining);
        }
      }
      return changed ? { pendingGoalIds: next } : {};
    });
  }

  function recordTodayCoins(
    localDate: string,
    delta: Partial<CoinsBreakdownToday>,
  ) {
    const addTask = delta.taskCoins ?? 0;
    const addGoal = delta.goalCoins ?? 0;
    const addClear = delta.allClearCoins ?? 0;
    const addCreated = delta.goalCreatedCoins ?? 0;
    const totalAdd = addTask + addGoal + addClear + addCreated;
    if (totalAdd <= 0) return;

    set((curr) => {
      const sameDay = curr.coinsEarnedDate === localDate;
      const prevEarned = sameDay ? curr.coinsEarnedToday : 0;
      const prevBreakdown = sameDay ? curr.coinsBreakdownToday : EMPTY_COINS_BREAKDOWN;
      return {
        coinsEarnedDate: localDate,
        coinsEarnedToday: prevEarned + totalAdd,
        coinsBreakdownToday: {
          taskCoins: prevBreakdown.taskCoins + addTask,
          goalCoins: prevBreakdown.goalCoins + addGoal,
          allClearCoins: prevBreakdown.allClearCoins + addClear,
          goalCreatedCoins: prevBreakdown.goalCreatedCoins + addCreated,
        },
        dailyTaskCapReached: sameDay && curr.dailyTaskCapReached,
      };
    });
  }

  function applyLocalToggleRewards(params: {
    task: DailyTask;
    goal: ProjectGoal | null;
    goalJustCompleted: boolean;
    completed: boolean;
    localDate: string;
    nowIso: string;
    streakPitch: number;
  }): ToggleDailyTaskResult {
    const { task, goal, goalJustCompleted, completed, localDate, nowIso, streakPitch } = params;
    const effectiveSpace = scope.spaceId ?? LOCAL_OWNER;
    const effectiveUser = get().ownerId;

    const rewardsState = usePlanetRewardsStore.getState();
    let ledger = rewardsState.localLedger;
    let taskCoins = 0;
    let goalCoins = 0;
    let allClearCoins = 0;
    let capReached = false;

    if (completed) {
      const taskAward = applyTaskCompletedReward(ledger, {
        spaceId: effectiveSpace,
        userId: effectiveUser,
        taskId: task.id,
        createdAt: nowIso,
      });
      ledger = taskAward.ledger;
      taskCoins = taskAward.delta;
      capReached = taskAward.capReached;

      if (goal && goalJustCompleted) {
        const linked = linkedTasksFor(get().tasksById, goal.id);
        const completedLinked = linked.filter((item) => item.is_completed).length;
        const createdMs = Date.parse(goal.created_at);
        const nowMs = Date.parse(nowIso);
        const oldEnough = Number.isFinite(createdMs) && nowMs - createdMs >= GOAL_COMPLETED_MIN_AGE_MS;
        const eligible =
          goal.status === 'done' &&
          goal.progress_pct === 100 &&
          (completedLinked >= GOAL_COMPLETED_MIN_TASKS || oldEnough);

        const goalAward = applyGoalCompletedReward(ledger, {
          spaceId: effectiveSpace,
          userId: effectiveUser,
          goalId: goal.id,
          eligible,
          createdAt: nowIso,
        });
        ledger = goalAward.ledger;
        goalCoins = goalAward.delta;
      }

      const allTasks = Object.values(get().tasksById);
      const remainingToday = allTasks.filter(
        (item) =>
          isRowVisibleToUser(item, effectiveUser) &&
          !item.is_completed &&
          item.scheduled_date !== null &&
          item.scheduled_date <= localDate,
      ).length;

      const cutoffMs = Date.parse(nowIso) - 24 * 60 * 60 * 1000;
      const completedLast24h = allTasks.filter((item) => {
        if (!item.is_completed || item.completed_by !== effectiveUser || !item.completed_at) {
          return false;
        }
        const ts = Date.parse(item.completed_at);
        return Number.isFinite(ts) && ts >= cutoffMs;
      }).length;

      const clearAward = applyDailyTasksClearReward(ledger, {
        spaceId: effectiveSpace,
        userId: effectiveUser,
        localDate,
        criteriaMet: remainingToday === 0 && completedLast24h >= DAILY_TASKS_CLEAR_MIN_COMPLETED,
        createdAt: nowIso,
      });
      ledger = clearAward.ledger;
      allClearCoins = clearAward.delta;
    }

    const totalDelta = taskCoins + goalCoins + allClearCoins;
    const newBalance = getSpaceBalance(ledger, effectiveSpace);

    usePlanetRewardsStore.getState().syncTaskToggleRewards({
      totalDelta,
      taskCoins,
      goalCoins,
      allClearCoins,
      newBalance,
      localDate,
      localLedger: ledger,
      mode: 'local',
    });

    const state = get();
    const sameDay = state.coinsEarnedDate === localDate;
    const prevEarned = sameDay ? state.coinsEarnedToday : 0;
    const prevBreakdown = sameDay ? state.coinsBreakdownToday : EMPTY_COINS_BREAKDOWN;
    const nextRewardEvent: TaskRewardEvent | null =
      totalDelta > 0
        ? {
            id: ++rewardEventSeq,
            taskId: task.id,
            totalDelta,
            taskCoins,
            goalCoins,
            allClearCoins,
            capReached,
            newBalance,
            goalJustCompleted,
            streakPitch,
          }
        : state.lastRewardEvent;

    set({
      coinsEarnedDate: localDate,
      coinsEarnedToday: prevEarned + totalDelta,
      coinsBreakdownToday: {
        taskCoins: prevBreakdown.taskCoins + taskCoins,
        goalCoins: prevBreakdown.goalCoins + goalCoins,
        allClearCoins: prevBreakdown.allClearCoins + allClearCoins,
        goalCreatedCoins: prevBreakdown.goalCreatedCoins,
      },
      dailyTaskCapReached: capReached || (sameDay && state.dailyTaskCapReached),
      lastRewardEvent: nextRewardEvent,
    });

    return {
      task: {
        id: task.id,
        is_completed: task.is_completed,
        completed_at: task.completed_at,
        completed_by: task.completed_by,
        updated_at: task.updated_at,
      },
      goal: goal
        ? {
            id: goal.id,
            progress_pct: goal.progress_pct,
            status: goal.status,
            completed_at: goal.completed_at ?? null,
            completed_by: goal.completed_by ?? null,
            just_completed: goalJustCompleted,
          }
        : null,
      rewards: {
        total_delta: totalDelta,
        task_coins: taskCoins,
        goal_coins: goalCoins,
        all_clear_coins: allClearCoins,
        cap_reached: capReached,
        new_balance: newBalance,
      },
    };
  }

  function applyTaskRealtime(
    eventType: RealtimeEventType,
    rawRow: DailyTask | Pick<DailyTask, 'id'>,
    currentUserId?: string,
  ) {
    if (!rawRow?.id) return;
    const state = get();
    // Echo suppression while a local mutation on this row is still in flight.
    if (state.pendingTaskIds[rawRow.id]) return;

    if (eventType === 'DELETE') {
      if (!(rawRow.id in state.tasksById)) return;
      const nextTasks = { ...state.tasksById };
      delete nextTasks[rawRow.id];
      set({ tasksById: nextTasks });
      return;
    }

    const row = normalizeDailyTaskRow(rawRow as unknown as Record<string, unknown>);
    if (state.spaceId && row.space_id && row.space_id !== state.spaceId) return;

    const viewerId = currentUserId ?? state.ownerId;
    if (!isRowVisibleToUser(row, viewerId)) {
      // Client-side privacy eviction when a partner privatizes a row.
      if (row.id in state.tasksById) {
        const nextTasks = { ...state.tasksById };
        delete nextTasks[row.id];
        set({ tasksById: nextTasks });
      }
      return;
    }

    set({
      tasksById: {
        ...state.tasksById,
        [row.id]: row,
      },
    });
  }

  function applyGoalRealtime(
    eventType: RealtimeEventType,
    rawRow: ProjectGoal | Pick<ProjectGoal, 'id'>,
    currentUserId?: string,
  ) {
    if (!rawRow?.id) return;
    const state = get();
    if (state.pendingGoalIds[rawRow.id]) return;

    if (eventType === 'DELETE') {
      if (!(rawRow.id in state.goalsById)) return;
      const nextGoals = { ...state.goalsById };
      delete nextGoals[rawRow.id];
      set({ goalsById: nextGoals });
      return;
    }

    const row = normalizeProjectGoalRow(rawRow as unknown as Record<string, unknown>);
    if (state.spaceId && row.space_id && row.space_id !== state.spaceId) return;

    const viewerId = currentUserId ?? state.ownerId;
    if (!isRowVisibleToUser(row, viewerId)) {
      const nextGoals = { ...state.goalsById };
      let goalsChanged = false;
      if (row.id in nextGoals) {
        delete nextGoals[row.id];
        goalsChanged = true;
      }

      // Evict any cached child tasks from the privatized partner goal.
      const nextTasks = { ...state.tasksById };
      let tasksChanged = false;
      for (const [taskId, task] of Object.entries(state.tasksById)) {
        if (task.goal_id === row.id && task.user_id !== viewerId) {
          delete nextTasks[taskId];
          tasksChanged = true;
        }
      }

      if (goalsChanged || tasksChanged) {
        set({
          ...(goalsChanged ? { goalsById: nextGoals } : {}),
          ...(tasksChanged ? { tasksById: nextTasks } : {}),
        });
      }
      return;
    }

    set({
      goalsById: {
        ...state.goalsById,
        [row.id]: row,
      },
    });
  }

  return {
    ...initialState(),

    async hydrate(nextScope) {
      const nextSpaceId = nextScope.spaceId ?? null;
      const nextUserId = nextScope.userId ?? null;
      if (nextSpaceId !== scope.spaceId || nextUserId !== scope.userId) {
        session++;
        revision++;
        pendingTaskCounts.clear();
        pendingGoalCounts.clear();
        mutatedTaskRevisions.clear();
        mutatedGoalRevisions.clear();
        scope = { spaceId: nextSpaceId, userId: nextUserId, worldId: null };
        set({
          ...initialState(),
          spaceId: nextSpaceId,
          userId: nextUserId,
          ownerId: nextUserId ?? LOCAL_OWNER,
        });
      }
      await get().refresh();
    },

    async hydrateForSpace(spaceId, userId) {
      const resolvedUserId =
        userId !== undefined
          ? userId
          : (useWorldStore.getState().userId ?? get().userId ?? null);
      await get().hydrate({ spaceId, userId: resolvedUserId });
    },

    async refresh() {
      const target = scope;
      if (!isLiveScope(target)) {
        set({ status: 'ready' });
        return;
      }
      const mine = session;
      const before = revision;
      if (get().status === 'idle') set({ status: 'loading' });

      try {
        const [tasks, goals] = await Promise.all([
          tasksApi.list(target),
          tasksApi.listGoals(target),
        ]);
        if (mine !== session) return;

        // If a local mutation started while loading, preserve pending rows.
        const current = get();
        const tasksById: Record<string, DailyTask> = {};
        for (const task of tasks) {
          if (isRowVisibleToUser(task, current.ownerId)) {
            tasksById[task.id] = task;
          }
        }
        const goalsById: Record<string, ProjectGoal> = {};
        for (const goal of goals) {
          if (isRowVisibleToUser(goal, current.ownerId)) {
            goalsById[goal.id] = goal;
          }
        }

        if (before !== revision) {
          const protectedTaskIds = new Set(Object.keys(current.pendingTaskIds));
          for (const [taskId, rev] of mutatedTaskRevisions) {
            if (rev > before) protectedTaskIds.add(taskId);
          }
          for (const taskId of protectedTaskIds) {
            const localTask = current.tasksById[taskId];
            if (localTask) tasksById[taskId] = localTask;
            else delete tasksById[taskId];
          }

          const protectedGoalIds = new Set(Object.keys(current.pendingGoalIds));
          for (const [goalId, rev] of mutatedGoalRevisions) {
            if (rev > before) protectedGoalIds.add(goalId);
          }
          for (const goalId of protectedGoalIds) {
            const localGoal = current.goalsById[goalId];
            if (localGoal) goalsById[goalId] = localGoal;
            else delete goalsById[goalId];
          }
        }

        set({
          tasksById,
          goalsById,
          status: 'ready',
          notice: null,
        });
      } catch (error) {
        if (mine !== session) return;
        if (isNotConfigured(error)) {
          set({ status: 'ready', notice: null });
          return;
        }
        set({
          status: 'ready',
          notice: syncMessage(error, 'Tasks couldn’t be loaded.'),
        });
      }
    },

    reset() {
      session++;
      revision++;
      scope = NO_SCOPE;
      pendingTaskCounts.clear();
      pendingGoalCounts.clear();
      mutatedTaskRevisions.clear();
      mutatedGoalRevisions.clear();
      set(initialState());
    },

    applyTaskRealtimeEvent: applyTaskRealtime,
    applyGoalRealtimeEvent: applyGoalRealtime,
    applyRealtimeTaskEvent: applyTaskRealtime,
    applyRealtimeGoalEvent: applyGoalRealtime,

    async addTask(draft) {
      const title = draft.title.trim().slice(0, TASK_TITLE_MAX_LENGTH);
      if (!title) {
        set({ notice: 'Give the task a title.' });
        return null;
      }

      const mine = session;
      const target = scope;
      const state = get();
      const nowIso = new Date().toISOString();
      const goalId = draft.goal_id ?? null;
      const parentGoal = goalId ? state.goalsById[goalId] ?? null : null;

      if (goalId && !parentGoal) {
        set({ notice: 'Target goal was not found.' });
        return null;
      }

      const scheduledDate =
        goalId === null
          ? (draft.scheduled_date ?? formatLocalDate())
          : (draft.scheduled_date ?? null);
      const shared = resolveTaskSharing(
        { shared_with_partner: Boolean(draft.shared_with_partner) },
        parentGoal,
      );
      const colorToken =
        draft.color_token === undefined
          ? (parentGoal?.color_token ?? null)
          : draft.color_token !== null && isColorToken(draft.color_token)
            ? draft.color_token
            : null;

      const task: DailyTask = {
        id: newId(),
        space_id: target.spaceId ?? LOCAL_OWNER,
        user_id: state.ownerId,
        goal_id: goalId,
        title,
        emoji: cleanOptionalEmoji(draft.emoji),
        color_token: colorToken,
        scheduled_date: scheduledDate,
        is_completed: false,
        completed_at: null,
        completed_by: null,
        shared_with_partner: shared,
        sort_order: draft.sort_order ?? nextSortOrder(state.tasksById, goalId),
        created_at: nowIso,
        updated_at: nowIso,
      };

      const prevGoal = parentGoal;
      const nextTasksById = { ...state.tasksById, [task.id]: task };
      const nextGoalsById = { ...state.goalsById };
      if (parentGoal) {
        const updatedGoal = recomputeGoalRecord(parentGoal, nextTasksById, state.ownerId, nowIso);
        nextGoalsById[parentGoal.id] = updatedGoal.goal;
      }

      markMutated([task.id], parentGoal ? [parentGoal.id] : []);
      set({
        tasksById: nextTasksById,
        goalsById: nextGoalsById,
        notice: null,
      });

      playTaskSounds(decideAddTaskSounds(true));

      if (!isLiveScope(target)) {
        return task;
      }

      retainPendingTasks([task.id]);
      if (parentGoal) retainPendingGoals([parentGoal.id]);

      try {
        const saved = await tasksApi.insert(target, task);
        if (mine !== session) return null;
        set((curr) => ({
          tasksById: {
            ...curr.tasksById,
            [saved.id]: saved,
          },
        }));
        return saved;
      } catch (error) {
        if (mine === session) {
          set((curr) => {
            const rolledTasks = { ...curr.tasksById };
            delete rolledTasks[task.id];
            const rolledGoals = { ...curr.goalsById };
            if (prevGoal) rolledGoals[prevGoal.id] = prevGoal;
            return {
              tasksById: rolledTasks,
              goalsById: rolledGoals,
              notice: syncMessage(error, 'That task wasn’t saved.'),
            };
          });
        }
        return null;
      } finally {
        if (mine === session) {
          releasePendingTasks([task.id]);
          if (parentGoal) releasePendingGoals([parentGoal.id]);
        }
      }
    },

    async toggleTask(taskId, completed, localDate) {
      const state = get();
      const prevTask = state.tasksById[taskId];
      if (!prevTask) return null;

      const nextCompleted = completed ?? !prevTask.is_completed;
      const wasCompleted = prevTask.is_completed;
      const stateChanged = nextCompleted !== wasCompleted;
      const resolvedLocalDate = localDate ?? formatLocalDate();
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const actorId = state.ownerId;
      const prevGoal = prevTask.goal_id ? state.goalsById[prevTask.goal_id] ?? null : null;
      const prevGoalProgressPct = prevGoal ? prevGoal.progress_pct : null;
      const prevTodayRemaining = getTodayIncompleteCount(
        Object.values(state.tasksById).filter((item) => isRowVisibleToUser(item, actorId)),
        resolvedLocalDate,
      );

      let nextStreakCount = state.streakCount;
      let nextLastCheckAtMs = state.lastCheckAtMs;
      let streakPitch = 1.0;

      if (nextCompleted && !prevTask.is_completed) {
        const streak = computeNextStreak(state.streakCount, state.lastCheckAtMs, nowMs);
        nextStreakCount = streak.streakCount;
        nextLastCheckAtMs = nowMs;
        streakPitch = streak.pitch;
      }

      const optimisticTask: DailyTask = {
        ...prevTask,
        is_completed: nextCompleted,
        completed_at: nextCompleted ? (prevTask.is_completed ? prevTask.completed_at : nowIso) : null,
        completed_by: nextCompleted ? (prevTask.is_completed ? prevTask.completed_by : actorId) : null,
        updated_at: nowIso,
      };

      const nextTasksById: Record<string, DailyTask> = {
        ...state.tasksById,
        [taskId]: optimisticTask,
      };

      let optimisticGoal = prevGoal;
      let goalJustCompleted = false;
      const nextGoalsById = { ...state.goalsById };
      if (prevGoal) {
        const computed = recomputeGoalRecord(prevGoal, nextTasksById, actorId, nowIso);
        optimisticGoal = computed.goal;
        goalJustCompleted = computed.justCompleted;
        nextGoalsById[prevGoal.id] = optimisticGoal;
      }

      const mine = session;
      const target = scope;
      markMutated([taskId], prevGoal ? [prevGoal.id] : []);

      set({
        tasksById: nextTasksById,
        goalsById: nextGoalsById,
        streakCount: nextStreakCount,
        lastCheckAtMs: nextLastCheckAtMs,
        notice: null,
      });

      if (stateChanged) {
        playTaskSounds(
          decideToggleImmediateSounds({
            wasCompleted,
            nextCompleted,
            streakPitch,
          }),
        );
      }

      const fireCheckFollowupSounds = (toggleResult: ToggleDailyTaskResult) => {
        if (!stateChanged || !nextCompleted) return;
        const curr = get();
        const visibleTasks = Object.values(curr.tasksById).filter((item) =>
          isRowVisibleToUser(item, actorId),
        );
        const nextTodayRemaining = getTodayIncompleteCount(visibleTasks, resolvedLocalDate);
        const nextTodayCompleted = selectTodayCompletedTasks(
          visibleTasks,
          resolvedLocalDate,
        ).length;
        const becameAllClear =
          prevTodayRemaining > 0 &&
          nextTodayRemaining === 0 &&
          nextTodayCompleted >= DAILY_TASKS_CLEAR_MIN_COMPLETED;

        playTaskSounds(
          decideToggleFollowupSounds({
            taskCoins: toggleResult.rewards.task_coins,
            goalCoins: toggleResult.rewards.goal_coins,
            allClearCoins: toggleResult.rewards.all_clear_coins,
            prevGoalProgressPct,
            nextGoalProgressPct: toggleResult.goal ? toggleResult.goal.progress_pct : null,
            goalJustCompleted: Boolean(toggleResult.goal?.just_completed),
            becameAllClear,
          }),
        );
      };

      if (!isLiveScope(target)) {
        const localResult = applyLocalToggleRewards({
          task: optimisticTask,
          goal: optimisticGoal,
          goalJustCompleted,
          completed: nextCompleted,
          localDate: resolvedLocalDate,
          nowIso,
          streakPitch,
        });
        fireCheckFollowupSounds(localResult);
        return localResult;
      }

      retainPendingTasks([taskId]);
      if (prevGoal) retainPendingGoals([prevGoal.id]);

      try {
        const result = await tasksApi.toggle(target, taskId, nextCompleted, resolvedLocalDate);
        if (mine !== session) return null;

        // Never mint local preview coins for a live signed-in scope when the RPC returns null.
        if (!result) {
          set((curr) => {
            const rolledTasks = {
              ...curr.tasksById,
              [taskId]: prevTask,
            };
            const rolledGoals = { ...curr.goalsById };
            if (prevGoal) {
              rolledGoals[prevGoal.id] = prevGoal;
            }
            return {
              tasksById: rolledTasks,
              goalsById: rolledGoals,
              notice: 'That task update wasn’t saved. Check your connection and try again.',
            };
          });
          void usePlanetRewardsStore.getState().invalidate(target.spaceId ?? undefined);
          return null;
        }

        // Reconcile server-authoritative task, goal, and rewards.
        set((curr) => {
          const existingTask = curr.tasksById[taskId] ?? optimisticTask;
          const reconciledTask: DailyTask = {
            ...existingTask,
            is_completed: result.task.is_completed,
            completed_at: result.task.completed_at,
            completed_by: result.task.completed_by,
            updated_at: result.task.updated_at,
          };

          const reconciledGoals = { ...curr.goalsById };
          if (result.goal && reconciledGoals[result.goal.id]) {
            reconciledGoals[result.goal.id] = {
              ...reconciledGoals[result.goal.id]!,
              progress_pct: result.goal.progress_pct,
              status: result.goal.status,
              completed_at: result.goal.completed_at,
              completed_by: result.goal.completed_by,
              updated_at: result.task.updated_at,
            };
          }

          const sameDay = curr.coinsEarnedDate === resolvedLocalDate;
          const prevEarned = sameDay ? curr.coinsEarnedToday : 0;
          const prevBreakdown = sameDay ? curr.coinsBreakdownToday : EMPTY_COINS_BREAKDOWN;
          const totalDelta = result.rewards.total_delta;
          const nextRewardEvent: TaskRewardEvent | null =
            totalDelta > 0
              ? {
                  id: ++rewardEventSeq,
                  taskId,
                  totalDelta,
                  taskCoins: result.rewards.task_coins,
                  goalCoins: result.rewards.goal_coins,
                  allClearCoins: result.rewards.all_clear_coins,
                  capReached: result.rewards.cap_reached,
                  newBalance: result.rewards.new_balance,
                  goalJustCompleted: Boolean(result.goal?.just_completed),
                  streakPitch,
                }
              : curr.lastRewardEvent;

          return {
            tasksById: {
              ...curr.tasksById,
              [taskId]: reconciledTask,
            },
            goalsById: reconciledGoals,
            coinsEarnedDate: resolvedLocalDate,
            coinsEarnedToday: prevEarned + totalDelta,
            coinsBreakdownToday: {
              taskCoins: prevBreakdown.taskCoins + result.rewards.task_coins,
              goalCoins: prevBreakdown.goalCoins + result.rewards.goal_coins,
              allClearCoins: prevBreakdown.allClearCoins + result.rewards.all_clear_coins,
              goalCreatedCoins: prevBreakdown.goalCreatedCoins,
            },
            dailyTaskCapReached:
              result.rewards.cap_reached || (sameDay && curr.dailyTaskCapReached),
            lastRewardEvent: nextRewardEvent,
          };
        });

        usePlanetRewardsStore.getState().syncTaskToggleRewards({
          totalDelta: result.rewards.total_delta,
          taskCoins: result.rewards.task_coins,
          goalCoins: result.rewards.goal_coins,
          allClearCoins: result.rewards.all_clear_coins,
          newBalance: result.rewards.new_balance,
          localDate: resolvedLocalDate,
          spaceId: target.spaceId,
          mode: 'remote',
        });

        fireCheckFollowupSounds(result);

        return result;
      } catch (error) {
        if (mine === session) {
          set((curr) => {
            const rolledTasks = {
              ...curr.tasksById,
              [taskId]: prevTask,
            };
            const rolledGoals = { ...curr.goalsById };
            if (prevGoal) {
              rolledGoals[prevGoal.id] = prevGoal;
            }
            return {
              tasksById: rolledTasks,
              goalsById: rolledGoals,
              notice: syncMessage(error, 'That task update wasn’t saved.'),
            };
          });
        }
        return null;
      } finally {
        if (mine === session) {
          releasePendingTasks([taskId]);
          if (prevGoal) releasePendingGoals([prevGoal.id]);
        }
      }
    },

    async updateTask(taskId, patch) {
      const state = get();
      const prevTask = state.tasksById[taskId];
      if (!prevTask) return false;

      const nextTitle =
        patch.title !== undefined ? patch.title.trim().slice(0, TASK_TITLE_MAX_LENGTH) : prevTask.title;
      if (!nextTitle) {
        set({ notice: 'Give the task a title.' });
        return false;
      }

      const nextGoalId = patch.goal_id !== undefined ? patch.goal_id : prevTask.goal_id;
      const prevGoal = prevTask.goal_id ? state.goalsById[prevTask.goal_id] ?? null : null;
      const nextGoal = nextGoalId ? state.goalsById[nextGoalId] ?? null : null;
      if (nextGoalId && !nextGoal) {
        set({ notice: 'Target goal was not found.' });
        return false;
      }

      // Enforce standalone non-owner sharing guard matching Postgres trigger.
      if (
        prevTask.goal_id === null &&
        nextGoalId === null &&
        patch.shared_with_partner !== undefined &&
        patch.shared_with_partner !== prevTask.shared_with_partner &&
        prevTask.user_id !== state.ownerId
      ) {
        set({ notice: 'Only the task creator can change sharing visibility.' });
        return false;
      }

      const nowIso = new Date().toISOString();
      const nextShared = resolveTaskSharing(
        {
          shared_with_partner:
            patch.shared_with_partner !== undefined
              ? patch.shared_with_partner
              : prevTask.shared_with_partner,
        },
        nextGoal,
      );

      let nextScheduledDate =
        patch.scheduled_date !== undefined ? patch.scheduled_date : prevTask.scheduled_date;
      if (nextGoalId === null && nextScheduledDate === null) {
        nextScheduledDate = formatLocalDate();
      }

      const nextColorToken =
        patch.color_token !== undefined
          ? patch.color_token !== null && isColorToken(patch.color_token)
            ? patch.color_token
            : null
          : prevTask.color_token;

      const nextEmoji =
        patch.emoji !== undefined ? cleanOptionalEmoji(patch.emoji) : prevTask.emoji;

      const nextTask: DailyTask = {
        ...prevTask,
        title: nextTitle,
        goal_id: nextGoalId,
        emoji: nextEmoji,
        color_token: nextColorToken,
        scheduled_date: nextScheduledDate,
        shared_with_partner: nextShared,
        sort_order: patch.sort_order !== undefined ? patch.sort_order : prevTask.sort_order,
        updated_at: nowIso,
      };

      const nextTasksById = { ...state.tasksById, [taskId]: nextTask };
      const nextGoalsById = { ...state.goalsById };
      const affectedGoalIds: string[] = [];

      if (prevGoal && prevGoal.id !== nextGoalId) {
        affectedGoalIds.push(prevGoal.id);
        nextGoalsById[prevGoal.id] = recomputeGoalRecord(
          prevGoal,
          nextTasksById,
          state.ownerId,
          nowIso,
        ).goal;
      }
      if (nextGoal && prevTask.goal_id !== nextGoalId) {
        affectedGoalIds.push(nextGoal.id);
        nextGoalsById[nextGoal.id] = recomputeGoalRecord(
          nextGoal,
          nextTasksById,
          state.ownerId,
          nowIso,
        ).goal;
      }

      const mine = session;
      const target = scope;
      markMutated([taskId], affectedGoalIds);

      set({
        tasksById: nextTasksById,
        goalsById: nextGoalsById,
        notice: null,
      });

      if (!isLiveScope(target)) return true;

      const apiPatch: Partial<DailyTask> = {};
      if (patch.title !== undefined) apiPatch.title = nextTitle;
      if (patch.emoji !== undefined) apiPatch.emoji = nextEmoji;
      if (patch.color_token !== undefined) apiPatch.color_token = nextColorToken;
      if (patch.scheduled_date !== undefined || nextScheduledDate !== prevTask.scheduled_date) {
        apiPatch.scheduled_date = nextScheduledDate;
      }
      if (patch.goal_id !== undefined) apiPatch.goal_id = nextGoalId;
      if (patch.shared_with_partner !== undefined || nextShared !== prevTask.shared_with_partner) {
        apiPatch.shared_with_partner = nextShared;
      }
      if (patch.sort_order !== undefined) apiPatch.sort_order = patch.sort_order;

      retainPendingTasks([taskId]);
      retainPendingGoals(affectedGoalIds);

      try {
        await tasksApi.update(target, taskId, apiPatch);
        return mine === session;
      } catch (error) {
        if (mine === session) {
          set((curr) => {
            const rolledGoals = { ...curr.goalsById };
            if (prevGoal) rolledGoals[prevGoal.id] = prevGoal;
            if (nextGoal) rolledGoals[nextGoal.id] = nextGoal;
            return {
              tasksById: { ...curr.tasksById, [taskId]: prevTask },
              goalsById: rolledGoals,
              notice: syncMessage(error, 'That task update wasn’t saved.'),
            };
          });
        }
        return false;
      } finally {
        if (mine === session) {
          releasePendingTasks([taskId]);
          releasePendingGoals(affectedGoalIds);
        }
      }
    },

    async deleteTask(taskId) {
      const state = get();
      const prevTask = state.tasksById[taskId];
      if (!prevTask) return false;

      const prevGoal = prevTask.goal_id ? state.goalsById[prevTask.goal_id] ?? null : null;
      const nowIso = new Date().toISOString();

      const nextTasksById = { ...state.tasksById };
      delete nextTasksById[taskId];

      const nextGoalsById = { ...state.goalsById };
      if (prevGoal) {
        nextGoalsById[prevGoal.id] = recomputeGoalRecord(
          prevGoal,
          nextTasksById,
          state.ownerId,
          nowIso,
        ).goal;
      }

      const mine = session;
      const target = scope;
      markMutated([taskId], prevGoal ? [prevGoal.id] : []);

      set({
        tasksById: nextTasksById,
        goalsById: nextGoalsById,
        notice: null,
      });

      if (!isLiveScope(target)) return true;

      retainPendingTasks([taskId]);
      if (prevGoal) retainPendingGoals([prevGoal.id]);

      try {
        await tasksApi.remove(target, taskId);
        return mine === session;
      } catch (error) {
        if (mine === session) {
          set((curr) => {
            const rolledGoals = { ...curr.goalsById };
            if (prevGoal) rolledGoals[prevGoal.id] = prevGoal;
            return {
              tasksById: { ...curr.tasksById, [taskId]: prevTask },
              goalsById: rolledGoals,
              notice: syncMessage(error, 'That task couldn’t be removed.'),
            };
          });
        }
        return false;
      } finally {
        if (mine === session) {
          releasePendingTasks([taskId]);
          if (prevGoal) releasePendingGoals([prevGoal.id]);
        }
      }
    },

    async reorderTasks(orderedTaskIds) {
      const state = get();
      const updates: { id: string; prevOrder: number; nextOrder: number }[] = [];
      orderedTaskIds.forEach((id, index) => {
        const existing = state.tasksById[id];
        if (existing && existing.sort_order !== index) {
          updates.push({ id, prevOrder: existing.sort_order, nextOrder: index });
        }
      });
      if (updates.length === 0) return true;

      const nowIso = new Date().toISOString();
      const nextTasksById = { ...state.tasksById };
      for (const item of updates) {
        nextTasksById[item.id] = {
          ...nextTasksById[item.id]!,
          sort_order: item.nextOrder,
          updated_at: nowIso,
        };
      }

      const mine = session;
      const target = scope;
      markMutated(
        updates.map((item) => item.id),
        [],
      );
      set({ tasksById: nextTasksById, notice: null });

      if (!isLiveScope(target)) return true;

      const affectedIds = updates.map((item) => item.id);
      retainPendingTasks(affectedIds);

      try {
        await Promise.all(
          updates.map((item) => tasksApi.update(target, item.id, { sort_order: item.nextOrder })),
        );
        return mine === session;
      } catch (error) {
        if (mine === session) {
          set((curr) => {
            const rolled = { ...curr.tasksById };
            for (const item of updates) {
              const row = rolled[item.id];
              if (row) rolled[item.id] = { ...row, sort_order: item.prevOrder };
            }
            return {
              tasksById: rolled,
              notice: syncMessage(error, 'Task order wasn’t saved.'),
            };
          });
        }
        return false;
      } finally {
        if (mine === session) {
          releasePendingTasks(affectedIds);
        }
      }
    },

    async attachTaskToGoal(taskId, goalId) {
      const prevGoal = goalId ? get().goalsById[goalId] ?? null : null;
      const ok = await get().updateTask(taskId, { goal_id: goalId });
      if (ok && goalId) {
        const nextGoal = get().goalsById[goalId] ?? null;
        if (nextGoal) {
          const justCompleted = nextGoal.status === 'done' && prevGoal?.status !== 'done';
          playTaskSounds(
            justCompleted
              ? [{ id: 'tasks.goalCompleteFanfare' }]
              : [
                  {
                    id: 'tasks.goalProgressTick',
                    options: { progressPct: nextGoal.progress_pct },
                  },
                ],
          );
        }
      }
      return ok;
    },

    async detachTaskFromGoal(taskId) {
      return get().updateTask(taskId, { goal_id: null });
    },

    async createGoal(draft) {
      const title = draft.title.trim().slice(0, GOAL_TITLE_MAX_LENGTH);
      if (!title) {
        set({ notice: 'Give the goal a title.' });
        return null;
      }

      const mine = session;
      const target = scope;
      const state = get();
      const nowIso = new Date().toISOString();
      const status: GoalStatus = draft.status ?? 'active';
      const progressPct =
        status === 'done' ? 100 : clampProgress(draft.progress_pct ?? 0);

      const goal: ProjectGoal = {
        id: newId(),
        space_id: target.spaceId ?? LOCAL_OWNER,
        user_id: state.ownerId,
        title,
        category: draft.category?.trim().slice(0, GOAL_CATEGORY_MAX_LENGTH) || 'general',
        status,
        progress_pct: progressPct,
        target_date: cleanOptionalDate(draft.target_date),
        shared_with_partner: draft.shared_with_partner ?? true,
        emoji: cleanGoalEmoji(draft.emoji),
        color_token: resolveColorToken(draft.color_token, DEFAULT_GOAL_COLOR_TOKEN),
        completed_at: status === 'done' ? nowIso : null,
        completed_by: status === 'done' ? state.ownerId : null,
        created_at: nowIso,
        updated_at: nowIso,
      };

      markMutated([], [goal.id]);
      set({
        goalsById: { ...state.goalsById, [goal.id]: goal },
        notice: null,
      });

      if (!isLiveScope(target)) {
        const reward = await usePlanetRewardsStore.getState().awardGoalCreated(goal.id);
        if (reward.awarded && mine === session) {
          recordTodayCoins(formatLocalDate(), { goalCreatedCoins: GOAL_CREATED_COIN_REWARD });
        }
        return goal;
      }

      retainPendingGoals([goal.id]);
      try {
        const created = await goalsApi.insert(target, goal);
        if (mine !== session) return null;
        const normalized = normalizeProjectGoalRow(created as unknown as Record<string, unknown>);
        set((curr) => ({
          goalsById: { ...curr.goalsById, [normalized.id]: normalized },
        }));
        const reward = await usePlanetRewardsStore.getState().awardGoalCreated(normalized.id);
        if (reward.awarded && mine === session) {
          recordTodayCoins(formatLocalDate(), { goalCreatedCoins: GOAL_CREATED_COIN_REWARD });
        }
        return normalized;
      } catch (error) {
        if (mine === session) {
          set((curr) => {
            const rolled = { ...curr.goalsById };
            delete rolled[goal.id];
            return {
              goalsById: rolled,
              notice: syncMessage(error, 'That goal wasn’t saved.'),
            };
          });
        }
        return null;
      } finally {
        if (mine === session) releasePendingGoals([goal.id]);
      }
    },

    async updateGoal(goalId, patch) {
      const state = get();
      const prevGoal = state.goalsById[goalId];
      if (!prevGoal) return false;

      if (
        patch.shared_with_partner !== undefined &&
        patch.shared_with_partner !== prevGoal.shared_with_partner &&
        prevGoal.user_id !== state.ownerId
      ) {
        set({ notice: 'Only the goal creator can change goal sharing.' });
        return false;
      }

      const nextTitle =
        patch.title !== undefined ? patch.title.trim().slice(0, GOAL_TITLE_MAX_LENGTH) : prevGoal.title;
      if (!nextTitle) {
        set({ notice: 'Give the goal a title.' });
        return false;
      }

      const nowIso = new Date().toISOString();
      const linked = linkedTasksFor(state.tasksById, goalId);
      let nextStatus = patch.status ?? prevGoal.status;
      let nextProgress =
        patch.progress_pct !== undefined ? clampProgress(patch.progress_pct) : prevGoal.progress_pct;
      let nextCompletedAt = prevGoal.completed_at ?? null;
      let nextCompletedBy = prevGoal.completed_by ?? null;

      if (linked.length > 0) {
        const computed = computeGoalProgress(
          { ...prevGoal, status: nextStatus },
          linked,
          { actorId: state.ownerId, nowIso },
        );
        nextProgress = computed.progress_pct;
        nextStatus = computed.status;
        nextCompletedAt = computed.completed_at;
        nextCompletedBy = computed.completed_by;
      } else {
        if (
          (nextStatus === 'done' && prevGoal.status !== 'done') ||
          (nextProgress === 100 && prevGoal.progress_pct < 100)
        ) {
          nextStatus = 'done';
          nextProgress = 100;
          nextCompletedAt = prevGoal.completed_at ?? nowIso;
          nextCompletedBy = state.ownerId;
        } else if (nextStatus !== 'done' && prevGoal.status === 'done') {
          if (nextProgress === 100) nextProgress = 75;
          nextCompletedAt = null;
          nextCompletedBy = null;
        } else if (nextProgress < 100 && prevGoal.progress_pct === 100) {
          if (nextStatus === 'done') nextStatus = 'active';
          nextCompletedAt = null;
          nextCompletedBy = null;
        }
      }

      const nextGoal: ProjectGoal = {
        ...prevGoal,
        title: nextTitle,
        category:
          patch.category !== undefined
            ? patch.category.trim().slice(0, GOAL_CATEGORY_MAX_LENGTH) || 'general'
            : prevGoal.category,
        status: nextStatus,
        progress_pct: nextProgress,
        target_date:
          patch.target_date !== undefined
            ? cleanOptionalDate(patch.target_date)
            : prevGoal.target_date,
        shared_with_partner:
          patch.shared_with_partner !== undefined
            ? patch.shared_with_partner
            : prevGoal.shared_with_partner,
        emoji: patch.emoji !== undefined ? cleanGoalEmoji(patch.emoji) : (prevGoal.emoji ?? DEFAULT_GOAL_EMOJI),
        color_token:
          patch.color_token !== undefined
            ? resolveColorToken(patch.color_token, prevGoal.color_token ?? DEFAULT_GOAL_COLOR_TOKEN)
            : (prevGoal.color_token ?? DEFAULT_GOAL_COLOR_TOKEN),
        completed_at: nextCompletedAt,
        completed_by: nextCompletedBy,
        updated_at: nowIso,
      };

      const sharingChanged = nextGoal.shared_with_partner !== prevGoal.shared_with_partner;
      const prevTasksById = state.tasksById;
      const nextTasksById = sharingChanged
        ? applyGoalSharingToTasks(state.tasksById, nextGoal, nowIso)
        : state.tasksById;
      const affectedTaskIds = sharingChanged ? linked.map((task) => task.id) : [];

      const mine = session;
      const target = scope;
      markMutated(affectedTaskIds, [goalId]);

      set({
        goalsById: { ...state.goalsById, [goalId]: nextGoal },
        tasksById: nextTasksById,
        notice: null,
      });

      const manualJustCompleted =
        linked.length === 0 && nextGoal.status === 'done' && prevGoal.status !== 'done';

      if (!isLiveScope(target)) {
        if (manualJustCompleted) {
          const createdMs = Date.parse(nextGoal.created_at);
          const oldEnough =
            Number.isFinite(createdMs) && Date.parse(nowIso) - createdMs >= GOAL_COMPLETED_MIN_AGE_MS;
          const rewardsState = usePlanetRewardsStore.getState();
          const goalAward = applyGoalCompletedReward(rewardsState.localLedger, {
            spaceId: target.spaceId ?? LOCAL_OWNER,
            userId: state.ownerId,
            goalId: nextGoal.id,
            eligible: oldEnough,
            createdAt: nowIso,
          });
          if (goalAward.awarded) {
            const today = formatLocalDate();
            usePlanetRewardsStore.getState().syncTaskToggleRewards({
              totalDelta: goalAward.delta,
              taskCoins: 0,
              goalCoins: goalAward.delta,
              allClearCoins: 0,
              newBalance: goalAward.balance,
              localDate: today,
              localLedger: goalAward.ledger,
              mode: 'local',
            });
            recordTodayCoins(today, { goalCoins: goalAward.delta });
          }
        }
        return true;
      }

      const apiPatch: Partial<ProjectGoal> = {};
      if (patch.title !== undefined) apiPatch.title = nextGoal.title;
      if (patch.category !== undefined) apiPatch.category = nextGoal.category;
      if (patch.status !== undefined || nextGoal.status !== prevGoal.status) {
        apiPatch.status = nextGoal.status;
      }
      if (patch.progress_pct !== undefined || nextGoal.progress_pct !== prevGoal.progress_pct) {
        apiPatch.progress_pct = nextGoal.progress_pct;
      }
      if (patch.target_date !== undefined) apiPatch.target_date = nextGoal.target_date;
      if (patch.shared_with_partner !== undefined) {
        apiPatch.shared_with_partner = nextGoal.shared_with_partner;
      }
      if (patch.emoji !== undefined) apiPatch.emoji = nextGoal.emoji;
      if (patch.color_token !== undefined) apiPatch.color_token = nextGoal.color_token;

      retainPendingGoals([goalId]);
      retainPendingTasks(affectedTaskIds);

      try {
        await goalsApi.update(target, goalId, apiPatch);
        if (mine === session && manualJustCompleted) {
          const award = await tasksApi.awardGoalCompleted(target, goalId).catch(() => null);
          if (mine === session) {
            if (award && award.awarded) {
              const today = formatLocalDate();
              usePlanetRewardsStore.getState().syncTaskToggleRewards({
                totalDelta: award.delta,
                taskCoins: 0,
                goalCoins: award.delta,
                allClearCoins: 0,
                newBalance: award.new_balance,
                localDate: today,
                spaceId: target.spaceId,
                mode: 'remote',
              });
              recordTodayCoins(today, { goalCoins: award.delta });
            } else {
              void usePlanetRewardsStore.getState().invalidate(target.spaceId ?? undefined);
            }
          }
        }
        return mine === session;
      } catch (error) {
        if (mine === session) {
          set((curr) => ({
            goalsById: { ...curr.goalsById, [goalId]: prevGoal },
            tasksById: sharingChanged ? prevTasksById : curr.tasksById,
            notice: syncMessage(error, 'That goal update wasn’t saved.'),
          }));
        }
        return false;
      } finally {
        if (mine === session) {
          releasePendingGoals([goalId]);
          releasePendingTasks(affectedTaskIds);
        }
      }
    },

    async deleteGoal(goalId) {
      const state = get();
      const prevGoal = state.goalsById[goalId];
      if (!prevGoal) return false;

      if (prevGoal.user_id !== state.ownerId) {
        set({ notice: 'Only the goal creator can delete this goal.' });
        return false;
      }

      const nowIso = new Date().toISOString();
      const today = formatLocalDate();
      const prevTasks = linkedTasksFor(state.tasksById, goalId);

      // Mirror Postgres FK `ON DELETE SET NULL` + `trg_daily_tasks_before_write`.
      const nextTasksById = { ...state.tasksById };
      for (const task of prevTasks) {
        nextTasksById[task.id] = {
          ...task,
          goal_id: null,
          scheduled_date: task.scheduled_date ?? today,
          updated_at: nowIso,
        };
      }

      const nextGoalsById = { ...state.goalsById };
      delete nextGoalsById[goalId];

      const mine = session;
      const target = scope;
      markMutated(
        prevTasks.map((task) => task.id),
        [goalId],
      );

      set({
        goalsById: nextGoalsById,
        tasksById: nextTasksById,
        notice: null,
      });

      if (!isLiveScope(target)) return true;

      const affectedTaskIds = prevTasks.map((task) => task.id);
      retainPendingGoals([goalId]);
      retainPendingTasks(affectedTaskIds);

      try {
        await goalsApi.remove(target, goalId);
        return mine === session;
      } catch (error) {
        if (mine === session) {
          set((curr) => {
            const rolledTasks = { ...curr.tasksById };
            for (const task of prevTasks) {
              rolledTasks[task.id] = task;
            }
            return {
              goalsById: { ...curr.goalsById, [goalId]: prevGoal },
              tasksById: rolledTasks,
              notice: syncMessage(error, 'That goal couldn’t be removed.'),
            };
          });
        }
        return false;
      } finally {
        if (mine === session) {
          releasePendingGoals([goalId]);
          releasePendingTasks(affectedTaskIds);
        }
      }
    },

    setQuickAddOpen: (open) => set({ isQuickAddOpen: open }),
    toggleQuickAdd: () => set((state) => ({ isQuickAddOpen: !state.isQuickAddOpen })),
    setNotice: (notice) => set({ notice }),
    clearLastRewardEvent: () => set({ lastRewardEvent: null }),
  };
});
