import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PartnerMotion } from '../partnerMotion';
import { CoupleRealtimeManager, type CoupleRealtimeCallbacks } from '../presence';
import { DEFAULT_OUTFIT, DEFAULT_PARTNER_OUTFIT } from '@/store/worldStore';

/** One in-memory room that behaves like a Realtime channel, without latency. */
const room = vi.hoisted(() => {
  type Handler = (message: { key?: string; payload?: unknown }) => void;
  const members = new Set<FakeChannel>();
  const options: { accessToken?: () => Promise<string | null> }[] = [];
  class FakeChannel {
    handlers: [string, string, Handler][] = [];
    tracked: unknown;
    /** Set to lose broadcasts to this client. */
    deaf = false;
    constructor(readonly key: string) {}
    on(type: string, { event }: { event: string }, handler: Handler) {
      this.handlers.push([type, event, handler]);
    }
    fire(type: string, event: string, message: Parameters<Handler>[0]) {
      for (const [t, e, handler] of this.handlers) if (t === type && e === event) handler(message);
    }
    presenceState() {
      return Object.fromEntries([...members].filter((m) => m.tracked).map((m) => [m.key, [m.tracked]]));
    }
    subscribe(callback: (status: string) => void) {
      members.add(this);
      callback('SUBSCRIBED');
    }
    track(payload: unknown) {
      this.tracked = structuredClone(payload);
      for (const member of members) {
        member.fire('presence', 'sync', {});
        member.fire('presence', 'join', { key: this.key });
      }
    }
    send({ event, payload }: { event: string; payload: unknown }) {
      for (const member of members) {
        if (member !== this && !member.deaf) member.fire('broadcast', event, { payload: structuredClone(payload) });
      }
    }
  }
  return { members, options, FakeChannel };
});

vi.mock('@supabase/supabase-js', () => ({
  createClient: (_url: string, _key: string, options: (typeof room.options)[number]) => {
    room.options.push(options);
    return {
      realtime: { setAuth: vi.fn() },
      channel: (_name: string, { config }: { config: { presence: { key: string } } }) =>
        new room.FakeChannel(config.presence.key),
      removeChannel: (channel: InstanceType<typeof room.FakeChannel>) => room.members.delete(channel),
    };
  },
}));

function join(userId: string, callbacks: CoupleRealtimeCallbacks = {}, outfitRev = 0, now = () => 5000) {
  const manager = new CoupleRealtimeManager({
    spaceId: 's', worldId: 'w', userId, displayName: 'Player', activity: 'idle',
    outfit: userId === 'a' ? DEFAULT_OUTFIT : DEFAULT_PARTNER_OUTFIT, outfitRev, now, ...callbacks,
  });
  manager.connect({ supabaseUrl: 'https://x.example.test', supabaseAnonKey: 'anon', accessToken: 'jwt' });
  return manager;
}
const member = (key: string) => [...room.members].find((m) => m.key === key)!;
const styled = { ...DEFAULT_OUTFIT, top: 'denim-overshirt' };

beforeEach(() => {
  room.members.clear();
  room.options.length = 0;
});

describe('CoupleRealtimeManager between two clients', () => {
  it('answers Realtime’s token requests with the newest in-memory JWT', async () => {
    const manager = join('a');
    expect(await room.options[0]!.accessToken!()).toBe('jwt');
    manager.setAccessToken('jwt-2');
    expect(await room.options[0]!.accessToken!()).toBe('jwt-2');
  });

  it('shows a change to either avatar on the other client', () => {
    const onOutfit = vi.fn();
    const onPartnerPresence = vi.fn();
    const a = join('a');
    join('b', { onOutfit, onPartnerPresence });
    a.sendOutfit('b', styled);
    expect(onOutfit).toHaveBeenLastCalledWith(expect.objectContaining({ targetUserId: 'b', outfit: styled }));
    // The dressed player now also announces the outfit.
    expect(member('b').tracked).toMatchObject({ outfit: styled });
    // Presence gets there first here, so the broadcast is a duplicate.
    a.sendOutfit('a', styled);
    expect(onPartnerPresence).toHaveBeenLastCalledWith(expect.objectContaining({ userId: 'a', outfit: styled }));
    expect(onOutfit).toHaveBeenCalledOnce();
  });

  it('does not let stale presence undo a newer outfit, and delivers what was missed', () => {
    const onPartnerPresence = vi.fn();
    const onOutfit = vi.fn();
    const a = join('a', { onPartnerPresence });
    join('b', { onOutfit });
    member('b').deaf = true;
    a.sendOutfit('b', styled);
    expect(onOutfit).not.toHaveBeenCalled();
    member('b').deaf = false;
    // Any later sync still carries the old outfit of b.
    member('b').track(member('b').tracked);
    expect(onPartnerPresence.mock.calls.at(-1)![0].outfit).toEqual(styled);
    expect(onOutfit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ outfit: styled }));
    expect(member('b').tracked).toMatchObject({ outfit: styled });
  });

  it('applies changes from a client whose clock runs behind', () => {
    const onOutfit = vi.fn();
    join('b', { onOutfit }, 9000);
    const slow = join('a', {}, 0, () => 100);
    slow.sendOutfit('b', styled);
    expect(onOutfit).toHaveBeenCalledOnce();
  });

  it('ignores malformed outfits', () => {
    const onOutfit = vi.fn();
    join('a');
    join('b', { onOutfit });
    member('a').send({ event: 'outfit', payload: { userId: 'a', targetUserId: 'b', rev: 1e15, outfit: { top: 1 } } });
    expect(onOutfit).not.toHaveBeenCalled();
  });

  it('tells a newcomer where a standing player is', () => {
    const onPartnerMove = vi.fn();
    const a = join('a');
    a.sendMove({ x: 3, y: 4, z: 0, dir: 's', action: 'idle' });
    join('b', { onPartnerMove });
    expect(onPartnerMove).toHaveBeenCalledWith(expect.objectContaining({ x: 3, y: 4 }));
  });
});

describe('PartnerMotion', () => {
  const at = (seq: number, timestamp: number, x: number) =>
    ({ seq, timestamp, x, y: 0, z: 0, dir: 'e', action: 'walk' }) as const;

  it.each([-60_000, 0, 60_000])('walks smoothly with a partner clock that is off by %i ms', (skew) => {
    const motion = new PartnerMotion();
    for (let i = 0; i < 10; i++) motion.receive(at(i + 1, 1000 + i * 100 + skew, i * 0.3), 1040 + i * 100);
    // 90 ms behind the last arrival at 1940.
    expect(motion.sample(1940)).toMatchObject({ action: 'walk' });
    expect(motion.sample(1940)!.x).toBeCloseTo(2.7 - 0.27);
  });

  it('drops late packets but follows a partner who reloaded', () => {
    const motion = new PartnerMotion();
    motion.receive(at(50, 1000, 1), 1000);
    expect(motion.receive(at(49, 950, 0), 1010)).toBe(false);
    expect(motion.receive(at(1, 3000, 5), 3000)).toBe(true);
    expect(motion.sample(3100)!.x).toBe(5);
  });

  it('recovers when the partner’s clock is set back', () => {
    const motion = new PartnerMotion();
    motion.receive(at(1, 100_000, 0), 100_000);
    motion.receive(at(2, 200_000, 1), 200_000);
    motion.receive(at(3, 190_000, 2), 200_100);
    motion.receive(at(4, 190_100, 2.3), 200_200);
    expect(motion.sample(200_290)!.x).toBeCloseTo(2.3);
  });
});
