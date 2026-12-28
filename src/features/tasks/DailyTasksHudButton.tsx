'use client';

import { useEffect, useMemo, useRef, useState, type Ref } from 'react';
import { CheckIcon, ListChecksIcon } from '@/hud/icons';
import { useTasksStore } from '@/stores/useTasksStore';
import {
  formatLocalDate,
  getTodayBadgeState,
  getTodayIncompleteCount,
  isRowVisibleToUser,
  selectTodayCompletedTasks,
} from './helpers';
import {
  buildDailyTasksHudAriaLabel,
  shouldHandleTasksShortcut,
} from './quickAddHelpers';
import { useTasksSnapshot } from './useTasksSnapshot';

export { isTypingTarget, shouldHandleTasksShortcut } from './quickAddHelpers';

const BADGE_PULSE_MS = 240;
const ALL_CLEAR_RIPPLE_MS = 380;

export interface DailyTasksHudButtonProps {
  /** Optional YYYY-MM-DD override for deterministic SSR/unit tests. */
  localToday?: string;
  /** ID of the controlled Quick-Add dialog panel when open. */
  controlsId?: string;
  /** Blocks the global `T` keyboard shortcut while a modal overlay is active. */
  shortcutBlocked?: boolean;
  /** Runs just before opening Quick-Add so competing HUD popovers can dismiss cleanly. */
  onBeforeOpen?: () => void;
  /** Ref forwarded to the trigger button for popover anchoring and focus restoration. */
  ref?: Ref<HTMLButtonElement>;
}

/**
 * Dedicated Daily Tasks HUD button with a strict Today-only live badge:
 * - Mobile (<1024px): 44x44 rounded espresso-glass icon button
 * - Desktop (>=1024px): compact pill with icon + "Today" + inline badge
 * - 4 badge states: fresh 0 (hidden), All Clear (sage-gold dot + glow), 1–9 (amber pill), 10+ ("9+")
 * - Global `T` shortcut toggle (guarded against typing targets and modifier combos)
 */
export function DailyTasksHudButton({
  localToday,
  controlsId,
  shortcutBlocked = false,
  onBeforeOpen,
  ref,
}: DailyTasksHudButtonProps) {
  const tasksById = useTasksSnapshot((state) => state.tasksById);
  const ownerId = useTasksSnapshot((state) => state.ownerId);
  const isQuickAddOpen = useTasksSnapshot((state) => state.isQuickAddOpen);
  const toggleQuickAdd = useTasksStore((state) => state.toggleQuickAdd);

  const today = localToday ?? formatLocalDate();

  const { incompleteCount, badge } = useMemo(() => {
    const visible = Object.values(tasksById).filter((task) => isRowVisibleToUser(task, ownerId));
    const incomplete = getTodayIncompleteCount(visible, today);
    const completedToday = selectTodayCompletedTasks(visible, today).length;
    return {
      incompleteCount: incomplete,
      badge: getTodayBadgeState(incomplete, completedToday),
    };
  }, [ownerId, tasksById, today]);

  const [pulsing, setPulsing] = useState(false);
  const [allClearRipple, setAllClearRipple] = useState(false);
  const prevCountRef = useRef(incompleteCount);
  const prevKindRef = useRef(badge.kind);

  useEffect(() => {
    let pulseTimer: number | undefined;
    let rippleTimer: number | undefined;

    if (incompleteCount < prevCountRef.current) {
      setPulsing(true);
      pulseTimer = window.setTimeout(() => setPulsing(false), BADGE_PULSE_MS);
    }

    if (badge.kind === 'all_clear' && prevKindRef.current !== 'all_clear') {
      setAllClearRipple(true);
      rippleTimer = window.setTimeout(() => setAllClearRipple(false), ALL_CLEAR_RIPPLE_MS);
    }

    prevCountRef.current = incompleteCount;
    prevKindRef.current = badge.kind;

    return () => {
      if (pulseTimer !== undefined) window.clearTimeout(pulseTimer);
      if (rippleTimer !== undefined) window.clearTimeout(rippleTimer);
    };
  }, [badge.kind, incompleteCount]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!shouldHandleTasksShortcut(event, { blocked: shortcutBlocked })) return;
      event.preventDefault();
      const willOpen = !useTasksStore.getState().isQuickAddOpen;
      if (willOpen) onBeforeOpen?.();
      useTasksStore.getState().toggleQuickAdd();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onBeforeOpen, shortcutBlocked]);

  const handleClick = () => {
    if (!isQuickAddOpen) onBeforeOpen?.();
    toggleQuickAdd();
  };

  const ariaLabel = buildDailyTasksHudAriaLabel(badge);

  return (
    <button
      ref={ref}
      type="button"
      data-testid="daily-tasks-hud-button"
      data-badge-state={badge.kind}
      data-today-count={badge.count}
      onClick={handleClick}
      aria-expanded={isQuickAddOpen}
      aria-haspopup="dialog"
      aria-controls={isQuickAddOpen && controlsId ? controlsId : undefined}
      aria-label={ariaLabel}
      title={`${ariaLabel} (T)`}
      className="lp-glass-pill lp-tasks-hud-btn pointer-events-auto z-20 flex h-11 w-11 items-center justify-center rounded-[14px] hover:bg-[var(--lp-glass-bg-hover)] aria-expanded:border-[var(--lp-glass-border-focus)] aria-expanded:bg-[var(--lp-glass-bg-hover)] motion-reduce:transition-none lg:h-10 lg:w-auto lg:gap-2 lg:rounded-full lg:px-3"
    >
      <ListChecksIcon size={20} />
      <span className="hidden text-[13px] font-semibold tracking-[-0.01em] lg:inline">Today</span>

      {(badge.kind === 'active' || badge.kind === 'overflow') && badge.label !== null && (
        <span
          aria-hidden="true"
          data-testid="daily-tasks-badge"
          className={`lp-tabular absolute -right-1.5 -top-1.5 flex h-[18px] items-center justify-center rounded-full bg-[#D98A2B] px-1 text-[11px] font-semibold leading-none text-[#FFFDF9] shadow-[0_1px_4px_rgba(0,0,0,0.35)] lg:static lg:shadow-none ${
            badge.kind === 'overflow' ? 'min-w-[22px]' : 'min-w-[18px]'
          } ${pulsing ? 'lp-tasks-badge-pulse' : ''}`}
        >
          {badge.label}
        </span>
      )}

      {badge.kind === 'all_clear' && (
        <span
          aria-hidden="true"
          data-testid="daily-tasks-all-clear-dot"
          className="absolute -right-1 -top-1 flex h-[14px] w-[14px] items-center justify-center rounded-full bg-[#5B8C6A] text-[#FFFDF9] ring-1 ring-[#D98A2B]/70 lg:static"
        >
          <CheckIcon size={9} />
        </span>
      )}

      {allClearRipple && <span aria-hidden="true" className="lp-tasks-allclear-ring" />}
    </button>
  );
}
