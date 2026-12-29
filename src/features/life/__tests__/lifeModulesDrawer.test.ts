// @vitest-environment happy-dom
import { act, createElement, createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWalkGrid } from '@/engine/pathfinding';
import { audioEngine } from '@/lib/audio';
import { useWorldStore } from '@/store/worldStore';
import { Phase23Layer } from '../../Phase23Layer';
import { DAILY_CHECKIN_TOAST_MESSAGE, usePlanetRewardsStore } from '../../rewards/checkinRewards';
import { LiveWorldNotices } from '../../rewards/RewardToast';
import { button, byLabel, click, mount, press } from '../../shared/__tests__/dom';
import { mockProxy, SCOPE } from '../../shared/__tests__/server';
import { useFeatureUi } from '../../shared/featureUi';
import type { WorldView } from '../../shared/worldView';
import {
  markDailyCheckInPromptHandledForVisit,
  resetDailyCheckInPromptVisit,
} from '../dailyCheckInPrompt';
import { LifeModulesDrawer } from '../LifeModulesDrawer';
import { useLifeStore } from '../lifeStore';

const initialOutfit = { ...useWorldStore.getState().localPlayer.outfit };

beforeEach(() => {
  useWorldStore.getState().resetStore();
  useLifeStore.getState().reset();
  usePlanetRewardsStore.getState().reset();
  useFeatureUi.getState().close();
  useWorldStore.getState().setLocalOutfit(initialOutfit);
  resetDailyCheckInPromptVisit();
});

afterEach(() => {
  useWorldStore.getState().setLocalOutfit(initialOutfit);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

function tabLabels(): string[] {
  return [...document.querySelectorAll('[role="tab"]')].map((el) => el.textContent?.trim() ?? '');
}

describe('LifeModulesDrawer Cycle Tracker visibility', () => {
  it('hides the Cycle tab for male presentation and falls back from cycle to checkin', async () => {
    useWorldStore.getState().setLocalOutfit({ ...initialOutfit, presentation: 'male' });
    useFeatureUi.getState().open('life', 'cycle');

    const view = await mount(createElement(LifeModulesDrawer, { onClose: vi.fn() }));
    try {
      expect(tabLabels()).not.toContain('Cycle');
      expect(tabLabels()).toContain('Check-in');
      expect(useFeatureUi.getState().lifeTab).toBe('checkin');
      expect(document.querySelector('h2')?.textContent).toBe('Daily check-in');
    } finally {
      await view.unmount();
    }
  });

  it('shows the Cycle tab for female presentation and allows viewing Cycle tracker', async () => {
    useWorldStore.getState().setLocalOutfit({ ...initialOutfit, presentation: 'female' });
    useFeatureUi.getState().open('life', 'cycle');

    const view = await mount(createElement(LifeModulesDrawer, { onClose: vi.fn() }));
    try {
      expect(tabLabels()).toContain('Cycle');
      expect(useFeatureUi.getState().lifeTab).toBe('cycle');
      expect(document.querySelector('h2')?.textContent).toBe('Cycle tracker');
    } finally {
      await view.unmount();
    }
  });

  it('does not render a redundant coin balance badge inside the drawer header or check-in panel', async () => {
    useFeatureUi.getState().open('life', 'checkin');
    const view = await mount(createElement(LifeModulesDrawer, { onClose: vi.fn() }));
    try {
      expect(document.querySelector('[aria-label^="Shared Planet Balance"]')).toBeNull();
      expect(document.querySelector('[data-testid="coin-hud-pill"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('exposes Analytics from every visible Life tab, preserves tab/draft, handles Escape order, and restores focus', async () => {
    useWorldStore.getState().setLocalOutfit({ ...initialOutfit, presentation: 'female' });
    useFeatureUi.getState().open('life', 'goals');
    useLifeStore.getState().setDraft('goals', { title: 'Unsaved goal draft' });

    const onClose = vi.fn();
    const view = await mount(createElement(LifeModulesDrawer, { onClose }));
    try {
      for (const tabId of ['checkin', 'health', 'goals', 'trips', 'journal', 'cycle'] as const) {
        useFeatureUi.getState().setLifeTab(tabId);
        expect(byLabel('Open analytics')).not.toBeNull();
      }

      useFeatureUi.getState().setLifeTab('goals');
      const analyticsBtn = byLabel('Open analytics')!;
      analyticsBtn.focus();
      await click(analyticsBtn);

      expect(document.querySelector('[data-testid="analytics-dashboard"]')).not.toBeNull();
      // Underlying tab and draft remain preserved
      expect(useFeatureUi.getState().lifeTab).toBe('goals');
      expect(useLifeStore.getState().drafts.goals).toEqual({ title: 'Unsaved goal draft' });

      // First Escape closes Analytics without closing GlassDrawer and restores focus
      await press('Escape');
      expect(document.querySelector('[data-testid="analytics-dashboard"]')).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(analyticsBtn);

      // Second Escape closes the Life Hub drawer
      await press('Escape');
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      await view.unmount();
    }
  });
});

describe('LifeModulesDrawer Health placeholder tab', () => {
  it('shows Health instead of Gym, renders Coming soon, and has no duplicate gym session creation controls', async () => {
    useFeatureUi.getState().open('life', 'checkin');
    const view = await mount(createElement(LifeModulesDrawer, { onClose: vi.fn() }));
    try {
      const labels = tabLabels();
      expect(labels).toContain('Health');
      expect(labels).not.toContain('Gym');

      const healthTab = [...document.querySelectorAll('[role="tab"]')].find(
        (el) => el.textContent?.trim() === 'Health',
      ) as HTMLButtonElement | undefined;
      expect(healthTab).toBeDefined();
      await click(healthTab!);

      expect(useFeatureUi.getState().lifeTab).toBe('health');
      expect(document.querySelector('h2')?.textContent).toBe('Health');

      const panel = document.querySelector('[role="tabpanel"]');
      expect(panel).not.toBeNull();
      expect(panel?.textContent).toContain('Coming soon');
      expect(panel?.querySelector('form')).toBeNull();
      expect(panel?.querySelector('input')).toBeNull();
      expect(panel?.querySelector('textarea')).toBeNull();
      expect(panel?.querySelector('button')).toBeNull();
      expect(panel?.textContent).not.toMatch(/log a session|log session|add exercise/i);

      const lifeStore = useLifeStore.getState() as unknown as Record<string, unknown>;
      expect(lifeStore.gymSessions).toBeUndefined();
      expect(lifeStore.createGymSession).toBeUndefined();
      expect(lifeStore.updateGymSession).toBeUndefined();
      expect(lifeStore.deleteGymSession).toBeUndefined();
    } finally {
      await view.unmount();
    }
  });
});

async function flushMicrotasks(turns = 6) {
  for (let i = 0; i < turns; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function DrawerHarness() {
  const panel = useFeatureUi((state) => state.panel);
  const open = useFeatureUi((state) => state.open);
  const close = useFeatureUi((state) => state.close);
  return createElement(
    'div',
    null,
    createElement(
      'button',
      { type: 'button', onClick: () => open('life', 'checkin') },
      'Open check-in',
    ),
    panel === 'life' && createElement(LifeModulesDrawer, { onClose: close }),
    createElement(LiveWorldNotices),
  );
}

describe('LIT-144: LifeModulesDrawer dismissal after Daily check-in save', () => {
  it('closes after first check-in, clears draft, restores opener focus, keeps +25 toast, and plays coinCascade once; same-day edit closes without duplicate rewards', async () => {
    const playSpy = vi.spyOn(audioEngine, 'play');
    const view = await mount(createElement(DrawerHarness));
    try {
      const opener = button('Open check-in')!;
      opener.focus();
      await click(opener);
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();

      // Create a draft (pick mood + sleep hour) then submit first check-in of the day.
      await click(button('Radiant'));
      const hoursWheel = byLabel('Sleep hours')!;
      const sevenHours = hoursWheel.querySelector<HTMLButtonElement>('[data-wheel-value="7"]')!;
      await click(sevenHours);
      expect(useLifeStore.getState().drafts.checkin).toMatchObject({ mood: 'radiant', sleep_hours: 7 });

      await click(button('Check in'));

      // Drawer closed, draft cleared, opener focus restored, +25 toast persists, coinCascade played once.
      expect(useFeatureUi.getState().panel).toBe('none');
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(useLifeStore.getState().drafts.checkin).toBeUndefined();
      expect(document.activeElement).toBe(opener);
      expect(usePlanetRewardsStore.getState().balance).toBe(25);
      // The wheel selection (7 h 00 min) is what got saved.
      expect(useLifeStore.getState().checkins.map((row) => row.sleep_hours)).toEqual([7]);

      const toast = document.querySelector('[data-testid="reward-toast"]');
      expect(toast).not.toBeNull();
      expect(toast?.textContent).toContain(DAILY_CHECKIN_TOAST_MESSAGE);
      expect(playSpy.mock.calls.filter(([id]) => id === 'reward.coinCascade')).toEqual([
        ['reward.coinCascade', { coins: 25 }],
      ]);

      // Re-open and submit a same-day update -> closes drawer, clears draft, no duplicate reward/sound.
      playSpy.mockClear();
      opener.focus();
      await click(opener);
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();

      await click(button('Calm'));
      await click(button('Update check-in'));

      expect(useFeatureUi.getState().panel).toBe('none');
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(useLifeStore.getState().drafts.checkin).toBeUndefined();
      expect(document.activeElement).toBe(opener);
      expect(usePlanetRewardsStore.getState().balance).toBe(25);
      expect(document.querySelector('[data-testid="reward-toast"]')).toBeNull();
      expect(playSpy).not.toHaveBeenCalledWith('reward.coinCascade', expect.anything());
    } finally {
      await view.unmount();
    }
  });

  it('keeps drawer open with error notice and intact draft when a signed-in daily_checkins write fails', async () => {
    const playSpy = vi.spyOn(audioEngine, 'play');
    mockProxy((call) => {
      if (call.action === 'rpc' && call.name === 'get_space_coin_balance') return 50;
      if (call.table === 'daily_checkins' && call.method === 'insert') throw 500;
      return undefined;
    });
    await useLifeStore.getState().hydrate(SCOPE);

    const view = await mount(createElement(DrawerHarness));
    try {
      await click(button('Open check-in'));
      await click(button('Radiant'));
      const hoursWheel = byLabel('Sleep hours')!;
      await click(hoursWheel.querySelector<HTMLButtonElement>('[data-wheel-value="8"]')!);

      await click(button('Check in'));

      // Drawer stays open, error notice appears, draft survives, no reward or coin sound fires.
      expect(useFeatureUi.getState().panel).toBe('life');
      expect(document.querySelector('[role="dialog"]')).not.toBeNull();
      expect(useLifeStore.getState().notice).toBeTruthy();
      expect(document.querySelector('[role="status"]')?.textContent).toContain('wasn’t saved');
      expect(useLifeStore.getState().drafts.checkin).toMatchObject({ mood: 'radiant', sleep_hours: 8 });
      expect(usePlanetRewardsStore.getState().balance).toBe(50);
      expect(document.querySelector('[data-testid="reward-toast"]')).toBeNull();
      expect(playSpy).not.toHaveBeenCalledWith('reward.coinCascade', expect.anything());
    } finally {
      await view.unmount();
    }
  });

  it('does not close a different tab or panel opened while a check-in save is still in flight', async () => {
    let resolveInsert!: (rows: unknown) => void;
    let resolveUpdate!: (rows: unknown) => void;
    useWorldStore.setState({
      spaceId: SCOPE.spaceId,
      userId: SCOPE.userId,
      worldId: SCOPE.worldId,
      activeSheet: 'none',
    });
    markDailyCheckInPromptHandledForVisit(SCOPE.userId);
    mockProxy((call) => {
      if (call.action === 'rpc' && call.name === 'get_space_coin_balance') return 0;
      if (call.action === 'rpc' && call.name === 'award_daily_checkin') {
        return [{ awarded: true, balance: 25 }];
      }
      if (call.table === 'daily_checkins' && call.method === 'insert') {
        return new Promise((resolve) => {
          resolveInsert = resolve;
        });
      }
      if (call.table === 'daily_checkins' && call.method === 'update') {
        return new Promise((resolve) => {
          resolveUpdate = resolve;
        });
      }
      return undefined;
    });

    const grid = buildWalkGrid(6, 6, Array.from({ length: 6 }, () => Array(6).fill(0)));
    const rendererRef = createRef<WorldView | null>();
    const view = await mount(createElement(Phase23Layer, { rendererRef, grid }));
    try {
      await flushMicrotasks(10);
      await click(byLabel('Life Hub'));
      expect(useFeatureUi.getState()).toMatchObject({ panel: 'life', lifeTab: 'checkin' });

      // Start a slow check-in save, then switch to Journal tab before it finishes.
      await act(async () => {
        button('Check in')!.click();
      });
      expect(resolveInsert).toBeTypeOf('function');
      const journalTab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (el) => el.textContent?.trim() === 'Journal',
      )!;
      await click(journalTab);
      expect(useFeatureUi.getState()).toMatchObject({ panel: 'life', lifeTab: 'journal' });

      // Resolve the late save -> drawer remains open on Journal.
      await act(async () => {
        resolveInsert([{ id: 'late-ci-1' }]);
      });
      await flushMicrotasks(10);
      expect(useFeatureUi.getState()).toMatchObject({ panel: 'life', lifeTab: 'journal' });
      expect(document.querySelector('h2')?.textContent).toBe('Journal');

      // Now test switching to another drawer (Pets) while an update save is in flight.
      const checkinTab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (el) => el.textContent?.trim() === 'Check-in',
      )!;
      await click(checkinTab);
      await click(button('Radiant'));
      await act(async () => {
        button('Update check-in')!.click();
      });
      expect(resolveUpdate).toBeTypeOf('function');

      // Switch directly to Pets drawer before the update settles.
      await click(byLabel('Pets'));
      expect(useFeatureUi.getState().panel).toBe('pets');

      await act(async () => {
        resolveUpdate([{}]);
      });
      await flushMicrotasks(10);
      expect(useFeatureUi.getState().panel).toBe('pets');
      expect(document.querySelector('h2')?.textContent).toBe('Pets');
    } finally {
      await view.unmount();
    }
  });

  it('restores focus to the Life Hub dock button when opened from the DailyCheckInPrompt entry path', async () => {
    const spaceId = crypto.randomUUID();
    const userId = crypto.randomUUID();
    const worldId = crypto.randomUUID();

    useWorldStore.setState({ spaceId, userId, worldId, activeSheet: 'none' });
    mockProxy((call) => {
      if (call.method === 'select' && call.table === 'daily_checkins') return [];
      if (call.action === 'rpc' && call.name === 'get_space_coin_balance') return 0;
      if (call.action === 'rpc' && call.name === 'award_daily_checkin') {
        return [{ awarded: true, balance: 25 }];
      }
      return undefined;
    });

    const grid = buildWalkGrid(6, 6, Array.from({ length: 6 }, () => Array(6).fill(0)));
    const rendererRef = createRef<WorldView | null>();
    const view = await mount(createElement(Phase23Layer, { rendererRef, grid }));
    try {
      await flushMicrotasks(12);
      expect(document.querySelector('[data-testid="daily-checkin-prompt"]')).not.toBeNull();

      await click(button('Check in now'));
      expect(document.querySelector('[data-testid="daily-checkin-prompt"]')).toBeNull();
      expect(useFeatureUi.getState()).toMatchObject({ panel: 'life', lifeTab: 'checkin' });

      await click(button('Check in'));
      await flushMicrotasks();

      expect(useFeatureUi.getState().panel).toBe('none');
      expect(document.querySelector('[role="dialog"]')).toBeNull();
      expect(document.activeElement).toBe(byLabel('Life Hub'));
    } finally {
      await view.unmount();
    }
  });
});
