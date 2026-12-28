// @vitest-environment happy-dom
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorldStore } from '@/store/worldStore';
import { mount } from '../../shared/__tests__/dom';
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
});
