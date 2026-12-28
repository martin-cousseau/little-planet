import rawCountryCodes from './countryCodes.json';

export interface CountryCodeEntry {
  readonly alpha2: string;
  readonly alpha3: string;
  readonly numeric: string;
  readonly name: string;
}

/**
 * Complete ISO 3166-1 country list (249 officially assigned entries).
 * Matches the SQL check constraint in supabase/migrations/016_travel_trips.sql.
 */
export const COUNTRIES: readonly CountryCodeEntry[] = rawCountryCodes as CountryCodeEntry[];

export const COUNTRY_CODES: readonly string[] = COUNTRIES.map((entry) => entry.alpha2);

const BY_ALPHA2 = new Map<string, CountryCodeEntry>(
  COUNTRIES.map((entry) => [entry.alpha2, entry]),
);

const BY_NUMERIC = new Map<string, CountryCodeEntry>(
  COUNTRIES.map((entry) => [entry.numeric, entry]),
);

/**
 * Current 29-member Schengen Area ISO 3166-1 alpha-2 reference list.
 * Static public reference data only; effective-dated rules and territorial
 * exceptions live in src/features/travel/schengen.ts (Phase 3).
 */
export const CURRENT_SCHENGEN_CODES = [
  'AT',
  'BE',
  'BG',
  'HR',
  'CZ',
  'DK',
  'EE',
  'FI',
  'FR',
  'DE',
  'GR',
  'HU',
  'IS',
  'IT',
  'LV',
  'LI',
  'LT',
  'LU',
  'MT',
  'NL',
  'NO',
  'PL',
  'PT',
  'RO',
  'SK',
  'SI',
  'ES',
  'SE',
  'CH',
] as const;

export type SchengenCountryCode = (typeof CURRENT_SCHENGEN_CODES)[number];

export const SCHENGEN_COUNTRY_SET: ReadonlySet<string> = new Set(CURRENT_SCHENGEN_CODES);

const displayNameCache = new Map<string, Intl.DisplayNames | null>();

function getDisplayNames(locale: string): Intl.DisplayNames | null {
  const key = locale.trim() || 'en';
  if (displayNameCache.has(key)) {
    return displayNameCache.get(key) ?? null;
  }
  try {
    const formatter = new Intl.DisplayNames([key], { type: 'region' });
    displayNameCache.set(key, formatter);
    return formatter;
  } catch {
    displayNameCache.set(key, null);
    return null;
  }
}

/** Exact uppercase ISO 3166-1 alpha-2 membership check. */
export function isCountryCode(value: unknown): value is string {
  return typeof value === 'string' && BY_ALPHA2.has(value);
}

/** Trims and uppercases a candidate code, returning null if not a valid ISO alpha-2 code. */
export function normalizeCountryCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  return BY_ALPHA2.has(normalized) ? normalized : null;
}

/** Looks up a country entry by ISO 3166-1 alpha-2 code (case-insensitive). */
export function getCountryByCode(code: string): CountryCodeEntry | null {
  const normalized = normalizeCountryCode(code);
  return normalized ? (BY_ALPHA2.get(normalized) ?? null) : null;
}

/**
 * Converts a World Atlas / ISO 3166-1 numeric identifier (number or string,
 * preserving or restoring leading zeroes) into a country entry.
 */
export function getCountryByNumeric(id: string | number | undefined): CountryCodeEntry | null {
  if (id === undefined || id === null) return null;

  let digits: string;
  if (typeof id === 'number') {
    if (!Number.isInteger(id) || id < 0 || id > 999) return null;
    digits = String(id).padStart(3, '0');
  } else if (typeof id === 'string') {
    const trimmed = id.trim();
    if (!/^\d{1,3}$/.test(trimmed)) return null;
    digits = trimmed.padStart(3, '0');
  } else {
    return null;
  }

  return BY_NUMERIC.get(digits) ?? null;
}

/** Converts a World Atlas feature numeric ID into an uppercase ISO alpha-2 code. */
export function countryCodeFromAtlasId(id: string | number | undefined): string | null {
  return getCountryByNumeric(id)?.alpha2 ?? null;
}

/** Returns whether an ISO alpha-2 code belongs to the current 29-member Schengen list. */
export function isSchengenCountry(code: string): boolean {
  const normalized = normalizeCountryCode(code);
  return normalized !== null && SCHENGEN_COUNTRY_SET.has(normalized);
}

/**
 * Deterministic canonical English country name used by the server when persisting
 * `travel_trips.country_name` from a validated ISO alpha-2 code.
 */
export function canonicalCountryName(code: string): string {
  const entry = getCountryByCode(code);
  return entry ? entry.name : code.trim().toUpperCase();
}

/**
 * Localized human-readable country label via Intl.DisplayNames with a deterministic
 * fallback to the static ISO table.
 */
export function countryLabel(code: string, locale = 'en'): string {
  const normalized = code.trim().toUpperCase();
  const entry = BY_ALPHA2.get(normalized);
  if (!entry) return normalized;

  const formatter = getDisplayNames(locale);
  if (formatter) {
    try {
      const label = formatter.of(entry.alpha2);
      if (label && label !== entry.alpha2) {
        return label;
      }
    } catch {
      // Fall through to deterministic static name.
    }
  }
  return entry.name;
}
