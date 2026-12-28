import { z } from 'zod';
import {
  travelListModeSchema,
  travelPeriodSchema,
  type TravelListMode,
  type TravelPeriod,
} from './contracts';

export const TRAVEL_PREFS_KEY = 'lp.travel.ui.v1';

export type TravelPersistedStatsVisibility = 'hidden' | 'collapsed';
export type StatisticsVisibility = 'hidden' | 'collapsed' | 'expanded';

/**
 * Presentation-only local UI preferences (spec Section 7.9).
 * Must NEVER store trip records, dates, names, IDs, coordinates, camera state,
 * visited countries, notes, or import metadata.
 */
export interface TravelPreferences {
  version: 1;
  statsVisibility: TravelPersistedStatsVisibility;
  autoRotate: boolean;
  period: TravelPeriod;
  listMode: TravelListMode;
  showResidencyThreshold: boolean;
}

export const DEFAULT_TRAVEL_PREFERENCES: TravelPreferences = {
  version: 1,
  statsVisibility: 'collapsed',
  autoRotate: true,
  period: { kind: 'all' },
  listMode: 'active',
  showResidencyThreshold: false,
};

const travelPreferencesSchema = z.strictObject({
  version: z.literal(1),
  statsVisibility: z.enum(['hidden', 'collapsed']),
  autoRotate: z.boolean(),
  period: travelPeriodSchema.optional(),
  listMode: travelListModeSchema.optional(),
  showResidencyThreshold: z.boolean().optional(),
});

function resolveStorage(explicit?: Storage | null): Storage | null {
  if (explicit !== undefined) return explicit;
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Reads and validates Travel UI presentation preferences with a safe fallback.
 */
export function readTravelPreferences(storage?: Storage | null): TravelPreferences {
  const store = resolveStorage(storage);
  if (!store) return { ...DEFAULT_TRAVEL_PREFERENCES };

  try {
    const raw = store.getItem(TRAVEL_PREFS_KEY);
    if (!raw) return { ...DEFAULT_TRAVEL_PREFERENCES };
    const parsedJson: unknown = JSON.parse(raw);
    const parsed = travelPreferencesSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return { ...DEFAULT_TRAVEL_PREFERENCES };
    }
    return {
      version: 1,
      statsVisibility: parsed.data.statsVisibility,
      autoRotate: parsed.data.autoRotate,
      period: parsed.data.period ?? DEFAULT_TRAVEL_PREFERENCES.period,
      listMode: parsed.data.listMode ?? DEFAULT_TRAVEL_PREFERENCES.listMode,
      showResidencyThreshold:
        parsed.data.showResidencyThreshold ?? DEFAULT_TRAVEL_PREFERENCES.showResidencyThreshold,
    };
  } catch {
    return { ...DEFAULT_TRAVEL_PREFERENCES };
  }
}

/**
 * Persists validated presentation preferences only.
 * Expanded statistics state is always coerced back to `'collapsed'` so sheets
 * reopen collapsed after a reload (spec Section 7.9).
 */
export function writeTravelPreferences(
  prefs: Omit<TravelPreferences, 'statsVisibility'> & {
    statsVisibility: StatisticsVisibility;
  },
  storage?: Storage | null,
): void {
  const store = resolveStorage(storage);
  if (!store) return;

  const persistedVisibility: TravelPersistedStatsVisibility =
    prefs.statsVisibility === 'hidden' ? 'hidden' : 'collapsed';

  const periodParsed = travelPeriodSchema.safeParse(prefs.period);
  const listModeParsed = travelListModeSchema.safeParse(prefs.listMode);

  const sanitized: TravelPreferences = {
    version: 1,
    statsVisibility: persistedVisibility,
    autoRotate: Boolean(prefs.autoRotate),
    period: periodParsed.success ? periodParsed.data : DEFAULT_TRAVEL_PREFERENCES.period,
    listMode: listModeParsed.success ? listModeParsed.data : DEFAULT_TRAVEL_PREFERENCES.listMode,
    showResidencyThreshold: Boolean(prefs.showResidencyThreshold),
  };

  try {
    store.setItem(TRAVEL_PREFS_KEY, JSON.stringify(sanitized));
  } catch {
    // Ignore storage quota / privacy mode errors cleanly.
  }
}
