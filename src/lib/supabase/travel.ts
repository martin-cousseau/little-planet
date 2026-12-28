import {
  type TravelApi,
  type TravelMutationTarget,
  type TravelPage,
  type TravelScope,
  type TravelTrip,
  type TravelTripInput,
  type TravelTripSummary,
  travelArchiveResponseSchema,
  travelDeleteResponseSchema,
  travelDetailResponseSchema,
  travelPageSchema,
  travelScopeResponseSchema,
  travelTripResponseSchema,
  travelUnarchiveResponseSchema,
  travelVersionResponseSchema,
} from '@/features/travel/contracts';
import { postJson } from './client';

const PATH = '/api/travel';
const MAX_PAGES = 2000;
const DEFAULT_MAX_SNAPSHOT_RETRIES = 3;

function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }
}

function assertScopeMatch(
  scope: TravelScope,
  response: { viewerId: string; spaceId: string },
): void {
  if (response.viewerId !== scope.userId || response.spaceId !== scope.spaceId) {
    throw new Error('Travel response scope mismatch.');
  }
}

function assertRowScope(scope: TravelScope, row: TravelTripSummary): void {
  if (row.owner_id !== scope.userId || row.space_id !== scope.spaceId) {
    throw new Error('Travel trip scope mismatch.');
  }
}

/** Resolves the authenticated player's active Travel scope, or null when no space exists. */
export async function fetchTravelScope(signal?: AbortSignal): Promise<TravelScope | null> {
  assertNotAborted(signal);
  const raw = await postJson<unknown>(PATH, { action: 'scope' }, { signal });
  const parsed = travelScopeResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('Malformed travel scope response.');
  }
  return parsed.data.scope;
}

/** Reads the owner's current monotonic Travel sync version. */
export async function fetchTravelVersion(
  scope: TravelScope,
  signal?: AbortSignal,
): Promise<number> {
  assertNotAborted(signal);
  const raw = await postJson<unknown>(PATH, { action: 'version', scope }, { signal });
  const parsed = travelVersionResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('Malformed travel version response.');
  }
  assertScopeMatch(scope, parsed.data);
  return parsed.data.revision;
}

/** Fetches one keyset-paginated summary page of the owner's trips. */
export async function fetchTravelPage(
  scope: TravelScope,
  afterId?: string,
  signal?: AbortSignal,
): Promise<TravelPage> {
  assertNotAborted(signal);
  const payload = {
    action: 'page' as const,
    scope,
    ...(afterId ? { afterId } : {}),
  };
  const raw = await postJson<unknown>(PATH, payload, { signal });
  const parsed = travelPageSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('Malformed travel page response.');
  }
  assertScopeMatch(scope, parsed.data);
  for (const row of parsed.data.rows) {
    assertRowScope(scope, row);
  }
  return parsed.data;
}

/** Fetches full trip details (including `notes`) on demand for a single trip. */
export async function fetchTravelDetail(
  scope: TravelScope,
  id: string,
  signal?: AbortSignal,
): Promise<TravelTrip> {
  assertNotAborted(signal);
  const raw = await postJson<unknown>(PATH, { action: 'detail', scope, id }, { signal });
  const parsed = travelDetailResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('Malformed travel detail response.');
  }
  assertScopeMatch(scope, parsed.data);
  assertRowScope(scope, parsed.data.trip);
  if (parsed.data.trip.id !== id) {
    throw new Error('Travel detail ID mismatch.');
  }
  return parsed.data.trip;
}

/** Creates a manual trip using a client-generated UUID so retries remain safe. */
export async function createTravelTrip(
  scope: TravelScope,
  id: string,
  input: TravelTripInput,
  timeZone: string,
): Promise<TravelTrip> {
  const raw = await postJson<unknown>(PATH, {
    action: 'create',
    scope,
    id,
    input,
    timeZone,
  });
  const parsed = travelTripResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('Malformed travel create response.');
  }
  assertScopeMatch(scope, parsed.data);
  assertRowScope(scope, parsed.data.trip);
  if (parsed.data.trip.id !== id) {
    throw new Error('Travel create ID mismatch.');
  }
  return parsed.data.trip;
}

/** Updates an unarchived trip with compare-and-swap revision verification. */
export async function updateTravelTrip(
  scope: TravelScope,
  target: TravelMutationTarget,
  input: TravelTripInput,
  timeZone: string,
): Promise<TravelTrip> {
  const raw = await postJson<unknown>(PATH, {
    action: 'update',
    scope,
    target,
    input,
    timeZone,
  });
  const parsed = travelTripResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('Malformed travel update response.');
  }
  assertScopeMatch(scope, parsed.data);
  assertRowScope(scope, parsed.data.trip);
  if (parsed.data.trip.id !== target.id) {
    throw new Error('Travel update ID mismatch.');
  }
  return parsed.data.trip;
}

/** Deletes a trip with compare-and-swap revision verification. */
export async function deleteTravelTrip(
  scope: TravelScope,
  target: TravelMutationTarget,
): Promise<void> {
  const raw = await postJson<unknown>(PATH, {
    action: 'delete',
    scope,
    target,
  });
  const parsed = travelDeleteResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('Malformed travel delete response.');
  }
  assertScopeMatch(scope, parsed.data);
  if (parsed.data.deletedId !== target.id) {
    throw new Error('Travel delete ID mismatch.');
  }
}

/** Atomically archives one or more confirmed completed trips. */
export async function archiveCompletedTravelTrips(
  scope: TravelScope,
  targets: readonly TravelMutationTarget[],
): Promise<{ count: number }> {
  const raw = await postJson<unknown>(PATH, {
    action: 'archiveCompleted',
    scope,
    targets: [...targets],
  });
  const parsed = travelArchiveResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('Malformed travel archive response.');
  }
  assertScopeMatch(scope, parsed.data);
  return { count: parsed.data.count };
}

/** Restores one archived trip with compare-and-swap revision verification. */
export async function unarchiveTravelTrip(
  scope: TravelScope,
  target: TravelMutationTarget,
): Promise<TravelTripSummary> {
  const raw = await postJson<unknown>(PATH, {
    action: 'unarchive',
    scope,
    target,
  });
  const parsed = travelUnarchiveResponseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error('Malformed travel unarchive response.');
  }
  assertScopeMatch(scope, parsed.data);
  assertRowScope(scope, parsed.data.trip);
  if (parsed.data.trip.id !== target.id) {
    throw new Error('Travel unarchive ID mismatch.');
  }
  return parsed.data.trip;
}

/** Default authenticated browser client matching the `TravelApi` contract. */
export const travelApi: TravelApi = {
  scope: fetchTravelScope,
  version: fetchTravelVersion,
  page: fetchTravelPage,
  detail: fetchTravelDetail,
  create: createTravelTrip,
  update: updateTravelTrip,
  remove: deleteTravelTrip,
  archiveCompleted: archiveCompletedTravelTrips,
  unarchive: unarchiveTravelTrip,
};

export interface LoadAllTravelTripsOptions {
  signal?: AbortSignal;
  api?: Pick<TravelApi, 'version' | 'page'>;
  maxSnapshotRetries?: number;
}

export interface TravelSnapshot {
  revision: number;
  trips: TravelTripSummary[];
}

/**
 * Loads the authenticated owner's complete Travel history beyond PostgREST's
 * 1,000-row default limit using keyset pagination (`id > afterId`).
 *
 * Reads the owner's sync version before and after collecting all pages so a
 * concurrent mutation mid-snapshot triggers a clean bounded retry.
 */
export async function loadAllTravelTrips(
  scope: TravelScope,
  options: LoadAllTravelTripsOptions = {},
): Promise<TravelSnapshot> {
  const { signal, api = travelApi, maxSnapshotRetries = DEFAULT_MAX_SNAPSHOT_RETRIES } = options;

  for (let attempt = 0; attempt <= maxSnapshotRetries; attempt++) {
    assertNotAborted(signal);
    const versionBefore = await api.version(scope, signal);

    const byId = new Map<string, TravelTripSummary>();
    const seenCursors = new Set<string>();
    let afterId: string | undefined;
    let exhausted = false;

    for (let pageIndex = 0; pageIndex < MAX_PAGES; pageIndex++) {
      assertNotAborted(signal);
      const page = await api.page(scope, afterId, signal);
      assertScopeMatch(scope, page);

      if (page.rows.length === 0) {
        exhausted = true;
        break;
      }

      for (const row of page.rows) {
        assertRowScope(scope, row);
        byId.set(row.id, row);
      }

      if (page.nextAfterId === null) {
        exhausted = true;
        break;
      }

      const normalizedCursor = page.nextAfterId.toLowerCase();
      if (
        seenCursors.has(normalizedCursor) ||
        (afterId !== undefined && normalizedCursor <= afterId.toLowerCase())
      ) {
        throw new Error('Travel pagination cursor did not advance.');
      }

      seenCursors.add(normalizedCursor);
      afterId = page.nextAfterId;
    }

    if (!exhausted) {
      throw new Error('Travel pagination exceeded maximum page limit.');
    }

    assertNotAborted(signal);
    const versionAfter = await api.version(scope, signal);
    if (versionBefore === versionAfter) {
      return {
        revision: versionAfter,
        trips: [...byId.values()],
      };
    }
  }

  throw new Error('Travel snapshot changed repeatedly during pagination.');
}
