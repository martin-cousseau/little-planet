import type {
  RealtimeChannel,
  RealtimePostgresChangesPayload,
  SupabaseClient,
} from '@supabase/supabase-js';
import type { StoreApi } from 'zustand/vanilla';
import {
  usePlanetRewardsStore,
  type PlanetRewardsStore,
} from './checkinRewards';

export const REWARDS_BROADCAST_EVENT = 'balance_changed';
export const REWARDS_BROADCAST_VERSION = 1;
export const DEFAULT_COALESCE_MS = 250;
export const DEFAULT_RETRY_DELAY_MS = 1500;
export const DEFAULT_MAX_RETRIES = 2;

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

/**
 * Validates an incoming `public.space_sync_versions` row payload for a given
 * space and stream (`'coins'`, `'pet_removals'`, or `'pet_deaths'`). Handles
 * both JS numbers and decimal string bigints returned by Realtime.
 */
export function parseSpaceSyncVersion(
  payload: RealtimePostgresChangesPayload<Record<string, unknown>>,
  expectedSpaceId: string,
  expectedStream: 'coins' | 'pet_removals' | 'pet_deaths',
): number | null {
  const row = payload.new;
  if (typeof row !== 'object' || row === null || Array.isArray(row)) return null;
  const record = row as Record<string, unknown>;
  if (record.space_id !== expectedSpaceId) return null;
  if (record.stream !== expectedStream) return null;

  const rawRevision = record.revision;
  let revision: number;
  if (typeof rawRevision === 'number') {
    revision = rawRevision;
  } else if (typeof rawRevision === 'string' && /^\d+$/.test(rawRevision)) {
    revision = Number(rawRevision);
  } else {
    return null;
  }

  if (!Number.isSafeInteger(revision) || revision <= 0) return null;
  return revision;
}

export interface RewardsRefreshCoordinator {
  requestRefresh: (spaceId: string) => void;
  cancel: () => void;
}

/**
 * Coalesces rapid balance invalidation hints for a single active remote space.
 * Delegates actual read serialization and trailing-read draining to the store's
 * per-generation `invalidate`/`refresh` runner, with a short bounded retry on
 * transient errors.
 */
export function createRewardsRefreshCoordinator(options: {
  getActiveSpaceId: () => string | null;
  isRemoteMode: () => boolean;
  refresh: () => Promise<void>;
  invalidate?: (spaceId: string) => Promise<void>;
  hasError?: () => boolean;
  coalesceMs?: number;
  retryDelayMs?: number;
  maxRetries?: number;
}): RewardsRefreshCoordinator {
  const coalesceMs = options.coalesceMs ?? DEFAULT_COALESCE_MS;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;

  let timer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingSpaceId: string | null = null;
  let retryCount = 0;

  function clearTimers(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  function scheduleRetry(spaceId: string): void {
    if (retryCount >= maxRetries || retryDelayMs <= 0) return;
    if (!options.isRemoteMode() || options.getActiveSpaceId() !== spaceId) return;
    if (retryTimer !== null) return;
    retryCount += 1;
    const delay = retryDelayMs * retryCount;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void runRefresh(spaceId);
    }, delay);
  }

  async function runRefresh(spaceId: string): Promise<void> {
    if (!options.isRemoteMode() || options.getActiveSpaceId() !== spaceId) {
      retryCount = 0;
      return;
    }
    try {
      if (options.invalidate) {
        await options.invalidate(spaceId);
      } else {
        await options.refresh();
      }
      if (!options.isRemoteMode() || options.getActiveSpaceId() !== spaceId) {
        retryCount = 0;
        return;
      }
      if (options.hasError?.()) {
        scheduleRetry(spaceId);
      } else {
        retryCount = 0;
      }
    } catch {
      if (options.isRemoteMode() && options.getActiveSpaceId() === spaceId) {
        scheduleRetry(spaceId);
      }
    }
  }

  return {
    requestRefresh(spaceId: string) {
      if (!spaceId || !options.isRemoteMode() || options.getActiveSpaceId() !== spaceId) return;

      if (pendingSpaceId !== null && pendingSpaceId !== spaceId) {
        clearTimers();
        retryCount = 0;
      }
      pendingSpaceId = spaceId;

      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }

      if (coalesceMs <= 0) {
        clearTimers();
        void runRefresh(spaceId);
        return;
      }

      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        void runRefresh(spaceId);
      }, coalesceMs);
    },
    cancel() {
      clearTimers();
      pendingSpaceId = null;
      retryCount = 0;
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
 * Space-scoped Realtime channel for shared Sunlit Coin invalidations:
 * - Listens to committed `postgres_changes` (INSERT/UPDATE) on
 *   `public.space_sync_versions` filtered by `space_id=eq.<spaceId>` and
 *   `stream === 'coins'`, covering trigger-only and RPC writes alike.
 * - Retains version-only `{ version: 1 }` `balance_changed` broadcast hints
 *   for compatibility. Never applies transmitted numbers or adds deltas.
 */
export class RewardsRealtimeChannel {
  private readonly client: RewardsRealtimeClient;
  private readonly spaceId: string;
  private readonly options: RewardsRealtimeOptions;
  private channel: RealtimeChannel | null = null;
  private subscribed = false;
  private connected = false;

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
    this.connected = true;

    const channel = this.client.channel(this.getChannelName(), {
      config: {
        broadcast: { self: false },
        postgres_changes_options: { wait: true },
      },
    });

    const filter = `space_id=eq.${this.spaceId}`;
    const handleSyncVersion = (
      payload: RealtimePostgresChangesPayload<Record<string, unknown>>,
    ) => {
      if (!this.connected || this.channel !== channel) return;
      const revision = parseSpaceSyncVersion(payload, this.spaceId, 'coins');
      if (revision === null) return;
      this.options.onBalanceChanged(this.spaceId);
    };

    channel.on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'space_sync_versions',
        filter,
      },
      handleSyncVersion,
    );

    channel.on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'space_sync_versions',
        filter,
      },
      handleSyncVersion,
    );

    channel.on('broadcast', { event: REWARDS_BROADCAST_EVENT }, ({ payload }) => {
      if (!this.connected || this.channel !== channel) return;
      const parsed = parseBalanceChangedHint(payload);
      if (!parsed) return;
      this.options.onBalanceChanged(this.spaceId);
    });

    this.channel = channel;

    channel.subscribe((status) => {
      if (!this.connected || this.channel !== channel) return;
      const nowSubscribed = status === 'SUBSCRIBED';
      this.subscribed = nowSubscribed;
      this.options.onStatusChange?.(status);
      if (nowSubscribed) {
        this.options.onSubscribed?.();
      }
    });
  }

  notifyBalanceChanged(): void {
    if (!this.connected || !this.channel || !this.subscribed) return;
    void this.channel.send({
      type: 'broadcast',
      event: REWARDS_BROADCAST_EVENT,
      payload: { version: REWARDS_BROADCAST_VERSION } satisfies BalanceChangedHint,
    });
  }

  disconnect(): void {
    this.connected = false;
    this.subscribed = false;
    if (!this.channel) return;
    const old = this.channel;
    this.channel = null;
    void this.client.removeChannel(old);
  }
}

/**
 * Binds a `RewardsRealtimeChannel` to a specific `PlanetRewardsStore` instance
 * so independent clients (including multi-client tests) stay completely isolated.
 */
export function bindRewardsStoreToChannel(
  store: StoreApi<PlanetRewardsStore>,
  channel: RewardsRealtimeChannel,
): () => void {
  const spaceId = channel.getSpaceId();
  return store.getState().onRemoteAwarded((mutatedSpaceId) => {
    if (mutatedSpaceId === spaceId) {
      channel.notifyBalanceChanged();
    }
  });
}

// --- Active world rewards sync bridge (app singleton) -----------------------

let activeChannel: RewardsRealtimeChannel | null = null;
let unsubscribeAwardListener: (() => void) | null = null;

const defaultCoordinator = createRewardsRefreshCoordinator({
  getActiveSpaceId: () => usePlanetRewardsStore.getState().spaceId,
  isRemoteMode: () => usePlanetRewardsStore.getState().mode === 'remote',
  refresh: () => usePlanetRewardsStore.getState().refresh(),
  invalidate: (spaceId) => usePlanetRewardsStore.getState().invalidate(spaceId),
  hasError: () => usePlanetRewardsStore.getState().balanceError,
});

/** Attaches or detaches the live world rewards Realtime channel. */
export function attachRewardsRealtime(channel: RewardsRealtimeChannel | null): void {
  activeChannel = channel;
  unsubscribeAwardListener?.();
  unsubscribeAwardListener = null;
  if (!channel) {
    defaultCoordinator.cancel();
    return;
  }
  unsubscribeAwardListener = bindRewardsStoreToChannel(usePlanetRewardsStore, channel);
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
