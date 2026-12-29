'use client';

import { TrashIcon } from '@/features/shared/icons';
import { CheckIcon } from '@/hud/icons';
import type { ColorToken, DailyTask, ProjectGoal } from '@/lib/supabase/client';
import type { SpaceMemberSummary } from '@/store/worldStore';
import { resolveTaskAttribution } from './dashboardHelpers';
import { isCarryoverTask } from './helpers';
import {
  COLOR_PALETTE,
  DEFAULT_GOAL_COLOR_TOKEN,
  DEFAULT_GOAL_EMOJI,
  resolveColorToken,
} from './palette';
import { TaskActionsMenu, type TaskActionMenuItem } from './TaskActionsMenu';

export interface TaskRowProps {
  task: DailyTask;
  localToday: string;
  ownerId: string;
  partnerNickname: string;
  spaceMembers?: readonly Pick<SpaceMemberSummary, 'userId' | 'displayName'>[];
  /** Parent goal metadata when rendered in Today's Focus (renders cozy tinted Goal pill). */
  parentGoal?: ProjectGoal | null;
  /** 'today' shows Goal pill & carryover actions; 'goal' shows Pin-to-Today & Detach actions. */
  variant: 'today' | 'goal';
  /** Active +3 coin micro-float anchored on the checkbox when just checked off. */
  coinFloat?: { id: number; amount: number } | null;
  onToggle: (task: DailyTask) => void;
  onGoalClick?: (goalId: string) => void;
  onDismissCarryover?: (task: DailyTask) => void;
  onTogglePinToday?: (task: DailyTask) => void;
  onDetach?: (task: DailyTask) => void;
  onDelete?: (task: DailyTask) => void;
}

function UnlinkIcon() {
  return (
    <svg
      aria-hidden="true"
      width={15}
      height={15}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71" />
      <path d="m5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71" />
      <line x1="8" y1="2" x2="8" y2="5" />
      <line x1="2" y1="8" x2="5" y2="8" />
      <line x1="16" y1="19" x2="16" y2="22" />
      <line x1="19" y1="16" x2="22" y2="16" />
    </svg>
  );
}

/**
 * Shared cozy task row for Today's Focus and inline Goal Card lists:
 * - 3px color_token left accent bar
 * - 44x44px tactile semantic checkbox + inline +3 coin micro-float
 * - Goal pill (Today list), gentle Carried over indicator + dismiss/reschedule action
 * - Dynamic shared task attribution chip (`completed_by`: You vs partner initial/name)
 * - 1-tap Pin-to-Today toggle and clean Detach action inside Goal cards
 */
export function TaskRow({
  task,
  localToday,
  ownerId,
  partnerNickname,
  spaceMembers,
  parentGoal = null,
  variant,
  coinFloat = null,
  onToggle,
  onGoalClick,
  onDismissCarryover,
  onTogglePinToday,
  onDetach,
  onDelete,
}: TaskRowProps) {
  const completed = task.is_completed;
  const accentToken: ColorToken | null =
    task.color_token ?? (parentGoal ? resolveColorToken(parentGoal.color_token) : null);
  const accentSpec = accentToken ? COLOR_PALETTE[accentToken] : null;
  const goalColorSpec = parentGoal
    ? COLOR_PALETTE[resolveColorToken(parentGoal.color_token, DEFAULT_GOAL_COLOR_TOKEN)]
    : null;
  const carriedOver = !completed && isCarryoverTask(task, localToday);
  const isPinnedToday = task.scheduled_date !== null && task.scheduled_date <= localToday;
  const attribution =
    task.shared_with_partner && completed
      ? resolveTaskAttribution(task.completed_by, ownerId, partnerNickname, spaceMembers)
      : null;

  const canDelete =
    Boolean(onDelete) &&
    (task.user_id === ownerId || (task.goal_id !== null && task.shared_with_partner));

  const showGoalPill = variant === 'today' && parentGoal !== null && goalColorSpec !== null;
  const showStandaloneSharedPill =
    variant === 'today' && task.shared_with_partner && !completed && !parentGoal;
  const showMobilePinnedPill = variant === 'goal' && !completed && isPinnedToday;
  const hasAlwaysVisibleMeta =
    showGoalPill || showStandaloneSharedPill || carriedOver || attribution !== null;
  const hasMetaRow = hasAlwaysVisibleMeta || showMobilePinnedPill;

  const goalMenuItems: TaskActionMenuItem[] = [];
  if (variant === 'goal' && !completed && onTogglePinToday) {
    goalMenuItems.push({
      id: 'pin-today',
      testId: `task-menu-pin-today-${task.id}`,
      label: isPinnedToday ? 'Unpin from Today' : 'Pin to Today',
      icon: <span>{isPinnedToday ? '☀️' : '☀'}</span>,
      accent: isPinnedToday,
      onSelect: () => onTogglePinToday(task),
    });
  }
  if (variant === 'goal' && onDetach) {
    goalMenuItems.push({
      id: 'detach',
      testId: `task-menu-detach-${task.id}`,
      label: 'Detach from goal',
      icon: <UnlinkIcon />,
      onSelect: () => onDetach(task),
    });
  }

  return (
    <li
      data-testid={`task-row-${task.id}`}
      data-completed={completed ? 'true' : 'false'}
      className="group relative flex min-h-[48px] items-center gap-1 rounded-[14px] bg-[var(--lp-glass-wash)]/75 pr-1.5 transition-colors hover:bg-[var(--lp-glass-wash)]"
    >
      {/* 3px cozy palette color accent bar */}
      <span
        aria-hidden="true"
        data-testid={`task-accent-${task.id}`}
        className="ml-1.5 h-6 w-[3px] shrink-0 rounded-full"
        style={{
          backgroundColor: accentSpec ? accentSpec.accent : 'rgba(255, 246, 232, 0.2)',
        }}
      />

      {/* Semantic checkbox with >=44x44px tap target and inline +3 coin micro-float */}
      <label className="relative flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center">
        <input
          type="checkbox"
          checked={completed}
          onChange={() => onToggle(task)}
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
        {coinFloat && (
          <span
            key={coinFloat.id}
            data-testid={`task-coin-float-${task.id}`}
            aria-hidden="true"
            className="lp-tasks-coin-float lp-tabular pointer-events-none absolute -top-4 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-full bg-[#D98A2B]/30 px-1.5 py-0.5 text-[11px] font-semibold text-[var(--lp-coin-light)]"
          >
            +{coinFloat.amount}
          </span>
        )}
      </label>

      {/* Main title & concise contextual chips */}
      <div className="min-w-0 flex-1 py-2">
        <div className="flex items-start gap-1.5">
          {task.emoji && (
            <span aria-hidden="true" className="mt-[1.5px] shrink-0 text-[15px] leading-none">
              {task.emoji}
            </span>
          )}
          <span
            className={`min-w-0 flex-1 break-words [overflow-wrap:anywhere] text-[13.5px] leading-snug ${
              completed
                ? 'text-[var(--lp-glass-muted)] line-through opacity-75'
                : 'font-medium text-[var(--lp-glass-ink)]'
            }`}
          >
            {task.title}
          </span>
        </div>

        {hasMetaRow && (
          <div
            data-testid={`task-meta-row-${task.id}`}
            className={`mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-4 text-[11px] leading-none sm:mt-1 sm:gap-1.5 ${
              !hasAlwaysVisibleMeta && showMobilePinnedPill ? 'sm:hidden' : ''
            }`}
          >
            {/* Interactive goal pill: 28px (min-h-7) + 2×8px (after:-inset-y-2) = 44px mobile tap area;
                outer button avoids overflow:hidden so ::after is never clipped while inner span truncates. */}
            {showGoalPill && parentGoal && goalColorSpec && (
              onGoalClick ? (
                <button
                  type="button"
                  onClick={() => onGoalClick(parentGoal.id)}
                  aria-label={`View goal ${parentGoal.title}`}
                  className="relative inline-flex min-h-7 max-w-[min(180px,100%)] items-center gap-1 rounded-full px-2.5 py-1 font-medium leading-tight transition-opacity after:absolute after:-inset-x-0.5 after:-inset-y-2 hover:opacity-90 sm:min-h-0 sm:px-2 sm:py-0.5 sm:after:-inset-y-1.5"
                  style={{
                    backgroundColor: goalColorSpec.softBg,
                    color: goalColorSpec.darkText,
                  }}
                >
                  <span aria-hidden="true" className="shrink-0">
                    {parentGoal.emoji ?? DEFAULT_GOAL_EMOJI}
                  </span>
                  <span className="min-w-0 truncate">{parentGoal.title}</span>
                </button>
              ) : (
                <span
                  className="inline-flex max-w-[min(180px,100%)] items-center gap-1 rounded-full px-2 py-0.5 font-medium leading-tight"
                  style={{
                    backgroundColor: goalColorSpec.softBg,
                    color: goalColorSpec.darkText,
                  }}
                >
                  <span aria-hidden="true" className="shrink-0">
                    {parentGoal.emoji ?? DEFAULT_GOAL_EMOJI}
                  </span>
                  <span className="min-w-0 truncate">{parentGoal.title}</span>
                </span>
              )
            )}

            {showMobilePinnedPill && (
              <span
                data-testid={`task-pinned-badge-${task.id}`}
                className="inline-flex items-center gap-1 rounded-full border border-[#D98A2B]/45 bg-[#D98A2B]/18 px-2 py-0.5 font-medium leading-tight text-[#F6C784] sm:hidden"
              >
                <span aria-hidden="true">☀️</span>
                <span>Today</span>
              </span>
            )}

            {showStandaloneSharedPill && (
              <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--lp-glass-wash)] px-1.5 py-0.5 text-[var(--lp-glass-muted)]">
                <span aria-hidden="true">👥</span>
                <span>Shared</span>
              </span>
            )}

            {carriedOver && (
              <span
                data-testid={`task-carryover-${task.id}`}
                className={`inline-flex max-w-full flex-wrap items-center gap-1 rounded-full bg-[var(--lp-glass-wash)] text-[var(--lp-glass-muted)] ${
                  onDismissCarryover ? 'py-0.5 pl-2 pr-1 sm:px-2' : 'px-2 py-0.5'
                }`}
              >
                <span aria-hidden="true">↩</span>
                <span>Carried over</span>
                {onDismissCarryover && (
                  <button
                    type="button"
                    data-testid={`dismiss-carryover-${task.id}`}
                    onClick={() => onDismissCarryover(task)}
                    aria-label={
                      task.goal_id
                        ? `Return ${task.title} to goal backlog`
                        : `Move ${task.title} to tomorrow`
                    }
                    className="relative ml-0.5 inline-flex min-h-7 items-center rounded-full bg-[var(--lp-glass-ink)]/12 px-2.5 py-1 text-[11px] font-semibold leading-tight text-[var(--lp-glass-ink)] transition-colors after:absolute after:-inset-x-0.5 after:-inset-y-2 hover:bg-[var(--lp-glass-ink)]/22 sm:min-h-0 sm:px-2 sm:py-0.5 sm:text-[10.5px] sm:after:-inset-y-1.5"
                  >
                    {task.goal_id ? 'Unpin' : 'Tomorrow'}
                  </button>
                )}
              </span>
            )}

            {attribution && (
              <span
                data-testid={`task-attribution-${task.id}`}
                data-completed-by={attribution.isSelf ? 'self' : 'partner'}
                title={attribution.ariaLabel}
                aria-label={attribution.ariaLabel}
                className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 font-medium ${
                  attribution.isSelf
                    ? 'bg-[var(--lp-glass-wash)] text-[var(--lp-glass-muted)]'
                    : 'bg-[var(--lp-accent-sage)]/22 text-[var(--lp-live)]'
                }`}
              >
                <span aria-hidden="true">✓</span>
                {!attribution.isSelf && (
                  <span
                    aria-hidden="true"
                    className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full bg-[var(--lp-accent-sage)]/35 text-[9.5px] font-bold text-[var(--lp-glass-ink)]"
                  >
                    {attribution.initial}
                  </span>
                )}
                <span>{attribution.displayName}</span>
              </span>
            )}
          </div>
        )}
      </div>

      {/* Trailing quick actions */}
      <div className="flex shrink-0 items-center gap-0.5">
        {variant === 'goal' && goalMenuItems.length > 0 && (
          <TaskActionsMenu
            taskId={task.id}
            taskTitle={task.title}
            items={goalMenuItems}
          />
        )}

        {variant === 'goal' && !completed && onTogglePinToday && (
          <button
            type="button"
            data-testid={`pin-today-${task.id}`}
            aria-pressed={isPinnedToday}
            aria-label={
              isPinnedToday ? `Unpin ${task.title} from today` : `Pin ${task.title} to today`
            }
            title={isPinnedToday ? 'Pinned to Today (tap to unpin)' : 'Pin to Today'}
            onClick={() => onTogglePinToday(task)}
            className={`hidden items-center justify-center rounded-full border text-[13px] transition-colors sm:flex sm:h-8 sm:w-8 ${
              isPinnedToday
                ? 'border-[#D98A2B]/55 bg-[#D98A2B]/20 text-[#F6C784]'
                : 'border-transparent text-[var(--lp-glass-muted)] hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)]'
            }`}
          >
            <span aria-hidden="true">{isPinnedToday ? '☀️' : '☀'}</span>
          </button>
        )}

        {variant === 'goal' && onDetach && (
          <button
            type="button"
            data-testid={`detach-task-${task.id}`}
            aria-label={`Detach ${task.title} from goal`}
            title="Detach from goal (keeps in Today)"
            onClick={() => onDetach(task)}
            className="hidden items-center justify-center rounded-full text-[var(--lp-glass-muted)] transition-colors hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)] sm:flex sm:h-8 sm:w-8"
          >
            <UnlinkIcon />
          </button>
        )}

        {variant === 'today' && canDelete && onDelete && (
          <button
            type="button"
            data-testid={`delete-task-${task.id}`}
            aria-label={`Delete ${task.title}`}
            title="Delete task"
            onClick={() => onDelete(task)}
            className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--lp-glass-muted)]/75 transition-colors hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)] sm:h-8 sm:w-8"
          >
            <TrashIcon size={14} />
          </button>
        )}
      </div>
    </li>
  );
}
