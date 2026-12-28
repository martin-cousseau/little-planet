/**
 * Typed CRUD for build mode, pets and the life modules.
 *
 * Every helper takes the scope it acts in. Without a space or a user, or on a
 * deployment without Supabase, nothing is sent: lists are empty and writes echo
 * what they were given, so that the local preview behaves like the real thing.
 */

import {
  beginPetDeath,
  deleteRows,
  finalizePetDeath,
  getPartnerCycleSummary,
  insertRows,
  isNotConfigured,
  normalizePetRow,
  RequestError,
  selectRows,
  sweepStalePetDeaths,
  updateRows,
  type BeginPetDeathResult,
  type Filter,
  type FinalizePetDeathResult,
  type Pet,
  type PetDeathReason,
  type SweepStalePetDeathsResult,
  type Tables,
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
  | 'pets'
  | 'daily_checkins'
  | 'gym_sessions'
  | 'project_goals'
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

const petTable = defineFeature('pets', {
  owned: ({ spaceId }) => [{ column: 'space_id', op: 'eq', value: spaceId }],
  order: [{ column: 'created_at', ascending: true }],
  insertable: [
    'id', 'species', 'species_id', 'name', 'variant', 'x', 'y', 'mood', 'energy', 'last_petted_at',
  ],
  updatable: ['name', 'variant', 'x', 'y', 'mood', 'energy', 'last_petted_at', 'world_id'],
  stamp: ({ spaceId, userId, worldId }) => ({
    space_id: spaceId,
    world_id: worldId,
    created_by: userId,
  }),
});

export { normalizePetRow };

export const petsApi = {
  ...petTable,
  list: async (scope: FeatureScope): Promise<Pet[]> => {
    const rows = await petTable.list(scope);
    return rows.map((row) => normalizePetRow(row as unknown as Record<string, unknown>));
  },
  /** Single-row read for confirming an unverified broadcast hint against Postgres. */
  get: (scope: FeatureScope, id: string): Promise<Pet | null> =>
    whenLive(scope, null, async (live) => {
      const rows = await selectRows('pets', {
        filters: [
          { column: 'space_id', op: 'eq', value: live.spaceId },
          { column: 'id', op: 'eq', value: id },
        ],
        limit: 1,
      });
      const match = rows.find((row) => row.id === id);
      return match ? normalizePetRow(match as unknown as Record<string, unknown>) : null;
    }),
  insert: async (scope: FeatureScope, row: Pet): Promise<Pet> => {
    const created = await petTable.insert(scope, row);
    return normalizePetRow(created as unknown as Record<string, unknown>);
  },
  /** species_id is the older name of the column. Both are kept the same. */
  adopt: async (scope: FeatureScope, pet: Pet): Promise<Pet> => {
    const created = await petTable.insert(scope, { ...pet, species_id: pet.species });
    return normalizePetRow(created as unknown as Record<string, unknown>);
  },
  /** Saves a pat, together with where it happened. */
  boost: (
    scope: FeatureScope,
    id: string,
    patch: Pick<Pet, 'mood' | 'energy' | 'last_petted_at'> & Partial<Pick<Pet, 'x' | 'y'>>,
  ) => petTable.update(scope, id, patch),
  /** Server-authoritative death claim (manual kill or 36h neglect). Offline returns null. */
  beginDeath: (
    scope: FeatureScope,
    petId: string,
    reason: PetDeathReason,
    at?: { x: number; y: number },
  ): Promise<BeginPetDeathResult | null> =>
    whenLive(scope, null, () => beginPetDeath(petId, reason, at)),
  /** Server-authoritative delete once >= 5.2s have elapsed since dying_at. Offline returns null. */
  finalizeDeath: (scope: FeatureScope, petId: string): Promise<FinalizePetDeathResult | null> =>
    whenLive(scope, null, () => finalizePetDeath(petId)),
  /** Sweeps abandoned dying pets older than 12s and returns server_now. Offline returns null. */
  sweepStaleDeaths: (scope: FeatureScope): Promise<SweepStalePetDeathsResult | null> =>
    whenLive(scope, null, (live) => sweepStalePetDeaths(live.spaceId)),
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

export const gymApi = defineFeature('gym_sessions', {
  owned: ({ spaceId }) => [{ column: 'space_id', op: 'eq', value: spaceId }],
  order: [{ column: 'session_date', ascending: false }],
  insertable: ['id', 'session_date', 'title', 'exercises', 'duration_min', 'notes'],
  updatable: ['session_date', 'title', 'exercises', 'duration_min', 'notes'],
  stamp: ({ spaceId, userId }) => ({ space_id: spaceId, user_id: userId }),
});

export const goalsApi = defineFeature('project_goals', {
  owned: ({ spaceId }) => [{ column: 'space_id', op: 'eq', value: spaceId }],
  order: [{ column: 'created_at', ascending: false }],
  insertable: [
    'id', 'title', 'category', 'status', 'progress_pct', 'target_date', 'shared_with_partner',
  ],
  updatable: ['title', 'category', 'status', 'progress_pct', 'target_date', 'shared_with_partner'],
  stamp: ({ spaceId, userId }) => ({ space_id: spaceId, user_id: userId }),
});

export const tripsApi = defineFeature('trips', {
  owned: ({ spaceId }) => [{ column: 'space_id', op: 'eq', value: spaceId }],
  order: [{ column: 'created_at', ascending: false }],
  insertable: [
    'id', 'title', 'destination', 'start_date', 'end_date', 'status', 'notes', 'checklist',
  ],
  updatable: ['title', 'destination', 'start_date', 'end_date', 'status', 'notes', 'checklist'],
  stamp: ({ spaceId, userId }) => ({ space_id: spaceId, created_by: userId }),
});

export const journalApi = defineFeature('journal_entries', {
  owned: ({ userId }) => [{ column: 'user_id', op: 'eq', value: userId }],
  order: [{ column: 'entry_date', ascending: false }],
  insertable: ['id', 'entry_date', 'title', 'body', 'tags'],
  updatable: ['entry_date', 'title', 'body', 'tags'],
  // No space. A journal entry has nothing that ties it to the partner.
  stamp: ({ userId }) => ({ user_id: userId }),
});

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
