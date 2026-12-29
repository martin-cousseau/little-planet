'use client';

import type { ColorToken, ProjectGoal } from '@/lib/supabase/client';
import {
  COLOR_PALETTE,
  COLOR_TOKENS,
  DEFAULT_GOAL_COLOR_TOKEN,
  DEFAULT_GOAL_EMOJI,
  resolveColorToken,
  TASK_EMOJI_PALETTE,
} from './palette';

export type DisclosureTray = 'goal' | 'emoji' | 'color' | null;

export interface QuickAddDisclosureTrayProps {
  openTray: DisclosureTray;
  activeGoals: readonly ProjectGoal[];
  selectedGoalId: string | null;
  selectedEmoji: string | null;
  effectiveColor: ColorToken | null;
  onSelectGoal: (goalId: string | null) => void;
  onSelectEmoji: (emoji: string) => void;
  onSelectColor: (token: ColorToken) => void;
  /** Prefix for data-testid attributes (e.g. 'quick-add' or 'dashboard-quick'). */
  testIdPrefix: string;
}

/**
 * Shared progressive-disclosure option trays (Goal, Emoji, Color) for both
 * QuickTasksSheet and GoalsTasksDashboard.
 *
 * Uses flex-wrap instead of hidden-scrollbar horizontal scrolling so every
 * option is immediately discoverable on touch and desktop viewports. The Goal
 * tray stays vertically bounded (`max-h-40 overflow-y-auto`) when a user has
 * many goals, and every goal chip constrains itself with `max-w-full` + inner
 * `min-w-0 truncate` so long titles fit cleanly at 320px.
 */
export function QuickAddDisclosureTray({
  openTray,
  activeGoals,
  selectedGoalId,
  selectedEmoji,
  effectiveColor,
  onSelectGoal,
  onSelectEmoji,
  onSelectColor,
  testIdPrefix,
}: QuickAddDisclosureTrayProps) {
  if (openTray === 'goal') {
    return (
      <div
        data-testid={`${testIdPrefix}-goal-tray`}
        role="group"
        aria-label="Goal choices"
        className="mt-2 flex max-h-40 flex-wrap items-center gap-1.5 overflow-y-auto overscroll-contain py-0.5"
      >
        {selectedGoalId !== null && (
          <button
            type="button"
            onClick={() => onSelectGoal(null)}
            className="inline-flex min-h-11 max-w-full items-center rounded-full border border-[var(--lp-glass-border)] px-3 text-[12px] text-[var(--lp-glass-muted)] hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)] sm:min-h-8 sm:px-2.5"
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
                title={goal.title}
                onClick={() => onSelectGoal(goal.id)}
                className={`inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-full border px-3 py-1.5 text-left text-[12px] font-medium transition-colors sm:min-h-8 sm:px-2.5 sm:py-1 ${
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
                <span aria-hidden="true" className="shrink-0">
                  {goal.emoji ?? DEFAULT_GOAL_EMOJI}
                </span>
                <span className="min-w-0 truncate">{goal.title}</span>
                {goal.shared_with_partner && (
                  <span aria-hidden="true" className="shrink-0 text-[11px] opacity-80">
                    👥
                  </span>
                )}
              </button>
            );
          })
        )}
      </div>
    );
  }

  if (openTray === 'emoji') {
    return (
      <div
        data-testid={`${testIdPrefix}-emoji-tray`}
        role="group"
        aria-label="Quick emoji choices"
        className="mt-2 flex flex-wrap items-center gap-1.5 py-0.5"
      >
        {TASK_EMOJI_PALETTE.map((emoji) => {
          const active = selectedEmoji === emoji;
          return (
            <button
              key={emoji}
              type="button"
              aria-pressed={active}
              aria-label={`Emoji ${emoji}`}
              onClick={() => onSelectEmoji(emoji)}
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
    );
  }

  if (openTray === 'color') {
    return (
      <div
        data-testid={`${testIdPrefix}-color-tray`}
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
              onClick={() => onSelectColor(token)}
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
    );
  }

  return null;
}
