import {
  angularDistanceDegrees,
  buildChronologicalArcs,
  DEG_TO_RAD,
  type GeoPoint,
} from '@/engine/globe';
import { addDays, daysBetween, isValidDayKey } from '@/features/analytics/calendar';
import type { TravelPeriod, TravelTripSummary } from './contracts';
import { canonicalCountryName } from './countries';
import {
  calculateSchengenSummary,
  DEFAULT_SCHENGEN_RULES,
  type SchengenRule,
  type SchengenSummary,
} from './schengen';

export type { TravelPeriod } from './contracts';

/** Mean Earth radius in kilometers (IUGG). */
export const EARTH_RADIUS_KM = 6371.0088;

/** Reference sovereign country count used for "% of world visited" display. */
export const WORLD_COUNTRY_COUNT = 195;

/** Optional user-selected calendar-year threshold indicator (informational only). */
export const RESIDENCY_THRESHOLD_DAYS = 183;

export interface DayInterval {
  start: string;
  endExclusive: string;
}

export interface CountryStats {
  countryCode: string;
  countryName: string;
  days: number;
  visits: number;
  cities: number;
  cityNames: readonly string[];
  years: readonly number[];
  firstVisit: string | null;
  lastVisit: string | null;
  current: boolean;
  plannedVisits: number;
  activeTrips: number;
  completedTrips: number;
  meetsResidencyThreshold: boolean;
}

export interface YearStats {
  year: number;
  recordedDays: number;
  countryCount: number;
  cityCount: number;
  tripCount: number;
}

export interface TravelStats {
  countryCount: number;
  cityCount: number;
  tripCount: number;
  recordedDays: number;
  totalDistanceKm: number;
  worldCoveragePct: number;

  countries: ReadonlyMap<string, CountryStats>;
  years: readonly YearStats[];

  currentStayIds: readonly string[];
  upcomingTripCount: number;

  schengen: SchengenSummary | null;
}

export function normalizeCityName(city: string): string {
  return city.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en');
}

export function greatCircleDistanceKm(from: GeoPoint, to: GeoPoint): number {
  if (
    !Number.isFinite(from.lat) ||
    !Number.isFinite(from.lng) ||
    !Number.isFinite(to.lat) ||
    !Number.isFinite(to.lng)
  ) {
    return 0;
  }
  const degrees = angularDistanceDegrees(from, to);
  return degrees * DEG_TO_RAD * EARTH_RADIUS_KM;
}

function minDay(a: string, b: string): string {
  return a <= b ? a : b;
}

function maxDay(a: string, b: string): string {
  return a >= b ? a : b;
}

function yearBounds(year: number): DayInterval {
  const startYear = String(year).padStart(4, '0');
  const nextYear = String(year + 1).padStart(4, '0');
  return {
    start: `${startYear}-01-01`,
    endExclusive: `${nextYear}-01-01`,
  };
}

export function resolvePeriodWindow(period: TravelPeriod, today: string): DayInterval | null {
  if (!isValidDayKey(today)) {
    throw new Error(`Invalid today calendar day: ${today}`);
  }
  const todayEndExclusive = addDays(today, 1);

  switch (period.kind) {
    case 'all':
      return null;
    case 'last365d':
      return {
        start: addDays(today, -364),
        endExclusive: todayEndExclusive,
      };
    case 'year':
      return yearBounds(period.year);
    case 'years': {
      const from = Math.min(period.fromYear, period.toYear);
      const to = Math.max(period.fromYear, period.toYear);
      return {
        start: `${String(from).padStart(4, '0')}-01-01`,
        endExclusive: `${String(to + 1).padStart(4, '0')}-01-01`,
      };
    }
  }
}

/**
 * Merges overlapping and adjacent half-open `[start, endExclusive)` day intervals.
 */
export function mergeDayIntervals(intervals: readonly DayInterval[]): DayInterval[] {
  const valid = intervals
    .filter(
      (item) =>
        isValidDayKey(item.start) &&
        isValidDayKey(item.endExclusive) &&
        item.start < item.endExclusive,
    )
    .sort((a, b) => {
      if (a.start !== b.start) return a.start < b.start ? -1 : 1;
      return a.endExclusive < b.endExclusive ? -1 : a.endExclusive > b.endExclusive ? 1 : 0;
    });

  if (valid.length === 0) return [];

  const merged: DayInterval[] = [{ start: valid[0]!.start, endExclusive: valid[0]!.endExclusive }];
  for (let i = 1; i < valid.length; i += 1) {
    const next = valid[i]!;
    const current = merged[merged.length - 1]!;
    if (next.start <= current.endExclusive) {
      if (next.endExclusive > current.endExclusive) {
        current.endExclusive = next.endExclusive;
      }
    } else {
      merged.push({ start: next.start, endExclusive: next.endExclusive });
    }
  }
  return merged;
}

/**
 * Counts distinct calendar days across a set of half-open day intervals.
 */
export function countDistinctDays(intervals: readonly DayInterval[]): number {
  const merged = mergeDayIntervals(intervals);
  let total = 0;
  for (const interval of merged) {
    total += daysBetween(interval.start, interval.endExclusive);
  }
  return total;
}

interface QualifyingStay {
  trip: TravelTripSummary;
  interval: DayInterval;
}

function resolveRecordedStayInterval(
  trip: TravelTripSummary,
  today: string,
  periodWindow: DayInterval | null,
): DayInterval | null {
  if (trip.status === 'planned') return null;
  if (!isValidDayKey(trip.start_date)) return null;
  if (trip.start_date > today) return null;

  if (trip.end_date !== null && !isValidDayKey(trip.end_date)) return null;
  const effectiveEnd = trip.end_date === null ? today : minDay(trip.end_date, today);
  if (effectiveEnd < trip.start_date) return null;

  const baseStart = trip.start_date;
  const baseEndExclusive = addDays(effectiveEnd, 1);

  if (periodWindow === null) {
    return baseStart < baseEndExclusive ? { start: baseStart, endExclusive: baseEndExclusive } : null;
  }

  const clippedStart = maxDay(baseStart, periodWindow.start);
  const clippedEndExclusive = minDay(baseEndExclusive, periodWindow.endExclusive);
  return clippedStart < clippedEndExclusive
    ? { start: clippedStart, endExclusive: clippedEndExclusive }
    : null;
}

function collectYearsFromInterval(interval: DayInterval): number[] {
  const startYear = Number(interval.start.slice(0, 4));
  const lastDay = addDays(interval.endExclusive, -1);
  const endYear = Number(lastDay.slice(0, 4));
  const years: number[] = [];
  for (let year = startYear; year <= endYear; year += 1) {
    years.push(year);
  }
  return years;
}

/**
 * Lists every calendar year containing at least one qualifying recorded travel day,
 * ordered newest first.
 */
export function listAvailableYears(
  trips: readonly TravelTripSummary[],
  today: string,
): number[] {
  if (!isValidDayKey(today)) {
    throw new Error(`Invalid today calendar day: ${today}`);
  }
  const yearsSet = new Set<number>();
  for (const trip of trips) {
    const interval = resolveRecordedStayInterval(trip, today, null);
    if (!interval) continue;
    for (const year of collectYearsFromInterval(interval)) {
      yearsSet.add(year);
    }
  }
  return [...yearsSet].sort((a, b) => b - a);
}

interface CountryAccumulator {
  countryCode: string;
  countryName: string;
  intervals: DayInterval[];
  visits: number;
  citiesByKey: Map<string, string>;
  yearsSet: Set<number>;
  firstVisit: string | null;
  lastVisit: string | null;
  current: boolean;
  plannedVisits: number;
  activeTrips: number;
  completedTrips: number;
}

function getOrCreateCountry(
  map: Map<string, CountryAccumulator>,
  code: string,
  name: string,
): CountryAccumulator {
  const existing = map.get(code);
  if (existing) return existing;
  const created: CountryAccumulator = {
    countryCode: code,
    countryName: name || canonicalCountryName(code),
    intervals: [],
    visits: 0,
    citiesByKey: new Map(),
    yearsSet: new Set(),
    firstVisit: null,
    lastVisit: null,
    current: false,
    plannedVisits: 0,
    activeTrips: 0,
    completedTrips: 0,
  };
  map.set(code, created);
  return created;
}

function computeDistanceKm(stays: readonly QualifyingStay[]): number {
  if (stays.length < 2) return 0;
  const arcs = buildChronologicalArcs(stays.map((entry) => entry.trip));
  let totalKm = 0;
  for (const arc of arcs) {
    totalKm += greatCircleDistanceKm(arc.from, arc.to);
  }
  return Math.round(totalKm);
}

/**
 * Calculates deterministic travel statistics for a trip collection clipped to `period`
 * as of local calendar day `today` (`YYYY-MM-DD`).
 */
export function calculateTravelStats(
  trips: readonly TravelTripSummary[],
  period: TravelPeriod,
  today: string,
  schengenRules: readonly SchengenRule[] = DEFAULT_SCHENGEN_RULES,
): TravelStats {
  if (!isValidDayKey(today)) {
    throw new Error(`Invalid today calendar day: ${today}`);
  }

  const periodWindow = resolvePeriodWindow(period, today);
  const qualifyingStays: QualifyingStay[] = [];
  const allIntervals: DayInterval[] = [];
  const countryMap = new Map<string, CountryAccumulator>();
  const globalCityKeys = new Set<string>();
  const globalTripKeys = new Set<string>();
  const yearsPresent = new Set<number>();
  const currentStays: TravelTripSummary[] = [];
  let upcomingTripCount = 0;

  for (const trip of trips) {
    const code = trip.country_code.trim().toUpperCase();
    const countryName = trip.country_name.trim() || canonicalCountryName(code);

    if (trip.status === 'planned') {
      if (isValidDayKey(trip.start_date) && trip.start_date >= today) {
        upcomingTripCount += 1;
      }
      const acc = getOrCreateCountry(countryMap, code, countryName);
      acc.plannedVisits += 1;
      continue;
    }

    // Track currently active stays covering today (independent of display period filter).
    if (
      trip.status === 'active' &&
      isValidDayKey(trip.start_date) &&
      trip.start_date <= today &&
      (trip.end_date === null || (isValidDayKey(trip.end_date) && trip.end_date >= today))
    ) {
      currentStays.push(trip);
    }

    const interval = resolveRecordedStayInterval(trip, today, periodWindow);
    if (!interval) continue;

    qualifyingStays.push({ trip, interval });
    allIntervals.push(interval);
    globalTripKeys.add(trip.journey_ref ?? trip.id);

    const acc = getOrCreateCountry(countryMap, code, countryName);
    acc.intervals.push(interval);
    acc.visits += 1;
    if (trip.status === 'active') {
      acc.activeTrips += 1;
    } else if (trip.status === 'completed') {
      acc.completedTrips += 1;
    }

    const lastDay = addDays(interval.endExclusive, -1);
    if (acc.firstVisit === null || interval.start < acc.firstVisit) {
      acc.firstVisit = interval.start;
    }
    if (acc.lastVisit === null || lastDay > acc.lastVisit) {
      acc.lastVisit = lastDay;
    }

    if (trip.city !== null) {
      const normalizedCity = normalizeCityName(trip.city);
      if (normalizedCity.length > 0) {
        globalCityKeys.add(`${code}::${normalizedCity}`);
        if (!acc.citiesByKey.has(normalizedCity)) {
          acc.citiesByKey.set(normalizedCity, trip.city.trim());
        }
      }
    }

    for (const year of collectYearsFromInterval(interval)) {
      yearsPresent.add(year);
      acc.yearsSet.add(year);
    }
  }

  // Deterministic ordering for active stays covering today: most recently started first.
  currentStays.sort((a, b) => {
    if (a.start_date !== b.start_date) return a.start_date > b.start_date ? -1 : 1;
    if (a.updated_at !== b.updated_at) return a.updated_at > b.updated_at ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const currentStayIds = currentStays.map((stay) => stay.id);
  const currentCountryCodes = new Set(
    currentStays.map((stay) => stay.country_code.trim().toUpperCase()),
  );

  for (const code of currentCountryCodes) {
    const acc = countryMap.get(code);
    if (acc) {
      acc.current = true;
    }
  }

  const countries = new Map<string, CountryStats>();
  let visitedCountryCount = 0;

  for (const [code, acc] of countryMap) {
    const days = countDistinctDays(acc.intervals);
    if (acc.visits > 0 && days > 0) {
      visitedCountryCount += 1;
    }
    countries.set(code, {
      countryCode: code,
      countryName: acc.countryName,
      days,
      visits: acc.visits,
      cities: acc.citiesByKey.size,
      cityNames: [...acc.citiesByKey.values()].sort((a, b) => a.localeCompare(b)),
      years: [...acc.yearsSet].sort((a, b) => b - a),
      firstVisit: acc.firstVisit,
      lastVisit: acc.lastVisit,
      current: acc.current,
      plannedVisits: acc.plannedVisits,
      activeTrips: acc.activeTrips,
      completedTrips: acc.completedTrips,
      meetsResidencyThreshold: days >= RESIDENCY_THRESHOLD_DAYS,
    });
  }

  // Recompute per-year breakdown clipped to each calendar year intersecting the selected period.
  const sortedYears = [...yearsPresent].sort((a, b) => b - a);
  const years: YearStats[] = sortedYears.map((year) => {
    const bounds = yearBounds(year);
    const yearIntervals: DayInterval[] = [];
    const yearCountries = new Set<string>();
    const yearCities = new Set<string>();
    const yearTrips = new Set<string>();

    for (const { trip, interval } of qualifyingStays) {
      const clippedStart = maxDay(interval.start, bounds.start);
      const clippedEndExclusive = minDay(interval.endExclusive, bounds.endExclusive);
      if (clippedStart >= clippedEndExclusive) continue;

      yearIntervals.push({ start: clippedStart, endExclusive: clippedEndExclusive });
      const code = trip.country_code.trim().toUpperCase();
      yearCountries.add(code);
      yearTrips.add(trip.journey_ref ?? trip.id);
      if (trip.city !== null) {
        const normalized = normalizeCityName(trip.city);
        if (normalized.length > 0) {
          yearCities.add(`${code}::${normalized}`);
        }
      }
    }

    return {
      year,
      recordedDays: countDistinctDays(yearIntervals),
      countryCount: yearCountries.size,
      cityCount: yearCities.size,
      tripCount: yearTrips.size,
    };
  });

  const recordedDays = countDistinctDays(allIntervals);
  const totalDistanceKm = computeDistanceKm(qualifyingStays);
  const worldCoveragePct = Math.min(
    100,
    Math.round((visitedCountryCount / WORLD_COUNTRY_COUNT) * 1000) / 10,
  );

  return {
    countryCount: visitedCountryCount,
    cityCount: globalCityKeys.size,
    tripCount: globalTripKeys.size,
    recordedDays,
    totalDistanceKm,
    worldCoveragePct,
    countries,
    years,
    currentStayIds,
    upcomingTripCount,
    schengen: trips.length === 0 ? null : calculateSchengenSummary(trips, today, schengenRules),
  };
}

/**
 * Selects statistics for the currently focused ISO alpha-2 country code, or `null`
 * when no country is focused or the focused country has no visits or planned stays.
 */
export function selectFocusedCountryStats(
  stats: TravelStats,
  countryCode: string | null,
): CountryStats | null {
  if (!countryCode) return null;
  const normalized = countryCode.trim().toUpperCase();
  return stats.countries.get(normalized) ?? null;
}
