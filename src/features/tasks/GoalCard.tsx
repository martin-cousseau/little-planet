'use client';

import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { TrashIcon } from '@/features/shared/icons';
import { DeleteButton, ICON_BUTTON, QUIET } from '@/features/shared/ui';
import { CloseIcon, PencilIcon } from '@/hud/icons';
import type { DailyTask, ProjectGoal } from '@/lib/supabase/client';
import type { SpaceMemberSummary } from '@/store/worldStore';
import {
  formatGoalTargetDate,
  MANUAL_PROGRESS_STEPS,
  resolveTaskAttribution,
  type TaskAttribution,
} from './dashboardHelpers';
import { TASK_TITLE_MAX_LENGTH } from './helpers';
import {
  COLOR_PALETTE,
  DEFAULT_GOAL_COLOR_TOKEN,
  DEFAULT_GOAL_EMOJI,
  resolveColorToken,
} from './palette';
import { TaskRow } from './TaskRow';

export interface GoalCardProps {
  goal: ProjectGoal;
  linkedTasks: readonly DailyTask[];
  attachableTasks: readonly DailyTask[];
  ownerId: string;
  partnerNickname: string;
  spaceMembers?: readonly Pick<SpaceMemberSummary, 'userId' | 'displayName'>[];
  localToday: string;
  activeCoinFloat: { id: number; taskId: string; amount: number } | null;
  onEdit: (goal: ProjectGoal) => void;
  onDelete: (goal: ProjectGoal) => void;
  onToggleTask: (task: DailyTask) => void;
  onAddTask: (goal: ProjectGoal, title: string, pinToToday: boolean) => Promise<boolean>;
  onAttachTask: (task: DailyTask, goal: ProjectGoal) => Promise<void>;
  onDetachTask: (task: DailyTask) => Promise<void>;
  onTogglePinToday: (task: DailyTask) => Promise<void>;
  onManualProgress: (goal: ProjectGoal, progressPct: number) => Promise<void>;
}

/**
 * Redesigned cozy Goal Card (Phase 3 / LIT-116):
 * - Curated emoji + WCAG-AA color-token accent, title, target date, Shared/Private pill
 * - Live animated progress bar (`X/Y tasks · pct%` when linked; manual quick-steps ONLY when 0 linked)
 * - Zero-modal inline `+ Add task` (inherits goal sharing + optional ☀️ Today pin & Shift+Enter)
 * - 1-tap `Attach existing` quick picker for unlinked standalone tasks + clean detach on linked tasks
 * - 1-tap check-off & `☀️` Pin-to-Today directly inside the card, with shared task attribution
 */
export function GoalCard({
  goal,
  linkedTasks,
  attachableTasks,
  ownerId,
  partnerNickname,
  spaceMembers,
  localToday,
  activeCoinFloat,
  onEdit,
  onDelete,
  onToggleTask,
  onAddTask,
  onAttachTask,
  onDetachTask,
  onTogglePinToday,
  onManualProgress,
}: GoalCardProps) {
  const [addingTask, setAddingTask] = useState(false);
  const [taskDraft, setTaskDraft] = useState('');
  const [pinNewToToday, setPinNewToToday] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [showCompleted, setShowCompleted] = useState(false);
  const shortcutHintId = useId();
  const addInputRef = useRef<HTMLInputElement | null>(null);
  const addBtnRef = useRef<HTMLButtonElement | null>(null);
  const attachBtnRef = useRef<HTMLButtonElement | null>(null);
  const restoreAddFocusRef = useRef(false);
  const restoreAttachFocusRef = useRef(false);

  const mine = goal.user_id === ownerId;
  const colorToken = resolveColorToken(goal.color_token, DEFAULT_GOAL_COLOR_TOKEN);
  const colorSpec = COLOR_PALETTE[colorToken];
  const emoji = goal.emoji ?? DEFAULT_GOAL_EMOJI;

  const { activeTasks, completedTasks } = useMemo(() => {
    const active: DailyTask[] = [];
    const done: DailyTask[] = [];
    for (const task of linkedTasks) {
      if (task.is_completed) done.push(task);
      else active.push(task);
    }
    return { activeTasks: active, completedTasks: done };
  }, [linkedTasks]);

  const totalTasks = linkedTasks.length;
  const completedCount = completedTasks.length;
  const isTaskDriven = totalTasks > 0;
  const progressPct = isTaskDriven
    ? Math.round((completedCount / totalTasks) * 100)
    : goal.progress_pct;

  // Summarize unique completers for the collapsed completed accordion on shared goals.
  const completedAttributions = useMemo(() => {
    if (!goal.shared_with_partner || completedTasks.length === 0) return [];
    const seen = new Set<string>();
    const list: TaskAttribution[] = [];
    for (const task of completedTasks) {
      const attr = resolveTaskAttribution(
        task.completed_by,
        ownerId,
        partnerNickname,
        spaceMembers,
      );
      if (!attr) continue;
      const key = attr.isSelf ? 'self' : `partner:${attr.displayName}`;
      if (!seen.has(key)) {
        seen.add(key);
        list.push(attr);
      }
    }
    return list;
  }, [completedTasks, goal.shared_with_partner, ownerId, partnerNickname, spaceMembers]);

  useEffect(() => {
    if (addingTask) {
      addInputRef.current?.focus({ preventScroll: true });
    } else if (restoreAddFocusRef.current) {
      restoreAddFocusRef.current = false;
      addBtnRef.current?.focus({ preventScroll: true });
    }
  }, [addingTask]);

  useEffect(() => {
    if (!attachOpen && restoreAttachFocusRef.current) {
      restoreAttachFocusRef.current = false;
      attachBtnRef.current?.focus({ preventScroll: true });
    }
  }, [attachOpen]);

  // Auto-close attach picker once no standalone tasks remain.
  const showAttachPicker = attachOpen && attachableTasks.length > 0;

  const submitNewTask = async (pinToday: boolean) => {
    const clean = taskDraft.trim();
    if (!clean) {
      addInputRef.current?.focus({ preventScroll: true });
      return;
    }
    setTaskDraft('');
    const ok = await onAddTask(goal, clean, pinToday);
    if (ok) {
      addInputRef.current?.focus({ preventScroll: true });
    }
  };

  const handleInlineSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    await submitNewTask(pinNewToToday);
  };

  const targetDateLabel = goal.target_date
    ? formatGoalTargetDate(goal.target_date, localToday)
    : null;

  return (
    <li
      data-testid={`goal-card-${goal.id}`}
      data-goal-mode={isTaskDriven ? 'auto' : 'manual'}
      data-goal-status={goal.status}
      className={`lp-card relative overflow-hidden p-3.5 transition-opacity ${
        goal.status === 'active' ? '' : 'opacity-85'
      }`}
      style={{
        borderLeftWidth: '3px',
        borderLeftColor: colorSpec.accent,
      }}
    >
      {/* Card Header */}
      <div className="flex items-start gap-2.5">
        <span
          aria-hidden="true"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[18px] leading-none"
          style={{ backgroundColor: colorSpec.softBg }}
        >
          {emoji}
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-1">
            <h4 className="min-w-0 flex-1 break-words text-[14.5px] font-semibold leading-snug text-[var(--lp-glass-ink)]">
              {goal.title}
            </h4>

            {mine && (
              <div className="-mr-1 -mt-1 flex shrink-0 items-center">
                <button
                  type="button"
                  onClick={() => onEdit(goal)}
                  aria-label={`Edit ${goal.title}`}
                  className={ICON_BUTTON}
                >
                  <PencilIcon size={15} />
                </button>
                <DeleteButton
                  label={`Delete ${goal.title}`}
                  icon={<TrashIcon size={15} />}
                  onDelete={() => onDelete(goal)}
                />
              </div>
            )}
          </div>

          {/* Concise metadata row */}
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px] leading-none">
            {goal.shared_with_partner ? (
              <span
                data-testid={`goal-sharing-pill-${goal.id}`}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--lp-accent-sage)]/18 px-2 py-0.5 font-medium text-[var(--lp-live)]"
              >
                <span aria-hidden="true">👥</span>
                <span>{`Shared with ${partnerNickname}`}</span>
              </span>
            ) : (
              mine && (
                <span
                  data-testid={`goal-sharing-pill-${goal.id}`}
                  className={`inline-flex items-center gap-1 rounded-full bg-[var(--lp-glass-wash)] px-2 py-0.5 font-medium ${QUIET}`}
                >
                  <span aria-hidden="true">🔒</span>
                  <span>only you</span>
                </span>
              )
            )}

            {targetDateLabel && (
              <span
                data-testid={`goal-target-date-${goal.id}`}
                className={`inline-flex items-center gap-0.5 ${QUIET}`}
              >
                <span aria-hidden="true">·</span>
                <span>{targetDateLabel}</span>
              </span>
            )}

            {goal.status === 'paused' && (
              <span className="rounded-full bg-[var(--lp-glass-wash)] px-2 py-0.5 font-medium text-[var(--lp-glass-muted)]">
                Paused
              </span>
            )}

            {goal.status === 'done' && (
              <span className="rounded-full bg-[#5B8C6A]/25 px-2 py-0.5 font-semibold text-[#A8D5B5]">
                Done ✓
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Live Animated Progress Bar */}
      <div className="mt-3 flex items-center gap-2.5">
        <div
          role="progressbar"
          aria-label={`Progress of ${goal.title}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progressPct}
          data-testid={`goal-progress-bar-${goal.id}`}
          className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--lp-glass-ink)]/14"
        >
          <div
            data-testid={`goal-progress-fill-${goal.id}`}
            className="lp-tasks-progress-bar h-full rounded-full transition-[width] duration-300 ease-[var(--lp-ease-spring)] motion-reduce:transition-none"
            style={{
              width: `${progressPct}%`,
              backgroundColor: colorSpec.accent,
            }}
          />
        </div>
        <span
          data-testid={`goal-progress-label-${goal.id}`}
          className="lp-tabular shrink-0 text-[12px] font-semibold text-[var(--lp-glass-ink)]"
        >
          {isTaskDriven
            ? `${completedCount}/${totalTasks} ${totalTasks === 1 ? 'task' : 'tasks'} · ${progressPct}%`
            : `${progressPct}% · Manual`}
        </span>
      </div>

      {/* Manual Quick-Steps Fallback — ONLY when 0 tasks are linked */}
      {!isTaskDriven && (
        <div
          role="group"
          aria-label={`Manual progress for ${goal.title}`}
          data-testid={`goal-manual-steps-${goal.id}`}
          className="mt-2.5 flex items-center gap-1 rounded-[12px] bg-[var(--lp-glass-wash)] p-1"
        >
          {MANUAL_PROGRESS_STEPS.map((step) => {
            const isDoneStep = step === 100;
            const active = isDoneStep
              ? goal.status === 'done' || goal.progress_pct === 100
              : goal.progress_pct === step && goal.status !== 'done';
            return (
              <button
                key={step}
                type="button"
                aria-pressed={active}
                data-testid={`goal-manual-step-${goal.id}-${step}`}
                onClick={() => void onManualProgress(goal, step)}
                className={`lp-tabular flex min-h-11 flex-1 items-center justify-center rounded-[9px] px-1.5 text-[12px] font-semibold transition-colors sm:min-h-8 ${
                  active
                    ? 'bg-[var(--lp-cream)] text-[var(--lp-espresso)]'
                    : `${QUIET} hover:bg-[var(--lp-glass-ink)]/10 hover:text-[var(--lp-glass-ink)]`
                }`}
              >
                {isDoneStep ? 'Done' : `${step}%`}
              </button>
            );
          })}
        </div>
      )}

      {/* Linked Tasks inside the Goal Card */}
      {isTaskDriven && (
        <div className="mt-3 space-y-1.5 border-t border-[var(--lp-glass-border)] pt-2.5">
          {activeTasks.length > 0 && (
            <ul
              aria-label={`Active tasks for ${goal.title}`}
              className="space-y-1.5"
            >
              {activeTasks.map((task) => (
                <TaskRow
                  key={task.id}
                  task={task}
                  localToday={localToday}
                  ownerId={ownerId}
                  partnerNickname={partnerNickname}
                  spaceMembers={spaceMembers}
                  parentGoal={goal}
                  variant="goal"
                  coinFloat={
                    activeCoinFloat && activeCoinFloat.taskId === task.id
                      ? { id: activeCoinFloat.id, amount: activeCoinFloat.amount }
                      : null
                  }
                  onToggle={onToggleTask}
                  onTogglePinToday={(item) => void onTogglePinToday(item)}
                  onDetach={(item) => void onDetachTask(item)}
                />
              ))}
            </ul>
          )}

          {completedTasks.length > 0 && (
            <div>
              <button
                type="button"
                data-testid={`goal-completed-toggle-${goal.id}`}
                aria-expanded={showCompleted}
                onClick={() => setShowCompleted((open) => !open)}
                className="flex min-h-11 w-full flex-wrap items-center gap-1.5 rounded-xl px-1.5 text-left text-[12px] font-medium text-[var(--lp-glass-muted)] transition-colors hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)] sm:min-h-8"
              >
                <span aria-hidden="true" className="text-[11px]">
                  {showCompleted ? '▾' : '▸'}
                </span>
                <span>
                  {completedTasks.length} completed{' '}
                  {completedTasks.length === 1 ? 'task' : 'tasks'}
                </span>
                {completedAttributions.length > 0 && (
                  <span
                    data-testid={`goal-completed-attribution-${goal.id}`}
                    className="inline-flex flex-wrap items-center gap-1 text-[11px]"
                  >
                    {completedAttributions.map((attr) => (
                      <span
                        key={attr.isSelf ? 'self' : attr.displayName}
                        title={attr.ariaLabel}
                        className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 ${
                          attr.isSelf
                            ? 'bg-[var(--lp-glass-wash)] text-[var(--lp-glass-muted)]'
                            : 'bg-[var(--lp-accent-sage)]/20 text-[var(--lp-live)]'
                        }`}
                      >
                        <span aria-hidden="true">✓</span>
                        <span>{attr.displayName}</span>
                      </span>
                    ))}
                  </span>
                )}
              </button>

              {showCompleted && (
                <ul
                  data-testid={`goal-completed-list-${goal.id}`}
                  aria-label={`Completed tasks for ${goal.title}`}
                  className="mt-1.5 space-y-1.5"
                >
                  {completedTasks.map((task) => (
                    <TaskRow
                      key={task.id}
                      task={task}
                      localToday={localToday}
                      ownerId={ownerId}
                      partnerNickname={partnerNickname}
                      spaceMembers={spaceMembers}
                      parentGoal={goal}
                      variant="goal"
                      coinFloat={
                        activeCoinFloat && activeCoinFloat.taskId === task.id
                          ? { id: activeCoinFloat.id, amount: activeCoinFloat.amount }
                          : null
                      }
                      onToggle={onToggleTask}
                      onDetach={(item) => void onDetachTask(item)}
                    />
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}

      {/* Inline Zero-Modal Actions: + Add task & Attach existing */}
      <div className="mt-3 border-t border-[var(--lp-glass-border)] pt-2.5">
        {addingTask ? (
          <form
            data-testid={`goal-add-task-form-${goal.id}`}
            onSubmit={(event) => void handleInlineSubmit(event)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                restoreAddFocusRef.current = true;
                setAddingTask(false);
                setTaskDraft('');
              }
            }}
            className="space-y-1.5"
          >
            <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center">
              <input
                ref={addInputRef}
                type="text"
                value={taskDraft}
                maxLength={TASK_TITLE_MAX_LENGTH}
                autoComplete="off"
                enterKeyHint="done"
                aria-label={`Add task to ${goal.title}`}
                aria-describedby={shortcutHintId}
                placeholder="Add a step…"
                onChange={(event) => setTaskDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && event.shiftKey) {
                    event.preventDefault();
                    void submitNewTask(true);
                  }
                }}
                className="h-11 w-full rounded-xl border border-[var(--lp-glass-border-focus)] bg-[var(--lp-glass-wash)] px-3 text-base text-[var(--lp-glass-ink)] outline-none placeholder:text-[var(--lp-glass-muted)]/70 focus:border-[var(--lp-accent-honey)] sm:h-9 sm:min-w-[140px] sm:flex-1 sm:text-[13.5px]"
              />

              <div className="flex items-center justify-between gap-1.5 sm:shrink-0 sm:justify-end">
                <button
                  type="button"
                  data-testid={`goal-add-pin-today-${goal.id}`}
                  aria-pressed={pinNewToToday}
                  aria-label="Pin new task to today"
                  title="Schedule this new task for Today"
                  onClick={() => setPinNewToToday((prev) => !prev)}
                  className={`inline-flex h-11 shrink-0 items-center gap-1 rounded-full border px-2.5 text-[12px] font-medium transition-colors sm:h-9 ${
                    pinNewToToday
                      ? 'border-[#D98A2B]/55 bg-[#D98A2B]/20 text-[#F6C784]'
                      : 'border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] text-[var(--lp-glass-muted)] hover:text-[var(--lp-glass-ink)]'
                  }`}
                >
                  <span aria-hidden="true">☀️</span>
                  <span>Today</span>
                </button>

                <div className="flex items-center gap-1.5">
                  <button
                    type="submit"
                    disabled={taskDraft.trim().length === 0}
                    aria-label={`Save task for ${goal.title}`}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--lp-cream)] text-sm font-semibold text-[var(--lp-espresso)] transition-opacity hover:opacity-90 disabled:opacity-40 sm:h-9 sm:w-9"
                  >
                    ↵
                  </button>

                  <button
                    type="button"
                    aria-label={`Cancel adding task to ${goal.title}`}
                    onClick={() => {
                      restoreAddFocusRef.current = true;
                      setAddingTask(false);
                      setTaskDraft('');
                    }}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--lp-glass-muted)] hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)] sm:h-9 sm:w-9"
                  >
                    <CloseIcon size={14} />
                  </button>
                </div>
              </div>
            </div>

            <p
              id={shortcutHintId}
              data-testid={`goal-add-shortcut-hint-${goal.id}`}
              className="hidden pl-1 text-[11px] leading-snug text-[var(--lp-glass-muted)] sm:block pointer-coarse:hidden"
            >
              Tip: press Shift+Enter to add and pin to Today
            </p>
          </form>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              ref={addBtnRef}
              type="button"
              data-testid={`goal-add-task-btn-${goal.id}`}
              onClick={() => {
                setAttachOpen(false);
                setAddingTask(true);
              }}
              className="inline-flex min-h-11 items-center gap-1 rounded-full border border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] px-3 text-[12.5px] font-semibold text-[var(--lp-glass-ink)] transition-colors hover:bg-[var(--lp-glass-bg-hover)] sm:min-h-8 sm:text-[12px]"
            >
              <span aria-hidden="true">+</span>
              <span>Add task</span>
            </button>

            {attachableTasks.length > 0 && (
              <button
                ref={attachBtnRef}
                type="button"
                data-testid={`goal-attach-btn-${goal.id}`}
                aria-expanded={showAttachPicker}
                onClick={() => setAttachOpen((open) => !open)}
                className={`inline-flex min-h-11 items-center gap-1 rounded-full border px-3 text-[12.5px] font-medium transition-colors sm:min-h-8 sm:text-[12px] ${
                  showAttachPicker
                    ? 'border-[var(--lp-glass-border-focus)] bg-[var(--lp-glass-bg-hover)] text-[var(--lp-glass-ink)]'
                    : 'border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] text-[var(--lp-glass-muted)] hover:text-[var(--lp-glass-ink)]'
                }`}
              >
                <span aria-hidden="true">🔗</span>
                <span>{`Attach existing (${attachableTasks.length})`}</span>
              </button>
            )}
          </div>
        )}

        {/* Inline 1-tap Attach Existing picker */}
        {showAttachPicker && (
          <div
            data-testid={`goal-attach-picker-${goal.id}`}
            role="group"
            aria-label={`Attach existing task to ${goal.title}`}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                restoreAttachFocusRef.current = true;
                setAttachOpen(false);
              }
            }}
            className="mt-2 rounded-xl border border-[var(--lp-glass-border)] bg-[var(--lp-glass-bg-dense)]/70 p-2"
          >
            <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
              <span className={`text-[11px] font-medium ${QUIET}`}>
                Tap a standalone task to attach it
              </span>
              <button
                type="button"
                onClick={() => {
                  restoreAttachFocusRef.current = true;
                  setAttachOpen(false);
                }}
                aria-label="Close attach picker"
                className="inline-flex min-h-11 items-center rounded-full px-2.5 text-[12px] font-medium text-[var(--lp-glass-muted)] hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)] sm:min-h-7 sm:text-[11px]"
              >
                Done
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {attachableTasks.map((candidate) => (
                <button
                  key={candidate.id}
                  type="button"
                  data-testid={`attach-candidate-${goal.id}-${candidate.id}`}
                  onClick={() => void onAttachTask(candidate, goal)}
                  className="inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-full border border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] px-3 text-[12px] font-medium text-[var(--lp-glass-ink)] transition-colors hover:border-[var(--lp-glass-border-focus)] hover:bg-[var(--lp-glass-bg-hover)] sm:min-h-8"
                >
                  <span aria-hidden="true" className="shrink-0">
                    {candidate.emoji ?? '+'}
                  </span>
                  <span className="min-w-0 truncate">{candidate.title}</span>
                  {candidate.is_completed && (
                    <span className="shrink-0 text-[11px] text-[#A8D5B5]">✓</span>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </li>
  );
}
