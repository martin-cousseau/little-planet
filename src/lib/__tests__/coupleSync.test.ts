import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCoupleSession } from '@/lib/coupleSession';
import { createCoupleSync } from '@/lib/coupleSync';
import { isNotConfigured, getCurrentUser } from '@/lib/supabase/client';
import { DEFAULT_OUTFIT, useWorldStore } from '@/store/worldStore';

type Call = Record<string, unknown> & { action: string };
const store = useWorldStore.getState;
const me = 'me-id';
const partner = 'partner-id';
let calls: Call[];
let respond: (call: Call) => unknown;

/** Answers like the /api/supabase proxy. Throwing a Response makes it the reply. */
function backend(call: Call): unknown {
  if (call.action === 'rpc' && call.name === 'ensure_player_bootstrap') {
    return { user_id: me, space_id: 'space', world_id: 'world' };
  }
  if (call.action === 'rpc' && call.name === 'update_member_outfit') {
    const args = call.args as {
      p_space_id: string;
      p_target_user_id: string;
      p_outfit: Record<string, unknown>;
    };
    const existing = store().wardrobes[args.p_target_user_id] ?? {};
    return [
      {
        user_id: args.p_target_user_id,
        space_id: args.p_space_id,
        equipped: { ...existing, ...args.p_outfit },
        presets: [],
        updated_at: '2026-01-03T00:00:00Z',
      },
    ];
  }
  if (call.action === 'set_partner_nickname') return { partnerNickname: call.nickname };
  if (call.method !== 'select') return [{}];
  if (call.table === 'space_members') {
    return [
      { user_id: me, role: 'owner', joined_at: '2026-01-01T00:00:00Z', partner_nickname: 'Baby' },
      {
        user_id: partner,
        role: 'member',
        joined_at: '2026-01-01T00:01:00Z',
        partner_nickname: 'Private to them',
      },
    ];
  }
  if (call.table === 'wardrobe_state') {
    return [
      { user_id: partner, equipped: { top: 'denim-overshirt' }, updated_at: '2026-01-02T00:00:00Z' },
      { user_id: me, equipped: { body: 'neutral', top: 'espresso-tee' }, updated_at: '2026-01-01T00:00:00Z' },
    ];
  }
  if (call.table === 'profiles') return [];
  return [{ id: 'world' }];
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const channel = { sendChat: vi.fn(), sendEmote: vi.fn(), sendOutfit: vi.fn(), seedOutfit: vi.fn() };
const onError = vi.fn();
const rpcSaves = () => calls.filter((call) => call.action === 'rpc' && call.name === 'update_member_outfit');
const restUpdates = () => calls.filter((call) => call.method === 'update');

beforeEach(() => {
  store().resetStore();
  vi.clearAllMocks();
  calls = [];
  respond = backend;
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const call = JSON.parse(String(init.body)) as Call;
    calls.push(call);
    try {
      return Response.json(await respond(call));
    } catch (error) {
      if (error instanceof Response) return error;
      throw error;
    }
  });
});
afterEach(() => vi.unstubAllGlobals());

async function signIn() {
  const loaded = await loadCoupleSession();
  store().hydrateSession(loaded.session);
  calls = [];
  return { loaded, sync: createCoupleSync({ channel: () => channel, onError }) };
}

describe('loadCoupleSession', () => {
  it('hydrates both outfits, revisions and only this player’s nickname', async () => {
    const { loaded } = await signIn();
    expect(loaded.outfitRev).toBe(Date.parse('2026-01-01T00:00:00Z'));
    expect(loaded.outfitRevs).toEqual({
      [me]: Date.parse('2026-01-01T00:00:00Z'),
      [partner]: Date.parse('2026-01-02T00:00:00Z'),
    });
    expect(store()).toMatchObject({
      spaceId: 'space', worldId: 'world', userId: me, partnerUserId: partner, partnerNickname: 'Baby',
      localPlayer: { outfit: { ...DEFAULT_OUTFIT, top: 'espresso-tee' } },
      partner: { outfit: { ...DEFAULT_OUTFIT, top: 'denim-overshirt' } },
    });
  });

  it('works before the partner has joined', async () => {
    respond = (call) => (call.table === 'space_members'
      ? [{ user_id: me, role: 'owner', joined_at: '2026-01-01T00:00:00Z', partner_nickname: null }]
      : backend(call));
    await signIn();
    expect(store()).toMatchObject({ partnerUserId: null, partnerNickname: 'Partner' });
  });
});

describe('isNotConfigured', () => {
  it('tells a missing setup from an outage', async () => {
    const fail = (code?: string) => () => {
      throw Response.json({ error: { message: 'x', code } }, { status: 503 });
    };
    respond = fail('SUPABASE_NOT_CONFIGURED');
    expect(await getCurrentUser().catch(isNotConfigured)).toBe(true);
    respond = fail();
    expect(await getCurrentUser().catch(isNotConfigured)).toBe(false);
  });
});

describe('createCoupleSync', () => {
  it.each([['me', me], ['partner', partner]] as const)(
    'broadcasts and saves an outfit via update_member_outfit RPC for %s',
    async (target, userId) => {
      const { sync } = await signIn();
      const outfit = { ...DEFAULT_OUTFIT, top: 'terracotta-hoodie' };
      sync.outfitChanged(outfit, target);
      await settle();
      expect(channel.sendOutfit).toHaveBeenCalledExactlyOnceWith(userId, outfit);
      expect(rpcSaves()).toHaveLength(1);
      expect(rpcSaves()[0]).toMatchObject({
        action: 'rpc',
        name: 'update_member_outfit',
        args: {
          p_space_id: 'space',
          p_target_user_id: userId,
          p_outfit: outfit,
        },
      });
      // Unknown keys like `body: 'neutral'` remain preserved in the returned equipped cache.
      if (target === 'me') {
        expect(store().wardrobes[me]).toMatchObject({ body: 'neutral', top: 'terracotta-hoodie' });
      }
      expect(channel.seedOutfit).toHaveBeenCalledOnce();
    },
  );

  it('falls back to saveWardrobeState only when update_member_outfit RPC is missing (404 / PGRST202)', async () => {
    const { sync } = await signIn();
    respond = (call) => {
      if (call.action === 'rpc' && call.name === 'update_member_outfit') {
        throw Response.json({ error: { message: 'missing', code: 'PGRST202' } }, { status: 404 });
      }
      return backend(call);
    };
    const outfit = { ...DEFAULT_OUTFIT, top: 'sage-knit' };
    sync.outfitChanged(outfit, 'partner');
    await settle();
    expect(rpcSaves()).toHaveLength(1);
    expect(restUpdates()).toHaveLength(1);
    expect(restUpdates()[0]).toMatchObject({
      table: 'wardrobe_state',
      values: { equipped: outfit },
      filters: [{ column: 'space_id', value: 'space' }, { column: 'user_id', value: partner }],
    });
    expect(onError).not.toHaveBeenCalled();
  });

  it('stores the last of several quick changes, never two at once', async () => {
    const { sync } = await signIn();
    let running = 0;
    respond = async (call) => {
      expect(++running).toBe(1);
      await settle();
      running--;
      return backend(call);
    };
    for (const top of ['sage-knit', 'espresso-tee', 'oat-turtleneck']) {
      sync.outfitChanged({ ...DEFAULT_OUTFIT, top }, 'partner');
    }
    await vi.waitFor(() => expect(rpcSaves()).toHaveLength(2));
    await settle();
    await settle();
    expect(rpcSaves().at(-1)).toMatchObject({
      args: { p_outfit: { top: 'oat-turtleneck' } },
    });
    expect(channel.sendOutfit).toHaveBeenCalledTimes(3);
  });

  it('saves a rename without broadcasting it, and blank as null', async () => {
    const { sync } = await signIn();
    store().setPartnerNickname('Moon');
    sync.partnerRenamed();
    await settle();
    store().setPartnerNickname('');
    sync.partnerRenamed();
    await settle();
    expect(calls).toEqual([
      { action: 'set_partner_nickname', spaceId: 'space', nickname: 'Moon' },
      { action: 'set_partner_nickname', spaceId: 'space', nickname: null },
    ]);
    for (const send of Object.values(channel)) expect(send).not.toHaveBeenCalled();
  });

  it('returns to the stored nickname when saving fails', async () => {
    const { sync } = await signIn();
    respond = () => {
      throw new Response(null, { status: 500 });
    };
    store().setPartnerNickname('Moon');
    sync.partnerRenamed();
    expect(store().partnerNickname).toBe('Moon');
    await settle();
    expect(store().partnerNickname).toBe('Baby');
    expect(onError).toHaveBeenCalledOnce();
  });

  it('sends and stores chat and emotes', async () => {
    const { sync } = await signIn();
    sync.chatSent('coffee?');
    sync.emoteSent('heart');
    await settle();
    expect(channel.sendChat).toHaveBeenCalledWith('coffee?');
    expect(channel.sendEmote).toHaveBeenCalledWith('heart');
    const row = { space_id: 'space', world_id: 'world', sender_id: me };
    expect(calls.map((call) => call.values)).toEqual([
      { ...row, body: 'coffee?', emote_id: null },
      { ...row, body: '💛', emote_id: 'heart' },
    ]);
  });

  it('makes no request in the local preview', async () => {
    const sync = createCoupleSync({ channel: () => null, onError });
    sync.outfitChanged(DEFAULT_OUTFIT, 'me');
    sync.outfitChanged(DEFAULT_OUTFIT, 'partner');
    sync.partnerRenamed();
    sync.chatSent('hi');
    sync.emoteSent('wave');
    await settle();
    expect(calls).toEqual([]);
  });
});
