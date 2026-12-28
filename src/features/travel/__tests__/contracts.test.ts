import { describe, expect, it } from 'vitest';
import {
  TRAVEL_MAX_ARCHIVE_TARGETS,
  TRAVEL_NOTES_MAX_LENGTH,
  isValidIsoTimestamp,
  isValidTimeZone,
  travelPeriodSchema,
  travelRequestSchema,
  travelTripFiltersSchema,
  travelTripInputSchema,
  travelTripSchema,
  travelTripSummarySchema,
  validateTravelTripDates,
} from '../contracts';
import {
  COUNTRIES,
  COUNTRY_CODES,
  CURRENT_SCHENGEN_CODES,
  SCHENGEN_COUNTRY_SET,
  canonicalCountryName,
  countryCodeFromAtlasId,
  countryLabel,
  getCountryByCode,
  getCountryByNumeric,
  isCountryCode,
  isSchengenCountry,
  normalizeCountryCode,
} from '../countries';
import {
  SYNTHETIC_JOURNEY_REF,
  SYNTHETIC_TIME_ZONE,
  SYNTHETIC_TRIP_ID,
  SYNTHETIC_TRIP_ID_2,
  makeSyntheticUuid,
  makeTravelScope,
  makeTravelTrip,
  makeTravelTripInput,
  makeTravelTripSummary,
} from './fixtures';

describe('ISO 3166-1 countries lookup & Schengen static list', () => {
  it('contains all 249 officially assigned ISO 3166-1 entries with unique alpha2, alpha3, and 3-digit numeric codes', () => {
    expect(COUNTRIES).toHaveLength(249);
    expect(COUNTRY_CODES).toHaveLength(249);
    expect(new Set(COUNTRIES.map((c) => c.alpha2)).size).toBe(249);
    expect(new Set(COUNTRIES.map((c) => c.alpha3)).size).toBe(249);
    expect(new Set(COUNTRIES.map((c) => c.numeric)).size).toBe(249);

    for (const entry of COUNTRIES) {
      expect(entry.alpha2).toMatch(/^[A-Z]{2}$/);
      expect(entry.alpha3).toMatch(/^[A-Z]{3}$/);
      expect(entry.numeric).toMatch(/^\d{3}$/);
      expect(entry.name.trim().length).toBeGreaterThanOrEqual(1);
      expect(entry.name.trim().length).toBeLessThanOrEqual(120);
    }
  });

  it('validates and normalizes ISO alpha-2 country codes strictly', () => {
    expect(isCountryCode('IS')).toBe(true);
    expect(isCountryCode('NZ')).toBe(true);
    expect(isCountryCode('is')).toBe(false);
    expect(isCountryCode(' IS ')).toBe(false);
    expect(isCountryCode('XX')).toBe(false);
    expect(isCountryCode('')).toBe(false);
    expect(isCountryCode(null)).toBe(false);
    expect(isCountryCode(123)).toBe(false);

    expect(normalizeCountryCode(' is ')).toBe('IS');
    expect(normalizeCountryCode('xx')).toBeNull();
    expect(normalizeCountryCode(undefined)).toBeNull();
    expect(getCountryByCode('nz')?.alpha3).toBe('NZL');
  });

  it('resolves World Atlas numeric IDs preserving leading zeroes and rejecting invalid IDs', () => {
    expect(countryCodeFromAtlasId('004')).toBe('AF');
    expect(countryCodeFromAtlasId(4)).toBe('AF');
    expect(countryCodeFromAtlasId('4')).toBe('AF');
    expect(countryCodeFromAtlasId('076')).toBe('BR');
    expect(countryCodeFromAtlasId(76)).toBe('BR');
    expect(countryCodeFromAtlasId('352')).toBe('IS');
    expect(getCountryByNumeric('554')?.alpha2).toBe('NZ');

    expect(countryCodeFromAtlasId(undefined)).toBeNull();
    expect(countryCodeFromAtlasId('')).toBeNull();
    expect(countryCodeFromAtlasId('999')).toBeNull();
    expect(countryCodeFromAtlasId(-1)).toBeNull();
    expect(countryCodeFromAtlasId(1000)).toBeNull();
    expect(countryCodeFromAtlasId(3.5)).toBeNull();
    expect(countryCodeFromAtlasId('abc')).toBeNull();
  });

  it('formats canonical and localized country labels deterministically', () => {
    expect(canonicalCountryName('IS')).toBe('Iceland');
    expect(canonicalCountryName('nz')).toBe('New Zealand');
    expect(countryLabel('IS', 'en')).toBe('Iceland');
    expect(countryLabel('IS', 'fr').length).toBeGreaterThan(0);
    // Unknown codes fall back deterministically without throwing
    expect(countryLabel('ZZ')).toBe('ZZ');
  });

  it('maintains the static 29-member Schengen reference list', () => {
    expect(CURRENT_SCHENGEN_CODES).toHaveLength(29);
    expect(SCHENGEN_COUNTRY_SET.size).toBe(29);
    for (const code of CURRENT_SCHENGEN_CODES) {
      expect(isCountryCode(code)).toBe(true);
      expect(isSchengenCountry(code)).toBe(true);
    }
    expect(isSchengenCountry('is')).toBe(true);
    expect(isSchengenCountry('GB')).toBe(false);
    expect(isSchengenCountry('IE')).toBe(false);
    expect(isSchengenCountry('NZ')).toBe(false);
    expect(isSchengenCountry('XX')).toBe(false);
  });
});

describe('travelTripInputSchema validation', () => {
  it('accepts valid trip inputs and normalizes country_code and city', () => {
    const parsed = travelTripInputSchema.parse(
      makeTravelTripInput({
        country_code: '  nz ',
        city: '  South Bay  ',
        lat: -41.28,
        lng: 174.77,
      }),
    );
    expect(parsed.country_code).toBe('NZ');
    expect(parsed.city).toBe('South Bay');
  });

  it('accepts nullable city, null coordinate pairs, null end_date for planned/active, and null notes', () => {
    const active = travelTripInputSchema.parse(
      makeTravelTripInput({
        city: null,
        lat: null,
        lng: null,
        end_date: null,
        status: 'active',
        notes: null,
      }),
    );
    expect(active.city).toBeNull();
    expect(active.lat).toBeNull();
    expect(active.lng).toBeNull();
    expect(active.end_date).toBeNull();

    const planned = travelTripInputSchema.parse(
      makeTravelTripInput({
        city: null,
        lat: null,
        lng: null,
        start_date: '2027-02-01',
        end_date: null,
        status: 'planned',
        notes: null,
      }),
    );
    expect(planned.status).toBe('planned');
  });

  it('rejects unpaired coordinates, out-of-range coordinates, and non-finite numbers', () => {
    expect(
      travelTripInputSchema.safeParse(makeTravelTripInput({ lat: 10, lng: null })).success,
    ).toBe(false);
    expect(
      travelTripInputSchema.safeParse(makeTravelTripInput({ lat: null, lng: 10 })).success,
    ).toBe(false);
    expect(
      travelTripInputSchema.safeParse(makeTravelTripInput({ lat: 90.01, lng: 0 })).success,
    ).toBe(false);
    expect(
      travelTripInputSchema.safeParse(makeTravelTripInput({ lat: -90.01, lng: 0 })).success,
    ).toBe(false);
    expect(
      travelTripInputSchema.safeParse(makeTravelTripInput({ lat: 0, lng: 180.01 })).success,
    ).toBe(false);
    expect(
      travelTripInputSchema.safeParse(makeTravelTripInput({ lat: 0, lng: -180.01 })).success,
    ).toBe(false);
    expect(
      travelTripInputSchema.safeParse(makeTravelTripInput({ lat: Number.NaN, lng: 0 })).success,
    ).toBe(false);
  });

  it('rejects invalid calendar dates, reversed date ranges, and completed stays without end_date', () => {
    expect(
      travelTripInputSchema.safeParse(makeTravelTripInput({ start_date: '2026-02-30' })).success,
    ).toBe(false);
    expect(
      travelTripInputSchema.safeParse(makeTravelTripInput({ start_date: '2025-02-29' })).success,
    ).toBe(false);
    expect(
      travelTripInputSchema.safeParse(
        makeTravelTripInput({ start_date: '2024-02-29', end_date: '2024-02-29' }),
      ).success,
    ).toBe(true);
    expect(
      travelTripInputSchema.safeParse(
        makeTravelTripInput({ start_date: '2026-06-10', end_date: '2026-06-09' }),
      ).success,
    ).toBe(false);
    expect(
      travelTripInputSchema.safeParse(
        makeTravelTripInput({ status: 'completed', end_date: null }),
      ).success,
    ).toBe(false);
  });

  it('rejects blank city strings, oversized notes, unknown keys, and provenance fields', () => {
    expect(
      travelTripInputSchema.safeParse(makeTravelTripInput({ city: '   ' })).success,
    ).toBe(false);
    expect(
      travelTripInputSchema.safeParse(
        makeTravelTripInput({ notes: 'a'.repeat(TRAVEL_NOTES_MAX_LENGTH + 1) }),
      ).success,
    ).toBe(false);
    expect(
      travelTripInputSchema.safeParse(
        makeTravelTripInput({ notes: 'a'.repeat(TRAVEL_NOTES_MAX_LENGTH) }),
      ).success,
    ).toBe(true);
    expect(
      travelTripInputSchema.safeParse({
        ...makeTravelTripInput(),
        source: 'nomads_import',
      }).success,
    ).toBe(false);
    expect(
      travelTripInputSchema.safeParse({
        ...makeTravelTripInput(),
        external_ref: 'a'.repeat(64),
      }).success,
    ).toBe(false);
    expect(
      travelTripInputSchema.safeParse({
        ...makeTravelTripInput(),
        source_fields: { raw: true },
      }).success,
    ).toBe(false);
    expect(
      travelTripInputSchema.safeParse({
        ...makeTravelTripInput(),
        owner_id: makeSyntheticUuid(99),
      }).success,
    ).toBe(false);
  });
});

describe('validateTravelTripDates (date-aware status validation)', () => {
  const today = '2026-12-28';

  it('rejects active stays starting in the future and completed stays ending in the future', () => {
    const activeFuture = validateTravelTripDates(
      { status: 'active', start_date: '2026-12-29', end_date: null },
      today,
    );
    expect(activeFuture.valid).toBe(false);
    expect(activeFuture.errors[0]?.code).toBe('ACTIVE_IN_FUTURE');

    const completedFuture = validateTravelTripDates(
      { status: 'completed', start_date: '2026-12-20', end_date: '2026-12-29' },
      today,
    );
    expect(completedFuture.valid).toBe(false);
    expect(completedFuture.errors[0]?.code).toBe('COMPLETED_IN_FUTURE');
  });

  it('allows active stays starting today and completed stays ending today', () => {
    expect(
      validateTravelTripDates(
        { status: 'active', start_date: today, end_date: null },
        today,
      ).valid,
    ).toBe(true);

    expect(
      validateTravelTripDates(
        { status: 'completed', start_date: '2026-12-20', end_date: today },
        today,
      ).valid,
    ).toBe(true);
  });

  it('warns without rejecting when a planned stay has elapsed dates', () => {
    const result = validateTravelTripDates(
      { status: 'planned', start_date: '2026-11-01', end_date: '2026-11-05' },
      today,
    );
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]?.code).toBe('PLANNED_IN_PAST');
  });
});

describe('stored row, filter, timezone, and /api/travel request schemas', () => {
  it('validates IANA timezones and PostgreSQL/PostgREST ISO timestamps', () => {
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Europe/Paris')).toBe(true);
    expect(isValidTimeZone('America/New_York')).toBe(true);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone(' UTC ')).toBe(false);
    expect(isValidTimeZone('Mars/Olympus_Mons')).toBe(false);

    expect(isValidIsoTimestamp('2026-12-28T10:00:00Z')).toBe(true);
    expect(isValidIsoTimestamp('2026-12-28T10:00:00.123456+00:00')).toBe(true);
    expect(isValidIsoTimestamp('2026-12-28T10:00:00+00')).toBe(true);
    expect(isValidIsoTimestamp('2026-02-30T10:00:00Z')).toBe(false);
    expect(isValidIsoTimestamp('not-a-timestamp')).toBe(false);
  });

  it('strictly rejects restricted import columns in summary and detail row schemas', () => {
    const summary = makeTravelTripSummary({
      source: 'nomads_import',
      journey_ref: SYNTHETIC_JOURNEY_REF,
    });
    expect(travelTripSummarySchema.safeParse(summary).success).toBe(true);
    expect(
      travelTripSummarySchema.safeParse({ ...summary, notes: 'should not be on summary' }).success,
    ).toBe(false);
    expect(
      travelTripSummarySchema.safeParse({ ...summary, source_fields: {} }).success,
    ).toBe(false);
    expect(
      travelTripSummarySchema.safeParse({ ...summary, external_ref: SYNTHETIC_JOURNEY_REF })
        .success,
    ).toBe(false);

    const detail = makeTravelTrip();
    expect(travelTripSchema.safeParse(detail).success).toBe(true);
    expect(
      travelTripSchema.safeParse({ ...detail, source_fields: { a: 1 } }).success,
    ).toBe(false);
    expect(
      travelTripSchema.safeParse({ ...detail, external_ref: SYNTHETIC_JOURNEY_REF }).success,
    ).toBe(false);
    // Non-completed stay cannot carry archived_at
    expect(
      travelTripSummarySchema.safeParse(
        makeTravelTripSummary({
          status: 'active',
          end_date: null,
          archived_at: '2026-12-28T00:00:00Z',
        }),
      ).success,
    ).toBe(false);
  });

  it('validates filter and period schemas', () => {
    expect(travelPeriodSchema.safeParse({ kind: 'all' }).success).toBe(true);
    expect(travelPeriodSchema.safeParse({ kind: 'year', year: 2026 }).success).toBe(true);
    expect(
      travelPeriodSchema.safeParse({ kind: 'years', fromYear: 2023, toYear: 2026 }).success,
    ).toBe(true);
    expect(
      travelPeriodSchema.safeParse({ kind: 'years', fromYear: 2027, toYear: 2026 }).success,
    ).toBe(false);

    const filter = travelTripFiltersSchema.parse({
      listMode: 'archived',
      status: 'completed',
      countryCode: 'is',
      period: { kind: 'year', year: 2026 },
      search: '  Harbor  ',
    });
    expect(filter.countryCode).toBe('IS');
    expect(filter.search).toBe('Harbor');
  });

  it('validates all 9 /api/travel request actions and rejects malformed payloads', () => {
    const scope = makeTravelScope();
    const input = makeTravelTripInput();

    const validRequests = [
      { action: 'scope' },
      { action: 'version', scope },
      { action: 'page', scope },
      { action: 'page', scope, afterId: SYNTHETIC_TRIP_ID },
      { action: 'detail', scope, id: SYNTHETIC_TRIP_ID },
      { action: 'create', scope, id: SYNTHETIC_TRIP_ID, input, timeZone: SYNTHETIC_TIME_ZONE },
      {
        action: 'update',
        scope,
        target: { id: SYNTHETIC_TRIP_ID, revision: 2 },
        input,
        timeZone: SYNTHETIC_TIME_ZONE,
      },
      { action: 'delete', scope, target: { id: SYNTHETIC_TRIP_ID, revision: 2 } },
      {
        action: 'archiveCompleted',
        scope,
        targets: [
          { id: SYNTHETIC_TRIP_ID, revision: 1 },
          { id: SYNTHETIC_TRIP_ID_2, revision: 3 },
        ],
      },
      { action: 'unarchive', scope, target: { id: SYNTHETIC_TRIP_ID, revision: 4 } },
    ];

    for (const req of validRequests) {
      expect(travelRequestSchema.safeParse(req).success).toBe(true);
    }

    // Duplicate target IDs rejected
    expect(
      travelRequestSchema.safeParse({
        action: 'archiveCompleted',
        scope,
        targets: [
          { id: SYNTHETIC_TRIP_ID, revision: 1 },
          { id: SYNTHETIC_TRIP_ID.toUpperCase(), revision: 2 },
        ],
      }).success,
    ).toBe(false);

    // Empty targets rejected
    expect(
      travelRequestSchema.safeParse({
        action: 'archiveCompleted',
        scope,
        targets: [],
      }).success,
    ).toBe(false);

    // Non-positive revision rejected
    expect(
      travelRequestSchema.safeParse({
        action: 'delete',
        scope,
        target: { id: SYNTHETIC_TRIP_ID, revision: 0 },
      }).success,
    ).toBe(false);

    // Invalid timezone rejected
    expect(
      travelRequestSchema.safeParse({
        action: 'create',
        scope,
        id: SYNTHETIC_TRIP_ID,
        input,
        timeZone: 'Invalid/Zone',
      }).success,
    ).toBe(false);

    // Over max archive targets rejected
    expect(
      travelRequestSchema.safeParse({
        action: 'archiveCompleted',
        scope,
        targets: Array.from({ length: TRAVEL_MAX_ARCHIVE_TARGETS + 1 }, (_, i) => ({
          id: makeSyntheticUuid(i + 1),
          revision: 1,
        })),
      }).success,
    ).toBe(false);
  });
});
