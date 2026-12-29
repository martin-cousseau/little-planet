import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { resolvePetCoatStrict } from '@/engine/petPalettes';
import { PET_ADOPTION_COST } from '@/lib/petAdoptionCost';
import {
  ApiError,
  configured,
  endSession,
  isJsonRequest,
  isSameOrigin,
  parseUser,
  requireUser,
  sessionSchema,
  supabase,
  supabaseConfig,
  tokenExpiry,
  withAuth,
  writeSession,
} from '@/lib/supabase/server';

export const dynamic = 'force-dynamic';

const METHODS = { select: 'GET', insert: 'POST', update: 'PATCH', delete: 'DELETE' } as const;
type Operation = keyof typeof METHODS;

// Mirrors the grants in supabase/migrations. RLS still decides which rows.
// space_members.partner_nickname is updated through set_partner_nickname only.
const TABLES = {
  profiles: ['select', 'update'],
  spaces: ['select', 'update'],
  space_members: ['select', 'delete'],
  wardrobe_state: ['select', 'insert', 'update'],
  worlds: ['select', 'insert', 'update', 'delete'],
  world_placements: ['select', 'insert', 'update', 'delete'],
  pets: ['select', 'update'],
  coin_ledger: ['select'],
  daily_checkins: ['select', 'insert', 'update', 'delete'],
  gym_sessions: ['select'],
  project_goals: ['select', 'insert', 'update', 'delete'],
  daily_tasks: ['select', 'insert', 'update', 'delete'],
  trips: ['select', 'insert', 'update', 'delete'],
  journal_entries: ['select', 'insert', 'update', 'delete'],
  cycle_logs: ['select', 'insert', 'update', 'delete'],
  map_pinned_notes: ['select', 'insert', 'update', 'delete'],
} as const satisfies Record<string, readonly Operation[]>;

const table = z.enum(Object.keys(TABLES) as [keyof typeof TABLES, ...(keyof typeof TABLES)[]]);

// Plain column names only. PostgREST embedding, casts and logic trees would
// otherwise let a caller reach past the table allowlist.
const RESERVED = ['select', 'order', 'limit', 'offset', 'columns', 'on_conflict', 'and', 'or', 'not'];
const column = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,62}$/)
  .refine((name) => !RESERVED.includes(name), 'Reserved name');
const scalar = z.union([z.string().max(500), z.number(), z.boolean()]);
const filter = z.discriminatedUnion('op', [
  z.strictObject({ column, op: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte']), value: scalar }),
  z.strictObject({ column, op: z.literal('in'), value: z.array(scalar).min(1).max(200) }),
  z.strictObject({ column, op: z.literal('is'), value: z.union([z.null(), z.boolean()]) }),
]);
const filters = z.array(filter).max(8);
const row = z
  .record(column, z.unknown())
  .refine((value) => Object.keys(value).length > 0, 'Row must not be empty');

// Partners write each other's wardrobes, so their shape is checked here.
// unlocked_items is absent on purpose: only the economy grants items.
const wardrobeUpdate = z.strictObject({
  space_id: z.uuid().optional(),
  equipped: z.record(z.string(), z.json()).optional(),
  presets: z.array(z.json()).optional(),
});
const wardrobeInsert = wardrobeUpdate.extend({ space_id: z.uuid(), user_id: z.uuid() });
const wardrobeValues = {
  insert: z.union([wardrobeInsert, z.array(wardrobeInsert)]),
  update: wardrobeUpdate,
};

const rest = z
  .discriminatedUnion('method', [
    z.strictObject({
      action: z.literal('rest'),
      method: z.literal('select'),
      table,
      columns: z.array(column).min(1).max(40).optional(),
      filters: filters.optional(),
      order: z.array(z.strictObject({ column, ascending: z.boolean() })).max(3).optional(),
      limit: z.number().int().min(1).max(1000).optional(),
      offset: z.number().int().min(0).max(2147483647).optional(),
    }),
    z.strictObject({
      action: z.literal('rest'),
      method: z.literal('insert'),
      table,
      values: z.union([row, z.array(row).min(1).max(200)]),
    }),
    z.strictObject({
      action: z.literal('rest'),
      method: z.literal('update'),
      table,
      values: row,
      filters: filters.min(1),
    }),
    z.strictObject({
      action: z.literal('rest'),
      method: z.literal('delete'),
      table,
      filters: filters.min(1),
    }),
  ])
  .refine((input) => (TABLES[input.table] as readonly Operation[]).includes(input.method), {
    message: 'Operation not allowed for this table',
    path: ['method'],
  })
  .refine(
    (input) =>
      input.table !== 'wardrobe_state' ||
      !('values' in input) ||
      wardrobeValues[input.method].safeParse(input.values).success,
    { message: 'Invalid wardrobe values', path: ['values'] },
  );

function isValidCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const calendarDate = z.string().refine(isValidCalendarDate, 'Invalid calendar date');

const petSpecies = z.enum(['cat', 'dog', 'bunny', 'fox', 'shiba', 'owl']);
const petVariant = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(40);
const petName = z
  .string()
  .transform((value) => value.trim().replace(/\s+/g, ' '))
  .refine((value) => value.length >= 1 && value.length <= 24, 'Invalid pet name');
const adoptPetArgs = z
  .strictObject({
    p_space_id: z.uuid(),
    p_pet_id: z.uuid(),
    p_world_id: z.uuid().nullable(),
    p_species: petSpecies,
    p_variant: petVariant,
    p_name: petName,
    p_x: z.number().finite().min(0).max(64),
    p_y: z.number().finite().min(0).max(64),
    p_expected_cost: z
      .number()
      .int()
      .min(PET_ADOPTION_COST)
      .max(1_000_000)
      .nullable()
      .optional(),
  })
  .refine(
    (args) => {
      const resolved = resolvePetCoatStrict(args.p_species, args.p_variant);
      return resolved !== null && resolved.id === args.p_variant;
    },
    { message: 'Invalid coat for species', path: ['p_variant'] },
  );

const rpc = z.discriminatedUnion('name', [
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('ensure_player_bootstrap'),
    args: z
      .strictObject({
        p_display_name: z.string().trim().min(1).max(40).optional(),
        p_invite_code: z.string().trim().regex(/^[A-Za-z0-9]{12,32}$/).optional(),
      })
      .default({}),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('keep_alive'),
    args: z.strictObject({}).default({}),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('get_partner_cycle_phase_summary'),
    args: z.strictObject({ p_space_id: z.uuid() }),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('award_daily_checkin'),
    args: z.strictObject({
      p_space_id: z.uuid(),
      p_checkin_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('award_goal_created'),
    args: z.strictObject({
      p_space_id: z.uuid(),
      p_goal_id: z.uuid(),
    }),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('award_pin_created'),
    args: z.strictObject({
      p_space_id: z.uuid(),
      p_pin_id: z.uuid(),
    }),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('toggle_daily_task'),
    args: z.strictObject({
      p_task_id: z.uuid(),
      p_completed: z.boolean(),
      p_local_date: calendarDate.optional(),
    }),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('award_task_completed'),
    args: z.strictObject({
      p_task_id: z.uuid(),
    }),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('award_daily_tasks_clear'),
    args: z.strictObject({
      p_space_id: z.uuid(),
      p_local_date: calendarDate.optional(),
    }),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('award_goal_completed'),
    args: z.strictObject({
      p_goal_id: z.uuid(),
    }),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('get_space_coin_balance'),
    args: z.strictObject({ p_space_id: z.uuid() }),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('get_pet_adoption_quote'),
    args: z.strictObject({ p_space_id: z.uuid() }),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('adopt_pet'),
    args: adoptPetArgs,
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('begin_pet_death'),
    args: z.strictObject({
      p_pet_id: z.uuid(),
      p_reason: z.enum(['killed', 'neglect']),
      p_x: z.number().finite().min(0).max(64).optional(),
      p_y: z.number().finite().min(0).max(64).optional(),
    }),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('finalize_pet_death'),
    args: z.strictObject({ p_pet_id: z.uuid() }),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('sweep_stale_pet_deaths'),
    args: z.strictObject({ p_space_id: z.uuid() }),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('update_member_outfit'),
    args: z.strictObject({
      p_space_id: z.uuid(),
      p_target_user_id: z.uuid(),
      p_outfit: z.record(z.string(), z.json()),
    }),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('get_member_journal_overview'),
    args: z.strictObject({
      p_space_id: z.uuid(),
      p_target_user_id: z.uuid(),
    }),
    beforeDate: z.iso.date().optional(),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('get_space_ephemeral_moods'),
    args: z.strictObject({
      p_space_id: z.uuid(),
    }),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('set_ephemeral_mood'),
    args: z.strictObject({
      p_space_id: z.uuid(),
      p_emoji: z.string().max(32).nullable().optional(),
    }),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('record_kiss_ephemeral_mood'),
    args: z.strictObject({
      p_space_id: z.uuid(),
      p_target_user_id: z.uuid(),
      p_event_id: z.string().trim().min(1).max(128),
    }),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('record_pet_ephemeral_mood'),
    args: z.strictObject({
      p_space_id: z.uuid(),
      p_pet_id: z.uuid(),
      p_event_id: z.string().trim().min(1).max(128),
    }),
  }),
  z.strictObject({
    action: z.literal('rpc'),
    name: z.literal('touch_last_seen'),
    args: z.strictObject({
      p_space_id: z.uuid(),
    }),
  }),
]);

const setPartnerNickname = z.strictObject({
  action: z.literal('set_partner_nickname'),
  spaceId: z.uuid(),
  // Blank means "no nickname", which the UI shows as 'Partner'.
  nickname: z
    .string()
    .trim()
    .max(40)
    .nullable()
    .transform((value) => value || null),
});

const dailyCheckinRewardStatus = z.strictObject({
  action: z.literal('daily_checkin_reward_status'),
  spaceId: z.uuid(),
  checkinDate: calendarDate,
});

const email = z.email().max(254);
const requestSchema = z.union([
  z.strictObject({ action: z.literal('send_otp'), email }),
  z.strictObject({ action: z.literal('verify_otp'), email, code: z.string().regex(/^\d{6}$/) }),
  // Tokens handed back in the fragment of a magic-link redirect. Never trusted
  // until Supabase Auth confirms the access token.
  z.strictObject({
    action: z.literal('exchange_session'),
    access_token: z.string().min(20).max(4096),
    refresh_token: z.string().min(10).max(512),
    expires_in: z.number().int().positive().max(86400).optional(),
  }),
  // Used when an email template links with ?token_hash=...&type=... instead.
  z.strictObject({
    action: z.literal('verify_token_hash'),
    token_hash: z.string().min(10).max(512),
    type: z.enum(['magiclink', 'email', 'signup', 'invite']).default('magiclink'),
  }),
  z.strictObject({ action: z.literal('session') }),
  z.strictObject({ action: z.literal('sign_out') }),
  z.strictObject({ action: z.literal('realtime_token') }),
  setPartnerNickname,
  dailyCheckinRewardStatus,
  rest,
  rpc,
]);

type RestInput = z.infer<typeof rest>;
type RpcInput = z.infer<typeof rpc>;

function reply(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

function fail(status: number, message: string, code?: string): NextResponse {
  return reply({ error: { message, code } }, status);
}

function onError(error: unknown): NextResponse {
  if (!(error instanceof ApiError)) return fail(503, 'Supabase could not be reached.');
  // Our own SQL raises P0001 with a constant such as INVALID_INVITE_CODE. Any
  // other database message can contain row data and stays on the server.
  if (error.code === 'P0001' && /^[A-Z_]{1,64}$/.test(error.message)) {
    return fail(error.status, error.message, error.message);
  }
  const code = error.code && /^[A-Za-z0-9_]{1,48}$/.test(error.code) ? error.code : undefined;
  return fail(error.status, `Request failed (${error.status})`, code);
}

function restPath(input: RestInput): string {
  const query = new URLSearchParams();
  if (input.method === 'select') {
    query.set('select', input.columns?.join(',') ?? '*');
    if (input.order?.length) {
      query.set(
        'order',
        input.order.map((item) => `${item.column}.${item.ascending ? 'asc' : 'desc'}`).join(','),
      );
    }
    query.set('limit', String(input.limit ?? 1000));
    if (input.offset !== undefined) {
      query.set('offset', String(input.offset));
    }
  }
  const conditions = input.method === 'insert' ? [] : (input.filters ?? []);
  for (const item of conditions) {
    const value =
      item.op === 'in'
        ? `(${item.value.map((entry) => `"${String(entry).replace(/[\\"]/g, '\\$&')}"`).join(',')})`
        : String(item.value);
    query.append(item.column, `${item.op}.${value}`);
  }
  return `/rest/v1/${input.table}${query.size ? `?${query}` : ''}`;
}

function rpcPath(input: RpcInput): string {
  if (input.name !== 'get_member_journal_overview') {
    return `/rest/v1/rpc/${input.name}`;
  }
  const query = new URLSearchParams({
    order: 'out_entry_date.desc',
    limit: '500',
  });
  if (input.beforeDate) {
    query.set('out_entry_date', `lt.${input.beforeDate}`);
  }
  return `/rest/v1/rpc/${input.name}?${query}`;
}

async function sendOtp(address: string): Promise<NextResponse> {
  try {
    await supabase('/auth/v1/otp', { body: { email: address, create_user: false } });
  } catch (error) {
    // Unknown addresses get the same answer as invited ones, so this endpoint
    // does not reveal who has an account.
    const unknown =
      error instanceof ApiError &&
      (error.code === 'otp_disabled' ||
        error.code === 'user_not_found' ||
        /signups not allowed/i.test(error.message));
    if (!unknown) throw error;
  }
  return reply({ ok: true });
}

const verifiedSchema = sessionSchema.extend({ user: z.unknown() });

async function verifyOtp(address: string, code: string): Promise<NextResponse> {
  const data = await supabase('/auth/v1/verify', {
    body: { email: address, type: 'email', token: code },
  });
  const session = verifiedSchema.safeParse(data);
  if (!session.success) return fail(401, 'That code did not work.');
  const response = reply({ user: parseUser(session.data.user) });
  writeSession(response, session.data);
  return response;
}

/**
 * Turns the tokens from a magic-link redirect into HttpOnly cookies. The
 * browser supplies them, so the access token is checked live with Supabase
 * Auth before anything is stored.
 */
async function exchangeSession(input: {
  access_token: string;
  refresh_token: string;
  expires_in?: number;
}): Promise<NextResponse> {
  let user;
  try {
    user = await requireUser(input.access_token);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return fail(401, 'That sign-in link did not work.');
    }
    throw error;
  }
  const response = reply({ ok: true, user });
  writeSession(response, {
    access_token: input.access_token,
    refresh_token: input.refresh_token,
    expires_in: input.expires_in ?? 3600,
  });
  return response;
}

async function verifyTokenHash(tokenHash: string, type: string): Promise<NextResponse> {
  let data: unknown;
  try {
    data = await supabase('/auth/v1/verify', { body: { type, token_hash: tokenHash } });
  } catch (error) {
    if (error instanceof ApiError && [400, 401, 403, 404, 410, 422].includes(error.status)) {
      return fail(401, 'That sign-in link did not work.');
    }
    throw error;
  }
  const session = verifiedSchema.safeParse(data);
  if (!session.success) return fail(401, 'That sign-in link did not work.');
  const response = reply({ ok: true, user: parseUser(session.data.user) });
  writeSession(response, session.data);
  return response;
}

async function realtimeToken(token: string | undefined): Promise<NextResponse> {
  const user = await requireUser(token);
  const config = supabaseConfig();
  const expiresAt = token ? tokenExpiry(token) : null;
  if (!token || !config || expiresAt === null) throw new ApiError(503);
  return reply({
    accessToken: token,
    expiresAt,
    userId: user.id,
    supabaseUrl: config.url,
    anonKey: config.anonKey,
  });
}

/** Renames the partner from the caller's own point of view only. */
async function updatePartnerNickname(
  token: string | undefined,
  spaceId: string,
  nickname: string | null,
): Promise<NextResponse> {
  const user = await requireUser(token);
  const rows = await supabase(
    `/rest/v1/space_members?space_id=eq.${spaceId}&user_id=eq.${user.id}`,
    {
      token,
      method: 'PATCH',
      body: { partner_nickname: nickname },
      prefer: 'return=representation',
    },
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    return fail(404, 'You are not a member of this space.');
  }
  return reply({ partnerNickname: nickname });
}

/**
 * Checks whether the authenticated caller has already earned their daily
 * check-in reward in `spaceId` for `checkinDate`. Read-only; derives the user
 * exclusively from the verified session token and enforces space membership.
 */
async function getDailyCheckinRewardStatus(
  token: string | undefined,
  spaceId: string,
  checkinDate: string,
): Promise<NextResponse> {
  const user = await requireUser(token);
  const membership = await supabase(
    `/rest/v1/space_members?select=user_id&space_id=eq.${spaceId}&user_id=eq.${user.id}&limit=1`,
    { token, method: 'GET' },
  );
  if (!Array.isArray(membership) || membership.length === 0) {
    return fail(403, 'You are not a member of this space.');
  }
  const sourceRef = `daily_checkin:${user.id}:${checkinDate}`;
  const rows = await supabase(
    `/rest/v1/space_currency_ledger?select=id&space_id=eq.${spaceId}&source_ref=eq.${encodeURIComponent(sourceRef)}&limit=1`,
    { token, method: 'GET' },
  );
  return reply({ claimed: Array.isArray(rows) && rows.length > 0 });
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isJsonRequest(request)) return fail(415, 'Expected application/json.');
  if (!isSameOrigin(request)) return fail(403, 'Cross-origin requests are not allowed.');
  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, 'Invalid request.');
  const input = parsed.data;

  if (input.action === 'sign_out') {
    const response = reply({ ok: true });
    await endSession(request, response);
    return response;
  }
  if (!configured()) return fail(503, 'Supabase is not configured.', 'SUPABASE_NOT_CONFIGURED');

  switch (input.action) {
    case 'send_otp':
      return sendOtp(input.email).catch(onError);
    case 'verify_otp':
      return verifyOtp(input.email, input.code).catch(onError);
    case 'exchange_session':
      return exchangeSession(input).catch(onError);
    case 'verify_token_hash':
      return verifyTokenHash(input.token_hash, input.type).catch(onError);
    case 'session':
      return withAuth(
        request,
        async (token) => reply({ user: token ? await requireUser(token) : null }),
        (error) =>
          error instanceof ApiError && error.status === 401 ? reply({ user: null }) : onError(error),
      );
    case 'realtime_token':
      // Five minutes gives the Realtime client room to schedule its renewal.
      return withAuth(request, realtimeToken, onError, 300);
    case 'set_partner_nickname':
      return withAuth(
        request,
        (token) => updatePartnerNickname(token, input.spaceId, input.nickname),
        onError,
      );
    case 'daily_checkin_reward_status':
      return withAuth(
        request,
        (token) => getDailyCheckinRewardStatus(token, input.spaceId, input.checkinDate),
        onError,
      );
    case 'rest':
      return withAuth(
        request,
        async (token) => {
          if (!token) throw new ApiError(401);
          const data = await supabase(restPath(input), {
            token,
            method: METHODS[input.method],
            body: 'values' in input ? input.values : undefined,
            prefer: input.method === 'select' ? undefined : 'return=representation',
          });
          return reply(data);
        },
        onError,
      );
    case 'rpc':
      return withAuth(
        request,
        async (token) => {
          if (!token) throw new ApiError(401);
          const body =
            input.name === 'adopt_pet'
              ? { ...input.args, p_expected_cost: input.args.p_expected_cost ?? null }
              : input.args;
          return reply(await supabase(rpcPath(input), { token, body }));
        },
        onError,
      );
  }
}
