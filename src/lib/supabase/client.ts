/**
 * Browser client for the HttpOnly proxy. Session cookies are invisible to this
 * code. The one token it ever holds is the short-lived Realtime token, which
 * lives in module memory and is never written to browser storage.
 */

export type User = { id: string; email?: string };

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export type Profile = {
  id: string;
  display_name: string;
  avatar_config: Record<string, Json>;
  timezone: string;
  weather_lat: number | null;
  weather_lon: number | null;
  coins: number;
  created_at: string;
  updated_at: string;
};
export type Space = { id: string; name: string; invite_code: string | null; created_at: string };
export type SpaceMember = {
  space_id: string;
  user_id: string;
  role: 'owner' | 'member';
  joined_at: string;
  /** What this member calls their partner. Null falls back to 'Partner'. */
  partner_nickname: string | null;
};
export type WardrobeState = {
  user_id: string;
  space_id: string | null;
  equipped: Record<string, Json>;
  unlocked_items: string[];
  presets: Json[];
  updated_at: string;
};
export type World = {
  id: string;
  space_id: string;
  slug: string;
  title: string;
  render_mode: 'shell_hybrid' | 'modular_grid';
  shell_asset_id: string | null;
  grid_width: number;
  grid_height: number;
  ambient_preset: string;
  spawn_x: number;
  spawn_y: number;
  spawn_z: number;
  floor_heightmap: Record<string, Json>;
  wall_config: Record<string, Json>;
  is_default: boolean;
  sort_order: number;
  updated_at: string;
};
export type WorldPlacement = {
  id: string;
  world_id: string;
  space_id: string;
  catalog_item_id: string;
  tile_x: number;
  tile_y: number;
  elevation: number;
  rotation: 0 | 1 | 2 | 3;
  variant: string | null;
  station_module: string | null;
  portal_target_world_id: string | null;
  portal_target_x: number | null;
  portal_target_y: number | null;
  placed_by: string | null;
  updated_at: string;
};
export type Pet = {
  id: string;
  space_id: string;
  species_id: string;
  name: string;
  appearance: Record<string, Json>;
  home_world_id: string | null;
  following_user_id: string | null;
  affection: number;
  last_cared_at: string | null;
  created_at: string;
  world_id: string | null;
  species: PetSpecies;
  variant: string;
  x: number;
  y: number;
  mood: PetMood;
  energy: number;
  last_petted_at: string | null;
  created_by: string | null;
};
export type PetSpecies = 'cat' | 'dog' | 'bunny' | 'fox' | 'shiba' | 'owl';
export type PetMood = 'happy' | 'playful' | 'sleepy' | 'curious' | 'loved';
export type RoomMessage = {
  id: string;
  space_id: string;
  world_id: string;
  sender_id: string;
  body: string;
  emote_id: string | null;
  created_at: string;
};
export type CoinLedgerEntry = {
  id: string;
  user_id: string;
  space_id: string | null;
  delta: number;
  reason: string;
  idempotency_key: string;
  created_at: string;
};

type Timestamps = { created_at: string; updated_at: string };

export type DailyCheckin = Timestamps & {
  id: string;
  space_id: string;
  user_id: string;
  /** Calendar days are `YYYY-MM-DD` throughout. */
  checkin_date: string;
  mood: string;
  energy: number;
  sleep_hours: number | null;
  note: string | null;
  shared_with_partner: boolean;
};
export type GymExercise = {
  id: string;
  name: string;
  sets: number | null;
  reps: number | null;
  weight_kg: number | null;
};
export type GymSession = Timestamps & {
  id: string;
  space_id: string;
  user_id: string;
  session_date: string;
  title: string;
  exercises: GymExercise[];
  duration_min: number | null;
  notes: string | null;
};
export type GoalStatus = 'active' | 'paused' | 'done';
export type ProjectGoal = Timestamps & {
  id: string;
  space_id: string;
  user_id: string;
  title: string;
  category: string;
  status: GoalStatus;
  progress_pct: number;
  target_date: string | null;
  shared_with_partner: boolean;
};
export type TripStatus = 'idea' | 'planned' | 'booked' | 'done';
export type ChecklistItem = { id: string; text: string; done: boolean };
export type Trip = Timestamps & {
  id: string;
  space_id: string;
  created_by: string | null;
  title: string;
  destination: string;
  start_date: string | null;
  end_date: string | null;
  status: TripStatus;
  notes: string | null;
  checklist: ChecklistItem[];
};
/** Only ever readable by its author. */
export type JournalEntry = Timestamps & {
  id: string;
  user_id: string;
  entry_date: string;
  title: string;
  body: string;
  tags: string[];
};
export type FlowLevel = 'spotting' | 'light' | 'medium' | 'heavy';
/** Only ever readable by its author. See `getPartnerCycleSummary` for what may be shared. */
export type CycleLog = Timestamps & {
  id: string;
  user_id: string;
  space_id: string | null;
  start_date: string;
  end_date: string | null;
  flow_level: FlowLevel;
  symptoms: string[];
  notes: string | null;
  share_phase_summary: boolean;
};

export type Tables = {
  profiles: Profile;
  spaces: Space;
  space_members: SpaceMember;
  wardrobe_state: WardrobeState;
  worlds: World;
  world_placements: WorldPlacement;
  pets: Pet;
  room_messages: RoomMessage;
  coin_ledger: CoinLedgerEntry;
  daily_checkins: DailyCheckin;
  gym_sessions: GymSession;
  project_goals: ProjectGoal;
  trips: Trip;
  journal_entries: JournalEntry;
  cycle_logs: CycleLog;
};

type LifeTable =
  | 'daily_checkins'
  | 'gym_sessions'
  | 'project_goals'
  | 'trips'
  | 'journal_entries'
  | 'cycle_logs';

/** Operations the proxy accepts. RLS and column grants narrow them further. */
type Insertable =
  | 'wardrobe_state'
  | 'worlds'
  | 'world_placements'
  | 'pets'
  | 'room_messages'
  | LifeTable;
type Updatable =
  | 'profiles'
  | 'spaces'
  | 'wardrobe_state'
  | 'worlds'
  | 'world_placements'
  | 'pets'
  | LifeTable;
type Deletable = Exclude<Insertable, 'wardrobe_state'> | 'space_members';

type Scalar = string | number | boolean;
export type Filter<Row> = { column: keyof Row & string } & (
  | { op: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte'; value: Scalar }
  | { op: 'in'; value: Scalar[] }
  | { op: 'is'; value: null | boolean }
);

export class RequestError extends Error {
  constructor(
    readonly status: number,
    message?: string,
    readonly code?: string,
  ) {
    super(message || `Request failed (${status})`);
    this.name = 'RequestError';
  }
}

/** This deployment has no Supabase. An outage is also a 503, but not this. */
export function isNotConfigured(error: unknown): boolean {
  return error instanceof RequestError && error.code === 'SUPABASE_NOT_CONFIGURED';
}

/** Same-origin JSON POST, shared with the passkey routes. */
export async function postJson<T>(path: string, body: object): Promise<T> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'same-origin',
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new RequestError(response.status, data?.error?.message, data?.error?.code);
  }
  return response.json();
}

function call<T>(action: string, params: object = {}): Promise<T> {
  return postJson<T>('/api/supabase', { action, ...params });
}

// --- Auth -------------------------------------------------------------------

const AUTH_EVENT = 'lp-auth-change';

export function onAuthChange(listener: () => void): () => void {
  window.addEventListener(AUTH_EVENT, listener);
  return () => window.removeEventListener(AUTH_EVENT, listener);
}

/** AuthGate calls this when its whole flow is done, not right after the code. */
export function notifyAuthChange(): void {
  realtime = null;
  window.dispatchEvent(new Event(AUTH_EVENT));
}

export async function getCurrentUser(): Promise<User | null> {
  return (await call<{ user: User | null }>('session')).user;
}

export async function sendEmailOtp(email: string): Promise<void> {
  await call('send_otp', { email: email.trim() });
}

export async function verifyEmailOtp(email: string, code: string): Promise<User> {
  return (await call<{ user: User }>('verify_otp', { email: email.trim(), code })).user;
}

/**
 * Finishes a magic-link sign-in. Supabase's default email link lands on the
 * Site URL with the session in the URL fragment
 * (`#access_token=...&refresh_token=...&expires_in=...&type=magiclink`), or on
 * `/auth/callback?token_hash=...&type=...` when a template uses token hashes.
 * Tokens are removed from the address bar and history before anything else,
 * then handed to the proxy, which verifies them and sets HttpOnly cookies.
 * Resolves to true only when a session was stored.
 */
export function consumeMagicLinkHash(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  // React Strict Mode runs mount effects twice. Both runs must see the same
  // answer, even though the first one already removed the tokens from the URL.
  consuming ??= consumeLink();
  return consuming;
}

let consuming: Promise<boolean> | null = null;

async function consumeLink(): Promise<boolean> {
  const { location, history } = window;
  const fragment = new URLSearchParams(location.hash.replace(/^#/, ''));
  const query = new URLSearchParams(location.search);
  const clean = (search: string) => location.pathname + search;

  const accessToken = fragment.get('access_token');
  const refreshToken = fragment.get('refresh_token');
  if (accessToken && refreshToken) {
    history.replaceState(null, '', clean(location.search));
    const expiresIn = Number(fragment.get('expires_in'));
    const body: Record<string, unknown> = {
      action: 'exchange_session',
      access_token: accessToken,
      refresh_token: refreshToken,
    };
    if (Number.isInteger(expiresIn) && expiresIn > 0 && expiresIn <= 86400) {
      body.expires_in = expiresIn;
    }
    return exchange(body);
  }

  // An expired or already used link comes back as #error=...&error_code=...
  if (fragment.has('error') || fragment.has('error_code')) {
    history.replaceState(null, '', clean(location.search));
    return false;
  }

  const tokenHash = query.get('token_hash');
  if (tokenHash) {
    const type = query.get('type');
    query.delete('token_hash');
    query.delete('type');
    const search = query.toString();
    history.replaceState(null, '', clean(search ? `?${search}` : '') + location.hash);
    return exchange({
      action: 'verify_token_hash',
      token_hash: tokenHash,
      ...(type && ['magiclink', 'email', 'signup', 'invite'].includes(type) ? { type } : {}),
    });
  }
  return false;
}

async function exchange(body: Record<string, unknown>): Promise<boolean> {
  try {
    await postJson('/api/supabase', body);
  } catch {
    return false;
  }
  notifyAuthChange();
  return true;
}

export async function signOut(): Promise<void> {
  await call('sign_out');
  notifyAuthChange();
}

// --- Data -------------------------------------------------------------------

export function selectRows<T extends keyof Tables>(
  table: T,
  query: {
    filters?: Filter<Tables[T]>[];
    order?: { column: keyof Tables[T] & string; ascending: boolean }[];
    limit?: number;
  } = {},
): Promise<Tables[T][]> {
  return call('rest', { method: 'select', table, ...query });
}

export function insertRows<T extends Insertable>(
  table: T,
  values: Partial<Tables[T]> | Partial<Tables[T]>[],
): Promise<Tables[T][]> {
  return call('rest', { method: 'insert', table, values });
}

export function updateRows<T extends Updatable>(
  table: T,
  values: Partial<Tables[T]>,
  filters: Filter<Tables[T]>[],
): Promise<Tables[T][]> {
  return call('rest', { method: 'update', table, values, filters });
}

export function deleteRows<T extends Deletable>(
  table: T,
  filters: Filter<Tables[T]>[],
): Promise<Tables[T][]> {
  return call('rest', { method: 'delete', table, filters });
}

/** Every wardrobe in the space: the player's own and their partner's. */
export function getSpaceWardrobes(spaceId: string): Promise<WardrobeState[]> {
  return selectRows('wardrobe_state', {
    filters: [{ column: 'space_id', op: 'eq', value: spaceId }],
  });
}

/**
 * Saves the outfit of any member of the space, the partner included. Omit
 * `equipped` or `presets` to leave that part as it is.
 */
export async function saveWardrobeState({
  spaceId,
  userId,
  equipped,
  presets,
}: {
  spaceId: string;
  userId: string;
  equipped?: WardrobeState['equipped'];
  presets?: WardrobeState['presets'];
}): Promise<WardrobeState> {
  const [updated] = await updateRows('wardrobe_state', { equipped, presets }, [
    { column: 'space_id', op: 'eq', value: spaceId },
    { column: 'user_id', op: 'eq', value: userId },
  ]);
  if (updated) return updated;
  // Bootstrap normally creates the row, so this insert is only a fallback.
  try {
    const [created] = await insertRows('wardrobe_state', {
      space_id: spaceId,
      user_id: userId,
      equipped,
      presets,
    });
    if (!created) throw new RequestError(404, 'Wardrobe not found.');
    return created;
  } catch (error) {
    // Row already exists for user_id under a null or previous space_id: reattach it cleanly.
    if (error instanceof RequestError && error.status === 409) {
      const [reattached] = await updateRows(
        'wardrobe_state',
        { space_id: spaceId, equipped, presets },
        [{ column: 'user_id', op: 'eq', value: userId }],
      );
      if (reattached) return reattached;
    }
    throw error;
  }
}

type UpdateMemberOutfitRow = Omit<WardrobeState, 'unlocked_items' | 'presets'> &
  Partial<Pick<WardrobeState, 'unlocked_items' | 'presets'>>;

/**
 * Atomically merges allowlisted outfit fields for any member of `spaceId`
 * (caller or partner) via the `update_member_outfit` SECURITY DEFINER RPC.
 */
export async function updateMemberOutfit({
  spaceId,
  targetUserId,
  outfit,
}: {
  spaceId: string;
  targetUserId: string;
  outfit: Record<string, Json>;
}): Promise<WardrobeState> {
  const result = await call<UpdateMemberOutfitRow | UpdateMemberOutfitRow[]>('rpc', {
    name: 'update_member_outfit',
    args: {
      p_space_id: spaceId,
      p_target_user_id: targetUserId,
      p_outfit: outfit,
    },
  });
  const row = Array.isArray(result) ? result[0] : result;
  if (!row) throw new RequestError(404, 'Wardrobe not found.');
  return {
    ...row,
    unlocked_items: row.unlocked_items ?? [],
    presets: row.presets ?? [],
  };
}

/**
 * Sets what the player calls their partner, as often as they like. Null or a
 * blank string clears it. Resolves to the stored nickname.
 */
export async function setPartnerNickname(
  spaceId: string,
  nickname: string | null,
): Promise<string | null> {
  const result = await call<{ partnerNickname: string | null }>('set_partner_nickname', {
    spaceId,
    nickname,
  });
  return result.partnerNickname;
}

export type Bootstrap = { user_id: string; space_id: string; world_id: string };

/**
 * Creates or loads the player's profile, space and default hub. Safe to call on
 * every launch. A bad invite code rejects with code INVALID_INVITE_CODE.
 */
export function ensurePlayerBootstrap(
  options: { displayName?: string; inviteCode?: string } = {},
): Promise<Bootstrap> {
  return call('rpc', {
    name: 'ensure_player_bootstrap',
    args: { p_display_name: options.displayName, p_invite_code: options.inviteCode },
  });
}

/** The dates of the partner's latest period, if they share them. Never anything else. */
export async function getPartnerCycleSummary(
  spaceId: string,
): Promise<Pick<CycleLog, 'start_date' | 'end_date'> | null> {
  const rows = await call<Pick<CycleLog, 'start_date' | 'end_date'>[]>('rpc', {
    name: 'get_partner_cycle_phase_summary',
    args: { p_space_id: spaceId },
  });
  return rows[0] ?? null;
}

export type DailyCheckinAwardResult = {
  awarded: boolean;
  balance: number;
};

/**
 * Awards +25 Sunlit Coins to the shared space balance on the caller's first
 * daily check-in of `checkinDate` (YYYY-MM-DD). Safe to retry; subsequent calls
 * for the same day return `{ awarded: false, balance }`.
 */
export async function awardDailyCheckin(
  spaceId: string,
  checkinDate: string,
): Promise<DailyCheckinAwardResult> {
  const result = await call<DailyCheckinAwardResult | DailyCheckinAwardResult[]>('rpc', {
    name: 'award_daily_checkin',
    args: { p_space_id: spaceId, p_checkin_date: checkinDate },
  });
  const row = Array.isArray(result) ? result[0] : result;
  return {
    awarded: Boolean(row?.awarded),
    balance: typeof row?.balance === 'number' ? row.balance : 0,
  };
}

/** Reads the shared Sunlit Coin balance for a space. */
export async function getSpaceCoinBalance(spaceId: string): Promise<number> {
  const result = await call<number | { balance: number } | { balance: number }[]>('rpc', {
    name: 'get_space_coin_balance',
    args: { p_space_id: spaceId },
  });
  if (typeof result === 'number') return result;
  const row = Array.isArray(result) ? result[0] : result;
  return typeof row?.balance === 'number' ? row.balance : 0;
}

// --- Realtime ---------------------------------------------------------------

export type RealtimeToken = {
  accessToken: string;
  /** Unix seconds. */
  expiresAt: number;
  userId: string;
  supabaseUrl: string;
  anonKey: string;
};

let realtime: Promise<RealtimeToken> | null = null;

/**
 * Token for `realtime.setAuth()`. Reuses the one in memory until a minute
 * before it expires. Never persist or log the result.
 */
export async function fetchRealtimeToken(): Promise<RealtimeToken> {
  const cached = realtime;
  if (cached) {
    const token = await cached.catch(() => null);
    if (token && token.expiresAt - Date.now() / 1000 > 60) return token;
    if (realtime === cached) realtime = null;
  }
  realtime ??= call<RealtimeToken>('realtime_token');
  return realtime;
}
