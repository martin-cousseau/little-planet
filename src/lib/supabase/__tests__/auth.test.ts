import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as cron } from '../../../../app/api/cron/daily/route';
import { POST } from '../../../../app/api/supabase/route';
import { localDateInTimeZone } from '../../localDate';
import {
  getDailyCheckinRewardStatus,
  getSpaceWardrobes,
  saveWardrobeState,
  setPartnerNickname,
  updateMemberOutfit,
} from '../client';

vi.mock('server-only', () => ({}));

const site = 'https://planet.example.com';
const upstream = 'https://project.example.test';
const userId = '11111111-1111-4111-8111-111111111111';
const partnerId = '22222222-2222-4222-8222-222222222222';
const spaceId = '33333333-3333-4333-8333-333333333333';
const user = { id: userId, email: 'player@example.com' };
const network = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

function jwt(secondsLeft: number, tag = 'a'): string {
  const claims = { sub: userId, exp: Math.floor(Date.now() / 1000) + secondsLeft, tag };
  return `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
}
const session = (access = jwt(3600, 'new')) => ({
  access_token: access,
  refresh_token: 'refresh-2',
  expires_in: 3600,
  user,
});

function post(body: unknown, cookies: Record<string, string> = {}, headers: HeadersInit = {}) {
  const request = new NextRequest(`${site}/api/supabase`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: site, host: 'planet.example.com', ...headers },
    body: JSON.stringify(body),
  });
  for (const [name, value] of Object.entries(cookies)) request.cookies.set(name, value);
  return POST(request);
}

/** Queues upstream answers in call order. */
function answer(...values: { status?: number; body: unknown }[]) {
  for (const { status = 200, body } of values) {
    network.mockResolvedValueOnce(Response.json(body, { status }));
  }
}
const sent = (index: number) => {
  const [url, init] = network.mock.calls[index]!;
  return {
    url: decodeURIComponent(url),
    method: init.method,
    headers: init.headers as Record<string, string>,
    body: init.body ? JSON.parse(init.body as string) : undefined,
  };
};

beforeEach(() => {
  vi.stubGlobal('fetch', network);
  for (const name of [
    'SUPABASE_URL',
    'SUPABASE_ANON_KEY',
    'NEXT_PUBLIC_SUPABASE_ANON_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
  ]) {
    vi.stubEnv(name, '');
  }
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', upstream);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'publishable');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  network.mockReset();
});

describe('email OTP', () => {
  it('never lets the OTP endpoint create a user', async () => {
    answer({ body: {} });
    const response = await post({ action: 'send_otp', email: 'player@example.com' });
    expect(response.status).toBe(200);
    expect(sent(0).url).toBe(`${upstream}/auth/v1/otp`);
    expect(sent(0).body).toEqual({ email: 'player@example.com', create_user: false });
  });

  it('answers unknown addresses exactly like invited ones', async () => {
    answer(
      { body: {} },
      { status: 422, body: { error_code: 'otp_disabled', msg: 'Signups not allowed for otp' } },
    );
    const known = await post({ action: 'send_otp', email: 'player@example.com' });
    const unknown = await post({ action: 'send_otp', email: 'stranger@example.com' });
    expect(unknown.status).toBe(known.status);
    expect(await unknown.json()).toEqual(await known.json());
  });

  it('still reports rate limits', async () => {
    answer({ status: 429, body: { error_code: 'over_email_send_rate_limit', msg: 'slow down' } });
    expect((await post({ action: 'send_otp', email: 'player@example.com' })).status).toBe(429);
  });

  it('sets HttpOnly SameSite=Lax cookies and keeps tokens out of the body', async () => {
    const issued = session();
    answer({ body: issued });
    const response = await post({ action: 'verify_otp', email: 'player@example.com', code: '123456' });
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ user });
    expect(text).not.toContain(issued.access_token);
    const cookies = response.headers.getSetCookie();
    expect(cookies).toHaveLength(2);
    for (const cookie of cookies) {
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=lax/i);
      expect(cookie).not.toMatch(/Secure/i);
    }
  });

  it('marks cookies Secure in production', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    answer({ body: session() });
    const response = await post({ action: 'verify_otp', email: 'player@example.com', code: '123456' });
    for (const cookie of response.headers.getSetCookie()) expect(cookie).toMatch(/Secure/i);
  });

  it.each(['12345', '1234567', 'abcdef'])('rejects the malformed code %s locally', async (code) => {
    const response = await post({ action: 'verify_otp', email: 'player@example.com', code });
    expect(response.status).toBe(400);
    expect(network).not.toHaveBeenCalled();
  });
});

describe('request validation', () => {
  const cookies = { 'lp-access': jwt(3600) };
  const filters = [{ column: 'id', op: 'eq', value: userId }];

  it.each([
    ['an unknown action', { action: 'admin' }],
    ['a table outside the allowlist', { action: 'rest', method: 'select', table: 'passkey_credentials' }],
    ['another schema', { action: 'rest', method: 'select', table: 'auth.users' }],
    ['writing the ledger', { action: 'rest', method: 'insert', table: 'coin_ledger', values: { delta: 1 } }],
    ['joining a space directly', { action: 'rest', method: 'insert', table: 'space_members', values: { role: 'owner' } }],
    ['deleting a wardrobe', { action: 'rest', method: 'delete', table: 'wardrobe_state', filters }],
    ['reading ephemeral room messages', { action: 'rest', method: 'select', table: 'room_messages' }],
    ['writing ephemeral room messages', { action: 'rest', method: 'insert', table: 'room_messages', values: { body: 'x' } }],
    ['an unfiltered update', { action: 'rest', method: 'update', table: 'pets', values: { name: 'x' }, filters: [] }],
    ['a direct pet insert', { action: 'rest', method: 'insert', table: 'pets', values: { name: 'x' } }],
    ['a direct pet delete', { action: 'rest', method: 'delete', table: 'pets', filters }],
    ['an unfiltered delete', { action: 'rest', method: 'delete', table: 'worlds' }],
    ['an embedded resource', { action: 'rest', method: 'select', table: 'worlds', columns: ['spaces(*)'] }],
    ['a logic tree as a column', { action: 'rest', method: 'select', table: 'worlds', filters: [{ column: 'or', op: 'eq', value: 'x' }] }],
    ['a second select parameter', { action: 'rest', method: 'select', table: 'worlds', filters: [{ column: 'select', op: 'eq', value: 'x' }] }],
    ['an unknown key', { action: 'rest', method: 'select', table: 'worlds', path: '/auth/v1/user' }],
    ['an RPC outside the allowlist', { action: 'rpc', name: 'consume_webauthn_challenge', args: {} }],
    ['an unknown RPC argument', { action: 'rpc', name: 'ensure_player_bootstrap', args: { p_user: userId } }],
  ])('rejects %s before calling Supabase', async (_name, body) => {
    expect((await post(body, cookies)).status).toBe(400);
    expect(network).not.toHaveBeenCalled();
  });

  it('rejects cross-origin and non-JSON requests', async () => {
    const body = { action: 'session' };
    expect((await post(body, cookies, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(body, cookies, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await post(body, cookies, { 'content-type': 'text/plain' })).status).toBe(415);
    expect(network).not.toHaveBeenCalled();
  });
});

describe('data requests', () => {
  it('builds a filtered query and runs it as the player', async () => {
    const access = jwt(3600);
    answer({ body: [] });
    const response = await post(
      {
        action: 'rest',
        method: 'select',
        table: 'journal_entries',
        columns: ['id', 'body'],
        filters: [
          { column: 'user_id', op: 'eq', value: userId },
          { column: 'body', op: 'in', value: ['a,b', 'say "hi"'] },
        ],
        order: [{ column: 'created_at', ascending: false }],
        limit: 50,
      },
      { 'lp-access': access },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    const { url, method, headers } = sent(0);
    expect(method).toBe('GET');
    expect(url).toBe(
      `${upstream}/rest/v1/journal_entries?select=id,body&order=created_at.desc&limit=50` +
        `&user_id=eq.${userId}&body=in.("a,b","say+\\"hi\\"")`,
    );
    expect(headers.Authorization).toBe(`Bearer ${access}`);
    expect(headers.apikey).toBe('publishable');
  });

  it('forwards writes with their method and body', async () => {
    answer({ body: [{ id: userId }] });
    const values = { affection: 60 };
    await post(
      { action: 'rest', method: 'update', table: 'pets', values, filters: [{ column: 'id', op: 'eq', value: userId }] },
      { 'lp-access': jwt(3600) },
    );
    expect(sent(0)).toMatchObject({ method: 'PATCH', body: values });
    expect(sent(0).url).toBe(`${upstream}/rest/v1/pets?id=eq.${userId}`);
  });

  it('requires a session', async () => {
    expect((await post({ action: 'rest', method: 'select', table: 'worlds' })).status).toBe(401);
    expect((await post({ action: 'rpc', name: 'ensure_player_bootstrap' })).status).toBe(401);
    expect(network).not.toHaveBeenCalled();
  });

  it('passes on our own error codes but not raw database messages', async () => {
    const cookies = { 'lp-access': jwt(3600) };
    const body = { action: 'rpc', name: 'ensure_player_bootstrap', args: { p_invite_code: 'ABCDEF123456' } };
    answer(
      { status: 400, body: { code: 'P0001', message: 'INVALID_INVITE_CODE' } },
      { status: 409, body: { code: '23505', message: 'Key (slug)=(secret-hub) already exists' } },
    );
    expect(await (await post(body, cookies)).json()).toEqual({
      error: { message: 'INVALID_INVITE_CODE', code: 'INVALID_INVITE_CODE' },
    });
    const conflict = await post(body, cookies);
    expect(conflict.status).toBe(409);
    expect(await conflict.text()).not.toContain('secret-hub');
  });
});

/** Sends the browser client's requests through the route as a signed-in player. */
function connectClient(cookies: Record<string, string> = { 'lp-access': jwt(3600) }) {
  vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
    url === '/api/supabase' ? post(JSON.parse(init.body as string), cookies) : network(url, init),
  );
}

describe('partner wardrobe', () => {
  const equipped = { outfit: 'outfit_campus_cardigan' };
  const presets = [{ name: 'Rainy day', equipped }];
  const wardrobe = (owner: string) => ({
    user_id: owner,
    space_id: spaceId,
    equipped,
    unlocked_items: [],
    presets,
    updated_at: '2030-01-01T00:00:00+00:00',
  });
  const target = `space_id=eq.${spaceId}&user_id=eq.${partnerId}`;

  it('reads both wardrobes in the space', async () => {
    connectClient();
    const rows = [wardrobe(userId), wardrobe(partnerId)];
    answer({ body: rows });
    expect(await getSpaceWardrobes(spaceId)).toEqual(rows);
    expect(sent(0).method).toBe('GET');
    expect(sent(0).url).toBe(
      `${upstream}/rest/v1/wardrobe_state?select=*&limit=1000&space_id=eq.${spaceId}`,
    );
  });

  it("updates the partner's wardrobe as the signed-in player", async () => {
    const access = jwt(3600);
    connectClient({ 'lp-access': access });
    answer({ body: [wardrobe(partnerId)] });
    const saved = await saveWardrobeState({ spaceId, userId: partnerId, equipped, presets });
    expect(saved.user_id).toBe(partnerId);
    expect(network).toHaveBeenCalledTimes(1);
    expect(sent(0)).toMatchObject({ method: 'PATCH', body: { equipped, presets } });
    expect(sent(0).url).toBe(`${upstream}/rest/v1/wardrobe_state?${target}`);
    expect(sent(0).headers.Authorization).toBe(`Bearer ${access}`);
  });

  it('leaves omitted parts alone and creates a missing wardrobe', async () => {
    connectClient();
    answer({ body: [] }, { body: [wardrobe(partnerId)] });
    await saveWardrobeState({ spaceId, userId: partnerId, equipped });
    expect(sent(0).body).toEqual({ equipped });
    expect(sent(1)).toMatchObject({ method: 'POST', url: `${upstream}/rest/v1/wardrobe_state` });
    expect(sent(1).body).toEqual({ space_id: spaceId, user_id: partnerId, equipped });
  });

  it('allows update_member_outfit RPC through the proxy and rejects malformed arguments', async () => {
    connectClient();
    const row = wardrobe(partnerId);
    answer({ body: [row] });
    const saved = await updateMemberOutfit({
      spaceId,
      targetUserId: partnerId,
      outfit: { top: 'sage-knit', presentation: 'female' },
    });
    expect(saved.user_id).toBe(partnerId);
    expect(sent(0)).toMatchObject({
      method: 'POST',
      url: `${upstream}/rest/v1/rpc/update_member_outfit`,
      body: {
        p_space_id: spaceId,
        p_target_user_id: partnerId,
        p_outfit: { top: 'sage-knit', presentation: 'female' },
      },
    });

    for (const badArgs of [
      { p_space_id: 'not-a-uuid', p_target_user_id: partnerId, p_outfit: { top: 'sage-knit' } },
      { p_space_id: spaceId, p_target_user_id: 'not-a-uuid', p_outfit: { top: 'sage-knit' } },
      { p_space_id: spaceId, p_target_user_id: partnerId, p_outfit: 'sage-knit' },
    ]) {
      const response = await post(
        { action: 'rpc', name: 'update_member_outfit', args: badArgs },
        { 'lp-access': jwt(3600) },
      );
      expect(response.status).toBe(400);
    }
    expect(network).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['unlocking items by update', 'update', { unlocked_items: ['outfit_gold'] }],
    ['reassigning a wardrobe', 'update', { user_id: userId }],
    ['a malformed outfit', 'update', { equipped: 'outfit_gold' }],
    ['unlocking items by insert', 'insert', { space_id: spaceId, user_id: partnerId, unlocked_items: ['x'] }],
    ['an insert without a space', 'insert', { user_id: partnerId, equipped }],
  ])('rejects %s', async (_name, method, values) => {
    const filters = [{ column: 'user_id', op: 'eq', value: partnerId }];
    const body = { action: 'rest', method, table: 'wardrobe_state', values };
    const response = await post(method === 'update' ? { ...body, filters } : body, {
      'lp-access': jwt(3600),
    });
    expect(response.status).toBe(400);
    expect(network).not.toHaveBeenCalled();
  });
});

describe('set_partner_nickname', () => {
  const cookies = { 'lp-access': jwt(3600) };
  const rename = (nickname: unknown, jar: Record<string, string> = cookies) =>
    post({ action: 'set_partner_nickname', spaceId, nickname }, jar);

  it("renames any number of times, always on the caller's own membership", async () => {
    connectClient(cookies);
    const names = ['Baby', '  Sunshine ', 'Baby', 'x'.repeat(40)];
    for (const [index, name] of names.entries()) {
      answer({ body: user }, { body: [{ user_id: userId }] });
      expect(await setPartnerNickname(spaceId, name)).toBe(name.trim());
      expect(sent(index * 2).url).toBe(`${upstream}/auth/v1/user`);
      const update = sent(index * 2 + 1);
      expect(update).toMatchObject({ method: 'PATCH', body: { partner_nickname: name.trim() } });
      expect(update.url).toBe(
        `${upstream}/rest/v1/space_members?space_id=eq.${spaceId}&user_id=eq.${userId}`,
      );
      expect(update.headers.Authorization).toBe(`Bearer ${cookies['lp-access']}`);
    }
  });

  it.each([null, '', '   '])('clears the nickname with %j', async (nickname) => {
    answer({ body: user }, { body: [{ user_id: userId }] });
    const response = await rename(nickname);
    expect(await response.json()).toEqual({ partnerNickname: null });
    expect(sent(1).body).toEqual({ partner_nickname: null });
  });

  it.each([
    ['more than 40 characters', { nickname: 'x'.repeat(41) }],
    ['a missing nickname', {}],
    ['a malformed space', { spaceId: 'x&user_id=neq.y', nickname: 'Baby' }],
    ["someone else's row", { userId: partnerId, nickname: 'Baby' }],
  ])('rejects %s', async (_name, fields) => {
    const response = await post({ action: 'set_partner_nickname', spaceId, ...fields }, cookies);
    expect(response.status).toBe(400);
    expect(network).not.toHaveBeenCalled();
  });

  it('cannot be bypassed with a generic membership update', async () => {
    const response = await post(
      {
        action: 'rest',
        method: 'update',
        table: 'space_members',
        values: { partner_nickname: 'Baby' },
        filters: [{ column: 'user_id', op: 'eq', value: partnerId }],
      },
      cookies,
    );
    expect(response.status).toBe(400);
    expect(network).not.toHaveBeenCalled();
  });

  it('rejects signed-out and revoked callers without writing', async () => {
    expect((await rename('Baby', {})).status).toBe(401);
    expect(network).not.toHaveBeenCalled();
    answer({ status: 403, body: { error_code: 'session_not_found' } });
    expect((await rename('Baby')).status).toBe(401);
    expect(network).toHaveBeenCalledTimes(1);
  });

  it('answers 404 when the caller is not in the space', async () => {
    answer({ body: user }, { body: [] });
    expect((await rename('Baby')).status).toBe(404);
  });
});

describe('daily_checkin_reward_status', () => {
  const cookies = { 'lp-access': jwt(3600) };

  it('returns claimed boolean for the authenticated member and space with no-store', async () => {
    connectClient(cookies);
    answer({ body: user }, { body: [{ user_id: userId }] }, { body: [{ id: 'entry-1' }] });

    const claimed = await getDailyCheckinRewardStatus(spaceId, '2026-03-10');
    expect(claimed).toEqual({ claimed: true });
    expect(sent(0).url).toBe(`${upstream}/auth/v1/user`);
    expect(sent(1).url).toBe(
      `${upstream}/rest/v1/space_members?select=user_id&space_id=eq.${spaceId}&user_id=eq.${userId}&limit=1`,
    );
    expect(sent(2).url).toBe(
      `${upstream}/rest/v1/space_currency_ledger?select=id&space_id=eq.${spaceId}&source_ref=eq.daily_checkin:${userId}:2026-03-10&limit=1`,
    );
    expect(sent(2).method).toBe('GET');

    answer({ body: user }, { body: [{ user_id: userId }] }, { body: [] });
    const response = await post(
      { action: 'daily_checkin_reward_status', spaceId, checkinDate: '2026-03-11' },
      cookies,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(await response.json()).toEqual({ claimed: false });
  });

  it.each([
    ['a malformed spaceId', { spaceId: 'not-a-uuid', checkinDate: '2026-03-10' }],
    ['a malformed date format', { spaceId, checkinDate: '03-10-2026' }],
    ['an impossible calendar date', { spaceId, checkinDate: '2026-02-30' }],
    ['a caller-supplied userId', { spaceId, checkinDate: '2026-03-10', userId: partnerId }],
    ['a missing date', { spaceId }],
  ])('rejects %s locally before calling Supabase', async (_name, fields) => {
    const response = await post({ action: 'daily_checkin_reward_status', ...fields }, cookies);
    expect(response.status).toBe(400);
    expect(network).not.toHaveBeenCalled();
  });

  it('rejects signed-out callers and non-members without querying the ledger', async () => {
    expect(
      (await post({ action: 'daily_checkin_reward_status', spaceId, checkinDate: '2026-03-10' })).status,
    ).toBe(401);
    expect(network).not.toHaveBeenCalled();

    answer({ body: user }, { body: [] });
    const nonMember = await post(
      { action: 'daily_checkin_reward_status', spaceId, checkinDate: '2026-03-10' },
      cookies,
    );
    expect(nonMember.status).toBe(403);
    // Checked auth + membership only; never touched space_currency_ledger.
    expect(network).toHaveBeenCalledTimes(2);
  });

  it('never exposes space_currency_ledger through the generic REST allowlist', async () => {
    const selectRes = await post(
      { action: 'rest', method: 'select', table: 'space_currency_ledger' },
      cookies,
    );
    const insertRes = await post(
      {
        action: 'rest',
        method: 'insert',
        table: 'space_currency_ledger',
        values: { delta: 100 },
      },
      cookies,
    );
    expect(selectRes.status).toBe(400);
    expect(insertRes.status).toBe(400);
    expect(network).not.toHaveBeenCalled();
  });

  it('forwards adopt_pet optional p_expected_cost (null when omitted), allows get_pet_adoption_quote, and rejects invalid inputs', async () => {
    const petId = '00000000-0000-4000-8000-000000000099';
    const worldId = '00000000-0000-4000-8000-000000000020';
    const access = jwt(3600);
    const validArgs = {
      p_space_id: spaceId,
      p_pet_id: petId,
      p_world_id: worldId,
      p_species: 'cat',
      p_variant: 'tuxedo-ink',
      p_name: '  Miso  ',
      p_x: 21.5,
      p_y: 19.25,
    };

    // 1. Omitted p_expected_cost (e.g. older cached client) forwards p_expected_cost: null (never hardcoded 20).
    answer({
      body: {
        charged: true,
        pet: {
          id: petId,
          space_id: spaceId,
          world_id: worldId,
          species: 'cat',
          species_id: 'cat',
          variant: 'tuxedo-ink',
          name: 'Miso',
          x: 21.5,
          y: 19.25,
          created_at: '2026-12-28T12:00:00Z',
        },
        balance: 5,
        cost: 30,
        adoption_price: 30,
      },
    });

    const okLegacy = await post(
      { action: 'rpc', name: 'adopt_pet', args: validArgs },
      { 'lp-access': access },
    );
    expect(okLegacy.status).toBe(200);
    expect(sent(0)).toMatchObject({
      url: `${upstream}/rest/v1/rpc/adopt_pet`,
      method: 'POST',
      body: {
        ...validArgs,
        p_name: 'Miso',
        p_expected_cost: null,
      },
    });
    expect(sent(0).headers.Authorization).toBe(`Bearer ${access}`);

    // 2. Explicit valid dynamic p_expected_cost (e.g. 30) is forwarded verbatim.
    answer({ body: { charged: true, pet: null, balance: 15, cost: 30, adoption_price: 30 } });
    const okDynamic = await post(
      { action: 'rpc', name: 'adopt_pet', args: { ...validArgs, p_expected_cost: 30 } },
      { 'lp-access': access },
    );
    expect(okDynamic.status).toBe(200);
    expect(sent(1).body).toMatchObject({ p_expected_cost: 30 });

    // 3. get_pet_adoption_quote RPC is allowlisted with strict p_space_id UUID.
    answer({
      body: {
        price: 30,
        base_cost: 20,
        surcharge: 10,
        neglect_deaths: 1,
        settled_count: 0,
        server_now: '2026-12-28T12:00:00Z',
      },
    });
    const okQuote = await post(
      { action: 'rpc', name: 'get_pet_adoption_quote', args: { p_space_id: spaceId } },
      { 'lp-access': access },
    );
    expect(okQuote.status).toBe(200);
    expect(sent(2)).toMatchObject({
      url: `${upstream}/rest/v1/rpc/get_pet_adoption_quote`,
      method: 'POST',
      body: { p_space_id: spaceId },
    });

    // Rejects out-of-range expected costs, extra fields, cross-species coats, bad quote args, and REST pet insert/delete.
    for (const bad of [
      { action: 'rpc', name: 'adopt_pet', args: { ...validArgs, p_expected_cost: 0 } },
      { action: 'rpc', name: 'adopt_pet', args: { ...validArgs, p_expected_cost: 19 } },
      { action: 'rpc', name: 'adopt_pet', args: { ...validArgs, p_expected_cost: 20.5 } },
      { action: 'rpc', name: 'adopt_pet', args: { ...validArgs, p_expected_cost: 1_000_001 } },
      { action: 'rpc', name: 'adopt_pet', args: { ...validArgs, p_user_id: userId } },
      { action: 'rpc', name: 'adopt_pet', args: { ...validArgs, p_species: 'fox', p_variant: 'tuxedo-ink' } },
      { action: 'rpc', name: 'adopt_pet', args: { ...validArgs, p_x: 65 } },
      { action: 'rpc', name: 'adopt_pet', args: { ...validArgs, p_name: '   ' } },
      { action: 'rpc', name: 'get_pet_adoption_quote', args: { p_space_id: 'not-a-uuid' } },
      { action: 'rpc', name: 'get_pet_adoption_quote', args: { p_space_id: spaceId, extra: 1 } },
      { action: 'rest', method: 'insert', table: 'pets', values: { id: petId, name: 'Free' } },
      { action: 'rest', method: 'delete', table: 'pets', filters: [{ column: 'id', op: 'eq', value: petId }] },
    ]) {
      const beforeCalls = network.mock.calls.length;
      expect((await post(bad, { 'lp-access': access })).status).toBe(400);
      expect(network.mock.calls.length).toBe(beforeCalls);
    }

    // Safe P0001 INSUFFICIENT_COINS and PRICE_CHANGED propagation.
    answer({ status: 400, body: { code: 'P0001', message: 'INSUFFICIENT_COINS' } });
    const rejected = await post(
      { action: 'rpc', name: 'adopt_pet', args: { ...validArgs, p_expected_cost: 30 } },
      { 'lp-access': access },
    );
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toEqual({
      error: { message: 'INSUFFICIENT_COINS', code: 'INSUFFICIENT_COINS' },
    });

    answer({ status: 400, body: { code: 'P0001', message: 'PRICE_CHANGED' } });
    const priceChanged = await post(
      { action: 'rpc', name: 'adopt_pet', args: { ...validArgs, p_expected_cost: 20 } },
      { 'lp-access': access },
    );
    expect(priceChanged.status).toBe(400);
    expect(await priceChanged.json()).toEqual({
      error: { message: 'PRICE_CHANGED', code: 'PRICE_CHANGED' },
    });

    // Preserves identical p_pet_id and p_expected_cost across 401 refresh retry.
    const callOffset = network.mock.calls.length;
    answer(
      { status: 401, body: {} },
      { body: session() },
      { body: { charged: true, pet: null, balance: 5 } },
    );
    const retried = await post(
      { action: 'rpc', name: 'adopt_pet', args: { ...validArgs, p_expected_cost: 30 } },
      { 'lp-access': access, 'lp-refresh': 'refresh-adopt' },
    );
    expect(retried.status).toBe(200);
    expect(sent(callOffset).body).toMatchObject({ p_pet_id: petId, p_expected_cost: 30 });
    expect(sent(callOffset + 2).body).toMatchObject({ p_pet_id: petId, p_expected_cost: 30 });
  });
});

describe('sessions', () => {
  it('refreshes when only the refresh cookie is left and rotates both cookies', async () => {
    const issued = session();
    answer({ body: issued }, { body: user });
    const response = await post({ action: 'session' }, { 'lp-refresh': 'refresh-session' });
    expect(await response.json()).toEqual({ user });
    expect(sent(0).url).toContain('/auth/v1/token?grant_type=refresh_token');
    expect(sent(0).body).toEqual({ refresh_token: 'refresh-session' });
    expect(sent(1).headers.Authorization).toBe(`Bearer ${issued.access_token}`);
    expect(response.cookies.get('lp-access')?.value).toBe(issued.access_token);
    expect(response.cookies.get('lp-refresh')?.value).toBe('refresh-2');
  });

  it('refreshes once and retries when Supabase rejects the access token', async () => {
    answer({ status: 401, body: {} }, { body: session() }, { body: [] });
    const response = await post(
      { action: 'rest', method: 'select', table: 'worlds' },
      { 'lp-access': jwt(3600), 'lp-refresh': 'refresh-retry' },
    );
    expect(response.status).toBe(200);
    expect(network).toHaveBeenCalledTimes(3);
    expect(response.cookies.get('lp-refresh')?.value).toBe('refresh-2');
  });

  it('keeps rotated cookies when the request itself then fails', async () => {
    answer({ body: session() }, { status: 409, body: {} });
    const response = await post(
      { action: 'rest', method: 'insert', table: 'worlds', values: { slug: 'a' } },
      { 'lp-refresh': 'refresh-conflict' },
    );
    expect(response.status).toBe(409);
    expect(response.cookies.get('lp-refresh')?.value).toBe('refresh-2');
  });

  it('shares one rotation between parallel requests', async () => {
    network.mockImplementation(async (url) =>
      Response.json(url.includes('/token') ? session() : user),
    );
    const cookies = { 'lp-refresh': 'refresh-parallel' };
    await Promise.all([post({ action: 'session' }, cookies), post({ action: 'session' }, cookies)]);
    expect(network.mock.calls.filter(([url]) => url.includes('/token'))).toHaveLength(1);
  });

  it('clears cookies for a revoked refresh token but not during an outage', async () => {
    answer({ status: 400, body: { error_code: 'refresh_token_not_found' } });
    const revoked = await post({ action: 'session' }, { 'lp-refresh': 'refresh-revoked' });
    expect(await revoked.json()).toEqual({ user: null });
    expect(revoked.cookies.get('lp-refresh')).toMatchObject({ value: '', maxAge: 0 });

    network.mockRejectedValueOnce(new TypeError('offline'));
    const outage = await post({ action: 'session' }, { 'lp-refresh': 'refresh-outage' });
    expect(outage.status).toBe(503);
    expect(outage.headers.getSetCookie()).toHaveLength(0);
  });

  it('signs out upstream and clears cookies even if Supabase is down', async () => {
    const cookies = { 'lp-access': jwt(3600), 'lp-refresh': 'refresh-logout' };
    network.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const clean = await post({ action: 'sign_out' }, cookies);
    expect(sent(0).url).toContain('/auth/v1/logout?scope=local');
    network.mockRejectedValueOnce(new TypeError('offline'));
    const offline = await post({ action: 'sign_out' }, cookies);
    for (const response of [clean, offline]) {
      expect(response.status).toBe(200);
      expect(response.cookies.get('lp-access')).toMatchObject({ value: '', maxAge: 0 });
      expect(response.cookies.get('lp-refresh')).toMatchObject({ value: '', maxAge: 0 });
    }
  });
});

describe('realtime_token', () => {
  it('returns the short-lived token with no-store and never the refresh token', async () => {
    const access = jwt(3600);
    answer({ body: user });
    const response = await post(
      { action: 'realtime_token' },
      { 'lp-access': access, 'lp-refresh': 'refresh-secret' },
    );
    expect(response.headers.get('cache-control')).toContain('no-store');
    const text = await response.text();
    expect(text).not.toContain('refresh-secret');
    const body = JSON.parse(text);
    expect(body).toEqual({
      accessToken: access,
      expiresAt: expect.any(Number),
      userId,
      supabaseUrl: upstream,
      anonKey: 'publishable',
    });
    expect(body.expiresAt).toBeGreaterThan(Date.now() / 1000);
  });

  it('refreshes a token that is about to expire', async () => {
    const issued = session();
    answer({ body: issued }, { body: user });
    const response = await post(
      { action: 'realtime_token' },
      { 'lp-access': jwt(120), 'lp-refresh': 'refresh-realtime' },
    );
    expect((await response.json()).accessToken).toBe(issued.access_token);
  });

  it('rejects signed-out, revoked and anonymous callers without a token', async () => {
    const signedOut = await post({ action: 'realtime_token' });
    expect(signedOut.status).toBe(401);
    expect(signedOut.headers.get('cache-control')).toContain('no-store');
    answer({ status: 403, body: { error_code: 'session_not_found' } });
    const revoked = await post({ action: 'realtime_token' }, { 'lp-access': jwt(3600) });
    expect(revoked.status).toBe(401);
    expect(await revoked.text()).not.toContain('accessToken');
    answer({ body: { ...user, is_anonymous: true } });
    expect((await post({ action: 'realtime_token' }, { 'lp-access': jwt(3600) })).status).toBe(401);
  });
});

describe('environment names', () => {
  it('accepts the server-only names and reports missing configuration', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', '');
    expect((await post({ action: 'session' })).status).toBe(503);
    vi.stubEnv('SUPABASE_URL', 'https://other.example.test/');
    vi.stubEnv('SUPABASE_ANON_KEY', 'anon-placeholder');
    answer({ body: {} });
    await post({ action: 'send_otp', email: 'player@example.com' });
    expect(sent(0).url).toBe('https://other.example.test/auth/v1/otp');
    expect(sent(0).headers.apikey).toBe('anon-placeholder');
  });
});

describe('daily cron', () => {
  const call = (authorization?: string) =>
    cron(new Request(`${site}/api/cron/daily`, { headers: authorization ? { authorization } : {} }));

  it('requires the secret and fails closed when it is unset', async () => {
    vi.stubEnv('CRON_SECRET', '');
    expect((await call('Bearer ')).status).toBe(401);
    vi.stubEnv('CRON_SECRET', 'cron-placeholder');
    expect((await call()).status).toBe(401);
    expect((await call('Bearer wrong')).status).toBe(401);
    expect(network).not.toHaveBeenCalled();
  });

  it('pings keep_alive and reports health with no-store', async () => {
    vi.stubEnv('CRON_SECRET', 'cron-placeholder');
    answer({ body: '2030-01-01T06:00:00+00:00' }, { status: 500, body: {} });
    const healthy = await call('Bearer cron-placeholder');
    expect(await healthy.json()).toEqual({ ok: true, heartbeatAt: '2030-01-01T06:00:00+00:00' });
    expect(healthy.headers.get('cache-control')).toContain('no-store');
    expect(sent(0).url).toBe(`${upstream}/rest/v1/rpc/keep_alive`);
    const failed = await call('Bearer cron-placeholder');
    expect(failed.status).toBe(502);
    expect(await failed.json()).toMatchObject({ ok: false, upstreamStatus: 500 });
  });
});

describe('localDateInTimeZone', () => {
  it('uses the local calendar day and falls back to UTC', () => {
    const now = new Date('2030-01-01T23:30:00Z');
    expect(localDateInTimeZone('Asia/Tokyo', now)).toBe('2030-01-02');
    expect(localDateInTimeZone('Not/AZone', now)).toBe('2030-01-01');
  });
});

describe('journal sharing and overview proxy', () => {
  it('forwards valid get_member_journal_overview calls with player auth, controlled paging, and no-store', async () => {
    const dynamicSpaceId = crypto.randomUUID();
    const dynamicTargetId = crypto.randomUUID();
    const access = jwt(3600);
    const rows = [
      {
        out_entry_date: '2026-12-20',
        out_status: 'shared',
        out_total_entries: null,
        out_shared_count: 1,
      },
    ];
    answer({ body: rows }, { body: [] });

    const first = await post(
      {
        action: 'rpc',
        name: 'get_member_journal_overview',
        args: { p_space_id: dynamicSpaceId, p_target_user_id: dynamicTargetId },
      },
      { 'lp-access': access },
    );
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toContain('no-store');
    expect(await first.json()).toEqual(rows);
    expect(sent(0)).toMatchObject({
      method: 'POST',
      url: `${upstream}/rest/v1/rpc/get_member_journal_overview?order=out_entry_date.desc&limit=500`,
      body: { p_space_id: dynamicSpaceId, p_target_user_id: dynamicTargetId },
    });
    expect(sent(0).headers.Authorization).toBe(`Bearer ${access}`);
    expect(sent(0).headers.apikey).toBe('publishable');

    const second = await post(
      {
        action: 'rpc',
        name: 'get_member_journal_overview',
        args: { p_space_id: dynamicSpaceId, p_target_user_id: dynamicTargetId },
        beforeDate: '2026-12-20',
      },
      { 'lp-access': access },
    );
    expect(second.status).toBe(200);
    expect(sent(1).url).toBe(
      `${upstream}/rest/v1/rpc/get_member_journal_overview?order=out_entry_date.desc&limit=500&out_entry_date=lt.2026-12-20`,
    );
    expect(sent(1).body).toEqual({ p_space_id: dynamicSpaceId, p_target_user_id: dynamicTargetId });
  });

  it.each([
    ['missing space id', { args: { p_target_user_id: crypto.randomUUID() } }],
    ['missing target id', { args: { p_space_id: crypto.randomUUID() } }],
    ['malformed space UUID', { args: { p_space_id: 'not-a-uuid', p_target_user_id: crypto.randomUUID() } }],
    ['malformed target UUID', { args: { p_space_id: crypto.randomUUID(), p_target_user_id: 'bad' } }],
    [
      'unexpected caller arg',
      {
        args: {
          p_space_id: crypto.randomUUID(),
          p_target_user_id: crypto.randomUUID(),
          p_caller_id: crypto.randomUUID(),
        },
      },
    ],
    [
      'unexpected mode arg',
      {
        args: {
          p_space_id: crypto.randomUUID(),
          p_target_user_id: crypto.randomUUID(),
          p_mode: 'self',
        },
      },
    ],
    [
      'invalid beforeDate',
      {
        args: { p_space_id: crypto.randomUUID(), p_target_user_id: crypto.randomUUID() },
        beforeDate: '2026-02-30',
      },
    ],
  ])('rejects get_member_journal_overview with %s', async (_label, payload) => {
    const response = await post(
      { action: 'rpc', name: 'get_member_journal_overview', ...payload },
      { 'lp-access': jwt(3600) },
    );
    expect(response.status).toBe(400);
    expect(network).not.toHaveBeenCalled();
  });

  it('requires authentication and sanitizes non-P0001 database errors for overview RPC', async () => {
    const body = {
      action: 'rpc',
      name: 'get_member_journal_overview',
      args: { p_space_id: crypto.randomUUID(), p_target_user_id: crypto.randomUUID() },
    };
    expect((await post(body)).status).toBe(401);
    expect(network).not.toHaveBeenCalled();

    answer({
      status: 403,
      body: { code: '42501', message: 'FORBIDDEN: secret internal row detail' },
    });
    const failed = await post(body, { 'lp-access': jwt(3600) });
    expect(failed.status).toBe(403);
    expect(await failed.text()).not.toContain('secret internal row detail');
  });

  it('supports journal_entries select with is_shared/offset and insert with is_shared/space_id, rejecting invalid offsets', async () => {
    const dynamicSpaceId = crypto.randomUUID();
    const dynamicUserId = crypto.randomUUID();
    const cookies = { 'lp-access': jwt(3600) };

    answer({ body: [] }, { body: [{ id: crypto.randomUUID(), is_shared: true, space_id: dynamicSpaceId }] });

    const selectRes = await post(
      {
        action: 'rest',
        method: 'select',
        table: 'journal_entries',
        columns: ['id', 'user_id', 'space_id', 'entry_date', 'title', 'body', 'tags', 'is_shared'],
        filters: [
          { column: 'user_id', op: 'eq', value: dynamicUserId },
          { column: 'is_shared', op: 'eq', value: true },
        ],
        order: [
          { column: 'entry_date', ascending: false },
          { column: 'created_at', ascending: false },
          { column: 'id', ascending: false },
        ],
        limit: 25,
        offset: 50,
      },
      cookies,
    );
    expect(selectRes.status).toBe(200);
    expect(sent(0).url).toContain('select=id,user_id,space_id,entry_date,title,body,tags,is_shared');
    expect(sent(0).url).toContain('limit=25&offset=50');

    const insertRes = await post(
      {
        action: 'rest',
        method: 'insert',
        table: 'journal_entries',
        values: {
          user_id: dynamicUserId,
          space_id: dynamicSpaceId,
          entry_date: '2026-12-28',
          title: 'Shared reflection',
          body: 'Hello planet',
          tags: ['calm'],
          is_shared: true,
        },
      },
      cookies,
    );
    expect(insertRes.status).toBe(200);
    expect(sent(1).body).toMatchObject({ space_id: dynamicSpaceId, is_shared: true });

    for (const badOffset of [-1, 1.5, '50']) {
      const bad = await post(
        {
          action: 'rest',
          method: 'select',
          table: 'journal_entries',
          offset: badOffset,
        },
        cookies,
      );
      expect(bad.status).toBe(400);
    }
    expect(network).toHaveBeenCalledTimes(2);
  });
});
