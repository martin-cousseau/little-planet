import type {
  TravelScope,
  TravelTrip,
  TravelTripInput,
  TravelTripSummary,
} from '../contracts';
import { canonicalCountryName } from '../countries';

/**
 * 100% synthetic test fixtures for Travel Planet Phase 1 tests.
 * Uses deterministic placeholder UUIDs and synthetic place names only.
 */

export const SYNTHETIC_USER_ID = '11111111-1111-4111-8111-111111111111';
export const SYNTHETIC_OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
export const SYNTHETIC_SPACE_ID = '33333333-3333-4333-8333-333333333333';
export const SYNTHETIC_ALT_SPACE_ID = '44444444-4444-4444-8444-444444444444';
export const SYNTHETIC_TRIP_ID = '55555555-5555-4555-8555-555555555555';
export const SYNTHETIC_TRIP_ID_2 = '66666666-6666-4666-8666-666666666666';
export const SYNTHETIC_JOURNEY_REF = 'a'.repeat(64);
export const SYNTHETIC_TIME_ZONE = 'UTC';

export function makeSyntheticUuid(sequence: number): string {
  const tail = String(sequence).padStart(12, '0');
  return `00000000-0000-4000-8000-${tail}`;
}

export function makeTravelScope(overrides: Partial<TravelScope> = {}): TravelScope {
  return {
    userId: SYNTHETIC_USER_ID,
    spaceId: SYNTHETIC_SPACE_ID,
    ...overrides,
  };
}

export function makeTravelTripInput(
  overrides: Partial<TravelTripInput> = {},
): TravelTripInput {
  return {
    country_code: 'IS',
    city: 'Harbor North',
    lat: 64.1466,
    lng: -21.9426,
    start_date: '2026-06-01',
    end_date: '2026-06-10',
    status: 'completed',
    notes: 'Synthetic trip notes for unit testing.',
    schengen_override: 'auto',
    ...overrides,
  };
}

export function makeTravelTripSummary(
  overrides: Partial<TravelTripSummary> = {},
): TravelTripSummary {
  const countryCode = overrides.country_code ?? 'IS';
  return {
    id: SYNTHETIC_TRIP_ID,
    space_id: SYNTHETIC_SPACE_ID,
    owner_id: SYNTHETIC_USER_ID,
    country_code: countryCode,
    country_name: overrides.country_name ?? canonicalCountryName(countryCode),
    city: 'Harbor North',
    lat: 64.1466,
    lng: -21.9426,
    start_date: '2026-06-01',
    end_date: '2026-06-10',
    status: 'completed',
    archived_at: null,
    source: 'manual',
    journey_ref: null,
    schengen_override: 'auto',
    revision: 1,
    created_at: '2026-06-01T10:00:00Z',
    updated_at: '2026-06-01T10:00:00Z',
    ...overrides,
  };
}

export function makeTravelTrip(overrides: Partial<TravelTrip> = {}): TravelTrip {
  const { notes = 'Synthetic trip notes for unit testing.', ...summaryOverrides } = overrides;
  return {
    ...makeTravelTripSummary(summaryOverrides),
    notes,
  };
}

const SYNTHETIC_DESTINATIONS = [
  { country_code: 'IS', city: 'Harbor North', lat: 64.14, lng: -21.94 },
  { country_code: 'NZ', city: 'South Bay', lat: -41.28, lng: 174.77 },
  { country_code: 'CA', city: 'Maple Creek', lat: 45.42, lng: -75.69 },
  { country_code: 'CL', city: 'Andes Ridge', lat: -33.45, lng: -70.66 },
  { country_code: 'NO', city: 'Fjord Point', lat: 59.91, lng: 10.75 },
] as const;

/** Builds `count` strictly ascending UUID-ordered synthetic summaries for pagination tests. */
export function makeSyntheticTripBatch(
  count: number,
  scope: TravelScope = makeTravelScope(),
): TravelTripSummary[] {
  return Array.from({ length: count }, (_, index) => {
    const dest = SYNTHETIC_DESTINATIONS[index % SYNTHETIC_DESTINATIONS.length]!;
    const day = String((index % 28) + 1).padStart(2, '0');
    const month = String((Math.floor(index / 28) % 12) + 1).padStart(2, '0');
    const year = 2020 + (Math.floor(index / (28 * 12)) % 6);
    const date = `${year}-${month}-${day}`;
    return makeTravelTripSummary({
      id: makeSyntheticUuid(index + 1),
      space_id: scope.spaceId,
      owner_id: scope.userId,
      country_code: dest.country_code,
      country_name: canonicalCountryName(dest.country_code),
      city: `${dest.city} ${index + 1}`,
      lat: dest.lat,
      lng: dest.lng,
      start_date: date,
      end_date: date,
      status: 'completed',
      archived_at: index % 5 === 0 ? '2026-07-01T00:00:00Z' : null,
      revision: 1,
    });
  });
}
