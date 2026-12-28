'use client';

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type RefObject,
  type SyntheticEvent,
} from 'react';
import { useFeatureUi } from '@/features/shared/featureUi';
import { CheckIcon, CloseIcon } from '@/hud/icons';
import { useVisualViewportInset } from '@/hud/useVisualViewportInset';
import type { ColorToken, DailyTask } from '@/lib/supabase/client';
import { useTasksStore } from '@/stores/useTasksStore';
import {
  formatLocalDate,
  getTodayIncompleteCount,
  isCarryoverTask,
  isRowVisibleToUser,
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
  shouldAutoFocusTaskInput,
} from './quickAddHelpers';
import { useTasksSnapshot } from './useTasksSnapshot';

type DisclosureTray = 'goal' | 'emoji' | 'color' | null;

const COIN_FLOAT_MS = 900;

const MOVEMENT_KEYS = new Set([
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'w',
  'a',
  's',
  'd',
  'W',
  'A',
  'S',
  'D',
]);

export interface QuickTasksSheetProps {
  /** Dialog id matching DailyTasksHudButton `aria-controls`. */
  id?: string;
  /** Ref to the DailyTasksHudButton for popover anchoring (8px below) & Escape focus restoration. */
  triggerRef?: RefObject<HTMLButtonElement | null>;
  /** Optional YYYY-MM-DD override for deterministic SSR/unit tests. */
  localToday?: string;
  /** Optional close callback; defaults to closing via `useTasksStore`. */
  onClose?: () => void;
}

/**
 * 1-Tap Quick-Add popover (desktop >=640px) & keyboard-aware bottom sheet (mobile <640px).
 * - 1-line input (auto-focused on desktop; panel-focused on mobile/touch to avoid popping the keyboard) with rapid Enter batching
 * - Progressive disclosure pills (Goal, Emoji, Color, Solo/Shared) — max one tray open at a time
 * - Today's incomplete tasks (including carried-over) + collapsible Completed today (N)
 * - Inline +3 coin micro-float, polite aria-live announcements, and link to Goals & Tasks tab
 */
export function QuickTasksSheet({
  id,
  triggerRef,
  localToday,
  onClose,
}: QuickTasksSheetProps) {
  const headingId = useId();
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const skipFocusRestoreRef = useRef(false);

  const tasksById = useTasksSnapshot((state) => state.tasksById);
  const goalsById = useTasksSnapshot((state) => state.goalsById);
  const ownerId = useTasksSnapshot((state) => state.ownerId);
  const notice = useTasksSnapshot((state) => state.notice);
  const coinsEarnedToday = useTasksSnapshot((state) => state.coinsEarnedToday);
  const coinsEarnedDate = useTasksSnapshot((state) => state.coinsEarnedDate);
  const lastRewardEvent = useTasksSnapshot((state) => state.lastRewardEvent);

  const addTask = useTasksStore((state) => state.addTask);
  const toggleTask = useTasksStore((state) => state.toggleTask);
  const setQuickAddOpen = useTasksStore((state) => state.setQuickAddOpen);
  const setNotice = useTasksStore((state) => state.setNotice);

  const today = localToday ?? formatLocalDate();
  const keyboardInset = useVisualViewportInset();

  const [draft, setDraft] = useState('');
  const [selectedGoalId, setSelectedGoalId] = useState<string | null>(null);
  const [selectedEmoji, setSelectedEmoji] = useState<string | null>(null);
  const [selectedColor, setSelectedColor] = useState<ColorToken | null>(null);
  const [sharedWithPartner, setSharedWithPartner] = useState(false);
  const [openTray, setOpenTray] = useState<DisclosureTray>(null);
  const [showCompleted, setShowCompleted] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [anchor, setAnchor] = useState<{ top: number; left: number } | null>(null);

  const [initialRewardId] = useState<number | null>(() => lastRewardEvent?.id ?? null);
  const [dismissedRewardId, setDismissedRewardId] = useState<number | null>(null);
  const coinFloat =
    lastRewardEvent &&
    lastRewardEvent.id !== initialRewardId &&
    lastRewardEvent.id !== dismissedRewardId &&
    lastRewardEvent.taskCoins > 0
      ? { id: lastRewardEvent.id, amount: lastRewardEvent.taskCoins }
      : null;

  const closeSheet = useCallback(() => {
    if (onClose) onClose();
    else setQuickAddOpen(false);
  }, [onClose, setQuickAddOpen]);

  // Focus the 1-line task input on open on desktop fine-pointer devices, or focus the dialog panel
  // on touch/mobile devices to avoid popping the virtual keyboard; return focus to the HUD button on dismissal.
  useEffect(() => {
    const trigger = triggerRef?.current ?? null;
    const wrapper = wrapperRef.current;
    if (shouldAutoFocusTaskInput()) {
      inputRef.current?.focus({ preventScroll: true });
    } else {
      panelRef.current?.focus({ preventScroll: true });
    }

    return () => {
      if (skipFocusRestoreRef.current) return;
      const active = document.activeElement;
      const focusWasInside =
        !active ||
        active === document.body ||
        Boolean(wrapper && wrapper.contains(active));
      if (focusWasInside && trigger?.isConnected) {
        trigger.focus({ preventScroll: true });
      }
    };
  }, [triggerRef]);

  // Escape dismisses an open option tray first, or closes Quick-Add and restores focus to the HUD button.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        if (openTray !== null) {
          setOpenTray(null);
          inputRef.current?.focus({ preventScroll: true });
        } else {
          closeSheet();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeSheet, openTray]);

  // Keep WASD / Arrow movement keys from walking the avatar while interacting inside the sheet.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const blockMovement = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) {
        return;
      }
      if (MOVEMENT_KEYS.has(event.code) || MOVEMENT_KEYS.has(event.key)) {
        event.stopPropagation();
      }
    };
    panel.addEventListener('keydown', blockMovement);
    panel.addEventListener('keyup', blockMovement);
    return () => {
      panel.removeEventListener('keydown', blockMovement);
      panel.removeEventListener('keyup', blockMovement);
    };
  }, []);

  // Anchor the desktop popover 8px directly below the Daily Tasks HUD trigger.
  useLayoutEffect(() => {
    const updateAnchor = () => {
      const trigger = triggerRef?.current;
      if (!trigger) {
        setAnchor(null);
        return;
      }
      const rect = trigger.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        setAnchor(null);
        return;
      }
      const panelWidth = Math.min(384, Math.max(0, window.innerWidth - 28));
      const clampedLeft = Math.max(14, Math.min(rect.left, window.innerWidth - panelWidth - 14));
      setAnchor({
        top: Math.round(rect.bottom + 8),
        left: Math.round(clampedLeft),
      });
    };

    updateAnchor();
    window.addEventListener('resize', updateAnchor);
    window.addEventListener('orientationchange', updateAnchor);
    return () => {
      window.removeEventListener('resize', updateAnchor);
      window.removeEventListener('orientationchange', updateAnchor);
    };
  }, [triggerRef]);

  // Clear the +3 coin micro-float after its animation completes.
  const activeCoinFloatId = coinFloat?.id ?? null;
  useEffect(() => {
    if (activeCoinFloatId === null) return;
    const timer = window.setTimeout(() => {
      setDismissedRewardId(activeCoinFloatId);
    }, COIN_FLOAT_MS);
    return () => window.clearTimeout(timer);
  }, [activeCoinFloatId]);

  const { incompleteTasks, completedTodayTasks } = useMemo(() => {
    const visible = Object.values(tasksById).filter((task) => isRowVisibleToUser(task, ownerId));
    return {
      incompleteTasks: selectTodayIncompleteTasks(visible, today),
      completedTodayTasks: selectTodayCompletedTasks(visible, today),
    };
  }, [ownerId, tasksById, today]);

  const activeGoals = useMemo(
    () => selectActiveVisibleGoals(goalsById, ownerId),
    [goalsById, ownerId],
  );

  const { selectedGoal, effectiveShared, sharingLockedByGoal, effectiveColor } = useMemo(
    () =>
      resolveQuickAddMeta(
        {
          goalId: selectedGoalId,
          colorToken: selectedColor,
          sharedWithPartner,
        },
        goalsById,
      ),
    [goalsById, selectedColor, selectedGoalId, sharedWithPartner],
  );

  const stopWorldGestures = (event: SyntheticEvent) => {
    event.stopPropagation();
  };

  const handleSelectGoal = (goalId: string | null) => {
    if (goalId === null || goalId === selectedGoalId) {
      setSelectedGoalId(null);
      setSelectedColor(null);
      setOpenTray(null);
      return;
    }
    const goal = goalsById[goalId];
    setSelectedGoalId(goalId);
    setSelectedColor(
      goal ? resolveColorToken(goal.color_token, DEFAULT_GOAL_COLOR_TOKEN) : null,
    );
    setOpenTray(null);
  };

  const handleSelectEmoji = (emoji: string | null) => {
    setSelectedEmoji((current) => (current === emoji ? null : emoji));
    setOpenTray(null);
  };

  const handleSelectColor = (token: ColorToken | null) => {
    setSelectedColor((current) => (current === token ? null : token));
    setOpenTray(null);
  };

  const handleToggleShared = () => {
    if (sharingLockedByGoal) return;
    setSharedWithPartner((current) => !current);
    setOpenTray(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const taskDraft = buildQuickAddTaskDraft(
      {
        title: draft,
        goalId: selectedGoalId,
        emoji: selectedEmoji,
        colorToken: selectedColor,
        sharedWithPartner,
      },
      goalsById,
      today,
    );

    if (!taskDraft) {
      inputRef.current?.focus({ preventScroll: true });
      return;
    }

    setDraft('');
    setSelectedGoalId(null);
    setSelectedEmoji(null);
    setSelectedColor(null);
    setSharedWithPartner(false);
    setOpenTray(null);
    inputRef.current?.focus({ preventScroll: true });

    const created = await addTask(taskDraft);
    if (created) {
      setAnnouncement(`Added ${created.title} to today.`);
    }
  };

  const handleToggleTask = async (task: DailyTask) => {
    const nextCompleted = !task.is_completed;
    const result = await toggleTask(task.id, nextCompleted, today);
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
  };

  const handleOpenDashboard = () => {
    skipFocusRestoreRef.current = true;
    closeSheet();
    useFeatureUi.getState().open('life', 'goals');
  };

  const coinsToday = coinsEarnedDate === today ? coinsEarnedToday : 0;
  const isFreshEmpty = incompleteTasks.length === 0 && completedTodayTasks.length === 0;
  const isAllClear = incompleteTasks.length === 0 && completedTodayTasks.length > 0;
  const hasDraft = draft.trim().length > 0;

  const panelStyle = {
    '--vv-inset-bottom': `${keyboardInset}px`,
    ...(anchor
      ? {
          '--lp-tasks-popover-top': `${anchor.top}px`,
          '--lp-tasks-popover-left': `${anchor.left}px`,
        }
      : {}),
  } as CSSProperties;

  const renderTaskRow = (task: DailyTask, completed: boolean) => {
    const parentGoal = task.goal_id ? (goalsById[task.goal_id] ?? null) : null;
    const accentToken: ColorToken | null =
      task.color_token ?? (parentGoal ? resolveColorToken(parentGoal.color_token) : null);
    const accentSpec = accentToken ? COLOR_PALETTE[accentToken] : null;
    const goalColorSpec = parentGoal
      ? COLOR_PALETTE[resolveColorToken(parentGoal.color_token, DEFAULT_GOAL_COLOR_TOKEN)]
      : null;
    const carriedOver = !completed && isCarryoverTask(task, today);

    return (
      <li
        key={task.id}
        data-testid={`quick-task-row-${task.id}`}
        className="group relative flex min-h-[48px] items-center gap-1.5 rounded-[14px] bg-[var(--lp-glass-wash)]/70 pr-2.5 transition-colors hover:bg-[var(--lp-glass-wash)]"
      >
        {/* 3px cozy palette color accent bar */}
        <span
          aria-hidden="true"
          className="ml-1.5 h-6 w-[3px] shrink-0 rounded-full"
          style={{
            backgroundColor: accentSpec
              ? accentSpec.accent
              : 'rgba(255, 246, 232, 0.2)',
          }}
        />

        {/* Semantic checkbox with 44x44 mobile tap target */}
        <label className="relative flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center">
          <input
            type="checkbox"
            checked={completed}
            onChange={() => void handleToggleTask(task)}
            aria-label={
              completed ? `Mark ${task.title} incomplete` : `Mark ${task.title} complete`
            }
            className="peer h-5 w-5 cursor-pointer appearance-none rounded-[6px] border border-[var(--lp-glass-border-focus)] bg-transparent transition-colors checked:border-[#5B8C6A] checked:bg-[#5B8C6A] hover:border-[var(--lp-cream)]"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute flex items-center justify-center text-[#FFFDF9] opacity-0 transition-opacity peer-checked:opacity-100"
          >
            <CheckIcon size={13} />
          </span>
        </label>

        {/* Task body */}
        <div className="min-w-0 flex-1 py-2">
          <div className="flex items-center gap-1.5">
            {task.emoji && (
              <span aria-hidden="true" className="shrink-0 text-[15px] leading-none">
                {task.emoji}
              </span>
            )}
            <span
              className={`min-w-0 flex-1 truncate text-[13.5px] leading-snug ${
                completed
                  ? 'text-[var(--lp-glass-muted)] line-through opacity-75'
                  : 'font-medium text-[var(--lp-glass-ink)]'
              }`}
            >
              {task.title}
            </span>
          </div>

          {(parentGoal || task.shared_with_partner || carriedOver) && (
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] leading-none">
              {parentGoal && goalColorSpec && (
                <span
                  className="inline-flex max-w-[170px] items-center gap-1 truncate rounded-full px-2 py-0.5 font-medium"
                  style={{
                    backgroundColor: goalColorSpec.softBg,
                    color: goalColorSpec.darkText,
                  }}
                >
                  <span aria-hidden="true">{parentGoal.emoji ?? DEFAULT_GOAL_EMOJI}</span>
                  <span className="truncate">{parentGoal.title}</span>
                </span>
              )}

              {task.shared_with_partner && (
                <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--lp-glass-wash)] px-1.5 py-0.5 text-[var(--lp-glass-muted)]">
                  <span aria-hidden="true">👥</span>
                  <span>Shared</span>
                </span>
              )}

              {carriedOver && (
                <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--lp-glass-wash)] px-1.5 py-0.5 text-[var(--lp-glass-muted)]/90">
                  <span aria-hidden="true">↩</span>
                  <span>Carried over</span>
                </span>
              )}
            </div>
          )}
        </div>
      </li>
    );
  };

  return (
    <div ref={wrapperRef} className="pointer-events-none fixed inset-0 z-30">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close daily tasks"
        onClick={closeSheet}
        className="pointer-events-auto fixed inset-0 cursor-default bg-[#1a1310]/20 sm:bg-transparent"
      />

      <section
        id={id}
        ref={panelRef}
        role="dialog"
        aria-labelledby={headingId}
        tabIndex={-1}
        data-testid="quick-tasks-sheet"
        data-keyboard-inset={keyboardInset > 0 ? keyboardInset : undefined}
        onPointerDown={stopWorldGestures}
        onTouchStart={stopWorldGestures}
        onTouchEnd={stopWorldGestures}
        className="lp-glass-panel lp-arrive lp-quick-tasks-sheet pointer-events-auto z-40 flex flex-col overflow-hidden outline-none"
        style={panelStyle}
      >
        <h2 id={headingId} className="sr-only">
          Daily tasks quick add
        </h2>

        {/* 1-Line Quick-Add composer (auto-focused on desktop only) */}
        <div className="shrink-0 border-b border-[var(--lp-glass-border)] px-3.5 pb-2.5 pt-3">
          <form onSubmit={(event) => void handleSubmit(event)} className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="flex h-8 w-6 shrink-0 items-center justify-center text-base font-medium text-[var(--lp-glass-muted)]"
            >
              +
            </span>
            <input
              ref={inputRef}
              type="text"
              value={draft}
              maxLength={TASK_TITLE_MAX_LENGTH}
              autoComplete="off"
              enterKeyHint="done"
              onChange={(event) => setDraft(event.target.value)}
              placeholder="Add a task for today..."
              aria-label="Add a task for today"
              // 16px on mobile prevents iOS Safari zoom when keyboard opens.
              className="h-10 min-w-0 flex-1 bg-transparent text-base text-[var(--lp-glass-ink)] caret-[var(--lp-accent-honey)] outline-none placeholder:text-[var(--lp-glass-muted)]/75 sm:text-[14px]"
            />
            <button
              type="submit"
              disabled={!hasDraft}
              aria-label="Add task"
              title="Add task (Enter)"
              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-semibold transition-colors sm:h-9 sm:w-9 ${
                hasDraft
                  ? 'bg-[var(--lp-cream)] text-[var(--lp-espresso)] hover:opacity-90'
                  : 'bg-[var(--lp-glass-wash)] text-[var(--lp-glass-muted)] opacity-50'
              }`}
            >
              ↵
            </button>
            <button
              type="button"
              onClick={closeSheet}
              aria-label="Close daily tasks"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--lp-glass-muted)] transition-colors hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)] sm:hidden"
            >
              <CloseIcon size={16} />
            </button>
          </form>

          {/* Progressive-disclosure pills (>=44px mobile tap targets, 30px desktop, max one tray open at a time) */}
          <div
            role="group"
            aria-label="Task options"
            className="mt-2 flex flex-wrap items-center gap-1.5"
          >
            <button
              type="button"
              data-testid="quick-add-goal-pill"
              aria-expanded={openTray === 'goal'}
              onClick={() => setOpenTray((curr) => (curr === 'goal' ? null : 'goal'))}
              className={`inline-flex min-h-11 max-w-[152px] items-center gap-1 rounded-full border px-2.5 text-[12px] font-medium transition-colors sm:h-[30px] sm:min-h-0 ${
                selectedGoal || openTray === 'goal'
                  ? 'border-[var(--lp-glass-border-focus)] bg-[var(--lp-glass-bg-hover)] text-[var(--lp-glass-ink)]'
                  : 'border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] text-[var(--lp-glass-muted)] hover:text-[var(--lp-glass-ink)]'
              }`}
            >
              <span aria-hidden="true">{selectedGoal?.emoji ?? DEFAULT_GOAL_EMOJI}</span>
              <span className="truncate">{selectedGoal ? selectedGoal.title : 'Goal'}</span>
              <span aria-hidden="true" className="opacity-65">
                ▾
              </span>
            </button>

            <button
              type="button"
              data-testid="quick-add-emoji-pill"
              aria-expanded={openTray === 'emoji'}
              onClick={() => setOpenTray((curr) => (curr === 'emoji' ? null : 'emoji'))}
              className={`inline-flex min-h-11 items-center gap-1 rounded-full border px-2.5 text-[12px] font-medium transition-colors sm:h-[30px] sm:min-h-0 ${
                selectedEmoji || openTray === 'emoji'
                  ? 'border-[var(--lp-glass-border-focus)] bg-[var(--lp-glass-bg-hover)] text-[var(--lp-glass-ink)]'
                  : 'border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] text-[var(--lp-glass-muted)] hover:text-[var(--lp-glass-ink)]'
              }`}
            >
              <span aria-hidden="true">{selectedEmoji ?? '✨'}</span>
              <span>Emoji</span>
            </button>

            <button
              type="button"
              data-testid="quick-add-color-pill"
              aria-expanded={openTray === 'color'}
              onClick={() => setOpenTray((curr) => (curr === 'color' ? null : 'color'))}
              className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium transition-colors sm:h-[30px] sm:min-h-0 ${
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
              <span>{effectiveColor ? COLOR_PALETTE[effectiveColor].name.split(' ')[1] : 'Color'}</span>
            </button>

            <button
              type="button"
              data-testid="quick-add-sharing-pill"
              data-locked={sharingLockedByGoal ? 'true' : undefined}
              disabled={sharingLockedByGoal}
              aria-pressed={effectiveShared}
              aria-label={
                sharingLockedByGoal
                  ? `${effectiveShared ? 'Shared' : 'Solo'} (inherited from selected goal)`
                  : effectiveShared
                    ? 'Shared with partner. Tap to make solo'
                    : 'Solo task. Tap to share with partner'
              }
              title={
                sharingLockedByGoal
                  ? 'Sharing is inherited from the selected goal'
                  : 'Toggle solo or shared with partner'
              }
              onClick={handleToggleShared}
              className={`inline-flex min-h-11 items-center gap-1 rounded-full border px-2.5 text-[12px] font-medium transition-colors sm:h-[30px] sm:min-h-0 ${
                effectiveShared
                  ? 'border-[var(--lp-accent-sage)]/55 bg-[var(--lp-accent-sage)]/20 text-[var(--lp-glass-ink)]'
                  : 'border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] text-[var(--lp-glass-muted)] enabled:hover:text-[var(--lp-glass-ink)]'
              } disabled:cursor-not-allowed disabled:opacity-75`}
            >
              <span aria-hidden="true">{effectiveShared ? '👥' : '🔒'}</span>
              <span>{effectiveShared ? 'Shared' : 'Solo'}</span>
            </button>
          </div>

          {/* Single inline disclosure tray */}
          {openTray === 'goal' && (
            <div
              data-testid="quick-add-goal-tray"
              className="mt-2 flex items-center gap-1.5 overflow-x-auto py-0.5 [scrollbar-width:none]"
            >
              {selectedGoalId !== null && (
                <button
                  type="button"
                  onClick={() => handleSelectGoal(null)}
                  className="inline-flex h-11 shrink-0 items-center rounded-full border border-[var(--lp-glass-border)] px-3 text-[12px] text-[var(--lp-glass-muted)] hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)] sm:h-8 sm:px-2.5"
                >
                  No goal
                </button>
              )}
              {activeGoals.length === 0 ? (
                <span className="px-1 text-[12px] text-[var(--lp-glass-muted)]">
                  No active goals yet.
                </span>
              ) : (
                activeGoals.map((goal) => {
                  const isSelected = goal.id === selectedGoalId;
                  const spec =
                    COLOR_PALETTE[resolveColorToken(goal.color_token, DEFAULT_GOAL_COLOR_TOKEN)];
                  return (
                    <button
                      key={goal.id}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => handleSelectGoal(goal.id)}
                      className={`inline-flex h-11 max-w-[190px] shrink-0 items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium transition-colors sm:h-8 sm:px-2.5 ${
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
                      {goal.shared_with_partner && (
                        <span aria-hidden="true" className="text-[11px] opacity-80">
                          👥
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          )}

          {openTray === 'emoji' && (
            <div
              data-testid="quick-add-emoji-tray"
              role="group"
              aria-label="Quick emoji choices"
              className="mt-2 flex items-center gap-1 overflow-x-auto py-0.5 [scrollbar-width:none]"
            >
              {TASK_EMOJI_PALETTE.map((emoji) => {
                const active = selectedEmoji === emoji;
                return (
                  <button
                    key={emoji}
                    type="button"
                    aria-pressed={active}
                    aria-label={`Emoji ${emoji}`}
                    onClick={() => handleSelectEmoji(emoji)}
                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full border text-[17px] leading-none transition-colors sm:h-9 sm:w-9 ${
                      active
                        ? 'border-[var(--lp-cream)] bg-[var(--lp-cream)]/16'
                        : 'border-transparent bg-[var(--lp-glass-wash)] hover:border-[var(--lp-glass-border)]'
                    }`}
                  >
                    <span aria-hidden="true">{emoji}</span>
                  </button>
                );
              })}
            </div>
          )}

          {openTray === 'color' && (
            <div
              data-testid="quick-add-color-tray"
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
                    aria-label={spec.name}
                    title={spec.name}
                    onClick={() => handleSelectColor(token)}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-transform active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100 sm:h-8 sm:w-8"
                  >
                    <span
                      aria-hidden="true"
                      className={`h-5 w-5 rounded-full transition-shadow ${
                        active ? 'ring-2 ring-[var(--lp-cream)] ring-offset-2 ring-offset-[#221915]' : ''
                      }`}
                      style={{ backgroundColor: spec.accent }}
                    />
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Store error notice (if any) */}
        {notice && (
          <div
            role="status"
            className="mx-3.5 mt-2 flex shrink-0 items-center gap-2 rounded-xl border border-[var(--lp-accent-honey)]/45 bg-[var(--lp-accent-honey)]/15 py-1 pl-3 pr-1 text-[12px]"
          >
            <span className="min-w-0 flex-1">{notice}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Dismiss notice"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--lp-glass-muted)] hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)] sm:h-8 sm:w-8"
            >
              <CloseIcon size={13} />
            </button>
          </div>
        )}

        {/* Today's Focus checklist + collapsible Completed today */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 py-2.5">
          <div className="relative mb-2 flex items-center justify-between gap-2">
            <p
              data-testid="quick-tasks-today-heading"
              className="lp-tabular text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--lp-glass-muted)]"
            >
              {isAllClear
                ? 'TODAY · All clear'
                : `TODAY · ${incompleteTasks.length} left`}
            </p>

            <div className="relative flex items-center gap-2">
              {coinFloat && (
                <span
                  key={coinFloat.id}
                  data-testid="task-coin-float"
                  aria-hidden="true"
                  className="lp-tasks-coin-float lp-tabular pointer-events-none absolute -top-5 right-0 whitespace-nowrap rounded-full bg-[#D98A2B]/25 px-2 py-0.5 text-[11px] font-semibold text-[var(--lp-coin-light)]"
                >
                  +{coinFloat.amount} 🪙
                </span>
              )}
              {coinsToday > 0 && (
                <span
                  data-testid="quick-tasks-coins-today"
                  className="lp-tabular inline-flex items-center gap-1 rounded-full bg-[var(--lp-glass-wash)] px-2 py-0.5 text-[11px] font-semibold text-[var(--lp-coin-light)]"
                >
                  <span aria-hidden="true">🪙</span>+{coinsToday}
                </span>
              )}
            </div>
          </div>

          {incompleteTasks.length > 0 ? (
            <ul className="space-y-1.5" aria-label="Today's incomplete tasks">
              {incompleteTasks.map((task) => renderTaskRow(task, false))}
            </ul>
          ) : isFreshEmpty ? (
            <p
              data-testid="quick-tasks-empty-fresh"
              className="py-5 text-center text-[13px] leading-relaxed text-[var(--lp-glass-muted)]"
            >
              A calm slate for today. Add 1–3 small wins above.
            </p>
          ) : (
            <p
              data-testid="quick-tasks-empty-all-clear"
              className="py-5 text-center text-[13px] leading-relaxed text-[var(--lp-glass-muted)]"
            >
              All clear for today ✨ Enjoy your planet together.
            </p>
          )}

          {completedTodayTasks.length > 0 && (
            <div className="mt-3">
              <button
                type="button"
                data-testid="quick-tasks-completed-toggle"
                aria-expanded={showCompleted}
                onClick={() => setShowCompleted((open) => !open)}
                className="flex min-h-11 w-full items-center gap-1.5 rounded-xl px-1.5 text-left text-[12px] font-medium text-[var(--lp-glass-muted)] transition-colors hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)] sm:min-h-9"
              >
                <span aria-hidden="true" className="text-[11px]">
                  {showCompleted ? '▾' : '▸'}
                </span>
                <span>Completed today ({completedTodayTasks.length})</span>
              </button>

              {showCompleted && (
                <ul
                  data-testid="quick-tasks-completed-list"
                  aria-label="Completed today"
                  className="mt-1.5 space-y-1.5"
                >
                  {completedTodayTasks.map((task) => renderTaskRow(task, true))}
                </ul>
              )}
            </div>
          )}
        </div>

        {/* Footer link to full Goals & Tasks view inside LifeModulesDrawer */}
        <div className="shrink-0 border-t border-[var(--lp-glass-border)] px-3.5 py-2">
          <button
            type="button"
            data-testid="open-goals-tasks-link"
            onClick={handleOpenDashboard}
            className="flex min-h-11 w-full items-center justify-between rounded-xl px-2 text-[13px] font-semibold text-[var(--lp-glass-ink)] transition-colors hover:bg-[var(--lp-glass-wash)]"
          >
            <span>Open Goals &amp; Tasks →</span>
          </button>
        </div>

        {/* Polite screen-reader announcements for task completions */}
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-testid="quick-tasks-live-region"
          className="sr-only"
        >
          {announcement}
        </div>
      </section>
    </div>
  );
}
