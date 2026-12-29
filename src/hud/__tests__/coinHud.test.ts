// @vitest-environment happy-dom
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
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
import { audioEngine } from '@/lib/audio';
import { useWorldStore } from '@/store/worldStore';
import { EspressoHud } from '../EspressoHud';

function decodePngRgba(filePath: string): {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  data: Uint8ClampedArray;
} {
  const buf = readFileSync(filePath);
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(buf.length).toBeGreaterThan(24);
  expect(buf.subarray(0, 8).equals(sig)).toBe(true);
  expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR');

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks: Buffer[] = [];
  let offset = 8;
  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const payload = buf.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = payload.readUInt32BE(0);
      height = payload.readUInt32BE(4);
      bitDepth = payload[8]!;
      colorType = payload[9]!;
    } else if (type === 'IDAT') {
      idatChunks.push(payload);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }

  const bpp = 4;
  const raw = inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  const recon = new Uint8Array(height * stride);
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };

  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]!;
    const srcStart = y * (stride + 1) + 1;
    const dstStart = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const val = raw[srcStart + x]!;
      const a = x >= bpp ? recon[dstStart + x - bpp]! : 0;
      const b = y > 0 ? recon[dstStart - stride + x]! : 0;
      const c = x >= bpp && y > 0 ? recon[dstStart - stride + x - bpp]! : 0;
      let out = val;
      if (filter === 1) out = (val + a) & 255;
      else if (filter === 2) out = (val + b) & 255;
      else if (filter === 3) out = (val + ((a + b) >> 1)) & 255;
      else if (filter === 4) out = (val + paeth(a, b, c)) & 255;
      recon[dstStart + x] = out;
    }
  }

  return { width, height, bitDepth, colorType, data: new Uint8ClampedArray(recon) };
}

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
  vi.restoreAllMocks();
});

describe('top-left Sunlit Coin HUD', () => {
  it('renders the borderless 3D Sunlit Coin counter in the world header with all menus closed', async () => {
    const view = await mount(createElement(EspressoHud));
    try {
      const pill = coinPill();
      expect(pill).not.toBeNull();
      expect(pill!.closest('header')).not.toBeNull();
      expect(pill!.closest('[role="dialog"]')).toBeNull();
      expect(useWorldStore.getState().activeSheet).toBe('none');
      expect(useFeatureUi.getState().panel).toBe('none');
      expect(pill!.classList.contains('lp-glass-pill')).toBe(false);
      for (const token of [
        'lp-coin-pill',
        'pointer-events-auto',
        'min-h-[40px]',
        'bg-transparent',
        'border-0',
        'shadow-none',
        'backdrop-blur-none',
      ]) {
        expect(pill!.classList.contains(token)).toBe(true);
      }

      // Appears before the hub switcher and partner controls in DOM order.
      const hubBtn = document.querySelector<HTMLButtonElement>('[aria-label^="Switch world hub:"]');
      expect(hubBtn).not.toBeNull();
      expect(pill!.compareDocumentPosition(hubBtn!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      // Renders the decorative 3D heart coin PNG with empty alt text.
      const emblem = pill!.querySelector<HTMLElement>('.lp-coin-emblem');
      expect(emblem).not.toBeNull();
      expect(emblem!.getAttribute('aria-hidden')).toBe('true');

      const image = pill!.querySelector('img');
      expect(image).not.toBeNull();
      expect(new URL(image!.getAttribute('src')!, window.location.origin).pathname).toBe(
        '/assets/ui/sunlit-coin-3d.png',
      );
      expect(image!.getAttribute('alt')).toBe('');
      expect(pill!.querySelector('svg')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('falls back to the inline SunlitCoinIcon SVG when the 3D coin image fails to load', async () => {
    const view = await mount(createElement(EspressoHud));
    try {
      const pill = coinPill()!;
      const image = pill.querySelector('img');
      expect(image).not.toBeNull();

      await act(async () => {
        image!.dispatchEvent(new Event('error'));
      });

      expect(pill.querySelector('img')).toBeNull();
      const emblem = pill.querySelector<HTMLElement>('.lp-coin-emblem');
      expect(emblem?.getAttribute('data-fallback')).toBe('true');

      const fallback = pill.querySelector('svg');
      expect(fallback).not.toBeNull();
      expect(fallback!.getAttribute('aria-hidden')).toBe('true');
      expect(fallback!.getAttribute('viewBox')).toBe('0 0 40 40');

      // Control remains interactive after fallback.
      await click(pill);
      expect(rewardsPopover()).not.toBeNull();
      expect(pill.getAttribute('aria-expanded')).toBe('true');
    } finally {
      await view.unmount();
    }
  });

  it('verifies public/assets/ui/sunlit-coin-3d.png is a valid 128x128 8-bit RGBA PNG with transparent corners', () => {
    const assetPath = path.resolve(process.cwd(), 'public/assets/ui/sunlit-coin-3d.png');
    expect(existsSync(assetPath)).toBe(true);

    const png = decodePngRgba(assetPath);
    expect(png.width).toBe(128);
    expect(png.height).toBe(128);
    expect(png.bitDepth).toBe(8);
    expect(png.colorType).toBe(6);

    const alphaAt = (x: number, y: number) => png.data[(y * png.width + x) * 4 + 3]!;
    expect(alphaAt(0, 0)).toBe(0);
    expect(alphaAt(127, 0)).toBe(0);
    expect(alphaAt(0, 127)).toBe(0);
    expect(alphaAt(127, 127)).toBe(0);

    // Opaque interior artwork exists at the coin center.
    expect(alphaAt(64, 64)).toBe(255);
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
    expect(formatCoinPillValue(9999)).toBe('9,999');
    expect(formatCoinPillValue(12500)).toBe('12,500');
    expect(formatCoinPillValue(99999)).toBe('99,999');
    expect(formatCoinPillValue(125000)).toBe('125K');
    expect(formatCoinPillValue(1250000)).toBe('1.25M');
    expect(formatCoinPillValue(12500, 10000)).toBe('12.5K');
    expect(formatCoinPillValue(125_400_000)).toBe('125.4M');
    expect(formatCoinPillValue(1_250_000_000)).toBe('1.25B');
    expect(formatCoinPillValue(9_999_999_999_999)).toBe('999B+');
  });

  it('preserves loading/unavailable em-dash states and reserves stable digit width during count-up', async () => {
    const step = mockFrames();
    usePlanetRewardsStore.setState({
      balance: 0,
      mode: 'remote',
      spaceId: 'space-a',
      userId: 'user-a',
      status: 'loading',
      hasBalance: false,
      balanceError: false,
    });

    const view = await mount(createElement(EspressoHud));
    try {
      const pill = coinPill()!;
      const valueEl = pill.querySelector<HTMLElement>('.lp-coin-value')!;
      expect(valueEl.textContent).toBe('—');
      expect(pill.getAttribute('aria-label')).toBe('Planet rewards, loading Sunlit Coins');

      await act(async () => {
        usePlanetRewardsStore.setState({ balanceError: true, status: 'ready' });
      });
      expect(valueEl.textContent).toBe('—');
      expect(pill.getAttribute('aria-label')).toBe(
        'Planet rewards, Sunlit Coin balance unavailable',
      );

      // Hydrate at 95, then earn +30 crossing 2 -> 3 digits: inlineSize reserves 3ch immediately.
      await act(async () => {
        usePlanetRewardsStore.setState({
          balance: 95,
          hasBalance: true,
          balanceError: false,
          status: 'ready',
        });
      });
      expect(valueEl.textContent).toBe('95');
      expect(valueEl.style.inlineSize).toBe('calc(2ch + 4px)');

      await act(async () => {
        usePlanetRewardsStore.setState({ balance: 125 });
      });
      expect(valueEl.style.inlineSize).toBe('calc(3ch + 4px)');

      await step(0);
      expect(valueEl.style.inlineSize).toBe('calc(3ch + 4px)');
      await step(210);
      expect(valueEl.style.inlineSize).toBe('calc(3ch + 4px)');
      await step(250);
      expect(valueEl.textContent).toBe('125');
      expect(valueEl.style.inlineSize).toBe('calc(3ch + 4px)');

      // Decreases and scope switches snap immediately.
      await act(async () => {
        usePlanetRewardsStore.setState({ balance: 40 });
      });
      expect(valueEl.textContent).toBe('40');

      // Mid-animation spend: balance increases 40 -> 100, mid-frame displays ~70, then
      // partner spends 20 dropping target to 80 (still > displayed 70, but < prior target 100).
      // Must cancel count-up and snap immediately to 80 without continuing to animate upward!
      await act(async () => {
        usePlanetRewardsStore.setState({ balance: 100 });
      });
      await step(0);
      await step(120);
      const midValue = Number(valueEl.textContent);
      expect(midValue).toBeGreaterThanOrEqual(40);
      expect(midValue).toBeLessThan(80);

      await act(async () => {
        usePlanetRewardsStore.setState({ balance: 80 });
      });
      expect(valueEl.textContent).toBe('80');
      expect(pill.getAttribute('aria-label')).toBe('Planet rewards, 80 Sunlit Coins');
      expect(pill.getAttribute('data-celebrating')).toBeNull();

      // Stale remote balance surfaces accessible stale status without dropping last confirmed value.
      await act(async () => {
        usePlanetRewardsStore.setState({ balanceStale: true, balanceError: true });
      });
      expect(pill.getAttribute('data-stale')).toBe('true');
      expect(pill.getAttribute('aria-label')).toBe('Planet rewards, 80 Sunlit Coins (out of date)');

      await act(async () => {
        usePlanetRewardsStore.setState({
          spaceId: 'space-b',
          userId: 'user-b',
          balance: 99999,
          hasBalance: true,
          balanceStale: false,
          balanceError: false,
        });
      });
      expect(valueEl.textContent).toBe('99,999');
      expect(pill.getAttribute('aria-label')).toBe('Planet rewards, 99,999 Sunlit Coins');
    } finally {
      await view.unmount();
    }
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

  it('plays reward.coinCling exclusively when opening rewards, never on close, rerender, or awards', async () => {
    const playSpy = vi.spyOn(audioEngine, 'play').mockReturnValue(null);
    const clingCalls = () => playSpy.mock.calls.filter(([id]) => id === 'reward.coinCling');

    const view = await mount(createElement(EspressoHud));
    try {
      expect(clingCalls()).toHaveLength(0);

      // Opening via tap plays one cling and wires aria-controls to the mounted panel.
      await click(coinPill());
      const popover = rewardsPopover();
      expect(popover).not.toBeNull();
      expect(coinPill()!.getAttribute('aria-controls')).toBe(popover!.id);
      expect(clingCalls()).toHaveLength(1);

      // Balance refreshes and fresh award toasts while open must not replay cling.
      await act(async () => {
        usePlanetRewardsStore.setState({
          balance: 50,
          toast: {
            id: 1,
            message: '+25 Sunlit Coins',
            amount: 25,
            balance: 50,
            date: '2026-03-10',
          },
        });
      });
      expect(clingCalls()).toHaveLength(1);

      // Second tap closes rewards silently.
      await click(coinPill());
      expect(rewardsPopover()).toBeNull();
      expect(coinPill()!.getAttribute('aria-controls')).toBeNull();
      expect(clingCalls()).toHaveLength(1);

      // Balance update and award arrival while closed must not play cling.
      await act(async () => {
        usePlanetRewardsStore.setState({
          balance: 75,
          toast: {
            id: 2,
            message: '+25 Sunlit Coins',
            amount: 25,
            balance: 75,
            date: '2026-03-11',
          },
        });
      });
      expect(clingCalls()).toHaveLength(1);

      // Reopening plays one new cling.
      await click(coinPill());
      expect(rewardsPopover()).not.toBeNull();
      expect(clingCalls()).toHaveLength(2);

      // Switching from hub switcher to rewards counts as an open and plays one cling.
      const hubBtn = document.querySelector<HTMLButtonElement>('[aria-label^="Switch world hub:"]')!;
      await click(hubBtn);
      expect(useWorldStore.getState().activeSheet).toBe('hub-switcher');
      expect(clingCalls()).toHaveLength(2);

      await click(coinPill());
      expect(useWorldStore.getState().activeSheet).toBe('rewards');
      expect(clingCalls()).toHaveLength(3);
    } finally {
      await view.unmount();
    }
  });

  it.each([
    ['Escape', () => press('Escape')],
    ['backdrop', () => click(byLabel('Close rewards popover'))],
    ['close button', () => click(byLabel('Close planet rewards'))],
    ['Check-in CTA', () => click(button('Check in'))],
    ['Wardrobe switch', () => click(byLabel('Open wardrobe'))],
  ])('does not play reward.coinCling when dismissing rewards via %s', async (_method, dismiss) => {
    const playSpy = vi.spyOn(audioEngine, 'play').mockReturnValue(null);
    const clingCalls = () => playSpy.mock.calls.filter(([id]) => id === 'reward.coinCling');

    const view = await mount(createElement(EspressoHud));
    try {
      await click(coinPill());
      expect(rewardsPopover()).not.toBeNull();
      expect(clingCalls()).toHaveLength(1);

      await dismiss();
      expect(rewardsPopover()).toBeNull();
      expect(clingCalls()).toHaveLength(1);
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
