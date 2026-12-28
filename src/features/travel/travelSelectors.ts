import {
  buildChronologicalArcs,
  isValidMarkerPosition,
  type GlobeMarker,
  type GlobeScene,
} from '@/engine/globe';
import { addDays, isValidDayKey } from '@/features/analytics/calendar';
import type {
  TravelMutationTarget,
  TravelPeriod,
  TravelTripSummary,
} from './contracts';
import {
  calculateTravelStats,
  RESIDENCY_THRESHOLD_DAYS,
  resolvePeriodWindow,
  type CountryStats,
  type TravelStats,
} from './travelStats';

export interface GroupedActiveTrips {
  current: TravelTripSummary[];
  upcoming: TravelTripSummary[];
  completed: TravelTripSummary[];
}

export interface ResidencyCountryRow {
  countryCode: string;
  countryName: string;
  selectedYearDays: number;
  previousYearDays: number;
  lifetimeDays: number;
  meetsThresholdInSelectedYear: boolean;
}

export interface FocusedCountrySummary {
  countryCode: string;
  stats: CountryStats | null;
  trips: readonly TravelTripSummary[];
}

function compareDesc(a: string, b: string): number {
  return a > b ? -1 : a < b ? 1 : 0;
}

function compareAsc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Returns all trips from a normalized record in deterministic newest-first order. */
export function selectAllTrips(
  byId: Readonly<Record<string, TravelTripSummary>>,
): TravelTripSummary[] {
  return Object.values(byId).sort((a, b) => {
    const startCmp = compareDesc(a.start_date, b.start_date);
    if (startCmp !== 0) return startCmp;
    const endA = a.end_date ?? '9999-12-31';
    const endB = b.end_date ?? '9999-12-31';
    const endCmp = compareDesc(endA, endB);
    if (endCmp !== 0) return endCmp;
    return compareAsc(a.id, b.id);
  });
}

/** Eligible completed stays that can be archived (`status === 'completed' && archived_at === null`). */
export function selectEligibleArchiveTrips(
  trips: readonly TravelTripSummary[],
): TravelTripSummary[] {
  return trips
    .filter((trip) => trip.status === 'completed' && trip.archived_at === null)
    .sort((a, b) => {
      const endCmp = compareDesc(a.end_date ?? a.start_date, b.end_date ?? b.start_date);
      if (endCmp !== 0) return endCmp;
      return compareAsc(a.id, b.id);
    });
}

/** Compare-and-swap targets for atomic bulk archive confirmation. */
export function selectEligibleArchiveTargets(
  trips: readonly TravelTripSummary[],
): TravelMutationTarget[] {
  return selectEligibleArchiveTrips(trips).map((trip) => ({
    id: trip.id,
    revision: trip.revision,
  }));
}

/**
 * Active management list (`archived_at === null`), grouped into Current, Upcoming, and Completed.
 * - Current: active stays, most recently started first
 * - Upcoming: planned stays, ascending start date
 * - Completed: completed unarchived stays, descending end date
 */
export function selectGroupedActiveTrips(
  trips: readonly TravelTripSummary[],
): GroupedActiveTrips {
  const current: TravelTripSummary[] = [];
  const upcoming: TravelTripSummary[] = [];
  const completed: TravelTripSummary[] = [];

  for (const trip of trips) {
    if (trip.archived_at !== null) continue;
    if (trip.status === 'active') {
      current.push(trip);
    } else if (trip.status === 'planned') {
      upcoming.push(trip);
    } else {
      completed.push(trip);
    }
  }

  current.sort((a, b) => {
    const startCmp = compareDesc(a.start_date, b.start_date);
    if (startCmp !== 0) return startCmp;
    const updatedCmp = compareDesc(a.updated_at, b.updated_at);
    if (updatedCmp !== 0) return updatedCmp;
    return compareAsc(a.id, b.id);
  });

  upcoming.sort((a, b) => {
    const startCmp = compareAsc(a.start_date, b.start_date);
    if (startCmp !== 0) return startCmp;
    const endA = a.end_date ?? '9999-12-31';
    const endB = b.end_date ?? '9999-12-31';
    const endCmp = compareAsc(endA, endB);
    if (endCmp !== 0) return endCmp;
    return compareAsc(a.id, b.id);
  });

  completed.sort((a, b) => {
    const endCmp = compareDesc(a.end_date ?? a.start_date, b.end_date ?? b.start_date);
    if (endCmp !== 0) return endCmp;
    const startCmp = compareDesc(a.start_date, b.start_date);
    if (startCmp !== 0) return startCmp;
    return compareAsc(a.id, b.id);
  });

  return { current, upcoming, completed };
}

/** Archived stays (`archived_at !== null`) ordered by descending archive timestamp. */
export function selectArchivedTrips(
  trips: readonly TravelTripSummary[],
): TravelTripSummary[] {
  return trips
    .filter((trip) => trip.archived_at !== null)
    .sort((a, b) => {
      const archCmp = compareDesc(a.archived_at ?? '', b.archived_at ?? '');
      if (archCmp !== 0) return archCmp;
      const endCmp = compareDesc(a.end_date ?? a.start_date, b.end_date ?? b.start_date);
      if (endCmp !== 0) return endCmp;
      return compareAsc(a.id, b.id);
    });
}

function tripIntersectsPeriod(
  trip: TravelTripSummary,
  period: TravelPeriod,
  today: string,
): boolean {
  if (period.kind === 'all') return true;

  const window = resolvePeriodWindow(period, today);
  if (!window) return true;

  if (!isValidDayKey(trip.start_date)) return false;

  if (trip.status === 'planned') {
    const plannedEnd = trip.end_date && isValidDayKey(trip.end_date) ? trip.end_date : trip.start_date;
    const endExclusive = addDays(plannedEnd, 1);
    return trip.start_date < window.endExclusive && endExclusive > window.start;
  }

  if (trip.start_date > today) return false;
  const effectiveEnd =
    trip.end_date === null || trip.end_date > today ? today : trip.end_date;
  if (effectiveEnd < trip.start_date) return false;
  const endExclusive = addDays(effectiveEnd, 1);
  return trip.start_date < window.endExclusive && endExclusive > window.start;
}

/**
 * Selects trips intersecting `period` (including archived completed history)
 * ordered newest-first for the Travel Timeline.
 */
export function selectTimelineTrips(
  trips: readonly TravelTripSummary[],
  period: TravelPeriod,
  today: string,
): TravelTripSummary[] {
  return trips
    .filter((trip) => tripIntersectsPeriod(trip, period, today))
    .sort((a, b) => {
      const startCmp = compareDesc(a.start_date, b.start_date);
      if (startCmp !== 0) return startCmp;
      const endA = a.end_date ?? '9999-12-31';
      const endB = b.end_date ?? '9999-12-31';
      const endCmp = compareDesc(endA, endB);
      if (endCmp !== 0) return endCmp;
      return compareAsc(a.id, b.id);
    });
}

/**
 * Builds the `GlobeScene` rendered by `GlobeRenderer` from live trip summaries.
 * Archived completed trips remain visible as country fills, markers, and arcs.
 */
export function selectGlobeScene(
  trips: readonly TravelTripSummary[],
  options: {
    period: TravelPeriod;
    today: string;
    focusedCountryCode: string | null;
    selectedTripId: string | null;
  },
): GlobeScene {
  const { period, today, focusedCountryCode, selectedTripId } = options;
  const visitedCountries = new Set<string>();
  const plannedCountries = new Set<string>();
  const markers: GlobeMarker[] = [];
  const periodTrips: TravelTripSummary[] = [];

  for (const trip of trips) {
    if (!tripIntersectsPeriod(trip, period, today)) continue;
    periodTrips.push(trip);

    const code = trip.country_code.trim().toUpperCase();
    if (trip.status === 'planned') {
      plannedCountries.add(code);
    } else if (isValidDayKey(trip.start_date) && trip.start_date <= today) {
      visitedCountries.add(code);
    }

    if (trip.lat !== null && trip.lng !== null) {
      const position = { lat: trip.lat, lng: trip.lng };
      if (isValidMarkerPosition(position)) {
        markers.push({
          id: trip.id,
          position,
          countryCode: code,
          status: trip.status,
          archived: trip.archived_at !== null,
        });
      }
    }
  }

  const arcs = buildChronologicalArcs(periodTrips);

  return {
    visitedCountries,
    plannedCountries,
    markers,
    arcs,
    focusedCountryCode,
    selectedTripId,
  };
}

/**
 * Computes visited countries sorted by recorded days descending, then visits descending,
 * then name ascending. Planned-only countries (0 days) are excluded from the visited list.
 */
export function selectVisitedCountryBreakdown(stats: TravelStats): CountryStats[] {
  return [...stats.countries.values()]
    .filter((entry) => entry.days > 0 && entry.visits > 0)
    .sort((a, b) => {
      if (b.days !== a.days) return b.days - a.days;
      if (b.visits !== a.visits) return b.visits - a.visits;
      return a.countryName.localeCompare(b.countryName);
    });
}

/**
 * Computes informational residence-oriented calendar-day counters per country:
 * selected calendar year, previous calendar year, and lifetime totals.
 */
export function selectResidencyBreakdown(
  trips: readonly TravelTripSummary[],
  today: string,
  referenceYear: number,
): ResidencyCountryRow[] {
  const selectedYearStats = calculateTravelStats(trips, { kind: 'year', year: referenceYear }, today);
  const previousYearStats = calculateTravelStats(
    trips,
    { kind: 'year', year: referenceYear - 1 },
    today,
  );
  const lifetimeStats = calculateTravelStats(trips, { kind: 'all' }, today);

  const rows: ResidencyCountryRow[] = [];
  for (const [code, life] of lifetimeStats.countries) {
    if (life.days <= 0) continue;
    const selectedYearDays = selectedYearStats.countries.get(code)?.days ?? 0;
    const previousYearDays = previousYearStats.countries.get(code)?.days ?? 0;
    rows.push({
      countryCode: code,
      countryName: life.countryName,
      selectedYearDays,
      previousYearDays,
      lifetimeDays: life.days,
      meetsThresholdInSelectedYear: selectedYearDays >= RESIDENCY_THRESHOLD_DAYS,
    });
  }

  return rows.sort((a, b) => {
    if (b.selectedYearDays !== a.selectedYearDays) return b.selectedYearDays - a.selectedYearDays;
    if (b.lifetimeDays !== a.lifetimeDays) return b.lifetimeDays - a.lifetimeDays;
    return a.countryName.localeCompare(b.countryName);
  });
}

/** Selects the focused country's stats and period trips for the viewport focus card. */
export function selectFocusedCountryDetails(
  trips: readonly TravelTripSummary[],
  stats: TravelStats,
  countryCode: string | null,
  period: TravelPeriod,
  today: string,
): FocusedCountrySummary | null {
  if (!countryCode) return null;
  const code = countryCode.trim().toUpperCase();
  const countryStats = stats.countries.get(code) ?? null;
  const matchingTrips = selectTimelineTrips(
    trips.filter((trip) => trip.country_code.trim().toUpperCase() === code),
    period,
    today,
  );

  return {
    countryCode: code,
    stats: countryStats,
    trips: matchingTrips,
  };
}

/** Returns overlapping active stays covering today when more than one exists. */
export function selectOverlappingActiveStays(
  byId: Readonly<Record<string, TravelTripSummary>>,
  stats: TravelStats,
): TravelTripSummary[] {
  if (stats.currentStayIds.length <= 1) return [];
  return stats.currentStayIds
    .map((id) => byId[id])
    .filter((trip): trip is TravelTripSummary => trip !== undefined);
}

/** Formats a `TravelPeriod` into a concise uppercase/title label for the HUD. */
export function formatTravelPeriodLabel(period: TravelPeriod): string {
  switch (period.kind) {
    case 'all':
      return 'All time';
    case 'last365d':
      return 'Last 365d';
    case 'year':
      return String(period.year);
    case 'years':
      return `${period.fromYear}–${period.toYear}`;
  }
}

/** Formats a numeric distance in km cleanly using tabular locale separators. */
export function formatDistanceKm(km: number): string {
  const safe = Number.isFinite(km) && km > 0 ? Math.round(km) : 0;
  return `${safe.toLocaleString('en-US')} km`;
}
