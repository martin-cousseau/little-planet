// @vitest-environment happy-dom
import { act, createElement, createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CelebrationOverlay } from '@/features/gym/CelebrationOverlay';
import { GymTrackerScreen } from '@/features/gym/GymTrackerScreen';
import { HistoryView } from '@/features/gym/HistoryView';
import { CoinIcon } from '@/features/gym/icons';
import { RewardsView } from '@/features/gym/RewardsView';
import { EMPTY_GYM } from '@/features/gym/state';
import type { RewardSummary, WorkoutLog } from '@/features/gym/types';
import { useLifeStore } from '@/features/life/lifeStore';
import { mount } from '@/features/shared/__tests__/dom';
import { useWorldStore } from '@/store/worldStore';
import { DAILY_CHECKIN_TOAST_MESSAGE, usePlanetRewardsStore } from '../checkinRewards';
import { CoinHudPill } from '../CoinHudPill';
import { PlanetBalanceBadge } from '../PlanetBalanceBadge';
import { RewardsPopover } from '../RewardsPopover';
import { RewardToast } from '../RewardToast';
import { SUNLIT_COIN_IMAGE_SRC, SunlitCoinArt } from '../SunlitCoinArt';

function coinImages(root: ParentNode = document): HTMLImageElement[] {
  return [...root.querySelectorAll<HTMLImageElement>('img')].filter(
    (img) => new URL(img.getAttribute('src')!, window.location.origin).pathname === SUNLIT_COIN_IMAGE_SRC,
  );
}

function fallbackSvgs(root: ParentNode = document): SVGSVGElement[] {
  return [...root.querySelectorAll<SVGSVGElement>('svg[viewBox="0 0 40 40"]')];
}

function assertCoinImgAttributes(img: HTMLImageElement, expectedSize?: number) {
  expect(new URL(img.getAttribute('src')!, window.location.origin).pathname).toBe(
    SUNLIT_COIN_IMAGE_SRC,
  );
  expect(img.getAttribute('alt')).toBe('');
  expect(img.getAttribute('aria-hidden')).toBe('true');
  expect(img.getAttribute('draggable')).toBe('false');
  expect(img.className).toContain('object-contain');
  expect(img.className).toContain('select-none');
  expect(img.className).toContain('pointer-events-none');
  if (expectedSize !== undefined) {
    expect(img.getAttribute('width')).toBe(String(expectedSize));
    expect(img.getAttribute('height')).toBe(String(expectedSize));
    expect(img.style.width).toBe(`${expectedSize}px`);
    expect(img.style.height).toBe(`${expectedSize}px`);
  }
}

async function triggerImageError(img: HTMLImageElement) {
  await act(async () => {
    img.dispatchEvent(new Event('error'));
  });
}

function createPopoverHarness() {
  const triggerRef = createRef<HTMLButtonElement>();
  return createElement(
    'div',
    null,
    createElement('button', { ref: triggerRef, type: 'button' }, 'Open'),
    createElement(RewardsPopover, {
      id: 'rewards-test-popover',
      triggerRef,
      onClose: vi.fn(),
      onOpenCheckIn: vi.fn(),
    }),
  );
}

const SAMPLE_WORKOUT: WorkoutLog = {
  id: 'workout-sample-1',
  programId: null,
  sessionId: null,
  sessionName: 'Morning Lift',
  startedAt: '2026-03-10T09:00:00Z',
  finishedAt: '2026-03-10T09:45:00Z',
  durationSeconds: 2700,
  totalVolumeKg: 1200,
  coinsAwarded: 75,
  giftUnlocked: null,
  notes: '',
  sets: [
    {
      id: 'set-sample-1',
      exerciseName: 'Squat',
      setIndex: 0,
      weightKg: 60,
      reps: 10,
      completed: true,
    },
  ],
};

const SAMPLE_SUMMARY: RewardSummary = {
  sessionName: 'Morning Lift',
  durationSeconds: 2700,
  completedSets: 5,
  totalVolumeKg: 1200,
  coinsAwarded: 75,
  baseCoins: 50,
  setBonusCoins: 25,
  prBonusCoins: 0,
  personalRecords: [],
  newGift: null,
};

beforeEach(() => {
  useWorldStore.getState().resetStore();
  usePlanetRewardsStore.getState().reset();
  useLifeStore.getState().reset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('SunlitCoinArt shared component', () => {
  it('renders /assets/ui/sunlit-coin-3d.png as a decorative non-draggable img sized by prop and falls back to SVG on error', async () => {
    const onFallback = vi.fn();
    const view = await mount(createElement(SunlitCoinArt, { size: 28, onFallback }));
    try {
      const imgs = coinImages();
      expect(imgs).toHaveLength(1);
      assertCoinImgAttributes(imgs[0]!, 28);
      expect(fallbackSvgs()).toHaveLength(0);

      await triggerImageError(imgs[0]!);
      expect(onFallback).toHaveBeenCalledTimes(1);
      expect(coinImages()).toHaveLength(0);
      const svgs = fallbackSvgs();
      expect(svgs).toHaveLength(1);
      expect(svgs[0]!.getAttribute('aria-hidden')).toBe('true');
      expect(svgs[0]!.getAttribute('width')).toBe('28');
      expect(svgs[0]!.getAttribute('height')).toBe('28');
    } finally {
      await view.unmount();
    }
  });

  it('supports fill mode without inline pixel dimensions and preserves fallback', async () => {
    const view = await mount(createElement(SunlitCoinArt, { size: 32, fill: true }));
    try {
      const img = coinImages()[0]!;
      assertCoinImgAttributes(img);
      expect(img.className).toContain('h-full');
      expect(img.className).toContain('w-full');
      expect(img.style.width).toBe('');
      expect(img.style.height).toBe('');

      await triggerImageError(img);
      expect(coinImages()).toHaveLength(0);
      expect(fallbackSvgs()).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });
});

describe('3D heart coin applied across every coin surface', () => {
  it('CoinHudPill renders the 3D coin PNG and falls back with data-fallback=true on error', async () => {
    const view = await mount(
      createElement(CoinHudPill, { expanded: false, controlsId: 'p', onToggle: vi.fn() }),
    );
    try {
      const pill = document.querySelector<HTMLElement>('[data-testid="coin-hud-pill"]')!;
      const imgs = coinImages(pill);
      expect(imgs).toHaveLength(1);
      assertCoinImgAttributes(imgs[0]!);
      expect(fallbackSvgs(pill)).toHaveLength(0);

      await triggerImageError(imgs[0]!);
      expect(coinImages(pill)).toHaveLength(0);
      expect(fallbackSvgs(pill)).toHaveLength(1);
      expect(pill.querySelector('.lp-coin-emblem')?.getAttribute('data-fallback')).toBe('true');
    } finally {
      await view.unmount();
    }
  });

  it('RewardsPopover renders 3D coins for balance and daily reward rows and falls back cleanly on error', async () => {
    usePlanetRewardsStore.setState({
      balance: 250,
      mode: 'local',
      status: 'ready',
      hasBalance: true,
      balanceError: false,
    });
    const view = await mount(createPopoverHarness());
    try {
      const popover = document.querySelector<HTMLElement>('[data-testid="rewards-popover"]')!;
      const imgs = coinImages(popover);
      expect(imgs).toHaveLength(2);
      assertCoinImgAttributes(imgs[0]!, 36);
      assertCoinImgAttributes(imgs[1]!, 18);
      expect(fallbackSvgs(popover)).toHaveLength(0);

      for (const img of imgs) {
        await triggerImageError(img);
      }
      expect(coinImages(popover)).toHaveLength(0);
      expect(fallbackSvgs(popover)).toHaveLength(2);
    } finally {
      await view.unmount();
    }
  });

  it('RewardsPopover loading and unavailable states render 3D coins with SVG fallback', async () => {
    vi.stubGlobal('fetch', async () => new Promise(() => {}));
    usePlanetRewardsStore.getState().setScope({ spaceId: 'space-demo', userId: 'user-demo' });
    usePlanetRewardsStore.setState({
      balance: 0,
      mode: 'remote',
      status: 'loading',
      hasBalance: false,
      balanceError: false,
    });
    const loadingView = await mount(createPopoverHarness());
    try {
      const popover = document.querySelector<HTMLElement>('[data-testid="rewards-popover"]')!;
      const imgs = coinImages(popover);
      expect(imgs).toHaveLength(1);
      assertCoinImgAttributes(imgs[0]!, 34);
      await triggerImageError(imgs[0]!);
      expect(coinImages(popover)).toHaveLength(0);
      expect(fallbackSvgs(popover)).toHaveLength(1);
    } finally {
      await loadingView.unmount();
    }

    vi.stubGlobal('fetch', async () =>
      Response.json({ error: { message: 'backend down' } }, { status: 503 }),
    );
    usePlanetRewardsStore.setState({
      balance: 0,
      mode: 'remote',
      status: 'ready',
      hasBalance: false,
      balanceError: true,
    });
    const unavailableView = await mount(createPopoverHarness());
    try {
      const popover = document.querySelector<HTMLElement>('[data-testid="rewards-popover"]')!;
      const imgs = coinImages(popover);
      expect(imgs).toHaveLength(1);
      assertCoinImgAttributes(imgs[0]!, 30);
      await triggerImageError(imgs[0]!);
      expect(coinImages(popover)).toHaveLength(0);
      expect(fallbackSvgs(popover)).toHaveLength(1);
    } finally {
      await unavailableView.unmount();
    }
  });

  it('RewardToast renders the 3D coin PNG and falls back to SVG on error', async () => {
    const view = await mount(
      createElement(RewardToast, {
        toast: {
          id: 1,
          message: DAILY_CHECKIN_TOAST_MESSAGE,
          amount: 25,
          balance: 25,
          date: '2026-03-10',
        },
        onDismiss: vi.fn(),
      }),
    );
    try {
      const toast = document.querySelector<HTMLElement>('[data-testid="reward-toast"]')!;
      const imgs = coinImages(toast);
      expect(imgs).toHaveLength(1);
      assertCoinImgAttributes(imgs[0]!, 24);
      expect(fallbackSvgs(toast)).toHaveLength(0);

      await triggerImageError(imgs[0]!);
      expect(coinImages(toast)).toHaveLength(0);
      expect(fallbackSvgs(toast)).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it('PlanetBalanceBadge renders the 3D coin PNG in default and compact modes with SVG fallback', async () => {
    const view = await mount(
      createElement(
        'div',
        null,
        createElement(PlanetBalanceBadge, { balance: 150 }),
        createElement(PlanetBalanceBadge, { balance: 150, compact: true }),
      ),
    );
    try {
      const imgs = coinImages();
      expect(imgs).toHaveLength(2);
      assertCoinImgAttributes(imgs[0]!, 18);
      assertCoinImgAttributes(imgs[1]!, 16);
      expect(fallbackSvgs()).toHaveLength(0);

      for (const img of imgs) {
        await triggerImageError(img);
      }
      expect(coinImages()).toHaveLength(0);
      expect(fallbackSvgs()).toHaveLength(2);
    } finally {
      await view.unmount();
    }
  });

  it('Gym CoinIcon wrapper renders the 3D coin PNG and falls back to SVG on error', async () => {
    const view = await mount(createElement(CoinIcon, { size: 22 }));
    try {
      const imgs = coinImages();
      expect(imgs).toHaveLength(1);
      assertCoinImgAttributes(imgs[0]!, 22);

      await triggerImageError(imgs[0]!);
      expect(coinImages()).toHaveLength(0);
      expect(fallbackSvgs()).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it('GymTrackerScreen header coin balance renders the 3D coin PNG and falls back on error', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json(
        { error: { message: 'not configured', code: 'SUPABASE_NOT_CONFIGURED' } },
        { status: 503 },
      ),
    );
    const view = await mount(createElement(GymTrackerScreen));
    try {
      const header = document.querySelector('header')!;
      const imgs = coinImages(header);
      expect(imgs).toHaveLength(1);
      assertCoinImgAttributes(imgs[0]!, 18);
      expect(fallbackSvgs(header)).toHaveLength(0);

      await triggerImageError(imgs[0]!);
      expect(coinImages(header)).toHaveLength(0);
      expect(fallbackSvgs(header)).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it('Gym RewardsView renders the 3D coin PNG and falls back on error', async () => {
    const view = await mount(
      createElement(RewardsView, {
        gym: { ...EMPTY_GYM, coinBalance: 120 },
      }),
    );
    try {
      const imgs = coinImages();
      expect(imgs).toHaveLength(1);
      assertCoinImgAttributes(imgs[0]!, 38);
      expect(fallbackSvgs()).toHaveLength(0);

      await triggerImageError(imgs[0]!);
      expect(coinImages()).toHaveLength(0);
      expect(fallbackSvgs()).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it('Gym HistoryView workout rows render the 3D coin PNG and fall back on error', async () => {
    const view = await mount(
      createElement(HistoryView, {
        gym: { ...EMPTY_GYM, workouts: [SAMPLE_WORKOUT], totalWorkouts: 1 },
        write: vi.fn(),
      }),
    );
    try {
      const imgs = coinImages();
      expect(imgs).toHaveLength(1);
      assertCoinImgAttributes(imgs[0]!, 16);
      expect(fallbackSvgs()).toHaveLength(0);

      await triggerImageError(imgs[0]!);
      expect(coinImages()).toHaveLength(0);
      expect(fallbackSvgs()).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });

  it('Gym CelebrationOverlay renders the 3D coin PNG and falls back on error', async () => {
    const view = await mount(
      createElement(CelebrationOverlay, {
        summary: SAMPLE_SUMMARY,
        onClose: vi.fn(),
      }),
    );
    try {
      const imgs = coinImages();
      expect(imgs).toHaveLength(1);
      assertCoinImgAttributes(imgs[0]!, 44);
      expect(fallbackSvgs()).toHaveLength(0);

      await triggerImageError(imgs[0]!);
      expect(coinImages()).toHaveLength(0);
      expect(fallbackSvgs()).toHaveLength(1);
    } finally {
      await view.unmount();
    }
  });
});
