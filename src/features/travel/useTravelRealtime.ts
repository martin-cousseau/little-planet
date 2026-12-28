'use client';

import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { useEffect } from 'react';
import type { StoreApi } from 'zustand/vanilla';
import {
  fetchRealtimeToken,
  RequestError,
  type RealtimeToken,
} from '@/lib/supabase/client';
import { travelApi } from '@/lib/supabase/travel';
import type { TravelApi, TravelScope } from './contracts';
import {
  TRAVEL_REALTIME_COALESCE_MS,
  TravelRealtimeChannel,
  type TravelRealtimeClient,
} from './travelRealtime';
import type { TravelStore } from './travelStore';

export const TRAVEL_TOKEN_RENEW_BEFORE_EXPIRY_MS = 50_000;
export const TRAVEL_TOKEN_MIN_RENEW_DELAY_MS = 5_000;
export const TRAVEL_REALTIME_RETRY_MS = 10_000;
export const TRAVEL_VERSION_POLL_INTERVAL_MS = 60_000;

export interface TravelRealtimeSupabaseClient extends TravelRealtimeClient {
  realtime: {
    setAuth(token: string | null): Promise<void> | void;
    disconnect?(): void;
  };
}

export type CreateTravelRealtimeClient = (
  url: string,
  anonKey: string,
  getAccessToken: () => Promise<string | null>,
) => TravelRealtimeSupabaseClient;

export interface TravelRealtimeControllerOptions {
  scope: TravelScope;
  store: StoreApi<TravelStore>;
  api?: Pick<TravelApi, 'version'>;
  fetchToken?: () => Promise<RealtimeToken>;
  createSupabaseClient?: CreateTravelRealtimeClient;
  onAuthExpired?: () => void;
  onStatusChange?: (status: string) => void;
  now?: () => number;
  coalesceMs?: number;
  renewBeforeExpiryMs?: number;
  retryMs?: number;
  pollIntervalMs?: number;
}

export interface TravelRealtimeController {
  start(): void;
  stop(): void;
  reconcileVersion(forceRefresh?: boolean): Promise<void>;
}

const defaultCreateSupabaseClient: CreateTravelRealtimeClient = (
  url,
  anonKey,
  getAccessToken,
): TravelRealtimeSupabaseClient => {
  const client: SupabaseClient = createClient(url, anonKey, {
    accessToken: getAccessToken,
  });
  return client as unknown as TravelRealtimeSupabaseClient;
};

function isDocumentVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

function isOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

/**
 * Route-owned authenticated Realtime lifecycle controller for Travel Planet (spec Section 8.6).
 *
 * - Never creates or touches `CoupleRealtimeManager`.
 * - Never persists access tokens to browser storage.
 * - Verifies `token.userId === scope.userId`.
 * - Renews tokens ~50 s before expiry and retries transient failures after 10 s.
 * - Reconciles version & refreshes on `SUBSCRIBED` and reconnects (recovering missed deletes).
 * - Polls lightweight `version()` every 60 s ONLY while foregrounded and online.
 * - Reauthorizes and reconciles on foreground restoration.
 * - Removes the channel and disconnects the route-owned client on exit.
 */
export function createTravelRealtimeController(
  options: TravelRealtimeControllerOptions,
): TravelRealtimeController {
  const {
    scope,
    store,
    api = travelApi,
    fetchToken = fetchRealtimeToken,
    createSupabaseClient = defaultCreateSupabaseClient,
    onAuthExpired,
    onStatusChange,
    now = () => Date.now(),
    coalesceMs = TRAVEL_REALTIME_COALESCE_MS,
    renewBeforeExpiryMs = TRAVEL_TOKEN_RENEW_BEFORE_EXPIRY_MS,
    retryMs = TRAVEL_REALTIME_RETRY_MS,
    pollIntervalMs = TRAVEL_VERSION_POLL_INTERVAL_MS,
  } = options;

  let disposed = false;
  let started = false;
  let accessToken: string | null = null;
  let client: TravelRealtimeSupabaseClient | null = null;
  let channel: TravelRealtimeChannel | null = null;
  let renewTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let versionAbort: AbortController | null = null;

  function clearTimers(): void {
    if (renewTimer !== null) {
      clearTimeout(renewTimer);
      renewTimer = null;
    }
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function stopPolling(): void {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function startPollingIfActive(): void {
    if (disposed || !started || pollTimer !== null || pollIntervalMs <= 0) return;
    if (!isDocumentVisible() || !isOnline()) return;
    pollTimer = setInterval(() => {
      if (disposed || !isDocumentVisible() || !isOnline()) {
        stopPolling();
        return;
      }
      void reconcileVersion(false);
    }, pollIntervalMs);
  }

  async function reconcileVersion(forceRefresh = false): Promise<void> {
    if (disposed || !isOnline()) return;

    versionAbort?.abort();
    const controller = new AbortController();
    versionAbort = controller;

    try {
      const remoteRevision = await api.version(scope, controller.signal);
      if (disposed || controller.signal.aborted) return;

      const state = store.getState();
      if (
        !state.scope ||
        state.scope.userId !== scope.userId ||
        state.scope.spaceId !== scope.spaceId
      ) {
        return;
      }

      if (remoteRevision > state.serverRevision) {
        channel?.seedRevision(remoteRevision);
        state.applyRemoteRevision(remoteRevision);
      } else if (forceRefresh && state.loadState !== 'loading') {
        await state.refresh();
      }
    } catch (error) {
      if (disposed || controller.signal.aborted) return;
      if (
        error instanceof RequestError &&
        (error.status === 401 || error.code === 'AUTH_REQUIRED')
      ) {
        stop();
        onAuthExpired?.();
      }
    } finally {
      if (versionAbort === controller) {
        versionAbort = null;
      }
    }
  }

  function scheduleRenewal(expiresAtSeconds: number): void {
    if (disposed) return;
    if (renewTimer !== null) {
      clearTimeout(renewTimer);
      renewTimer = null;
    }
    const targetMs = expiresAtSeconds * 1000 - now() - renewBeforeExpiryMs;
    const delayMs = Math.max(TRAVEL_TOKEN_MIN_RENEW_DELAY_MS, targetMs);
    renewTimer = setTimeout(() => {
      renewTimer = null;
      if (!disposed) {
        void authorize();
      }
    }, delayMs);
  }

  function scheduleRetry(): void {
    if (disposed || retryTimer !== null) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!disposed && isOnline()) {
        void authorize();
      }
    }, retryMs);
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

      // Verify the returned Realtime identity matches the active Travel scope.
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
        channel = new TravelRealtimeChannel({
          client,
          scope,
          coalesceMs,
          initialRevision: store.getState().serverRevision,
          onRevision: (revision) => {
            if (!disposed) {
              store.getState().applyRemoteRevision(revision);
            }
          },
          onSubscribed: () => {
            if (!disposed) {
              void reconcileVersion(true);
            }
          },
          onStatusChange: (status) => {
            if (disposed) return;
            onStatusChange?.(status);
            if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
              scheduleRetry();
            }
          },
        });
        channel.connect();
      }

      scheduleRenewal(token.expiresAt);
      startPollingIfActive();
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

  const handleVisibilityChange = () => {
    if (disposed) return;
    if (isDocumentVisible()) {
      if (isOnline()) {
        void authorize();
        void reconcileVersion(false);
        startPollingIfActive();
      }
    } else {
      stopPolling();
    }
  };

  const handleOnline = () => {
    if (disposed) return;
    void authorize();
    void reconcileVersion(true);
    if (isDocumentVisible()) {
      startPollingIfActive();
    }
  };

  const handleOffline = () => {
    if (disposed) return;
    stopPolling();
  };

  function start(): void {
    if (disposed || started) return;
    started = true;

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleOnline);
      window.addEventListener('offline', handleOffline);
    }

    void authorize();
    startPollingIfActive();
  }

  function stop(): void {
    if (disposed) return;
    disposed = true;
    started = false;
    clearTimers();
    versionAbort?.abort();
    versionAbort = null;

    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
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

  return {
    start,
    stop,
    reconcileVersion,
  };
}

export interface UseTravelRealtimeOptions {
  scope: TravelScope | null;
  store: StoreApi<TravelStore>;
  enabled?: boolean;
  api?: Pick<TravelApi, 'version'>;
  fetchToken?: () => Promise<RealtimeToken>;
  createSupabaseClient?: CreateTravelRealtimeClient;
  onAuthExpired?: () => void;
  onStatusChange?: (status: string) => void;
}

/**
 * React hook owning the route-scoped authenticated Realtime connection for `/travel`.
 */
export function useTravelRealtime({
  scope,
  store,
  enabled = true,
  api,
  fetchToken,
  createSupabaseClient,
  onAuthExpired,
  onStatusChange,
}: UseTravelRealtimeOptions): void {
  const userId = scope?.userId ?? null;
  const spaceId = scope?.spaceId ?? null;

  useEffect(() => {
    if (!enabled || !userId || !spaceId) return;

    const controller = createTravelRealtimeController({
      scope: { userId, spaceId },
      store,
      api,
      fetchToken,
      createSupabaseClient,
      onAuthExpired,
      onStatusChange,
    });
    controller.start();

    return () => {
      controller.stop();
    };
  }, [
    enabled,
    userId,
    spaceId,
    store,
    api,
    fetchToken,
    createSupabaseClient,
    onAuthExpired,
    onStatusChange,
  ]);
}
