import type { CycleLog } from './types';

/**
 * Period and cycle estimates from logged dates. Days are `YYYY-MM-DD` strings
 * and all arithmetic is in UTC, so that daylight saving never adds a day.
 */

export const DEFAULT_CYCLE_DAYS = 28;
export const DEFAULT_PERIOD_DAYS = 5;
/** From ovulation to the next period. The steadiest part of a cycle. */
const LUTEAL_DAYS = 14;
/** Anything else is a period that nobody logged, or a correction. */
const PLAUSIBLE_CYCLE = { min: 15, max: 60 };
const PLAUSIBLE_PERIOD = { min: 1, max: 12 };
/** Older cycles say little about the next one. */
const RECENT_CYCLES = 6;
const DAY_MS = 86_400_000;

export type CyclePhase = 'Menstrual' | 'Follicular' | 'Ovulation' | 'Luteal';

type CycleDates = Pick<CycleLog, 'start_date' | 'end_date'>;

export interface CycleSummary {
  /** 1 on the first day of the period. */
  cycleDay: number;
  phase: CyclePhase;
  averageCycleDays: number;
  averagePeriodDays: number;
  /** Whether the average comes from logs, or is still the default. */
  estimatedFromLogs: boolean;
  lastPeriodStart: string;
  nextPeriodStart: string;
  /** Negative once the period is late. */
  daysUntilNextPeriod: number;
  /** The one going on now, or else the next one. */
  fertileWindow: { start: string; end: string };
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
}

export function addDays(day: string, count: number): string {
  return new Date(Date.parse(day) + count * DAY_MS).toISOString().slice(0, 10);
}

/** Each start once, oldest first. */
function startDates(logs: readonly CycleDates[]): string[] {
  return [...new Set(logs.map((log) => log.start_date))].sort();
}

function mean(values: number[]): number {
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

/** Lengths of the finished cycles, from one start to the next, oldest first. */
export function cycleLengths(logs: readonly CycleDates[]): number[] {
  const starts = startDates(logs);
  return starts
    .slice(1)
    .map((start, i) => daysBetween(starts[i]!, start))
    .filter((days) => days >= PLAUSIBLE_CYCLE.min && days <= PLAUSIBLE_CYCLE.max);
}

export function averageCycleLength(logs: readonly CycleDates[]): number {
  const lengths = cycleLengths(logs).slice(-RECENT_CYCLES);
  return lengths.length ? mean(lengths) : DEFAULT_CYCLE_DAYS;
}

/** Counts the first and the last day. */
export function averagePeriodLength(logs: readonly CycleDates[]): number {
  const lengths = [...logs]
    .sort((a, b) => a.start_date.localeCompare(b.start_date))
    .flatMap((log) => (log.end_date ? [daysBetween(log.start_date, log.end_date) + 1] : []))
    .filter((days) => days >= PLAUSIBLE_PERIOD.min && days <= PLAUSIBLE_PERIOD.max)
    .slice(-RECENT_CYCLES);
  return lengths.length ? mean(lengths) : DEFAULT_PERIOD_DAYS;
}

/** The cycle day on which ovulation is expected: day 14 of 28. */
export function ovulationDay(cycleDays: number): number {
  return cycleDays - LUTEAL_DAYS;
}

export function phaseOn(cycleDay: number, cycleDays: number, periodDays: number): CyclePhase {
  const ovulation = ovulationDay(cycleDays);
  if (cycleDay <= periodDays) return 'Menstrual';
  if (cycleDay < ovulation - 1) return 'Follicular';
  if (cycleDay <= ovulation + 1) return 'Ovulation';
  return 'Luteal';
}

/** Null until a period has started. Logs that start after `today` are ignored. */
export function summarizeCycle(logs: readonly CycleDates[], today: string): CycleSummary | null {
  const past = logs.filter((log) => log.start_date <= today);
  const lastPeriodStart = startDates(past).at(-1);
  if (!lastPeriodStart) return null;

  const averageCycleDays = averageCycleLength(past);
  const averagePeriodDays = averagePeriodLength(past);
  const cycleDay = daysBetween(lastPeriodStart, today) + 1;
  // A logged end is better than an average. An open period lasts at least until its usual end.
  const loggedEnd = past.find((log) => log.start_date === lastPeriodStart && log.end_date)?.end_date;
  const periodDays = loggedEnd ? daysBetween(lastPeriodStart, loggedEnd) + 1 : averagePeriodDays;

  const nextPeriodStart = addDays(lastPeriodStart, averageCycleDays);
  // Up to five days before ovulation, and the day after it.
  const windowFrom = (start: string) => {
    const ovulation = addDays(start, ovulationDay(averageCycleDays) - 1);
    return { start: addDays(ovulation, -5), end: addDays(ovulation, 1) };
  };
  const current = windowFrom(lastPeriodStart);

  return {
    cycleDay,
    phase: phaseOn(cycleDay, averageCycleDays, periodDays),
    averageCycleDays,
    averagePeriodDays,
    estimatedFromLogs: cycleLengths(past).length > 0,
    lastPeriodStart,
    nextPeriodStart,
    daysUntilNextPeriod: daysBetween(today, nextPeriodStart),
    fertileWindow: current.end >= today ? current : windowFrom(nextPeriodStart),
  };
}
