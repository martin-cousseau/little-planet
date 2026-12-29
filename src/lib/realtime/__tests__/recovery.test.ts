import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoupleRealtimeManager } from '../presence';
import { DEFAULT_OUTFIT } from '@/store/worldStore';

type ChannelHandler = (message: { payload?: unknown }) => void;

interface FakeWorldChannel {
  name: string;
  status: (s: string) => void;
  tracks: { at: number; payload: { outfit: { hairStyle: string } } }[];
  broadcasts: { at: number; event: string; payload: unknown }[];
  handlers: [string, string, ChannelHandler][];
  emit: (type: string, event: string, payload: unknown) => void;
}

const room = vi.hoisted(() => {
  let hbSeq = 0;
  const state = {
    channels: [] as FakeWorldChannel[],
    heartbeatCallback: null as ((status: string) => void) | null,
    isConnected: true,
    pendingHeartbeatRef: null as string | null,
    heartbeatTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    sendHeartbeat: vi.fn(),
    connect: vi.fn(),
    setAuth: vi.fn(),
    removeChannel: vi.fn(),
    reset() {
      hbSeq = 0;
      state.channels.length = 0;
      state.heartbeatCallback = null;
      state.isConnected = true;
      state.pendingHeartbeatRef = null;
      if (state.heartbeatTimer !== undefined) {
        clearTimeout(state.heartbeatTimer);
        state.heartbeatTimer = undefined;
      }
      state.sendHeartbeat = vi.fn(() => {
        if (!state.isConnected) return Promise.resolve();
        if (state.pendingHeartbeatRef) {
          state.pendingHeartbeatRef = null;
          state.heartbeatCallback?.('timeout');
          return Promise.resolve();
        }
        state.pendingHeartbeatRef = `hb-${++hbSeq}`;
        state.heartbeatCallback?.('sent');
        return Promise.resolve();
      });
      state.connect = vi.fn();
      state.setAuth = vi.fn();
      state.removeChannel = vi.fn();
    },
    ackHeartbeat() {
      state.pendingHeartbeatRef = null;
      state.heartbeatCallback?.('ok');
    },
  };
  return state;
});

vi.mock('@supabase/supabase-js', () => ({
  createClient: (
    _url: string,
    _key: string,
    options?: { realtime?: { heartbeatCallback?: (status: string) => void } },
  ) => {
    room.heartbeatCallback = options?.realtime?.heartbeatCallback ?? null;
    const realtime = {
      setAuth: (...args: unknown[]) => room.setAuth(...args),
      isConnected: () => room.isConnected,
      connect: () => room.connect(),
      sendHeartbeat: () => room.sendHeartbeat(),
      get pendingHeartbeatRef() {
        return room.pendingHeartbeatRef;
      },
      get heartbeatTimer() {
        return room.heartbeatTimer;
      },
    };
    return {
      realtime,
      removeChannel: (ch: unknown) => room.removeChannel(ch),
      channel: (name: string) => {
        const entry: FakeWorldChannel = {
          name,
          status: () => {},
          tracks: [],
          broadcasts: [],
          handlers: [],
          emit(type: string, event: string, payload: unknown) {
            for (const [t, e, fn] of entry.handlers) {
              if (t === type && e === event) fn({ payload });
            }
          },
        };
        room.channels.push(entry);
        return {
          on(type: string, filter: { event: string }, handler: ChannelHandler) {
            entry.handlers.push([type, filter.event, handler]);
          },
          send({ event, payload }: { type: string; event: string; payload: unknown }) {
            entry.broadcasts.push({ at: Date.now(), event, payload: structuredClone(payload) });
          },
          presenceState: () => ({}),
          track: (payload: never) =>
            entry.tracks.push({ at: Date.now(), payload: structuredClone(payload) }),
          subscribe: (cb: (s: string) => void) => {
            entry.status = cb;
            cb('SUBSCRIBED');
          },
        };
      },
    };
  },
}));

const worlds = () => room.channels.filter((c) => c.name.includes(':world:'));

let manager: CoupleRealtimeManager;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(100_000);
  room.reset();
  manager = new CoupleRealtimeManager({
    spaceId: 's',
    worldId: 'w',
    userId: 'a',
    displayName: 'Player',
    activity: 'idle',
    outfit: DEFAULT_OUTFIT,
  });
  manager.connect({
    supabaseUrl: 'https://x.example.test',
    supabaseAnonKey: 'anon',
    accessToken: 'jwt',
  });
});

afterEach(() => {
  manager.disconnect();
  vi.useRealTimers();
});

describe('CoupleRealtimeManager recovery and presence rate limits', () => {
  it('joins the room again after the server closes its channel', () => {
    worlds()[0]!.status('CLOSED');
    expect(manager.getStatus()).toBe('error');
    vi.advanceTimersByTime(1_000);
    expect(worlds()).toHaveLength(2);
    expect(worlds()[1]!.tracks).toHaveLength(1);
    expect(manager.getStatus()).toBe('connected');
  });

  it('does not rejoin after its own disconnect', () => {
    const first = worlds()[0]!;
    manager.disconnect();
    first.status('CLOSED');
    vi.advanceTimersByTime(10_000);
    expect(worlds()).toHaveLength(1);
    expect(manager.getStatus()).toBe('offline-demo');
  });

  it('ignores stale callbacks from a replaced channel and never opens duplicate channels', () => {
    const first = worlds()[0]!;
    first.status('CLOSED');
    vi.advanceTimersByTime(1_000);
    expect(worlds()).toHaveLength(2);

    // Late callbacks on the closed channel must not open duplicates or overwrite status.
    first.status('CLOSED');
    first.status('CHANNEL_ERROR');
    vi.advanceTimersByTime(5_000);
    expect(worlds()).toHaveLength(2);
    expect(manager.getStatus()).toBe('connected');
  });

  it('backs off and stops rejoining on repeated server closes, then recovers on resume', () => {
    const expectedDelays = [1_000, 2_000, 5_000, 10_000, 30_000];
    for (let i = 0; i < expectedDelays.length; i++) {
      const delay = expectedDelays[i]!;
      worlds().at(-1)!.status('CLOSED');
      vi.advanceTimersByTime(delay - 1);
      expect(worlds()).toHaveLength(i + 1);
      vi.advanceTimersByTime(1);
      expect(worlds()).toHaveLength(i + 2);
    }

    // One more rapid close exhausts automatic retries so we do not spin in a rejoin loop.
    worlds().at(-1)!.status('CLOSED');
    vi.advanceTimersByTime(120_000);
    expect(worlds()).toHaveLength(expectedDelays.length + 1);
    expect(manager.getStatus()).toBe('error');

    // Returning to the page retries cleanly.
    manager.verifyConnection();
    expect(worlds()).toHaveLength(expectedDelays.length + 2);
    expect(manager.getStatus()).toBe('connected');

    // After staying subscribed for 10 s, backoff resets back to 1 s.
    vi.advanceTimersByTime(10_000);
    worlds().at(-1)!.status('CLOSED');
    vi.advanceTimersByTime(1_000);
    expect(worlds()).toHaveLength(expectedDelays.length + 3);
    expect(manager.getStatus()).toBe('connected');
  });

  it('stays within 5 Presence calls per 30 s while trying on outfits, broadcasts live, and ends on the last one', () => {
    for (let i = 0; i < 20; i++) {
      manager.sendOutfit('a', { ...DEFAULT_OUTFIT, hairStyle: `style-${i}` });
      vi.advanceTimersByTime(1_000);
    }
    const outfitBroadcasts = worlds()[0]!.broadcasts.filter((b) => b.event === 'outfit');
    expect(outfitBroadcasts).toHaveLength(20);
    expect((outfitBroadcasts.at(-1)!.payload as { outfit: { hairStyle: string } }).outfit.hairStyle).toBe('style-19');

    vi.advanceTimersByTime(32_000);
    const { tracks } = worlds()[0]!;
    for (const { at } of tracks) {
      expect(tracks.filter((t) => t.at >= at && t.at < at + 30_000).length).toBeLessThanOrEqual(5);
    }
    expect(tracks.at(-1)!.payload.outfit.hairStyle).toBe('style-19');
  });

  it('stays within 5 Presence calls per 30 s when dressed repeatedly by the partner', () => {
    for (let i = 0; i < 12; i++) {
      worlds()[0]!.emit('broadcast', 'outfit', {
        userId: 'b',
        targetUserId: 'a',
        outfit: { ...DEFAULT_OUTFIT, hairStyle: `partner-style-${i}` },
        rev: Date.now() + i + 1,
      });
      vi.advanceTimersByTime(1_000);
    }
    vi.advanceTimersByTime(32_000);
    const { tracks } = worlds()[0]!;
    for (const { at } of tracks) {
      expect(tracks.filter((t) => t.at >= at && t.at < at + 30_000).length).toBeLessThanOrEqual(5);
    }
    expect(tracks.at(-1)!.payload.outfit.hairStyle).toBe('partner-style-11');
  });
});

describe('CoupleRealtimeManager visibility probe (verifyConnection)', () => {
  it('probes a dead half-open socket on resume and forces reconnect after 2 s without a reply', () => {
    manager.verifyConnection();
    expect(room.sendHeartbeat).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1_999);
    expect(room.sendHeartbeat).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    expect(room.sendHeartbeat).toHaveBeenCalledTimes(2);
  });

  it('keeps a healthy socket open when the probe heartbeat receives an ok reply', () => {
    manager.verifyConnection();
    expect(room.sendHeartbeat).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(100);
    room.ackHeartbeat();

    vi.advanceTimersByTime(5_000);
    expect(room.sendHeartbeat).toHaveBeenCalledTimes(1);
  });

  it('waits for an in-flight heartbeat instead of immediately killing a healthy socket', () => {
    room.pendingHeartbeatRef = 'hb-in-flight';
    manager.verifyConnection();
    expect(room.sendHeartbeat).not.toHaveBeenCalled();

    vi.advanceTimersByTime(100);
    room.ackHeartbeat();

    vi.advanceTimersByTime(5_000);
    expect(room.sendHeartbeat).not.toHaveBeenCalled();
  });

  it('forces reconnect after 2 s when an already in-flight heartbeat gets no reply', () => {
    room.pendingHeartbeatRef = 'hb-stuck';
    manager.verifyConnection();
    expect(room.sendHeartbeat).not.toHaveBeenCalled();

    vi.advanceTimersByTime(2_000);
    expect(room.sendHeartbeat).toHaveBeenCalledTimes(1);
  });

  it('cancels a scheduled regular heartbeatTimer before probing so it cannot collide mid-RTT', () => {
    room.heartbeatTimer = setTimeout(() => {
      void room.sendHeartbeat();
    }, 50);

    manager.verifyConnection();
    expect(room.sendHeartbeat).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(100);
    // The cancelled 50 ms timer must not have fired while the probe was in flight.
    expect(room.sendHeartbeat).toHaveBeenCalledTimes(1);

    room.ackHeartbeat();
    vi.advanceTimersByTime(5_000);
    expect(room.sendHeartbeat).toHaveBeenCalledTimes(1);
  });

  it('does not overlap probes, and leaves a closed socket to the library', () => {
    manager.verifyConnection();
    manager.verifyConnection();
    expect(room.sendHeartbeat).toHaveBeenCalledTimes(1);

    room.ackHeartbeat();
    room.isConnected = false;
    manager.verifyConnection();
    vi.advanceTimersByTime(5_000);
    expect(room.sendHeartbeat).toHaveBeenCalledTimes(1);
    expect(room.connect).not.toHaveBeenCalled();
  });

  it('does not probe or reconnect after its own disconnect', () => {
    manager.verifyConnection();
    manager.disconnect();
    manager.verifyConnection();
    vi.advanceTimersByTime(5_000);
    expect(room.sendHeartbeat).toHaveBeenCalledTimes(1);
    expect(worlds()).toHaveLength(1);
  });
});
