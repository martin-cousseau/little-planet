import 'server-only';

import { z } from 'zod';
import { msToDay } from '@/features/analytics/calendar';
import {
  TRAVEL_PAGE_SIZE,
  type TravelArchiveResponse,
  type TravelDeleteResponse,
  type TravelDetailResponse,
  type TravelErrorCode,
  type TravelMutationTarget,
  type TravelPage,
  type TravelScope,
  type TravelTrip,
  type TravelTripInput,
  type TravelTripResponse,
  type TravelTripSummary,
  type TravelUnarchiveResponse,
  type TravelVersionResponse,
  travelTripSchema,
  travelTripSummarySchema,
  validateTravelTripDates,
} from '@/features/travel/contracts';
import { canonicalCountryName } from '@/features/travel/countries';
import { ApiError, supabase } from './server';

export { TRAVEL_PAGE_SIZE };

/**
 * Fixed application projections. Administrative import columns (`source_fields`,
 * `external_ref`) are strictly excluded and must never be requested.
 */
export const TRAVEL_SUMMARY_COLUMNS = [
  'id',
  'space_id',
  'owner_id',
  'country_code',
  'country_name',
  'city',
  'lat',
  'lng',
  'start_date',
  'end_date',
  'status',
  'archived_at',
  'source',
  'journey_ref',
  'schengen_override',
  'revision',
  'created_at',
  'updated_at',
].join(',');

export const TRAVEL_DETAIL_COLUMNS = `${TRAVEL_SUMMARY_COLUMNS},notes`;

const rest = (path: string) => `/rest/v1/${path}`;

const spaceRowsSchema = z.array(
  z.object({
    space_id: z.uuid().nullable(),
  }),
);

function parseOrBadGateway<T>(schema: z.ZodType<T>, raw: unknown, message: string): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new ApiError(502, message, 'TRAVEL_BAD_RESPONSE');
  }
  return parsed.data;
}

function assertRowScope(row: TravelTripSummary, scope: TravelScope): void {
  if (row.owner_id !== scope.userId || row.space_id !== scope.spaceId) {
    throw new ApiError(502, 'Travel row scope mismatch', 'TRAVEL_BAD_RESPONSE');
  }
}

function parseScopedSummaries(raw: unknown, scope: TravelScope): TravelTripSummary[] {
  const rows = parseOrBadGateway(
    z.array(travelTripSummarySchema),
    raw,
    'Unexpected travel summary payload',
  );
  for (const row of rows) {
    assertRowScope(row, scope);
  }
  return rows;
}

function parseScopedDetails(raw: unknown, scope: TravelScope): TravelTrip[] {
  const rows = parseOrBadGateway(
    z.array(travelTripSchema),
    raw,
    'Unexpected travel detail payload',
  );
  for (const row of rows) {
    assertRowScope(row, scope);
  }
  return rows;
}

function resolveTodayOrThrow(timeZone: string, nowMs: number): string {
  const today = msToDay(nowMs, timeZone);
  if (!today) {
    throw new ApiError(400, 'Invalid time zone.', 'INVALID_TRAVEL_INPUT');
  }
  return today;
}

function assertValidDatesForWrite(input: TravelTripInput, timeZone: string, nowMs: number): void {
  const today = resolveTodayOrThrow(timeZone, nowMs);
  const check = validateTravelTripDates(input, today);
  if (!check.valid) {
    throw new ApiError(400, 'Invalid travel trip dates.', 'INVALID_TRAVEL_INPUT');
  }
}

/**
 * Resolves the authenticated player's active Travel space using the same
 * preference rules as /api/gym: active `wardrobe_state.space_id` when the
 * player is still a member of that space, otherwise their oldest membership.
 */
export async function resolveTravelScope(
  token: string,
  userId: string,
): Promise<TravelScope | null> {
  const [membershipsRaw, wardrobeRaw] = await Promise.all([
    supabase(
      rest(`space_members?user_id=eq.${userId}&select=space_id&order=joined_at.asc,space_id.asc`),
      { token },
    ),
    supabase(rest(`wardrobe_state?user_id=eq.${userId}&select=space_id`), { token }),
  ]);

  const memberships = parseOrBadGateway(
    spaceRowsSchema,
    membershipsRaw,
    'Unexpected membership response',
  )
    .map((row) => row.space_id)
    .filter((id): id is string => id !== null);

  if (memberships.length === 0) return null;

  const activeSpaceId = parseOrBadGateway(
    spaceRowsSchema,
    wardrobeRaw,
    'Unexpected wardrobe state response',
  )[0]?.space_id;

  const spaceId =
    activeSpaceId && memberships.includes(activeSpaceId) ? activeSpaceId : memberships[0]!;

  return { userId, spaceId };
}

/**
 * Independently resolves authority from the verified session and compares the
 * client-supplied scope assertion to guard against stale sessions.
 */
export async function verifyTravelScope(
  token: string,
  userId: string,
  requestedScope: TravelScope,
): Promise<TravelScope> {
  if (requestedScope.userId !== userId) {
    throw new ApiError(403, 'Space access denied.', 'SPACE_FORBIDDEN');
  }

  const active = await resolveTravelScope(token, userId);
  if (!active || active.spaceId !== requestedScope.spaceId) {
    throw new ApiError(403, 'Space access denied.', 'SPACE_FORBIDDEN');
  }

  return active;
}

/** Reads the owner's current monotonic Travel sync version (0 before first trip). */
export async function fetchTravelVersion(
  token: string,
  scope: TravelScope,
): Promise<TravelVersionResponse> {
  const raw = await supabase(
    rest(
      `travel_sync_versions?select=space_id,owner_id,revision` +
        `&space_id=eq.${scope.spaceId}&owner_id=eq.${scope.userId}&limit=1`,
    ),
    { token },
  );

  const rows = parseOrBadGateway(
    z.array(
      z.strictObject({
        space_id: z.literal(scope.spaceId),
        owner_id: z.literal(scope.userId),
        revision: z.number().int().positive(),
      }),
    ),
    raw,
    'Unexpected travel version response',
  );

  return {
    viewerId: scope.userId,
    spaceId: scope.spaceId,
    revision: rows[0]?.revision ?? 0,
  };
}

/**
 * Fetches one fixed-projection, keyset-paginated (`id > afterId`) summary page
 * of the owner's trips (page size 500, excluding notes and import-only columns).
 */
export async function fetchTravelPage(
  token: string,
  scope: TravelScope,
  afterId?: string,
): Promise<TravelPage> {
  const cursorClause = afterId ? `&id=gt.${afterId}` : '';
  const raw = await supabase(
    rest(
      `travel_trips?select=${TRAVEL_SUMMARY_COLUMNS}` +
        `&space_id=eq.${scope.spaceId}&owner_id=eq.${scope.userId}` +
        `${cursorClause}&order=id.asc&limit=${TRAVEL_PAGE_SIZE}`,
    ),
    { token },
  );

  const rows = parseScopedSummaries(raw, scope);
  let nextAfterId: string | null = null;
  if (rows.length > 0) {
    const lastId = rows[rows.length - 1]!.id;
    if (afterId && lastId.toLowerCase() <= afterId.toLowerCase()) {
      throw new ApiError(502, 'Travel pagination cursor did not advance', 'TRAVEL_BAD_CURSOR');
    }
    nextAfterId = lastId;
  }

  return {
    viewerId: scope.userId,
    spaceId: scope.spaceId,
    rows,
    nextAfterId,
  };
}

/** Fetches one owner-private trip including `notes` on demand. */
export async function fetchTravelDetail(
  token: string,
  scope: TravelScope,
  id: string,
): Promise<TravelDetailResponse> {
  const raw = await supabase(
    rest(
      `travel_trips?select=${TRAVEL_DETAIL_COLUMNS}` +
        `&id=eq.${id}&space_id=eq.${scope.spaceId}&owner_id=eq.${scope.userId}&limit=1`,
    ),
    { token },
  );

  const rows = parseScopedDetails(raw, scope);
  const trip = rows[0];
  if (!trip) {
    throw new ApiError(404, 'Trip not found.', 'TRAVEL_NOT_FOUND');
  }
  if (trip.id !== id) {
    throw new ApiError(502, 'Unexpected travel detail ID', 'TRAVEL_BAD_RESPONSE');
  }

  return {
    viewerId: scope.userId,
    spaceId: scope.spaceId,
    trip,
  };
}

/** Creates a manual owner-private trip, deriving canonical `country_name` server-side. */
export async function createTravelTrip(
  token: string,
  scope: TravelScope,
  id: string,
  input: TravelTripInput,
  timeZone: string,
  nowMs = Date.now(),
): Promise<TravelTripResponse> {
  assertValidDatesForWrite(input, timeZone, nowMs);

  const raw = await supabase(rest(`travel_trips?select=${TRAVEL_DETAIL_COLUMNS}`), {
    token,
    method: 'POST',
    prefer: 'return=representation',
    body: {
      id,
      space_id: scope.spaceId,
      owner_id: scope.userId,
      country_code: input.country_code,
      country_name: canonicalCountryName(input.country_code),
      city: input.city,
      lat: input.lat,
      lng: input.lng,
      start_date: input.start_date,
      end_date: input.end_date,
      status: input.status,
      notes: input.notes,
      schengen_override: input.schengen_override,
    },
  });

  const rows = parseScopedDetails(raw, scope);
  const trip = rows[0];
  if (!trip || rows.length !== 1 || trip.id !== id) {
    throw new ApiError(502, 'Unexpected travel create response', 'TRAVEL_BAD_RESPONSE');
  }

  return {
    viewerId: scope.userId,
    spaceId: scope.spaceId,
    trip,
  };
}

/**
 * Updates an active (unarchived) trip using compare-and-swap on `revision`.
 * Returns 409 `TRAVEL_CONFLICT` if zero rows match (stale revision, archived, or gone).
 */
export async function updateTravelTrip(
  token: string,
  scope: TravelScope,
  target: TravelMutationTarget,
  input: TravelTripInput,
  timeZone: string,
  nowMs = Date.now(),
): Promise<TravelTripResponse> {
  assertValidDatesForWrite(input, timeZone, nowMs);

  const raw = await supabase(
    rest(
      `travel_trips?select=${TRAVEL_DETAIL_COLUMNS}` +
        `&id=eq.${target.id}&space_id=eq.${scope.spaceId}&owner_id=eq.${scope.userId}` +
        `&revision=eq.${target.revision}&archived_at=is.null`,
    ),
    {
      token,
      method: 'PATCH',
      prefer: 'return=representation',
      body: {
        country_code: input.country_code,
        country_name: canonicalCountryName(input.country_code),
        city: input.city,
        lat: input.lat,
        lng: input.lng,
        start_date: input.start_date,
        end_date: input.end_date,
        status: input.status,
        notes: input.notes,
        schengen_override: input.schengen_override,
      },
    },
  );

  const rows = parseScopedDetails(raw, scope);
  if (rows.length === 0) {
    throw new ApiError(409, 'Trip revision conflict.', 'TRAVEL_CONFLICT');
  }
  const trip = rows[0]!;
  if (rows.length !== 1 || trip.id !== target.id) {
    throw new ApiError(502, 'Unexpected travel update response', 'TRAVEL_BAD_RESPONSE');
  }

  return {
    viewerId: scope.userId,
    spaceId: scope.spaceId,
    trip,
  };
}

/**
 * Deletes a trip using compare-and-swap on `revision`.
 * Returns 409 `TRAVEL_CONFLICT` if zero rows match.
 */
export async function deleteTravelTrip(
  token: string,
  scope: TravelScope,
  target: TravelMutationTarget,
): Promise<TravelDeleteResponse> {
  const raw = await supabase(
    rest(
      `travel_trips?select=id` +
        `&id=eq.${target.id}&space_id=eq.${scope.spaceId}&owner_id=eq.${scope.userId}` +
        `&revision=eq.${target.revision}`,
    ),
    {
      token,
      method: 'DELETE',
      prefer: 'return=representation',
    },
  );

  const rows = parseOrBadGateway(
    z.array(z.strictObject({ id: z.literal(target.id) })),
    raw,
    'Unexpected travel delete response',
  );

  if (rows.length === 0) {
    throw new ApiError(409, 'Trip revision conflict.', 'TRAVEL_CONFLICT');
  }
  if (rows.length !== 1) {
    throw new ApiError(502, 'Unexpected travel delete response', 'TRAVEL_BAD_RESPONSE');
  }

  return {
    viewerId: scope.userId,
    spaceId: scope.spaceId,
    deletedId: target.id,
  };
}

/**
 * Atomically archives one or more confirmed completed trips via the
 * `archive_completed_travel_trips` RPC with per-row revision checks.
 */
export async function archiveCompletedTravelTrips(
  token: string,
  scope: TravelScope,
  targets: readonly TravelMutationTarget[],
): Promise<TravelArchiveResponse> {
  const raw = await supabase(rest('rpc/archive_completed_travel_trips'), {
    token,
    method: 'POST',
    body: {
      p_space_id: scope.spaceId,
      p_targets: targets.map((target) => ({
        id: target.id,
        revision: target.revision,
      })),
    },
  });

  const count = parseOrBadGateway(
    z.number().int().positive(),
    raw,
    'Unexpected travel archive response',
  );
  if (count !== targets.length) {
    throw new ApiError(502, 'Unexpected travel archive count', 'TRAVEL_BAD_RESPONSE');
  }

  return {
    viewerId: scope.userId,
    spaceId: scope.spaceId,
    count,
  };
}

/**
 * Restores one archived trip (`archived_at = null`) using compare-and-swap on
 * `revision` and requiring `archived_at IS NOT NULL`.
 */
export async function unarchiveTravelTrip(
  token: string,
  scope: TravelScope,
  target: TravelMutationTarget,
): Promise<TravelUnarchiveResponse> {
  const raw = await supabase(
    rest(
      `travel_trips?select=${TRAVEL_SUMMARY_COLUMNS}` +
        `&id=eq.${target.id}&space_id=eq.${scope.spaceId}&owner_id=eq.${scope.userId}` +
        `&revision=eq.${target.revision}&archived_at=not.is.null`,
    ),
    {
      token,
      method: 'PATCH',
      prefer: 'return=representation',
      body: { archived_at: null },
    },
  );

  const rows = parseScopedSummaries(raw, scope);
  if (rows.length === 0) {
    throw new ApiError(409, 'Trip revision conflict.', 'TRAVEL_CONFLICT');
  }
  const trip = rows[0]!;
  if (rows.length !== 1 || trip.id !== target.id) {
    throw new ApiError(502, 'Unexpected travel unarchive response', 'TRAVEL_BAD_RESPONSE');
  }

  return {
    viewerId: scope.userId,
    spaceId: scope.spaceId,
    trip,
  };
}

/**
 * Maps internal and upstream errors into fixed, sanitized responses.
 * Raw PostgreSQL error messages and row contents never leave the server.
 */
export function sanitizeTravelError(error: unknown): {
  status: number;
  message: string;
  code: TravelErrorCode;
} {
  if (!(error instanceof ApiError)) {
    return {
      status: 503,
      message: 'Travel service could not be reached.',
      code: 'TRAVEL_UNAVAILABLE',
    };
  }

  // Handle domain exceptions raised by our SQL triggers and RPC (errcode P0001).
  if (error.code === 'P0001') {
    switch (error.message) {
      case 'AUTH_REQUIRED':
        return { status: 401, message: 'Sign in required.', code: 'AUTH_REQUIRED' };
      case 'FORBIDDEN':
        return { status: 403, message: 'Space access denied.', code: 'SPACE_FORBIDDEN' };
      case 'TRAVEL_ARCHIVE_CONFLICT':
        return {
          status: 409,
          message: 'One or more trips changed before archiving. Refresh and try again.',
          code: 'TRAVEL_ARCHIVE_CONFLICT',
        };
      case 'INVALID_TRAVEL_TARGETS':
      case 'TRAVEL_IDENTITY_IMMUTABLE':
        return {
          status: 400,
          message: 'Invalid travel trip request.',
          code: 'INVALID_TRAVEL_INPUT',
        };
      default:
        return {
          status: 400,
          message: 'Invalid travel trip request.',
          code: 'INVALID_TRAVEL_INPUT',
        };
    }
  }

  if (
    error.code === 'PGRST205' ||
    error.code === '42P01' ||
    error.code === 'PGRST202' ||
    error.code === '42883'
  ) {
    return {
      status: 503,
      message: 'Travel database tables are not migrated yet.',
      code: 'TRAVEL_NOT_MIGRATED',
    };
  }

  if (error.status === 401 || error.code === 'AUTH_REQUIRED') {
    return { status: 401, message: 'Sign in required.', code: 'AUTH_REQUIRED' };
  }

  if (
    error.status === 403 ||
    error.code === 'SPACE_FORBIDDEN' ||
    error.code === '42501'
  ) {
    return { status: 403, message: 'Space access denied.', code: 'SPACE_FORBIDDEN' };
  }

  if (error.status === 404 || error.code === 'TRAVEL_NOT_FOUND') {
    return { status: 404, message: 'Trip not found.', code: 'TRAVEL_NOT_FOUND' };
  }

  if (error.code === 'TRAVEL_ARCHIVE_CONFLICT') {
    return {
      status: 409,
      message: 'One or more trips changed before archiving. Refresh and try again.',
      code: 'TRAVEL_ARCHIVE_CONFLICT',
    };
  }

  if (error.status === 409 || error.code === 'TRAVEL_CONFLICT' || error.code === '23505') {
    return {
      status: 409,
      message: 'This trip was modified elsewhere. Refresh and try again.',
      code: 'TRAVEL_CONFLICT',
    };
  }

  if (
    error.code === 'INVALID_TRAVEL_INPUT' ||
    error.code === '22P02' ||
    error.code === '23514' ||
    error.code === '23502' ||
    error.status === 400
  ) {
    return {
      status: 400,
      message: 'Invalid travel trip data.',
      code: 'INVALID_TRAVEL_INPUT',
    };
  }

  if (error.status === 502) {
    const code: TravelErrorCode =
      error.code === 'TRAVEL_BAD_CURSOR' ? 'TRAVEL_BAD_CURSOR' : 'TRAVEL_BAD_RESPONSE';
    return {
      status: 502,
      message: 'Unexpected travel data response.',
      code,
    };
  }

  return {
    status: 503,
    message: 'Travel service is temporarily unavailable.',
    code: 'TRAVEL_UNAVAILABLE',
  };
}
