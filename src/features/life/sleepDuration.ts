/**
 * Pure conversion and formatting helpers between the wheel pickers (0–12 h, 0–59 min)
 * and the persisted `daily_checkins.sleep_hours` numeric(4,2) column.
 *
 * Every one of the 780 selectable minute values (0:00 through 12:59) survives a
 * lossless round trip through 2-decimal-place encoding:
 *   encode: Math.round(totalMinutes * 100 / 60) / 100
 *   decode: Math.round(hours * 60)
 */

export const MIN_SLEEP_HOURS = 0;
export const MAX_SLEEP_HOURS = 12;
export const MIN_SLEEP_MINUTES = 0;
export const MAX_SLEEP_MINUTES = 59;
export const MAX_WHEEL_SLEEP_MINUTES = MAX_SLEEP_HOURS * 60 + MAX_SLEEP_MINUTES;

export interface DecodedSleepDuration {
  /** Clamped hours (0..12) for wheel display. */
  hours: number;
  /** Clamped minutes (0..59) for wheel display. */
  minutes: number;
  /** Exact rounded total minutes of the stored value (may exceed 779 for legacy values > 12h59m). */
  totalMinutes: number;
  /** True when the stored duration exceeds the 12 h 59 min wheel ceiling. */
  isOverMax: boolean;
}

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** Encodes a deliberate hours + minutes wheel selection into 2-decimal hours for storage. */
export function encodeSleepDuration(hours: number, minutes: number): number {
  const safeHours = Number.isFinite(hours) ? clampInt(hours, MIN_SLEEP_HOURS, MAX_SLEEP_HOURS) : 0;
  const safeMinutes = Number.isFinite(minutes)
    ? clampInt(minutes, MIN_SLEEP_MINUTES, MAX_SLEEP_MINUTES)
    : 0;
  const totalMinutes = safeHours * 60 + safeMinutes;
  const encoded = Math.round((totalMinutes * 100) / 60) / 100;
  return encoded === 0 ? 0 : encoded;
}

/**
 * Decodes a stored decimal-hour sleep value for wheel display without mutating it.
 * Values above 12 h 59 min report `isOverMax: true` and clamp the display fields to 12 h 59 min.
 */
export function decodeSleepDuration(sleepHours: number | null): DecodedSleepDuration | null {
  if (sleepHours === null || !Number.isFinite(sleepHours)) return null;
  const totalMinutes = Math.max(0, Math.round(sleepHours * 60));
  const isOverMax = totalMinutes > MAX_WHEEL_SLEEP_MINUTES;
  const displayMinutes = Math.min(MAX_WHEEL_SLEEP_MINUTES, totalMinutes);
  return {
    hours: Math.floor(displayMinutes / 60),
    minutes: displayMinutes % 60,
    totalMinutes,
    isOverMax,
  };
}

/** Formats stored decimal hours for readable display (e.g. "7 h 30 min", "14 h", "30 min"). */
export function formatSleepDuration(
  sleepHours: number,
  options?: { compact?: boolean },
): string {
  const totalMinutes = Number.isFinite(sleepHours) ? Math.max(0, Math.round(sleepHours * 60)) : 0;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (options?.compact) {
    if (minutes === 0) return `${hours} h`;
    if (hours === 0) return `${minutes}m`;
    return `${hours}h ${minutes}m`;
  }

  if (minutes === 0) return `${hours} h`;
  if (hours === 0) return `${minutes} min`;
  return `${hours} h ${minutes} min`;
}
