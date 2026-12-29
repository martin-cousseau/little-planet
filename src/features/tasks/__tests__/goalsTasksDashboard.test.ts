// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LifeModulesDrawer } from '@/features/life/LifeModulesDrawer';
import { useLifeStore } from '@/features/life/lifeStore';
import {
  GOAL_CREATED_COIN_REWARD,
  GOAL_CREATED_TOAST_MESSAGE,
  usePlanetRewardsStore,
} from '@/features/rewards/checkinRewards';
import { byLabel, click, mount } from '@/features/shared/__tests__/dom';
import { mockProxy, SCOPE, type Call } from '@/features/shared/__tests__/server';
import { useFeatureUi } from '@/features/shared/featureUi';
import { audioEngine } from '@/lib/audio/audioEngine';
import type { DailyTask, ProjectGoal } from '@/lib/supabase/client';
import { useWorldStore } from '@/store/worldStore';
import { useTasksStore } from '@/stores/useTasksStore';
import { GoalsTasksDashboard } from '../GoalsTasksDashboard';
import { formatLocalDate } from '../helpers';
import { clampTaskActionsMenuPosition } from '../TaskActionsMenu';

const TODAY = '2026-06-15';
const YESTERDAY = '2026-06-14';
const TOMORROW = '2026-06-16';

async function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function submitForm(el: HTMLElement) {
  const form = el.closest('form');
  if (!form) throw new Error('Element has no parent form');
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

describe('GoalsTasksDashboard (Phase 3 / LIT-116)', () => {
  let view: Awaited<ReturnType<typeof mount>> | null = null;

  beforeEach(() => {
    useWorldStore.getState().resetStore();
    useLifeStore.getState().reset();
    usePlanetRewardsStore.getState().reset();
    useFeatureUi.getState().close();
    useTasksStore.getState().reset();
  });

  afterEach(async () => {
    await view?.unmount();
    view = null;
    audioEngine.dispose();
    useTasksStore.getState().reset();
    useLifeStore.getState().reset();
    usePlanetRewardsStore.getState().reset();
    useWorldStore.getState().resetStore();
    useFeatureUi.getState().close();
    vi.restoreAllMocks();
  });

  it('creates tasks inline inside Goal cards inheriting shared_with_partner and supports 1-tap Today pin', async () => {
    const playSpy = vi.spyOn(audioEngine, 'play').mockReturnValue(null);

    const sharedGoal = await useTasksStore.getState().createGoal({
      title: 'Autumn Trip',
      emoji: '✈️',
      color_token: 'sky',
      shared_with_partner: true,
    });
    const privateGoal = await useTasksStore.getState().createGoal({
      title: 'Surprise Gift',
      emoji: '🎨',
      color_token: 'lavender',
      shared_with_partner: false,
    });
    expect(sharedGoal).not.toBeNull();
    expect(privateGoal).not.toBeNull();
    playSpy.mockClear();

    view = await mount(createElement(GoalsTasksDashboard, { localToday: TODAY }));

    // 1) Open inline + Add task inside shared goal, toggle ☀️ Today, and submit.
    await click(document.querySelector(`[data-testid="goal-add-task-btn-${sharedGoal!.id}"]`));
    await click(document.querySelector(`[data-testid="goal-add-pin-today-${sharedGoal!.id}"]`));
    const sharedInput = byLabel(`Add task to ${sharedGoal!.title}`) as HTMLInputElement;
    expect(sharedInput).not.toBeNull();
    await typeInto(sharedInput, 'Reserve rail seats');
    await submitForm(sharedInput);

    const createdSharedTask = Object.values(useTasksStore.getState().tasksById).find(
      (task) => task.title === 'Reserve rail seats',
    );
    expect(createdSharedTask).toMatchObject({
      goal_id: sharedGoal!.id,
      shared_with_partner: true,
      color_token: 'sky',
      scheduled_date: TODAY,
    });
    expect(playSpy).toHaveBeenCalledWith('tasks.quickAddPop', undefined);

    // Pinned goal task shows in Today's Focus column too.
    expect(
      document.querySelector('[data-testid="dashboard-today-list"]')?.textContent,
    ).toContain('Reserve rail seats');

    // 2) Open inline + Add task inside private goal (unpinned by default).
    await click(document.querySelector(`[data-testid="goal-add-task-btn-${privateGoal!.id}"]`));
    const privateInput = byLabel(`Add task to ${privateGoal!.title}`) as HTMLInputElement;
    await typeInto(privateInput, 'Wrap ribbon');
    await submitForm(privateInput);

    const createdPrivateTask = Object.values(useTasksStore.getState().tasksById).find(
      (task) => task.title === 'Wrap ribbon',
    );
    expect(createdPrivateTask).toMatchObject({
      goal_id: privateGoal!.id,
      shared_with_partner: false,
      color_token: 'lavender',
      scheduled_date: null,
    });

    // Unpinned goal task is NOT in Today's Focus until pinned with 1-tap ☀️ toggle.
    expect(
      document.querySelector('[data-testid="dashboard-today-list"]')?.textContent,
    ).not.toContain('Wrap ribbon');

    const pinBtn = document.querySelector<HTMLButtonElement>(
      `[data-testid="pin-today-${createdPrivateTask!.id}"]`,
    );
    expect(pinBtn?.getAttribute('aria-pressed')).toBe('false');
    await click(pinBtn);
    expect(useTasksStore.getState().tasksById[createdPrivateTask!.id]!.scheduled_date).toBe(TODAY);
    expect(
      document.querySelector('[data-testid="dashboard-today-list"]')?.textContent,
    ).toContain('Wrap ribbon');

    // Tapping ☀️ again unpins it back to null.
    await click(
      document.querySelector(`[data-testid="pin-today-${createdPrivateTask!.id}"]`),
    );
    expect(useTasksStore.getState().tasksById[createdPrivateTask!.id]!.scheduled_date).toBeNull();
  });

  it('attaches existing standalone tasks in 1 tap (recomputing progress + tick SFX) and detaches cleanly', async () => {
    const playSpy = vi.spyOn(audioEngine, 'play').mockReturnValue(null);

    const goal = await useTasksStore.getState().createGoal({
      title: 'Home Refresh',
      emoji: '🏡',
      color_token: 'sage',
      shared_with_partner: true,
    });
    const standaloneA = await useTasksStore.getState().addTask({
      title: 'Order bookshelves',
      scheduled_date: TODAY,
      shared_with_partner: false,
    });
    const standaloneB = await useTasksStore.getState().addTask({
      title: 'Pick paint samples',
      scheduled_date: TODAY,
      shared_with_partner: false,
    });
    // Mark standaloneB completed before attaching so attaching jumps progress to 50%!
    await useTasksStore.getState().toggleTask(standaloneB!.id, true, TODAY);
    playSpy.mockClear();

    view = await mount(createElement(GoalsTasksDashboard, { localToday: TODAY }));

    const attachBtn = document.querySelector(`[data-testid="goal-attach-btn-${goal!.id}"]`);
    expect(attachBtn?.textContent).toContain('Attach existing (2)');
    await click(attachBtn as HTMLElement);
    expect(document.querySelector(`[data-testid="goal-attach-picker-${goal!.id}"]`)).not.toBeNull();

    // 1-tap attach incomplete standaloneA -> 0/1 task · 0% + plays goalProgressTick + inherits sharing.
    await click(
      document.querySelector(`[data-testid="attach-candidate-${goal!.id}-${standaloneA!.id}"]`),
    );
    expect(useTasksStore.getState().tasksById[standaloneA!.id]).toMatchObject({
      goal_id: goal!.id,
      shared_with_partner: true,
    });
    expect(
      document.querySelector(`[data-testid="goal-progress-label-${goal!.id}"]`)?.textContent,
    ).toBe('0/1 task · 0%');
    expect(playSpy).toHaveBeenCalledWith('tasks.goalProgressTick', { progressPct: 0 });

    // 1-tap attach completed standaloneB -> 1/2 tasks · 50% + plays goalProgressTick(50).
    playSpy.mockClear();
    await click(
      document.querySelector(`[data-testid="attach-candidate-${goal!.id}-${standaloneB!.id}"]`),
    );
    expect(
      document.querySelector(`[data-testid="goal-progress-label-${goal!.id}"]`)?.textContent,
    ).toBe('1/2 tasks · 50%');
    expect(playSpy).toHaveBeenCalledWith('tasks.goalProgressTick', { progressPct: 50 });
    // No standalone tasks left -> attach button hides cleanly.
    expect(document.querySelector(`[data-testid="goal-attach-btn-${goal!.id}"]`)).toBeNull();

    // Detach standaloneA -> task returns to standalone with scheduled_date, goal jumps to 1/1 · 100%!
    await click(document.querySelector(`[data-testid="detach-task-${standaloneA!.id}"]`));
    expect(useTasksStore.getState().tasksById[standaloneA!.id]!.goal_id).toBeNull();
    expect(useTasksStore.getState().tasksById[standaloneA!.id]!.scheduled_date).toBe(TODAY);
    expect(
      document.querySelector(`[data-testid="goal-progress-label-${goal!.id}"]`)?.textContent,
    ).toBe('1/1 task · 100%');
    expect(document.querySelector(`[data-testid="goal-attach-btn-${goal!.id}"]`)).not.toBeNull();
  });

  it('auto-progresses goal bar on task check/uncheck and shows manual 0/25/50/75/Done ONLY when 0 tasks are linked', async () => {
    const playSpy = vi.spyOn(audioEngine, 'play').mockReturnValue(null);

    const goal = await useTasksStore.getState().createGoal({
      title: 'Read 12 Books',
      emoji: '📚',
      color_token: 'amber',
      shared_with_partner: false,
    });
    playSpy.mockClear();

    view = await mount(createElement(GoalsTasksDashboard, { localToday: TODAY }));

    // 0 linked tasks -> manual quick-steps visible.
    const manualSteps = document.querySelector(`[data-testid="goal-manual-steps-${goal!.id}"]`);
    expect(manualSteps).not.toBeNull();
    expect(manualSteps!.textContent).toContain('0%');
    expect(manualSteps!.textContent).toContain('25%');
    expect(manualSteps!.textContent).toContain('50%');
    expect(manualSteps!.textContent).toContain('75%');
    expect(manualSteps!.textContent).toContain('Done');

    // Tap 50% manual step -> updates bar & plays goalProgressTick.
    await click(document.querySelector(`[data-testid="goal-manual-step-${goal!.id}-50"]`));
    expect(useTasksStore.getState().goalsById[goal!.id]!.progress_pct).toBe(50);
    expect(
      document.querySelector(`[data-testid="goal-progress-label-${goal!.id}"]`)?.textContent,
    ).toBe('50% · Manual');
    expect(playSpy).toHaveBeenCalledWith('tasks.goalProgressTick', { progressPct: 50 });

    // Tap Done manual step -> 100% done & plays goalCompleteFanfare.
    playSpy.mockClear();
    await click(document.querySelector(`[data-testid="goal-manual-step-${goal!.id}-100"]`));
    expect(useTasksStore.getState().goalsById[goal!.id]).toMatchObject({
      progress_pct: 100,
      status: 'done',
    });
    expect(playSpy).toHaveBeenCalledWith('tasks.goalCompleteFanfare', undefined);

    // Link 3 tasks -> manual quick-steps disappear and progress switches strictly to task-driven auto mode.
    const t1 = await useTasksStore.getState().addTask({ title: 'Book 1', goal_id: goal!.id });
    const t2 = await useTasksStore.getState().addTask({ title: 'Book 2', goal_id: goal!.id });
    const t3 = await useTasksStore.getState().addTask({ title: 'Book 3', goal_id: goal!.id });

    await act(async () => {});
    expect(document.querySelector(`[data-testid="goal-manual-steps-${goal!.id}"]`)).toBeNull();
    expect(
      document.querySelector(`[data-testid="goal-card-${goal!.id}"]`)?.getAttribute('data-goal-mode'),
    ).toBe('auto');
    expect(
      document.querySelector(`[data-testid="goal-progress-label-${goal!.id}"]`)?.textContent,
    ).toBe('0/3 tasks · 0%');

    // Check off task #1 -> 33% + micro-float + goalProgressTick.
    playSpy.mockClear();
    await click(byLabel('Mark Book 1 complete'));
    expect(
      document.querySelector(`[data-testid="goal-progress-label-${goal!.id}"]`)?.textContent,
    ).toBe('1/3 tasks · 33%');
    expect(
      document.querySelector(`[data-testid="goal-progress-fill-${goal!.id}"]`)?.getAttribute('style'),
    ).toContain('width: 33%');
    expect(playSpy).toHaveBeenCalledWith('tasks.checkChime', expect.any(Object));
    expect(playSpy).toHaveBeenCalledWith(
      'tasks.goalProgressTick',
      expect.objectContaining({ progressPct: 33 }),
    );

    // Check off #2 & #3 -> 100% auto-complete + goalCompleteFanfare + +20 goal reward!
    await click(byLabel('Mark Book 2 complete'));
    playSpy.mockClear();
    await click(byLabel('Mark Book 3 complete'));
    expect(
      document.querySelector(`[data-testid="goal-progress-label-${goal!.id}"]`)?.textContent,
    ).toBe('3/3 tasks · 100%');
    expect(useTasksStore.getState().goalsById[goal!.id]!.status).toBe('done');
    expect(playSpy).toHaveBeenCalledWith('tasks.goalCompleteFanfare', undefined);
    expect(useTasksStore.getState().tasksById[t1!.id]!.is_completed).toBe(true);
    expect(useTasksStore.getState().tasksById[t2!.id]!.is_completed).toBe(true);
    expect(useTasksStore.getState().tasksById[t3!.id]!.is_completed).toBe(true);

    // Expand completed tasks inside goal card & uncheck Book 3 -> reopens to 67% & plays uncheckTick!
    playSpy.mockClear();
    await click(document.querySelector(`[data-testid="goal-completed-toggle-${goal!.id}"]`));
    await click(byLabel('Mark Book 3 incomplete'));
    expect(
      document.querySelector(`[data-testid="goal-progress-label-${goal!.id}"]`)?.textContent,
    ).toBe('2/3 tasks · 67%');
    expect(useTasksStore.getState().goalsById[goal!.id]!.status).toBe('active');
    expect(playSpy).toHaveBeenCalledWith('tasks.uncheckTick', undefined);
  });

  it('renders dynamic shared task attribution chips (you vs partner) and carryover dismiss actions', async () => {
    useWorldStore.getState().setPartnerNickname('Sky');

    const goal: ProjectGoal = {
      id: 'g-shared',
      space_id: 'space-1',
      user_id: 'user-self',
      title: 'Weekend Picnic',
      category: 'fun',
      status: 'active',
      progress_pct: 67,
      target_date: '2026-06-20',
      shared_with_partner: true,
      emoji: '❤️',
      color_token: 'rose',
      completed_at: null,
      completed_by: null,
      created_at: '2026-06-10T08:00:00Z',
      updated_at: '2026-06-15T08:00:00Z',
    };
    const selfDone: DailyTask = {
      id: 't-self',
      space_id: 'space-1',
      user_id: 'user-self',
      goal_id: 'g-shared',
      title: 'Pack blanket',
      emoji: null,
      color_token: 'rose',
      scheduled_date: null,
      is_completed: true,
      completed_at: '2026-06-15T09:00:00Z',
      completed_by: 'user-self',
      shared_with_partner: true,
      sort_order: 0,
      created_at: '2026-06-15T08:00:00Z',
      updated_at: '2026-06-15T09:00:00Z',
    };
    const partnerDone: DailyTask = {
      id: 't-partner',
      space_id: 'space-1',
      user_id: 'user-partner',
      goal_id: 'g-shared',
      title: 'Bring strawberries',
      emoji: null,
      color_token: 'rose',
      scheduled_date: null,
      is_completed: true,
      completed_at: '2026-06-15T09:15:00Z',
      completed_by: 'user-partner',
      shared_with_partner: true,
      sort_order: 1,
      created_at: '2026-06-15T08:00:00Z',
      updated_at: '2026-06-15T09:15:00Z',
    };
    const carriedGoalTask: DailyTask = {
      id: 't-carry-goal',
      space_id: 'space-1',
      user_id: 'user-self',
      goal_id: 'g-shared',
      title: 'Charge speaker',
      emoji: null,
      color_token: 'rose',
      scheduled_date: YESTERDAY,
      is_completed: false,
      completed_at: null,
      completed_by: null,
      shared_with_partner: true,
      sort_order: 2,
      created_at: '2026-06-14T08:00:00Z',
      updated_at: '2026-06-14T08:00:00Z',
    };
    const carriedStandalone: DailyTask = {
      id: 't-carry-solo',
      space_id: 'space-1',
      user_id: 'user-self',
      goal_id: null,
      title: 'Water balcony herbs',
      emoji: '🌱',
      color_token: 'sage',
      scheduled_date: YESTERDAY,
      is_completed: false,
      completed_at: null,
      completed_by: null,
      shared_with_partner: false,
      sort_order: 3,
      created_at: '2026-06-14T08:00:00Z',
      updated_at: '2026-06-14T08:00:00Z',
    };

    useTasksStore.setState({
      ownerId: 'user-self',
      spaceId: 'space-1',
      userId: 'user-self',
      status: 'ready',
      goalsById: { [goal.id]: goal },
      tasksById: {
        [selfDone.id]: selfDone,
        [partnerDone.id]: partnerDone,
        [carriedGoalTask.id]: carriedGoalTask,
        [carriedStandalone.id]: carriedStandalone,
      },
    });

    view = await mount(createElement(GoalsTasksDashboard, { localToday: TODAY }));

    // Summary attribution chips appear on the collapsed completed accordion.
    const summaryAttr = document.querySelector('[data-testid="goal-completed-attribution-g-shared"]');
    expect(summaryAttr?.textContent).toContain('You');
    expect(summaryAttr?.textContent).toContain('Sky');

    // Expanding completed tasks shows per-row attribution chips for self vs partner.
    await click(document.querySelector('[data-testid="goal-completed-toggle-g-shared"]'));
    const selfChip = document.querySelector('[data-testid="task-attribution-t-self"]');
    const partnerChip = document.querySelector('[data-testid="task-attribution-t-partner"]');
    expect(selfChip?.getAttribute('data-completed-by')).toBe('self');
    expect(selfChip?.textContent).toContain('You');
    expect(partnerChip?.getAttribute('data-completed-by')).toBe('partner');
    expect(partnerChip?.textContent).toContain('S');
    expect(partnerChip?.textContent).toContain('Sky');

    // Carried-over standalone task can be moved to tomorrow; carried-over goal task can be unpinned.
    expect(document.querySelector('[data-testid="task-carryover-t-carry-solo"]')?.textContent).toContain(
      'Carried over',
    );
    await click(document.querySelector('[data-testid="dismiss-carryover-t-carry-solo"]'));
    expect(useTasksStore.getState().tasksById['t-carry-solo']!.scheduled_date).toBe(TOMORROW);

    await click(document.querySelector('[data-testid="dismiss-carryover-t-carry-goal"]'));
    expect(useTasksStore.getState().tasksById['t-carry-goal']!.scheduled_date).toBeNull();
  });

  it('supports mobile [Today | Goals] segmented switcher, desktop 2-column layout, summary strip, and wide drawer', async () => {
    const today = formatLocalDate();
    await useTasksStore.getState().createGoal({
      title: 'Shared Goal',
      shared_with_partner: true,
    });
    await useTasksStore.getState().createGoal({
      title: 'Solo Goal',
      shared_with_partner: false,
    });
    const t1 = await useTasksStore.getState().addTask({ title: 'Morning stretch', scheduled_date: today });

    useFeatureUi.getState().open('life', 'goals');
    view = await mount(createElement(LifeModulesDrawer, { onClose: vi.fn() }));

    // LifeModulesDrawer upgraded tab label/title to Goals & Tasks & widens GlassDrawer on desktop.
    expect(document.querySelector('h2')?.textContent).toBe('Goals & Tasks');
    const drawer = document.querySelector('[role="dialog"]');
    expect(drawer?.getAttribute('data-drawer-width')).toBe('wide');
    expect(drawer?.className).toContain('sm:w-[min(920px');

    // Top Summary Strip shows Today: 0 / 1, 1 Shared · 1 Personal, and +10 today (2 x +5 new goals).
    expect(document.querySelector('[data-testid="summary-today-label"]')?.textContent).toBe(
      'Today: 0 / 1',
    );
    expect(document.querySelector('[data-testid="summary-goals-count"]')?.textContent).toBe(
      '1 Shared · 1 Personal',
    );
    const coinsPill = document.querySelector('[data-testid="summary-coins-pill"]');
    expect(coinsPill?.textContent).toContain('+10 today');
    expect(coinsPill?.getAttribute('title')).toContain('New Goals +10');

    // Desktop 2-column grid layout classes & mobile segmented switcher present.
    const columns = document.querySelector('[data-testid="dashboard-columns"]');
    expect(columns?.className).toContain('sm:grid-cols-[minmax(0,42%)_minmax(0,58%)]');

    const switcher = document.querySelector('[data-testid="mobile-segment-switcher"]');
    expect(switcher?.className).toContain('sm:hidden');

    const todayCol = document.querySelector('[data-testid="dashboard-today-column"]');
    const goalsCol = document.querySelector('[data-testid="dashboard-goals-column"]');
    expect(todayCol?.getAttribute('data-mobile-active')).toBe('true');
    expect(goalsCol?.getAttribute('data-mobile-active')).toBe('false');
    expect(goalsCol?.className).toContain('hidden');
    expect(goalsCol?.className).toContain('sm:block');

    // Switch mobile segment to Goals -> Goals active, Today hidden on mobile (still sm:block on desktop).
    await click(document.querySelector('[data-testid="segment-tab-goals"]'));
    expect(todayCol?.getAttribute('data-mobile-active')).toBe('false');
    expect(goalsCol?.getAttribute('data-mobile-active')).toBe('true');
    expect(todayCol?.className).toContain('hidden');
    expect(todayCol?.className).toContain('sm:block');

    // Switch back to Today and complete the only task -> Summary Strip transitions to "All clear ✨".
    await click(document.querySelector('[data-testid="segment-tab-today"]'));
    await click(byLabel(`Mark ${t1!.title} complete`));
    expect(document.querySelector('[data-testid="summary-today-label"]')?.textContent).toBe(
      'All clear ✨',
    );
    expect(document.querySelector('[data-testid="summary-coins-pill"]')?.textContent).toContain(
      '+13 today',
    );
  });

  it('awards LIT-106 +5 Sunlit Coins when creating a goal through GoalComposer, and not on edits', async () => {
    const playSpy = vi.spyOn(audioEngine, 'play').mockReturnValue(null);
    const today = formatLocalDate();

    view = await mount(createElement(GoalsTasksDashboard, { localToday: today }));

    // Open inline Goal Composer.
    await click(document.querySelector('[data-testid="new-goal-button"]'));
    expect(document.querySelector('[data-testid="goal-composer"]')).not.toBeNull();

    const titleInput = byLabel('Goal title') as HTMLInputElement;
    await typeInto(titleInput, 'Launch ceramic workshop');
    await click(byLabel('Goal emoji 🎨'));
    await click(byLabel('Warm Clay'));

    await click(document.querySelector('[data-testid="goal-composer-submit"]'));

    // Goal saved with chosen emoji & terracotta color token + +5 Sunlit Coin reward & cascade SFX!
    const createdGoals = Object.values(useTasksStore.getState().goalsById);
    expect(createdGoals).toHaveLength(1);
    expect(createdGoals[0]).toMatchObject({
      title: 'Launch ceramic workshop',
      emoji: '🎨',
      color_token: 'terracotta',
      shared_with_partner: true,
    });
    expect(usePlanetRewardsStore.getState()).toMatchObject({
      balance: GOAL_CREATED_COIN_REWARD,
      toast: {
        message: GOAL_CREATED_TOAST_MESSAGE,
        amount: GOAL_CREATED_COIN_REWARD,
        balance: GOAL_CREATED_COIN_REWARD,
      },
    });
    expect(playSpy).toHaveBeenCalledWith('reward.coinCascade', { coins: GOAL_CREATED_COIN_REWARD });
    expect(document.querySelector('[data-testid="summary-coins-pill"]')?.textContent).toContain(
      '+5 today',
    );

    // Editing the goal does NOT award duplicate +5 coins.
    usePlanetRewardsStore.getState().dismissToast();
    playSpy.mockClear();
    await click(byLabel('Edit Launch ceramic workshop'));
    const editTitle = byLabel('Goal title') as HTMLInputElement;
    await typeInto(editTitle, 'Launch ceramic studio');
    await click(document.querySelector('[data-testid="goal-composer-submit"]'));

    expect(useTasksStore.getState().goalsById[createdGoals[0]!.id]!.title).toBe(
      'Launch ceramic studio',
    );
    expect(usePlanetRewardsStore.getState().balance).toBe(GOAL_CREATED_COIN_REWARD);
    expect(usePlanetRewardsStore.getState().toast).toBeNull();
    expect(playSpy).not.toHaveBeenCalledWith('reward.coinCascade', expect.anything());
  });

  it('maintains mobile tap targets, wrapped trays, reduced-motion classes, and keyboard Escape focus restoration', async () => {
    const goal = await useTasksStore.getState().createGoal({
      title: 'Garden Balcony',
      shared_with_partner: true,
      color_token: 'sage',
      emoji: '🌱',
    });
    await useTasksStore.getState().addTask({
      title: 'Buy basil seeds',
      goal_id: goal!.id,
      scheduled_date: TODAY,
    });
    await useTasksStore.getState().addTask({
      title: 'Wipe patio table',
      goal_id: null,
      scheduled_date: TODAY,
    });

    const onCloseDrawer = vi.fn();
    useFeatureUi.getState().open('life', 'goals');
    view = await mount(createElement(LifeModulesDrawer, { onClose: onCloseDrawer }));

    // 1. Progress ring and goal progress fill include motion-reduce:transition-none.
    expect(document.querySelector('.lp-tasks-progress-ring')?.getAttribute('class')).toContain(
      'motion-reduce:transition-none',
    );
    expect(
      document.querySelector(`[data-testid="goal-progress-fill-${goal!.id}"]`)?.className,
    ).toContain('motion-reduce:transition-none');

    // 2. Clickable goal pill inside Today task row has accessible label, unclipped 44px touch area (28px + 2x8px), and inner truncation.
    const goalPillBtn = byLabel('View goal Garden Balcony');
    expect(goalPillBtn).not.toBeNull();
    expect(goalPillBtn!.className.split(/\s+/)).not.toContain('truncate');
    expect(goalPillBtn!.className).toContain('min-h-7');
    expect(goalPillBtn!.className).toContain('after:-inset-y-2');
    const goalPillLabel = [...goalPillBtn!.querySelectorAll('span')].find(
      (el) => el.textContent === 'Garden Balcony',
    );
    expect(goalPillLabel?.className).toContain('min-w-0');
    expect(goalPillLabel?.className).toContain('truncate');

    // 3. Dashboard quick-add color tray wraps on narrow mobile widths, and Escape closes the tray without closing GlassDrawer.
    await click(document.querySelector('[data-testid="dashboard-quick-color-pill"]'));
    const colorGroup = document.querySelector('[aria-label="Task color tokens"]')!;
    expect(colorGroup.className).toContain('flex-wrap');
    const firstColorSwatch = colorGroup.querySelector('button')!;
    expect(firstColorSwatch.className).toContain('h-11');
    expect(firstColorSwatch.className).toContain('motion-reduce:active:scale-100');

    await act(async () => {
      colorGroup.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.querySelector('[aria-label="Task color tokens"]')).toBeNull();
    expect(onCloseDrawer).not.toHaveBeenCalled();

    // 4. GoalCard inline + Add task Escape restores focus to the + Add task trigger button.
    await click(document.querySelector(`[data-testid="goal-add-task-btn-${goal!.id}"]`));
    const inlineInput = byLabel(`Add task to ${goal!.title}`)!;
    expect(document.activeElement).toBe(inlineInput);
    await act(async () => {
      inlineInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.activeElement).toBe(
      document.querySelector(`[data-testid="goal-add-task-btn-${goal!.id}"]`),
    );

    // 5. GoalCard Attach picker Done button meets >=44px mobile tap target and restores focus on close.
    await click(document.querySelector(`[data-testid="goal-attach-btn-${goal!.id}"]`));
    const doneBtn = byLabel('Close attach picker')!;
    expect(doneBtn.className).toContain('min-h-11');
    await click(doneBtn);
    expect(document.activeElement).toBe(
      document.querySelector(`[data-testid="goal-attach-btn-${goal!.id}"]`),
    );
  });

  it('clears an existing goal target_date via the Clear button, persists explicit null, and stays cleared across realtime and reload', async () => {
    let persistedGoal: ProjectGoal = {
      id: 'goal-date-clear',
      space_id: SCOPE.spaceId,
      user_id: SCOPE.userId,
      title: 'Plan autumn hike',
      category: 'outdoors',
      status: 'active',
      progress_pct: 25,
      target_date: '2026-07-15',
      shared_with_partner: true,
      emoji: '🎯',
      color_token: 'sage',
      completed_at: null,
      completed_by: null,
      created_at: '2026-06-01T08:00:00Z',
      updated_at: '2026-06-15T08:00:00Z',
    };

    const calls = mockProxy((call: Call) => {
      if (call.table === 'daily_tasks' && call.method === 'select') return [];
      if (call.table === 'project_goals' && call.method === 'select') return [persistedGoal];
      if (call.table === 'project_goals' && call.method === 'update') {
        persistedGoal = {
          ...persistedGoal,
          ...(call.values as Partial<ProjectGoal>),
          updated_at: '2026-06-15T12:00:00Z',
        };
        return [persistedGoal];
      }
      return undefined;
    });

    await useTasksStore.getState().hydrate(SCOPE);
    view = await mount(createElement(GoalsTasksDashboard, { localToday: TODAY }));

    // Existing target date renders on the GoalCard.
    expect(
      document.querySelector(`[data-testid="goal-target-date-${persistedGoal.id}"]`),
    ).not.toBeNull();

    // Open Edit composer.
    await click(byLabel(`Edit ${persistedGoal.title}`));
    const dateInput = byLabel('Target date') as HTMLInputElement;
    expect(dateInput).not.toBeNull();
    expect(dateInput.value).toBe('2026-07-15');
    // Clearing defaultValue ensures iOS Safari's native "Reset" resets to "" rather than the saved date.
    expect(dateInput.defaultValue).toBe('');

    // Explicit mobile-friendly Clear button (>=44px, type="button", not wrapped inside a <label>).
    const clearBtn = document.querySelector<HTMLButtonElement>(
      '[data-testid="goal-target-date-clear"]',
    );
    expect(clearBtn).not.toBeNull();
    expect(clearBtn!.type).toBe('button');
    expect(clearBtn!.getAttribute('aria-label')).toBe('Clear target date');
    expect(clearBtn!.className).toContain('min-h-11');
    expect(clearBtn!.closest('label')).toBeNull();

    // Tapping Clear resets the draft to null without submitting the form.
    await click(clearBtn);
    expect(document.querySelector('[data-testid="goal-composer"]')).not.toBeNull();
    expect(dateInput.value).toBe('');
    expect(dateInput.defaultValue).toBe('');
    expect(document.querySelector('[data-testid="goal-target-date-clear"]')).toBeNull();
    expect(calls.filter((call) => call.method === 'update')).toHaveLength(0);

    // Submitting sends explicit target_date: null and updates optimistic state + card immediately.
    await click(document.querySelector('[data-testid="goal-composer-submit"]'));
    expect(document.querySelector('[data-testid="goal-composer"]')).toBeNull();
    expect(useTasksStore.getState().goalsById[persistedGoal.id]!.target_date).toBeNull();
    expect(
      document.querySelector(`[data-testid="goal-target-date-${persistedGoal.id}"]`),
    ).toBeNull();

    const updateCalls = calls.filter(
      (call) => call.table === 'project_goals' && call.method === 'update',
    );
    expect(updateCalls).toHaveLength(1);
    expect(Object.prototype.hasOwnProperty.call(updateCalls[0]!.values, 'target_date')).toBe(true);
    expect(updateCalls[0]!.values!.target_date).toBeNull();
    expect(persistedGoal.target_date).toBeNull();

    // Realtime UPDATE echo keeps target_date null.
    await act(async () => {
      useTasksStore.getState().applyGoalRealtimeEvent('UPDATE', persistedGoal, SCOPE.userId);
    });
    expect(useTasksStore.getState().goalsById[persistedGoal.id]!.target_date).toBeNull();

    // Full reload from Supabase keeps target_date null and hides date badge.
    await act(async () => {
      useTasksStore.getState().reset();
      await useTasksStore.getState().hydrate(SCOPE);
    });
    expect(useTasksStore.getState().goalsById[persistedGoal.id]!.target_date).toBeNull();
    expect(
      document.querySelector(`[data-testid="goal-target-date-${persistedGoal.id}"]`),
    ).toBeNull();
    vi.unstubAllGlobals();
  });

  it('clears a goal target_date when native date input fires an empty input/change event', async () => {
    let persistedGoal: ProjectGoal = {
      id: 'goal-native-reset',
      space_id: SCOPE.spaceId,
      user_id: SCOPE.userId,
      title: 'Finish painting',
      category: 'home',
      status: 'active',
      progress_pct: 0,
      target_date: '2026-08-20',
      shared_with_partner: false,
      emoji: '🎨',
      color_token: 'amber',
      completed_at: null,
      completed_by: null,
      created_at: '2026-06-01T08:00:00Z',
      updated_at: '2026-06-15T08:00:00Z',
    };

    const calls = mockProxy((call: Call) => {
      if (call.table === 'daily_tasks' && call.method === 'select') return [];
      if (call.table === 'project_goals' && call.method === 'select') return [persistedGoal];
      if (call.table === 'project_goals' && call.method === 'update') {
        persistedGoal = { ...persistedGoal, ...(call.values as Partial<ProjectGoal>) };
        return [persistedGoal];
      }
      return undefined;
    });

    await useTasksStore.getState().hydrate(SCOPE);
    view = await mount(createElement(GoalsTasksDashboard, { localToday: TODAY }));

    await click(byLabel(`Edit ${persistedGoal.title}`));
    const dateInput = byLabel('Target date') as HTMLInputElement;
    expect(dateInput.value).toBe('2026-08-20');
    expect(dateInput.defaultValue).toBe('');

    // Simulate native browser date picker clearing input to "".
    await typeInto(dateInput, '');
    expect(document.querySelector('[data-testid="goal-target-date-clear"]')).toBeNull();

    await click(document.querySelector('[data-testid="goal-composer-submit"]'));
    expect(useTasksStore.getState().goalsById[persistedGoal.id]!.target_date).toBeNull();

    const updateCalls = calls.filter(
      (call) => call.table === 'project_goals' && call.method === 'update',
    );
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0]!.values!.target_date).toBeNull();
    vi.unstubAllGlobals();
  });

  it('supports mobile goal-task overflow menu (portal, Pin/Unpin, Detach, Escape without closing drawer, outside dismissal, keyboard nav, focus restore)', async () => {
    const goal = await useTasksStore.getState().createGoal({
      title: 'Weekend Studio Tidy',
      emoji: '🏡',
      color_token: 'sage',
      shared_with_partner: true,
    });
    const task = await useTasksStore.getState().addTask({
      title: 'Sort watercolor brushes and rinse jars thoroughly',
      goal_id: goal!.id,
      scheduled_date: null,
    });

    const onCloseDrawer = vi.fn();
    useFeatureUi.getState().open('life', 'goals');
    view = await mount(createElement(LifeModulesDrawer, { onClose: onCloseDrawer }));

    const drawer = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const goalCard = document.querySelector<HTMLElement>(`[data-testid="goal-card-${goal!.id}"]`)!;
    const trigger = document.querySelector<HTMLButtonElement>(
      `[data-testid="task-actions-menu-btn-${task!.id}"]`,
    )!;
    expect(trigger).not.toBeNull();
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector(`[data-testid="task-pinned-badge-${task!.id}"]`)).toBeNull();

    // Open menu via click -> portaled directly to document.body (outside GoalCard overflow-hidden & GlassDrawer).
    await click(trigger);
    const menu = document.querySelector<HTMLElement>(`[data-testid="task-actions-menu-${task!.id}"]`);
    expect(menu).not.toBeNull();
    expect(menu!.parentElement).toBe(document.body);
    expect(goalCard.contains(menu)).toBe(false);
    expect(drawer.contains(menu)).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    const pinMenuItem = document.querySelector<HTMLButtonElement>(
      `[data-testid="task-menu-pin-today-${task!.id}"]`,
    )!;
    const detachMenuItem = document.querySelector<HTMLButtonElement>(
      `[data-testid="task-menu-detach-${task!.id}"]`,
    )!;
    expect(pinMenuItem.textContent).toContain('Pin to Today');
    expect(detachMenuItem.textContent).toContain('Detach from goal');
    expect(pinMenuItem.className).toContain('min-h-11');
    expect(detachMenuItem.className).toContain('min-h-11');
    // Opening focuses first menuitem.
    expect(document.activeElement).toBe(pinMenuItem);

    // ArrowDown / ArrowUp / Home / End navigate between menuitems cleanly.
    await act(async () => {
      pinMenuItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(document.activeElement).toBe(detachMenuItem);
    await act(async () => {
      detachMenuItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    expect(document.activeElement).toBe(pinMenuItem);
    await act(async () => {
      pinMenuItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    });
    expect(document.activeElement).toBe(detachMenuItem);
    await act(async () => {
      detachMenuItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    expect(document.activeElement).toBe(pinMenuItem);

    // Escape closes the overflow menu, restores focus to trigger, and does NOT close GlassDrawer.
    await act(async () => {
      pinMenuItem.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(document.querySelector(`[data-testid="task-actions-menu-${task!.id}"]`)).toBeNull();
    expect(onCloseDrawer).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);

    // Opening with ArrowUp focuses last item; outside backdrop click closes & restores focus.
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });
    expect(document.activeElement).toBe(
      document.querySelector(`[data-testid="task-menu-detach-${task!.id}"]`),
    );
    await click(document.querySelector(`[data-testid="task-actions-backdrop-${task!.id}"]`));
    expect(document.querySelector(`[data-testid="task-actions-menu-${task!.id}"]`)).toBeNull();
    expect(document.activeElement).toBe(trigger);

    // Outside pointerdown on document.body also dismisses the menu cleanly.
    await click(trigger);
    expect(document.querySelector(`[data-testid="task-actions-menu-${task!.id}"]`)).not.toBeNull();
    await act(async () => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(document.querySelector(`[data-testid="task-actions-menu-${task!.id}"]`)).toBeNull();

    // Selecting "Pin to Today" pins the task, reveals mobile Today badge, and restores focus.
    await click(trigger);
    await click(document.querySelector(`[data-testid="task-menu-pin-today-${task!.id}"]`));
    expect(useTasksStore.getState().tasksById[task!.id]!.scheduled_date).toBe(formatLocalDate());
    expect(document.querySelector(`[data-testid="task-pinned-badge-${task!.id}"]`)?.textContent).toContain(
      'Today',
    );
    expect(document.activeElement).toBe(trigger);

    // Reopening shows "Unpin from Today"; selecting "Detach from goal" detaches the task.
    await click(trigger);
    expect(
      document.querySelector(`[data-testid="task-menu-pin-today-${task!.id}"]`)?.textContent,
    ).toContain('Unpin from Today');
    await click(document.querySelector(`[data-testid="task-menu-detach-${task!.id}"]`));
    expect(useTasksStore.getState().tasksById[task!.id]!.goal_id).toBeNull();
  });

  it('clamps the task overflow menu inside narrow mobile viewports and flips above near bottom edges', () => {
    const narrow = clampTaskActionsMenuPosition({
      triggerRect: { top: 100, bottom: 144, left: 270, right: 314 },
      menuWidth: 196,
      menuHeight: 100,
      viewportWidth: 320,
      viewportHeight: 568,
    });
    expect(narrow.placement).toBe('below');
    expect(narrow.left).toBeGreaterThanOrEqual(12);
    expect(narrow.left + 196).toBeLessThanOrEqual(320 - 12);
    expect(narrow.top).toBe(150);

    const flipped = clampTaskActionsMenuPosition({
      triggerRect: { top: 610, bottom: 654, left: 315, right: 359 },
      menuWidth: 196,
      menuHeight: 100,
      viewportWidth: 375,
      viewportHeight: 667,
    });
    expect(flipped.placement).toBe('above');
    expect(flipped.top).toBe(504);
  });

  it('renders short GoalCard inline placeholder, accessible Shift+Enter hint, and Shift+Enter pin behavior (QA-17)', async () => {
    const goal = await useTasksStore.getState().createGoal({
      title: 'Spring Garden',
      emoji: '🌱',
      color_token: 'sage',
      shared_with_partner: false,
    });

    view = await mount(createElement(GoalsTasksDashboard, { localToday: TODAY }));

    await click(document.querySelector(`[data-testid="goal-add-task-btn-${goal!.id}"]`));
    const input = byLabel(`Add task to ${goal!.title}`) as HTMLInputElement;
    expect(input.placeholder).toBe('Add a step…');

    const hintId = input.getAttribute('aria-describedby');
    expect(hintId).toBeTruthy();
    const hint = document.getElementById(hintId!);
    expect(hint?.textContent).toContain('Shift+Enter');
    expect(hint?.className).toContain('hidden');
    expect(hint?.className).toContain('sm:block');
    expect(hint?.className).toContain('pointer-coarse:hidden');

    // Shift+Enter still submits and pins the new step to Today.
    await typeInto(input, 'Plant rosemary cuttings');
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }),
      );
    });
    const created = Object.values(useTasksStore.getState().tasksById).find(
      (item) => item.title === 'Plant rosemary cuttings',
    );
    expect(created).toMatchObject({
      goal_id: goal!.id,
      scheduled_date: TODAY,
    });
  });

  it('wraps Dashboard Goal & Emoji trays with bounded vertical goal scroll and full-width long goal chips (QA-19)', async () => {
    const longTitle = 'A very long multi-word shared goal title built to verify 320px tray wrapping without horizontal clipping';
    const g1 = await useTasksStore.getState().createGoal({
      title: longTitle,
      emoji: '✈️',
      color_token: 'sky',
      shared_with_partner: true,
    });

    view = await mount(createElement(GoalsTasksDashboard, { localToday: TODAY }));

    await click(document.querySelector('[data-testid="dashboard-quick-goal-pill"]'));
    const goalTray = document.querySelector<HTMLElement>('[data-testid="dashboard-quick-goal-tray"]')!;
    expect(goalTray.className).toContain('flex-wrap');
    expect(goalTray.className).toContain('max-h-40');
    expect(goalTray.className).toContain('overflow-y-auto');
    expect(goalTray.className).not.toContain('overflow-x-auto');
    expect(goalTray.className).not.toContain('[scrollbar-width:none]');

    const goalBtn = [...goalTray.querySelectorAll('button')].find((btn) =>
      btn.textContent?.includes(longTitle),
    );
    expect(goalBtn).toBeDefined();
    expect(goalBtn!.className).toContain('max-w-full');
    await click(goalBtn as HTMLElement);
    expect(document.querySelector('[data-testid="dashboard-quick-goal-pill"]')?.textContent).toContain(
      longTitle,
    );

    // Reopen goal tray -> "No goal" clears selection cleanly.
    await click(document.querySelector('[data-testid="dashboard-quick-goal-pill"]'));
    const noGoalBtn = [...document.querySelectorAll('[data-testid="dashboard-quick-goal-tray"] button')].find(
      (btn) => btn.textContent?.trim() === 'No goal',
    );
    expect(noGoalBtn).toBeDefined();
    await click(noGoalBtn as HTMLElement);
    expect(document.querySelector('[data-testid="dashboard-quick-goal-pill"]')?.textContent).toContain(
      'Goal',
    );
    expect(g1).not.toBeNull();

    // Emoji tray wraps cleanly and selects emoji.
    await click(document.querySelector('[data-testid="dashboard-quick-emoji-pill"]'));
    const emojiTray = document.querySelector<HTMLElement>('[data-testid="dashboard-quick-emoji-tray"]')!;
    expect(emojiTray.className).toContain('flex-wrap');
    expect(emojiTray.className).not.toContain('overflow-x-auto');
    expect(emojiTray.className).not.toContain('[scrollbar-width:none]');
    await click(byLabel('Emoji 🌱'));
    expect(document.querySelector('[data-testid="dashboard-quick-emoji-tray"]')).toBeNull();
    expect(document.querySelector('[data-testid="dashboard-quick-emoji-pill"]')?.textContent).toContain(
      '🌱',
    );
  });
});
