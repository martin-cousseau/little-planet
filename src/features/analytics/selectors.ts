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
  GoalMetric,
  Horizon,
  JournalMetric,
  JournalWordCount,
  TaskMetric,
  TimeBucket,
} from './contracts';
import {
  aggregateGym,
  type GymSummary,
  type LiftSeries,
  type TrainingSession,
} from './gym';
import { aggregateJournal, type JournalSummary } from './journal';
import {
  aggregateTasksAndGoals,
  findEarliestProductivityDay,
  type TasksGoalsSummary,
} from './productivity';

export interface PersonalAnalyticsSelection {
  horizon: Horizon;
  window: CalendarWindow;
  unit: BucketUnit;
  buckets: readonly TimeBucket[];
  checkins: CheckinSummary;
  journal: JournalSummary;
  gym: GymSummary;
  tasksGoals: TasksGoalsSummary;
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
  extraDays: readonly (DayKey | null)[] = [],
): DayKey | null {
  let earliest: DayKey | null = null;
  const consider = (day: DayKey | null) => {
    if (!day || !isValidDayKey(day) || day > today) return;
    if (earliest === null || day < earliest) earliest = day;
  };

  for (const row of checkins) consider(row.day);
  for (const row of journal) consider(row.day);
  for (const session of sessions) consider(session.day);
  for (const day of extraDays) consider(day);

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
  tasks?: readonly TaskMetric[];
  goals?: readonly GoalMetric[];
  viewerId?: string;
}): PersonalAnalyticsSelection {
  const {
    horizon,
    clock,
    checkins,
    journal,
    wordCounts,
    sessions,
    allLiftSeries,
    tasks = [],
    goals = [],
    viewerId,
  } = params;
  const earliestProductivity = findEarliestProductivityDay(tasks, goals, clock, { viewerId });
  const earliest = findEarliestPersonalDay(checkins, journal, sessions, clock.today, [
    earliestProductivity,
  ]);
  const window = resolveWindow(horizon, clock.today, earliest);
  const unit = resolveBucketUnit(horizon, window);
  const buckets = buildBuckets(window, unit);

  const checkinSummary = aggregateCheckins(checkins, window, buckets);
  const journalSummary = aggregateJournal(journal, wordCounts, window, buckets, clock.today);
  const gymSummary = aggregateGym(sessions, window, buckets, allLiftSeries);
  const tasksGoals = aggregateTasksAndGoals({
    tasks,
    goals,
    window,
    buckets,
    clock,
    viewerId,
  });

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
    tasksGoals,
    checkinActivityByDay,
  };
}
