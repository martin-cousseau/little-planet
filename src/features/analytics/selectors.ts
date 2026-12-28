import {
  buildBuckets,
  isValidDayKey,
  resolveBucketUnit,
  resolveWindow,
} from './calendar';
import { aggregateCheckins, type CheckinSummary } from './checkins';
import type {
  AnalyticsClock,
  BucketUnit,
  CalendarWindow,
  CheckinMetric,
  DayKey,
  Horizon,
  JournalMetric,
  JournalWordCount,
  TimeBucket,
} from './contracts';
import {
  aggregateGym,
  type GymSummary,
  type LiftSeries,
  type TrainingSession,
} from './gym';
import { aggregateJournal, type JournalSummary } from './journal';

export interface PersonalAnalyticsSelection {
  horizon: Horizon;
  window: CalendarWindow;
  unit: BucketUnit;
  buckets: readonly TimeBucket[];
  checkins: CheckinSummary;
  journal: JournalSummary;
  gym: GymSummary;
  checkinActivityByDay: ReadonlyMap<DayKey, number>;
}

/**
 * Earliest eligible personal historical day across loaded personal feeds,
 * giving the `ALL` horizon a consistent timeline across personal sections.
 */
export function findEarliestPersonalDay(
  checkins: readonly CheckinMetric[],
  journal: readonly JournalMetric[],
  sessions: readonly TrainingSession[],
  today: DayKey,
): DayKey | null {
  let earliest: DayKey | null = null;
  const consider = (day: DayKey) => {
    if (!isValidDayKey(day) || day > today) return;
    if (earliest === null || day < earliest) earliest = day;
  };

  for (const row of checkins) consider(row.day);
  for (const row of journal) consider(row.day);
  for (const session of sessions) consider(session.day);

  return earliest;
}

export function selectPersonalAnalytics(params: {
  horizon: Horizon;
  clock: AnalyticsClock;
  checkins: readonly CheckinMetric[];
  journal: readonly JournalMetric[];
  wordCounts: ReadonlyMap<string, JournalWordCount>;
  sessions: readonly TrainingSession[];
  allLiftSeries: readonly LiftSeries[];
}): PersonalAnalyticsSelection {
  const { horizon, clock, checkins, journal, wordCounts, sessions, allLiftSeries } = params;
  const earliest = findEarliestPersonalDay(checkins, journal, sessions, clock.today);
  const window = resolveWindow(horizon, clock.today, earliest);
  const unit = resolveBucketUnit(horizon, window);
  const buckets = buildBuckets(window, unit);

  const checkinSummary = aggregateCheckins(checkins, window, buckets);
  const journalSummary = aggregateJournal(journal, wordCounts, window, buckets, clock.today);
  const gymSummary = aggregateGym(sessions, window, buckets, allLiftSeries);

  const checkinActivityByDay = new Map<DayKey, number>();
  for (const row of checkins) {
    if (isValidDayKey(row.day) && row.day >= window.start && row.day < window.endExclusive) {
      checkinActivityByDay.set(row.day, 1);
    }
  }

  return {
    horizon,
    window,
    unit,
    buckets,
    checkins: checkinSummary,
    journal: journalSummary,
    gym: gymSummary,
    checkinActivityByDay,
  };
}
