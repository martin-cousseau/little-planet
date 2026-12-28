/**
 * Pure helpers for Daily Tasks HUD shortcut gating, Quick-Add draft defaults,
 * goal-sharing inheritance, mobile autofocus detection, and accessible completion announcements.
 */
import type { ColorToken, ProjectGoal } from '@/lib/supabase/client';
import type { CreateTaskInput } from '@/stores/useTasksStore';
import {
  isRowVisibleToUser,
  resolveTaskSharing,
  TASK_TITLE_MAX_LENGTH,
  type TodayBadgeState,
} from './helpers';
import { DEFAULT_GOAL_COLOR_TOKEN, resolveColorToken } from './palette';

export interface KeyTargetLike {
  readonly tagName?: string;
  readonly isContentEditable?: boolean;
  readonly getAttribute?: (name: string) => string | null;
  readonly closest?: (selector: string) => unknown;
}

export interface TasksShortcutEventLike {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  readonly repeat?: boolean;
  readonly defaultPrevented?: boolean;
  readonly target?: EventTarget | KeyTargetLike | null;
}

const TYPING_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
const TYPING_CLOSEST_SELECTOR =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';

const NON_AUTOFOCUS_MEDIA_QUERIES = [
  '(pointer: coarse)',
  '(hover: none)',
  '(max-width: 767px)',
] as const;

/**
 * Returns true when opening a task sheet should immediately focus its text input.
 * Returns false on touch / coarse-pointer / no-hover devices and narrow mobile viewports
 * (<=767px) so opening the sheet does not pop the mobile virtual keyboard.
 * Falls back to true when `window.matchMedia` is unavailable.
 */
export function shouldAutoFocusTaskInput(
  matchMediaFn?: (query: string) => Pick<MediaQueryList, 'matches'> | null | undefined,
): boolean {
  if (matchMediaFn) {
    return !NON_AUTOFOCUS_MEDIA_QUERIES.some((query) => {
      try {
        return Boolean(matchMediaFn(query)?.matches);
      } catch {
        return false;
      }
    });
  }

  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }

  return !NON_AUTOFOCUS_MEDIA_QUERIES.some((query) => {
    try {
      return Boolean(window.matchMedia(query)?.matches);
    } catch {
      return false;
    }
  });
}

/**
 * Returns true when `target` is (or lives inside) a text-entry control where
 * single-key HUD shortcuts like `T` must never hijack typing.
 */
export function isTypingTarget(target: EventTarget | KeyTargetLike | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const candidate = target as KeyTargetLike;

  if (typeof candidate.tagName === 'string' && TYPING_TAGS.has(candidate.tagName.toUpperCase())) {
    return true;
  }
  if (candidate.isContentEditable === true) {
    return true;
  }
  if (typeof candidate.getAttribute === 'function') {
    const contentEditable = candidate.getAttribute('contenteditable');
    if (contentEditable !== null && contentEditable.toLowerCase() !== 'false') {
      return true;
    }
    if (candidate.getAttribute('role') === 'textbox') {
      return true;
    }
  }
  if (typeof candidate.closest === 'function') {
    try {
      if (candidate.closest(TYPING_CLOSEST_SELECTOR)) return true;
    } catch {
      // Non-standard selector support in minimal mocks.
    }
  }
  return false;
}

/**
 * Returns true when a global keydown event should toggle the Daily Tasks Quick-Add sheet.
 * Matches unmodified `t`/`T`, ignoring typing targets, modifier combos, repeats, and modal blocks.
 */
export function shouldHandleTasksShortcut(
  event: TasksShortcutEventLike,
  options: { blocked?: boolean; activeElement?: EventTarget | KeyTargetLike | null } = {},
): boolean {
  if (options.blocked) return false;
  if (event.defaultPrevented || event.repeat) return false;
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  if (event.key !== 't' && event.key !== 'T') return false;
  if (isTypingTarget(event.target)) return false;

  const active =
    options.activeElement !== undefined
      ? options.activeElement
      : typeof document !== 'undefined'
        ? document.activeElement
        : null;
  if (isTypingTarget(active)) return false;

  return true;
}

/** Accessible label for the Daily Tasks HUD button across all 4 Today badge states. */
export function buildDailyTasksHudAriaLabel(badge: TodayBadgeState): string {
  switch (badge.kind) {
    case 'fresh':
      return 'Daily tasks, none scheduled today';
    case 'all_clear':
      return 'Daily tasks, all clear for today';
    case 'active':
      return `Daily tasks, ${badge.count} ${badge.count === 1 ? 'task' : 'tasks'} left today`;
    case 'overflow':
      return `Daily tasks, ${badge.count} tasks left today`;
  }
}

export interface QuickAddFormState {
  readonly title: string;
  readonly goalId: string | null;
  readonly emoji: string | null;
  readonly colorToken: ColorToken | null;
  readonly sharedWithPartner: boolean;
}

/**
 * Resolves effective sharing + color for the Quick-Add composer, mirroring the rule that
 * selecting a Goal locks `shared_with_partner` to the goal and inherits its color token.
 */
export function resolveQuickAddMeta(
  state: Pick<QuickAddFormState, 'goalId' | 'colorToken' | 'sharedWithPartner'>,
  goalsById: Readonly<Record<string, ProjectGoal>>,
): {
  selectedGoal: ProjectGoal | null;
  effectiveShared: boolean;
  sharingLockedByGoal: boolean;
  effectiveColor: ColorToken | null;
} {
  const selectedGoal = state.goalId ? (goalsById[state.goalId] ?? null) : null;
  const effectiveShared = resolveTaskSharing(
    { shared_with_partner: state.sharedWithPartner },
    selectedGoal,
  );
  const effectiveColor =
    state.colorToken ??
    (selectedGoal ? resolveColorToken(selectedGoal.color_token, DEFAULT_GOAL_COLOR_TOKEN) : null);

  return {
    selectedGoal,
    effectiveShared,
    sharingLockedByGoal: selectedGoal !== null,
    effectiveColor,
  };
}

/**
 * Builds the `CreateTaskInput` submitted by Quick-Add (always scheduled for `localToday`,
 * trimmed and capped to `TASK_TITLE_MAX_LENGTH`, returning `null` if blank).
 */
export function buildQuickAddTaskDraft(
  state: QuickAddFormState,
  goalsById: Readonly<Record<string, ProjectGoal>>,
  localToday: string,
): CreateTaskInput | null {
  const title = state.title.trim().slice(0, TASK_TITLE_MAX_LENGTH);
  if (!title) return null;

  const { selectedGoal, effectiveShared, effectiveColor } = resolveQuickAddMeta(state, goalsById);

  return {
    title,
    goal_id: selectedGoal ? selectedGoal.id : null,
    emoji: state.emoji,
    color_token: effectiveColor,
    scheduled_date: localToday,
    shared_with_partner: effectiveShared,
  };
}

/** Returns active goals visible to `ownerId`, sorted most recently updated first. */
export function selectActiveVisibleGoals(
  goalsById: Readonly<Record<string, ProjectGoal>>,
  ownerId: string,
): ProjectGoal[] {
  return Object.values(goalsById)
    .filter((goal) => goal.status === 'active' && isRowVisibleToUser(goal, ownerId))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id));
}

/** Formats a polite screen-reader announcement for completing or unchecking a task. */
export function formatTaskToggleAnnouncement(params: {
  title: string;
  completed: boolean;
  goalTitle?: string | null;
  goalProgressPct?: number | null;
  allClear?: boolean;
}): string {
  if (!params.completed) {
    return `Marked ${params.title} incomplete.`;
  }
  const parts = [`Completed ${params.title}.`];
  if (params.goalTitle && typeof params.goalProgressPct === 'number') {
    parts.push(`Goal ${params.goalTitle} at ${params.goalProgressPct} percent.`);
  }
  if (params.allClear) {
    parts.push('All clear for today.');
  }
  return parts.join(' ');
}
