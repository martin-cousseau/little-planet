/**
 * Typed CRUD for build mode, pets and the life modules.
 *
 * Every helper takes the scope it acts in. Without a space or a user, or on a
 * deployment without Supabase, nothing is sent: lists are empty and writes echo
 * what they were given, so that the local preview behaves like the real thing.
 */

import { resolvePetCoat } from '@/engine/petPalettes';
import {
  adoptPetRpc,
  awardGoalCompleted,
  beginPetDeath,
  deleteRows,
  finalizePetDeath,
  getMemberJournalOverview,
  getPartnerCycleSummary,
  getPetAdoptionQuote,
  insertRows,
  isNotConfigured,
  normalizeDailyTaskRow,
  normalizePetRow,
  normalizeProjectGoalRow,
  RequestError,
  selectRows,
  sweepStalePetDeaths,
  toggleDailyTask,
  updateRows,
  type AdoptPetResult,
  type BeginPetDeathResult,
  type DailyTask,
  type Filter,
  type FinalizePetDeathResult,
  type GoalCompletedAwardResult,
  type JournalDayStatus,
  type JournalEntry,
  type JournalOverviewRow,
  type Pet,
  type PetAdoptionQuote,
  type PetDeathReason,
  type PetSpecies,
  type ProjectGoal,
  type SweepStalePetDeathsResult,
  type Tables,
  type ToggleDailyTaskResult,
  type WorldPlacement,
} from './client';

export interface FeatureScope {
  spaceId: string | null;
  userId: string | null;
  worldId?: string | null;
}

interface LiveScope {
  spaceId: string;
  userId: string;
  worldId: string | null;
}

type FeatureTable =
  | 'world_placements'
  | 'daily_checkins'
  | 'project_goals'
  | 'daily_tasks'
  | 'trips'
  | 'journal_entries'
  | 'cycle_logs';

/** The scope of a signed-in player, or null in the local preview. */
export function liveScope({ spaceId, userId, worldId = null }: FeatureScope): LiveScope | null {
  return spaceId && userId ? { spaceId, userId, worldId } : null;
}

/** Runs a request for a signed-in player only. */
async function whenLive<T>(
  scope: FeatureScope,
  offline: T,
  request: (live: LiveScope) => Promise<T>,
): Promise<T> {
  const live = liveScope(scope);
  if (!live) return offline;
  try {
    return await request(live);
  } catch (error) {
    if (isNotConfigured(error)) return offline;
    throw error;
  }
}

export interface FeatureApi<Row extends { id: string }> {
  list(scope: FeatureScope): Promise<Row[]>;
  /** Resolves to the stored row. Offline that is the row as given. */
  insert(scope: FeatureScope, row: Row): Promise<Row>;
  update(scope: FeatureScope, id: string, patch: Partial<Row>): Promise<void>;
  remove(scope: FeatureScope, id: string): Promise<void>;
}

interface Definition<T extends FeatureTable> {
  /** Which rows belong to the scope. RLS has the last word. */
  owned: (live: LiveScope) => Filter<Tables[T]>[];
  order: { column: keyof Tables[T] & string; ascending: boolean }[];
  /** The columns a player may insert. Everything else is withheld by the grants. */
  insertable: readonly (keyof Tables[T] & string)[];
  updatable: readonly (keyof Tables[T] & string)[];
  /** Whose row this is, always taken from the session and never from the caller. */
  stamp: (live: LiveScope) => Partial<Tables[T]>;
}

function pick<Row extends object>(row: Partial<Row>, columns: readonly (keyof Row & string)[]) {
  const result: Partial<Row> = {};
  for (const column of columns) if (row[column] !== undefined) result[column] = row[column];
  return result;
}

function defineFeature<T extends FeatureTable>(
  table: T,
  { owned, order, insertable, updatable, stamp }: Definition<T>,
): FeatureApi<Tables[T]> {
  const byId = (id: string) => [{ column: 'id', op: 'eq', value: id }] as Filter<Tables[T]>[];
  return {
    list: (scope) =>
      whenLive(scope, [], (live) => selectRows(table, { filters: owned(live), order })),
    insert: (scope, row) =>
      whenLive(scope, row, async (live) => {
        const values = { ...pick<Tables[T]>(row, insertable), ...stamp(live) };
        const [created] = await insertRows(table, values);
        if (!created) throw new RequestError(404, 'The row was not created.');
        return created;
      }),
    update: (scope, id, patch) =>
      whenLive(scope, undefined, async () => {
        const values = pick<Tables[T]>(patch, updatable);
        if (Object.keys(values).length === 0) return;
        const rows = await updateRows(table, values, byId(id));
        // Zero rows means that it is gone, or that it belongs to somebody else.
        if (rows.length === 0) throw new RequestError(404, 'The row no longer exists.');
      }),
    remove: (scope, id) =>
      whenLive(scope, undefined, async () => {
        // Already deleted by the partner is just as good.
        await deleteRows(table, byId(id));
      }),
  };
}

const placementTable = defineFeature('world_placements', {
  owned: ({ spaceId, worldId }) => [
    { column: 'space_id', op: 'eq', value: spaceId },
    ...(worldId ? [{ column: 'world_id', op: 'eq', value: worldId } as const] : []),
  ],
  order: [{ column: 'updated_at', ascending: true }],
  insertable: ['id', 'catalog_item_id', 'tile_x', 'tile_y', 'elevation', 'rotation', 'variant'],
  updatable: ['tile_x', 'tile_y', 'elevation', 'rotation', 'variant'],
  stamp: ({ spaceId, userId, worldId }) => ({
    space_id: spaceId,
    world_id: worldId ?? undefined,
    placed_by: userId,
  }),
});

export const placementsApi: FeatureApi<WorldPlacement> = placementTable;

export const PET_ENERGY_BOOST = 15;

/** What a pat does for a pet. Pure, so the store can show it before it is saved. */
export function pettedPatch(
  pet: Pick<Pet, 'energy'>,
  now: Date = new Date(),
): Pick<Pet, 'mood' | 'energy' | 'last_petted_at'> {
  return {
    mood: 'loved',
    energy: Math.min(100, Math.max(0, Math.round(pet.energy)) + PET_ENERGY_BOOST),
    last_petted_at: now.toISOString(),
  };
}

const PET_UPDATABLE = [
  'name', 'variant', 'x', 'y', 'mood', 'energy', 'last_petted_at',
] as const satisfies readonly (keyof Pet & string)[];

const PETS_PAGE_SIZE = 1000;
const PETS_MAX_PAGES = 100;

export interface AdoptPetRequest {
  id: string;
  worldId: string | null;
  species: PetSpecies;
  variant: string;
  name: string;
  x: number;
  y: number;
  expectedCost?: number | null;
}

export { normalizePetRow };

async function updatePetRow(scope: FeatureScope, id: string, patch: Partial<Pet>): Promise<Pet | null> {
  const live = liveScope(scope);
  if (!live) return null;
  const values = pick<Pet>(patch, PET_UPDATABLE);
  if (Object.keys(values).length === 0) return null;
  const rows = await updateRows('pets', values, [
    { column: 'space_id', op: 'eq', value: live.spaceId },
    { column: 'id', op: 'eq', value: id },
  ]);
  // Zero rows means that it is gone, dying, or belongs to another space.
  if (rows.length === 0) throw new RequestError(404, 'The row no longer exists.');
  const first = rows[0] as unknown as Record<string, unknown> | undefined;
  return first && typeof first.id === 'string' && first.id.length > 0
    ? normalizePetRow(first)
    : null;
}

export const petsApi = {
  /** Lists all pets for the space, paging to completion so absence reliably indicates deletion. */
  list: async (scope: FeatureScope): Promise<Pet[]> => {
    const live = liveScope(scope);
    if (!live) return [];
    const collected: Pet[] = [];
    for (let page = 0; page < PETS_MAX_PAGES; page++) {
      const rows = await selectRows('pets', {
        filters: [{ column: 'space_id', op: 'eq', value: live.spaceId }],
        order: [
          { column: 'created_at', ascending: true },
          { column: 'id', ascending: true },
        ],
        limit: PETS_PAGE_SIZE,
        offset: page * PETS_PAGE_SIZE,
      });
      for (const row of rows) {
        collected.push(normalizePetRow(row as unknown as Record<string, unknown>));
      }
      if (rows.length < PETS_PAGE_SIZE) break;
    }
    return collected;
  },
  /** Single-row read for confirming an unverified broadcast hint against Postgres. */
  get: async (scope: FeatureScope, id: string): Promise<Pet | null> => {
    const live = liveScope(scope);
    if (!live) return null;
    const rows = await selectRows('pets', {
      filters: [
        { column: 'space_id', op: 'eq', value: live.spaceId },
        { column: 'id', op: 'eq', value: id },
      ],
      limit: 1,
    });
    const match = rows.find((row) => row.id === id);
    return match ? normalizePetRow(match as unknown as Record<string, unknown>) : null;
  },
  /** Atomic paid pet adoption via `adopt_pet` RPC. Propagates all live errors (never falls back offline). */
  adopt: async (scope: FeatureScope, request: AdoptPetRequest): Promise<AdoptPetResult | null> => {
    const live = liveScope(scope);
    if (!live) return null;
    const canonical = resolvePetCoat(request.species, request.variant).id;
    return adoptPetRpc({
      spaceId: live.spaceId,
      petId: request.id,
      worldId: request.worldId,
      species: request.species,
      variant: canonical,
      name: request.name,
      x: request.x,
      y: request.y,
      ...(request.expectedCost !== undefined ? { expectedCost: request.expectedCost } : {}),
    });
  },
  /** Settles any overdue neglected pets and returns the current adoption price quote. Offline returns null. */
  getAdoptionQuote: (scope: FeatureScope): Promise<PetAdoptionQuote | null> => {
    const live = liveScope(scope);
    if (!live) return Promise.resolve(null);
    return getPetAdoptionQuote(live.spaceId);
  },
  /** Updates living pet fields within the space and returns the server-updated row (including `updated_at`). */
  update: updatePetRow,
  /** Saves a pat, together with where it happened. */
  boost: (
    scope: FeatureScope,
    id: string,
    patch: Pick<Pet, 'mood' | 'energy' | 'last_petted_at'> & Partial<Pick<Pet, 'x' | 'y'>>,
  ): Promise<Pet | null> => updatePetRow(scope, id, patch),
  /** Server-authoritative death claim (manual kill or 36h neglect). Offline returns null. */
  beginDeath: (
    scope: FeatureScope,
    petId: string,
    reason: PetDeathReason,
    at?: { x: number; y: number },
  ): Promise<BeginPetDeathResult | null> => {
    const live = liveScope(scope);
    if (!live) return Promise.resolve(null);
    return beginPetDeath(petId, reason, at);
  },
  /** Server-authoritative delete once >= 5.2s have elapsed since dying_at. Offline returns null. */
  finalizeDeath: (scope: FeatureScope, petId: string): Promise<FinalizePetDeathResult | null> => {
    const live = liveScope(scope);
    if (!live) return Promise.resolve(null);
    return finalizePetDeath(petId);
  },
  /** Sweeps abandoned dying pets older than 12s and returns server_now. Offline returns null. */
  sweepStaleDeaths: (scope: FeatureScope): Promise<SweepStalePetDeathsResult | null> => {
    const live = liveScope(scope);
    if (!live) return Promise.resolve(null);
    return sweepStalePetDeaths(live.spaceId);
  },
};

const checkinTable = defineFeature('daily_checkins', {
  owned: ({ spaceId }) => [{ column: 'space_id', op: 'eq', value: spaceId }],
  order: [{ column: 'checkin_date', ascending: false }],
  insertable: [
    'id', 'checkin_date', 'mood', 'energy', 'sleep_hours', 'note', 'shared_with_partner',
  ],
  updatable: ['checkin_date', 'mood', 'energy', 'sleep_hours', 'note', 'shared_with_partner'],
  stamp: ({ spaceId, userId }) => ({ space_id: spaceId, user_id: userId }),
});

export const checkinsApi: FeatureApi<Tables['daily_checkins']> = {
  ...checkinTable,
  /** One check-in a day. A second one, say from another device, replaces the first. */
  insert: async (scope, row) => {
    try {
      return await checkinTable.insert(scope, row);
    } catch (error) {
      const live = liveScope(scope);
      if (!live || !(error instanceof RequestError) || error.code !== '23505') throw error;
      const { mood, energy, sleep_hours, note, shared_with_partner } = row;
      const [updated] = await updateRows(
        'daily_checkins',
        { mood, energy, sleep_hours, note, shared_with_partner },
        [
          { column: 'space_id', op: 'eq', value: live.spaceId },
          { column: 'user_id', op: 'eq', value: live.userId },
          { column: 'checkin_date', op: 'eq', value: row.checkin_date },
        ],
      );
      if (!updated) throw error;
      return updated;
    }
  },
};

/**
 * Read-only access to historical `gym_sessions` rows (e.g. character inspector summaries).
 * Workout creation and tracking live exclusively in the dedicated fullscreen Gym app.
 */
export const gymApi = {
  list: (scope: FeatureScope): Promise<Tables['gym_sessions'][]> =>
    whenLive(scope, [], (live) =>
      selectRows('gym_sessions', {
        filters: [{ column: 'space_id', op: 'eq', value: live.spaceId }],
        order: [{ column: 'session_date', ascending: false }],
      }),
    ),
};

export const goalsApi = defineFeature('project_goals', {
  owned: ({ spaceId }) => [{ column: 'space_id', op: 'eq', value: spaceId }],
  order: [{ column: 'created_at', ascending: false }],
  insertable: [
    'id',
    'title',
    'category',
    'status',
    'progress_pct',
    'target_date',
    'shared_with_partner',
    'emoji',
    'color_token',
  ],
  updatable: [
    'title',
    'category',
    'status',
    'progress_pct',
    'target_date',
    'shared_with_partner',
    'emoji',
    'color_token',
  ],
  stamp: ({ spaceId, userId }) => ({ space_id: spaceId, user_id: userId }),
});

const dailyTasksTable = defineFeature('daily_tasks', {
  owned: ({ spaceId }) => [{ column: 'space_id', op: 'eq', value: spaceId }],
  order: [
    { column: 'sort_order', ascending: true },
    { column: 'created_at', ascending: true },
  ],
  insertable: [
    'id',
    'goal_id',
    'title',
    'emoji',
    'color_token',
    'scheduled_date',
    'is_completed',
    'shared_with_partner',
    'sort_order',
  ],
  updatable: [
    'goal_id',
    'title',
    'emoji',
    'color_token',
    'scheduled_date',
    'is_completed',
    'shared_with_partner',
    'sort_order',
  ],
  stamp: ({ spaceId, userId }) => ({ space_id: spaceId, user_id: userId }),
});

export const tasksApi = {
  ...dailyTasksTable,
  list: async (scope: FeatureScope): Promise<DailyTask[]> => {
    const rows = await dailyTasksTable.list(scope);
    return rows.map((row) => normalizeDailyTaskRow(row as unknown as Record<string, unknown>));
  },
  insert: async (scope: FeatureScope, row: DailyTask): Promise<DailyTask> => {
    const created = await dailyTasksTable.insert(scope, row);
    return normalizeDailyTaskRow(created as unknown as Record<string, unknown>);
  },
  /** Lists normalized goals for the Goals & Daily Tasks v2 store. */
  listGoals: async (scope: FeatureScope): Promise<ProjectGoal[]> => {
    const rows = await goalsApi.list(scope);
    return rows.map((row) => normalizeProjectGoalRow(row as unknown as Record<string, unknown>));
  },
  /** Server-authoritative atomic toggle + goal progress + coin rewards. Returns null offline. */
  toggle: (
    scope: FeatureScope,
    taskId: string,
    completed: boolean,
    localDate?: string,
  ): Promise<ToggleDailyTaskResult | null> =>
    whenLive(scope, null, () => toggleDailyTask(taskId, completed, localDate)),
  /** Claims manual-mode goal completion reward when eligible. Returns null offline. */
  awardGoalCompleted: (
    scope: FeatureScope,
    goalId: string,
  ): Promise<GoalCompletedAwardResult | null> =>
    whenLive(scope, null, () => awardGoalCompleted(goalId)),
};

export const tripsApi = defineFeature('trips', {
  owned: ({ spaceId }) => [{ column: 'space_id', op: 'eq', value: spaceId }],
  order: [{ column: 'created_at', ascending: false }],
  insertable: [
    'id', 'title', 'destination', 'start_date', 'end_date', 'status', 'notes', 'checklist',
  ],
  updatable: ['title', 'destination', 'start_date', 'end_date', 'status', 'notes', 'checklist'],
  stamp: ({ spaceId, userId }) => ({ space_id: spaceId, created_by: userId }),
});

export const JOURNAL_COLUMNS = [
  'id',
  'user_id',
  'space_id',
  'entry_date',
  'title',
  'body',
  'tags',
  'is_shared',
  'created_at',
  'updated_at',
] as const satisfies readonly (keyof JournalEntry & string)[];

const JOURNAL_ORDER: { column: keyof JournalEntry & string; ascending: boolean }[] = [
  { column: 'entry_date', ascending: false },
  { column: 'created_at', ascending: false },
  { column: 'id', ascending: false },
];

export interface JournalOverview {
  days: ReadonlyMap<string, JournalDayStatus>;
  totalEntries: number | null;
  sharedCount: number;
  privateDayCount: number;
}

export interface JournalHistoryOptions {
  offset: number;
  limit: number;
  day?: string;
  month?: string;
  signal?: AbortSignal;
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_MONTH_RE = /^(\d{4})-(\d{2})$/;
const DECIMAL_INT_RE = /^\d+$/;
const MAX_OVERVIEW_PAGES = 200;
const MAX_OVERVIEW_ATTEMPTS = 3;

export function isValidIsoDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

function parseNonNegativeSafeInt(value: unknown): number {
  if (typeof value === 'number') {
    if (Number.isSafeInteger(value) && value >= 0) return value;
    throw new Error('Invalid journal overview count.');
  }
  if (typeof value === 'string' && DECIMAL_INT_RE.test(value)) {
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed) && parsed >= 0) return parsed;
  }
  throw new Error('Invalid journal overview count.');
}

function monthRange(monthKey: string): { start: string; nextStart: string } {
  const match = ISO_MONTH_RE.exec(monthKey);
  if (!match) throw new Error('Invalid journal month filter.');
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (month < 1 || month > 12) throw new Error('Invalid journal month filter.');
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return {
    start: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`,
    nextStart: `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}-01`,
  };
}

/** Validates and normalizes rows returned by `get_member_journal_overview`. */
export function normalizeJournalOverview(
  rows: readonly JournalOverviewRow[],
  mode: 'self' | 'partner',
): JournalOverview {
  if (!Array.isArray(rows)) throw new Error('Invalid journal overview response.');
  const days = new Map<string, JournalDayStatus>();
  if (rows.length === 0) {
    return {
      days,
      totalEntries: mode === 'self' ? 0 : null,
      sharedCount: 0,
      privateDayCount: 0,
    };
  }

  let totalEntries: number | null | undefined;
  let sharedCount: number | undefined;

  for (const row of rows) {
    if (!row || typeof row !== 'object') throw new Error('Malformed journal overview row.');
    if (!isValidIsoDate(row.out_entry_date)) throw new Error('Invalid journal overview date.');
    if (row.out_status !== 'private' && row.out_status !== 'shared') {
      throw new Error('Invalid journal overview status.');
    }

    const rowShared = parseNonNegativeSafeInt(row.out_shared_count);
    let rowTotal: number | null;
    if (mode === 'partner') {
      if (row.out_total_entries !== null) {
        throw new Error('Unexpected private entry total in partner journal overview.');
      }
      rowTotal = null;
    } else {
      rowTotal = parseNonNegativeSafeInt(row.out_total_entries);
    }

    if (sharedCount === undefined) {
      sharedCount = rowShared;
      totalEntries = rowTotal;
    } else if (sharedCount !== rowShared || totalEntries !== rowTotal) {
      throw new Error('Inconsistent journal overview totals.');
    }

    const existing = days.get(row.out_entry_date);
    if (existing !== 'shared') {
      days.set(row.out_entry_date, row.out_status);
    }
  }

  let privateDayCount = 0;
  for (const status of days.values()) {
    if (status === 'private') privateDayCount += 1;
  }

  return {
    days,
    totalEntries: totalEntries ?? (mode === 'self' ? 0 : null),
    sharedCount: sharedCount ?? 0,
    privateDayCount,
  };
}

function normalizeJournalRow(row: JournalEntry): JournalEntry {
  return {
    ...row,
    space_id: row.space_id ?? null,
    is_shared: Boolean(row.is_shared),
    tags: Array.isArray(row.tags)
      ? row.tags.filter((tag): tag is string => typeof tag === 'string')
      : [],
  };
}

const journalTable = defineFeature('journal_entries', {
  owned: ({ userId }) => [{ column: 'user_id', op: 'eq', value: userId }],
  order: JOURNAL_ORDER,
  insertable: ['id', 'entry_date', 'title', 'body', 'tags', 'is_shared'],
  updatable: ['entry_date', 'title', 'body', 'tags', 'is_shared'],
  // New authenticated entries belong to the active space. Sharing is opt-in per entry.
  stamp: ({ spaceId, userId }) => ({ space_id: spaceId, user_id: userId }),
});

export const journalApi = {
  ...journalTable,
  list: (scope: FeatureScope): Promise<JournalEntry[]> =>
    whenLive(scope, [], async (live) => {
      const rows = await selectRows('journal_entries', {
        columns: JOURNAL_COLUMNS,
        filters: [{ column: 'user_id', op: 'eq', value: live.userId }],
        order: JOURNAL_ORDER,
      });
      return rows.map(normalizeJournalRow);
    }),
  insert: async (scope: FeatureScope, row: JournalEntry): Promise<JournalEntry> => {
    const created = await journalTable.insert(scope, row);
    if (liveScope(scope) && row.is_shared && created.is_shared !== true) {
      throw new RequestError(500, 'Sharing could not be saved.');
    }
    return normalizeJournalRow(created);
  },
  overview: (
    scope: FeatureScope,
    targetUserId: string,
    options?: { signal?: AbortSignal },
  ): Promise<JournalOverview> => {
    const mode = scope.userId === targetUserId ? 'self' : 'partner';
    const empty: JournalOverview = {
      days: new Map(),
      totalEntries: mode === 'self' ? 0 : null,
      sharedCount: 0,
      privateDayCount: 0,
    };
    return whenLive(scope, empty, async (live) => {
      const resolvedMode = targetUserId === live.userId ? 'self' : 'partner';
      for (let attempt = 0; attempt < MAX_OVERVIEW_ATTEMPTS; attempt++) {
        const collected: JournalOverviewRow[] = [];
        let beforeDate: string | undefined;
        let expectedTotal: number | null | undefined;
        let expectedShared: number | undefined;
        let totalsDrifted = false;

        for (let pageIndex = 0; pageIndex < MAX_OVERVIEW_PAGES; pageIndex++) {
          const page = await getMemberJournalOverview(live.spaceId, targetUserId, beforeDate, options);
          if (!Array.isArray(page)) throw new Error('Invalid journal overview response.');
          if (page.length === 0) break;

          const normalizedPage = normalizeJournalOverview(page, resolvedMode);
          if (expectedShared === undefined) {
            expectedShared = normalizedPage.sharedCount;
            expectedTotal = normalizedPage.totalEntries;
          } else if (
            normalizedPage.sharedCount !== expectedShared ||
            normalizedPage.totalEntries !== expectedTotal
          ) {
            totalsDrifted = true;
            break;
          }

          let oldestDate = page[0]!.out_entry_date;
          for (const row of page) {
            if (row.out_entry_date < oldestDate) oldestDate = row.out_entry_date;
          }
          if (beforeDate !== undefined && oldestDate >= beforeDate) {
            throw new Error('Journal overview pagination did not advance.');
          }
          collected.push(...page);
          beforeDate = oldestDate;
        }

        if (!totalsDrifted) {
          return normalizeJournalOverview(collected, resolvedMode);
        }
      }
      throw new Error('Journal overview changed while loading.');
    });
  },
  historyPage: (
    scope: FeatureScope,
    targetUserId: string,
    options: JournalHistoryOptions,
  ): Promise<JournalEntry[]> =>
    whenLive(scope, [], async (live) => {
      const self = targetUserId === live.userId;
      const filters: Filter<JournalEntry>[] = self
        ? [{ column: 'user_id', op: 'eq', value: live.userId }]
        : [
            { column: 'user_id', op: 'eq', value: targetUserId },
            { column: 'space_id', op: 'eq', value: live.spaceId },
            { column: 'is_shared', op: 'eq', value: true },
          ];

      if (options.day) {
        if (!isValidIsoDate(options.day)) throw new Error('Invalid journal day filter.');
        filters.push({ column: 'entry_date', op: 'eq', value: options.day });
      } else if (options.month) {
        const { start, nextStart } = monthRange(options.month);
        filters.push(
          { column: 'entry_date', op: 'gte', value: start },
          { column: 'entry_date', op: 'lt', value: nextStart },
        );
      }

      const rows = await selectRows(
        'journal_entries',
        {
          columns: JOURNAL_COLUMNS,
          filters,
          order: JOURNAL_ORDER,
          limit: options.limit,
          offset: options.offset,
        },
        options.signal ? { signal: options.signal } : undefined,
      );
      if (!Array.isArray(rows)) throw new Error('Invalid journal history response.');
      const normalized = rows.map(normalizeJournalRow);
      if (!self) {
        for (const entry of normalized) {
          if (
            entry.user_id !== targetUserId ||
            entry.space_id !== live.spaceId ||
            entry.is_shared !== true
          ) {
            throw new Error('Invalid partner journal response.');
          }
        }
      }
      return normalized;
    }),
};

const cycleTable = defineFeature('cycle_logs', {
  owned: ({ userId }) => [{ column: 'user_id', op: 'eq', value: userId }],
  order: [{ column: 'start_date', ascending: false }],
  insertable: [
    'id', 'start_date', 'end_date', 'flow_level', 'symptoms', 'notes', 'share_phase_summary',
  ],
  updatable: [
    'start_date', 'end_date', 'flow_level', 'symptoms', 'notes', 'share_phase_summary',
  ],
  stamp: ({ spaceId, userId }) => ({ user_id: userId, space_id: spaceId }),
});

export const cycleApi = {
  ...cycleTable,
  /** Every log in one statement, so that switching it off can never half work. */
  setSharing: (scope: FeatureScope, shared: boolean) =>
    whenLive<void>(scope, undefined, async (live) => {
      await updateRows('cycle_logs', { share_phase_summary: shared }, [
        { column: 'user_id', op: 'eq', value: live.userId },
      ]);
    }),
  partnerSummary: (scope: FeatureScope) =>
    whenLive(scope, null, (live) => getPartnerCycleSummary(live.spaceId)),
};
