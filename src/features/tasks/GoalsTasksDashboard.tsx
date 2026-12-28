'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { Tag, useDraft } from '@/features/life/panelKit';
import { usePlanetRewardsStore } from '@/features/rewards/checkinRewards';
import { PlusIcon } from '@/features/shared/icons';
import { QUIET } from '@/features/shared/ui';
import { audioEngine } from '@/lib/audio';
import type { ColorToken, DailyTask, ProjectGoal } from '@/lib/supabase/client';
import { useWorldStore } from '@/store/worldStore';
import { useTasksStore } from '@/stores/useTasksStore';
import {
  buildTodayCoinsTooltip,
  computeDashboardSummary,
  selectAttachableStandaloneTasks,
  splitGoals,
} from './dashboardHelpers';
import {
  addDaysToIsoDate,
  formatLocalDate,
  getTodayIncompleteCount,
  isRowVisibleToUser,
  selectGoalTasks,
  selectTodayCompletedTasks,
  selectTodayIncompleteTasks,
  TASK_TITLE_MAX_LENGTH,
} from './helpers';
import {
  COLOR_PALETTE,
  COLOR_TOKENS,
  DEFAULT_GOAL_COLOR_TOKEN,
  DEFAULT_GOAL_EMOJI,
  resolveColorToken,
  TASK_EMOJI_PALETTE,
} from './palette';
import {
  buildQuickAddTaskDraft,
  formatTaskToggleAnnouncement,
  resolveQuickAddMeta,
  selectActiveVisibleGoals,
} from './quickAddHelpers';
import { playTaskSounds } from './taskSounds';
import { createEmptyGoalDraft, GoalComposer, goalToDraft, type GoalDraft } from './GoalComposer';
import { GoalCard } from './GoalCard';
import { TaskRow } from './TaskRow';
import { useTasksSnapshot } from './useTasksSnapshot';

type MobileSegment = 'today' | 'goals';
type DisclosureTray = 'goal' | 'emoji' | 'color' | null;

const COIN_FLOAT_MS = 900;
const RING_RADIUS = 14;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export interface GoalsTasksDashboardProps {
  /** Optional YYYY-MM-DD override for deterministic SSR/unit tests. */
  localToday?: string;
}

/**
 * Redesigned Responsive Goals & Tasks Dashboard (Phase 3 / LIT-116):
 * - Top Summary Strip (~56px): animated SVG progress ring, active goals summary, and Today coin pill
 * - Desktop (>=640px): clean 2-column split (42% Today's Focus | 58% Goals)
 * - Mobile (<640px): sticky [ Today (N) | Goals (M) ] segmented switcher — zero cramped side-by-side
 * - Zero-modal inline task management inside every Goal card + progressive-disclosure Today Quick-Add
 */
export function GoalsTasksDashboard({ localToday }: GoalsTasksDashboardProps) {
  const tasksById = useTasksSnapshot((state) => state.tasksById);
  const goalsById = useTasksSnapshot((state) => state.goalsById);
  const ownerId = useTasksSnapshot((state) => state.ownerId);
  const coinsEarnedToday = useTasksSnapshot((state) => state.coinsEarnedToday);
  const coinsEarnedDate = useTasksSnapshot((state) => state.coinsEarnedDate);
  const coinsBreakdownToday = useTasksSnapshot((state) => state.coinsBreakdownToday);
  const dailyTaskCapReached = useTasksSnapshot((state) => state.dailyTaskCapReached);
  const lastRewardEvent = useTasksSnapshot((state) => state.lastRewardEvent);

  const partnerNickname = useWorldStore((state) => state.partnerNickname);
  const spaceMembers = useWorldStore((state) => state.spaceMembers);

  const {
    draft: goalDraft,
    open: openGoalDraft,
    patch: patchGoalDraft,
    close: closeGoalDraft,
  } = useDraft<Partial<GoalDraft>>('goals');

  const today = localToday ?? formatLocalDate();

  // Mobile segmented switcher state (<640px). On >=640px both columns render side by side via `sm:block`.
  const [mobileSegment, setMobileSegment] = useState<MobileSegment>('today');
  const [showCompletedToday, setShowCompletedToday] = useState(false);
  const [announcement, setAnnouncement] = useState('');

  // Inline Today Quick-Add bar state.
  const quickInputRef = useRef<HTMLInputElement | null>(null);
  const newGoalBtnRef = useRef<HTMLButtonElement | null>(null);
  const restoreNewGoalFocusRef = useRef(false);
  const [quickTitle, setQuickTitle] = useState('');
  const [quickGoalId, setQuickGoalId] = useState<string | null>(null);
  const [quickEmoji, setQuickEmoji] = useState<string | null>(null);
  const [quickColor, setQuickColor] = useState<ColorToken | null>(null);
  const [quickShared, setQuickShared] = useState(false);
  const [openTray, setOpenTray] = useState<DisclosureTray>(null);

  // Subtle +3 micro-float on the toggled TaskRow.
  const [initialRewardId] = useState<number | null>(() => lastRewardEvent?.id ?? null);
  const [dismissedRewardId, setDismissedRewardId] = useState<number | null>(null);
  const activeCoinFloat =
    lastRewardEvent &&
    lastRewardEvent.id !== initialRewardId &&
    lastRewardEvent.id !== dismissedRewardId &&
    lastRewardEvent.taskCoins > 0
      ? {
          id: lastRewardEvent.id,
          taskId: lastRewardEvent.taskId,
          amount: lastRewardEvent.taskCoins,
        }
      : null;

  const activeCoinFloatId = activeCoinFloat?.id ?? null;
  useEffect(() => {
    if (activeCoinFloatId === null) return;
    const timer = window.setTimeout(() => {
      setDismissedRewardId(activeCoinFloatId);
    }, COIN_FLOAT_MS);
    return () => window.clearTimeout(timer);
  }, [activeCoinFloatId]);

  const allTasks = useMemo(() => Object.values(tasksById), [tasksById]);
  const visibleTasks = useMemo(
    () => allTasks.filter((task) => isRowVisibleToUser(task, ownerId)),
    [allTasks, ownerId],
  );
  const visibleGoals = useMemo(
    () => Object.values(goalsById).filter((goal) => isRowVisibleToUser(goal, ownerId)),
    [goalsById, ownerId],
  );

  const summary = useMemo(
    () => computeDashboardSummary(visibleTasks, visibleGoals, ownerId, today),
    [ownerId, today, visibleGoals, visibleTasks],
  );

  const todayIncompleteTasks = useMemo(
    () => selectTodayIncompleteTasks(visibleTasks, today),
    [today, visibleTasks],
  );
  const todayCompletedTasks = useMemo(
    () => selectTodayCompletedTasks(visibleTasks, today),
    [today, visibleTasks],
  );

  const { privateMine, shared } = useMemo(
    () => splitGoals(visibleGoals, ownerId),
    [ownerId, visibleGoals],
  );

  const activeGoalsForPicker = useMemo(
    () => selectActiveVisibleGoals(goalsById, ownerId),
    [goalsById, ownerId],
  );

  const { selectedGoal, effectiveShared, sharingLockedByGoal, effectiveColor } = useMemo(
    () =>
      resolveQuickAddMeta(
        {
          goalId: quickGoalId,
          colorToken: quickColor,
          sharedWithPartner: quickShared,
        },
        goalsById,
      ),
    [goalsById, quickColor, quickGoalId, quickShared],
  );

  const coinsToday = coinsEarnedDate === today ? coinsEarnedToday : 0;
  const coinsTooltip = useMemo(() => {
    const sameDay = coinsEarnedDate === today;
    const breakdown = sameDay
      ? coinsBreakdownToday
      : { taskCoins: 0, goalCoins: 0, allClearCoins: 0, goalCreatedCoins: 0 };
    const capReached = sameDay && dailyTaskCapReached;
    return buildTodayCoinsTooltip(coinsToday, breakdown, capReached);
  }, [coinsBreakdownToday, coinsEarnedDate, coinsToday, dailyTaskCapReached, today]);

  const ringOffset =
    RING_CIRCUMFERENCE - (RING_CIRCUMFERENCE * Math.min(100, Math.max(0, summary.todayPct))) / 100;

  // --- Handlers ---

  const handleQuickSelectGoal = (goalId: string | null) => {
    if (goalId === null || goalId === quickGoalId) {
      setQuickGoalId(null);
      setQuickColor(null);
      setOpenTray(null);
      return;
    }
    const goal = goalsById[goalId];
    setQuickGoalId(goalId);
    setQuickColor(
      goal ? resolveColorToken(goal.color_token, DEFAULT_GOAL_COLOR_TOKEN) : null,
    );
    setOpenTray(null);
  };

  const handleQuickSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const draft = buildQuickAddTaskDraft(
      {
        title: quickTitle,
        goalId: quickGoalId,
        emoji: quickEmoji,
        colorToken: quickColor,
        sharedWithPartner: quickShared,
      },
      goalsById,
      today,
    );
    if (!draft) {
      quickInputRef.current?.focus({ preventScroll: true });
      return;
    }

    setQuickTitle('');
    setQuickGoalId(null);
    setQuickEmoji(null);
    setQuickColor(null);
    setQuickShared(false);
    setOpenTray(null);
    quickInputRef.current?.focus({ preventScroll: true });

    const created = await useTasksStore.getState().addTask(draft);
    if (created) {
      setAnnouncement(`Added ${created.title} to today.`);
    }
  };

  const handleToggleTask = useCallback(
    async (task: DailyTask) => {
      const nextCompleted = !task.is_completed;
      const result = await useTasksStore.getState().toggleTask(task.id, nextCompleted, today);
      if (!result) return;

      const curr = useTasksStore.getState();
      const visible = Object.values(curr.tasksById).filter((item) =>
        isRowVisibleToUser(item, curr.ownerId),
      );
      const remaining = getTodayIncompleteCount(visible, today);
      const completedCount = selectTodayCompletedTasks(visible, today).length;
      const linkedGoal = task.goal_id ? (curr.goalsById[task.goal_id] ?? null) : null;

      setAnnouncement(
        formatTaskToggleAnnouncement({
          title: task.title,
          completed: nextCompleted,
          goalTitle: linkedGoal?.title ?? null,
          goalProgressPct: result.goal?.progress_pct ?? linkedGoal?.progress_pct ?? null,
          allClear: nextCompleted && remaining === 0 && completedCount > 0,
        }),
      );
    },
    [today],
  );

  const handleDismissCarryover = useCallback(
    async (task: DailyTask) => {
      if (task.goal_id) {
        await useTasksStore.getState().updateTask(task.id, { scheduled_date: null });
        setAnnouncement(`Returned ${task.title} to its goal.`);
      } else {
        const tomorrow = addDaysToIsoDate(today, 1);
        await useTasksStore.getState().updateTask(task.id, { scheduled_date: tomorrow });
        setAnnouncement(`Moved ${task.title} to tomorrow.`);
      }
    },
    [today],
  );

  const handleDeleteTask = useCallback(async (task: DailyTask) => {
    const ok = await useTasksStore.getState().deleteTask(task.id);
    if (ok) {
      setAnnouncement(`Deleted ${task.title}.`);
    }
  }, []);

  const handleAddGoalTask = useCallback(
    async (goal: ProjectGoal, title: string, pinToToday: boolean): Promise<boolean> => {
      const created = await useTasksStore.getState().addTask({
        title,
        goal_id: goal.id,
        scheduled_date: pinToToday ? today : null,
        shared_with_partner: goal.shared_with_partner,
        color_token: resolveColorToken(goal.color_token, DEFAULT_GOAL_COLOR_TOKEN),
      });
      if (created) {
        setAnnouncement(
          pinToToday
            ? `Added ${created.title} to ${goal.title} and pinned to today.`
            : `Added ${created.title} to ${goal.title}.`,
        );
        return true;
      }
      return false;
    },
    [today],
  );

  const handleAttachTask = useCallback(async (task: DailyTask, goal: ProjectGoal) => {
    const ok = await useTasksStore.getState().attachTaskToGoal(task.id, goal.id);
    if (ok) {
      const updatedGoal = useTasksStore.getState().goalsById[goal.id];
      setAnnouncement(
        `Attached ${task.title} to ${goal.title}. Progress is now ${updatedGoal?.progress_pct ?? goal.progress_pct} percent.`,
      );
    }
  }, []);

  const handleDetachTask = useCallback(async (task: DailyTask) => {
    const ok = await useTasksStore.getState().detachTaskFromGoal(task.id);
    if (ok) {
      setAnnouncement(`Detached ${task.title} from goal.`);
    }
  }, []);

  const handleTogglePinToday = useCallback(
    async (task: DailyTask) => {
      const currentlyPinned = task.scheduled_date !== null && task.scheduled_date <= today;
      const nextDate = currentlyPinned ? null : today;
      const ok = await useTasksStore.getState().updateTask(task.id, { scheduled_date: nextDate });
      if (ok) {
        setAnnouncement(
          currentlyPinned
            ? `Unpinned ${task.title} from today.`
            : `Pinned ${task.title} to today.`,
        );
      }
    },
    [today],
  );

  const handleManualProgress = useCallback(async (goal: ProjectGoal, progressPct: number) => {
    const prevPct = goal.progress_pct;
    const prevStatus = goal.status;
    const beforeToastId = usePlanetRewardsStore.getState().toast?.id ?? null;

    const ok = await useTasksStore.getState().updateGoal(
      goal.id,
      progressPct === 100
        ? { progress_pct: 100, status: 'done' }
        : {
            progress_pct: progressPct,
            status: goal.status === 'done' ? 'active' : goal.status,
          },
    );
    if (!ok) return;

    if (progressPct === 100 && prevStatus !== 'done') {
      playTaskSounds([{ id: 'tasks.goalCompleteFanfare' }]);
      const afterToast = usePlanetRewardsStore.getState().toast;
      if (afterToast && afterToast.id !== beforeToastId) {
        audioEngine.play('reward.coinCascade', { coins: 6, delay: 0.28 });
      }
    } else if (progressPct > prevPct && progressPct < 100) {
      playTaskSounds([{ id: 'tasks.goalProgressTick', options: { progressPct } }]);
    }

    setAnnouncement(`Updated ${goal.title} to ${progressPct} percent.`);
  }, []);

  const handleEditGoal = useCallback(
    (goal: ProjectGoal) => {
      openGoalDraft(goalToDraft(goal));
      setMobileSegment('goals');
    },
    [openGoalDraft],
  );

  const handleDeleteGoal = useCallback(
    async (goal: ProjectGoal) => {
      if (goalDraft?.id === goal.id) {
        closeGoalDraft();
      }
      const ok = await useTasksStore.getState().deleteGoal(goal.id);
      if (ok) {
        setAnnouncement(`Deleted goal ${goal.title}.`);
      }
    },
    [closeGoalDraft, goalDraft?.id],
  );

  const handleCloseGoalComposer = useCallback(() => {
    restoreNewGoalFocusRef.current = true;
    closeGoalDraft();
  }, [closeGoalDraft]);

  useEffect(() => {
    if (!goalDraft && restoreNewGoalFocusRef.current) {
      restoreNewGoalFocusRef.current = false;
      newGoalBtnRef.current?.focus({ preventScroll: true });
    }
  }, [goalDraft]);

  const editingGoalId = goalDraft?.id ?? null;
  const editingLinkedCount = useMemo(() => {
    if (!editingGoalId) return 0;
    return selectGoalTasks(visibleTasks, editingGoalId).length;
  }, [editingGoalId, visibleTasks]);

  const renderGoalCard = (goal: ProjectGoal) => {
    const linked = selectGoalTasks(visibleTasks, goal.id);
    const attachable = selectAttachableStandaloneTasks(visibleTasks, goal, ownerId);
    return (
      <GoalCard
        key={goal.id}
        goal={goal}
        linkedTasks={linked}
        attachableTasks={attachable}
        ownerId={ownerId}
        partnerNickname={partnerNickname}
        spaceMembers={spaceMembers}
        localToday={today}
        activeCoinFloat={activeCoinFloat}
        onEdit={handleEditGoal}
        onDelete={(item) => void handleDeleteGoal(item)}
        onToggleTask={(item) => void handleToggleTask(item)}
        onAddTask={handleAddGoalTask}
        onAttachTask={handleAttachTask}
        onDetachTask={handleDetachTask}
        onTogglePinToday={handleTogglePinToday}
        onManualProgress={handleManualProgress}
      />
    );
  };

  const hasQuickTitle = quickTitle.trim().length > 0;
  const isTodayFreshEmpty =
    todayIncompleteTasks.length === 0 && todayCompletedTasks.length === 0;

  return (
    <div data-testid="goals-tasks-dashboard" className="space-y-3.5">
      {/* Top Summary Strip (~56px tall, high-signal only) */}
      <div
        data-testid="goals-tasks-summary-strip"
        className="flex min-h-[56px] flex-wrap items-center justify-between gap-2 rounded-[18px] border border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] px-3.5 py-2"
      >
        {/* Left: Animated SVG Progress Ring + Today X / Y (or All clear) */}
        <div className="flex min-w-0 items-center gap-2.5">
          <svg
            aria-hidden="true"
            width={36}
            height={36}
            viewBox="0 0 36 36"
            className="shrink-0 -rotate-90"
          >
            <circle
              cx={18}
              cy={18}
              r={RING_RADIUS}
              fill="none"
              stroke="rgba(255, 246, 232, 0.14)"
              strokeWidth={3.5}
            />
            <circle
              cx={18}
              cy={18}
              r={RING_RADIUS}
              fill="none"
              stroke={summary.isAllClear ? '#5B8C6A' : '#D98A2B'}
              strokeWidth={3.5}
              strokeLinecap="round"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={ringOffset}
              className="lp-tasks-progress-ring transition-[stroke-dashoffset,stroke] duration-300 ease-[var(--lp-ease-spring)] motion-reduce:transition-none"
            />
          </svg>

          <div className="min-w-0">
            <p
              data-testid="summary-today-label"
              className="lp-tabular truncate text-[13.5px] font-semibold leading-tight text-[var(--lp-glass-ink)]"
            >
              {summary.isAllClear
                ? 'All clear ✨'
                : `Today: ${summary.todayCompleted} / ${summary.todayTotal}`}
            </p>
            <p
              data-testid="summary-goals-count"
              className={`lp-tabular mt-0.5 truncate text-[11.5px] leading-tight ${QUIET}`}
            >
              {summary.activeTotalGoals > 0
                ? `${summary.activeSharedGoals} Shared · ${summary.activePersonalGoals} Personal`
                : '0 active goals'}
            </p>
          </div>
        </div>

        {/* Right: Today Sunlit Coins pill with breakdown tooltip */}
        <div
          data-testid="summary-coins-pill"
          title={coinsTooltip}
          aria-label={`Earned ${coinsToday} Sunlit Coins today. ${coinsTooltip}`}
          className="lp-tabular inline-flex shrink-0 items-center gap-1 rounded-full border border-[#D98A2B]/35 bg-[#D98A2B]/16 px-2.5 py-1 text-[12px] font-semibold text-[var(--lp-coin-light)]"
        >
          <span aria-hidden="true">🪙</span>
          <span>{`+${coinsToday} today`}</span>
        </div>
      </div>

      {/* Mobile (<640px) Sticky Segmented Switcher: [ Today (N) | Goals (M) ] */}
      <div
        data-testid="mobile-segment-switcher"
        role="group"
        aria-label="Dashboard view"
        className="sticky top-0 z-10 flex rounded-[14px] border border-[var(--lp-glass-border)] bg-[var(--lp-glass-bg-dense)] p-1 backdrop-blur-md sm:hidden"
      >
        <button
          type="button"
          data-testid="segment-tab-today"
          aria-pressed={mobileSegment === 'today'}
          onClick={() => setMobileSegment('today')}
          className={`lp-tabular flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-[10px] px-2 text-[13px] font-semibold transition-colors ${
            mobileSegment === 'today'
              ? 'bg-[var(--lp-cream)] text-[var(--lp-espresso)]'
              : `${QUIET} hover:text-[var(--lp-glass-ink)]`
          }`}
        >
          <span>Today</span>
          <span className="opacity-80">({summary.todayIncomplete})</span>
        </button>

        <button
          type="button"
          data-testid="segment-tab-goals"
          aria-pressed={mobileSegment === 'goals'}
          onClick={() => setMobileSegment('goals')}
          className={`lp-tabular flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-[10px] px-2 text-[13px] font-semibold transition-colors ${
            mobileSegment === 'goals'
              ? 'bg-[var(--lp-cream)] text-[var(--lp-espresso)]'
              : `${QUIET} hover:text-[var(--lp-glass-ink)]`
          }`}
        >
          <span>Goals</span>
          <span className="opacity-80">({visibleGoals.length})</span>
        </button>
      </div>

      {/* Responsive 2-Column Layout (>=640px: 42% Today | 58% Goals; <640px: active segment only) */}
      <div
        data-testid="dashboard-columns"
        className="grid grid-cols-1 gap-5 sm:grid-cols-[minmax(0,42%)_minmax(0,58%)] sm:items-start"
      >
        {/* LEFT COLUMN: Today's Focus */}
        <section
          aria-label="Today's Focus"
          data-testid="dashboard-today-column"
          data-mobile-active={mobileSegment === 'today' ? 'true' : 'false'}
          className={
            mobileSegment === 'today'
              ? 'min-w-0 space-y-3'
              : 'hidden min-w-0 space-y-3 sm:block'
          }
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--lp-glass-muted)]">
              Today&apos;s Focus
            </h3>
            <span className={`lp-tabular text-[11.5px] font-medium ${QUIET}`}>
              {summary.isAllClear
                ? 'All clear ✨'
                : `${todayIncompleteTasks.length} left`}
            </span>
          </div>

          {/* 1-Line Quick-Add Bar with progressive-disclosure pills */}
          <div
            data-testid="dashboard-quick-add"
            onKeyDown={(event) => {
              if (event.key === 'Escape' && openTray !== null) {
                event.preventDefault();
                event.stopPropagation();
                setOpenTray(null);
                quickInputRef.current?.focus({ preventScroll: true });
              }
            }}
            className="lp-card p-2.5"
          >
            <form
              onSubmit={(event) => void handleQuickSubmit(event)}
              className="flex items-center gap-1.5"
            >
              <span
                aria-hidden="true"
                className="flex h-8 w-5 shrink-0 items-center justify-center text-base font-medium text-[var(--lp-glass-muted)]"
              >
                +
              </span>
              <input
                ref={quickInputRef}
                type="text"
                value={quickTitle}
                maxLength={TASK_TITLE_MAX_LENGTH}
                autoComplete="off"
                enterKeyHint="done"
                aria-label="Add a task for today"
                placeholder="Add a task for today..."
                onChange={(event) => setQuickTitle(event.target.value)}
                className="h-10 min-w-0 flex-1 bg-transparent text-base text-[var(--lp-glass-ink)] caret-[var(--lp-accent-honey)] outline-none placeholder:text-[var(--lp-glass-muted)]/75 sm:text-[13.5px]"
              />
              <button
                type="submit"
                disabled={!hasQuickTitle}
                aria-label="Add today task"
                title="Add task (Enter)"
                className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-semibold transition-colors sm:h-8 sm:w-8 ${
                  hasQuickTitle
                    ? 'bg-[var(--lp-cream)] text-[var(--lp-espresso)] hover:opacity-90'
                    : 'bg-[var(--lp-glass-wash)] text-[var(--lp-glass-muted)] opacity-50'
                }`}
              >
                ↵
              </button>
            </form>

            {/* Progressive-disclosure pills */}
            <div
              role="group"
              aria-label="Today task options"
              className="mt-2 flex flex-wrap items-center gap-1.5"
            >
              <button
                type="button"
                data-testid="dashboard-quick-goal-pill"
                aria-expanded={openTray === 'goal'}
                onClick={() => setOpenTray((curr) => (curr === 'goal' ? null : 'goal'))}
                className={`inline-flex h-11 max-w-[146px] items-center gap-1 rounded-full border px-2.5 text-[12px] font-medium transition-colors sm:h-8 sm:text-[11.5px] ${
                  selectedGoal || openTray === 'goal'
                    ? 'border-[var(--lp-glass-border-focus)] bg-[var(--lp-glass-bg-hover)] text-[var(--lp-glass-ink)]'
                    : 'border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] text-[var(--lp-glass-muted)] hover:text-[var(--lp-glass-ink)]'
                }`}
              >
                <span aria-hidden="true">{selectedGoal?.emoji ?? DEFAULT_GOAL_EMOJI}</span>
                <span className="truncate">{selectedGoal ? selectedGoal.title : 'Goal'}</span>
                <span aria-hidden="true" className="opacity-65">▾</span>
              </button>

              <button
                type="button"
                data-testid="dashboard-quick-emoji-pill"
                aria-expanded={openTray === 'emoji'}
                onClick={() => setOpenTray((curr) => (curr === 'emoji' ? null : 'emoji'))}
                className={`inline-flex h-11 items-center gap-1 rounded-full border px-2.5 text-[12px] font-medium transition-colors sm:h-8 sm:text-[11.5px] ${
                  quickEmoji || openTray === 'emoji'
                    ? 'border-[var(--lp-glass-border-focus)] bg-[var(--lp-glass-bg-hover)] text-[var(--lp-glass-ink)]'
                    : 'border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] text-[var(--lp-glass-muted)] hover:text-[var(--lp-glass-ink)]'
                }`}
              >
                <span aria-hidden="true">{quickEmoji ?? '✨'}</span>
                <span>Emoji</span>
              </button>

              <button
                type="button"
                data-testid="dashboard-quick-color-pill"
                aria-expanded={openTray === 'color'}
                onClick={() => setOpenTray((curr) => (curr === 'color' ? null : 'color'))}
                className={`inline-flex h-11 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium transition-colors sm:h-8 sm:text-[11.5px] ${
                  effectiveColor || openTray === 'color'
                    ? 'border-[var(--lp-glass-border-focus)] bg-[var(--lp-glass-bg-hover)] text-[var(--lp-glass-ink)]'
                    : 'border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] text-[var(--lp-glass-muted)] hover:text-[var(--lp-glass-ink)]'
                }`}
              >
                <span
                  aria-hidden="true"
                  className="h-2.5 w-2.5 rounded-full"
                  style={{
                    backgroundColor: effectiveColor
                      ? COLOR_PALETTE[effectiveColor].accent
                      : 'rgba(250, 245, 238, 0.5)',
                  }}
                />
                <span>
                  {effectiveColor ? COLOR_PALETTE[effectiveColor].name.split(' ')[1] : 'Color'}
                </span>
              </button>

              <button
                type="button"
                data-testid="dashboard-quick-sharing-pill"
                disabled={sharingLockedByGoal}
                aria-pressed={effectiveShared}
                aria-label={
                  sharingLockedByGoal
                    ? `${effectiveShared ? 'Shared' : 'Solo'} (inherited from goal)`
                    : effectiveShared
                      ? 'Shared with partner. Tap to make solo'
                      : 'Solo task. Tap to share with partner'
                }
                onClick={() => {
                  if (sharingLockedByGoal) return;
                  setQuickShared((prev) => !prev);
                  setOpenTray(null);
                }}
                className={`inline-flex h-11 items-center gap-1 rounded-full border px-2.5 text-[12px] font-medium transition-colors sm:h-8 sm:text-[11.5px] ${
                  effectiveShared
                    ? 'border-[var(--lp-accent-sage)]/55 bg-[var(--lp-accent-sage)]/20 text-[var(--lp-glass-ink)]'
                    : 'border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] text-[var(--lp-glass-muted)] enabled:hover:text-[var(--lp-glass-ink)]'
                } disabled:cursor-not-allowed disabled:opacity-75`}
              >
                <span aria-hidden="true">{effectiveShared ? '👥' : '🔒'}</span>
                <span>{effectiveShared ? 'Shared' : 'Solo'}</span>
              </button>
            </div>

            {openTray === 'goal' && (
              <div className="mt-2 flex items-center gap-1.5 overflow-x-auto py-0.5 [scrollbar-width:none]">
                {quickGoalId !== null && (
                  <button
                    type="button"
                    onClick={() => handleQuickSelectGoal(null)}
                    className="inline-flex h-11 shrink-0 items-center rounded-full border border-[var(--lp-glass-border)] px-3 text-[12px] text-[var(--lp-glass-muted)] hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)] sm:h-8 sm:px-2.5"
                  >
                    No goal
                  </button>
                )}
                {activeGoalsForPicker.length === 0 ? (
                  <span className={`px-1 text-[12px] ${QUIET}`}>No active goals yet.</span>
                ) : (
                  activeGoalsForPicker.map((goal) => {
                    const isSelected = goal.id === quickGoalId;
                    const spec =
                      COLOR_PALETTE[resolveColorToken(goal.color_token, DEFAULT_GOAL_COLOR_TOKEN)];
                    return (
                      <button
                        key={goal.id}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => handleQuickSelectGoal(goal.id)}
                        className={`inline-flex h-11 max-w-[180px] shrink-0 items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium transition-colors sm:h-8 sm:px-2.5 ${
                          isSelected
                            ? 'border-[var(--lp-cream)] bg-[var(--lp-cream)]/16 text-[var(--lp-glass-ink)]'
                            : 'border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] text-[var(--lp-glass-ink)] hover:bg-[var(--lp-glass-bg-hover)]'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className="h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: spec.accent }}
                        />
                        <span aria-hidden="true">{goal.emoji ?? DEFAULT_GOAL_EMOJI}</span>
                        <span className="truncate">{goal.title}</span>
                      </button>
                    );
                  })
                )}
              </div>
            )}

            {openTray === 'emoji' && (
              <div
                role="group"
                aria-label="Quick emoji choices"
                className="mt-2 flex items-center gap-1 overflow-x-auto py-0.5 [scrollbar-width:none]"
              >
                {TASK_EMOJI_PALETTE.map((choice) => {
                  const active = quickEmoji === choice;
                  return (
                    <button
                      key={choice}
                      type="button"
                      aria-pressed={active}
                      aria-label={`Task emoji ${choice}`}
                      onClick={() => {
                        setQuickEmoji((curr) => (curr === choice ? null : choice));
                        setOpenTray(null);
                      }}
                      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full border text-[16px] leading-none transition-colors sm:h-9 sm:w-9 ${
                        active
                          ? 'border-[var(--lp-cream)] bg-[var(--lp-cream)]/16'
                          : 'border-transparent bg-[var(--lp-glass-wash)] hover:border-[var(--lp-glass-border)]'
                      }`}
                    >
                      <span aria-hidden="true">{choice}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {openTray === 'color' && (
              <div
                role="group"
                aria-label="Task color tokens"
                className="mt-2 flex flex-wrap items-center gap-1.5 py-0.5"
              >
                {COLOR_TOKENS.map((token) => {
                  const spec = COLOR_PALETTE[token];
                  const active = effectiveColor === token;
                  return (
                    <button
                      key={token}
                      type="button"
                      aria-pressed={active}
                      aria-label={`Task color ${spec.name}`}
                      title={spec.name}
                      onClick={() => {
                        setQuickColor((curr) => (curr === token ? null : token));
                        setOpenTray(null);
                      }}
                      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-transform active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100 sm:h-8 sm:w-8"
                    >
                      <span
                        aria-hidden="true"
                        className={`h-5 w-5 rounded-full transition-shadow ${
                          active
                            ? 'ring-2 ring-[var(--lp-cream)] ring-offset-2 ring-offset-[#221915]'
                            : ''
                        }`}
                        style={{ backgroundColor: spec.accent }}
                      />
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Active Today Tasks */}
          {todayIncompleteTasks.length > 0 ? (
            <ul
              aria-label="Today's active tasks"
              data-testid="dashboard-today-list"
              className="space-y-1.5"
            >
              {todayIncompleteTasks.map((task) => {
                const parentGoal = task.goal_id ? (goalsById[task.goal_id] ?? null) : null;
                return (
                  <TaskRow
                    key={task.id}
                    task={task}
                    localToday={today}
                    ownerId={ownerId}
                    partnerNickname={partnerNickname}
                    spaceMembers={spaceMembers}
                    parentGoal={parentGoal}
                    variant="today"
                    coinFloat={
                      activeCoinFloat && activeCoinFloat.taskId === task.id
                        ? { id: activeCoinFloat.id, amount: activeCoinFloat.amount }
                        : null
                    }
                    onToggle={(item) => void handleToggleTask(item)}
                    onGoalClick={() => setMobileSegment('goals')}
                    onDismissCarryover={(item) => void handleDismissCarryover(item)}
                    onDelete={(item) => void handleDeleteTask(item)}
                  />
                );
              })}
            </ul>
          ) : isTodayFreshEmpty ? (
            <p
              data-testid="dashboard-today-empty-fresh"
              className={`py-5 text-center text-[13px] leading-relaxed ${QUIET}`}
            >
              A calm slate for today. Add 1–3 small wins above.
            </p>
          ) : (
            <p
              data-testid="dashboard-today-empty-all-clear"
              className={`py-5 text-center text-[13px] leading-relaxed ${QUIET}`}
            >
              All clear for today ✨ Enjoy your planet together.
            </p>
          )}

          {/* Collapsible Completed today (N) accordion */}
          {todayCompletedTasks.length > 0 && (
            <div className="pt-1">
              <button
                type="button"
                data-testid="dashboard-completed-toggle"
                aria-expanded={showCompletedToday}
                onClick={() => setShowCompletedToday((open) => !open)}
                className="flex min-h-11 w-full items-center gap-1.5 rounded-xl px-2 text-left text-[12px] font-medium text-[var(--lp-glass-muted)] transition-colors hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)] sm:min-h-9"
              >
                <span aria-hidden="true" className="text-[11px]">
                  {showCompletedToday ? '▾' : '▸'}
                </span>
                <span>{`Completed today (${todayCompletedTasks.length})`}</span>
              </button>

              {showCompletedToday && (
                <ul
                  data-testid="dashboard-completed-list"
                  aria-label="Completed today"
                  className="mt-1.5 space-y-1.5"
                >
                  {todayCompletedTasks.map((task) => {
                    const parentGoal = task.goal_id ? (goalsById[task.goal_id] ?? null) : null;
                    return (
                      <TaskRow
                        key={task.id}
                        task={task}
                        localToday={today}
                        ownerId={ownerId}
                        partnerNickname={partnerNickname}
                        spaceMembers={spaceMembers}
                        parentGoal={parentGoal}
                        variant="today"
                        coinFloat={
                          activeCoinFloat && activeCoinFloat.taskId === task.id
                            ? { id: activeCoinFloat.id, amount: activeCoinFloat.amount }
                            : null
                        }
                        onToggle={(item) => void handleToggleTask(item)}
                        onGoalClick={() => setMobileSegment('goals')}
                        onDelete={(item) => void handleDeleteTask(item)}
                      />
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </section>

        {/* RIGHT COLUMN: Goals (Shared with {partner} & Personal) */}
        <section
          aria-label="Goals"
          data-testid="dashboard-goals-column"
          data-mobile-active={mobileSegment === 'goals' ? 'true' : 'false'}
          className={
            mobileSegment === 'goals'
              ? 'min-w-0 space-y-3'
              : 'hidden min-w-0 space-y-3 sm:block'
          }
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[12px] font-semibold uppercase tracking-[0.06em] text-[var(--lp-glass-muted)]">
              Goals
            </h3>

            {!goalDraft && (
              <button
                ref={newGoalBtnRef}
                type="button"
                data-testid="new-goal-button"
                onClick={() => openGoalDraft(createEmptyGoalDraft())}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--lp-cream)] px-3.5 text-[12.5px] font-semibold text-[var(--lp-espresso)] transition-opacity hover:opacity-90 active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 sm:min-h-8"
              >
                <PlusIcon size={14} />
                <span>New Goal</span>
              </button>
            )}
          </div>

          {/* Inline Goal Composer (Create / Edit) */}
          {goalDraft && (
            <GoalComposer
              key={goalDraft.id ?? 'new'}
              draft={goalDraft}
              partnerNickname={partnerNickname}
              linkedTaskCount={editingLinkedCount}
              onPatch={patchGoalDraft}
              onClose={handleCloseGoalComposer}
              onSaved={(saved, isNew) => {
                if (saved) {
                  setAnnouncement(
                    isNew ? `Created goal ${saved.title}.` : `Updated goal ${saved.title}.`,
                  );
                }
              }}
            />
          )}

          {/* Shared Goals Section (LIT-105) */}
          {shared.length > 0 && (
            <div className="space-y-2">
              <h4
                data-testid="goals-shared-heading"
                className="text-[12.5px] font-semibold tracking-[-0.01em] text-[var(--lp-glass-ink)]"
              >
                {`Shared with ${partnerNickname}`}
              </h4>
              <ul
                aria-label={`Shared with ${partnerNickname}`}
                data-testid="goals-shared-list"
                className="space-y-2.5"
              >
                {shared.map(renderGoalCard)}
              </ul>
            </div>
          )}

          {/* Personal Goals Section */}
          {privateMine.length > 0 && (
            <div className={shared.length > 0 ? 'space-y-2 pt-1' : 'space-y-2'}>
              <h4
                data-testid="goals-personal-heading"
                className="text-[12.5px] font-semibold tracking-[-0.01em] text-[var(--lp-glass-ink)]"
              >
                Personal
              </h4>
              <ul
                aria-label="Personal goals"
                data-testid="goals-personal-list"
                className="space-y-2.5"
              >
                {privateMine.map(renderGoalCard)}
              </ul>
            </div>
          )}

          {/* LIT-105 empty-shared hint when all visible goals are private */}
          {shared.length === 0 && visibleGoals.length > 0 && (
            <p className="pt-2 text-center">
              <Tag>{`Nothing shared with ${partnerNickname} yet`}</Tag>
            </p>
          )}

          {/* Cozy Empty State when 0 goals exist */}
          {visibleGoals.length === 0 && !goalDraft && (
            <p
              data-testid="dashboard-goals-empty"
              className={`py-6 text-center text-[13px] leading-relaxed text-balance ${QUIET}`}
            >
              Plant a shared or personal goal—attach small steps and watch it grow.
            </p>
          )}
        </section>
      </div>

      {/* Polite screen-reader live announcements */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="goals-tasks-live-region"
        className="sr-only"
      >
        {announcement}
      </div>
    </div>
  );
}
