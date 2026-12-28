import { z } from 'zod';
import { isValidDayKey } from '@/features/analytics/calendar';
import { isCountryCode } from './countries';

// --- Constants --------------------------------------------------------------

export const TRAVEL_STATUSES = ['planned', 'active', 'completed'] as const;
export const TRAVEL_SOURCES = ['manual', 'nomads_import'] as const;
export const SCHENGEN_OVERRIDES = ['auto', 'include', 'exclude'] as const;
export const TRAVEL_LIST_MODES = ['active', 'archived'] as const;

export const TRAVEL_PAGE_SIZE = 500;
export const TRAVEL_MAX_ARCHIVE_TARGETS = 10_000;
export const TRAVEL_NOTES_MAX_LENGTH = 16_000;
export const TRAVEL_CITY_MAX_LENGTH = 200;
export const TRAVEL_COUNTRY_NAME_MAX_LENGTH = 120;

// --- Core Types -------------------------------------------------------------

export type TravelStatus = (typeof TRAVEL_STATUSES)[number];
export type TravelSource = (typeof TRAVEL_SOURCES)[number];
export type SchengenOverride = (typeof SCHENGEN_OVERRIDES)[number];
export type TravelListMode = (typeof TRAVEL_LIST_MODES)[number];

export interface TravelScope {
  userId: string;
  spaceId: string;
}

export interface TravelTripSummary {
  id: string;
  space_id: string;
  owner_id: string;

  country_code: string;
  country_name: string;
  city: string | null;

  lat: number | null;
  lng: number | null;

  start_date: string;
  end_date: string | null;
  status: TravelStatus;

  archived_at: string | null;
  source: TravelSource;
  journey_ref: string | null;

  schengen_override: SchengenOverride;

  revision: number;
  created_at: string;
  updated_at: string;
}

export interface TravelTrip extends TravelTripSummary {
  notes: string | null;
}

export interface TravelTripInput {
  country_code: string;
  city: string | null;

  lat: number | null;
  lng: number | null;

  start_date: string;
  end_date: string | null;
  status: TravelStatus;

  notes: string | null;
  schengen_override: SchengenOverride;
}

export interface TravelMutationTarget {
  id: string;
  revision: number;
}

export type TravelPeriod =
  | { kind: 'all' }
  | { kind: 'last365d' }
  | { kind: 'year'; year: number }
  | { kind: 'years'; fromYear: number; toYear: number };

export interface TravelTripFilters {
  listMode?: TravelListMode;
  status?: TravelStatus;
  countryCode?: string;
  period?: TravelPeriod;
  search?: string;
}

export type TravelErrorCode =
  | 'INVALID_TRAVEL_INPUT'
  | 'AUTH_REQUIRED'
  | 'SPACE_FORBIDDEN'
  | 'TRAVEL_NOT_FOUND'
  | 'TRAVEL_CONFLICT'
  | 'TRAVEL_ARCHIVE_CONFLICT'
  | 'TRAVEL_NOT_MIGRATED'
  | 'TRAVEL_UNAVAILABLE'
  | 'TRAVEL_BAD_RESPONSE'
  | 'TRAVEL_BAD_CURSOR'
  | 'SUPABASE_NOT_CONFIGURED';

// --- Response Types ---------------------------------------------------------

export interface TravelScopeResponse {
  scope: TravelScope | null;
}

export interface TravelVersionResponse {
  viewerId: string;
  spaceId: string;
  revision: number;
}

export interface TravelPage {
  viewerId: string;
  spaceId: string;
  rows: TravelTripSummary[];
  nextAfterId: string | null;
}

export interface TravelDetailResponse {
  viewerId: string;
  spaceId: string;
  trip: TravelTrip;
}

export interface TravelTripResponse {
  viewerId: string;
  spaceId: string;
  trip: TravelTrip;
}

export interface TravelDeleteResponse {
  viewerId: string;
  spaceId: string;
  deletedId: string;
}

export interface TravelArchiveResponse {
  viewerId: string;
  spaceId: string;
  count: number;
}

export interface TravelUnarchiveResponse {
  viewerId: string;
  spaceId: string;
  trip: TravelTripSummary;
}

export interface TravelApi {
  scope(signal?: AbortSignal): Promise<TravelScope | null>;

  version(scope: TravelScope, signal?: AbortSignal): Promise<number>;

  page(scope: TravelScope, afterId?: string, signal?: AbortSignal): Promise<TravelPage>;

  detail(scope: TravelScope, id: string, signal?: AbortSignal): Promise<TravelTrip>;

  create(
    scope: TravelScope,
    id: string,
    input: TravelTripInput,
    timeZone: string,
  ): Promise<TravelTrip>;

  update(
    scope: TravelScope,
    target: TravelMutationTarget,
    input: TravelTripInput,
    timeZone: string,
  ): Promise<TravelTrip>;

  remove(scope: TravelScope, target: TravelMutationTarget): Promise<void>;

  archiveCompleted(
    scope: TravelScope,
    targets: readonly TravelMutationTarget[],
  ): Promise<{ count: number }>;

  unarchive(scope: TravelScope, target: TravelMutationTarget): Promise<TravelTripSummary>;
}

// --- Primitive & Domain Validators ------------------------------------------

const uuidSchema = z.uuid();
const hex64Schema = z.string().regex(/^[a-f0-9]{64}$/, 'Expected 64-character lowercase hex digest.');

/**
 * Accepts ISO-8601 timestamps emitted by PostgreSQL/PostgREST, including
 * `Z`, `+HH:MM`, `-HH:MM`, and short `+HH` / `-HH` timezone offsets.
 */
const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}(?::?\d{2})?)$/;

export function isValidIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (!ISO_TIMESTAMP_RE.test(value)) return false;
  const datePrefix = value.slice(0, 10);
  if (!isValidDayKey(datePrefix)) return false;
  // Normalize space separator and short PostgreSQL `+HH` / `-HH` offsets for V8 Date.parse.
  const normalized = value.replace(' ', 'T').replace(/([+-]\d{2})$/, '$1:00');
  return Number.isFinite(Date.parse(normalized));
}

export function isValidTimeZone(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 100 || trimmed !== value) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed, calendar: 'gregory' });
    return true;
  } catch {
    return false;
  }
}

export const calendarDaySchema = z.string().refine(isValidDayKey, {
  message: 'Expected a valid YYYY-MM-DD calendar date.',
});

export const isoTimestampSchema = z.string().refine(isValidIsoTimestamp, {
  message: 'Expected a valid ISO-8601 timestamp.',
});

export const timeZoneSchema = z.string().refine(isValidTimeZone, {
  message: 'Expected a valid IANA time zone identifier.',
});

export const travelStatusSchema = z.enum(TRAVEL_STATUSES);
export const travelSourceSchema = z.enum(TRAVEL_SOURCES);
export const schengenOverrideSchema = z.enum(SCHENGEN_OVERRIDES);
export const travelListModeSchema = z.enum(TRAVEL_LIST_MODES);

export const travelScopeSchema = z.strictObject({
  userId: uuidSchema,
  spaceId: uuidSchema,
});

export const travelMutationTargetSchema = z.strictObject({
  id: uuidSchema,
  revision: z.number().int().positive(),
});

// --- Trip Input & Date-Aware Validation -------------------------------------

export const travelTripInputSchema: z.ZodType<TravelTripInput> = z
  .strictObject({
    country_code: z
      .string()
      .trim()
      .toUpperCase()
      .refine(isCountryCode, { message: 'Select a valid ISO 3166-1 country.' }),

    city: z.string().trim().min(1).max(TRAVEL_CITY_MAX_LENGTH).nullable(),

    lat: z.number().finite().min(-90).max(90).nullable(),

    lng: z.number().finite().min(-180).max(180).nullable(),

    start_date: calendarDaySchema,
    end_date: calendarDaySchema.nullable(),

    status: travelStatusSchema,

    notes: z.string().max(TRAVEL_NOTES_MAX_LENGTH).nullable(),

    schengen_override: schengenOverrideSchema,
  })
  .superRefine((trip, ctx) => {
    if ((trip.lat === null) !== (trip.lng === null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['lat'],
        message: 'Provide both coordinates or leave both empty.',
      });
    }

    if (trip.end_date && trip.end_date < trip.start_date) {
      ctx.addIssue({
        code: 'custom',
        path: ['end_date'],
        message: 'Departure must be on or after arrival.',
      });
    }

    if (trip.status === 'completed' && !trip.end_date) {
      ctx.addIssue({
        code: 'custom',
        path: ['end_date'],
        message: 'Completed trips require a departure date.',
      });
    }
  });

export interface TravelDateValidationIssue {
  path: 'start_date' | 'end_date' | 'status';
  code: 'ACTIVE_IN_FUTURE' | 'COMPLETED_IN_FUTURE' | 'PLANNED_IN_PAST';
  message: string;
}

export interface TravelDateValidationResult {
  valid: boolean;
  errors: TravelDateValidationIssue[];
  warnings: TravelDateValidationIssue[];
}

/**
 * Date-aware validator for manual trip creation and edits using an injected
 * local `today` (`YYYY-MM-DD`).
 *
 * - Active stays cannot start in the future (error).
 * - Completed stays cannot end in the future (error).
 * - Planned stays with elapsed dates produce a review warning (warning).
 */
export function validateTravelTripDates(
  input: Pick<TravelTripInput, 'start_date' | 'end_date' | 'status'>,
  today: string,
): TravelDateValidationResult {
  if (!isValidDayKey(today)) {
    throw new Error(`Invalid today calendar day: ${today}`);
  }

  const errors: TravelDateValidationIssue[] = [];
  const warnings: TravelDateValidationIssue[] = [];

  if (input.status === 'active' && input.start_date > today) {
    errors.push({
      path: 'start_date',
      code: 'ACTIVE_IN_FUTURE',
      message: 'Active stays cannot start in the future.',
    });
  }

  if (input.status === 'completed') {
    const endOrStart = input.end_date ?? input.start_date;
    if (endOrStart > today) {
      errors.push({
        path: 'end_date',
        code: 'COMPLETED_IN_FUTURE',
        message: 'Completed stays cannot end in the future.',
      });
    }
  }

  if (input.status === 'planned') {
    const referenceDay = input.end_date ?? input.start_date;
    if (referenceDay < today) {
      warnings.push({
        path: 'status',
        code: 'PLANNED_IN_PAST',
        message: 'Planned stay dates are in the past and should be reviewed.',
      });
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

// --- Filters & Period Schemas -----------------------------------------------

const travelYearSchema = z.number().int().min(1900).max(2200);

export const travelPeriodSchema: z.ZodType<TravelPeriod> = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('all') }),
  z.strictObject({ kind: z.literal('last365d') }),
  z.strictObject({ kind: z.literal('year'), year: travelYearSchema }),
  z
    .strictObject({
      kind: z.literal('years'),
      fromYear: travelYearSchema,
      toYear: travelYearSchema,
    })
    .refine((value) => value.fromYear <= value.toYear, {
      message: 'Start year must be on or before end year.',
      path: ['toYear'],
    }),
]);

export const travelTripFiltersSchema: z.ZodType<TravelTripFilters> = z.strictObject({
  listMode: travelListModeSchema.optional(),
  status: travelStatusSchema.optional(),
  countryCode: z
    .string()
    .trim()
    .toUpperCase()
    .refine(isCountryCode, { message: 'Invalid ISO country code filter.' })
    .optional(),
  period: travelPeriodSchema.optional(),
  search: z.string().trim().max(200).optional(),
});

// --- Stored Row & Response Schemas ------------------------------------------

const tripSummaryFields = {
  id: uuidSchema,
  space_id: uuidSchema,
  owner_id: uuidSchema,
  country_code: z.string().refine(isCountryCode, { message: 'Invalid ISO country code.' }),
  country_name: z.string().trim().min(1).max(TRAVEL_COUNTRY_NAME_MAX_LENGTH),
  city: z.string().trim().min(1).max(TRAVEL_CITY_MAX_LENGTH).nullable(),
  lat: z.number().finite().min(-90).max(90).nullable(),
  lng: z.number().finite().min(-180).max(180).nullable(),
  start_date: calendarDaySchema,
  end_date: calendarDaySchema.nullable(),
  status: travelStatusSchema,
  archived_at: isoTimestampSchema.nullable(),
  source: travelSourceSchema,
  journey_ref: hex64Schema.nullable(),
  schengen_override: schengenOverrideSchema,
  revision: z.number().int().positive(),
  created_at: isoTimestampSchema,
  updated_at: isoTimestampSchema,
};

function refineTripInvariants(
  trip: {
    lat: number | null;
    lng: number | null;
    start_date: string;
    end_date: string | null;
    status: TravelStatus;
    archived_at: string | null;
  },
  ctx: z.RefinementCtx,
): void {
  if ((trip.lat === null) !== (trip.lng === null)) {
    ctx.addIssue({
      code: 'custom',
      path: ['lat'],
      message: 'Coordinates must be paired.',
    });
  }
  if (trip.end_date !== null && trip.end_date < trip.start_date) {
    ctx.addIssue({
      code: 'custom',
      path: ['end_date'],
      message: 'end_date must be on or after start_date.',
    });
  }
  if (trip.status === 'completed' && trip.end_date === null) {
    ctx.addIssue({
      code: 'custom',
      path: ['end_date'],
      message: 'Completed stays require end_date.',
    });
  }
  if (trip.archived_at !== null && (trip.status !== 'completed' || trip.end_date === null)) {
    ctx.addIssue({
      code: 'custom',
      path: ['archived_at'],
      message: 'Only completed stays may be archived.',
    });
  }
}

/**
 * Strict summary schema. Explicitly rejects extra columns such as
 * `source_fields`, `external_ref`, or `notes`.
 */
export const travelTripSummarySchema: z.ZodType<TravelTripSummary> = z
  .strictObject(tripSummaryFields)
  .superRefine(refineTripInvariants);

/**
 * Strict detail schema including `notes`. Explicitly rejects administrative
 * import columns such as `source_fields` and `external_ref`.
 */
export const travelTripSchema: z.ZodType<TravelTrip> = z
  .strictObject({
    ...tripSummaryFields,
    notes: z.string().max(TRAVEL_NOTES_MAX_LENGTH).nullable(),
  })
  .superRefine(refineTripInvariants);

// --- Authenticated /api/travel Request Union --------------------------------

export const travelRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('scope'),
  }),
  z.strictObject({
    action: z.literal('version'),
    scope: travelScopeSchema,
  }),
  z.strictObject({
    action: z.literal('page'),
    scope: travelScopeSchema,
    afterId: uuidSchema.optional(),
  }),
  z.strictObject({
    action: z.literal('detail'),
    scope: travelScopeSchema,
    id: uuidSchema,
  }),
  z.strictObject({
    action: z.literal('create'),
    scope: travelScopeSchema,
    id: uuidSchema,
    input: travelTripInputSchema,
    timeZone: timeZoneSchema,
  }),
  z.strictObject({
    action: z.literal('update'),
    scope: travelScopeSchema,
    target: travelMutationTargetSchema,
    input: travelTripInputSchema,
    timeZone: timeZoneSchema,
  }),
  z.strictObject({
    action: z.literal('delete'),
    scope: travelScopeSchema,
    target: travelMutationTargetSchema,
  }),
  z.strictObject({
    action: z.literal('archiveCompleted'),
    scope: travelScopeSchema,
    targets: z
      .array(travelMutationTargetSchema)
      .min(1)
      .max(TRAVEL_MAX_ARCHIVE_TARGETS)
      .refine(
        (targets) =>
          new Set(targets.map((target) => target.id.toLowerCase())).size === targets.length,
        { message: 'Duplicate target IDs are not allowed.' },
      ),
  }),
  z.strictObject({
    action: z.literal('unarchive'),
    scope: travelScopeSchema,
    target: travelMutationTargetSchema,
  }),
]);

export type TravelRequest = z.infer<typeof travelRequestSchema>;

// --- Authenticated /api/travel Response Schemas -----------------------------

export const travelScopeResponseSchema: z.ZodType<TravelScopeResponse> = z.strictObject({
  scope: travelScopeSchema.nullable(),
});

export const travelVersionResponseSchema: z.ZodType<TravelVersionResponse> = z.strictObject({
  viewerId: uuidSchema,
  spaceId: uuidSchema,
  revision: z.number().int().min(0),
});

export const travelPageSchema: z.ZodType<TravelPage> = z.strictObject({
  viewerId: uuidSchema,
  spaceId: uuidSchema,
  rows: z.array(travelTripSummarySchema),
  nextAfterId: uuidSchema.nullable(),
});

export const travelDetailResponseSchema: z.ZodType<TravelDetailResponse> = z.strictObject({
  viewerId: uuidSchema,
  spaceId: uuidSchema,
  trip: travelTripSchema,
});

export const travelTripResponseSchema: z.ZodType<TravelTripResponse> = travelDetailResponseSchema;

export const travelDeleteResponseSchema: z.ZodType<TravelDeleteResponse> = z.strictObject({
  viewerId: uuidSchema,
  spaceId: uuidSchema,
  deletedId: uuidSchema,
});

export const travelArchiveResponseSchema: z.ZodType<TravelArchiveResponse> = z.strictObject({
  viewerId: uuidSchema,
  spaceId: uuidSchema,
  count: z.number().int().positive(),
});

export const travelUnarchiveResponseSchema: z.ZodType<TravelUnarchiveResponse> = z.strictObject({
  viewerId: uuidSchema,
  spaceId: uuidSchema,
  trip: travelTripSummarySchema,
});
