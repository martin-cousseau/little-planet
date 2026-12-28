// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildCharacterInspectorViewModel,
  CharacterInspectorCard,
} from '@/features/inspector';
import { button, byLabel, click, mount } from '@/features/shared/__tests__/dom';
import { EspressoHud } from '@/hud/EspressoHud';
import { DEFAULT_OUTFIT, useWorldStore } from '@/store/worldStore';
import { EphemeralMoodPicker } from '../EphemeralMoodPicker';
import { CURATED_MOOD_PRESETS } from '../emojiSanitizer';
import { useMoodStore } from '../moodStore';

const USER_A = 'user-a';
const USER_B = 'user-b';
const TODAY = '2026-06-15';

async function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('EphemeralMoodPicker, CharacterInspectorCard & EspressoHud integration', () => {
  let view: Awaited<ReturnType<typeof mount>> | null = null;

  beforeEach(async () => {
    useWorldStore.getState().resetStore();
    useMoodStore.getState().reset();
    await useMoodStore.getState().hydrate({ spaceId: null, userId: null });
  });

  afterEach(async () => {
    await view?.unmount();
    view = null;
    useMoodStore.getState().reset();
    useWorldStore.getState().resetStore();
  });

  it('applies a preset immediately and closes the picker', async () => {
    const onClose = vi.fn();
    view = await mount(createElement(EphemeralMoodPicker, { onClose }));

    expect(CURATED_MOOD_PRESETS).toHaveLength(12);
    const presetBtn = byLabel('Caffeinated ☕');
    expect(presetBtn).not.toBeNull();
    await click(presetBtn);

    expect(useMoodStore.getState().moodsByUser['local-player']?.emoji).toBe('☕');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('validates custom single-emoji input, smart-replaces second emoji, rejects plain text, keeps picker open on iOS emoji keyboard blur, and clears', async () => {
    const onClose = vi.fn();
    view = await mount(createElement(EphemeralMoodPicker, { onClose }));

    const input = byLabel('Custom mood emoji') as HTMLInputElement;
    expect(input).not.toBeNull();

    // Plain text shows inline error and disables Set submit.
    await typeInto(input, 'hello');
    expect(document.querySelector('[data-testid="mood-picker-error"]')?.textContent).toContain(
      'Pick a single emoji',
    );
    expect(button('Set')?.disabled).toBe(true);

    // Valid ZWJ emoji clears error and enables Set.
    await typeInto(input, '👩‍❤️‍💋‍👩');
    expect(document.querySelector('[data-testid="mood-picker-error"]')).toBeNull();
    expect(button('Set')?.disabled).toBe(false);

    // Smart replace-on-pick when another emoji is appended (e.g. OS emoji picker).
    await typeInto(input, '👩‍❤️‍💋‍👩🚀');
    expect(input.value).toBe('🚀');
    expect(document.querySelector('[data-testid="mood-picker-error"]')).toBeNull();

    // iOS emoji keyboard blur (`relatedTarget: null`) must NOT dismiss the picker.
    await act(async () => {
      input.dispatchEvent(new FocusEvent('blur', { bubbles: true, relatedTarget: null }));
    });
    expect(onClose).not.toHaveBeenCalled();

    // Submit custom emoji.
    await click(button('Set'));
    expect(useMoodStore.getState().moodsByUser['local-player']?.emoji).toBe('🚀');
    expect(onClose).toHaveBeenCalledTimes(1);

    // Re-open picker and clear mood.
    await view.unmount();
    onClose.mockClear();
    view = await mount(createElement(EphemeralMoodPicker, { onClose }));
    await click(button('Clear'));
    expect(useMoodStore.getState().moodsByUser['local-player']?.emoji).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('opens the mood picker without helper, tip, or midnight explainer copy', async () => {
    await useMoodStore.getState().recordKiss('partner', 'kiss-ui-1');
    const onClose = vi.fn();
    view = await mount(createElement(EphemeralMoodPicker, { onClose }));

    const picker = document.querySelector('[data-testid="ephemeral-mood-picker"]');
    expect(picker).not.toBeNull();
    expect(picker?.textContent).toContain('Right now');
    expect(picker?.querySelector('[aria-label="Mood presets"]')).not.toBeNull();
    expect(byLabel('Custom mood emoji')).not.toBeNull();
    expect(button('Set')).not.toBeNull();
    expect(button('Clear')).not.toBeNull();

    expect(document.querySelector('[data-testid="mood-picker-streak-banner"]')).toBeNull();
    expect(document.querySelector('[data-testid="mood-picker-locked-banner"]')).toBeNull();
    const text = picker?.textContent ?? '';
    expect(text.toLowerCase()).not.toContain('midnight');
    expect(text).not.toContain('Floating above your avatar today');
    expect(text).not.toContain('Pick any emoji for today');
    expect(text).not.toContain('Kisses today');
    expect(text).not.toContain('a picked mood stays');
    expect(text).not.toContain("From today's kisses");
    expect(text).not.toContain('Lifted after petting');
    expect(text).not.toContain('Resets automatically');
  });

  it('keeps the picker free of kiss-locked and pet-lift explainer tips', async () => {
    const onClose = vi.fn();
    await useMoodStore.getState().setOwnMood('🥰');
    useMoodStore.setState((state) => {
      const current = state.moodsByUser['local-player'];
      if (!current) return state;
      return {
        moodsByUser: {
          ...state.moodsByUser,
          'local-player': { ...current, source: 'kiss_locked', emoji: '🥰' },
        },
      };
    });
    view = await mount(createElement(EphemeralMoodPicker, { onClose }));
    let picker = document.querySelector('[data-testid="ephemeral-mood-picker"]');
    expect(picker?.textContent).not.toContain("From today's kisses");
    expect(picker?.textContent?.toLowerCase()).not.toContain('midnight');
    await view.unmount();

    useMoodStore.setState((state) => {
      const current = state.moodsByUser['local-player'];
      if (!current) return state;
      return {
        moodsByUser: {
          ...state.moodsByUser,
          'local-player': { ...current, source: 'pet_lift', emoji: '🐾' },
        },
      };
    });
    view = await mount(createElement(EphemeralMoodPicker, { onClose }));
    picker = document.querySelector('[data-testid="ephemeral-mood-picker"]');
    expect(picker?.textContent).not.toContain('Lifted after petting');
    expect(picker?.textContent?.toLowerCase()).not.toContain('midnight');
  });

  it('renders Quick Mood button in EspressoHud, reflects active emoji + streak dot, opens picker, and hides when chat opens', async () => {
    view = await mount(createElement(EspressoHud, {}));

    const moodBtn = document.querySelector<HTMLButtonElement>('[data-testid="quick-mood-button"]');
    expect(moodBtn).not.toBeNull();
    expect(moodBtn?.getAttribute('aria-label')).toBe('Set daily mood');

    // Open picker from Quick Mood button
    await click(moodBtn);
    expect(useWorldStore.getState().activeSheet).toBe('mood-picker');
    expect(document.querySelector('[data-testid="ephemeral-mood-picker"]')).not.toBeNull();

    // Pick a preset -> closes picker & updates Quick Mood button glyph
    await click(byLabel('Sunny ☀️'));
    expect(useWorldStore.getState().activeSheet).toBe('none');
    expect(document.querySelector('[data-testid="quick-mood-button"]')?.textContent).toContain('☀️');

    // Trigger kiss streak -> streak dot appears on Quick Mood button
    await act(async () => {
      await useMoodStore.getState().setOwnMood(null);
      await useMoodStore.getState().recordKiss('partner', 'kiss-hud-1');
    });
    expect(document.querySelector('[data-testid="quick-mood-streak-dot"]')).not.toBeNull();

    // Opening chat hides the corner stack (including Quick Mood button)
    await click(byLabel('Open chat'));
    expect(document.querySelector('[data-testid="quick-mood-button"]')).toBeNull();
  });

  it('renders editable "Right now" row on own CharacterInspectorCard and read-only row on partner card', async () => {
    const onChangeMood = vi.fn();
    const onClearMood = vi.fn();

    const selfVm = {
      ...buildCharacterInspectorViewModel({
        target: 'self',
        displayName: 'Me',
        outfit: DEFAULT_OUTFIT,
        viewerUserId: USER_A,
        partnerUserId: USER_B,
        today: TODAY,
        data: { checkins: [], goals: [], gymSessions: [] },
      }),
      ephemeralMood: {
        emoji: '🥰',
        source: 'kiss_streak' as const,
        kissStreak: 3,
        streakExpiresAtMs: null,
        petCount: 0,
      },
    };

    view = await mount(
      createElement(CharacterInspectorCard, {
        viewModel: selfVm,
        onClose: vi.fn(),
        onChangeMood,
        onClearMood,
      }),
    );

    const selfRow = document.querySelector('[data-testid="inspector-ephemeral-mood"]');
    expect(selfRow).not.toBeNull();
    expect(selfRow?.textContent).toContain('🥰');
    expect(selfRow?.textContent).toContain('Kisses today · 3×');
    expect(button('Change')).not.toBeNull();
    expect(button('Clear')).not.toBeNull();

    await click(button('Change'));
    await click(button('Clear'));
    expect(onChangeMood).toHaveBeenCalledTimes(1);
    expect(onClearMood).toHaveBeenCalledTimes(1);

    // Partner card must be strictly read-only even if callbacks are passed.
    await view.unmount();
    const partnerVm = {
      ...buildCharacterInspectorViewModel({
        target: 'partner',
        displayName: 'Partner',
        outfit: DEFAULT_OUTFIT,
        viewerUserId: USER_A,
        partnerUserId: USER_B,
        today: TODAY,
        data: { checkins: [], goals: [], gymSessions: [] },
      }),
      ephemeralMood: {
        emoji: '🔞',
        source: 'kiss_locked' as const,
        kissStreak: 0,
        streakExpiresAtMs: null,
        petCount: 0,
      },
    };

    view = await mount(
      createElement(CharacterInspectorCard, {
        viewModel: partnerVm,
        onClose: vi.fn(),
        onChangeMood: vi.fn(),
        onClearMood: vi.fn(),
      }),
    );

    const partnerRow = document.querySelector('[data-testid="inspector-ephemeral-mood"]');
    expect(partnerRow).not.toBeNull();
    expect(partnerRow?.textContent).toContain('🔞');
    expect(partnerRow?.textContent).toContain("From today’s kisses");
    expect(button('Change')).toBeNull();
    expect(button('Clear')).toBeNull();
    expect(button('Set')).toBeNull();
  });
});
