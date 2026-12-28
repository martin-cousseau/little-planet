import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import { onRemoteRewardAwarded, usePlanetRewardsStore } from './checkinRewards';

export const REWARDS_BROADCAST_EVENT = 'balance_changed';
export const REWARDS_BROADCAST_VERSION = 1;
export const DEFAULT_COALESCE_MS = 250;

export type RewardsRealtimeClient = Pick<SupabaseClient, 'channel' | 'removeChannel'>;

export interface BalanceChangedHint {
  version: typeof REWARDS_BROADCAST_VERSION;
}

export function buildRewardsChannelName(spaceId: string): string {
  return `space:${spaceId}:rewards`;
}

/**
 * Validates an incoming balance-invalidation hint.
 * Deliberately rejects/ignores any numeric balance, check-in content, or personal fields —
 * the hint can ONLY ask the client to refresh the authoritative balance via RPC.
 */
export function parseBalanceChangedHint(value: unknown): BalanceChangedHint | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record.version !== REWARDS_BROADCAST_VERSION) return null;
  return { version: REWARDS_BROADCAST_VERSION };
}

export interface RewardsRefreshCoordinator {
  requestRefresh: (spaceId: string) => void;
  cancel: () => void;
}

/**
 * Coalesces rapid balance invalidation hints for a single active remote space
 * into at most one in-flight RPC plus one trailing refresh.
 */
export function createRewardsRefreshCoordinator(options: {
  getActiveSpaceId: () => string | null;
  isRemoteMode: () => boolean;
  refresh: () => Promise<void>;
  coalesceMs?: number;
}): RewardsRefreshCoordinator {
  const coalesceMs = options.coalesceMs ?? DEFAULT_COALESCE_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let trailing = false;

  async function runRefresh(spaceId: string): Promise<void> {
    if (!options.isRemoteMode() || options.getActiveSpaceId() !== spaceId) {
      trailing = false;
      return;
    }
    inFlight = true;
    trailing = false;
    try {
      await options.refresh();
    } finally {
      inFlight = false;
      if (trailing && options.isRemoteMode() && options.getActiveSpaceId() === spaceId) {
        trailing = false;
        void runRefresh(spaceId);
      }
    }
  }

  return {
    requestRefresh(spaceId: string) {
      if (!spaceId || !options.isRemoteMode() || options.getActiveSpaceId() !== spaceId) return;
      if (inFlight) {
        trailing = true;
        return;
      }
      if (timer !== null) return;
      if (coalesceMs <= 0) {
        void runRefresh(spaceId);
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        void runRefresh(spaceId);
      }, coalesceMs);
    },
    cancel() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      trailing = false;
    },
  };
}

export interface RewardsRealtimeOptions {
  client: RewardsRealtimeClient;
  spaceId: string;
  onBalanceChanged: (spaceId: string) => void;
  onSubscribed?: () => void;
  onStatusChange?: (status: string) => void;
}

/**
 * Lightweight space-scoped Realtime broadcast channel for shared Sunlit Coin invalidations.
 * Broadcasts only `{ version: 1 }` — never balances, check-in notes, or claim statuses.
 */
export class RewardsRealtimeChannel {
  private readonly client: RewardsRealtimeClient;
  private readonly spaceId: string;
  private readonly options: RewardsRealtimeOptions;
  private channel: RealtimeChannel | null = null;
  private subscribed = false;

  constructor(options: RewardsRealtimeOptions) {
    this.client = options.client;
    this.spaceId = options.spaceId;
    this.options = options;
  }

  getSpaceId(): string {
    return this.spaceId;
  }

  getChannelName(): string {
    return buildRewardsChannelName(this.spaceId);
  }

  isSubscribed(): boolean {
    return this.subscribed;
  }

  connect(): void {
    this.disconnect();

    const channel = this.client.channel(this.getChannelName(), {
      config: {
        broadcast: { self: false },
      },
    });

    channel.on('broadcast', { event: REWARDS_BROADCAST_EVENT }, ({ payload }) => {
      const parsed = parseBalanceChangedHint(payload);
      if (!parsed) return;
      this.options.onBalanceChanged(this.spaceId);
    });

    this.channel = channel;

    channel.subscribe((status) => {
      const nowSubscribed = status === 'SUBSCRIBED';
      this.subscribed = nowSubscribed;
      this.options.onStatusChange?.(status);
      if (nowSubscribed) {
        this.options.onSubscribed?.();
      }
    });
  }

  notifyBalanceChanged(): void {
    if (!this.channel || !this.subscribed) return;
    void this.channel.send({
      type: 'broadcast',
      event: REWARDS_BROADCAST_EVENT,
      payload: { version: REWARDS_BROADCAST_VERSION } satisfies BalanceChangedHint,
    });
  }

  disconnect(): void {
    this.subscribed = false;
    if (!this.channel) return;
    const old = this.channel;
    this.channel = null;
    void this.client.removeChannel(old);
  }
}

// --- Active world rewards sync bridge ---------------------------------------

let activeChannel: RewardsRealtimeChannel | null = null;
let unsubscribeAwardListener: (() => void) | null = null;

const defaultCoordinator = createRewardsRefreshCoordinator({
  getActiveSpaceId: () => usePlanetRewardsStore.getState().spaceId,
  isRemoteMode: () => usePlanetRewardsStore.getState().mode === 'remote',
  refresh: () => usePlanetRewardsStore.getState().refresh(),
});

/** Attaches or detaches the live world rewards Realtime channel. */
export function attachRewardsRealtime(channel: RewardsRealtimeChannel | null): void {
  activeChannel = channel;
  if (!channel) {
    defaultCoordinator.cancel();
    unsubscribeAwardListener?.();
    unsubscribeAwardListener = null;
    return;
  }
  if (!unsubscribeAwardListener) {
    unsubscribeAwardListener = onRemoteRewardAwarded((spaceId) => {
      if (activeChannel?.getSpaceId() === spaceId) {
        activeChannel.notifyBalanceChanged();
      }
    });
  }
}

/** Requests a coalesced canonical balance refresh for `spaceId` if it is the active remote scope. */
export function requestScopedBalanceRefresh(spaceId: string): void {
  defaultCoordinator.requestRefresh(spaceId);
}

/**
 * Called after the Gym offline queue confirms remote writes on the server.
 * Refreshes the canonical shared planet balance and hints the partner's HUD.
 */
export function notifyGymSyncCompleted(spaceId: string | null | undefined): void {
  if (!spaceId) return;
  const state = usePlanetRewardsStore.getState();
  if (state.mode === 'remote' && state.spaceId === spaceId) {
    defaultCoordinator.requestRefresh(spaceId);
  }
  if (activeChannel?.getSpaceId() === spaceId) {
    activeChannel.notifyBalanceChanged();
  }
}
