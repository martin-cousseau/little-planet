/**
 * Browser client for the HttpOnly proxy. Session cookies are invisible to this
 * code. The one token it ever holds is the short-lived Realtime token, which
 * lives in module memory and is never written to browser storage.
 */

import { resolvePetCoat } from '@/engine/petPalettes';
import { PET_ADOPTION_COST } from '@/lib/petAdoptionCost';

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
  /** Persisted last-connected timestamp written by `touch_last_seen`. */
  last_seen_at?: string | null;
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
export type PetDeathReason = 'killed' | 'neglect';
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
  updated_at?: string;
  world_id: string | null;
  species: PetSpecies;
  variant: string;
  x: number;
  y: number;
  mood: PetMood;
  energy: number;
  last_petted_at: string | null;
  neglect_clock_floor?: string | null;
  created_by: string | null;
  dying_at: string | null;
  death_reason: PetDeathReason | null;
  killed_by: string | null;
  death_x: number | null;
  death_y: number | null;
  death_seq: number | null;
};
export type PetSpecies = 'cat' | 'dog' | 'bunny' | 'fox' | 'shiba' | 'owl';
export type PetMood = 'happy' | 'playful' | 'sleepy' | 'curious' | 'loved';

export type AdoptPetInput = {
  spaceId: string;
  petId: string;
  worldId: string | null;
  species: PetSpecies;
  variant: string;
  name: string;
  x: number;
  y: number;
  expectedCost?: number | null;
};

export type AdoptPetResult = {
  charged: boolean;
  pet: Pet | null;
  balance: number;
  cost?: number;
  adoptionPrice?: number;
};

export type PetAdoptionQuote = {
  price: number;
  base_cost: number;
  surcharge: number;
  neglect_deaths: number;
  settled_count: number;
  server_now: string;
};

export type BeginPetDeathResult = {
  status: 'claimed' | 'already_dying' | 'not_neglected';
  pet_id: string;
  space_id: string;
  world_id: string | null;
  species: PetSpecies;
  name: string;
  dying_at: string | null;
  death_reason: PetDeathReason | null;
  killed_by: string | null;
  death_x: number | null;
  death_y: number | null;
  death_seq: number | null;
  last_petted_at: string | null;
  server_now: string;
};

export type FinalizePetDeathResult = {
  finalized: boolean;
  already_gone: boolean;
  remaining_ms: number | null;
  server_now: string;
};

export type SweepStalePetDeathsResult = {
  deleted_ids: string[];
  server_now: string;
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
export type ColorToken =
  | 'amber'
  | 'sage'
  | 'sky'
  | 'rose'
  | 'lavender'
  | 'terracotta'
  | 'slate';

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
  emoji?: string;
  color_token?: ColorToken;
  completed_at?: string | null;
  completed_by?: string | null;
};
export type DailyTask = Timestamps & {
  id: string;
  space_id: string;
  user_id: string;
  goal_id: string | null;
  title: string;
  emoji: string | null;
  color_token: ColorToken | null;
  scheduled_date: string | null;
  is_completed: boolean;
  completed_at: string | null;
  completed_by: string | null;
  shared_with_partner: boolean;
  sort_order: number;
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
/** Readable by its author, and by current space members when explicitly shared. */
export type JournalEntry = Timestamps & {
  id: string;
  user_id: string;
  space_id: string | null;
  entry_date: string;
  title: string;
  body: string;
  tags: string[];
  is_shared: boolean;
};

export type JournalDayStatus = 'private' | 'shared';

export type JournalOverviewRow = {
  out_entry_date: string;
  out_status: JournalDayStatus;
  out_total_entries: number | string | null;
  out_shared_count: number | string;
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

/** A 24-hour text note pinned to a world coordinate, shared across a space. */
export type MapPinnedNote = Timestamps & {
  id: string;
  space_id: string;
  user_id: string;
  world_x: number;
  world_y: number;
  /** The height of the floor that it was put on, in elevation steps. Null for the highest floor there. */
  world_z: number | null;
  text: string;
  expires_at: string;
};

export type Tables = {
  profiles: Profile;
  spaces: Space;
  space_members: SpaceMember;
  wardrobe_state: WardrobeState;
  worlds: World;
  world_placements: WorldPlacement;
  pets: Pet;
  coin_ledger: CoinLedgerEntry;
  daily_checkins: DailyCheckin;
  gym_sessions: GymSession;
  project_goals: ProjectGoal;
  daily_tasks: DailyTask;
  trips: Trip;
  journal_entries: JournalEntry;
  cycle_logs: CycleLog;
  map_pinned_notes: MapPinnedNote;
};

type LifeTable =
  | 'daily_checkins'
  | 'project_goals'
  | 'daily_tasks'
  | 'trips'
  | 'journal_entries'
  | 'cycle_logs';

/**
 * Operations the proxy accepts. RLS and column grants narrow them further.
 * It still takes `world_placements` from tabs that were opened before layouts
 * were shared. New code goes through /api/world-layout.
 */
type Insertable =
  | 'wardrobe_state'
  | 'worlds'
  | 'map_pinned_notes'
  | LifeTable;
type Updatable =
  | 'profiles'
  | 'spaces'
  | 'wardrobe_state'
  | 'worlds'
  | 'pets'
  | 'map_pinned_notes'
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
    /** Whatever else the server had to say. Check its shape before use. */
    readonly details?: unknown,
  ) {
    super(message || `Request failed (${status})`);
    this.name = 'RequestError';
  }
}

/** This deployment has no Supabase. An outage is also a 503, but not this. */
export function isNotConfigured(error: unknown): boolean {
  return error instanceof RequestError && error.code === 'SUPABASE_NOT_CONFIGURED';
}

function combineSignal(userSignal?: AbortSignal): { signal: AbortSignal; cleanup: () => void } {
  const timeout = AbortSignal.timeout(30_000);
  if (!userSignal) return { signal: timeout, cleanup: () => {} };
  if (typeof AbortSignal.any === 'function') {
    return { signal: AbortSignal.any([timeout, userSignal]), cleanup: () => {} };
  }
  const controller = new AbortController();
  const abort = () => controller.abort(userSignal.reason ?? timeout.reason);
  if (userSignal.aborted || timeout.aborted) {
    abort();
    return { signal: controller.signal, cleanup: () => {} };
  }
  userSignal.addEventListener('abort', abort, { once: true });
  timeout.addEventListener('abort', abort, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      userSignal.removeEventListener('abort', abort);
      timeout.removeEventListener('abort', abort);
    },
  };
}

/** Same-origin JSON POST, shared with the passkey routes. */
export async function postJson<T>(
  path: string,
  body: object,
  options: { method?: 'POST' | 'DELETE'; signal?: AbortSignal; keepalive?: boolean } = {},
): Promise<T> {
  const useKeepalive = options.keepalive === true;
  const { signal, cleanup } = useKeepalive
    ? { signal: options.signal, cleanup: () => {} }
    : combineSignal(options.signal);
  try {
    const response = await fetch(path, {
      method: options.method ?? 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'same-origin',
      cache: 'no-store',
      ...(signal ? { signal } : {}),
      ...(useKeepalive ? { keepalive: true } : {}),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      const { message, code, details } = data?.error ?? {};
      throw new RequestError(response.status, message, code, details);
    }
    return response.json();
  } finally {
    cleanup();
  }
}

function call<T>(
  action: string,
  params: object = {},
  options?: { signal?: AbortSignal; keepalive?: boolean },
): Promise<T> {
  return postJson<T>('/api/supabase', { action, ...params }, options);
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
    columns?: readonly (keyof Tables[T] & string)[];
    filters?: Filter<Tables[T]>[];
    order?: { column: keyof Tables[T] & string; ascending: boolean }[];
    limit?: number;
    offset?: number;
  } = {},
  options?: { signal?: AbortSignal },
): Promise<Tables[T][]> {
  return call('rest', { method: 'select', table, ...query }, options);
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

export type SpaceMemberLastSeen = Pick<SpaceMember, 'user_id' | 'last_seen_at'>;

/**
 * Stamps `last_seen_at = now()` on the caller's own membership row in `spaceId`
 * via the `touch_last_seen` SECURITY DEFINER RPC. Pass `keepalive: true` for
 * best-effort flushes on `visibilitychange` (hidden) and `pagehide`.
 */
export async function touchLastSeen(
  spaceId: string,
  options?: { keepalive?: boolean; signal?: AbortSignal },
): Promise<string | null> {
  const result = await call<string | null>(
    'rpc',
    {
      name: 'touch_last_seen',
      args: { p_space_id: spaceId },
    },
    options,
  );
  return typeof result === 'string' && result.length > 0 ? result : null;
}

/**
 * Lightweight read of every space member's `last_seen_at` for offline refreshes.
 */
export function getSpaceMembersLastSeen(
  spaceId: string,
  options?: { signal?: AbortSignal },
): Promise<SpaceMemberLastSeen[]> {
  return selectRows(
    'space_members',
    {
      columns: ['user_id', 'last_seen_at'],
      filters: [{ column: 'space_id', op: 'eq', value: spaceId }],
    },
    options,
  );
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

/** Safe calendar metadata and permitted totals for one member's journal. */
export function getMemberJournalOverview(
  spaceId: string,
  targetUserId: string,
  beforeDate?: string,
  options?: { signal?: AbortSignal },
): Promise<JournalOverviewRow[]> {
  return call(
    'rpc',
    {
      name: 'get_member_journal_overview',
      args: {
        p_space_id: spaceId,
        p_target_user_id: targetUserId,
      },
      ...(beforeDate ? { beforeDate } : {}),
    },
    options,
  );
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

/**
 * Awards +5 Sunlit Coins to the shared space balance for a goal the caller
 * just created. Safe to retry; a second call for the same goal returns
 * awarded false and the unchanged balance.
 */
export async function awardGoalCreated(
  spaceId: string,
  goalId: string,
): Promise<DailyCheckinAwardResult> {
  const result = await call<DailyCheckinAwardResult | DailyCheckinAwardResult[]>('rpc', {
    name: 'award_goal_created',
    args: { p_space_id: spaceId, p_goal_id: goalId },
  });
  const row = Array.isArray(result) ? result[0] : result;
  return {
    awarded: Boolean(row?.awarded),
    balance: typeof row?.balance === 'number' ? row.balance : 0,
  };
}

/**
 * Awards +1 Sunlit Coin to the shared space balance for a 24h map pin the caller
 * just created. Safe to retry; a second call for the same pin returns
 * awarded false and the unchanged balance.
 */
export async function awardPinCreated(
  spaceId: string,
  pinId: string,
): Promise<DailyCheckinAwardResult> {
  const result = await call<DailyCheckinAwardResult | DailyCheckinAwardResult[]>('rpc', {
    name: 'award_pin_created',
    args: { p_space_id: spaceId, p_pin_id: pinId },
  });
  const row = Array.isArray(result) ? result[0] : result;
  return {
    awarded: Boolean(row?.awarded),
    balance: typeof row?.balance === 'number' ? row.balance : 0,
  };
}

/** Normalizes a `map_pinned_notes` row from PostgREST or Supabase Realtime. */
export function normalizeMapPinnedNoteRow(raw: Record<string, unknown>): MapPinnedNote {
  const nowIso = new Date().toISOString();
  return {
    id: String(raw.id ?? ''),
    space_id: String(raw.space_id ?? ''),
    user_id: String(raw.user_id ?? ''),
    world_x: toFiniteNumber(raw.world_x, 0),
    world_y: toFiniteNumber(raw.world_y, 0),
    world_z: toNullableNumber(raw.world_z),
    text: typeof raw.text === 'string' ? raw.text : '',
    created_at: toNullableString(raw.created_at) ?? nowIso,
    updated_at: toNullableString(raw.updated_at) ?? nowIso,
    expires_at: toNullableString(raw.expires_at) ?? nowIso,
  };
}

/** Reads the shared Sunlit Coin balance for a space. Rejects malformed payloads. */
export async function getSpaceCoinBalance(spaceId: string): Promise<number> {
  const result = await call<unknown>('rpc', {
    name: 'get_space_coin_balance',
    args: { p_space_id: spaceId },
  });
  let value: unknown = result;
  if (Array.isArray(result)) {
    if (result.length !== 1) {
      throw new RequestError(502, 'Malformed balance response.', 'INVALID_BALANCE_RESPONSE');
    }
    const row = result[0];
    value =
      typeof row === 'object' && row !== null && 'balance' in row
        ? (row as Record<string, unknown>).balance
        : row;
  } else if (typeof result === 'object' && result !== null && 'balance' in result) {
    value = (result as Record<string, unknown>).balance;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isSafeInteger(value)) {
    throw new RequestError(502, 'Malformed balance response.', 'INVALID_BALANCE_RESPONSE');
  }
  return value;
}

// --- Goals & Daily Tasks v2 (LIT-114) ---------------------------------------

export type TaskCompletedAwardResult = {
  awarded: boolean;
  delta: number;
  cap_reached: boolean;
  new_balance: number;
  reason: string;
};

export type GoalCompletedAwardResult = {
  awarded: boolean;
  delta: number;
  eligible: boolean;
  new_balance: number;
  reason: string;
};

export type DailyTasksClearAwardResult = {
  awarded: boolean;
  delta: number;
  new_balance: number;
  reason: string;
};

export type ToggleDailyTaskResult = {
  task: {
    id: string;
    is_completed: boolean;
    completed_at: string | null;
    completed_by: string | null;
    updated_at: string;
  };
  goal: {
    id: string;
    progress_pct: number;
    status: GoalStatus;
    completed_at: string | null;
    completed_by: string | null;
    just_completed: boolean;
  } | null;
  rewards: {
    total_delta: number;
    task_coins: number;
    goal_coins: number;
    all_clear_coins: number;
    cap_reached: boolean;
    new_balance: number;
  };
};

const VALID_COLOR_TOKENS: readonly ColorToken[] = [
  'amber',
  'sage',
  'sky',
  'rose',
  'lavender',
  'terracotta',
  'slate',
];

const VALID_GOAL_STATUSES: readonly GoalStatus[] = ['active', 'paused', 'done'];

function normalizeColorToken(value: unknown): ColorToken | null {
  if (typeof value === 'string' && (VALID_COLOR_TOKENS as readonly string[]).includes(value)) {
    return value as ColorToken;
  }
  return null;
}

function normalizeGoalStatus(value: unknown): GoalStatus {
  if (typeof value === 'string' && (VALID_GOAL_STATUSES as readonly string[]).includes(value)) {
    return value as GoalStatus;
  }
  return 'active';
}

/** Normalizes a `daily_tasks` row from PostgREST or Supabase Realtime. */
export function normalizeDailyTaskRow(raw: Record<string, unknown>): DailyTask {
  const nowIso = new Date().toISOString();
  return {
    id: String(raw.id ?? ''),
    space_id: String(raw.space_id ?? ''),
    user_id: String(raw.user_id ?? ''),
    goal_id: toNullableString(raw.goal_id),
    title: typeof raw.title === 'string' ? raw.title : '',
    emoji: toNullableString(raw.emoji),
    color_token: normalizeColorToken(raw.color_token),
    scheduled_date: toNullableString(raw.scheduled_date),
    is_completed: Boolean(raw.is_completed),
    completed_at: toNullableString(raw.completed_at),
    completed_by: toNullableString(raw.completed_by),
    shared_with_partner: Boolean(raw.shared_with_partner),
    sort_order: Math.round(toFiniteNumber(raw.sort_order, 0)),
    created_at: toNullableString(raw.created_at) ?? nowIso,
    updated_at: toNullableString(raw.updated_at) ?? nowIso,
  };
}

/** Normalizes a `project_goals` row from PostgREST or Supabase Realtime. */
export function normalizeProjectGoalRow(raw: Record<string, unknown>): ProjectGoal {
  const nowIso = new Date().toISOString();
  const rawProgress = toFiniteNumber(raw.progress_pct, 0);
  return {
    id: String(raw.id ?? ''),
    space_id: String(raw.space_id ?? ''),
    user_id: String(raw.user_id ?? ''),
    title: typeof raw.title === 'string' ? raw.title : '',
    category: typeof raw.category === 'string' && raw.category.length > 0 ? raw.category : 'general',
    status: normalizeGoalStatus(raw.status),
    progress_pct: Math.min(100, Math.max(0, Math.round(rawProgress))),
    target_date: toNullableString(raw.target_date),
    shared_with_partner: raw.shared_with_partner === undefined ? true : Boolean(raw.shared_with_partner),
    emoji: toNullableString(raw.emoji) ?? '🎯',
    color_token: normalizeColorToken(raw.color_token) ?? 'amber',
    completed_at: toNullableString(raw.completed_at),
    completed_by: toNullableString(raw.completed_by),
    created_at: toNullableString(raw.created_at) ?? nowIso,
    updated_at: toNullableString(raw.updated_at) ?? nowIso,
  };
}

/**
 * Atomically toggles a daily task's completion state on Postgres, recomputes any
 * linked goal's progress, and evaluates idempotent Sunlit Coin rewards in one roundtrip.
 */
export async function toggleDailyTask(
  taskId: string,
  completed: boolean,
  localDate?: string,
): Promise<ToggleDailyTaskResult> {
  const result = await call<Record<string, unknown>>('rpc', {
    name: 'toggle_daily_task',
    args: {
      p_task_id: taskId,
      p_completed: completed,
      ...(localDate ? { p_local_date: localDate } : {}),
    },
  });
  const taskRaw =
    result && typeof result.task === 'object' && result.task !== null
      ? (result.task as Record<string, unknown>)
      : {};
  const goalRaw =
    result && typeof result.goal === 'object' && result.goal !== null
      ? (result.goal as Record<string, unknown>)
      : null;
  const rewardsRaw =
    result && typeof result.rewards === 'object' && result.rewards !== null
      ? (result.rewards as Record<string, unknown>)
      : {};

  return {
    task: {
      id: String(taskRaw.id ?? taskId),
      is_completed: Boolean(taskRaw.is_completed ?? completed),
      completed_at: toNullableString(taskRaw.completed_at),
      completed_by: toNullableString(taskRaw.completed_by),
      updated_at: toNullableString(taskRaw.updated_at) ?? new Date().toISOString(),
    },
    goal: goalRaw
      ? {
          id: String(goalRaw.id ?? ''),
          progress_pct: Math.min(100, Math.max(0, Math.round(toFiniteNumber(goalRaw.progress_pct, 0)))),
          status: normalizeGoalStatus(goalRaw.status),
          completed_at: toNullableString(goalRaw.completed_at),
          completed_by: toNullableString(goalRaw.completed_by),
          just_completed: Boolean(goalRaw.just_completed),
        }
      : null,
    rewards: {
      total_delta: Math.round(toFiniteNumber(rewardsRaw.total_delta, 0)),
      task_coins: Math.round(toFiniteNumber(rewardsRaw.task_coins, 0)),
      goal_coins: Math.round(toFiniteNumber(rewardsRaw.goal_coins, 0)),
      all_clear_coins: Math.round(toFiniteNumber(rewardsRaw.all_clear_coins, 0)),
      cap_reached: Boolean(rewardsRaw.cap_reached),
      new_balance: Math.round(toFiniteNumber(rewardsRaw.new_balance, 0)),
    },
  };
}

/** Claims the +3 Sunlit Coin task completion reward once per task (max 10/user/UTC day). */
export async function awardTaskCompleted(taskId: string): Promise<TaskCompletedAwardResult> {
  const raw = await call<Record<string, unknown>>('rpc', {
    name: 'award_task_completed',
    args: { p_task_id: taskId },
  });
  return {
    awarded: Boolean(raw?.awarded),
    delta: Math.round(toFiniteNumber(raw?.delta, 0)),
    cap_reached: Boolean(raw?.cap_reached),
    new_balance: Math.round(toFiniteNumber(raw?.new_balance, 0)),
    reason: typeof raw?.reason === 'string' ? raw.reason : 'unknown',
  };
}

/** Claims the +20 Sunlit Coin goal completion reward once per eligible goal (max 3/space/UTC day). */
export async function awardGoalCompleted(goalId: string): Promise<GoalCompletedAwardResult> {
  const raw = await call<Record<string, unknown>>('rpc', {
    name: 'award_goal_completed',
    args: { p_goal_id: goalId },
  });
  return {
    awarded: Boolean(raw?.awarded),
    delta: Math.round(toFiniteNumber(raw?.delta, 0)),
    eligible: Boolean(raw?.eligible),
    new_balance: Math.round(toFiniteNumber(raw?.new_balance, 0)),
    reason: typeof raw?.reason === 'string' ? raw.reason : 'unknown',
  };
}

/** Claims the +10 Sunlit Coin daily all-clear bonus once per user and calendar date. */
export async function awardDailyTasksClear(
  spaceId: string,
  localDate?: string,
): Promise<DailyTasksClearAwardResult> {
  const raw = await call<Record<string, unknown>>('rpc', {
    name: 'award_daily_tasks_clear',
    args: {
      p_space_id: spaceId,
      ...(localDate ? { p_local_date: localDate } : {}),
    },
  });
  return {
    awarded: Boolean(raw?.awarded),
    delta: Math.round(toFiniteNumber(raw?.delta, 0)),
    new_balance: Math.round(toFiniteNumber(raw?.new_balance, 0)),
    reason: typeof raw?.reason === 'string' ? raw.reason : 'unknown',
  };
}

export type DailyCheckinRewardStatusResult = {
  claimed: boolean;
};

/**
 * Checks whether the authenticated caller has a confirmed daily check-in
 * ledger entry in `spaceId` for `checkinDate` (YYYY-MM-DD).
 */
export async function getDailyCheckinRewardStatus(
  spaceId: string,
  checkinDate: string,
): Promise<DailyCheckinRewardStatusResult> {
  const result = await call<DailyCheckinRewardStatusResult>('daily_checkin_reward_status', {
    spaceId,
    checkinDate,
  });
  return { claimed: Boolean(result?.claimed) };
}

const VALID_PET_SPECIES: readonly PetSpecies[] = ['cat', 'dog', 'bunny', 'fox', 'shiba', 'owl'];
const VALID_PET_MOODS: readonly PetMood[] = ['happy', 'playful', 'sleepy', 'curious', 'loved'];

function toFiniteNumber(value: unknown, fallback: number): number {
  if (value === null || value === undefined || value === '') return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function toNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function normalizePetSpecies(rawSpecies: unknown, fallback?: unknown): PetSpecies {
  if (typeof rawSpecies === 'string' && (VALID_PET_SPECIES as readonly string[]).includes(rawSpecies)) {
    return rawSpecies as PetSpecies;
  }
  if (typeof fallback === 'string' && (VALID_PET_SPECIES as readonly string[]).includes(fallback)) {
    return fallback as PetSpecies;
  }
  return 'cat';
}

function normalizePetDeathReason(value: unknown): PetDeathReason | null {
  return value === 'killed' || value === 'neglect' ? value : null;
}

/**
 * Normalizes a pet row arriving from PostgREST or Supabase Realtime:
 * - Numeric columns (`x`, `y`, `death_x`, `death_y`, `death_seq`) become JS numbers.
 * - Missing soft-death fields (e.g. from pre-006 rows or partial payloads) become `null`.
 * - Coat `variant` (or legacy `appearance.variant` / `appearance.color`) is canonicalized
 *   for the pet's species via `resolvePetCoat`.
 */
export function normalizePetRow(raw: Record<string, unknown>): Pet {
  const species = normalizePetSpecies(raw.species, raw.species_id);
  const rawMood = typeof raw.mood === 'string' ? raw.mood : 'happy';
  const mood: PetMood = (VALID_PET_MOODS as readonly string[]).includes(rawMood)
    ? (rawMood as PetMood)
    : 'happy';
  const speciesId = typeof raw.species_id === 'string' && raw.species_id.length > 0 ? raw.species_id : species;
  const appearance: Record<string, Json> =
    raw.appearance && typeof raw.appearance === 'object' && !Array.isArray(raw.appearance)
      ? (raw.appearance as Record<string, Json>)
      : {};
  const rawVariant =
    typeof raw.variant === 'string' && raw.variant.trim().length > 0
      ? raw.variant
      : typeof appearance.variant === 'string' && appearance.variant.trim().length > 0
        ? appearance.variant
        : typeof appearance.color === 'string' && appearance.color.trim().length > 0
          ? appearance.color
          : undefined;
  const variant = resolvePetCoat(species, rawVariant).id;

  return {
    id: String(raw.id ?? ''),
    space_id: String(raw.space_id ?? ''),
    species_id: speciesId,
    name: typeof raw.name === 'string' ? raw.name : '',
    appearance,
    home_world_id: toNullableString(raw.home_world_id),
    following_user_id: toNullableString(raw.following_user_id),
    affection: toFiniteNumber(raw.affection, 50),
    last_cared_at: toNullableString(raw.last_cared_at),
    created_at: typeof raw.created_at === 'string' ? raw.created_at : new Date().toISOString(),
    ...(typeof raw.updated_at === 'string' ? { updated_at: raw.updated_at } : {}),
    world_id: toNullableString(raw.world_id),
    species,
    variant,
    x: toFiniteNumber(raw.x, 23.6),
    y: toFiniteNumber(raw.y, 17.8),
    mood,
    energy: toFiniteNumber(raw.energy, 80),
    last_petted_at: toNullableString(raw.last_petted_at),
    neglect_clock_floor: toNullableString(raw.neglect_clock_floor),
    created_by: toNullableString(raw.created_by),
    dying_at: toNullableString(raw.dying_at),
    death_reason: normalizePetDeathReason(raw.death_reason),
    killed_by: toNullableString(raw.killed_by),
    death_x: toNullableNumber(raw.death_x),
    death_y: toNullableNumber(raw.death_y),
    death_seq: toNullableNumber(raw.death_seq),
  };
}

/**
 * Settles any overdue neglected pets in `spaceId` on Postgres and returns the
 * current server-computed pet adoption quote (`base_cost + surcharge * deaths`).
 */
export async function getPetAdoptionQuote(spaceId: string): Promise<PetAdoptionQuote> {
  const result = await call<unknown>('rpc', {
    name: 'get_pet_adoption_quote',
    args: { p_space_id: spaceId },
  });
  const record = Array.isArray(result) ? result[0] : result;
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new RequestError(502, 'Malformed adoption quote response.', 'INVALID_QUOTE_RESPONSE');
  }
  const raw = record as Record<string, unknown>;
  const price = raw.price;
  const baseCost = raw.base_cost;
  const surcharge = raw.surcharge;
  const neglectDeaths = raw.neglect_deaths;
  const settledCount = raw.settled_count ?? 0;
  const serverNow = raw.server_now;
  if (
    typeof price !== 'number' ||
    !Number.isSafeInteger(price) ||
    price < PET_ADOPTION_COST ||
    typeof baseCost !== 'number' ||
    !Number.isSafeInteger(baseCost) ||
    baseCost <= 0 ||
    typeof surcharge !== 'number' ||
    !Number.isSafeInteger(surcharge) ||
    surcharge < 0 ||
    typeof neglectDeaths !== 'number' ||
    !Number.isSafeInteger(neglectDeaths) ||
    neglectDeaths < 0 ||
    typeof settledCount !== 'number' ||
    !Number.isSafeInteger(settledCount) ||
    settledCount < 0
  ) {
    throw new RequestError(502, 'Malformed adoption quote response.', 'INVALID_QUOTE_RESPONSE');
  }
  return {
    price,
    base_cost: baseCost,
    surcharge,
    neglect_deaths: neglectDeaths,
    settled_count: settledCount,
    server_now:
      typeof serverNow === 'string' && serverNow.length > 0
        ? serverNow
        : new Date().toISOString(),
  };
}

/**
 * Atomically settles neglected pets, charges the server-computed adoption price
 * from the space balance, and inserts the pet row. Uses `petId` as both primary
 * key and idempotency key so retries never double-charge.
 */
export async function adoptPetRpc(input: AdoptPetInput): Promise<AdoptPetResult> {
  const args: Record<string, unknown> = {
    p_space_id: input.spaceId,
    p_pet_id: input.petId,
    p_world_id: input.worldId,
    p_species: input.species,
    p_variant: input.variant,
    p_name: input.name,
    p_x: input.x,
    p_y: input.y,
  };
  if (input.expectedCost !== undefined) {
    args.p_expected_cost = input.expectedCost;
  }
  const result = await call<unknown>('rpc', {
    name: 'adopt_pet',
    args,
  });
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new RequestError(502, 'Malformed adoption response.', 'INVALID_ADOPTION_RESPONSE');
  }
  const record = result as Record<string, unknown>;
  if (typeof record.charged !== 'boolean') {
    throw new RequestError(502, 'Malformed adoption response.', 'INVALID_ADOPTION_RESPONSE');
  }
  if (
    typeof record.balance !== 'number' ||
    !Number.isFinite(record.balance) ||
    !Number.isSafeInteger(record.balance)
  ) {
    throw new RequestError(502, 'Malformed adoption response.', 'INVALID_ADOPTION_RESPONSE');
  }
  const cost =
    typeof record.cost === 'number' && Number.isSafeInteger(record.cost) && record.cost > 0
      ? record.cost
      : undefined;
  const adoptionPrice =
    typeof record.adoption_price === 'number' &&
    Number.isSafeInteger(record.adoption_price) &&
    record.adoption_price >= PET_ADOPTION_COST
      ? record.adoption_price
      : undefined;

  if (record.pet === null) {
    if (record.charged) {
      throw new RequestError(502, 'Malformed adoption response.', 'INVALID_ADOPTION_RESPONSE');
    }
    return {
      charged: false,
      pet: null,
      balance: record.balance,
      ...(cost !== undefined ? { cost } : {}),
      ...(adoptionPrice !== undefined ? { adoptionPrice } : {}),
    };
  }
  if (typeof record.pet !== 'object' || Array.isArray(record.pet)) {
    throw new RequestError(502, 'Malformed adoption response.', 'INVALID_ADOPTION_RESPONSE');
  }
  const rawPet = record.pet as Record<string, unknown>;
  if (
    rawPet.id !== input.petId ||
    rawPet.space_id !== input.spaceId ||
    typeof rawPet.name !== 'string' ||
    rawPet.name.trim().length === 0 ||
    typeof rawPet.species !== 'string' ||
    !(VALID_PET_SPECIES as readonly string[]).includes(rawPet.species) ||
    typeof rawPet.variant !== 'string' ||
    rawPet.variant.trim().length === 0 ||
    typeof rawPet.created_at !== 'string' ||
    rawPet.created_at.length === 0
  ) {
    throw new RequestError(502, 'Malformed adoption response.', 'INVALID_ADOPTION_RESPONSE');
  }
  return {
    charged: record.charged,
    pet: normalizePetRow(rawPet),
    balance: record.balance,
    ...(cost !== undefined ? { cost } : {}),
    ...(adoptionPrice !== undefined ? { adoptionPrice } : {}),
  };
}

/**
 * Server-authoritative CAS to start a synchronized pet death ('killed' or 'neglect').
 * Stamps `dying_at = now()` once on Postgres and returns `server_now` for clock calibration.
 */
export async function beginPetDeath(
  petId: string,
  reason: PetDeathReason,
  at?: { x: number; y: number },
): Promise<BeginPetDeathResult> {
  const args: Record<string, unknown> = {
    p_pet_id: petId,
    p_reason: reason,
  };
  if (at && Number.isFinite(at.x) && Number.isFinite(at.y)) {
    args.p_x = Math.min(64, Math.max(0, Math.round(at.x * 100) / 100));
    args.p_y = Math.min(64, Math.max(0, Math.round(at.y * 100) / 100));
  }
  const result = await call<Record<string, unknown> | Record<string, unknown>[]>('rpc', {
    name: 'begin_pet_death',
    args,
  });
  const row = Array.isArray(result) ? result[0] : result;
  if (!row) throw new RequestError(404, 'Pet not found.', 'PET_NOT_FOUND');

  const status =
    row.status === 'claimed' || row.status === 'already_dying' || row.status === 'not_neglected'
      ? row.status
      : 'already_dying';

  return {
    status,
    pet_id: String(row.pet_id ?? petId),
    space_id: String(row.space_id ?? ''),
    world_id: toNullableString(row.world_id),
    species: normalizePetSpecies(row.species),
    name: typeof row.name === 'string' ? row.name : '',
    dying_at: toNullableString(row.dying_at),
    death_reason: normalizePetDeathReason(row.death_reason),
    killed_by: toNullableString(row.killed_by),
    death_x: toNullableNumber(row.death_x),
    death_y: toNullableNumber(row.death_y),
    death_seq: toNullableNumber(row.death_seq),
    last_petted_at: toNullableString(row.last_petted_at),
    server_now: typeof row.server_now === 'string' ? row.server_now : new Date().toISOString(),
  };
}

/**
 * Deletes a dying pet row once >= 5.2s have elapsed since `dying_at` on Postgres.
 */
export async function finalizePetDeath(petId: string): Promise<FinalizePetDeathResult> {
  const result = await call<Record<string, unknown> | Record<string, unknown>[]>('rpc', {
    name: 'finalize_pet_death',
    args: { p_pet_id: petId },
  });
  const row = Array.isArray(result) ? result[0] : result;
  return {
    finalized: Boolean(row?.finalized),
    already_gone: Boolean(row?.already_gone),
    remaining_ms: toNullableNumber(row?.remaining_ms),
    server_now: typeof row?.server_now === 'string' ? row.server_now : new Date().toISOString(),
  };
}

/**
 * Sweeps abandoned dying pet rows older than 12s in `spaceId` and returns `server_now`.
 */
export async function sweepStalePetDeaths(spaceId: string): Promise<SweepStalePetDeathsResult> {
  const result = await call<Record<string, unknown> | Record<string, unknown>[]>('rpc', {
    name: 'sweep_stale_pet_deaths',
    args: { p_space_id: spaceId },
  });
  const row = Array.isArray(result) ? result[0] : result;
  const deletedIds = Array.isArray(row?.deleted_ids)
    ? row.deleted_ids.filter((id): id is string => typeof id === 'string')
    : [];
  return {
    deleted_ids: deletedIds,
    server_now: typeof row?.server_now === 'string' ? row.server_now : new Date().toISOString(),
  };
}

// --- Ephemeral Moods (LIT-101) ----------------------------------------------

export type EphemeralMoodSource = 'manual' | 'kiss_streak' | 'kiss_locked' | 'pet_lift';

export type EphemeralMoodRow = {
  space_id: string;
  user_id: string;
  mood_date: string;
  owner_today: string | null;
  owner_timezone: string | null;
  emoji: string | null;
  source: EphemeralMoodSource;
  kiss_streak: number;
  last_kiss_at: string | null;
  streak_expires_at: string | null;
  locked_at: string | null;
  pet_count: number;
  pet_window_expires_at: string | null;
  updated_at: string;
  server_now: string | null;
};

export type RecordKissMoodResult = {
  rows: EphemeralMoodRow[];
  deduplicated: boolean;
  rateLimited: boolean;
  serverNow: string;
};

export type RecordPetMoodResult = {
  row: EphemeralMoodRow | null;
  lifted: boolean;
  serverNow: string;
};

const VALID_EPHEMERAL_MOOD_SOURCES: readonly EphemeralMoodSource[] = [
  'manual',
  'kiss_streak',
  'kiss_locked',
  'pet_lift',
];

function normalizeEphemeralMoodSource(value: unknown): EphemeralMoodSource {
  if (
    typeof value === 'string' &&
    (VALID_EPHEMERAL_MOOD_SOURCES as readonly string[]).includes(value)
  ) {
    return value as EphemeralMoodSource;
  }
  return 'manual';
}

/**
 * Normalizes an `ephemeral_moods` row arriving from either an `out_*` RPC
 * response or a raw Supabase Realtime `postgres_changes` payload.
 */
export function normalizeEphemeralMoodRow(raw: Record<string, unknown>): EphemeralMoodRow {
  const spaceId = String(raw.out_space_id ?? raw.space_id ?? '');
  const userId = String(raw.out_user_id ?? raw.user_id ?? '');
  const moodDate = String(raw.out_mood_date ?? raw.mood_date ?? '');
  const ownerToday = toNullableString(raw.out_owner_today ?? raw.owner_today);
  const ownerTimezone = toNullableString(raw.out_owner_timezone ?? raw.owner_timezone);
  const emoji = toNullableString(raw.out_emoji ?? raw.emoji);
  const source = normalizeEphemeralMoodSource(raw.out_source ?? raw.source);
  const kissStreak = Math.max(0, Math.round(toFiniteNumber(raw.out_kiss_streak ?? raw.kiss_streak, 0)));
  const lastKissAt = toNullableString(raw.out_last_kiss_at ?? raw.last_kiss_at);
  const streakExpiresAt = toNullableString(raw.out_streak_expires_at ?? raw.streak_expires_at);
  const lockedAt = toNullableString(raw.out_locked_at ?? raw.locked_at);
  const petCount = Math.max(0, Math.round(toFiniteNumber(raw.out_pet_count ?? raw.pet_count, 0)));
  const petWindowExpiresAt = toNullableString(
    raw.out_pet_window_expires_at ?? raw.pet_window_expires_at,
  );
  const updatedAt =
    toNullableString(raw.out_updated_at ?? raw.updated_at) ?? new Date().toISOString();
  const serverNow = toNullableString(raw.out_server_now ?? raw.server_now);

  return {
    space_id: spaceId,
    user_id: userId,
    mood_date: moodDate,
    owner_today: ownerToday,
    owner_timezone: ownerTimezone,
    emoji,
    source,
    kiss_streak: kissStreak,
    last_kiss_at: lastKissAt,
    streak_expires_at: streakExpiresAt,
    locked_at: lockedAt,
    pet_count: petCount,
    pet_window_expires_at: petWindowExpiresAt,
    updated_at: updatedAt,
    server_now: serverNow,
  };
}

/** Reads every space member's lazily evaluated ephemeral mood for today. */
export async function getSpaceEphemeralMoods(
  spaceId: string,
  options?: { signal?: AbortSignal },
): Promise<EphemeralMoodRow[]> {
  const result = await call<Record<string, unknown>[]>(
    'rpc',
    {
      name: 'get_space_ephemeral_moods',
      args: { p_space_id: spaceId },
    },
    options,
  );
  return Array.isArray(result) ? result.map(normalizeEphemeralMoodRow) : [];
}

/** Manually sets or clears (`null`) the caller's own ephemeral mood for today. */
export async function setEphemeralMood(
  spaceId: string,
  emoji: string | null,
): Promise<EphemeralMoodRow> {
  const result = await call<Record<string, unknown> | Record<string, unknown>[]>('rpc', {
    name: 'set_ephemeral_mood',
    args: { p_space_id: spaceId, p_emoji: emoji },
  });
  const row = Array.isArray(result) ? result[0] : result;
  if (!row) throw new RequestError(500, 'Mood update returned no row.');
  return normalizeEphemeralMoodRow(row);
}

/** Server-authoritative kiss-streak increment shared by both partners for a kiss event. */
export async function recordKissEphemeralMood(
  spaceId: string,
  targetUserId: string,
  eventId: string,
): Promise<RecordKissMoodResult> {
  const result = await call<Record<string, unknown>[]>('rpc', {
    name: 'record_kiss_ephemeral_mood',
    args: {
      p_space_id: spaceId,
      p_target_user_id: targetUserId,
      p_event_id: eventId,
    },
  });
  const list = Array.isArray(result) ? result : [];
  const first = list[0];
  return {
    rows: list.map(normalizeEphemeralMoodRow),
    deduplicated: Boolean(first?.out_deduplicated),
    rateLimited: Boolean(first?.out_rate_limited),
    serverNow: toNullableString(first?.out_server_now) ?? new Date().toISOString(),
  };
}

/** Server-authoritative 3-pet mood lift for the petting player. */
export async function recordPetEphemeralMood(
  spaceId: string,
  petId: string,
  eventId: string,
): Promise<RecordPetMoodResult> {
  const result = await call<Record<string, unknown> | Record<string, unknown>[]>('rpc', {
    name: 'record_pet_ephemeral_mood',
    args: {
      p_space_id: spaceId,
      p_pet_id: petId,
      p_event_id: eventId,
    },
  });
  const raw = Array.isArray(result) ? result[0] : result;
  return {
    row: raw ? normalizeEphemeralMoodRow(raw) : null,
    lifted: Boolean(raw?.out_lifted),
    serverNow: toNullableString(raw?.out_server_now) ?? new Date().toISOString(),
  };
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
