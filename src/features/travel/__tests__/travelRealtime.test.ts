import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RealtimeChannel } from '@supabase/supabase-js';
import type { RealtimeToken } from '@/lib/supabase/client';
import type { TravelApi } from '../contracts';
import {
  buildTravelChannelName,
  TRAVEL_REALTIME_COALESCE_MS,
  TravelRealtimeChannel,
  type TravelRealtimeClient,
} from '../travelRealtime';
import { createTravelStore } from '../travelStore';
import {
  createTravelRealtimeController,
  TRAVEL_TOKEN_RENEW_BEFORE_EXPIRY_MS,
  TRAVEL_VERSION_POLL_INTERVAL_MS,
  type TravelRealtimeSupabaseClient,
} from '../useTravelRealtime';
import {
  makeSyntheticUuid,
  makeTravelScope,
  makeTravelTripSummary,
  SYNTHETIC_ALT_SPACE_ID,
  SYNTHETIC_OTHER_USER_ID,
} from './fixtures';

interface CapturedListener {
  type: string;
  filter: Record<string, unknown>;
  callback: (payload: unknown) => void;
}

function createFakeRealtimeEnv() {
  const channels: Array<{
    name: string;
    listeners: CapturedListener[];
    subscribeCallback: ((status: string) => void) | null;
  }> = [];

  const removeChannel = vi.fn(async () => 'ok');
  const setAuth = vi.fn(async () => undefined);
  const disconnect = vi.fn();

  const client: TravelRealtimeSupabaseClient = {
    channel: vi.fn((name: string) => {
      const record = {
        name,
        listeners: [] as CapturedListener[],
        subscribeCallback: null as ((status: string) => void) | null,
      };
      channels.push(record);

      const channelObj = {
        on(type: string, filter: Record<string, unknown>, callback: (payload: unknown) => void) {
          record.listeners.push({ type, filter, callback });
          return channelObj;
        },
        subscribe(callback: (status: string) => void) {
          record.subscribeCallback = callback;
          return channelObj;
        },
      };
      return channelObj as unknown as RealtimeChannel;
    }),
    removeChannel: removeChannel as unknown as TravelRealtimeClient['removeChannel'],
    realtime: {
      setAuth,
      disconnect,
    },
  };

  return {
    client,
    channels,
    removeChannel,
    setAuth,
    disconnect,
    emit(event: 'INSERT' | 'UPDATE', payload: unknown, channelIndex = 0) {
      const ch = channels[channelIndex];
      if (!ch) throw new Error('No channel created');
      for (const listener of ch.listeners) {
        if (listener.type === 'postgres_changes' && listener.filter.event === event) {
          listener.callback(payload);
        }
      }
    },
    emitStatus(status: string, channelIndex = 0) {
      const ch = channels[channelIndex];
      if (!ch?.subscribeCallback) throw new Error('No subscribe callback');
      ch.subscribeCallback(status);
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('TravelRealtimeChannel & authenticated lifecycle', () => {
  it('uses the expected owner-scoped channel name, publication table, and owner_id filters', () => {
    const scope = makeTravelScope();
    const env = createFakeRealtimeEnv();
    const channel = new TravelRealtimeChannel({
      client: env.client,
      scope,
      onRevision: vi.fn(),
    });

    expect(buildTravelChannelName(scope)).toBe(`space:${scope.spaceId}:travel:${scope.userId}`);
    channel.connect();

    expect(env.channels).toHaveLength(1);
    const created = env.channels[0]!;
    expect(created.name).toBe(`space:${scope.spaceId}:travel:${scope.userId}`);
    expect(created.listeners).toHaveLength(2);
    expect(created.listeners[0]!.filter).toEqual({
      event: 'INSERT',
      schema: 'public',
      table: 'travel_sync_versions',
      filter: `owner_id=eq.${scope.userId}`,
    });
    expect(created.listeners[1]!.filter).toEqual({
      event: 'UPDATE',
      schema: 'public',
      table: 'travel_sync_versions',
      filter: `owner_id=eq.${scope.userId}`,
    });

    channel.disconnect();
    expect(env.removeChannel).toHaveBeenCalledTimes(1);
    expect(channel.isSubscribed()).toBe(false);
  });

  it('rejects malformed revisions and mismatched owner or space payloads', () => {
    const scope = makeTravelScope();
    const env = createFakeRealtimeEnv();
    const onRevision = vi.fn();

    const channel = new TravelRealtimeChannel({
      client: env.client,
      scope,
      onRevision,
      coalesceMs: 0,
    });
    channel.connect();

    // Malformed revisions
    for (const badRevision of [0, -1, 1.5, '3', null, undefined, Number.NaN]) {
      env.emit('UPDATE', {
        new: { owner_id: scope.userId, space_id: scope.spaceId, revision: badRevision },
      });
    }

    // Mismatched owner or space
    env.emit('UPDATE', {
      new: { owner_id: SYNTHETIC_OTHER_USER_ID, space_id: scope.spaceId, revision: 5 },
    });
    env.emit('UPDATE', {
      new: { owner_id: scope.userId, space_id: SYNTHETIC_ALT_SPACE_ID, revision: 6 },
    });

    expect(onRevision).not.toHaveBeenCalled();

    // Valid matching payload emits cleanly
    env.emit('INSERT', {
      new: { owner_id: scope.userId, space_id: scope.spaceId, revision: 2 },
    });
    expect(onRevision).toHaveBeenCalledTimes(1);
    expect(onRevision).toHaveBeenCalledWith(2);

    channel.disconnect();
  });

  it('coalesces rapid updates and ignores stale or duplicate versions', () => {
    const scope = makeTravelScope();
    const env = createFakeRealtimeEnv();
    const onRevision = vi.fn();

    const channel = new TravelRealtimeChannel({
      client: env.client,
      scope,
      onRevision,
      initialRevision: 3,
    });
    channel.connect();

    // Stale and equal versions are ignored
    env.emit('UPDATE', { new: { owner_id: scope.userId, space_id: scope.spaceId, revision: 2 } });
    env.emit('UPDATE', { new: { owner_id: scope.userId, space_id: scope.spaceId, revision: 3 } });
    vi.advanceTimersByTime(TRAVEL_REALTIME_COALESCE_MS + 50);
    expect(onRevision).not.toHaveBeenCalled();

    // Burst of revisions 4, 5, 6 coalesces into a single emission of 6
    env.emit('UPDATE', { new: { owner_id: scope.userId, space_id: scope.spaceId, revision: 4 } });
    env.emit('UPDATE', { new: { owner_id: scope.userId, space_id: scope.spaceId, revision: 5 } });
    env.emit('UPDATE', { new: { owner_id: scope.userId, space_id: scope.spaceId, revision: 6 } });
    expect(onRevision).not.toHaveBeenCalled();

    vi.advanceTimersByTime(TRAVEL_REALTIME_COALESCE_MS);
    expect(onRevision).toHaveBeenCalledTimes(1);
    expect(onRevision).toHaveBeenCalledWith(6);

    // Older revision arriving later is ignored
    env.emit('UPDATE', { new: { owner_id: scope.userId, space_id: scope.spaceId, revision: 5 } });
    vi.advanceTimersByTime(TRAVEL_REALTIME_COALESCE_MS);
    expect(onRevision).toHaveBeenCalledTimes(1);

    channel.disconnect();
  });

  it('refreshes upon subscription, recovers missed deletions via version reconciliation, and renews/cleans up tokens with fake timers', async () => {
    const scope = makeTravelScope();
    const env = createFakeRealtimeEnv();
    const trip1 = makeTravelTripSummary({ id: makeSyntheticUuid(1), revision: 1 });
    const trip2 = makeTravelTripSummary({ id: makeSyntheticUuid(2), revision: 1 });

    let serverRevision = 1;
    let serverRows = [trip1, trip2];

    const api: TravelApi = {
      scope: vi.fn(async () => scope),
      version: vi.fn(async () => serverRevision),
      page: vi.fn(async (s) => ({
        viewerId: s.userId,
        spaceId: s.spaceId,
        rows: serverRows,
        nextAfterId: null,
      })),
      detail: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      archiveCompleted: vi.fn(),
      unarchive: vi.fn(),
    };

    const store = createTravelStore({ api, getToday: () => '2026-12-28' });
    await store.getState().hydrate(scope);
    expect(Object.keys(store.getState().byId)).toHaveLength(2);

    // Simulate a missed deletion that happened on another device before Realtime subscribed
    serverRevision = 2;
    serverRows = [trip1];

    const baseNowMs = 1_700_000_000_000;
    vi.setSystemTime(baseNowMs);
    let tokenSeq = 0;

    const fetchToken = vi.fn(async (): Promise<RealtimeToken> => {
      tokenSeq += 1;
      return {
        accessToken: `token-${tokenSeq}`,
        expiresAt: Math.floor(Date.now() / 1000) + 120,
        userId: scope.userId,
        supabaseUrl: 'https://example.supabase.co',
        anonKey: 'anon-key',
      };
    });

    const controller = createTravelRealtimeController({
      scope,
      store,
      api,
      fetchToken,
      createSupabaseClient: () => env.client,
    });

    controller.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(fetchToken).toHaveBeenCalledTimes(1);
    expect(env.setAuth).toHaveBeenCalledWith('token-1');

    // Emit SUBSCRIBED -> triggers version reconciliation & refreshes away deleted trip2
    env.emitStatus('SUBSCRIBED');
    await vi.advanceTimersByTimeAsync(0);

    expect(store.getState().serverRevision).toBe(2);
    expect(Object.keys(store.getState().byId)).toEqual([trip1.id]);

    // Advance to foreground version poll interval (60s) -> checks lightweight version
    serverRevision = 3;
    serverRows = [];
    await vi.advanceTimersByTimeAsync(TRAVEL_VERSION_POLL_INTERVAL_MS);
    expect(store.getState().serverRevision).toBe(3);
    expect(Object.keys(store.getState().byId)).toEqual([]);

    // Advance past token renewal window (120s - 50s = 70s from start; 10s more)
    await vi.advanceTimersByTimeAsync(120_000 - TRAVEL_TOKEN_RENEW_BEFORE_EXPIRY_MS - TRAVEL_VERSION_POLL_INTERVAL_MS + 1000);
    expect(fetchToken).toHaveBeenCalledTimes(2);
    expect(env.setAuth).toHaveBeenCalledWith('token-2');

    // Stop controller -> removes channel, disconnects realtime, and stops all future timers
    controller.stop();
    expect(env.removeChannel).toHaveBeenCalledTimes(1);
    expect(env.disconnect).toHaveBeenCalledTimes(1);

    const callsAfterStop = fetchToken.mock.calls.length;
    await vi.advanceTimersByTimeAsync(300_000);
    expect(fetchToken).toHaveBeenCalledTimes(callsAfterStop);
  });
});
