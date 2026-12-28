// @vitest-environment happy-dom
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorldStore } from '@/store/worldStore';
import { byLabel, click, mount, press } from '../../shared/__tests__/dom';
import { useFeatureUi } from '../../shared/featureUi';
import { LifeModulesDrawer } from '../LifeModulesDrawer';
import { useLifeStore } from '../lifeStore';

const initialOutfit = { ...useWorldStore.getState().localPlayer.outfit };

beforeEach(() => {
  useLifeStore.getState().reset();
  useFeatureUi.getState().close();
  useWorldStore.getState().setLocalOutfit(initialOutfit);
});

afterEach(() => {
  useWorldStore.getState().setLocalOutfit(initialOutfit);
  vi.unstubAllGlobals();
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
