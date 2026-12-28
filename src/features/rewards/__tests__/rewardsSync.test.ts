// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSafeStorage,
  deviceStorage,
  GUEST,
  ownerStorage,
  saveCachedState,
  switchOwner,
} from '@/features/gym/offlineQueue';
import { EMPTY_GYM } from '@/features/gym/state';
import { createGymStore } from '@/features/gym/store';
import { mockProxy } from '@/features/shared/__tests__/server';
import {
  selectDisplayedPlanetBalance,
  usePlanetRewardsStore,
} from '../checkinRewards';
import {
  attachRewardsRealtime,
  createRewardsRefreshCoordinator,
  parseBalanceChangedHint,
  REWARDS_BROADCAST_EVENT,
  RewardsRealtimeChannel,
  type RewardsRealtimeClient,
} from '../rewardsSync';

type BroadcastHandler = (message: { payload: unknown }) => void;

function createMockRealtimeClient() {
  let broadcastHandler: BroadcastHandler | null = null;
  let subscribeCallback: ((status: string) => void) | null = null;
  const sentMessages: unknown[] = [];
  const removeChannel = vi.fn();

  const channelObj = {
    on: vi.fn((_type: string, _filter: { event: string }, cb: BroadcastHandler) => {
      broadcastHandler = cb;
      return channelObj;
    }),
    subscribe: vi.fn((cb: (status: string) => void) => {
      subscribeCallback = cb;
      cb('SUBSCRIBED');
      return channelObj;
    }),
    send: vi.fn((msg: unknown) => {
      sentMessages.push(msg);
      return Promise.resolve('ok');
    }),
  };

  const client: RewardsRealtimeClient = {
    channel: vi.fn(() => channelObj as never),
    removeChannel: removeChannel as never,
  };

  return {
    client,
    sentMessages,
    removeChannel,
    emitBroadcast(payload: unknown) {
      broadcastHandler?.({ payload });
    },
    emitStatus(status: string) {
      subscribeCallback?.(status);
    },
  };
}

beforeEach(() => {
  attachRewardsRealtime(null);
  usePlanetRewardsStore.getState().reset();
  try {
    window.localStorage.clear();
  } catch {
    // ignore
  }
});

afterEach(() => {
  attachRewardsRealtime(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('rewardsSync realtime & coalescing', () => {
  it('validates balance_changed hints and rejects/ignores untrusted numeric balances', () => {
    expect(parseBalanceChangedHint({ version: 1 })).toEqual({ version: 1 });
    // Extra fields like forged balances are stripped — only the invalidation marker survives.
    expect(parseBalanceChangedHint({ version: 1, balance: 999999, note: 'secret' })).toEqual({
      version: 1,
    });
    expect(parseBalanceChangedHint({ version: 2 })).toBeNull();
    expect(parseBalanceChangedHint(null)).toBeNull();
  });

  it('triggers a canonical balance refresh on partner broadcast without directly mutating balance', async () => {
    vi.useFakeTimers();
    let serverBalance = 100;
    mockProxy((call) => {
      if (call.action === 'rpc' && call.name === 'get_space_coin_balance') return serverBalance;
      return [];
    });

    await usePlanetRewardsStore.getState().hydrate({ spaceId: 'space-a', userId: 'user-a' });
    expect(usePlanetRewardsStore.getState().balance).toBe(100);

    const mock = createMockRealtimeClient();
    const onChanged = vi.fn((sid: string) => {
      coordinator.requestRefresh(sid);
    });
    const coordinator = createRewardsRefreshCoordinator({
      getActiveSpaceId: () => usePlanetRewardsStore.getState().spaceId,
      isRemoteMode: () => usePlanetRewardsStore.getState().mode === 'remote',
      refresh: () => usePlanetRewardsStore.getState().refresh(),
      coalesceMs: 100,
    });

    const channel = new RewardsRealtimeChannel({
      client: mock.client,
      spaceId: 'space-a',
      onBalanceChanged: onChanged,
    });
    channel.connect();

    // Partner broadcasts with a forged numeric balance — client ignores the number and calls RPC.
    serverBalance = 125;
    mock.emitBroadcast({ version: 1, balance: 999999 });
    expect(usePlanetRewardsStore.getState().balance).toBe(100);

    await vi.advanceTimersByTimeAsync(120);
    expect(usePlanetRewardsStore.getState().balance).toBe(125);
    expect(usePlanetRewardsStore.getState().toast).toBeNull();

    channel.disconnect();
    expect(mock.removeChannel).toHaveBeenCalledTimes(1);
  });

  it('coalesces rapid repeated events and ignores wrong-scope events', async () => {
    vi.useFakeTimers();
    let activeSpace: string | null = 'space-a';
    let remote = true;
    const refresh = vi.fn(async () => {});

    const coordinator = createRewardsRefreshCoordinator({
      getActiveSpaceId: () => activeSpace,
      isRemoteMode: () => remote,
      refresh,
      coalesceMs: 150,
    });

    // Wrong-scope and local-mode hints are ignored completely.
    coordinator.requestRefresh('space-other');
    remote = false;
    coordinator.requestRefresh('space-a');
    remote = true;

    await vi.advanceTimersByTimeAsync(200);
    expect(refresh).not.toHaveBeenCalled();

    // Burst of 5 valid events coalesces into one refresh.
    for (let i = 0; i < 5; i++) coordinator.requestRefresh('space-a');
    await vi.advanceTimersByTimeAsync(200);
    expect(refresh).toHaveBeenCalledTimes(1);

    // Switching scope cancels pending refresh.
    coordinator.requestRefresh('space-a');
    activeSpace = 'space-b';
    await vi.advanceTimersByTimeAsync(200);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('broadcasts a minimal version-only hint after a confirmed remote daily check-in award', async () => {
    mockProxy((call) => {
      if (call.action === 'rpc' && call.name === 'get_space_coin_balance') return 50;
      if (call.action === 'rpc' && call.name === 'award_daily_checkin') {
        return [{ awarded: true, balance: 75 }];
      }
      return [];
    });

    await usePlanetRewardsStore.getState().hydrate({ spaceId: 'space-live', userId: 'user-a' });
    const mock = createMockRealtimeClient();
    const channel = new RewardsRealtimeChannel({
      client: mock.client,
      spaceId: 'space-live',
      onBalanceChanged: vi.fn(),
    });
    channel.connect();
    attachRewardsRealtime(channel);

    await usePlanetRewardsStore.getState().awardDailyCheckin('2026-03-10');
    expect(mock.sentMessages).toEqual([
      {
        type: 'broadcast',
        event: REWARDS_BROADCAST_EVENT,
        payload: { version: 1 },
      },
    ]);
  });

  it('prevents a delayed pre-award refresh from reverting an awarded balance', async () => {
    let resolveStaleBalance!: (value: Response) => void;
    const stalePromise = new Promise<Response>((resolve) => {
      resolveStaleBalance = resolve;
    });

    vi.stubGlobal('fetch', (_path: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as { action?: string; name?: string };
      if (body.name === 'get_space_coin_balance') return stalePromise;
      if (body.name === 'award_daily_checkin') {
        return Promise.resolve(Response.json([{ awarded: true, balance: 125 }]));
      }
      return Promise.resolve(Response.json([]));
    });

    usePlanetRewardsStore.getState().setScope({ spaceId: 'space-race', userId: 'user-a' });
    const refreshPromise = usePlanetRewardsStore.getState().refresh();
    const awardResult = await usePlanetRewardsStore.getState().awardDailyCheckin('2026-03-10');
    expect(awardResult).toEqual({ awarded: true, balance: 125 });

    // Stale pre-award refresh resolves late with 100 -> must NOT overwrite 125.
    resolveStaleBalance(Response.json(100));
    await refreshPromise;
    expect(usePlanetRewardsStore.getState().balance).toBe(125);
  });
});

describe('Gym and guest preview balance integration', () => {
  it('refreshes remote planet balance after confirmed Gym sync and never inflates on failed writes', async () => {
    vi.useFakeTimers();
    let ledgerBalance = 100;
    mockProxy((call) => {
      if (call.action === 'rpc' && call.name === 'get_space_coin_balance') return ledgerBalance;
      return [];
    });

    await usePlanetRewardsStore.getState().hydrate({ spaceId: 'space-gym', userId: 'user-a' });
    expect(usePlanetRewardsStore.getState().balance).toBe(100);

    const device = createSafeStorage(null);
    let allowSend = false;
    const gymStore = createGymStore({
      device,
      userId: 'user-a',
      spaceId: 'space-gym',
      api: {
        bootstrap: async () => ({ ...EMPTY_GYM, userId: 'user-a', spaceId: 'space-gym', coinBalance: ledgerBalance }),
        send: async () => {
          if (!allowSend) throw new TypeError('offline');
          ledgerBalance = 165;
          return { ok: true };
        },
      },
    });

    await gymStore.sync();
    // Offline/queued write must NOT inflate the confirmed remote planet balance.
    gymStore.write({ action: 'deleteWorkout', workoutId: 'w-1' });
    await vi.advanceTimersByTimeAsync(400);
    expect(usePlanetRewardsStore.getState().balance).toBe(100);

    // Once the server confirms the queued write, the canonical planet balance updates (not double-counted).
    allowSend = true;
    await gymStore.sync();
    await vi.advanceTimersByTimeAsync(400);
    expect(usePlanetRewardsStore.getState().balance).toBe(165);
  });

  it('combines guest Gym cache with local check-ins in guest preview without leaking a signed-in user cache', async () => {
    const dev = deviceStorage();
    // Seed a signed-in user's cached Gym balance, and a separate guest balance.
    switchOwner(dev, 'signed-in-user');
    saveCachedState({ ...EMPTY_GYM, coinBalance: 900 }, ownerStorage(dev, 'signed-in-user'));
    saveCachedState({ ...EMPTY_GYM, coinBalance: 60 }, ownerStorage(dev, GUEST));

    await usePlanetRewardsStore.getState().awardDailyCheckin('2026-03-10');
    usePlanetRewardsStore.getState().syncLocalGymBalance();

    // Unscoped guest preview sees 25 (check-in) + 60 (guest gym) = 85, NEVER 900.
    expect(selectDisplayedPlanetBalance(usePlanetRewardsStore.getState())).toBe(85);
    // Remote scope never adds guest Gym coins onto the canonical shared ledger balance.
    usePlanetRewardsStore.setState({
      mode: 'remote',
      spaceId: 'space-live',
      userId: 'signed-in-user',
      balance: 200,
      localGymBalance: 60,
    });
    expect(selectDisplayedPlanetBalance(usePlanetRewardsStore.getState())).toBe(200);

    ownerStorage(dev, GUEST).removeItem('state');
    ownerStorage(dev, 'signed-in-user').removeItem('state');
  });
});
