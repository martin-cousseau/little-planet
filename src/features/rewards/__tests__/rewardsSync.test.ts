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
  createPlanetRewardsStore,
  selectDisplayedPlanetBalance,
  usePlanetRewardsStore,
} from '../checkinRewards';
import {
  attachRewardsRealtime,
  bindRewardsStoreToChannel,
  createRewardsRefreshCoordinator,
  parseBalanceChangedHint,
  parseSpaceSyncVersion,
  REWARDS_BROADCAST_EVENT,
  RewardsRealtimeChannel,
  type RewardsRealtimeClient,
} from '../rewardsSync';

type BusListener = {
  type: 'broadcast' | 'postgres_changes';
  event?: string;
  table?: string;
  filter?: string;
  cb: (payload: unknown) => void;
};

/**
 * Multi-listener Realtime bus routing both `postgres_changes` (by table + filter + event)
 * and `broadcast` (by channel name + event) across multiple independent client instances.
 */
class MultiClientRewardsBus {
  readonly channels = new Set<FakeRewardsChannel>();

  createClient(): RewardsRealtimeClient {
    return {
      channel: (name: string) => new FakeRewardsChannel(this, name),
      removeChannel: async (ch: unknown) => {
        this.channels.delete(ch as FakeRewardsChannel);
        return 'ok' as const;
      },
    } as unknown as RewardsRealtimeClient;
  }

  emitSyncVersion(
    eventType: 'INSERT' | 'UPDATE',
    row: { space_id: string; stream: string; revision: number | string },
  ): void {
    const filter = `space_id=eq.${row.space_id}`;
    for (const ch of this.channels) {
      if (!ch.subscribed) continue;
      for (const l of ch.listeners) {
        if (
          l.type === 'postgres_changes' &&
          l.table === 'space_sync_versions' &&
          (l.event === eventType || l.event === '*') &&
          (!l.filter || l.filter === filter)
        ) {
          l.cb({
            eventType,
            schema: 'public',
            table: 'space_sync_versions',
            new: structuredClone(row),
            old: {},
          });
        }
      }
    }
  }

  broadcastFrom(
    sender: FakeRewardsChannel | null,
    channelName: string,
    event: string,
    payload: unknown,
  ): void {
    for (const ch of this.channels) {
      if (ch === sender || ch.name !== channelName || !ch.subscribed) continue;
      for (const l of ch.listeners) {
        if (l.type === 'broadcast' && l.event === event) {
          l.cb({ payload: structuredClone(payload) });
        }
      }
    }
  }
}

class FakeRewardsChannel {
  readonly listeners: BusListener[] = [];
  readonly sentMessages: unknown[] = [];
  subscribed = false;
  subscribeCb: ((status: string) => void) | null = null;

  constructor(
    private readonly bus: MultiClientRewardsBus,
    readonly name: string,
  ) {}

  on(
    type: 'broadcast' | 'postgres_changes',
    opts: { event?: string; table?: string; filter?: string },
    cb: (payload: unknown) => void,
  ) {
    this.listeners.push({ type, event: opts.event, table: opts.table, filter: opts.filter, cb });
    return this;
  }

  subscribe(cb: (status: string) => void) {
    this.subscribeCb = cb;
    this.bus.channels.add(this);
    this.subscribed = true;
    cb('SUBSCRIBED');
    return this;
  }

  emitStatus(status: string) {
    this.subscribed = status === 'SUBSCRIBED';
    this.subscribeCb?.(status);
  }

  send(msg: { type: 'broadcast'; event: string; payload: unknown }) {
    this.sentMessages.push(msg);
    this.bus.broadcastFrom(this, this.name, msg.event, msg.payload);
    return Promise.resolve('ok' as const);
  }
}

function makeFakeLedgerServer() {
  const balances = new Map<string, number>();
  const revisions = new Map<string, number>();
  const readsBySpace = new Map<string, number>();

  return {
    getBalance(spaceId: string) {
      return balances.get(spaceId) ?? 0;
    },
    getReadCount(spaceId: string) {
      return readsBySpace.get(spaceId) ?? 0;
    },
    readBalance: async (spaceId: string): Promise<number> => {
      readsBySpace.set(spaceId, (readsBySpace.get(spaceId) ?? 0) + 1);
      return balances.get(spaceId) ?? 0;
    },
    commitDelta(bus: MultiClientRewardsBus, spaceId: string, delta: number, emitRealtime = true) {
      const next = (balances.get(spaceId) ?? 0) + delta;
      balances.set(spaceId, next);
      const prevRev = revisions.get(spaceId) ?? 0;
      const nextRev = prevRev + 1;
      revisions.set(spaceId, nextRev);
      if (emitRealtime) {
        bus.emitSyncVersion(prevRev === 0 ? 'INSERT' : 'UPDATE', {
          space_id: spaceId,
          stream: 'coins',
          revision: nextRev,
        });
      }
      return { balance: next, revision: nextRev };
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

describe('rewardsSync payload parsers & two-client convergence', () => {
  it('validates balance_changed hints and space_sync_versions payloads strictly', () => {
    expect(parseBalanceChangedHint({ version: 1 })).toEqual({ version: 1 });
    expect(parseBalanceChangedHint({ version: 1, balance: 999999, note: 'secret' })).toEqual({
      version: 1,
    });
    expect(parseBalanceChangedHint({ version: 2 })).toBeNull();
    expect(parseBalanceChangedHint(null)).toBeNull();

    // Accepts numeric and bigint string revisions for matching space + stream only.
    expect(
      parseSpaceSyncVersion(
        { new: { space_id: 'space-a', stream: 'coins', revision: 4 } } as never,
        'space-a',
        'coins',
      ),
    ).toBe(4);
    expect(
      parseSpaceSyncVersion(
        { new: { space_id: 'space-a', stream: 'coins', revision: '12' } } as never,
        'space-a',
        'coins',
      ),
    ).toBe(12);
    expect(
      parseSpaceSyncVersion(
        { new: { space_id: 'space-other', stream: 'coins', revision: 4 } } as never,
        'space-a',
        'coins',
      ),
    ).toBeNull();
    expect(
      parseSpaceSyncVersion(
        { new: { space_id: 'space-a', stream: 'pet_deaths', revision: '7' } } as never,
        'space-a',
        'pet_deaths',
      ),
    ).toBe(7);
    expect(
      parseSpaceSyncVersion(
        { new: { space_id: 'space-a', stream: 'pet_removals', revision: 4 } } as never,
        'space-a',
        'coins',
      ),
    ).toBeNull();
    expect(
      parseSpaceSyncVersion(
        { new: { space_id: 'space-a', stream: 'coins', revision: 0 } } as never,
        'space-a',
        'coins',
      ),
    ).toBeNull();
  });

  it('converges two independent clients on trigger-only 0->25 check-in, 25->5 pet spend, bursts, and isolates a third space', async () => {
    vi.useFakeTimers();
    const bus = new MultiClientRewardsBus();
    const ledger = makeFakeLedgerServer();

    const makeClient = (spaceId: string, userId: string) => {
      const store = createPlanetRewardsStore({
        getSpaceCoinBalance: ledger.readBalance,
      });
      const coordinator = createRewardsRefreshCoordinator({
        getActiveSpaceId: () => store.getState().spaceId,
        isRemoteMode: () => store.getState().mode === 'remote',
        refresh: () => store.getState().refresh(),
        invalidate: (sid) => store.getState().invalidate(sid),
        hasError: () => store.getState().balanceError,
        coalesceMs: 100,
      });
      const channel = new RewardsRealtimeChannel({
        client: bus.createClient(),
        spaceId,
        onBalanceChanged: (sid) => coordinator.requestRefresh(sid),
        onSubscribed: () => coordinator.requestRefresh(spaceId),
      });
      const unbind = bindRewardsStoreToChannel(store, channel);
      return {
        store,
        coordinator,
        channel,
        async connect() {
          await store.getState().hydrate({ spaceId, userId });
          channel.connect();
          await vi.advanceTimersByTimeAsync(150);
        },
        disconnect() {
          unbind();
          coordinator.cancel();
          channel.disconnect();
          store.getState().reset();
        },
      };
    };

    const clientA = makeClient('space-1', 'user-a');
    const clientB = makeClient('space-1', 'user-b');
    const clientC = makeClient('space-other', 'user-c');

    await clientA.connect();
    await clientB.connect();
    await clientC.connect();

    expect(clientA.store.getState().balance).toBe(0);
    expect(clientB.store.getState().balance).toBe(0);
    expect(clientC.store.getState().balance).toBe(0);

    // 1. Trigger-only +25 check-in write (no broadcast sent, ONLY space_sync_versions INSERT!)
    ledger.commitDelta(bus, 'space-1', 25, true);
    await vi.advanceTimersByTimeAsync(150);

    expect(clientA.store.getState().balance).toBe(25);
    expect(clientB.store.getState().balance).toBe(25);
    expect(clientA.store.getState().toast).toBeNull();
    expect(clientB.store.getState().toast).toBeNull();
    expect(clientC.store.getState().balance).toBe(0);

    // 2. Client B adopts a pet (-20) -> BOTH clients drop to 5 promptly, zero toast, third space untouched.
    ledger.commitDelta(bus, 'space-1', -20, true);
    await clientB.store.getState().notifyRemoteBalanceMutated('space-1');
    await vi.advanceTimersByTimeAsync(150);

    expect(clientA.store.getState().balance).toBe(5);
    expect(clientB.store.getState().balance).toBe(5);
    expect(clientA.store.getState().toast).toBeNull();
    expect(clientB.store.getState().toast).toBeNull();
    expect(clientC.store.getState().balance).toBe(0);

    // 3. Burst of task (+3), goal (+5), pin (+1), gym (+60), unknown reason (+7), and spend (-20)
    // coalesces without issuing an RPC per individual delta!
    const readsBeforeBurst = ledger.getReadCount('space-1');
    for (const delta of [3, 5, 1, 60, 7, -20]) {
      ledger.commitDelta(bus, 'space-1', delta, true);
    }
    await vi.advanceTimersByTimeAsync(150);

    expect(clientA.store.getState().balance).toBe(61);
    expect(clientB.store.getState().balance).toBe(61);
    // 2 clients * 1 coalesced read each = 2 reads total (NOT 2 * 6 = 12 reads!)
    expect(ledger.getReadCount('space-1') - readsBeforeBurst).toBe(2);

    // 4. Missed Realtime packet repaired on SUBSCRIBED rejoin!
    ledger.commitDelta(bus, 'space-1', -20, false);
    expect(clientB.store.getState().balance).toBe(61);
    const chB = [...bus.channels].find(
      (ch) => ch.name === 'space:space-1:rewards' && ch !== [...bus.channels][0],
    )!;
    chB.emitStatus('SUBSCRIBED');
    await vi.advanceTimersByTimeAsync(150);
    expect(clientB.store.getState().balance).toBe(41);

    clientA.disconnect();
    clientB.disconnect();
    clientC.disconnect();
  });

  it('discards a held stale balance read (25) invalidated during flight and drains one trailing read (5)', async () => {
    let callIndex = 0;
    let resolveFirstRead!: (value: number) => void;
    const reads: number[] = [];

    const store = createPlanetRewardsStore({
      getSpaceCoinBalance: async () => {
        const idx = ++callIndex;
        reads.push(idx);
        if (idx === 1) {
          return new Promise<number>((resolve) => {
            resolveFirstRead = resolve;
          });
        }
        return 5;
      },
    });

    store.getState().setScope({ spaceId: 'space-race', userId: 'user-a' });
    const firstRefresh = store.getState().refresh();

    // Spend commits to 5 and invalidates while read #1 (returning 25) is still in flight.
    const invalidation = store.getState().invalidate('space-race');

    // Release read #1 with stale 25 -> must be discarded and followed by trailing read #2 -> 5!
    resolveFirstRead(25);
    await Promise.all([firstRefresh, invalidation]);

    expect(reads).toEqual([1, 2]);
    expect(store.getState().balance).toBe(5);
  });

  it('does not block partner invalidations during a pending award and reconciles even after failed acknowledgement', async () => {
    let serverBalance = 25;
    let resolveAward!: (value: { awarded: boolean; balance: number }) => void;

    const store = createPlanetRewardsStore({
      getSpaceCoinBalance: async () => serverBalance,
      awardDailyCheckin: async () =>
        new Promise((resolve) => {
          resolveAward = resolve;
        }),
    });

    await store.getState().hydrate({ spaceId: 'space-1', userId: 'user-a' });
    expect(store.getState().balance).toBe(25);

    // Start slow check-in award; while it's pending, partner spends 20 -> balance becomes 5!
    const awardPromise = store.getState().awardDailyCheckin('2026-03-10');
    serverBalance = 5;
    await store.getState().invalidate('space-1');
    // Partner spend applied immediately even though awardDailyCheckin is still pending!
    expect(store.getState().balance).toBe(5);

    // Now the check-in award resolves (with stale balance=50 in RPC reply while server is actually 30).
    serverBalance = 30;
    resolveAward({ awarded: true, balance: 50 });
    await awardPromise;
    // Canonical get_space_coin_balance wins (30), NOT stale unversioned RPC result.balance (50)!
    expect(store.getState().balance).toBe(30);
    expect(store.getState().toast?.amount).toBe(25);

    // Failed acknowledgement (RPC throws after trigger already minted +25) still reconciles via trailing read!
    const failingStore = createPlanetRewardsStore({
      getSpaceCoinBalance: async () => 25,
      awardDailyCheckin: async () => {
        throw new Error('network dropped');
      },
    });
    failingStore.getState().setScope({ spaceId: 'space-2', userId: 'user-a' });
    const failedRes = await failingStore.getState().awardDailyCheckin('2026-03-11');
    expect(failedRes.awarded).toBe(false);
    expect(failingStore.getState().balance).toBe(25);
  });

  it('starts a new scope generation immediately without being blocked by an old in-flight read', async () => {
    let resolveOld!: (v: number) => void;
    const store = createPlanetRewardsStore({
      getSpaceCoinBalance: async (spaceId) => {
        if (spaceId === 'space-old') {
          return new Promise<number>((resolve) => {
            resolveOld = resolve;
          });
        }
        return 80;
      },
    });

    const oldHydrate = store.getState().hydrate({ spaceId: 'space-old', userId: 'user-a' });
    // Immediately switch scope while space-old read is still hanging -> resolves immediately to 80!
    await store.getState().hydrate({ spaceId: 'space-new', userId: 'user-a' });
    expect(store.getState().balance).toBe(80);
    expect(store.getState().spaceId).toBe('space-new');

    // Old read resolving later must NEVER overwrite space-new!
    resolveOld(999);
    await oldHydrate;
    expect(store.getState().balance).toBe(80);
    expect(store.getState().spaceId).toBe('space-new');
  });

  it('broadcasts a minimal version-only hint after a confirmed remote daily check-in award', async () => {
    let balance = 50;
    mockProxy((call) => {
      if (call.action === 'rpc' && call.name === 'get_space_coin_balance') return balance;
      if (call.action === 'rpc' && call.name === 'award_daily_checkin') {
        balance = 75;
        return [{ awarded: true, balance }];
      }
      return [];
    });

    await usePlanetRewardsStore.getState().hydrate({ spaceId: 'space-live', userId: 'user-a' });
    const bus = new MultiClientRewardsBus();
    const channel = new RewardsRealtimeChannel({
      client: bus.createClient(),
      spaceId: 'space-live',
      onBalanceChanged: vi.fn(),
    });
    channel.connect();
    attachRewardsRealtime(channel);

    await usePlanetRewardsStore.getState().awardDailyCheckin('2026-03-10');
    const fakeCh = [...bus.channels][0]!;
    expect(fakeCh.sentMessages).toEqual([
      {
        type: 'broadcast',
        event: REWARDS_BROADCAST_EVENT,
        payload: { version: 1 },
      },
    ]);
    expect(usePlanetRewardsStore.getState().balance).toBe(75);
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
    gymStore.write({ action: 'deleteWorkout', workoutId: 'w-1' });
    await vi.advanceTimersByTimeAsync(400);
    expect(usePlanetRewardsStore.getState().balance).toBe(100);

    allowSend = true;
    await gymStore.sync();
    await vi.advanceTimersByTimeAsync(400);
    expect(usePlanetRewardsStore.getState().balance).toBe(165);
  });

  it('combines guest Gym cache with local check-ins in guest preview without leaking a signed-in user cache', async () => {
    const dev = deviceStorage();
    switchOwner(dev, 'signed-in-user');
    saveCachedState({ ...EMPTY_GYM, coinBalance: 900 }, ownerStorage(dev, 'signed-in-user'));
    saveCachedState({ ...EMPTY_GYM, coinBalance: 60 }, ownerStorage(dev, GUEST));

    await usePlanetRewardsStore.getState().awardDailyCheckin('2026-03-10');
    usePlanetRewardsStore.getState().syncLocalGymBalance();

    expect(selectDisplayedPlanetBalance(usePlanetRewardsStore.getState())).toBe(85);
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
