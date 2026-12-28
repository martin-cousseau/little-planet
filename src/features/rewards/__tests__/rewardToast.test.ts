// @vitest-environment happy-dom
import { act, createElement, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CheckInPanel } from '@/features/life/CheckInPanel';
import { useLifeStore } from '@/features/life/lifeStore';
import { today } from '@/features/life/panelKit';
import { button, byLabel, click, mockFrames, mount } from '@/features/shared/__tests__/dom';
import { mockProxy } from '@/features/shared/__tests__/server';
import { useWorldStore } from '@/store/worldStore';
import {
  DAILY_CHECKIN_COIN_REWARD,
  DAILY_CHECKIN_TOAST_MESSAGE,
  usePlanetRewardsStore,
} from '../checkinRewards';
import { CoinHudPill } from '../CoinHudPill';
import { RewardsPopover } from '../RewardsPopover';
import { LiveWorldNotices, REWARD_TOAST_DURATION_MS } from '../RewardToast';
import { useAnimatedBalance } from '../useAnimatedBalance';

function PopoverHarness({ onOpenCheckIn = vi.fn(), onClose = vi.fn() } = {}) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  return createElement(
    'div',
    null,
    createElement('button', { ref: triggerRef, type: 'button', 'aria-label': 'Trigger' }, 'Trigger'),
    createElement(RewardsPopover, {
      id: 'rewards-panel',
      triggerRef,
      onClose,
      onOpenCheckIn,
    }),
  );
}

function AnimatedProbe({
  value,
  scopeKey,
  ready,
  durationMs,
}: {
  value: number;
  scopeKey: string;
  ready: boolean;
  durationMs?: number;
}) {
  const { displayedValue, increasing } = useAnimatedBalance({ value, scopeKey, ready, durationMs });
  return createElement(
    'output',
    { 'data-testid': 'probe', 'data-increasing': String(increasing) },
    String(displayedValue),
  );
}

beforeEach(() => {
  useWorldStore.getState().resetStore();
  usePlanetRewardsStore.getState().reset();
  useLifeStore.getState().reset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('RewardToast and LiveWorldNotices', () => {
  it('stays visible after CheckInPanel unmounts, syncs coin pill gleam, and expires at 4,500ms', async () => {
    vi.useFakeTimers();

    const notices = await mount(
      createElement(
        'div',
        null,
        createElement(CoinHudPill, { expanded: false, controlsId: 'p', onToggle: vi.fn() }),
        createElement(LiveWorldNotices),
      ),
    );
    const panel = await mount(createElement(CheckInPanel));
    try {
      await click(button('Check in'));
      expect(document.querySelector('[data-testid="reward-toast"]')).not.toBeNull();
      const pill = document.querySelector('[data-testid="coin-hud-pill"]');
      expect(pill?.getAttribute('data-celebrating')).toBe('true');
      expect(pill?.classList.contains('lp-glass-pill')).toBe(false);
      expect(pill?.querySelector('.lp-coin-gleam-mask')).not.toBeNull();
      expect(pill?.querySelector('.lp-coin-gleam')).not.toBeNull();

      // Closing the Life drawer unmounts CheckInPanel; the world-level toast stays alive.
      await panel.unmount();
      expect(document.querySelector('[data-testid="reward-toast"]')).not.toBeNull();
      expect(document.querySelector('[data-testid="reward-toast"]')?.textContent).toContain(
        DAILY_CHECKIN_TOAST_MESSAGE,
      );

      // The 460ms coin celebration clears while the 4,500ms reward toast remains visible.
      await act(async () => {
        vi.advanceTimersByTime(500);
      });
      expect(pill?.getAttribute('data-celebrating')).toBeNull();
      expect(pill?.querySelector('.lp-coin-gleam')).toBeNull();
      expect(document.querySelector('[data-testid="reward-toast"]')).not.toBeNull();

      // Still visible just before expiry; disappears cleanly at 4,500ms.
      await act(async () => {
        vi.advanceTimersByTime(REWARD_TOAST_DURATION_MS - 600);
      });
      expect(document.querySelector('[data-testid="reward-toast"]')).not.toBeNull();

      await act(async () => {
        vi.advanceTimersByTime(150);
      });
      expect(document.querySelector('[data-testid="reward-toast"]')).toBeNull();
      expect(usePlanetRewardsStore.getState().toast).toBeNull();
    } finally {
      await notices.unmount();
    }
  });

  it('supports manual dismissal and resets the timer when a newer toast ID arrives', async () => {
    vi.useFakeTimers();
    const view = await mount(createElement(LiveWorldNotices));
    try {
      await act(async () => {
        usePlanetRewardsStore.setState({
          toast: {
            id: 1,
            message: DAILY_CHECKIN_TOAST_MESSAGE,
            amount: DAILY_CHECKIN_COIN_REWARD,
            balance: 25,
            date: '2026-03-10',
          },
        });
      });
      expect(document.querySelector('[data-testid="reward-toast"]')).not.toBeNull();

      // Advance 3,000ms, then replace with a newer toast ID.
      await act(async () => {
        vi.advanceTimersByTime(3000);
        usePlanetRewardsStore.setState({
          toast: {
            id: 2,
            message: DAILY_CHECKIN_TOAST_MESSAGE,
            amount: DAILY_CHECKIN_COIN_REWARD,
            balance: 50,
            date: '2026-03-11',
          },
        });
      });

      // Old 4,500ms mark passes (+2,000ms = 5,000ms from toast #1), but toast #2 must remain.
      await act(async () => {
        vi.advanceTimersByTime(2000);
      });
      expect(usePlanetRewardsStore.getState().toast?.id).toBe(2);
      expect(document.querySelector('[data-testid="reward-toast"]')).not.toBeNull();

      // Manual dismiss clears immediately.
      await click(byLabel('Dismiss reward notice'));
      expect(document.querySelector('[data-testid="reward-toast"]')).toBeNull();
      expect(usePlanetRewardsStore.getState().toast).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('prioritizes reward toast over a simultaneous mood boost toast and never replays expired mood', async () => {
    vi.useFakeTimers();
    const view = await mount(createElement(LiveWorldNotices));
    try {
      await act(async () => {
        useWorldStore.getState().recordKissMoodBoost({ recipient: 'self', nowMs: 1000 });
        usePlanetRewardsStore.setState({
          toast: {
            id: 10,
            message: DAILY_CHECKIN_TOAST_MESSAGE,
            amount: 25,
            balance: 25,
            date: '2026-03-10',
          },
        });
      });

      // Only the reward toast occupies the notification lane.
      expect(document.querySelector('[data-testid="reward-toast"]')).not.toBeNull();
      expect(document.querySelector('[data-testid="mood-boost-toast"]')).toBeNull();

      // After 3,300ms the suppressed mood toast expires quietly; when reward expires at 4,500ms,
      // the stale mood toast must NOT reappear.
      await act(async () => {
        vi.advanceTimersByTime(3300);
      });
      expect(useWorldStore.getState().moodToast).toBeNull();
      expect(document.querySelector('[data-testid="reward-toast"]')).not.toBeNull();

      await act(async () => {
        vi.advanceTimersByTime(1300);
      });
      expect(document.querySelector('[data-testid="reward-toast"]')).toBeNull();
      expect(document.querySelector('[data-testid="mood-boost-toast"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('suppresses floating toasts while the rewards popover is open without leaking stale toasts', async () => {
    vi.useFakeTimers();
    const view = await mount(createElement(LiveWorldNotices));
    try {
      await act(async () => {
        useWorldStore.getState().setActiveSheet('rewards');
        usePlanetRewardsStore.setState({
          toast: {
            id: 20,
            message: DAILY_CHECKIN_TOAST_MESSAGE,
            amount: 25,
            balance: 25,
            date: '2026-03-10',
          },
        });
      });
      expect(document.querySelector('[data-testid="reward-toast"]')).toBeNull();

      await act(async () => {
        vi.advanceTimersByTime(REWARD_TOAST_DURATION_MS + 50);
        useWorldStore.getState().setActiveSheet('none');
      });
      expect(document.querySelector('[data-testid="reward-toast"]')).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});

describe('RewardsPopover daily claim status states', () => {
  it('shows claimed after a local check-in even if the check-in row is later deleted', async () => {
    const day = today();
    await useLifeStore.getState().saveCheckin({
      checkin_date: day,
      mood: 'good',
      energy: 4,
      sleep_hours: 7.5,
      note: null,
      shared_with_partner: true,
    });
    const rowId = useLifeStore.getState().checkins[0]!.id;
    await useLifeStore.getState().deleteCheckin(rowId);

    const view = await mount(createElement(PopoverHarness));
    try {
      expect(document.body.textContent).toContain('+25 Sunlit Coins claimed');
      expect(button('View check-in')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('keeps personal daily status available when only a prior day was claimed or partner checked in', async () => {
    const day = today();
    await usePlanetRewardsStore.getState().awardDailyCheckin('2025-01-01');
    useLifeStore.setState({
      ownerId: 'user-a',
      checkins: [
        {
          id: 'partner-checkin',
          space_id: 'space-1',
          user_id: 'user-b',
          checkin_date: day,
          mood: 'radiant',
          energy: 5,
          sleep_hours: 8,
          note: 'Private partner note',
          shared_with_partner: false,
          created_at: '2026-03-10T08:00:00Z',
          updated_at: '2026-03-10T08:00:00Z',
        },
      ],
    });

    const view = await mount(createElement(PopoverHarness));
    try {
      expect(document.body.textContent).toContain('+25 Sunlit Coins available');
      expect(document.body.textContent).not.toContain('Private partner note');
    } finally {
      await view.unmount();
    }
  });

  it('distinguishes unconfirmed, claimed, and unavailable states via remote claim lookup and retry', async () => {
    const day = today();
    let mode: 'unclaimed' | 'error' | 'claimed' = 'unclaimed';
    mockProxy((call) => {
      if (call.action === 'rpc' && call.name === 'get_space_coin_balance') return 100;
      if (call.action === 'daily_checkin_reward_status') {
        if (mode === 'error') throw 503;
        return { claimed: mode === 'claimed' };
      }
      return [];
    });

    usePlanetRewardsStore.getState().setScope({ spaceId: 'space-live', userId: 'user-live' });
    // Saved check-in today, but remote ledger has no matching reward entry -> unconfirmed.
    useLifeStore.setState({
      ownerId: 'user-live',
      checkins: [
        {
          id: 'my-checkin',
          space_id: 'space-live',
          user_id: 'user-live',
          checkin_date: day,
          mood: 'good',
          energy: 3,
          sleep_hours: null,
          note: null,
          shared_with_partner: true,
          created_at: '2026-03-10T08:00:00Z',
          updated_at: '2026-03-10T08:00:00Z',
        },
      ],
    });

    const view1 = await mount(createElement(PopoverHarness));
    try {
      expect(document.body.textContent).toContain('Check-in saved · Reward unconfirmed');
    } finally {
      await view1.unmount();
    }

    // Reopening when lookup fails -> shows unavailable + Retry, which succeeds on retry.
    mode = 'error';
    const view2 = await mount(createElement(PopoverHarness));
    try {
      expect(document.body.textContent).toContain('Reward status unavailable');
      mode = 'claimed';
      await click(button('Retry'));
      expect(document.body.textContent).toContain('+25 Sunlit Coins claimed');
    } finally {
      await view2.unmount();
    }
  });
});

describe('useAnimatedBalance', () => {
  it('shows initial hydration immediately, animates increases monotonically, interrupts smoothly, and snaps decreases', async () => {
    const step = mockFrames();
    const container = document.body.appendChild(document.createElement('div'));
    const { createRoot } = await import('react-dom/client');
    const root = createRoot(container);

    const render = async (props: { value: number; scopeKey: string; ready: boolean }) => {
      await act(async () => {
        root.render(createElement(AnimatedProbe, { ...props, durationMs: 400 }));
      });
    };
    const displayed = () => Number(container.querySelector('[data-testid="probe"]')?.textContent);

    try {
      // Initial loading -> ready snaps straight to 100 (never sweeps from 0).
      await render({ value: 0, scopeKey: 'remote:s1:u1', ready: false });
      expect(displayed()).toBe(0);
      await render({ value: 100, scopeKey: 'remote:s1:u1', ready: true });
      expect(displayed()).toBe(100);

      // Increase 100 -> 200 animates monotonically.
      await render({ value: 200, scopeKey: 'remote:s1:u1', ready: true });
      await step(0);
      const t0 = displayed();
      await step(100);
      const t1 = displayed();
      expect(t1).toBeGreaterThanOrEqual(t0);
      expect(t1).toBeLessThan(200);

      // Rapid new increment interrupts cleanly from current displayed value.
      await render({ value: 300, scopeKey: 'remote:s1:u1', ready: true });
      await step(100);
      const t2 = displayed();
      expect(t2).toBeGreaterThanOrEqual(t1);
      await step(450);
      expect(displayed()).toBe(300);

      // Decrease snaps immediately.
      await render({ value: 150, scopeKey: 'remote:s1:u1', ready: true });
      expect(displayed()).toBe(150);

      // Scope switch resets immediately without animating across accounts.
      await render({ value: 500, scopeKey: 'remote:s2:u2', ready: true });
      expect(displayed()).toBe(500);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('snaps immediately when prefers-reduced-motion is enabled and cancels frames on unmount', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const container = document.body.appendChild(document.createElement('div'));
    const { createRoot } = await import('react-dom/client');
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(createElement(AnimatedProbe, { value: 100, scopeKey: 'local::', ready: true }));
      });
      await act(async () => {
        root.render(createElement(AnimatedProbe, { value: 250, scopeKey: 'local::', ready: true }));
      });
      expect(container.querySelector('[data-testid="probe"]')?.textContent).toBe('250');
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }

    // Verify unmount cancels pending animation frame when motion is enabled.
    vi.unstubAllGlobals();
    const cancelSpy = vi.fn();
    vi.stubGlobal('requestAnimationFrame', () => 42);
    vi.stubGlobal('cancelAnimationFrame', cancelSpy);
    const c2 = document.body.appendChild(document.createElement('div'));
    const r2 = createRoot(c2);
    await act(async () => {
      r2.render(createElement(AnimatedProbe, { value: 10, scopeKey: 'local::', ready: true }));
    });
    await act(async () => {
      r2.render(createElement(AnimatedProbe, { value: 50, scopeKey: 'local::', ready: true }));
    });
    await act(async () => r2.unmount());
    c2.remove();
    expect(cancelSpy).toHaveBeenCalledWith(42);
  });
});
