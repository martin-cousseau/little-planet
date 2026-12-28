import { addDays, daysBetween, isValidDayKey } from '@/features/analytics/calendar';
import type { TravelTripSummary } from './contracts';
import { isCountryCode } from './countries';

export interface SchengenRule {
  countryCode: string;
  effectiveFrom: string;
  effectiveTo: string | null;
}

export interface SchengenSummary {
  asOf: string;
  windowStart: string;
  countedDays: number;
  referenceLimit: 90;
  referenceRemaining: number;
  estimated: boolean;
  hasAmbiguousRecords: boolean;
  ambiguousCountries: readonly string[];
}

export const SCHENGEN_WINDOW_DAYS = 180;
export const SCHENGEN_REFERENCE_LIMIT = 90 as const;
export const SCHENGEN_ESTIMATE_LABEL = 'Schengen estimate';
export const SCHENGEN_ESTIMATE_DISCLAIMER =
  'Informational estimate only. Accuracy depends on complete trip history, immigration status, residence permits, long-stay visas, applicable exemptions, and territorial coverage. This is not legal or border-entry advice.';

/**
 * Effective-dated Schengen Area membership table for the 29 participating countries
 * (aligned with European Commission short-stay implementation dates).
 *
 * Territorial exceptions (microstates, overseas/special territories) are tracked
 * separately in `AMBIGUOUS_SCHENGEN_TERRITORIES` so users can confirm them via
 * explicit `schengen_override` (`include` / `exclude`).
 */
export const DEFAULT_SCHENGEN_RULES: readonly SchengenRule[] = [
  // 1995-03-26: Original implementing states
  { countryCode: 'BE', effectiveFrom: '1995-03-26', effectiveTo: null },
  { countryCode: 'DE', effectiveFrom: '1995-03-26', effectiveTo: null },
  { countryCode: 'ES', effectiveFrom: '1995-03-26', effectiveTo: null },
  { countryCode: 'FR', effectiveFrom: '1995-03-26', effectiveTo: null },
  { countryCode: 'LU', effectiveFrom: '1995-03-26', effectiveTo: null },
  { countryCode: 'NL', effectiveFrom: '1995-03-26', effectiveTo: null },
  { countryCode: 'PT', effectiveFrom: '1995-03-26', effectiveTo: null },
  // 1997: Italy & Austria
  { countryCode: 'IT', effectiveFrom: '1997-10-26', effectiveTo: null },
  { countryCode: 'AT', effectiveFrom: '1997-12-01', effectiveTo: null },
  // 2000: Greece (full implementation)
  { countryCode: 'GR', effectiveFrom: '2000-03-26', effectiveTo: null },
  // 2001: Nordic Passport Union countries
  { countryCode: 'DK', effectiveFrom: '2001-03-25', effectiveTo: null },
  { countryCode: 'FI', effectiveFrom: '2001-03-25', effectiveTo: null },
  { countryCode: 'IS', effectiveFrom: '2001-03-25', effectiveTo: null },
  { countryCode: 'NO', effectiveFrom: '2001-03-25', effectiveTo: null },
  { countryCode: 'SE', effectiveFrom: '2001-03-25', effectiveTo: null },
  // 2007: Enlargement (land & sea borders)
  { countryCode: 'CZ', effectiveFrom: '2007-12-21', effectiveTo: null },
  { countryCode: 'EE', effectiveFrom: '2007-12-21', effectiveTo: null },
  { countryCode: 'HU', effectiveFrom: '2007-12-21', effectiveTo: null },
  { countryCode: 'LT', effectiveFrom: '2007-12-21', effectiveTo: null },
  { countryCode: 'LV', effectiveFrom: '2007-12-21', effectiveTo: null },
  { countryCode: 'MT', effectiveFrom: '2007-12-21', effectiveTo: null },
  { countryCode: 'PL', effectiveFrom: '2007-12-21', effectiveTo: null },
  { countryCode: 'SI', effectiveFrom: '2007-12-21', effectiveTo: null },
  { countryCode: 'SK', effectiveFrom: '2007-12-21', effectiveTo: null },
  // 2008: Switzerland
  { countryCode: 'CH', effectiveFrom: '2008-12-12', effectiveTo: null },
  // 2011: Liechtenstein
  { countryCode: 'LI', effectiveFrom: '2011-12-19', effectiveTo: null },
  // 2023: Croatia
  { countryCode: 'HR', effectiveFrom: '2023-01-01', effectiveTo: null },
  // 2024: Bulgaria & Romania (air/sea short-stay application; land borders 2025-01-01)
  { countryCode: 'BG', effectiveFrom: '2024-03-31', effectiveTo: null },
  { countryCode: 'RO', effectiveFrom: '2024-03-31', effectiveTo: null },
];

/**
 * Territories with de-facto open borders or special territorial exclusions relative
 * to the Schengen Area. When `schengen_override === 'auto'`, stays here are flagged
 * as ambiguous so the traveler can confirm whether they should count.
 */
export const AMBIGUOUS_SCHENGEN_TERRITORIES: ReadonlySet<string> = new Set([
  'AD', // Andorra
  'MC', // Monaco
  'SM', // San Marino
  'VA', // Vatican City
  'FO', // Faroe Islands
  'GL', // Greenland
  'SJ', // Svalbard & Jan Mayen
  'GI', // Gibraltar
  'AX', // Åland Islands
  'AW', // Aruba
  'BQ', // Bonaire, Sint Eustatius and Saba
  'CW', // Curaçao
  'SX', // Sint Maarten
  'GF', // French Guiana
  'GP', // Guadeloupe
  'MQ', // Martinique
  'RE', // Réunion
  'YT', // Mayotte
  'PM', // Saint Pierre and Miquelon
  'BL', // Saint Barthélemy
  'MF', // Saint Martin
  'NC', // New Caledonia
  'PF', // French Polynesia
  'WF', // Wallis and Futuna
]);

interface HalfOpenInterval {
  start: string;
  endExclusive: string;
}

function minDay(a: string, b: string): string {
  return a <= b ? a : b;
}

function maxDay(a: string, b: string): string {
  return a >= b ? a : b;
}

function mergeHalfOpenIntervals(intervals: readonly HalfOpenInterval[]): HalfOpenInterval[] {
  const valid = intervals
    .filter((item) => item.start < item.endExclusive)
    .sort((a, b) => {
      if (a.start !== b.start) return a.start < b.start ? -1 : 1;
      return a.endExclusive < b.endExclusive ? -1 : a.endExclusive > b.endExclusive ? 1 : 0;
    });

  if (valid.length === 0) return [];

  const merged: HalfOpenInterval[] = [{ ...valid[0]! }];
  for (let i = 1; i < valid.length; i += 1) {
    const next = valid[i]!;
    const current = merged[merged.length - 1]!;
    if (next.start <= current.endExclusive) {
      if (next.endExclusive > current.endExclusive) {
        current.endExclusive = next.endExclusive;
      }
    } else {
      merged.push({ ...next });
    }
  }
  return merged;
}

/**
 * Computes an informational Schengen 90/180-day rolling presence estimate ending on `asOf`.
 *
 * - Rolling window covers `[addDays(asOf, -179), addDays(asOf, 1))` (exactly 180 calendar days).
 * - Entry and exit days both count (half-open `[start, end + 1)`).
 * - Future stays and planned stays are excluded.
 * - Archived completed stays remain included.
 * - Historical membership accession/termination dates in `rules` are applied per day.
 * - Explicit `schengen_override` (`include` / `exclude`) overrides automatic rules.
 * - Unknown ISO codes or special-status territories with `auto` flag `hasAmbiguousRecords`.
 * - `countedDays` is never capped at 90 so actual recorded totals remain visible.
 */
export function calculateSchengenSummary(
  trips: readonly TravelTripSummary[],
  asOf: string,
  rules: readonly SchengenRule[] = DEFAULT_SCHENGEN_RULES,
): SchengenSummary {
  if (!isValidDayKey(asOf)) {
    throw new Error(`Invalid Schengen asOf calendar day: ${asOf}`);
  }

  const windowStart = addDays(asOf, -(SCHENGEN_WINDOW_DAYS - 1));
  const windowEndExclusive = addDays(asOf, 1);

  const rulesByCountry = new Map<string, SchengenRule[]>();
  for (const rule of rules) {
    const code = rule.countryCode.trim().toUpperCase();
    if (!code || !isValidDayKey(rule.effectiveFrom)) continue;
    if (rule.effectiveTo !== null && !isValidDayKey(rule.effectiveTo)) continue;
    const bucket = rulesByCountry.get(code);
    if (bucket) {
      bucket.push(rule);
    } else {
      rulesByCountry.set(code, [rule]);
    }
  }

  const countedIntervals: HalfOpenInterval[] = [];
  const ambiguousSet = new Set<string>();

  for (const trip of trips) {
    if (trip.status === 'planned') continue;
    if (!isValidDayKey(trip.start_date)) continue;
    if (trip.start_date > asOf) continue;

    if (trip.end_date !== null && !isValidDayKey(trip.end_date)) continue;
    const effectiveEnd = trip.end_date === null ? asOf : minDay(trip.end_date, asOf);
    if (effectiveEnd < trip.start_date) continue;

    const stayStart = maxDay(trip.start_date, windowStart);
    const stayEndExclusive = minDay(addDays(effectiveEnd, 1), windowEndExclusive);
    if (stayStart >= stayEndExclusive) continue;

    if (trip.schengen_override === 'exclude') {
      continue;
    }

    if (trip.schengen_override === 'include') {
      countedIntervals.push({ start: stayStart, endExclusive: stayEndExclusive });
      continue;
    }

    const code = trip.country_code.trim().toUpperCase();
    const countryRules = rulesByCountry.get(code);

    if (countryRules && countryRules.length > 0) {
      for (const rule of countryRules) {
        const ruleStart = rule.effectiveFrom;
        const ruleEndExclusive =
          rule.effectiveTo === null ? windowEndExclusive : addDays(rule.effectiveTo, 1);
        const clippedStart = maxDay(stayStart, ruleStart);
        const clippedEndExclusive = minDay(stayEndExclusive, ruleEndExclusive);
        if (clippedStart < clippedEndExclusive) {
          countedIntervals.push({ start: clippedStart, endExclusive: clippedEndExclusive });
        }
      }
      continue;
    }

    if (!isCountryCode(code) || AMBIGUOUS_SCHENGEN_TERRITORIES.has(code)) {
      ambiguousSet.add(code || 'UNKNOWN');
    }
  }

  const merged = mergeHalfOpenIntervals(countedIntervals);
  let countedDays = 0;
  for (const interval of merged) {
    countedDays += daysBetween(interval.start, interval.endExclusive);
  }

  const ambiguousCountries = [...ambiguousSet].sort();

  return {
    asOf,
    windowStart,
    countedDays,
    referenceLimit: SCHENGEN_REFERENCE_LIMIT,
    referenceRemaining: Math.max(0, SCHENGEN_REFERENCE_LIMIT - countedDays),
    estimated: true,
    hasAmbiguousRecords: ambiguousCountries.length > 0,
    ambiguousCountries,
  };
}
