import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { usePlanetRewardsStore } from '@/features/rewards/checkinRewards';
import { MAX_CONCURRENT_VOICES } from '@/lib/audio/audioEngine';
import { renderSound, SOUND_DEFINITIONS, SOUND_IDS } from '@/lib/audio/synthSfx';
import type { SoundId, SourceBus } from '@/lib/audio/types';
import { MockAudioContext } from '@/lib/audio/__tests__/mockAudioContext';
import type { DailyTask, ProjectGoal } from '@/lib/supabase/client';
import { useTasksStore } from '@/stores/useTasksStore';
import { DailyTasksHudButton } from '../DailyTasksHudButton';
import { STREAK_PITCH_LADDER, TASK_TITLE_MAX_LENGTH } from '../helpers';
import {
  buildQuickAddTaskDraft,
  formatTaskToggleAnnouncement,
  isTypingTarget,
  resolveQuickAddMeta,
  shouldHandleTasksShortcut,
} from '../quickAddHelpers';
import { QuickTasksSheet } from '../QuickTasksSheet';
import {
  ALL_CLEAR_CASCADE_COINS,
  ALL_CLEAR_CASCADE_DELAY_S,
  COMBINED_CASCADE_COINS,
  decideAddTaskSounds,
  decideToggleFollowupSounds,
  decideToggleImmediateSounds,
  GOAL_COMPLETE_CASCADE_COINS,
  GOAL_COMPLETE_CASCADE_DELAY_S,
  GOAL_PROGRESS_TICK_DELAY_S,
  playTaskSounds,
  TASK_COIN_CLING_DELAY_S,
  TASK_COIN_CLING_GAIN,
} from '../taskSounds';

const TODAY = '2026-06-15';
const YESTERDAY = '2026-06-14';
const TOMORROW = '2026-06-16';
const OWNER = 'local';

function makeTask(overrides: Partial<DailyTask> = {}): DailyTask {
  return {
    id: overrides.id ?? crypto.randomUUID(),
    space_id: overrides.space_id ?? OWNER,
    user_id: overrides.user_id ?? OWNER,
    goal_id: overrides.goal_id ?? null,
    title: overrides.title ?? 'Pick up oat milk',
    emoji: overrides.emoji ?? null,
    color_token: overrides.color_token ?? null,
    scheduled_date: overrides.scheduled_date === undefined ? TODAY : overrides.scheduled_date,
    is_completed: overrides.is_completed ?? false,
    completed_at: overrides.completed_at ?? null,
    completed_by: overrides.completed_by ?? null,
    shared_with_partner: overrides.shared_with_partner ?? false,
    sort_order: overrides.sort_order ?? 0,
    created_at: overrides.created_at ?? '2026-06-15T08:00:00.000Z',
    updated_at: overrides.updated_at ?? '2026-06-15T08:00:00.000Z',
  };
}

function makeGoal(overrides: Partial<ProjectGoal> = {}): ProjectGoal {
  return {
    id: overrides.id ?? crypto.randomUUID(),
    space_id: overrides.space_id ?? OWNER,
    user_id: overrides.user_id ?? OWNER,
    title: overrides.title ?? 'Autumn Trip',
    category: overrides.category ?? 'travel',
    status: overrides.status ?? 'active',
    progress_pct: overrides.progress_pct ?? 0,
    target_date: overrides.target_date ?? null,
    shared_with_partner: overrides.shared_with_partner ?? true,
    emoji: overrides.emoji ?? '✈️',
    color_token: overrides.color_token ?? 'sage',
    completed_at: overrides.completed_at ?? null,
    completed_by: overrides.completed_by ?? null,
    created_at: overrides.created_at ?? '2026-06-10T08:00:00.000Z',
    updated_at: overrides.updated_at ?? '2026-06-15T08:00:00.000Z',
  };
}

beforeEach(() => {
  useTasksStore.getState().reset();
  usePlanetRewardsStore.getState().reset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// 1. Procedural WebAudio SFX recipes (6 new task sounds)
// ---------------------------------------------------------------------------

describe('tasks procedural WebAudio SFX recipes', () => {
  const expectedBuses: ReadonlyArray<readonly [SoundId, SourceBus]> = [
    ['tasks.quickAddPop', 'ui'],
    ['tasks.checkChime', 'sfx'],
    ['tasks.uncheckTick', 'ui'],
    ['tasks.goalProgressTick', 'ui'],
    ['tasks.goalCompleteFanfare', 'sfx'],
    ['tasks.allClearSparkle', 'sfx'],
  ];

  it.each(expectedBuses)(
    'registers %s on the %s bus and renders valid finite voices that clean up cleanly',
    (id, bus) => {
      expect(SOUND_IDS).toContain(id);
      expect(SOUND_DEFINITIONS[id].bus).toBe(bus);

      const ctx = new MockAudioContext({ initialState: 'running' });
      ctx.currentTime = 2.0;
      const startAt = ctx.currentTime + 0.005;

      const voice = renderSound(
        ctx as unknown as BaseAudioContext,
        ctx.destination as unknown as AudioNode,
        id,
        startAt,
        {},
        () => 0.5,
      );

      const sources = ctx.allSources();
      expect(sources.length).toBeGreaterThan(0);
      expect(sources.length).toBeLessThanOrEqual(MAX_CONCURRENT_VOICES);

      for (const source of sources) {
        expect(source.startTime).not.toBeNull();
        expect(source.stopTime).not.toBeNull();
        expect(source.stopTime!).toBeGreaterThan(source.startTime!);
      }

      for (const { param } of ctx.allParams()) {
        expect(Number.isFinite(param.value)).toBe(true);
        for (const event of param.events) {
          expect(Number.isFinite(event.time)).toBe(true);
          if (event.type !== 'cancelScheduledValues') {
            expect(Number.isFinite(event.value)).toBe(true);
          }
          if (event.type === 'exponentialRampToValueAtTime') {
            expect(event.value).toBeGreaterThan(0);
          }
        }
      }

      voice.dispose();
      expect(voice.ended).toBe(true);
      for (const osc of ctx.oscillators) {
        expect(osc.disconnected).toBe(true);
      }
    },
  );

  it('scales tasks.checkChime frequencies by options.pitch and clamps extreme values', () => {
    const renderAtPitch = (pitch: number) => {
      const ctx = new MockAudioContext({ initialState: 'running' });
      renderSound(
        ctx as unknown as BaseAudioContext,
        ctx.destination as unknown as AudioNode,
        'tasks.checkChime',
        1.0,
        { pitch },
        () => 0.5,
      );
      expect(ctx.oscillators).toHaveLength(2);
      return {
        osc1Type: ctx.oscillators[0]!.type,
        osc2Type: ctx.oscillators[1]!.type,
        f1: ctx.oscillators[0]!.frequency.value,
        f2: ctx.oscillators[1]!.frequency.value,
        lpHz: ctx.filters.find((f) => f.type === 'lowpass')?.frequency.value,
      };
    };

    const base = renderAtPitch(STREAK_PITCH_LADDER[0]);
    const step4 = renderAtPitch(STREAK_PITCH_LADDER[4]);
    const top = renderAtPitch(STREAK_PITCH_LADDER[7]);
    const clampedHigh = renderAtPitch(9.9);
    const clampedLow = renderAtPitch(0.1);

    expect(base.osc1Type).toBe('triangle');
    expect(base.osc2Type).toBe('sine');
    expect(base.lpHz).toBeCloseTo(2400, 1);
    expect(base.f1).toBeCloseTo(587.33, 1);
    expect(base.f2).toBeCloseTo(880.0, 1);

    expect(step4.f1).toBeCloseTo(587.33 * STREAK_PITCH_LADDER[4], 1);
    expect(step4.f2).toBeCloseTo(880.0 * STREAK_PITCH_LADDER[4], 1);
    expect(top.f1).toBeGreaterThan(step4.f1);
    expect(clampedHigh.f1).toBeCloseTo(587.33 * 2.0, 1);
    expect(clampedLow.f1).toBeCloseTo(587.33 * 0.5, 1);
  });

  it('scales tasks.goalProgressTick upward as goal progressPct increases', () => {
    const freqFor = (progressPct: number) => {
      const ctx = new MockAudioContext({ initialState: 'running' });
      renderSound(
        ctx as unknown as BaseAudioContext,
        ctx.destination as unknown as AudioNode,
        'tasks.goalProgressTick',
        0.5,
        { progressPct },
      );
      expect(ctx.oscillators).toHaveLength(1);
      return ctx.oscillators[0]!.frequency.value;
    };

    const at25 = freqFor(25);
    const at50 = freqFor(50);
    const at75 = freqFor(75);
    expect(at25).toBeCloseTo(523.25 * (1 + 25 / 200), 1);
    expect(at50).toBeGreaterThan(at25);
    expect(at75).toBeGreaterThan(at50);
  });
});

// ---------------------------------------------------------------------------
// 2. Pure sound-decision logic (taskSounds.ts)
// ---------------------------------------------------------------------------

describe('taskSounds pure decision logic', () => {
  it('decides addTask pop only when creation succeeded', () => {
    expect(decideAddTaskSounds(true)).toEqual([{ id: 'tasks.quickAddPop' }]);
    expect(decideAddTaskSounds(false)).toEqual([]);
  });

  it('decides checkChime with streak pitch, uncheckTick on uncheck, and nothing on no-op', () => {
    expect(
      decideToggleImmediateSounds({
        wasCompleted: false,
        nextCompleted: true,
        streakPitch: 1.189,
      }),
    ).toEqual([{ id: 'tasks.checkChime', options: { pitch: 1.189 } }]);

    expect(
      decideToggleImmediateSounds({
        wasCompleted: true,
        nextCompleted: false,
        streakPitch: 1.189,
      }),
    ).toEqual([{ id: 'tasks.uncheckTick' }]);

    expect(
      decideToggleImmediateSounds({
        wasCompleted: true,
        nextCompleted: true,
        streakPitch: 1.0,
      }),
    ).toEqual([]);
  });

  it('chains coinCling, goalProgressTick, goalCompleteFanfare, allClearSparkle, and coinCascade accurately', () => {
    // 1. Standalone task check-off with +3 coins.
    expect(
      decideToggleFollowupSounds({
        taskCoins: 3,
        goalCoins: 0,
        allClearCoins: 0,
        prevGoalProgressPct: null,
        nextGoalProgressPct: null,
        goalJustCompleted: false,
        becameAllClear: false,
      }),
    ).toEqual([
      {
        id: 'reward.coinCling',
        options: { delay: TASK_COIN_CLING_DELAY_S, gain: TASK_COIN_CLING_GAIN },
      },
    ]);

    // 2. Goal-linked task advancing progress from 33% -> 67% (<100%).
    expect(
      decideToggleFollowupSounds({
        taskCoins: 3,
        goalCoins: 0,
        allClearCoins: 0,
        prevGoalProgressPct: 33,
        nextGoalProgressPct: 67,
        goalJustCompleted: false,
        becameAllClear: false,
      }),
    ).toEqual([
      {
        id: 'reward.coinCling',
        options: { delay: TASK_COIN_CLING_DELAY_S, gain: TASK_COIN_CLING_GAIN },
      },
      {
        id: 'tasks.goalProgressTick',
        options: { delay: GOAL_PROGRESS_TICK_DELAY_S, progressPct: 67 },
      },
    ]);

    // 3. Goal hitting 100% with +20 goal coins -> fanfare + cascade (no progressTick).
    expect(
      decideToggleFollowupSounds({
        taskCoins: 3,
        goalCoins: 20,
        allClearCoins: 0,
        prevGoalProgressPct: 67,
        nextGoalProgressPct: 100,
        goalJustCompleted: true,
        becameAllClear: false,
      }),
    ).toEqual([
      {
        id: 'reward.coinCling',
        options: { delay: TASK_COIN_CLING_DELAY_S, gain: TASK_COIN_CLING_GAIN },
      },
      { id: 'tasks.goalCompleteFanfare' },
      {
        id: 'reward.coinCascade',
        options: { coins: GOAL_COMPLETE_CASCADE_COINS, delay: GOAL_COMPLETE_CASCADE_DELAY_S },
      },
    ]);

    // 4. Today hits All Clear with +10 bonus -> sparkle + cascade.
    expect(
      decideToggleFollowupSounds({
        taskCoins: 3,
        goalCoins: 0,
        allClearCoins: 10,
        prevGoalProgressPct: null,
        nextGoalProgressPct: null,
        goalJustCompleted: false,
        becameAllClear: true,
      }),
    ).toEqual([
      {
        id: 'reward.coinCling',
        options: { delay: TASK_COIN_CLING_DELAY_S, gain: TASK_COIN_CLING_GAIN },
      },
      { id: 'tasks.allClearSparkle' },
      {
        id: 'reward.coinCascade',
        options: { coins: ALL_CLEAR_CASCADE_COINS, delay: ALL_CLEAR_CASCADE_DELAY_S },
      },
    ]);

    // 5. Simultaneous Goal Complete (+20) + All Clear (+10) -> single combined cascade.
    expect(
      decideToggleFollowupSounds({
        taskCoins: 3,
        goalCoins: 20,
        allClearCoins: 10,
        prevGoalProgressPct: 67,
        nextGoalProgressPct: 100,
        goalJustCompleted: true,
        becameAllClear: true,
      }),
    ).toEqual([
      {
        id: 'reward.coinCling',
        options: { delay: TASK_COIN_CLING_DELAY_S, gain: TASK_COIN_CLING_GAIN },
      },
      { id: 'tasks.goalCompleteFanfare' },
      { id: 'tasks.allClearSparkle', options: { delay: 0.16 } },
      {
        id: 'reward.coinCascade',
        options: { coins: COMBINED_CASCADE_COINS, delay: GOAL_COMPLETE_CASCADE_DELAY_S },
      },
    ]);

    // 6. All Clear when daily cap already hit / +10 already claimed -> sparkle without cascade.
    expect(
      decideToggleFollowupSounds({
        taskCoins: 0,
        goalCoins: 0,
        allClearCoins: 0,
        prevGoalProgressPct: null,
        nextGoalProgressPct: null,
        goalJustCompleted: false,
        becameAllClear: true,
      }),
    ).toEqual([{ id: 'tasks.allClearSparkle' }]);
  });

  it('safely plays through a custom player and never throws in Node SSR without window', () => {
    const calls: Array<{ id: SoundId; options: unknown }> = [];
    playTaskSounds(
      [
        { id: 'tasks.quickAddPop' },
        { id: 'tasks.checkChime', options: { pitch: 1.122 } },
      ],
      {
        play: (id, options) => {
          calls.push({ id, options });
        },
      },
    );
    expect(calls).toEqual([
      { id: 'tasks.quickAddPop', options: undefined },
      { id: 'tasks.checkChime', options: { pitch: 1.122 } },
    ]);

    // Default audioEngine in Node (typeof window === 'undefined') is a silent no-op.
    expect(() => playTaskSounds([{ id: 'tasks.quickAddPop' }])).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// 3. Today-only HUD badge states rendered by DailyTasksHudButton
// ---------------------------------------------------------------------------

describe('DailyTasksHudButton Today-only badge rendering (SSR)', () => {
  function setTasks(tasks: DailyTask[]) {
    const tasksById: Record<string, DailyTask> = {};
    for (const task of tasks) tasksById[task.id] = task;
    useTasksStore.setState({ tasksById, ownerId: OWNER });
  }

  it('renders fresh 0 state with no badge pill and ignores unscheduled backlog & future tasks', () => {
    setTasks([
      makeTask({ id: 'backlog', goal_id: 'g1', scheduled_date: null }),
      makeTask({ id: 'future', scheduled_date: TOMORROW }),
      makeTask({
        id: 'done-yesterday',
        scheduled_date: YESTERDAY,
        is_completed: true,
        completed_at: '2026-06-14T15:00:00.000Z',
      }),
      makeTask({
        id: 'partner-private',
        user_id: 'other-user',
        shared_with_partner: false,
        scheduled_date: TODAY,
      }),
    ]);

    const html = renderToStaticMarkup(createElement(DailyTasksHudButton, { localToday: TODAY }));
    expect(html).toContain('data-testid="daily-tasks-hud-button"');
    expect(html).toContain('data-badge-state="fresh"');
    expect(html).toContain('data-today-count="0"');
    expect(html).toContain('aria-label="Daily tasks, none scheduled today"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).not.toContain('data-testid="daily-tasks-badge"');
    expect(html).not.toContain('data-testid="daily-tasks-all-clear-dot"');
  });

  it('renders active 1–9 count (including carried-over tasks) while excluding backlog and future tasks', () => {
    setTasks([
      makeTask({ id: 'due-today', scheduled_date: TODAY }),
      makeTask({ id: 'carried', scheduled_date: YESTERDAY }),
      makeTask({ id: 'shared-today', user_id: 'other-user', shared_with_partner: true, scheduled_date: TODAY }),
      makeTask({ id: 'backlog', goal_id: 'g1', scheduled_date: null }),
      makeTask({ id: 'future', scheduled_date: TOMORROW }),
      makeTask({
        id: 'done-today',
        scheduled_date: TODAY,
        is_completed: true,
        completed_at: '2026-06-15T10:00:00.000Z',
      }),
    ]);

    const html = renderToStaticMarkup(createElement(DailyTasksHudButton, { localToday: TODAY }));
    expect(html).toContain('data-badge-state="active"');
    expect(html).toContain('data-today-count="3"');
    expect(html).toContain('aria-label="Daily tasks, 3 tasks left today"');
    expect(html).toContain('data-testid="daily-tasks-badge"');
    expect(html).toContain('>3</span>');
    expect(html).not.toContain('data-testid="daily-tasks-all-clear-dot"');
  });

  it('caps badge display at 9+ when 10 or more Today tasks remain', () => {
    const tasks = Array.from({ length: 11 }, (_, idx) =>
      makeTask({ id: `t-${idx}`, scheduled_date: idx === 0 ? YESTERDAY : TODAY }),
    );
    tasks.push(makeTask({ id: 'future', scheduled_date: TOMORROW }));
    setTasks(tasks);

    const html = renderToStaticMarkup(createElement(DailyTasksHudButton, { localToday: TODAY }));
    expect(html).toContain('data-badge-state="overflow"');
    expect(html).toContain('data-today-count="11"');
    expect(html).toContain('aria-label="Daily tasks, 11 tasks left today"');
    expect(html).toContain('>9+</span>');
  });

  it('renders All Clear sage-gold check dot (and no numeric badge) when 0 remain and >0 completed today', () => {
    setTasks([
      makeTask({
        id: 'done-1',
        scheduled_date: TODAY,
        is_completed: true,
        completed_at: '2026-06-15T11:30:00.000Z',
      }),
      makeTask({ id: 'backlog', goal_id: 'g1', scheduled_date: null }),
      makeTask({ id: 'future', scheduled_date: TOMORROW }),
    ]);

    const html = renderToStaticMarkup(createElement(DailyTasksHudButton, { localToday: TODAY }));
    expect(html).toContain('data-badge-state="all_clear"');
    expect(html).toContain('data-today-count="0"');
    expect(html).toContain('aria-label="Daily tasks, all clear for today"');
    expect(html).toContain('data-testid="daily-tasks-all-clear-dot"');
    expect(html).not.toContain('data-testid="daily-tasks-badge"');
  });
});

// ---------------------------------------------------------------------------
// 4. Quick-Add defaults, goal sharing inheritance & T shortcut guard
// ---------------------------------------------------------------------------

describe('Quick-Add draft defaults, goal sharing inheritance & SSR sheet', () => {
  it('applies Today default schedule, Solo privacy default, trim + max length, and ignores blank titles', () => {
    expect(
      buildQuickAddTaskDraft(
        {
          title: '   ',
          goalId: null,
          emoji: null,
          colorToken: null,
          sharedWithPartner: false,
        },
        {},
        TODAY,
      ),
    ).toBeNull();

    const longTitle = `  ${'a'.repeat(TASK_TITLE_MAX_LENGTH + 25)}  `;
    const draft = buildQuickAddTaskDraft(
      {
        title: longTitle,
        goalId: null,
        emoji: '🛒',
        colorToken: 'terracotta',
        sharedWithPartner: false,
      },
      {},
      TODAY,
    );

    expect(draft).toEqual({
      title: 'a'.repeat(TASK_TITLE_MAX_LENGTH),
      goal_id: null,
      emoji: '🛒',
      color_token: 'terracotta',
      scheduled_date: TODAY,
      shared_with_partner: false,
    });
  });

  it('locks shared_with_partner and inherits color_token from the selected Goal', () => {
    const sharedGoal = makeGoal({
      id: 'g-shared',
      shared_with_partner: true,
      color_token: 'sage',
    });
    const privateGoal = makeGoal({
      id: 'g-private',
      shared_with_partner: false,
      color_token: 'lavender',
    });
    const goalsById = { [sharedGoal.id]: sharedGoal, [privateGoal.id]: privateGoal };

    const metaShared = resolveQuickAddMeta(
      { goalId: sharedGoal.id, colorToken: null, sharedWithPartner: false },
      goalsById,
    );
    expect(metaShared).toMatchObject({
      effectiveShared: true,
      sharingLockedByGoal: true,
      effectiveColor: 'sage',
    });

    const metaPrivate = resolveQuickAddMeta(
      { goalId: privateGoal.id, colorToken: null, sharedWithPartner: true },
      goalsById,
    );
    expect(metaPrivate).toMatchObject({
      effectiveShared: false,
      sharingLockedByGoal: true,
      effectiveColor: 'lavender',
    });

    const draft = buildQuickAddTaskDraft(
      {
        title: 'Book train tickets',
        goalId: sharedGoal.id,
        emoji: null,
        colorToken: null,
        sharedWithPartner: false,
      },
      goalsById,
      TODAY,
    );
    expect(draft).toEqual({
      title: 'Book train tickets',
      goal_id: 'g-shared',
      emoji: null,
      color_token: 'sage',
      scheduled_date: TODAY,
      shared_with_partner: true,
    });
  });

  it('renders QuickTasksSheet SSR markup with cozy empty states, TODAY header, and footer link', () => {
    const freshHtml = renderToStaticMarkup(createElement(QuickTasksSheet, { localToday: TODAY }));
    expect(freshHtml).toContain('placeholder="Add a task for today..."');
    expect(freshHtml).toContain('A calm slate for today. Add 1–3 small wins above.');
    expect(freshHtml).toContain('Open Goals &amp; Tasks →');
    expect(freshHtml).toContain('aria-live="polite"');

    const doneTask = makeTask({
      id: 'done-today',
      title: 'Morning stretch',
      scheduled_date: TODAY,
      is_completed: true,
      completed_at: '2026-06-15T09:00:00.000Z',
    });
    useTasksStore.setState({ tasksById: { [doneTask.id]: doneTask }, ownerId: OWNER });

    const allClearHtml = renderToStaticMarkup(
      createElement(QuickTasksSheet, { localToday: TODAY }),
    );
    expect(allClearHtml).toContain('All clear for today ✨ Enjoy your planet together.');
    expect(allClearHtml).toContain('Completed today (1)');
  });
});

describe('T keyboard shortcut guard (isTypingTarget / shouldHandleTasksShortcut)', () => {
  it('identifies typing targets across inputs, textareas, selects, contenteditable, and nested textboxes', () => {
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget({ tagName: 'DIV' })).toBe(false);
    expect(isTypingTarget({ tagName: 'BUTTON' })).toBe(false);

    expect(isTypingTarget({ tagName: 'INPUT' })).toBe(true);
    expect(isTypingTarget({ tagName: 'textarea' })).toBe(true);
    expect(isTypingTarget({ tagName: 'SELECT' })).toBe(true);
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(
      isTypingTarget({
        tagName: 'DIV',
        getAttribute: (name) => (name === 'contenteditable' ? 'true' : null),
      }),
    ).toBe(true);
    expect(
      isTypingTarget({
        tagName: 'DIV',
        getAttribute: (name) => (name === 'role' ? 'textbox' : null),
      }),
    ).toBe(true);
    expect(
      isTypingTarget({
        tagName: 'SPAN',
        closest: () => ({ tagName: 'INPUT' }),
      }),
    ).toBe(true);
  });

  it('allows unmodified T/t and blocks typing targets, modifiers, repeats, prevented events, and modal blocks', () => {
    expect(shouldHandleTasksShortcut({ key: 't', target: { tagName: 'BODY' } })).toBe(true);
    expect(shouldHandleTasksShortcut({ key: 'T', target: { tagName: 'BUTTON' } })).toBe(true);

    expect(shouldHandleTasksShortcut({ key: 'k', target: { tagName: 'BODY' } })).toBe(false);
    expect(shouldHandleTasksShortcut({ key: 't', ctrlKey: true, target: { tagName: 'BODY' } })).toBe(false);
    expect(shouldHandleTasksShortcut({ key: 't', metaKey: true, target: { tagName: 'BODY' } })).toBe(false);
    expect(shouldHandleTasksShortcut({ key: 't', altKey: true, target: { tagName: 'BODY' } })).toBe(false);
    expect(shouldHandleTasksShortcut({ key: 't', repeat: true, target: { tagName: 'BODY' } })).toBe(false);
    expect(
      shouldHandleTasksShortcut({ key: 't', defaultPrevented: true, target: { tagName: 'BODY' } }),
    ).toBe(false);
    expect(
      shouldHandleTasksShortcut({ key: 't', target: { tagName: 'BODY' } }, { blocked: true }),
    ).toBe(false);
    expect(shouldHandleTasksShortcut({ key: 't', target: { tagName: 'INPUT' } })).toBe(false);
    expect(
      shouldHandleTasksShortcut(
        { key: 't', target: { tagName: 'BODY' } },
        { activeElement: { tagName: 'TEXTAREA' } },
      ),
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 5. Check-off interaction logic & accessible announcements
// ---------------------------------------------------------------------------

describe('check-off interaction logic', () => {
  it('escalates streak pitch, recomputes goal progress, awards coins, and handles uncheck without refarming', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-15T10:00:00.000Z'));

    const goal = await useTasksStore.getState().createGoal({
      title: 'Spring Reset',
      shared_with_partner: true,
      color_token: 'sage',
    });
    expect(goal).not.toBeNull();

    const t1 = await useTasksStore.getState().addTask({
      title: 'Task 1',
      goal_id: goal!.id,
      scheduled_date: TODAY,
    });
    const t2 = await useTasksStore.getState().addTask({
      title: 'Task 2',
      goal_id: goal!.id,
      scheduled_date: TODAY,
    });
    const t3 = await useTasksStore.getState().addTask({
      title: 'Task 3',
      goal_id: goal!.id,
      scheduled_date: TODAY,
    });

    // All linked tasks inherited shared_with_partner & color_token from the goal.
    expect(t1!.shared_with_partner).toBe(true);
    expect(t1!.color_token).toBe('sage');

    // Check off #1 -> 33%, +3 coins, pitch step 0 (1.0).
    const r1 = await useTasksStore.getState().toggleTask(t1!.id, true, TODAY);
    expect(r1?.goal?.progress_pct).toBe(33);
    expect(r1?.rewards.task_coins).toBe(3);
    expect(useTasksStore.getState().lastRewardEvent?.streakPitch).toBe(STREAK_PITCH_LADDER[0]);

    // Check off #2 within 8s -> 67%, +3 coins, pitch step 1 (1.059).
    vi.advanceTimersByTime(1500);
    const r2 = await useTasksStore.getState().toggleTask(t2!.id, true, TODAY);
    expect(r2?.goal?.progress_pct).toBe(67);
    expect(r2?.rewards.task_coins).toBe(3);
    expect(useTasksStore.getState().lastRewardEvent?.streakPitch).toBe(STREAK_PITCH_LADDER[1]);

    // Uncheck #2 -> reopens to 33%, 0 coins; re-check #2 -> 0 task coins (idempotent).
    const uncheck = await useTasksStore.getState().toggleTask(t2!.id, false, TODAY);
    expect(uncheck?.goal?.progress_pct).toBe(33);
    expect(uncheck?.rewards.total_delta).toBe(0);

    vi.advanceTimersByTime(1000);
    const recheck = await useTasksStore.getState().toggleTask(t2!.id, true, TODAY);
    expect(recheck?.goal?.progress_pct).toBe(67);
    expect(recheck?.rewards.task_coins).toBe(0);

    // Check off #3 -> goal hits 100% (+20) AND Today hits All Clear (+10) + task (+3).
    vi.advanceTimersByTime(1000);
    const r3 = await useTasksStore.getState().toggleTask(t3!.id, true, TODAY);
    expect(r3?.goal).toMatchObject({ progress_pct: 100, status: 'done', just_completed: true });
    expect(r3?.rewards).toMatchObject({
      task_coins: 3,
      goal_coins: 20,
      all_clear_coins: 10,
      total_delta: 33,
    });
  });

  it('formats polite screen-reader completion and uncheck announcements', () => {
    expect(
      formatTaskToggleAnnouncement({
        title: 'Pack charger',
        completed: true,
        goalTitle: 'Japan Trip',
        goalProgressPct: 60,
      }),
    ).toBe('Completed Pack charger. Goal Japan Trip at 60 percent.');

    expect(
      formatTaskToggleAnnouncement({
        title: 'Water fern',
        completed: true,
        allClear: true,
      }),
    ).toBe('Completed Water fern. All clear for today.');

    expect(
      formatTaskToggleAnnouncement({
        title: 'Water fern',
        completed: false,
      }),
    ).toBe('Marked Water fern incomplete.');
  });
});
