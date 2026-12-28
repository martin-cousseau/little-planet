'use client';

import { useCallback, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { dateOrNull } from '@/features/life/panelKit';
import { GOAL_STATUSES } from '@/features/life/types';
import { usePlanetRewardsStore } from '@/features/rewards/checkinRewards';
import { Choices, Field, Group, PRIMARY_BUTTON, QUIET, QUIET_BUTTON, TextInput, Toggle } from '@/features/shared/ui';
import { audioEngine } from '@/lib/audio';
import type { ColorToken, GoalStatus, ProjectGoal } from '@/lib/supabase/client';
import { useTasksStore } from '@/stores/useTasksStore';
import { GOAL_CATEGORY_MAX_LENGTH, GOAL_TITLE_MAX_LENGTH } from './helpers';
import {
  COLOR_PALETTE,
  COLOR_TOKENS,
  DEFAULT_GOAL_COLOR_TOKEN,
  DEFAULT_GOAL_EMOJI,
  GOAL_EMOJI_PALETTE,
  resolveColorToken,
} from './palette';

export interface GoalDraft {
  id: string | null;
  title: string;
  category: string;
  status: GoalStatus;
  progress_pct: number;
  target_date: string | null;
  shared_with_partner: boolean;
  emoji: string;
  color_token: ColorToken;
}

export function createEmptyGoalDraft(): GoalDraft {
  return {
    id: null,
    title: '',
    category: '',
    status: 'active',
    progress_pct: 0,
    target_date: null,
    shared_with_partner: true,
    emoji: DEFAULT_GOAL_EMOJI,
    color_token: DEFAULT_GOAL_COLOR_TOKEN,
  };
}

export function goalToDraft(goal: ProjectGoal): GoalDraft {
  return {
    id: goal.id,
    title: goal.title,
    category: goal.category,
    status: goal.status,
    progress_pct: goal.progress_pct,
    target_date: goal.target_date,
    shared_with_partner: goal.shared_with_partner,
    emoji: goal.emoji ?? DEFAULT_GOAL_EMOJI,
    color_token: resolveColorToken(goal.color_token, DEFAULT_GOAL_COLOR_TOKEN),
  };
}

export interface GoalComposerProps {
  draft: Partial<GoalDraft>;
  partnerNickname: string;
  /** Number of tasks currently linked when editing (hides manual Done status override when >0). */
  linkedTaskCount?: number;
  onPatch: (change: Partial<GoalDraft>) => void;
  onClose: () => void;
  onSaved?: (goal: ProjectGoal | null, isNew: boolean) => void;
}

/**
 * Clean inline Goal creation & edit composer:
 * - 8-emoji Goal strip + 7 curated WCAG-AA color tokens
 * - Optional target date & category, plus Share with {partner} toggle
 * - Preserves the LIT-106 +5 Sunlit Coin reward & coin cascade SFX on new goal creation
 */
export function GoalComposer({
  draft,
  partnerNickname,
  linkedTaskCount = 0,
  onPatch,
  onClose,
  onSaved,
}: GoalComposerProps) {
  const [saving, setSaving] = useState(false);
  const targetDateId = useId();
  const dateInputRef = useRef<HTMLInputElement | null>(null);

  const isEdit = Boolean(draft.id);
  const title = draft.title ?? '';
  const category = draft.category ?? '';
  const status: GoalStatus = draft.status ?? 'active';
  const progressPct = draft.progress_pct ?? 0;
  const targetDate = dateOrNull(draft.target_date);
  const sharedWithPartner = draft.shared_with_partner ?? true;
  const emoji = draft.emoji ?? DEFAULT_GOAL_EMOJI;
  const colorToken = resolveColorToken(draft.color_token, DEFAULT_GOAL_COLOR_TOKEN);
  const colorSpec = COLOR_PALETTE[colorToken];

  // Clear the HTML `value` attribute (defaultValue) while preserving `.value`
  // (per HTML spec, assigning `.value` sets the dirty-value flag first). On
  // iOS Safari, the native `<input type="date">` popover's "Reset" button
  // restores `defaultValue` instead of clearing to "", so keeping
  // `defaultValue === ''` lets native Reset clear an existing goal date.
  const clearDateDefaultValue = useCallback(() => {
    const input = dateInputRef.current;
    if (!input || input.defaultValue === '') return;
    input.value = targetDate ?? '';
    input.defaultValue = '';
  }, [targetDate]);

  useLayoutEffect(() => {
    clearDateDefaultValue();
  }, [draft.id, clearDateDefaultValue]);

  const handleTargetDateChange = (rawValue: string) => {
    const next = dateOrNull(rawValue);
    if (next !== targetDate) {
      onPatch({ target_date: next });
    }
  };

  const handleClearTargetDate = () => {
    const input = dateInputRef.current;
    if (input) {
      input.value = '';
      input.defaultValue = '';
    }
    onPatch({ target_date: null });
  };

  const availableStatuses =
    linkedTaskCount > 0 ? GOAL_STATUSES.filter((item) => item.id !== 'done') : GOAL_STATUSES;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    const cleanTitle = title.trim();
    if (!cleanTitle) return;

    setSaving(true);
    try {
      const store = useTasksStore.getState();
      if (draft.id) {
        const ok = await store.updateGoal(draft.id, {
          title: cleanTitle,
          category,
          status,
          target_date: targetDate,
          shared_with_partner: sharedWithPartner,
          emoji,
          color_token: colorToken,
        });
        if (ok) {
          onSaved?.(useTasksStore.getState().goalsById[draft.id] ?? null, false);
          onClose();
        }
      } else {
        const beforeToastId = usePlanetRewardsStore.getState().toast?.id ?? null;
        const created = await store.createGoal({
          title: cleanTitle,
          category,
          status,
          progress_pct: progressPct,
          target_date: targetDate,
          shared_with_partner: sharedWithPartner,
          emoji,
          color_token: colorToken,
        });
        const afterToast = usePlanetRewardsStore.getState().toast;
        if (created && afterToast && afterToast.id !== beforeToastId) {
          audioEngine.play('reward.coinCascade', { coins: afterToast.amount });
        }
        if (created) {
          onSaved?.(created, true);
          onClose();
        }
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      data-testid="goal-composer"
      onSubmit={(event) => void handleSubmit(event)}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
      className="lp-card lp-arrive space-y-3.5 p-3.5"
      style={{ borderColor: `${colorSpec.accent}55` }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className="flex h-8 w-8 items-center justify-center rounded-xl text-[17px]"
            style={{ backgroundColor: colorSpec.softBg }}
          >
            {emoji}
          </span>
          <h4 className="text-[13.5px] font-semibold">
            {isEdit ? 'Edit goal' : 'New goal'}
          </h4>
        </div>
        {!isEdit && (
          <span className="lp-tabular inline-flex items-center gap-1 rounded-full bg-[#D98A2B]/20 px-2 py-0.5 text-[11px] font-semibold text-[var(--lp-coin-light)]">
            <span aria-hidden="true">🪙</span>+5
          </span>
        )}
      </div>

      <Field label="Goal title">
        <TextInput
          required
          autoFocus
          aria-label="Goal title"
          value={title}
          maxLength={GOAL_TITLE_MAX_LENGTH}
          placeholder="Plan autumn trip, finish thesis draft..."
          onChange={(event) => onPatch({ title: event.target.value })}
        />
      </Field>

      {/* 8-emoji Goal strip */}
      <Group label="Emoji">
        <div
          role="group"
          aria-label="Goal emoji"
          data-testid="goal-composer-emoji-strip"
          className="flex flex-wrap items-center gap-1.5"
        >
          {GOAL_EMOJI_PALETTE.map((choice) => {
            const active = emoji === choice;
            return (
              <button
                key={choice}
                type="button"
                aria-pressed={active}
                aria-label={`Goal emoji ${choice}`}
                onClick={() => onPatch({ emoji: choice })}
                className={`flex h-11 w-11 items-center justify-center rounded-full border text-[18px] leading-none transition-colors sm:h-9 sm:w-9 ${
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
      </Group>

      {/* 7 curated WCAG-AA color tokens */}
      <Group label="Color">
        <div
          role="group"
          aria-label="Goal color"
          data-testid="goal-composer-color-strip"
          className="flex flex-wrap items-center gap-1.5"
        >
          {COLOR_TOKENS.map((token) => {
            const spec = COLOR_PALETTE[token];
            const active = colorToken === token;
            return (
              <button
                key={token}
                type="button"
                aria-pressed={active}
                aria-label={spec.name}
                title={spec.name}
                onClick={() => onPatch({ color_token: token })}
                className="flex h-11 w-11 items-center justify-center rounded-full transition-transform active:scale-95 motion-reduce:transition-none motion-reduce:active:scale-100 sm:h-9 sm:w-9"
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
      </Group>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="min-w-0">
          <label
            htmlFor={targetDateId}
            className={`mb-1.5 block text-xs font-medium ${QUIET}`}
          >
            Target date
            <span className="font-normal"> · optional</span>
          </label>
          <div className="flex min-w-0 items-center gap-2">
            <TextInput
              ref={dateInputRef}
              id={targetDateId}
              type="date"
              aria-label="Target date"
              value={targetDate ?? ''}
              onFocus={clearDateDefaultValue}
              onChange={(event) => handleTargetDateChange(event.currentTarget.value)}
              onInput={(event) => handleTargetDateChange(event.currentTarget.value)}
              className="min-h-11 min-w-0 flex-1"
            />
            {targetDate !== null && (
              <button
                type="button"
                data-testid="goal-target-date-clear"
                aria-label="Clear target date"
                onClick={handleClearTargetDate}
                className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-full border border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] px-3.5 text-[13px] font-semibold text-[var(--lp-glass-ink)] transition-colors hover:border-[var(--lp-glass-border-focus)] hover:bg-[var(--lp-glass-bg-hover)] active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100"
              >
                Clear
              </button>
            )}
          </div>
        </div>
        <Field label="Category" hint="optional">
          <TextInput
            aria-label="Category"
            value={category}
            maxLength={GOAL_CATEGORY_MAX_LENGTH}
            placeholder="general"
            onChange={(event) => onPatch({ category: event.target.value })}
          />
        </Field>
      </div>

      {isEdit && (
        <Group label="Status">
          <Choices
            label="Goal status"
            items={availableStatuses}
            value={status === 'done' && linkedTaskCount > 0 ? 'active' : status}
            onChange={(nextStatus) => onPatch({ status: nextStatus })}
          />
          {linkedTaskCount > 0 && (
            <p className={`mt-1 text-[11px] ${QUIET}`}>
              Progress updates automatically as linked tasks are checked off.
            </p>
          )}
        </Group>
      )}

      <Toggle
        label={`Share with ${partnerNickname}`}
        description={
          sharedWithPartner
            ? 'Both of you can track progress and check off linked steps.'
            : 'Only you can see this goal and its tasks.'
        }
        checked={sharedWithPartner}
        onChange={(nextShared) => onPatch({ shared_with_partner: nextShared })}
      />

      <div className="flex gap-2 pt-1">
        <button
          type="button"
          onClick={onClose}
          className={`${QUIET_BUTTON} min-h-11`}
        >
          Cancel
        </button>
        <button
          type="submit"
          data-testid="goal-composer-submit"
          disabled={saving || title.trim().length === 0}
          className={`${PRIMARY_BUTTON} flex-1`}
        >
          {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Create goal'}
        </button>
      </div>
    </form>
  );
}
