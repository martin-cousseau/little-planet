import { describe, expect, it } from 'vitest';
import {
  calculateTravelStats,
  countDistinctDays,
  greatCircleDistanceKm,
  listAvailableYears,
  mergeDayIntervals,
  RESIDENCY_THRESHOLD_DAYS,
  selectFocusedCountryStats,
} from '../travelStats';
import { selectResidencyBreakdown } from '../travelSelectors';
import {
  makeSyntheticUuid,
  makeTravelTripSummary,
  SYNTHETIC_JOURNEY_REF,
} from './fixtures';

const TODAY = '2026-12-28';

describe('travelStats — exact counting rules and metrics', () => {
  it('returns zeroed statistics for an empty collection', () => {
    const stats = calculateTravelStats([], { kind: 'all' }, TODAY);
    expect(stats.countryCount).toBe(0);
    expect(stats.cityCount).toBe(0);
    expect(stats.tripCount).toBe(0);
    expect(stats.recordedDays).toBe(0);
    expect(stats.totalDistanceKm).toBe(0);
    expect(stats.worldCoveragePct).toBe(0);
    expect(stats.countries.size).toBe(0);
    expect(stats.years).toEqual([]);
    expect(stats.currentStayIds).toEqual([]);
    expect(stats.upcomingTripCount).toBe(0);
    expect(stats.schengen).toBeNull();
    expect(selectFocusedCountryStats(stats, 'IS')).toBeNull();
    expect(selectFocusedCountryStats(stats, null)).toBeNull();
  });

  it('counts a same-day stay as one day and counts inclusive end dates accurately', () => {
    const sameDay = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      country_code: 'IS',
      start_date: '2026-06-10',
      end_date: '2026-06-10',
      status: 'completed',
    });
    const fiveDays = makeTravelTripSummary({
      id: makeSyntheticUuid(2),
      country_code: 'NZ',
      start_date: '2026-07-01',
      end_date: '2026-07-05',
      status: 'completed',
    });

    const stats = calculateTravelStats([sameDay, fiveDays], { kind: 'all' }, TODAY);
    expect(stats.countries.get('IS')?.days).toBe(1);
    expect(stats.countries.get('NZ')?.days).toBe(5);
    expect(stats.recordedDays).toBe(6);
  });

  it('includes today for open active stays and excludes future days', () => {
    const activeOpen = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      country_code: 'NO',
      start_date: '2026-12-25',
      end_date: null,
      status: 'active',
    });
    const activeWithFutureEnd = makeTravelTripSummary({
      id: makeSyntheticUuid(2),
      country_code: 'CL',
      start_date: '2026-12-27',
      end_date: '2027-01-05',
      status: 'active',
    });
    const futureStay = makeTravelTripSummary({
      id: makeSyntheticUuid(3),
      country_code: 'JP',
      start_date: '2026-12-29',
      end_date: '2027-01-02',
      status: 'active',
    });

    const stats = calculateTravelStats(
      [activeOpen, activeWithFutureEnd, futureStay],
      { kind: 'all' },
      TODAY,
    );

    // 2026-12-25..2026-12-28 inclusive = 4 days
    expect(stats.countries.get('NO')?.days).toBe(4);
    expect(stats.countries.get('NO')?.current).toBe(true);
    // 2026-12-27..2026-12-28 inclusive = 2 days (future days excluded)
    expect(stats.countries.get('CL')?.days).toBe(2);
    // Future stay starting after today is completely excluded
    expect(stats.countries.get('JP')).toBeUndefined();
    expect(stats.countryCount).toBe(2);
    // Global distinct days across Dec 25..28 = 4 days
    expect(stats.recordedDays).toBe(4);
  });

  it('never inflates visited totals with planned stays while counting upcoming trips', () => {
    const plannedFuture = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      country_code: 'AU',
      city: 'Coral Cove',
      start_date: '2027-02-10',
      end_date: '2027-02-20',
      status: 'planned',
    });
    const plannedToday = makeTravelTripSummary({
      id: makeSyntheticUuid(2),
      country_code: 'AU',
      city: 'Coral Cove',
      start_date: TODAY,
      end_date: '2027-01-02',
      status: 'planned',
    });

    const stats = calculateTravelStats([plannedFuture, plannedToday], { kind: 'all' }, TODAY);
    expect(stats.countryCount).toBe(0);
    expect(stats.cityCount).toBe(0);
    expect(stats.tripCount).toBe(0);
    expect(stats.recordedDays).toBe(0);
    expect(stats.upcomingTripCount).toBe(2);
    expect(stats.countries.get('AU')?.plannedVisits).toBe(2);
    expect(stats.countries.get('AU')?.days).toBe(0);
  });

  it('merges overlapping and adjacent stays within one country and counts distinct global days across countries', () => {
    const merged = mergeDayIntervals([
      { start: '2026-03-01', endExclusive: '2026-03-05' },
      { start: '2026-03-03', endExclusive: '2026-03-07' },
      { start: '2026-03-07', endExclusive: '2026-03-10' },
    ]);
    expect(merged).toEqual([{ start: '2026-03-01', endExclusive: '2026-03-10' }]);
    expect(countDistinctDays(merged)).toBe(9);

    const stayA1 = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      country_code: 'CA',
      start_date: '2026-05-01',
      end_date: '2026-05-05',
    });
    const stayA2Overlap = makeTravelTripSummary({
      id: makeSyntheticUuid(2),
      country_code: 'CA',
      start_date: '2026-05-04',
      end_date: '2026-05-08',
    });
    const stayA3Adjacent = makeTravelTripSummary({
      id: makeSyntheticUuid(3),
      country_code: 'CA',
      start_date: '2026-05-09',
      end_date: '2026-05-10',
    });
    // Travel day on 2026-05-10 recorded in both CA and IS
    const stayBOverlapDay = makeTravelTripSummary({
      id: makeSyntheticUuid(4),
      country_code: 'IS',
      start_date: '2026-05-10',
      end_date: '2026-05-12',
    });

    const stats = calculateTravelStats(
      [stayA1, stayA2Overlap, stayA3Adjacent, stayBOverlapDay],
      { kind: 'all' },
      TODAY,
    );

    expect(stats.countries.get('CA')?.days).toBe(10); // May 1..10
    expect(stats.countries.get('IS')?.days).toBe(3); // May 10..12
    // Global distinct union: May 1..12 = 12 (not 13)
    expect(stats.recordedDays).toBe(12);
  });

  it('deduplicates repeated visits to the same city, separates identical city names across countries, and ignores missing cities', () => {
    const trips = [
      makeTravelTripSummary({
        id: makeSyntheticUuid(1),
        country_code: 'CA',
        city: '  River   Town ',
        start_date: '2026-01-01',
        end_date: '2026-01-03',
      }),
      makeTravelTripSummary({
        id: makeSyntheticUuid(2),
        country_code: 'CA',
        city: 'river town',
        start_date: '2026-02-01',
        end_date: '2026-02-02',
      }),
      makeTravelTripSummary({
        id: makeSyntheticUuid(3),
        country_code: 'NZ',
        city: 'River Town',
        start_date: '2026-03-01',
        end_date: '2026-03-02',
      }),
      makeTravelTripSummary({
        id: makeSyntheticUuid(4),
        country_code: 'CL',
        city: null,
        start_date: '2026-04-01',
        end_date: '2026-04-02',
      }),
    ];

    const stats = calculateTravelStats(trips, { kind: 'all' }, TODAY);
    expect(stats.countries.get('CA')?.cities).toBe(1);
    expect(stats.countries.get('NZ')?.cities).toBe(1);
    expect(stats.countries.get('CL')?.cities).toBe(0);
    expect(stats.cityCount).toBe(2);
  });

  it('splits calendar-year boundaries, handles leap days and DST dates cleanly, and recomputes multi-year ranges', () => {
    const crossYear = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      country_code: 'IS',
      city: 'North Bay',
      start_date: '2023-12-28',
      end_date: '2024-01-04',
    });
    const leapSpan = makeTravelTripSummary({
      id: makeSyntheticUuid(2),
      country_code: 'NZ',
      city: 'South Point',
      start_date: '2024-02-28',
      end_date: '2024-03-01',
    });
    // Crosses US/EU spring-forward & fall-back DST windows
    const dstSpring = makeTravelTripSummary({
      id: makeSyntheticUuid(3),
      country_code: 'CA',
      city: 'Pine Valley',
      start_date: '2025-03-08',
      end_date: '2025-03-11',
    });
    const dstFall = makeTravelTripSummary({
      id: makeSyntheticUuid(4),
      country_code: 'CA',
      city: 'Pine Valley',
      start_date: '2025-11-01',
      end_date: '2025-11-04',
    });

    const trips = [crossYear, leapSpan, dstSpring, dstFall];

    // Year 2023: Dec 28..31 = 4 days
    const stats2023 = calculateTravelStats(trips, { kind: 'year', year: 2023 }, TODAY);
    expect(stats2023.recordedDays).toBe(4);
    expect(stats2023.countryCount).toBe(1);

    // Year 2024: Jan 1..4 (4 days) + Feb 28, Feb 29, Mar 1 (3 days) = 7 days
    const stats2024 = calculateTravelStats(trips, { kind: 'year', year: 2024 }, TODAY);
    expect(stats2024.countries.get('IS')?.days).toBe(4);
    expect(stats2024.countries.get('NZ')?.days).toBe(3);
    expect(stats2024.recordedDays).toBe(7);

    // Year 2025: Mar 8..11 (4 days) + Nov 1..4 (4 days) = 8 days (DST has zero effect)
    const stats2025 = calculateTravelStats(trips, { kind: 'year', year: 2025 }, TODAY);
    expect(stats2025.recordedDays).toBe(8);

    // Multi-year 2023..2024 recomputes distinct countries/trips across the range (crossYear counts as 1 trip)
    const multi = calculateTravelStats(
      trips,
      { kind: 'years', fromYear: 2023, toYear: 2024 },
      TODAY,
    );
    expect(multi.recordedDays).toBe(11);
    expect(multi.countryCount).toBe(2);
    expect(multi.tripCount).toBe(2);
    expect(multi.years.map((y) => y.year)).toEqual([2024, 2023]);
    expect(listAvailableYears(trips, TODAY)).toEqual([2025, 2024, 2023]);
  });

  it('keeps archived stays included, preserves stats without coordinates, and groups stops by journey_ref', () => {
    const stop1 = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      country_code: 'NO',
      city: 'Fjord One',
      lat: null,
      lng: null,
      start_date: '2026-04-01',
      end_date: '2026-04-04',
      archived_at: '2026-08-01T10:00:00Z',
      source: 'nomads_import',
      journey_ref: SYNTHETIC_JOURNEY_REF,
    });
    const stop2 = makeTravelTripSummary({
      id: makeSyntheticUuid(2),
      country_code: 'SE',
      city: 'Lake Two',
      lat: null,
      lng: null,
      start_date: '2026-04-05',
      end_date: '2026-04-08',
      archived_at: '2026-08-01T10:00:00Z',
      source: 'nomads_import',
      journey_ref: SYNTHETIC_JOURNEY_REF,
    });
    const manualTrip = makeTravelTripSummary({
      id: makeSyntheticUuid(3),
      country_code: 'IS',
      city: 'Harbor North',
      lat: 64.1466,
      lng: -21.9426,
      start_date: '2026-05-01',
      end_date: '2026-05-05',
      archived_at: null,
    });

    const stats = calculateTravelStats([stop1, stop2, manualTrip], { kind: 'all' }, TODAY);
    expect(stats.countryCount).toBe(3);
    expect(stats.cityCount).toBe(3);
    // stop1 and stop2 share journey_ref -> 1 trip + manualTrip = 2 trips total
    expect(stats.tripCount).toBe(2);
    expect(stats.recordedDays).toBe(13);
    expect(stats.totalDistanceKm).toBe(0);
  });

  it('resolves overlapping active stays deterministically with the most recently started first', () => {
    const earlier = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      country_code: 'IS',
      start_date: '2026-12-01',
      end_date: null,
      status: 'active',
      updated_at: '2026-12-20T00:00:00Z',
    });
    const later = makeTravelTripSummary({
      id: makeSyntheticUuid(2),
      country_code: 'NO',
      start_date: '2026-12-20',
      end_date: null,
      status: 'active',
      updated_at: '2026-12-21T00:00:00Z',
    });

    const stats = calculateTravelStats([earlier, later], { kind: 'all' }, TODAY);
    expect(stats.currentStayIds).toEqual([later.id, earlier.id]);
    expect(stats.countries.get('IS')?.current).toBe(true);
    expect(stats.countries.get('NO')?.current).toBe(true);
  });

  it('computes Last 365d window, great-circle distance, world coverage %, and 183-day residency threshold', () => {
    const oldTrip = makeTravelTripSummary({
      id: makeSyntheticUuid(1),
      country_code: 'CL',
      lat: -33.45,
      lng: -70.66,
      start_date: '2024-01-01',
      end_date: '2024-01-10',
    });
    const longResidency = makeTravelTripSummary({
      id: makeSyntheticUuid(2),
      country_code: 'IS',
      lat: 64.1466,
      lng: -21.9426,
      start_date: '2026-01-01',
      end_date: '2026-07-05', // 186 days
    });
    const nextTrip = makeTravelTripSummary({
      id: makeSyntheticUuid(3),
      country_code: 'NO',
      lat: 59.9139,
      lng: 10.7522,
      start_date: '2026-07-05',
      end_date: '2026-07-10',
    });

    const last365 = calculateTravelStats(
      [oldTrip, longResidency, nextTrip],
      { kind: 'last365d' },
      TODAY,
    );
    expect(last365.countryCount).toBe(2);
    expect(last365.countries.get('CL')).toBeUndefined();
    expect(last365.countries.get('IS')?.days).toBeGreaterThanOrEqual(RESIDENCY_THRESHOLD_DAYS);
    expect(last365.countries.get('IS')?.meetsResidencyThreshold).toBe(true);
    expect(last365.worldCoveragePct).toBeCloseTo((2 / 195) * 100, 1);

    const expectedKm = Math.round(
      greatCircleDistanceKm({ lat: 64.1466, lng: -21.9426 }, { lat: 59.9139, lng: 10.7522 }),
    );
    expect(last365.totalDistanceKm).toBe(expectedKm);
    expect(last365.totalDistanceKm).toBeGreaterThan(1500);

    const residency = selectResidencyBreakdown([oldTrip, longResidency, nextTrip], TODAY, 2026);
    const isRow = residency.find((row) => row.countryCode === 'IS');
    expect(isRow?.selectedYearDays).toBe(186);
    expect(isRow?.previousYearDays).toBe(0);
    expect(isRow?.lifetimeDays).toBe(186);
    expect(isRow?.meetsThresholdInSelectedYear).toBe(true);
  });
});
