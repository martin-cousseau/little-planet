import { act, createElement } from 'react';
import { GlobalWindow } from 'happy-dom';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { POST as supabaseProxyPost } from '../../../app/api/supabase/route';
import { useCoupleRealtime } from '@/components/useCoupleRealtime';
import { mount } from '@/features/shared/__tests__/dom';
import { SpeechBubbleOverlay } from '@/hud/SpeechBubbleOverlay';
import { loadCoupleSession } from '@/lib/coupleSession';
import { createCoupleSync } from '@/lib/coupleSync';
import {
  CoupleRealtimeManager,
  EPHEMERAL_TTL_MS,
  type ChatBroadcastPayload,
} from '@/lib/realtime/presence';
import { BUBBLE_TTL_MS, DEFAULT_OUTFIT, useWorldStore } from '@/store/worldStore';

/** In-memory Realtime hub grouped by channel name, supporting N users per room. */
const hub = vi.hoisted(() => {
  type Handler = (message: { key?: string; payload?: unknown }) => void;
  const channels = new Map<string, Set<FakeChannel>>();

  class FakeChannel {
    handlers: [string, string, Handler][] = [];
    tracked: unknown;
    constructor(
      readonly name: string,
      readonly key: string,
    ) {}
    on(type: string, { event }: { event: string }, handler: Handler) {
      this.handlers.push([type, event, handler]);
    }
    fire(type: string, event: string, message: Parameters<Handler>[0]) {
      for (const [t, e, handler] of this.handlers) {
        if (t === type && e === event) handler(message);
      }
    }
    presenceState() {
      const peers = channels.get(this.name) ?? new Set<FakeChannel>();
      return Object.fromEntries(
        [...peers].filter((m) => m.tracked).map((m) => [m.key, [m.tracked]]),
      );
    }
    subscribe(callback: (status: string) => void) {
      let room = channels.get(this.name);
      if (!room) {
        room = new Set();
        channels.set(this.name, room);
      }
      room.add(this);
      callback('SUBSCRIBED');
    }
    track(payload: unknown) {
      this.tracked = structuredClone(payload);
      const peers = channels.get(this.name) ?? new Set<FakeChannel>();
      for (const peer of peers) {
        peer.fire('presence', 'sync', {});
        peer.fire('presence', 'join', { key: this.key });
      }
    }
    send({ event, payload }: { event: string; payload: unknown }) {
      const peers = channels.get(this.name) ?? new Set<FakeChannel>();
      for (const peer of peers) {
        if (peer !== this) {
          peer.fire('broadcast', event, { payload: structuredClone(payload) });
        }
      }
    }
  }

  return {
    channels,
    FakeChannel,
    clear() {
      channels.clear();
    },
    getChannel(name: string, key: string): FakeChannel | undefined {
      const peers = channels.get(name);
      if (!peers) return undefined;
      return [...peers].find((peer) => peer.key === key);
    },
  };
});

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    realtime: { setAuth: vi.fn() },
    channel: (name: string, { config }: { config: { presence: { key: string } } }) =>
      new hub.FakeChannel(name, config.presence.key),
    removeChannel: (channel: InstanceType<typeof hub.FakeChannel>) => {
      hub.channels.get(channel.name)?.delete(channel);
    },
  }),
}));

const SITE = 'https://planet.example.com';
const UPSTREAM = 'https://project.example.test';
const SPACE_ID = '11111111-1111-4111-8111-111111111111';
const WORLD_ATRIUM = '22222222-2222-4222-8222-222222222222';
const WORLD_OTHER = '33333333-3333-4333-8333-333333333333';
const USER_A = '44444444-4444-4444-8444-444444444444';
const USER_B = '55555555-5555-4555-8555-555555555555';
const USER_C = '66666666-6666-4666-8666-666666666666';
const USER_D = '77777777-7777-4777-8777-777777777777';

type ApiCall = Record<string, unknown> & { action: string };

let domWindow: GlobalWindow | null = null;

function installDom(): GlobalWindow {
  const win = new GlobalWindow({ url: SITE });
  domWindow = win;
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('HTMLElement', win.HTMLElement);
  vi.stubGlobal('Node', win.Node);
  vi.stubGlobal('Event', win.Event);
  vi.stubGlobal('localStorage', win.localStorage);
  vi.stubGlobal('sessionStorage', win.sessionStorage);
  return win;
}

function makeFakeJwt(sub: string, secondsLeft = 3600): string {
  const claims = { sub, exp: Math.floor(Date.now() / 1000) + secondsLeft };
  return `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
}

function proxyPost(body: unknown, cookies: Record<string, string> = {}) {
  const request = new NextRequest(`${SITE}/api/supabase`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: SITE,
      host: 'planet.example.com',
    },
    body: JSON.stringify(body),
  });
  for (const [name, value] of Object.entries(cookies)) request.cookies.set(name, value);
  return supabaseProxyPost(request);
}

function connectPeer(
  userId: string,
  worldId: string,
  onChat?: (payload: ChatBroadcastPayload) => void,
  now = () => 10_000,
) {
  const manager = new CoupleRealtimeManager({
    spaceId: SPACE_ID,
    worldId,
    userId,
    displayName: 'Player',
    activity: 'idle',
    outfit: DEFAULT_OUTFIT,
    now,
    onChat,
  });
  manager.connect({
    supabaseUrl: UPSTREAM,
    supabaseAnonKey: 'anon-key-placeholder',
    accessToken: 'jwt-placeholder',
  });
  return manager;
}

function stubBackendFetch(calls: ApiCall[]) {
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as ApiCall;
    calls.push(body);
    if (body.action === 'rpc' && body.name === 'ensure_player_bootstrap') {
      return Response.json({
        user_id: USER_A,
        space_id: SPACE_ID,
        world_id: WORLD_ATRIUM,
      });
    }
    if (body.action === 'realtime_token') {
      return Response.json({
        accessToken: makeFakeJwt(USER_A),
        expiresAt: Math.floor(Date.now() / 1000) + 3600,
        userId: USER_A,
        supabaseUrl: UPSTREAM,
        anonKey: 'anon-key-placeholder',
      });
    }
    if (body.action === 'rest' && body.method === 'select' && body.table === 'space_members') {
      return Response.json([
        { user_id: USER_A, role: 'owner', partner_nickname: 'Star' },
        { user_id: USER_B, role: 'member', partner_nickname: null },
      ]);
    }
    if (body.action === 'rest' && body.method === 'select' && body.table === 'wardrobe_state') {
      return Response.json([
        { user_id: USER_A, equipped: {}, updated_at: '2026-01-01T00:00:00Z' },
        { user_id: USER_B, equipped: {}, updated_at: '2026-01-01T00:00:00Z' },
      ]);
    }
    if (body.action === 'rest' && body.method === 'select' && body.table === 'worlds') {
      return Response.json([{ id: WORLD_ATRIUM, space_id: SPACE_ID, slug: 'atrium', title: 'Atrium' }]);
    }
    return Response.json([]);
  });
}

beforeEach(() => {
  useWorldStore.getState().resetStore();
  hub.clear();
  vi.clearAllMocks();
});

afterEach(async () => {
  useWorldStore.getState().resetStore();
  hub.clear();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  if (domWindow) {
    await domWindow.happyDOM.close();
    domWindow = null;
  }
});

describe('ephemeral room chat — zero persistence', () => {
  it('never inserts/upserts into room_messages or chat_messages and never writes localStorage when sending chat', async () => {
    const win = installDom();
    const calls: ApiCall[] = [];
    stubBackendFetch(calls);

    const loaded = await loadCoupleSession();
    useWorldStore.getState().hydrateSession(loaded.session);
    calls.length = 0;

    const localSetSpy = vi.spyOn(win.localStorage, 'setItem');
    const sessionSetSpy = vi.spyOn(win.sessionStorage, 'setItem');
    const peerA = connectPeer(USER_A, WORLD_ATRIUM);
    const sync = createCoupleSync({
      channel: () => peerA,
      onError: vi.fn(),
    });

    sync.chatSent('coffee by the window?');
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Zero DB calls of any kind (no insert/upsert to room_messages, chat_messages, or any table)
    expect(calls).toEqual([]);
    expect(
      calls.some(
        (c) => c.table === 'room_messages' || c.table === 'chat_messages',
      ),
    ).toBe(false);

    // Zero writes to localStorage or sessionStorage
    expect(localSetSpy).not.toHaveBeenCalled();
    expect(sessionSetSpy).not.toHaveBeenCalled();
    expect(win.localStorage.length).toBe(0);
    expect(win.sessionStorage.length).toBe(0);

    // No in-memory chat history kept on the store
    expect('chatHistory' in useWorldStore.getState()).toBe(false);

    peerA.disconnect();
  });

  it('never fetches room_messages or chat_messages history when loading a room', async () => {
    const calls: ApiCall[] = [];
    stubBackendFetch(calls);

    const loaded = await loadCoupleSession();
    useWorldStore.getState().hydrateSession(loaded.session);

    const queriedTables = calls
      .filter((call) => call.action === 'rest')
      .map((call) => call.table);
    expect(queriedTables).not.toContain('room_messages');
    expect(queriedTables).not.toContain('chat_messages');
    expect(useWorldStore.getState().bubbles).toEqual([]);
    expect('chatHistory' in useWorldStore.getState()).toBe(false);
  });

  it('rejects room_messages select, insert, delete and chat_messages at the /api/supabase proxy', async () => {
    const upstreamFetch = vi.fn();
    vi.stubGlobal('fetch', upstreamFetch);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', UPSTREAM);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'publishable-placeholder');

    const cookies = { 'lp-access': makeFakeJwt(USER_A) };
    const requests = [
      { action: 'rest', method: 'select', table: 'room_messages' },
      {
        action: 'rest',
        method: 'insert',
        table: 'room_messages',
        values: {
          space_id: SPACE_ID,
          world_id: WORLD_ATRIUM,
          sender_id: USER_A,
          body: 'should never be stored',
          emote_id: null,
        },
      },
      {
        action: 'rest',
        method: 'delete',
        table: 'room_messages',
        filters: [{ column: 'sender_id', op: 'eq', value: USER_A }],
      },
      { action: 'rest', method: 'select', table: 'chat_messages' },
      {
        action: 'rest',
        method: 'insert',
        table: 'chat_messages',
        values: { body: 'should never be stored' },
      },
    ];

    for (const body of requests) {
      const response = await proxyPost(body, cookies);
      expect(response.status).toBe(400);
    }
    expect(upstreamFetch).not.toHaveBeenCalled();
  });
});

describe('ephemeral room chat — live broadcast to all users in the room', () => {
  it('delivers broadcast with worldId to every other user in the same room and excludes other rooms', () => {
    const receivedByB: ChatBroadcastPayload[] = [];
    const receivedByC: ChatBroadcastPayload[] = [];
    const receivedByD: ChatBroadcastPayload[] = [];

    const peerA = connectPeer(USER_A, WORLD_ATRIUM);
    const peerB = connectPeer(USER_B, WORLD_ATRIUM, (msg) => receivedByB.push(msg));
    const peerC = connectPeer(USER_C, WORLD_ATRIUM, (msg) => receivedByC.push(msg));
    const peerD = connectPeer(USER_D, WORLD_OTHER, (msg) => receivedByD.push(msg));

    const sent = peerA.sendChat('hello whole room!');
    expect(sent).not.toBeNull();
    expect(sent).toMatchObject({
      userId: USER_A,
      worldId: WORLD_ATRIUM,
      text: 'hello whole room!',
    });

    // Both B (partner) and C (non-partner third user in same room) receive it.
    expect(receivedByB).toHaveLength(1);
    expect(receivedByB[0]).toMatchObject({
      id: sent!.id,
      userId: USER_A,
      worldId: WORLD_ATRIUM,
      text: 'hello whole room!',
    });
    expect(receivedByC).toHaveLength(1);
    expect(receivedByC[0]).toMatchObject({
      id: sent!.id,
      userId: USER_A,
      worldId: WORLD_ATRIUM,
      text: 'hello whole room!',
    });

    // D in a different world does not receive it.
    expect(receivedByD).toHaveLength(0);

    peerA.disconnect();
    peerB.disconnect();
    peerC.disconnect();
    peerD.disconnect();
  });

  it('delivers partner and non-partner broadcasts through useCoupleRealtime, filters worldId, dedups by id, ignores own echo, and prunes after TTL', async () => {
    installDom();
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);

    const calls: ApiCall[] = [];
    stubBackendFetch(calls);

    // Hydrate USER_A whose linked partner is USER_B (USER_C is a non-partner user in the same room).
    useWorldStore.getState().hydrateSession({
      spaceId: SPACE_ID,
      worldId: WORLD_ATRIUM,
      userId: USER_A,
      partnerUserId: USER_B,
      partnerNickname: 'Star',
      spawnIndex: 0,
      worlds: [],
      localOutfit: DEFAULT_OUTFIT,
      partnerOutfit: DEFAULT_OUTFIT,
      wardrobes: {},
    });

    let realtimeRef: ReturnType<typeof useCoupleRealtime> | null = null;
    function RoomHarness() {
      realtimeRef = useCoupleRealtime(0);
      return createElement(SpeechBubbleOverlay);
    }

    const view = await mount(createElement(RoomHarness));
    // Flush async fetchRealtimeToken() microtasks so USER_A connects to the room channel.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const channelName = `space:${SPACE_ID}:world:${WORLD_ATRIUM}`;
    const channelA = hub.getChannel(channelName, USER_A);
    expect(channelA).toBeDefined();

    // 1. Partner (USER_B) broadcasts -> delivered to USER_A's store & overlay.
    const peerB = connectPeer(USER_B, WORLD_ATRIUM, undefined, () => Date.now());
    await act(async () => {
      peerB.sendChat('from partner');
    });
    expect(useWorldStore.getState().bubbles.map((b) => ({ playerId: b.playerId, text: b.text }))).toEqual([
      { playerId: USER_B, text: 'from partner' },
    ]);
    expect(document.body.textContent).toContain('from partner');

    // 2. Non-partner user (USER_C) in the SAME room broadcasts -> ALSO delivered!
    const peerC = connectPeer(USER_C, WORLD_ATRIUM, undefined, () => Date.now());
    await act(async () => {
      peerC.sendChat('from third user in room');
    });
    expect(useWorldStore.getState().bubbles.map((b) => ({ playerId: b.playerId, text: b.text }))).toEqual([
      { playerId: USER_B, text: 'from partner' },
      { playerId: USER_C, text: 'from third user in room' },
    ]);
    expect(document.body.textContent).toContain('from third user in room');

    // 3. Broadcast with a DIFFERENT worldId is filtered out; omitting worldId stays compatible.
    await act(async () => {
      channelA!.fire('broadcast', 'chat', {
        payload: {
          id: 'wrong-world-msg',
          userId: USER_C,
          displayName: 'Player',
          worldId: WORLD_OTHER,
          text: 'wrong room secret',
          createdAt: Date.now(),
          expiresAt: Date.now() + EPHEMERAL_TTL_MS,
        },
      });
      channelA!.fire('broadcast', 'chat', {
        payload: {
          id: 'legacy-no-world-id',
          userId: USER_C,
          displayName: 'Player',
          text: 'legacy payload ok',
          createdAt: Date.now(),
          expiresAt: Date.now() + EPHEMERAL_TTL_MS,
        },
      });
    });
    expect(useWorldStore.getState().bubbles.some((b) => b.text === 'wrong room secret')).toBe(false);
    expect(useWorldStore.getState().bubbles.some((b) => b.id === 'legacy-no-world-id')).toBe(true);

    // 4. Own echo (both local sendChat echo and channel broadcast echo) is ignored.
    await act(async () => {
      realtimeRef!.manager.current!.sendChat('my own broadcast');
      channelA!.fire('broadcast', 'chat', {
        payload: {
          id: 'own-network-echo',
          userId: USER_A,
          displayName: 'Player',
          worldId: WORLD_ATRIUM,
          text: 'my own network echo',
          createdAt: Date.now(),
          expiresAt: Date.now() + EPHEMERAL_TTL_MS,
        },
      });
    });
    expect(useWorldStore.getState().bubbles.some((b) => b.playerId === USER_A)).toBe(false);

    // 5. Duplicate broadcast with the same message id is deduplicated in the store.
    const dupPayload: ChatBroadcastPayload = {
      id: 'dup-broadcast-1',
      userId: USER_C,
      displayName: 'Player',
      worldId: WORLD_ATRIUM,
      text: 'say once',
      createdAt: Date.now(),
      expiresAt: Date.now() + EPHEMERAL_TTL_MS,
    };
    await act(async () => {
      channelA!.fire('broadcast', 'chat', { payload: dupPayload });
      channelA!.fire('broadcast', 'chat', { payload: dupPayload });
    });
    expect(useWorldStore.getState().bubbles.filter((b) => b.id === 'dup-broadcast-1')).toHaveLength(1);

    // 6. Bubbles stay visible just before TTL and are removed from memory & DOM after TTL (~6s).
    await act(async () => {
      vi.advanceTimersByTime(BUBBLE_TTL_MS - 1);
    });
    expect(useWorldStore.getState().bubbles.length).toBeGreaterThan(0);

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(useWorldStore.getState().bubbles).toEqual([]);
    expect(document.body.textContent).not.toContain('from third user in room');

    peerB.disconnect();
    peerC.disconnect();
    await view.unmount();
  });

  it('prunes bubbles from memory after TTL even if SpeechBubbleOverlay unmounts early', async () => {
    installDom();
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);

    const view = await mount(createElement(SpeechBubbleOverlay));
    await act(async () => {
      useWorldStore.getState().pushChatBubble({
        id: 'ephemeral-unmount-1',
        playerId: USER_C,
        text: 'will vanish without overlay',
      });
    });
    expect(useWorldStore.getState().bubbles).toHaveLength(1);
    expect(document.body.textContent).toContain('will vanish without overlay');

    // Unmount overlay after 1s — well before the 6s TTL expires.
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    await view.unmount();
    expect(useWorldStore.getState().bubbles).toHaveLength(1);

    // Advance past the remaining 5s TTL — store-level expiry still prunes it.
    await act(async () => {
      vi.advanceTimersByTime(BUBBLE_TTL_MS - 1000);
    });
    expect(useWorldStore.getState().bubbles).toEqual([]);
  });

  it('clears active bubbles immediately on world/hub switch, session switch, and sign-out', () => {
    const store = useWorldStore.getState;
    store().hydrateSession({
      spaceId: SPACE_ID,
      worldId: WORLD_ATRIUM,
      userId: USER_A,
      partnerUserId: USER_B,
      partnerNickname: null,
      spawnIndex: 0,
      worlds: [],
      localOutfit: DEFAULT_OUTFIT,
      partnerOutfit: DEFAULT_OUTFIT,
      wardrobes: {},
    });

    // Hub switch clears bubbles
    store().pushChatBubble({ playerId: USER_C, text: 'room 1 message' });
    expect(store().bubbles).toHaveLength(1);
    store().setCurrentHub('our-loft');
    expect(store().bubbles).toEqual([]);

    // Space/world session switch clears bubbles
    store().pushChatBubble({ playerId: USER_C, text: 'space 1 message' });
    expect(store().bubbles).toHaveLength(1);
    store().hydrateSession({
      spaceId: '88888888-8888-4888-8888-888888888888',
      worldId: WORLD_OTHER,
      userId: USER_A,
      partnerUserId: null,
      partnerNickname: null,
      spawnIndex: 0,
      worlds: [],
      localOutfit: DEFAULT_OUTFIT,
      partnerOutfit: DEFAULT_OUTFIT,
      wardrobes: {},
    });
    expect(store().bubbles).toEqual([]);

    // Sign-out (resetStore) clears bubbles
    store().pushChatBubble({ playerId: USER_A, text: 'before sign out' });
    expect(store().bubbles).toHaveLength(1);
    store().resetStore();
    expect(store().bubbles).toEqual([]);
  });
});
