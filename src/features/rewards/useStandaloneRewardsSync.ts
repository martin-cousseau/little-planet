'use client';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { useEffect } from 'react';
import type { StoreApi } from 'zustand/vanilla';
import {
  fetchRealtimeToken,
  onAuthChange,
  RequestError,
  type RealtimeToken,
} from '@/lib/supabase/client';
import {
  usePlanetRewardsStore,
  type PlanetRewardsStore,
} from './checkinRewards';
import {
  bindRewardsStoreToChannel,
  createRewardsRefreshCoordinator,
  DEFAULT_COALESCE_MS,
  RewardsRealtimeChannel,
  type RewardsRealtimeClient,
} from './rewardsSync';

const TOKEN_RENEW_BEFORE_EXPIRY_MS = 50_000;
const TOKEN_MIN_RENEW_DELAY_MS = 5_000;
const REALTIME_RETRY_MS = 10_000;

export interface StandaloneRewardsSupabaseClient extends RewardsRealtimeClient {
  realtime: {
    setAuth(token: string | null): Promise<void> | void;
    disconnect?(): void;
  };
}

export type CreateStandaloneRewardsClient = (
  url: string,
  anonKey: string,
  getAccessToken: () => Promise<string | null>,
) => StandaloneRewardsSupabaseClient;

export interface StandaloneRewardsScope {
  userId: string;
  spaceId: string;
}

export interface StandaloneRewardsControllerOptions {
  scope: StandaloneRewardsScope;
  store?: StoreApi<PlanetRewardsStore>;
  fetchToken?: () => Promise<RealtimeToken>;
  createSupabaseClient?: CreateStandaloneRewardsClient;
  onAuthExpired?: () => void;
  now?: () => number;
  coalesceMs?: number;
}

export interface StandaloneRewardsController {
  start(): void;
  stop(): void;
}

const defaultCreateSupabaseClient: CreateStandaloneRewardsClient = (
  url,
  anonKey,
  getAccessToken,
): StandaloneRewardsSupabaseClient => {
  const client: SupabaseClient = createClient(url, anonKey, {
    accessToken: getAccessToken,
  });
  return client as unknown as StandaloneRewardsSupabaseClient;
};

function isDocumentVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

function isOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

/**
 * Route-owned Realtime sync for standalone `/gym` when the world stage is not mounted.
 * Reuses `RewardsRealtimeChannel` (`space_sync_versions` + optional broadcast hints),
 * verifies token identity against the bootstrap scope, renews in memory, and refreshes
 * on subscribe, focus, visibility, and online events.
 */
export function createStandaloneRewardsSyncController(
  options: StandaloneRewardsControllerOptions,
): StandaloneRewardsController {
  const {
    scope,
    store = usePlanetRewardsStore,
    fetchToken = fetchRealtimeToken,
    createSupabaseClient = defaultCreateSupabaseClient,
    onAuthExpired,
    now = () => Date.now(),
    coalesceMs = DEFAULT_COALESCE_MS,
  } = options;

  let disposed = false;
  let started = false;
  let accessToken: string | null = null;
  let client: StandaloneRewardsSupabaseClient | null = null;
  let channel: RewardsRealtimeChannel | null = null;
  let unbindStore: (() => void) | null = null;
  let stopAuthListener: (() => void) | null = null;
  let renewTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const coordinator = createRewardsRefreshCoordinator({
    getActiveSpaceId: () => store.getState().spaceId,
    isRemoteMode: () => store.getState().mode === 'remote',
    refresh: () => store.getState().refresh(),
    invalidate: (spaceId) => store.getState().invalidate(spaceId),
    hasError: () => store.getState().balanceError,
    coalesceMs,
  });

  function clearTimers(): void {
    if (renewTimer !== null) {
      clearTimeout(renewTimer);
      renewTimer = null;
    }
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  function scheduleRenewal(expiresAtSeconds: number): void {
    if (disposed) return;
    if (renewTimer !== null) {
      clearTimeout(renewTimer);
      renewTimer = null;
    }
    const targetMs = expiresAtSeconds * 1000 - now() - TOKEN_RENEW_BEFORE_EXPIRY_MS;
    const delayMs = Math.max(TOKEN_MIN_RENEW_DELAY_MS, targetMs);
    renewTimer = setTimeout(() => {
      renewTimer = null;
      if (!disposed) void authorize();
    }, delayMs);
  }

  function scheduleRetry(): void {
    if (disposed || retryTimer !== null) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!disposed && isOnline()) void authorize();
    }, REALTIME_RETRY_MS);
  }

  async function authorize(): Promise<void> {
    if (disposed) return;
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }

    try {
      const token = await fetchToken();
      if (disposed) return;
      if (token.userId !== scope.userId) {
        stop();
        onAuthExpired?.();
        return;
      }

      accessToken = token.accessToken;
      if (!client) {
        client = createSupabaseClient(token.supabaseUrl, token.anonKey, async () => accessToken);
      }

      await client.realtime.setAuth(accessToken);
      if (disposed) return;

      if (!channel) {
        channel = new RewardsRealtimeChannel({
          client,
          spaceId: scope.spaceId,
          onBalanceChanged: (targetSpaceId) => {
            if (!disposed) coordinator.requestRefresh(targetSpaceId);
          },
          onSubscribed: () => {
            if (!disposed) coordinator.requestRefresh(scope.spaceId);
          },
          onStatusChange: (status) => {
            if (disposed) return;
            if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
              scheduleRetry();
            }
          },
        });
        channel.connect();
        unbindStore = bindRewardsStoreToChannel(store, channel);
      }

      scheduleRenewal(token.expiresAt);
    } catch (error) {
      if (disposed) return;
      if (
        error instanceof RequestError &&
        (error.status === 401 || error.code === 'AUTH_REQUIRED')
      ) {
        stop();
        onAuthExpired?.();
        return;
      }
      scheduleRetry();
    }
  }

  const handleVisibleOrFocus = () => {
    if (disposed || !isDocumentVisible() || !isOnline()) return;
    void authorize();
    coordinator.requestRefresh(scope.spaceId);
  };

  const handleOnline = () => {
    if (disposed) return;
    void authorize();
    coordinator.requestRefresh(scope.spaceId);
  };

  const handleAuthChange = () => {
    if (disposed) return;
    void authorize();
  };

  function start(): void {
    if (disposed || started) return;
    started = true;

    void store.getState().hydrate(scope);

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibleOrFocus);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('focus', handleVisibleOrFocus);
      window.addEventListener('online', handleOnline);
      stopAuthListener = onAuthChange(handleAuthChange);
    }

    void authorize();
  }

  function stop(): void {
    if (disposed) return;
    disposed = true;
    started = false;
    clearTimers();
    coordinator.cancel();
    unbindStore?.();
    unbindStore = null;
    stopAuthListener?.();
    stopAuthListener = null;

    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibleOrFocus);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', handleVisibleOrFocus);
      window.removeEventListener('online', handleOnline);
    }

    channel?.disconnect();
    channel = null;

    try {
      client?.realtime.disconnect?.();
    } catch {
      // Ignore disconnect errors on shutdown.
    }
    client = null;
    accessToken = null;
  }

  return { start, stop };
}

/**
 * Mounts standalone rewards sync for `/gym` ONLY when `enabled` is true
 * (i.e. outside the world modal, where `useCoupleRealtime` already owns the subscription).
 */
export function useStandaloneRewardsSync({
  scope,
  enabled,
  onAuthExpired,
}: {
  scope: StandaloneRewardsScope | null;
  enabled: boolean;
  onAuthExpired?: () => void;
}): void {
  const userId = scope?.userId ?? null;
  const spaceId = scope?.spaceId ?? null;

  useEffect(() => {
    if (!enabled || !userId || !spaceId) return;
    const controller = createStandaloneRewardsSyncController({
      scope: { userId, spaceId },
      onAuthExpired,
    });
    controller.start();
    return () => {
      controller.stop();
    };
  }, [enabled, userId, spaceId, onAuthExpired]);
}
