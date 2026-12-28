/**
 * Pure formatting helpers for persisted partner last-connected timestamps.
 */

export type TimestampInput = number | string | Date | null | undefined;

export interface FormatLastConnectedOptions {
  /** Compact wording for tight spaces (e.g. "1½ days ago" instead of "1 day and a half ago"). */
  compact?: boolean;
}

const MINUTE_MS = 60_000;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;
const ONE_AND_HALF_DAY_HOURS = 36;
const TWO_DAYS_HOURS = 48;
const DAYS_PER_WEEK = 7;
const DAYS_PER_MONTH = 30;
const DAYS_PER_YEAR = 365;

/**
 * Parses a timestamp (Unix ms, ISO string, or Date) into a positive finite
 * Unix-millisecond number. Returns `null` for nullish, invalid, or epoch-0/negative
 * values so an unrecorded timestamp can never render as "56 years ago".
 */
export function parseLastSeenTimestamp(value: TimestampInput): number | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  return null;
}

/**
 * Formats how long ago a player was last connected relative to `now`.
 *
 * - null / undefined / invalid / <= 0 -> `null`
 * - future / clock skew / < 1m        -> `"just now"`
 * - < 60m                             -> `"14m ago"`
 * - 1h to < 24h                       -> `"3h34 ago"`, `"1h05 ago"`, `"2h00 ago"`
 * - 24h to < 36h                      -> `"1 day ago"`
 * - 36h to < 48h                      -> `"1 day and a half ago"` (`"1½ days ago"` when compact)
 * - 48h to < 7d                       -> `"2 days ago"`, ..., `"6 days ago"`
 * - 7d to < 30d                       -> `"1 week ago"`, `"2 weeks ago"`, ...
 * - 30d to < 365d                     -> `"1 month ago"`, `"2 months ago"`, ...
 * - >= 365d                           -> `"1 year ago"`, `"2 years ago"`, ...
 */
export function formatLastConnected(
  lastSeenAt: TimestampInput,
  now: number | Date = Date.now(),
  options: FormatLastConnectedOptions = {},
): string | null {
  const seenMs = parseLastSeenTimestamp(lastSeenAt);
  if (seenMs === null) return null;

  const nowMs = now instanceof Date ? now.getTime() : now;
  if (!Number.isFinite(nowMs) || nowMs <= 0) return null;

  const diffMs = nowMs - seenMs;
  if (diffMs < MINUTE_MS) return 'just now';

  const totalMinutes = Math.floor(diffMs / MINUTE_MS);
  if (totalMinutes < MINUTES_PER_HOUR) {
    return `${totalMinutes}m ago`;
  }

  const totalHours = Math.floor(totalMinutes / MINUTES_PER_HOUR);
  if (totalHours < HOURS_PER_DAY) {
    const minutes = totalMinutes % MINUTES_PER_HOUR;
    return `${totalHours}h${String(minutes).padStart(2, '0')} ago`;
  }

  if (totalHours < ONE_AND_HALF_DAY_HOURS) {
    return '1 day ago';
  }

  if (totalHours < TWO_DAYS_HOURS) {
    return options.compact ? '1½ days ago' : '1 day and a half ago';
  }

  const days = Math.floor(totalHours / HOURS_PER_DAY);
  if (days < DAYS_PER_WEEK) {
    return `${days} days ago`;
  }

  if (days < DAYS_PER_MONTH) {
    const weeks = Math.floor(days / DAYS_PER_WEEK);
    return weeks === 1 ? '1 week ago' : `${weeks} weeks ago`;
  }

  if (days < DAYS_PER_YEAR) {
    const months = Math.min(11, Math.floor(days / DAYS_PER_MONTH));
    return months === 1 ? '1 month ago' : `${months} months ago`;
  }

  const years = Math.floor(days / DAYS_PER_YEAR);
  return years === 1 ? '1 year ago' : `${years} years ago`;
}

/** Compact variant for narrow top bars (uses "1½ days ago" at 36h–48h). */
export function formatLastConnectedCompact(
  lastSeenAt: TimestampInput,
  now: number | Date = Date.now(),
): string | null {
  return formatLastConnected(lastSeenAt, now, { compact: true });
}
