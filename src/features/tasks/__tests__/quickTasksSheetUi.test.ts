// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlanetRewardsStore } from '@/features/rewards/checkinRewards';
import { usePinStore } from '@/features/pins/pinStore';
import { byLabel, click, mount, press } from '@/features/shared/__tests__/dom';
import { useFeatureUi } from '@/features/shared/featureUi';
import { EspressoHud } from '@/hud/EspressoHud';
import { audioEngine } from '@/lib/audio/audioEngine';
import { useWorldStore } from '@/store/worldStore';
import { useTasksStore } from '@/stores/useTasksStore';
import { formatLocalDate, STREAK_PITCH_LADDER } from '../helpers';
import { shouldAutoFocusTaskInput } from '../quickAddHelpers';

function mockMatchMedia(matchingQueries: ReadonlySet<string>) {
  const fn = vi.fn((query: string): MediaQueryList => ({
    matches: matchingQueries.has(query),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => false),
  }));
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: fn,
  });
  return fn;
}

async function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function submitForm(input: HTMLInputElement) {
  const form = input.closest('form');
  if (!form) throw new Error('Input has no parent form');
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

describe('DailyTasksHudButton + QuickTasksSheet interactive HUD flow', () => {
  let view: Awaited<ReturnType<typeof mount>> | null = null;
  let originalMatchMediaDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    originalMatchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia');
    useWorldStore.getState().resetStore();
    usePlanetRewardsStore.getState().reset();
    useFeatureUi.getState().close();
    useTasksStore.getState().reset();
    usePinStore.getState().reset();
  });

  afterEach(async () => {
    await view?.unmount();
    view = null;
    if (originalMatchMediaDescriptor) {
      Object.defineProperty(window, 'matchMedia', originalMatchMediaDescriptor);
    } else {
      delete (window as unknown as Record<string, unknown>).matchMedia;
    }
    audioEngine.dispose();
    useTasksStore.getState().reset();
    usePinStore.getState().reset();
    useWorldStore.getState().resetStore();
    useFeatureUi.getState().close();
    vi.restoreAllMocks();
  });

  it('toggles QuickTasksSheet with the T shortcut, ignores T inside inputs, and restores focus on Escape', async () => {
    view = await mount(createElement(EspressoHud));

    const hudBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="daily-tasks-hud-button"]',
    );
    expect(hudBtn).not.toBeNull();
    expect(hudBtn!.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('[data-testid="quick-tasks-sheet"]')).toBeNull();

    // Press 't' on window -> opens sheet and auto-focuses 1-line input.
    await press('t');
    expect(useTasksStore.getState().isQuickAddOpen).toBe(true);
    expect(hudBtn!.getAttribute('aria-expanded')).toBe('true');

    const input = byLabel('Add a task for today') as HTMLInputElement | null;
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);

    // Pressing 't' while the input is focused must NOT close the sheet.
    await act(async () => {
      input!.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true }));
    });
    expect(useTasksStore.getState().isQuickAddOpen).toBe(true);

    // Press Escape -> closes sheet and returns focus to the HUD trigger button.
    await press('Escape');
    expect(useTasksStore.getState().isQuickAddOpen).toBe(false);
    expect(document.querySelector('[data-testid="quick-tasks-sheet"]')).toBeNull();
    expect(document.activeElement).toBe(hudBtn);
  });

  it('creates tasks on Enter, keeps focus, plays quickAddPop once, enforces 1 open tray, and locks sharing to Goal', async () => {
    const playSpy = vi.spyOn(audioEngine, 'play').mockReturnValue(null);

    const sharedGoal = await useTasksStore.getState().createGoal({
      title: 'Kyoto Adventure',
      shared_with_partner: true,
      color_token: 'sage',
      emoji: '✈️',
    });
    expect(sharedGoal).not.toBeNull();

    view = await mount(createElement(EspressoHud));
    await click(document.querySelector('[data-testid="daily-tasks-hud-button"]'));

    const input = byLabel('Add a task for today') as HTMLInputElement;
    await typeInto(input, 'Buy fresh coffee beans');
    await submitForm(input);

    // Created for local today, Solo default, played quickAddPop exactly once, cleared & kept focus.
    const tasksAfterFirst = Object.values(useTasksStore.getState().tasksById);
    expect(tasksAfterFirst).toHaveLength(1);
    expect(tasksAfterFirst[0]).toMatchObject({
      title: 'Buy fresh coffee beans',
      scheduled_date: formatLocalDate(),
      shared_with_partner: false,
      goal_id: null,
    });
    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);
    expect(playSpy.mock.calls.filter(([id]) => id === 'tasks.quickAddPop')).toHaveLength(1);

    // Progressive-disclosure pills: only one tray open at a time.
    await click(document.querySelector('[data-testid="quick-add-goal-pill"]'));
    expect(document.querySelector('[data-testid="quick-add-goal-tray"]')).not.toBeNull();

    await click(document.querySelector('[data-testid="quick-add-emoji-pill"]'));
    expect(document.querySelector('[data-testid="quick-add-goal-tray"]')).toBeNull();
    expect(document.querySelector('[data-testid="quick-add-emoji-tray"]')).not.toBeNull();

    // Pick emoji -> closes tray.
    await click(byLabel('Emoji 🛒'));
    expect(document.querySelector('[data-testid="quick-add-emoji-tray"]')).toBeNull();

    // Pick shared goal -> locks Solo/Shared pill and inherits goal color.
    await click(document.querySelector('[data-testid="quick-add-goal-pill"]'));
    const goalChip = [...document.querySelectorAll('[data-testid="quick-add-goal-tray"] button')].find(
      (btn) => btn.textContent?.includes('Kyoto Adventure'),
    );
    expect(goalChip).toBeDefined();
    await click(goalChip as HTMLElement);

    const sharingPill = document.querySelector<HTMLButtonElement>(
      '[data-testid="quick-add-sharing-pill"]',
    );
    expect(sharingPill?.disabled).toBe(true);
    expect(sharingPill?.getAttribute('data-locked')).toBe('true');
    expect(sharingPill?.textContent).toContain('Shared');

    // Submit linked task.
    await typeInto(input, 'Book ryokan');
    await submitForm(input);

    const linkedTask = Object.values(useTasksStore.getState().tasksById).find(
      (task) => task.title === 'Book ryokan',
    );
    expect(linkedTask).toMatchObject({
      goal_id: sharedGoal!.id,
      emoji: '🛒',
      color_token: 'sage',
      shared_with_partner: true,
      scheduled_date: formatLocalDate(),
    });
  });

  it('plays ascending streak checkChime, coinCling, allClearSparkle, uncheckTick, and opens Goals tab from footer', async () => {
    const playSpy = vi.spyOn(audioEngine, 'play').mockReturnValue(null);
    const today = formatLocalDate();

    await useTasksStore.getState().addTask({ title: 'First win', scheduled_date: today });
    await useTasksStore.getState().addTask({ title: 'Second win', scheduled_date: today });
    await useTasksStore.getState().addTask({ title: 'Third win', scheduled_date: today });
    playSpy.mockClear();

    view = await mount(createElement(EspressoHud));
    await click(document.querySelector('[data-testid="daily-tasks-hud-button"]'));

    // Check off #1 -> checkChime pitch 1.0 + coinCling + +3 coin float + polite announcement.
    await click(byLabel('Mark First win complete'));
    expect(playSpy).toHaveBeenCalledWith('tasks.checkChime', { pitch: STREAK_PITCH_LADDER[0] });
    expect(playSpy).toHaveBeenCalledWith('reward.coinCling', { delay: 0.09, gain: 0.65 });
    expect(document.querySelector('[data-testid="task-coin-float"]')?.textContent).toContain('+3');
    expect(
      document.querySelector('[data-testid="quick-tasks-live-region"]')?.textContent,
    ).toContain('Completed First win.');

    // Check off #2 -> ascending streak pitch step 1.
    playSpy.mockClear();
    await click(byLabel('Mark Second win complete'));
    expect(playSpy).toHaveBeenCalledWith('tasks.checkChime', { pitch: STREAK_PITCH_LADDER[1] });

    // Check off #3 -> ascending streak pitch step 2 + All Clear sparkle + coinCascade (+10).
    playSpy.mockClear();
    await click(byLabel('Mark Third win complete'));
    expect(playSpy).toHaveBeenCalledWith('tasks.checkChime', { pitch: STREAK_PITCH_LADDER[2] });
    expect(playSpy).toHaveBeenCalledWith('tasks.allClearSparkle', undefined);
    expect(playSpy).toHaveBeenCalledWith('reward.coinCascade', { coins: 4, delay: 0.2 });
    expect(document.querySelector('[data-testid="quick-tasks-empty-all-clear"]')).not.toBeNull();

    // Expand Completed today (3) and uncheck one -> plays tasks.uncheckTick.
    playSpy.mockClear();
    await click(document.querySelector('[data-testid="quick-tasks-completed-toggle"]'));
    await click(byLabel('Mark First win incomplete'));
    expect(playSpy).toHaveBeenCalledWith('tasks.uncheckTick', undefined);

    // Footer link closes QuickTasksSheet and opens Life drawer -> Goals tab.
    await click(document.querySelector('[data-testid="open-goals-tasks-link"]'));
    expect(useTasksStore.getState().isQuickAddOpen).toBe(false);
    expect(useFeatureUi.getState()).toMatchObject({ panel: 'life', lifeTab: 'goals' });
  });

  it('declares HUD positioning, short-landscape shift, keyboard-lifted sheet, safe-area insets, and reduced-motion rules in globals.css', () => {
    const css = readFileSync(path.resolve(process.cwd(), 'app/globals.css'), 'utf8');
    expect(css).toContain('.lp-tasks-hud-btn');
    expect(css).toContain('top: calc(var(--safe-top, 0px) + 58px);');
    expect(css).toContain('@media (max-height: 520px)');
    expect(css).toContain('left: calc(var(--safe-left, 0px) + 112px);');
    expect(css).toContain('.lp-quick-tasks-sheet');
    expect(css).toContain('max-height: 76dvh;');
    expect(css).toContain('padding-left: var(--safe-left, 0px);');
    expect(css).toContain('padding-right: var(--safe-right, 0px);');
    expect(css).toContain('.lp-quick-tasks-sheet[data-keyboard-inset]');
    expect(css).toContain('bottom: var(--vv-inset-bottom, 0px);');
    expect(css).toContain('max-height: min(540px, calc(100dvh - 130px));');
    expect(css).toContain('.lp-tasks-badge-pulse');
    expect(css).toContain('.lp-tasks-allclear-ring');
    expect(css).toContain('button.lp-tasks-hud-btn:active');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
  });

  it('enforces >=44px mobile tap targets, wrapped color tray, two-step Escape tray dismissal, and Pin/Drawer HUD coordination', async () => {
    view = await mount(createElement(EspressoHud));

    // 1. T shortcut is blocked when a feature drawer (Life Hub) is open.
    await act(async () => {
      useFeatureUi.getState().open('life', 'goals');
    });
    await press('t');
    expect(useTasksStore.getState().isQuickAddOpen).toBe(false);
    await act(async () => {
      useFeatureUi.getState().close();
    });

    // 2. Opening QuickTasksSheet cleanly exits active Pin placement mode.
    await act(async () => {
      usePinStore.getState().enterPlacementMode();
    });
    expect(usePinStore.getState().placementMode).toBe(true);
    await click(document.querySelector('[data-testid="daily-tasks-hud-button"]'));
    expect(useTasksStore.getState().isQuickAddOpen).toBe(true);
    expect(usePinStore.getState().placementMode).toBe(false);

    // 3. Mobile tap-target sizes (>=44px via h-11 / min-h-11) & reduced-motion classes.
    const hudBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="daily-tasks-hud-button"]',
    )!;
    expect(hudBtn.className).toContain('h-11');
    expect(hudBtn.className).toContain('w-11');
    expect(hudBtn.className).toContain('motion-reduce:transition-none');

    const submitBtn = byLabel('Add task')!;
    expect(submitBtn.className).toContain('h-11');
    expect(submitBtn.className).toContain('w-11');

    const closeBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="quick-tasks-sheet"] button[aria-label="Close daily tasks"]',
    )!;
    expect(closeBtn.className).toContain('h-11');
    expect(closeBtn.className).toContain('w-11');

    for (const testId of [
      'quick-add-goal-pill',
      'quick-add-emoji-pill',
      'quick-add-color-pill',
      'quick-add-sharing-pill',
    ]) {
      const pill = document.querySelector(`[data-testid="${testId}"]`)!;
      expect(pill.className).toContain('min-h-11');
    }

    const footerLink = document.querySelector('[data-testid="open-goals-tasks-link"]')!;
    expect(footerLink.className).toContain('min-h-11');

    // 4. Color tray uses flex-wrap + >=44px swatches + reduced-motion classes; Escape closes tray first, then sheet.
    await click(document.querySelector('[data-testid="quick-add-color-pill"]'));
    const colorTray = document.querySelector('[data-testid="quick-add-color-tray"]')!;
    expect(colorTray.className).toContain('flex-wrap');
    const firstSwatch = colorTray.querySelector('button')!;
    expect(firstSwatch.className).toContain('h-11');
    expect(firstSwatch.className).toContain('w-11');
    expect(firstSwatch.className).toContain('motion-reduce:active:scale-100');

    // First Escape closes only the disclosure tray and returns focus to the task input.
    await press('Escape');
    expect(document.querySelector('[data-testid="quick-add-color-tray"]')).toBeNull();
    expect(useTasksStore.getState().isQuickAddOpen).toBe(true);
    expect(document.activeElement).toBe(byLabel('Add a task for today'));

    // Second Escape closes the sheet and restores focus to the HUD trigger.
    await press('Escape');
    expect(useTasksStore.getState().isQuickAddOpen).toBe(false);
    expect(document.activeElement).toBe(hudBtn);

    // 5. Clicking PinHudButton while QuickTasksSheet is open closes QuickTasksSheet cleanly.
    await click(hudBtn);
    expect(useTasksStore.getState().isQuickAddOpen).toBe(true);
    await click(document.querySelector('[data-testid="pin-note-button"]'));
    expect(useTasksStore.getState().isQuickAddOpen).toBe(false);
    expect(usePinStore.getState().placementMode).toBe(true);
  });

  it('auto-focuses the task input on open on desktop fine-pointer devices', async () => {
    mockMatchMedia(new Set(['(pointer: fine)', '(hover: hover)']));
    expect(shouldAutoFocusTaskInput()).toBe(true);

    view = await mount(createElement(EspressoHud));
    await click(document.querySelector('[data-testid="daily-tasks-hud-button"]'));

    const input = byLabel('Add a task for today') as HTMLInputElement | null;
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it('falls back to focusing the task input when window.matchMedia is unavailable', async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: undefined,
    });
    expect(shouldAutoFocusTaskInput()).toBe(true);

    view = await mount(createElement(EspressoHud));
    await click(document.querySelector('[data-testid="daily-tasks-hud-button"]'));

    const input = byLabel('Add a task for today') as HTMLInputElement | null;
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it.each([
    ['coarse pointer', '(pointer: coarse)'],
    ['no hover', '(hover: none)'],
    ['narrow mobile viewport', '(max-width: 767px)'],
  ])(
    'focuses the dialog panel instead of the text input on open for %s and restores HUD focus on close',
    async (_label, mediaQuery) => {
      mockMatchMedia(new Set([mediaQuery]));
      expect(shouldAutoFocusTaskInput()).toBe(false);

      view = await mount(createElement(EspressoHud));
      const hudBtn = document.querySelector<HTMLButtonElement>(
        '[data-testid="daily-tasks-hud-button"]',
      );
      expect(hudBtn).not.toBeNull();

      await click(hudBtn);

      const panel = document.querySelector<HTMLElement>('[data-testid="quick-tasks-sheet"]');
      const input = byLabel('Add a task for today') as HTMLInputElement | null;
      expect(panel).not.toBeNull();
      expect(input).not.toBeNull();
      expect(panel!.getAttribute('tabindex')).toBe('-1');
      expect(document.activeElement).not.toBe(input);
      expect(document.activeElement).toBe(panel);

      // Closing the sheet still restores focus to the HUD trigger button.
      await press('Escape');
      expect(useTasksStore.getState().isQuickAddOpen).toBe(false);
      expect(document.activeElement).toBe(hudBtn);
    },
  );

  it('allows explicitly focusing, typing into, and submitting the task input on mobile', async () => {
    mockMatchMedia(new Set(['(pointer: coarse)', '(hover: none)', '(max-width: 767px)']));

    view = await mount(createElement(EspressoHud));
    await click(document.querySelector('[data-testid="daily-tasks-hud-button"]'));

    const panel = document.querySelector<HTMLElement>('[data-testid="quick-tasks-sheet"]')!;
    const input = byLabel('Add a task for today') as HTMLInputElement;
    expect(document.activeElement).toBe(panel);
    expect(document.activeElement).not.toBe(input);

    // Explicit tap/focus on the input works normally and submitting keeps focus for rapid entry.
    await act(async () => {
      input.focus();
    });
    expect(document.activeElement).toBe(input);

    await typeInto(input, 'Water balcony plants');
    await submitForm(input);

    const createdTasks = Object.values(useTasksStore.getState().tasksById);
    expect(createdTasks).toHaveLength(1);
    expect(createdTasks[0]?.title).toBe('Water balcony plants');
    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);
  });

  it('shows full 160-character task titles with word and unbroken-string wrapping in QuickTasksSheet (QA-16)', async () => {
    const today = formatLocalDate();
    const longMultiWord =
      'Book direct morning trains, pack rain shells, charge camera batteries, confirm museum entry window, and bring snacks for the scenic coastal stretch back home.';
    const longUnbroken = 'Supercalifragilistic'.repeat(8); // 160 chars, no spaces

    const t1 = await useTasksStore.getState().addTask({
      title: longMultiWord,
      scheduled_date: today,
    });
    const t2 = await useTasksStore.getState().addTask({
      title: longUnbroken,
      scheduled_date: today,
    });
    await useTasksStore.getState().toggleTask(t2!.id, true, today);

    view = await mount(createElement(EspressoHud));
    await click(document.querySelector('[data-testid="daily-tasks-hud-button"]'));

    const activeTitle = document.querySelector<HTMLElement>(
      `[data-testid="quick-task-title-${t1!.id}"]`,
    )!;
    expect(activeTitle.textContent).toBe(longMultiWord);
    expect(activeTitle.className.split(/\s+/)).not.toContain('truncate');
    expect(activeTitle.className).toContain('break-words');
    expect(activeTitle.className).toContain('[overflow-wrap:anywhere]');

    // Also verify completed task titles wrap cleanly without truncation.
    await click(document.querySelector('[data-testid="quick-tasks-completed-toggle"]'));
    const completedTitle = document.querySelector<HTMLElement>(
      `[data-testid="quick-task-title-${t2!.id}"]`,
    )!;
    expect(completedTitle.textContent).toBe(longUnbroken);
    expect(completedTitle.className.split(/\s+/)).not.toContain('truncate');
    expect(completedTitle.className).toContain('break-words');
    expect(completedTitle.className).toContain('[overflow-wrap:anywhere]');
  });

  it('wraps QuickTasksSheet Goal & Emoji trays without hidden scrollbars and bounds tall goal lists (QA-19)', async () => {
    const longGoalTitle =
      'Plan an autumn mountain cabin retreat with hikes, warm soup recipes, and stargazing checklists';
    await useTasksStore.getState().createGoal({
      title: longGoalTitle,
      emoji: '🏔️',
      color_token: 'amber',
      shared_with_partner: true,
    });

    view = await mount(createElement(EspressoHud));
    await click(document.querySelector('[data-testid="daily-tasks-hud-button"]'));

    await click(document.querySelector('[data-testid="quick-add-goal-pill"]'));
    const goalTray = document.querySelector<HTMLElement>('[data-testid="quick-add-goal-tray"]')!;
    expect(goalTray.className).toContain('flex-wrap');
    expect(goalTray.className).toContain('max-h-40');
    expect(goalTray.className).toContain('overflow-y-auto');
    expect(goalTray.className).not.toContain('overflow-x-auto');
    expect(goalTray.className).not.toContain('[scrollbar-width:none]');

    const goalChip = goalTray.querySelector<HTMLButtonElement>('button')!;
    expect(goalChip.className).toContain('max-w-full');
    const goalLabel = [...goalChip.querySelectorAll('span')].find(
      (el) => el.textContent === longGoalTitle,
    );
    expect(goalLabel?.className).toContain('min-w-0');
    expect(goalLabel?.className).toContain('truncate');

    await click(document.querySelector('[data-testid="quick-add-emoji-pill"]'));
    const emojiTray = document.querySelector<HTMLElement>('[data-testid="quick-add-emoji-tray"]')!;
    expect(emojiTray.className).toContain('flex-wrap');
    expect(emojiTray.className).not.toContain('overflow-x-auto');
    expect(emojiTray.className).not.toContain('[scrollbar-width:none]');
    expect(emojiTray.querySelectorAll('button')).toHaveLength(8);
  });
});
