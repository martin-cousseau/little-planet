'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CloseIcon } from '@/hud/icons';
import { useVisualViewportInset } from '@/hud/useVisualViewportInset';
import { ICON_BUTTON, PRIMARY_BUTTON, QUIET, QUIET_BUTTON } from '@/features/shared/ui';
import { useWorldStore } from '@/store/worldStore';
import {
  containsOnlyValidEmojis,
  CURATED_MOOD_PRESETS,
  extractLatestValidEmoji,
  sanitizeSingleEmoji,
} from './emojiSanitizer';
import { formatStreakCountdown } from './moodLadder';
import { LOCAL_PREVIEW_USER_ID, useMoodStore } from './moodStore';

export interface EphemeralMoodPickerProps {
  onClose: () => void;
}

/**
 * Any-emoji Daily Ephemeral Mood picker:
 * - 12 curated cozy presets (4x3 grid, >= 44x44 touch targets)
 * - Validated single-emoji custom input (16px font to prevent iOS Safari zoom,
 *   smart replace-on-pick when tapping another emoji, iOS emoji-keyboard blur guard)
 * - Active kiss-streak countdown banner & Clear button
 * - Responsive frosted popover on desktop, keyboard-lifted bottom sheet on mobile
 */
export function EphemeralMoodPicker({ onClose }: EphemeralMoodPickerProps) {
  const userId = useWorldStore((state) => state.userId);
  const localPlayerId = useWorldStore((state) => state.localPlayer.id);
  const ownUserId = userId ?? localPlayerId ?? LOCAL_PREVIEW_USER_ID;

  const ownMood = useMoodStore((state) => state.moodsByUser[ownUserId]);
  const saving = useMoodStore((state) => state.saving);
  const storeNotice = useMoodStore((state) => state.notice);
  const setOwnMood = useMoodStore((state) => state.setOwnMood);
  const dismissNotice = useMoodStore((state) => state.dismissNotice);
  const getServerNowMs = useMoodStore((state) => state.getServerNowMs);

  const [draft, setDraft] = useState(() => ownMood?.emoji ?? '');
  const [validationError, setValidationError] = useState<string | null>(null);
  const [clockMs, setClockMs] = useState(() => getServerNowMs());

  const panelRef = useRef<HTMLElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const keyboardInset = useVisualViewportInset();

  const activeEmoji = ownMood?.emoji ?? null;
  const activeStreak =
    ownMood?.source === 'kiss_streak' &&
    ownMood.kissStreak > 0 &&
    ownMood.streakExpiresAtMs !== null
      ? ownMood
      : null;
  const streakExpiresAtMs = activeStreak?.streakExpiresAtMs ?? null;

  // Live 1s countdown banner while a kiss streak is active.
  useEffect(() => {
    if (streakExpiresAtMs === null) return;
    const interval = window.setInterval(() => {
      setClockMs(getServerNowMs());
    }, 1000);
    return () => window.clearInterval(interval);
  }, [streakExpiresAtMs, getServerNowMs]);

  const countdownText =
    streakExpiresAtMs !== null
      ? formatStreakCountdown(Math.max(0, streakExpiresAtMs - clockMs))
      : null;

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        onClose();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const stopWorldGestures = (event: React.SyntheticEvent) => {
    event.stopPropagation();
  };

  const handleInputChange = (raw: string) => {
    if (storeNotice) dismissNotice();
    if (raw.trim().length === 0) {
      setDraft('');
      setValidationError(null);
      return;
    }

    const single = sanitizeSingleEmoji(raw);
    if (single) {
      setDraft(single);
      setValidationError(null);
      return;
    }

    // Smart replace-on-pick: tapping a new emoji on iOS/desktop while one is already
    // present produces two emojis (`☀️🔥`); replace seamlessly with the newly picked one.
    if (containsOnlyValidEmojis(raw)) {
      const latest = extractLatestValidEmoji(raw);
      if (latest) {
        setDraft(latest);
        setValidationError(null);
        return;
      }
    }

    setDraft(raw);
    setValidationError('Pick a single emoji');
  };

  const handlePresetClick = async (emoji: string) => {
    setValidationError(null);
    const ok = await setOwnMood(emoji);
    if (ok) onClose();
  };

  const handleCustomSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const valid = sanitizeSingleEmoji(draft);
    if (!valid) {
      setValidationError('Pick a single emoji');
      return;
    }
    setValidationError(null);
    const ok = await setOwnMood(valid);
    if (ok) onClose();
  };

  const handleClear = async () => {
    setValidationError(null);
    setDraft('');
    const ok = await setOwnMood(null);
    if (ok) onClose();
  };

  const validDraft = sanitizeSingleEmoji(draft);

  const content = (
    <div
      className="pointer-events-auto fixed inset-0 z-40 flex items-end justify-center md:items-end md:justify-end"
      onPointerDown={stopWorldGestures}
      onTouchStart={stopWorldGestures}
      onTouchEnd={stopWorldGestures}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close mood picker backdrop"
        onClick={onClose}
        className="fixed inset-0 cursor-default bg-[#1a1310]/20 md:bg-transparent"
      />
      <section
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Set daily mood"
        data-testid="ephemeral-mood-picker"
        onBlur={(event) => {
          // Switching to the iOS native emoji keyboard sets relatedTarget to null.
          // Never dismiss the picker when focus leaves to an unfocusable OS control.
          if (!(event.relatedTarget instanceof Node)) return;
        }}
        className="lp-glass-panel lp-arrive lp-mood-picker relative z-10 flex w-full flex-col overflow-hidden rounded-t-[26px] outline-none md:mb-[calc(var(--safe-bottom)+74px)] md:mr-[calc(var(--safe-right)+14px)] md:w-[340px] md:rounded-[24px]"
        style={{
          bottom: keyboardInset > 0 ? `${keyboardInset}px` : undefined,
        }}
      >
        <div className="flex items-center gap-2.5 px-4 pb-2 pt-3.5">
          <span
            aria-hidden="true"
            data-testid="mood-picker-preview"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] text-[20px] leading-none"
          >
            {activeEmoji ?? '✨'}
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-semibold tracking-[-0.01em]">Right now</h2>
            <p className={`truncate text-[11px] ${QUIET}`}>
              {activeEmoji ? 'Floating above your avatar today' : 'Pick any emoji for today'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close mood picker"
            className={ICON_BUTTON}
          >
            <CloseIcon size={16} />
          </button>
        </div>

        <div
          className="space-y-3 px-4 pt-1"
          style={{
            paddingBottom:
              keyboardInset > 0 ? '14px' : 'calc(var(--safe-bottom) + 16px)',
          }}
        >
          {activeStreak && countdownText && (
            <p
              data-testid="mood-picker-streak-banner"
              className="rounded-2xl border border-[#f5a7b3]/40 bg-[#f06a7e]/15 px-3 py-2 text-[12px] leading-snug text-[#ffd7df]"
            >
              Kiss streak {activeStreak.kissStreak}× · {countdownText} left — picking a mood resets
              your streak
            </p>
          )}

          {!activeStreak && ownMood?.source === 'kiss_locked' && activeEmoji && (
            <p
              data-testid="mood-picker-locked-banner"
              className={`rounded-2xl bg-[var(--lp-glass-wash)] px-3 py-2 text-[12px] leading-snug ${QUIET}`}
            >
              Locked after kiss streak · pick a mood or kiss again to change
            </p>
          )}

          {!activeStreak && ownMood?.source === 'pet_lift' && activeEmoji && (
            <p className={`rounded-2xl bg-[var(--lp-glass-wash)] px-3 py-2 text-[12px] leading-snug ${QUIET}`}>
              Lifted after petting 3× today
            </p>
          )}

          <div
            role="group"
            aria-label="Mood presets"
            className="grid grid-cols-4 gap-1.5"
          >
            {CURATED_MOOD_PRESETS.map((preset) => {
              const selected = activeEmoji === preset.emoji;
              return (
                <button
                  key={preset.emoji}
                  type="button"
                  disabled={saving}
                  aria-pressed={selected}
                  aria-label={`${preset.label} ${preset.emoji}`}
                  title={preset.label}
                  onClick={() => void handlePresetClick(preset.emoji)}
                  className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-2xl border px-1 py-1.5 transition-colors ${
                    selected
                      ? 'border-[var(--lp-cream)] bg-[var(--lp-cream)]/16 text-[var(--lp-glass-ink)]'
                      : 'border-transparent bg-[var(--lp-glass-wash)] hover:border-[var(--lp-glass-border)] hover:bg-[var(--lp-glass-bg-hover)]'
                  }`}
                >
                  <span aria-hidden="true" className="text-[20px] leading-none">
                    {preset.emoji}
                  </span>
                  <span className="max-w-full truncate text-[10px] font-medium text-[var(--lp-glass-muted)]">
                    {preset.label}
                  </span>
                </button>
              );
            })}
          </div>

          <form onSubmit={(event) => void handleCustomSubmit(event)} className="space-y-1.5">
            <div className="flex items-center gap-2">
              <input
                ref={inputRef}
                type="text"
                value={draft}
                onChange={(event) => handleInputChange(event.target.value)}
                onBlur={(event) => {
                  // Ignore iOS emoji-keyboard focus handoff (`relatedTarget === null`).
                  if (!(event.relatedTarget instanceof Node)) return;
                }}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="done"
                placeholder="Pick any emoji…"
                aria-label="Custom mood emoji"
                aria-invalid={validationError !== null}
                // 16px (`text-base`) prevents iOS Safari auto-zoom on focus.
                className="lp-field h-11 min-w-0 flex-1 rounded-2xl px-3.5 text-base"
              />
              <button
                type="submit"
                disabled={saving || validDraft === null}
                className={`${PRIMARY_BUTTON} min-h-11 shrink-0 px-4`}
              >
                Set
              </button>
            </div>
            {validationError && (
              <p
                role="alert"
                data-testid="mood-picker-error"
                className="px-1 text-[12px] font-medium text-[#f3b99d]"
              >
                {validationError}
              </p>
            )}
            {storeNotice && !validationError && (
              <p role="status" className="px-1 text-[12px] font-medium text-[#f3b99d]">
                {storeNotice}
              </p>
            )}
          </form>

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <span className={`text-[11px] ${QUIET}`}>Resets automatically at midnight</span>
            <button
              type="button"
              disabled={saving || activeEmoji === null}
              onClick={() => void handleClear()}
              className={`${QUIET_BUTTON} min-h-9 px-3 text-[12px]`}
            >
              Clear
            </button>
          </div>
        </div>
      </section>
    </div>
  );

  return typeof document === 'undefined' ? content : createPortal(content, document.body);
}
