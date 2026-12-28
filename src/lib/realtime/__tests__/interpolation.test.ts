import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clamp,
  lerpPosition,
  RemotePlayerInterpolator,
  type PositionSample,
} from '@/lib/realtime/interpolation';
import {
  buildWorldChannelName,
  CHAT_MAX_LENGTH,
  CoupleRealtimeManager,
  EPHEMERAL_TTL_MS,
  MOVE_MIN_INTERVAL_MS,
  type ChatBroadcastPayload,
  type EmoteBroadcastPayload,
  type MoveBroadcastPayload,
  type PresenceStatePayload,
} from '@/lib/realtime/presence';
import { DEFAULT_OUTFIT } from '@/store/worldStore';

describe('interpolation helpers & RemotePlayerInterpolator', () => {
  it('clamps numeric values into [min, max]', () => {
    expect(clamp(-5, 0, 1)).toBe(0);
    expect(clamp(0.4, 0, 1)).toBe(0.4);
    expect(clamp(2.5, 0, 1)).toBe(1);
  });

  it('linearly interpolates 3D positions and clamps t', () => {
    const a = { x: 2, y: 4, z: 0 };
    const b = { x: 6, y: 8, z: 2 };

    expect(lerpPosition(a, b, 0)).toEqual({ x: 2, y: 4, z: 0 });
    expect(lerpPosition(a, b, 0.5)).toEqual({ x: 4, y: 6, z: 1 });
    expect(lerpPosition(a, b, 1)).toEqual({ x: 6, y: 8, z: 2 });
    expect(lerpPosition(a, b, -0.5)).toEqual({ x: 2, y: 4, z: 0 });
    expect(lerpPosition(a, b, 1.5)).toEqual({ x: 6, y: 8, z: 2 });
  });

  it('smoothly interpolates 12 Hz position updates with 90ms render delay', () => {
    const interpolator = new RemotePlayerInterpolator({ interpolationDelayMs: 90 });

    const s1: PositionSample = {
      x: 0,
      y: 0,
      z: 0,
      dir: 'e',
      action: 'walk',
      seq: 1,
      timestamp: 1000,
    };
    const s2: PositionSample = {
      x: 1,
      y: 0,
      z: 0.5,
      dir: 'e',
      action: 'walk',
      seq: 2,
      timestamp: 1084,
    };
    const s3: PositionSample = {
      x: 2,
      y: 1,
      z: 1,
      dir: 'se',
      action: 'walk',
      seq: 3,
      timestamp: 1168,
    };

    expect(interpolator.pushSample(s1)).toBe(true);
    expect(interpolator.pushSample(s2)).toBe(true);
    expect(interpolator.pushSample(s3)).toBe(true);

    // renderTime = 1132 - 90 = 1042 -> midpoint between s1 (1000) and s2 (1084)
    const mid1 = interpolator.sample(1132);
    expect(mid1).not.toBeNull();
    expect(mid1?.x).toBeCloseTo(0.5, 5);
    expect(mid1?.y).toBeCloseTo(0, 5);
    expect(mid1?.z).toBeCloseTo(0.25, 5);
    expect(mid1?.dir).toBe('se');
    expect(mid1?.action).toBe('walk');

    // renderTime = 1216 - 90 = 1126 -> midpoint between s2 (1084) and s3 (1168)
    const mid2 = interpolator.sample(1216);
    expect(mid2?.x).toBeCloseTo(1.5, 5);
    expect(mid2?.y).toBeCloseTo(0.5, 5);
    expect(mid2?.z).toBeCloseTo(0.75, 5);

    // Once caught up beyond s3.timestamp + delay, settles cleanly at s3
    const end = interpolator.sample(1300);
    expect(end?.x).toBeCloseTo(2, 5);
    expect(end?.y).toBeCloseTo(1, 5);
    expect(end?.z).toBeCloseTo(1, 5);
  });

  it('rejects out-of-order and duplicate seq packets', () => {
    const interpolator = new RemotePlayerInterpolator();

    expect(
      interpolator.pushSample({
        x: 3,
        y: 3,
        z: 0,
        dir: 's',
        action: 'walk',
        seq: 10,
        timestamp: 2000,
      }),
    ).toBe(true);

    // Duplicate seq
    expect(
      interpolator.pushSample({
        x: 4,
        y: 3,
        z: 0,
        dir: 'e',
        action: 'walk',
        seq: 10,
        timestamp: 2050,
      }),
    ).toBe(false);

    // Older out-of-order seq
    expect(
      interpolator.pushSample({
        x: 2,
        y: 2,
        z: 0,
        dir: 'n',
        action: 'walk',
        seq: 8,
        timestamp: 1950,
      }),
    ).toBe(false);

    expect(interpolator.getLastSeq()).toBe(10);
    expect(interpolator.sample(2100)).toEqual({
      x: 3,
      y: 3,
      z: 0,
      dir: 's',
      action: 'walk',
    });
  });

  it('snaps immediately when a sample jumps beyond teleportThreshold', () => {
    const interpolator = new RemotePlayerInterpolator({
      interpolationDelayMs: 90,
      teleportThreshold: 6,
    });

    interpolator.pushSample({
      x: 1,
      y: 1,
      z: 0,
      dir: 'se',
      action: 'walk',
      seq: 1,
      timestamp: 1000,
    });

    // Jump 10 tiles across the room (> 6 threshold)
    interpolator.pushSample({
      x: 11,
      y: 1,
      z: 2,
      dir: 'nw',
      action: 'idle',
      seq: 2,
      timestamp: 1083,
    });

    // Even immediately after receiving seq 2, pose must snap rather than interpolate across tiles
    const pose = interpolator.sample(1090);
    expect(pose).toEqual({
      x: 11,
      y: 1,
      z: 2,
      dir: 'nw',
      action: 'idle',
    });
  });

  it('settles walk action to idle after >400ms without fresh samples while preserving sit', () => {
    const interpolator = new RemotePlayerInterpolator({ idleSettleMs: 400 });

    interpolator.pushSample({
      x: 5,
      y: 5,
      z: 0,
      dir: 'sw',
      action: 'walk',
      seq: 1,
      timestamp: 5000,
    });

    expect(interpolator.sample(5350)?.action).toBe('walk');
    expect(interpolator.sample(5400)?.action).toBe('walk');
    expect(interpolator.sample(5401)?.action).toBe('idle');

    // Non-walk actions like 'sit' stay intact past 400ms
    interpolator.pushSample({
      x: 5,
      y: 5,
      z: 0,
      dir: 'sw',
      action: 'sit',
      seq: 2,
      timestamp: 6000,
    });
    expect(interpolator.sample(7000)?.action).toBe('sit');
  });
});

describe('CoupleRealtimeManager (12 Hz throttle & offline-demo fallback)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('formats channel names as space:${spaceId}:world:${worldId}', () => {
    expect(buildWorldChannelName('couple-demo', 'university-atrium')).toBe(
      'space:couple-demo:world:university-atrium',
    );
  });

  it('operates cleanly in offline-demo fallback when credentials are missing', () => {
    const statuses: string[] = [];
    const chats: ChatBroadcastPayload[] = [];
    const emotes: EmoteBroadcastPayload[] = [];
    const presences: (PresenceStatePayload | null)[] = [];

    let now = 10_000;
    const manager = new CoupleRealtimeManager({
      spaceId: 'demo-space',
      worldId: 'university-atrium',
      userId: 'player-1',
      displayName: 'Alex',
      activity: 'studying',
      outfit: DEFAULT_OUTFIT,
      now: () => now,
      onStatusChange: (s) => statuses.push(s),
      onChat: (c) => chats.push(c),
      onEmote: (e) => emotes.push(e),
      onPartnerPresence: (p) => presences.push(p),
    });

    manager.connect();
    expect(manager.getStatus()).toBe('offline-demo');
    expect(manager.isOfflineDemo()).toBe(true);
    expect(statuses).toEqual(['offline-demo']);

    // Local chat echoes with 6s TTL and 140-char cap
    expect(manager.sendChat('   ')).toBeNull();
    const longMessage = 'a'.repeat(180);
    const sentChat = manager.sendChat(longMessage);
    expect(sentChat).not.toBeNull();
    expect(sentChat?.text.length).toBe(CHAT_MAX_LENGTH);
    expect(sentChat?.expiresAt).toBe(now + EPHEMERAL_TTL_MS);
    expect(chats).toHaveLength(1);

    // Local emote echoes
    now += 500;
    const sentEmote = manager.sendEmote('coffee');
    expect(sentEmote.emote).toBe('coffee');
    expect(sentEmote.expiresAt).toBe(now + EPHEMERAL_TTL_MS);
    expect(emotes).toHaveLength(1);

    // Simulated partner join and disconnect cleanup
    const partner = manager.simulatePartnerJoin({ displayName: 'Sam', activity: 'gym' });
    expect(partner.displayName).toBe('Sam');
    expect(presences[0]?.displayName).toBe('Sam');

    manager.disconnect();
    expect(presences[1]).toBeNull();
  });

  it('throttles outgoing move broadcasts to 12 Hz, 0 Hz when unchanged, with trailing flush', () => {
    vi.useFakeTimers();
    let clock = 1000;
    const broadcasts: MoveBroadcastPayload[] = [];

    const manager = new CoupleRealtimeManager({
      spaceId: 'demo-space',
      worldId: 'university-atrium',
      userId: 'player-1',
      displayName: 'Player 1',
      activity: 'idle',
      outfit: DEFAULT_OUTFIT,
      demoMode: true,
      now: () => clock,
      onLocalMoveBroadcast: (payload) => broadcasts.push(payload),
    });

    manager.connect();

    // First move sends immediately
    expect(
      manager.sendMove({ x: 1, y: 1, z: 0, dir: 'e', action: 'walk' }),
    ).toBe(true);
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]?.seq).toBe(1);

    // Identical pose does not send (0 Hz when unchanged)
    clock += 200;
    expect(
      manager.sendMove({ x: 1, y: 1, z: 0, dir: 'e', action: 'walk' }),
    ).toBe(false);
    expect(broadcasts).toHaveLength(1);

    // Burst of 3 updates within the 83.33ms 12 Hz window:
    // First sends immediately (elapsed 200ms >= 83.33ms), next two collapse into trailing flush.
    expect(
      manager.sendMove({ x: 2, y: 1, z: 0, dir: 'e', action: 'walk' }),
    ).toBe(true);
    expect(broadcasts).toHaveLength(2);

    clock += 20;
    expect(
      manager.sendMove({ x: 2.5, y: 1, z: 0, dir: 'e', action: 'walk' }),
    ).toBe(false);
    clock += 20;
    expect(
      manager.sendMove({ x: 3, y: 1, z: 0, dir: 'e', action: 'idle' }),
    ).toBe(false);
    expect(broadcasts).toHaveLength(2);

    // Advance past the 12 Hz interval so the trailing flush delivers the final stopped pose
    clock += Math.ceil(MOVE_MIN_INTERVAL_MS);
    vi.advanceTimersByTime(Math.ceil(MOVE_MIN_INTERVAL_MS));

    expect(broadcasts).toHaveLength(3);
    expect(broadcasts[2]).toMatchObject({
      x: 3,
      y: 1,
      z: 0,
      dir: 'e',
      action: 'idle',
      seq: 3,
    });

    // Subsequent repeated stopped poses remain at 0 Hz
    clock += 500;
    expect(
      manager.sendMove({ x: 3, y: 1, z: 0, dir: 'e', action: 'idle' }),
    ).toBe(false);
    expect(broadcasts).toHaveLength(3);

    manager.disconnect();
  });
});
