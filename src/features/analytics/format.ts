import { addDays, isValidDayKey } from './calendar';
import type { CalendarWindow, DayKey, Horizon, TimeBucket } from './contracts';

const SHORT_MONTH_DAY = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  day: 'numeric',
});

const SHORT_MONTH_DAY_YEAR = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

const MONTH_SHORT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
});

const MONTH_YEAR = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  year: 'numeric',
});

const WEEKDAY_SHORT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  weekday: 'short',
});

function dayToUtcDate(day: DayKey): Date {
  return new Date(`${day}T00:00:00Z`);
}

/** Formats a single calendar day like "Dec 28" or "Dec 28, 2025". */
export function formatShortDate(day: DayKey, referenceYear?: string): string {
  if (!isValidDayKey(day)) return day;
  const date = dayToUtcDate(day);
  if (referenceYear && day.slice(0, 4) !== referenceYear) {
    return SHORT_MONTH_DAY_YEAR.format(date);
  }
  return SHORT_MONTH_DAY.format(date);
}

/** Formats an inclusive calendar date range like "Nov 29 – Dec 28" or "Dec 29, 2025 – Dec 28, 2026". */
export function formatDateRange(window: CalendarWindow, todayYear?: string): string {
  if (!isValidDayKey(window.start) || !isValidDayKey(window.endExclusive)) return '';
  if (window.start >= window.endExclusive) return formatShortDate(window.start, todayYear);

  const endInclusive = addDays(window.endExclusive, -1);
  if (window.start === endInclusive) {
    return formatShortDate(window.start, todayYear);
  }

  const startYear = window.start.slice(0, 4);
  const endYear = endInclusive.slice(0, 4);
  const crossYear = startYear !== endYear || (todayYear !== undefined && endYear !== todayYear);

  if (crossYear) {
    return `${SHORT_MONTH_DAY_YEAR.format(dayToUtcDate(window.start))} – ${SHORT_MONTH_DAY_YEAR.format(dayToUtcDate(endInclusive))}`;
  }

  if (window.start.slice(0, 7) === endInclusive.slice(0, 7)) {
    const startMonth = MONTH_SHORT.format(dayToUtcDate(window.start));
    const startDay = Number(window.start.slice(8, 10));
    const endDay = Number(endInclusive.slice(8, 10));
    return `${startMonth} ${startDay}–${endDay}`;
  }

  return `${SHORT_MONTH_DAY.format(dayToUtcDate(window.start))} – ${SHORT_MONTH_DAY.format(dayToUtcDate(endInclusive))}`;
}

/** Descriptive header subtitle including explicit trailing 365-day wording for 1Y. */
export function formatHorizonRangeLabel(
  horizon: Horizon,
  window: CalendarWindow,
  today: DayKey,
): string {
  const range = formatDateRange(window, today.slice(0, 4));
  if (horizon === '1Y') return `${range} · trailing 365 days`;
  return range;
}

/** Short axis label for a TimeBucket on charts. */
export function formatBucketLabel(bucket: TimeBucket, showYear = false): string {
  const date = dayToUtcDate(bucket.start);
  if (bucket.unit === 'day') {
    return `${Number(bucket.start.slice(5, 7))}/${Number(bucket.start.slice(8, 10))}`;
  }
  if (bucket.unit === 'week') {
    return SHORT_MONTH_DAY.format(date);
  }
  return showYear ? MONTH_YEAR.format(date) : MONTH_SHORT.format(date);
}

/** Full readable label for accessible tables and tooltips. */
export function formatBucketRangeLabel(bucket: TimeBucket): string {
  if (bucket.unit === 'day') {
    return `${WEEKDAY_SHORT.format(dayToUtcDate(bucket.start))}, ${SHORT_MONTH_DAY_YEAR.format(dayToUtcDate(bucket.start))}`;
  }
  const range = formatDateRange(bucket);
  return bucket.partial ? `${range} (partial)` : range;
}

export function formatDecimal(value: number, decimals = 1): string {
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return rounded.toFixed(decimals).replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1');
}

export function formatFixed(value: number, decimals = 1): string {
  return value.toFixed(decimals);
}

export function formatHours(hours: number): string {
  return `${formatDecimal(hours, 1)} h`;
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const totalMinutes = Math.round(safe / 60);
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

export function formatCompactNumber(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${formatDecimal(value / 1_000_000, 1)}M`;
  if (abs >= 10_000) return `${formatDecimal(value / 1_000, 1)}k`;
  if (abs >= 1_000) return `${formatDecimal(value / 1_000, 1)}k`;
  return formatDecimal(value, 1);
}

export function formatInteger(value: number): string {
  return Math.round(value).toLocaleString('en-US');
}

export function formatPercent(value: number): string {
  return `${Math.round(value)}%`;
}

export function formatKg(weightKg: number): string {
  return `${formatDecimal(weightKg, 1)} kg`;
}

export function formatCompactKg(weightKg: number): string {
  if (Math.abs(weightKg) >= 1000) return `${formatDecimal(weightKg / 1000, 1)}t`;
  return `${Math.round(weightKg)}`;
}

export function pluralize(count: number, singular: string, plural?: string): string {
  const noun = count === 1 ? singular : (plural ?? `${singular}s`);
  return `${formatInteger(count)} ${noun}`;
}
