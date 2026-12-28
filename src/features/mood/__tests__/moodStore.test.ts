import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EphemeralMoodRow } from '@/lib/supabase/client';
import { KISS_STREAK_WINDOW_MS, PET_STREAK_WINDOW_MS } from '../moodLadder';
import {
  EphemeralMoodRealtimeChannel,
  buildMoodsChannelName,
  type MoodRealtimeClient,
} from '../moodRealtime';
import { createMoodStore, type EphemeralMoodApi } from '../moodStore';

const SPACE_ID = '00000000-0000-4000-8000-000000000010';
const USER_A = '00000000-0000-4000-8000-000000000001';
const USER_B = '00000000-0000-4000-8000-000000000002';
const PET_1 = '00000000-0000-4000-8000-000000000099';

function makeRow(overrides: Partial<EphemeralMoodRow> = {}): EphemeralMoodRow {
  return {
    space_id: SPACE_ID,
    user_id: USER_A,
    mood_date: '2026-06-15',
    owner_today: '2026-06-15',
    owner_timezone: 'UTC',
    emoji: '☀️',
    source: 'manual',
    kiss_streak: 0,
    last_kiss_at: null,
    streak_expires_at: null,
    locked_at: null,
    pet_count: 0,
    pet_window_expires_at: null,
    updated_at: '2026-06-15T12:00:00.000Z',
    server_now: '2026-06-15T12:00:00.000Z',
    ...overrides,
  };
}

function makeMockRealtimeClient() {
  const postgresHandlers: Array<(payload: Record<string, unknown>) => void> = [];
  const broadcastHandlers: Array<(arg: { payload: unknown }) => void> = [];
  let subscribeCallback: ((status: string) => void) | null = null;
  const sent: Array<Record<string, unknown>> = [];

  const channel = {
    on: vi.fn((type: string, _filter: unknown, handler: (...args: unknown[]) => void) => {
      if (type === 'postgres_changes') {
        postgresHandlers.push(handler as (payload: Record<string, unknown>) => void);
      } else if (type === 'broadcast') {
        broadcastHandlers.push(handler as (arg: { payload: unknown }) => void);
      }
      return channel;
    }),
    subscribe: vi.fn((cb: (status: string) => void) => {
      subscribeCallback = cb;
      return channel;
    }),
    send: vi.fn(async (msg: Record<string, unknown>) => {
      sent.push(msg);
      return 'ok';
    }),
  };

  const client: MoodRealtimeClient = {
    channel: vi.fn(() => channel as never),
    removeChannel: vi.fn(async () => 'ok' as never),
  };

  return {
    client,
    channel,
    sent,
    emitStatus(status: string) {
      subscribeCallback?.(status);
    },
    emitPostgres(eventType: 'INSERT' | 'UPDATE', row: Record<string, unknown>) {
      for (const h of postgresHandlers) {
        h({ eventType, new: row });
      }
    },
    emitBroadcast(payload: unknown) {
      for (const h of broadcastHandlers) {
        h({ payload });
      }
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('moodStore — optimistic updates, rollback, timers & offline parity', () => {
  it('optimistically updates own mood, sends broadcast hint on success, and rolls back on RPC error', async () => {
    let nowMs = Date.parse('2026-06-15T12:00:00.000Z');
    const api: EphemeralMoodApi = {
      list: vi.fn(async () => [
        makeRow({ user_id: USER_A, emoji: '☕', updated_at: new Date(nowMs).toISOString() }),
      ]),
      set: vi.fn(async (_spaceId, emoji) =>
        makeRow({
          user_id: USER_A,
          emoji,
          updated_at: new Date(nowMs + 1000).toISOString(),
          server_now: new Date(nowMs + 1000).toISOString(),
        }),
      ),
      recordKiss: vi.fn(),
      recordPet: vi.fn(),
    };
    const store = createMoodStore({ api, localNow: () => nowMs });
    const sendMoodUpdated = vi.fn();
    store.getState().attachRealtime({ sendMoodUpdated });

    await store.getState().hydrate({ spaceId: SPACE_ID, userId: USER_A });
    expect(store.getState().moodsByUser[USER_A]?.emoji).toBe('☕');

    // Successful manual change
    const ok = await store.getState().setOwnMood('✨');
    expect(ok).toBe(true);
    expect(store.getState().moodsByUser[USER_A]?.emoji).toBe('✨');
    expect(sendMoodUpdated).toHaveBeenCalledTimes(1);

    // Reject invalid non-emoji text locally without calling RPC
    const bad = await store.getState().setOwnMood('hello');
    expect(bad).toBe(false);
    expect(api.set).toHaveBeenCalledTimes(1);
    expect(store.getState().moodsByUser[USER_A]?.emoji).toBe('✨');

    // RPC error rolls back to previous emoji ('✨')
    (api.set as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('network down'));
    const failed = await store.getState().setOwnMood('🔥');
    expect(failed).toBe(false);
    expect(store.getState().moodsByUser[USER_A]?.emoji).toBe('✨');
    expect(store.getState().notice).toContain('Could not update mood');

    // Clear resets to null
    nowMs += 5000;
    const cleared = await store.getState().setOwnMood(null);
    expect(cleared).toBe(true);
    expect(store.getState().moodsByUser[USER_A]?.emoji).toBeNull();

    store.getState().reset();
  });

  it('schedules a single timer that locks active streaks and clears stale days for BOTH self and partner', async () => {
    vi.useFakeTimers();
    const startMs = Date.parse('2026-06-15T23:55:00.000Z');
    vi.setSystemTime(startMs);

    const selfExpires = new Date(startMs + KISS_STREAK_WINDOW_MS).toISOString();
    const partnerExpires = new Date(startMs + 60_000).toISOString(); // Partner expires sooner!

    const api: EphemeralMoodApi = {
      list: vi.fn(async () => [
        makeRow({
          user_id: USER_A,
          mood_date: '2026-06-15',
          owner_today: '2026-06-15',
          owner_timezone: 'UTC',
          emoji: '💓',
          source: 'kiss_streak',
          kiss_streak: 8,
          streak_expires_at: selfExpires,
          server_now: new Date(startMs).toISOString(),
        }),
        makeRow({
          user_id: USER_B,
          mood_date: '2026-06-15',
          owner_today: '2026-06-15',
          owner_timezone: 'UTC',
          emoji: '🔞',
          source: 'kiss_streak',
          kiss_streak: 10,
          streak_expires_at: partnerExpires,
          server_now: new Date(startMs).toISOString(),
        }),
      ]),
      set: vi.fn(),
      recordKiss: vi.fn(),
      recordPet: vi.fn(),
    };

    const store = createMoodStore({ api, localNow: () => Date.now() });
    await store.getState().hydrate({ spaceId: SPACE_ID, userId: USER_A });

    expect(store.getState().moodsByUser[USER_A]?.source).toBe('kiss_streak');
    expect(store.getState().moodsByUser[USER_B]?.source).toBe('kiss_streak');

    // Advance 61 seconds -> partner locks automatically while self is still active!
    await vi.advanceTimersByTimeAsync(61_000);
    expect(store.getState().moodsByUser[USER_B]?.source).toBe('kiss_locked');
    expect(store.getState().moodsByUser[USER_B]?.emoji).toBe('🔞');
    expect(store.getState().moodsByUser[USER_B]?.kissStreak).toBe(0);
    expect(store.getState().moodsByUser[USER_A]?.source).toBe('kiss_streak');

    // Advance another 2 minutes -> self locks automatically on 💓!
    await vi.advanceTimersByTimeAsync(121_000);
    expect(store.getState().moodsByUser[USER_A]?.source).toBe('kiss_locked');
    expect(store.getState().moodsByUser[USER_A]?.emoji).toBe('💓');
    expect(store.getState().moodsByUser[USER_A]?.kissStreak).toBe(0);

    // Advance past UTC midnight (remaining ~2 minutes) -> BOTH roll over to null!
    await vi.advanceTimersByTimeAsync(130_000);
    expect(store.getState().moodsByUser[USER_A]?.emoji).toBeNull();
    expect(store.getState().moodsByUser[USER_B]?.emoji).toBeNull();

    store.getState().reset();
  });

  it('runs full local preview parity: kiss ladder, offline partner update, dedupe, and strict 3-min pet lift', async () => {
    let nowMs = Date.parse('2026-06-15T12:00:00.000Z');
    const store = createMoodStore({
      localNow: () => nowMs,
      getDeviceTimeZone: () => 'UTC',
    });

    await store.getState().hydrate({ spaceId: null, userId: USER_A });

    // Duplicate eventId only counts once
    await store.getState().recordKiss(USER_B, 'kiss-1');
    await store.getState().recordKiss(USER_B, 'kiss-1');
    expect(store.getState().moodsByUser[USER_A]?.kissStreak).toBe(1);
    expect(store.getState().moodsByUser[USER_A]?.emoji).toBe('😚');
    expect(store.getState().moodsByUser[USER_B]?.emoji).toBe('😚');

    // Advance to 10 (🔞) and 11 (🌶️)
    for (let i = 2; i <= 11; i += 1) {
      nowMs += 4_000;
      await store.getState().recordKiss(USER_B, `kiss-${i}`);
    }
    expect(store.getState().moodsByUser[USER_A]?.emoji).toBe('🌶️');
    expect(store.getState().moodsByUser[USER_B]?.emoji).toBe('🌶️');

    // Clear own mood and test strict 3-minute pet window
    await store.getState().setOwnMood(null);
    nowMs += 1_000;
    expect(await store.getState().recordPet(PET_1, 'pet-1')).toBe(false);
    nowMs += 100_000;
    expect(await store.getState().recordPet(PET_1, 'pet-2')).toBe(false);
    // Past original 3-min window -> does NOT lift, restarts at 1
    nowMs += PET_STREAK_WINDOW_MS - 90_000;
    expect(await store.getState().recordPet(PET_1, 'pet-3-late')).toBe(false);
    expect(store.getState().moodsByUser[USER_A]?.emoji).toBeNull();
    expect(store.getState().moodsByUser[USER_A]?.petCount).toBe(1);

    // 2 more pets inside the new 3-min window -> lifts to 🐾
    nowMs += 2_000;
    expect(await store.getState().recordPet(PET_1, 'pet-4')).toBe(false);
    nowMs += 2_000;
    expect(await store.getState().recordPet(PET_1, 'pet-5')).toBe(true);
    expect(store.getState().moodsByUser[USER_A]?.emoji).toBe('🐾');
    expect(store.getState().moodsByUser[USER_A]?.source).toBe('pet_lift');

    store.getState().reset();
  });
});

describe('EphemeralMoodRealtimeChannel & raw postgres_changes evaluation', () => {
  it('subscribes to space:<id>:moods, evaluates raw postgres rows for expiry & rollover for BOTH self and partner, rejects stale broadcasts, and refreshes on reconnect', async () => {
    const nowMs = Date.parse('2026-06-15T15:00:00.000Z');
    const api: EphemeralMoodApi = {
      list: vi.fn(async () => [
        makeRow({
          user_id: USER_A,
          owner_timezone: 'UTC',
          emoji: null,
          server_now: new Date(nowMs).toISOString(),
        }),
        makeRow({
          user_id: USER_B,
          owner_timezone: 'UTC',
          emoji: null,
          server_now: new Date(nowMs).toISOString(),
        }),
      ]),
      set: vi.fn(),
      recordKiss: vi.fn(),
      recordPet: vi.fn(),
    };
    const store = createMoodStore({ api, localNow: () => nowMs });
    await store.getState().hydrate({ spaceId: SPACE_ID, userId: USER_A });

    const mock = makeMockRealtimeClient();
    const channel = new EphemeralMoodRealtimeChannel({
      client: mock.client,
      spaceId: SPACE_ID,
      userId: USER_A,
      onRow: (row, source) => store.getState().applyRemoteRow(row, { source }),
      onSubscribed: () => void store.getState().refresh(),
    });
    expect(channel.getChannelName()).toBe(buildMoodsChannelName(SPACE_ID));
    expect(channel.getChannelName()).toBe(`space:${SPACE_ID}:moods`);

    channel.connect();
    store.getState().attachRealtime(channel);

    // SUBSCRIBED triggers authoritative refresh.
    mock.emitStatus('SUBSCRIBED');
    expect(channel.isSubscribed()).toBe(true);
    expect(api.list).toHaveBeenCalledTimes(2);

    // Raw postgres_changes row for partner whose streak_expires_at is ALREADY in the past:
    // client MUST lazily evaluate it to kiss_locked / kissStreak = 0!
    mock.emitPostgres('UPDATE', {
      space_id: SPACE_ID,
      user_id: USER_B,
      mood_date: '2026-06-15',
      emoji: '🍆',
      source: 'kiss_streak',
      kiss_streak: 13,
      streak_expires_at: '2026-06-15T14:50:00.000Z',
      locked_at: null,
      updated_at: '2026-06-15T14:47:00.000Z',
    });
    expect(store.getState().moodsByUser[USER_B]?.emoji).toBe('🍆');
    expect(store.getState().moodsByUser[USER_B]?.source).toBe('kiss_locked');
    expect(store.getState().moodsByUser[USER_B]?.kissStreak).toBe(0);

    // Raw postgres_changes row from YESTERDAY for self:
    // client MUST evaluate day rollover and expose null!
    mock.emitPostgres('UPDATE', {
      space_id: SPACE_ID,
      user_id: USER_A,
      mood_date: '2026-06-14',
      emoji: '☕',
      source: 'manual',
      kiss_streak: 0,
      updated_at: '2026-06-14T22:00:00.000Z',
    });
    expect(store.getState().moodsByUser[USER_A]?.emoji).toBeNull();

    // Newer authoritative update for partner, then older stale broadcast hint -> stale hint rejected!
    mock.emitPostgres('UPDATE', {
      space_id: SPACE_ID,
      user_id: USER_B,
      mood_date: '2026-06-15',
      emoji: '🎉',
      source: 'manual',
      kiss_streak: 0,
      updated_at: '2026-06-15T14:59:00.000Z',
    });
    expect(store.getState().moodsByUser[USER_B]?.emoji).toBe('🎉');

    mock.emitBroadcast({
      space_id: SPACE_ID,
      user_id: USER_B,
      mood_date: '2026-06-15',
      emoji: '😴',
      source: 'manual',
      kiss_streak: 0,
      updated_at: '2026-06-15T14:55:00.000Z',
    });
    expect(store.getState().moodsByUser[USER_B]?.emoji).toBe('🎉');

    // Reconnect (second SUBSCRIBED) refreshes authoritative state again.
    mock.emitStatus('SUBSCRIBED');
    expect(api.list).toHaveBeenCalledTimes(3);

    channel.disconnect();
    expect(channel.isSubscribed()).toBe(false);
    store.getState().reset();
  });
});
