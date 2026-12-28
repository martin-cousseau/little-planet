// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CheckInPanel } from '@/features/life/CheckInPanel';
import { LifeModulesDrawer } from '@/features/life/LifeModulesDrawer';
import { useLifeStore } from '@/features/life/lifeStore';
import { usePlanetRewardsStore } from '@/features/rewards/checkinRewards';
import { formatCoinPillValue } from '@/features/rewards/CoinHudPill';
import { SunlitCoinIcon } from '@/features/rewards/SunlitCoinIcon';
import { button, byLabel, click, mockFrames, mount, press } from '@/features/shared/__tests__/dom';
import { useFeatureUi } from '@/features/shared/featureUi';
import { useWorldStore } from '@/store/worldStore';
import { EspressoHud } from '../EspressoHud';

function coinPill(): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>('[data-testid="coin-hud-pill"]');
}

function rewardsPopover(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-testid="rewards-popover"]');
}

beforeEach(() => {
  useWorldStore.getState().resetStore();
  usePlanetRewardsStore.getState().reset();
  useLifeStore.getState().reset();
  useFeatureUi.getState().close();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('top-left Sunlit Coin HUD', () => {
  it('renders the Sunlit Coin counter in the world header with all menus closed', async () => {
    const view = await mount(createElement(EspressoHud));
    try {
      const pill = coinPill();
      expect(pill).not.toBeNull();
      expect(pill!.closest('header')).not.toBeNull();
      expect(pill!.closest('[role="dialog"]')).toBeNull();
      expect(useWorldStore.getState().activeSheet).toBe('none');
      expect(useFeatureUi.getState().panel).toBe('none');
      expect(pill!.className).toContain('lp-glass-pill');
      expect(pill!.className).toContain('pointer-events-auto');

      // Appears before the hub switcher and partner controls in DOM order.
      const hubBtn = document.querySelector<HTMLButtonElement>('[aria-label^="Switch world hub:"]');
      expect(hubBtn).not.toBeNull();
      expect(pill!.compareDocumentPosition(hubBtn!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      // Contains a decorative bespoke inline SVG coin emblem.
      const svg = pill!.querySelector('svg');
      expect(svg).not.toBeNull();
      expect(svg!.getAttribute('aria-hidden')).toBe('true');
      expect(svg!.getAttribute('viewBox')).toBe('0 0 40 40');
    } finally {
      await view.unmount();
    }
  });

  it('displays the live shared planet balance from the rewards store with tabular numerals', async () => {
    usePlanetRewardsStore.setState({
      balance: 1250,
      mode: 'local',
      status: 'ready',
      hasBalance: true,
      balanceError: false,
    });

    const view = await mount(createElement(EspressoHud));
    try {
      const pill = coinPill()!;
      expect(pill.getAttribute('aria-label')).toBe('Planet rewards, 1,250 Sunlit Coins');
      expect(pill.textContent).toContain('1,250');

      const valueEl = pill.querySelector('.lp-coin-value');
      expect(valueEl).not.toBeNull();
      expect(valueEl!.className).toContain('lp-tabular');
      expect(valueEl!.getAttribute('aria-hidden')).toBe('true');
    } finally {
      await view.unmount();
    }
  });

  it('updates the visible balance without remounting the HUD or fabricating a check-in toast', async () => {
    const step = mockFrames();
    usePlanetRewardsStore.setState({
      balance: 100,
      mode: 'local',
      status: 'ready',
      hasBalance: true,
      balanceError: false,
    });

    const view = await mount(createElement(EspressoHud));
    try {
      const initialPill = coinPill()!;
      expect(initialPill.textContent).toContain('100');

      await act(async () => {
        usePlanetRewardsStore.setState({ balance: 175 });
      });

      // Same button node stays mounted; accessible name updates immediately.
      expect(coinPill()).toBe(initialPill);
      expect(initialPill.getAttribute('aria-label')).toBe('Planet rewards, 175 Sunlit Coins');
      expect(useWorldStore.getState().activeSheet).toBe('none');
      expect(usePlanetRewardsStore.getState().toast).toBeNull();

      // Advance count-up frames to completion.
      await step(0);
      await step(210);
      await step(250);
      expect(initialPill.textContent).toContain('175');
    } finally {
      await view.unmount();
    }
  });

  it('formats large balances compactly in the pill while keeping the exact balance accessible', () => {
    expect(formatCoinPillValue(0)).toBe('0');
    expect(formatCoinPillValue(25)).toBe('25');
    expect(formatCoinPillValue(1250)).toBe('1,250');
    expect(formatCoinPillValue(99999)).toBe('99,999');
    expect(formatCoinPillValue(125000)).toBe('125K');
    expect(formatCoinPillValue(1250000)).toBe('1.25M');
    expect(formatCoinPillValue(12500, 10000)).toBe('12.5K');
  });

  it('toggles the rewards popover from the coin pill and displays balance and check-in status', async () => {
    usePlanetRewardsStore.setState({
      balance: 125000,
      mode: 'local',
      status: 'ready',
      hasBalance: true,
      balanceError: false,
    });

    const view = await mount(createElement(EspressoHud));
    try {
      const pill = coinPill()!;
      expect(pill.getAttribute('aria-expanded')).toBe('false');
      expect(pill.getAttribute('aria-label')).toBe('Planet rewards, 125,000 Sunlit Coins');
      expect(pill.textContent).toContain('125K');
      expect(rewardsPopover()).toBeNull();

      await click(pill);
      expect(pill.getAttribute('aria-expanded')).toBe('true');
      expect(useWorldStore.getState().activeSheet).toBe('rewards');

      const popover = rewardsPopover()!;
      expect(popover).not.toBeNull();
      expect(popover.getAttribute('role')).toBe('dialog');
      expect(popover.textContent).toContain('Planet rewards');
      // Full exact figure appears in the popover even when the pill compacts it.
      expect(popover.textContent).toContain('125,000');
      expect(popover.textContent).toContain('Daily check-in');
      expect(popover.textContent).toContain('+25 Sunlit Coins available');

      // Second tap closes it cleanly.
      await click(pill);
      expect(rewardsPopover()).toBeNull();
      expect(pill.getAttribute('aria-expanded')).toBe('false');
      expect(useWorldStore.getState().activeSheet).toBe('none');
    } finally {
      await view.unmount();
    }
  });

  it.each([
    ['Escape', () => press('Escape')],
    ['backdrop', () => click(byLabel('Close rewards popover'))],
    ['close button', () => click(byLabel('Close planet rewards'))],
  ])('closes rewards via %s and restores focus to the coin pill', async (_method, dismiss) => {
    const view = await mount(createElement(EspressoHud));
    try {
      const pill = coinPill()!;
      pill.focus();
      await click(pill);

      const popover = rewardsPopover()!;
      expect(document.activeElement).toBe(popover);

      await dismiss();
      expect(rewardsPopover()).toBeNull();
      expect(pill.getAttribute('aria-expanded')).toBe('false');
      expect(useWorldStore.getState().activeSheet).toBe('none');
      expect(document.activeElement).toBe(pill);
    } finally {
      await view.unmount();
    }
  });

  it('opens Life Hub directly on Check-in without awarding coins or losing an unsaved draft', async () => {
    useFeatureUi.getState().setLifeTab('trips');
    useLifeStore.getState().setDraft('checkin', {
      checkin_date: '2026-03-10',
      mood: 'calm',
      energy: 4,
      sleep_hours: 8,
      note: 'Sunny morning coffee',
      shared_with_partner: true,
    });

    const view = await mount(createElement(EspressoHud));
    try {
      await click(coinPill());
      expect(rewardsPopover()).not.toBeNull();

      await click(button('Check in'));
      expect(rewardsPopover()).toBeNull();
      expect(useWorldStore.getState().activeSheet).toBe('none');
      expect(useFeatureUi.getState()).toMatchObject({
        panel: 'life',
        lifeTab: 'checkin',
      });
      // Shortcut never mints coins on its own and preserves the draft.
      expect(usePlanetRewardsStore.getState().balance).toBe(0);
      expect(useLifeStore.getState().drafts.checkin).toMatchObject({
        note: 'Sunny morning coffee',
      });
    } finally {
      await view.unmount();
    }
  });

  it('enforces sheet exclusivity with hub switcher, chat, settings, and wardrobe', async () => {
    const view = await mount(createElement(EspressoHud));
    try {
      // Hub switcher -> rewards closes hub switcher.
      const hubBtn = document.querySelector<HTMLButtonElement>('[aria-label^="Switch world hub:"]')!;
      await click(hubBtn);
      expect(useWorldStore.getState().activeSheet).toBe('hub-switcher');

      await click(coinPill());
      expect(useWorldStore.getState().activeSheet).toBe('rewards');
      expect(byLabel('Switch world hub')).toBeNull();
      expect(rewardsPopover()).not.toBeNull();

      // Opening chat with emotes, then opening rewards closes both chat and emotes.
      await click(byLabel('Open chat'));
      await click(byLabel('Send an emote'));
      expect(useWorldStore.getState().emoteWheelOpen).toBe(true);

      await click(coinPill());
      expect(useWorldStore.getState().activeSheet).toBe('rewards');
      expect(useWorldStore.getState().emoteWheelOpen).toBe(false);

      // Opening wardrobe closes rewards.
      await click(byLabel('Open wardrobe'));
      expect(useWorldStore.getState().activeSheet).toBe('wardrobe');
      expect(rewardsPopover()).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('keeps partner presence intact beside the coin pill and limits renaming to the wardrobe', async () => {
    const onRenamePartner = vi.fn();
    const view = await mount(createElement(EspressoHud, { onRenamePartner }));
    try {
      expect(coinPill()).not.toBeNull();
      expect(byLabel('Partner: Local demo')).not.toBeNull();
      expect(byLabel('Rename Partner')).toBeNull();

      await click(byLabel('Open wardrobe'));
      expect(coinPill()).not.toBeNull();
      await click(byLabel('Rename Partner'));
      expect(byLabel('Partner nickname')).not.toBeNull();
      await click(byLabel('Cancel'));
      expect(byLabel('Rename Partner')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('renders no duplicate coin balances inside LifeModulesDrawer or CheckInPanel', async () => {
    useFeatureUi.getState().open('life', 'checkin');
    usePlanetRewardsStore.setState({ balance: 75, mode: 'local', status: 'ready', hasBalance: true });

    const view = await mount(
      createElement(
        'div',
        null,
        createElement(LifeModulesDrawer, { onClose: vi.fn() }),
        createElement(CheckInPanel),
      ),
    );
    try {
      expect(document.querySelector('[aria-label^="Shared Planet Balance"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('generates unique gradient IDs across multiple SunlitCoinIcon instances', async () => {
    const view = await mount(
      createElement(
        'div',
        null,
        createElement(SunlitCoinIcon, { size: 14 }),
        createElement(SunlitCoinIcon, { size: 24 }),
        createElement(SunlitCoinIcon, { size: 36 }),
      ),
    );
    try {
      const ids = [...document.querySelectorAll('linearGradient, radialGradient')].map((el) =>
        el.getAttribute('id'),
      );
      expect(ids.length).toBeGreaterThanOrEqual(12);
      expect(new Set(ids).size).toBe(ids.length);
    } finally {
      await view.unmount();
    }
  });
});
