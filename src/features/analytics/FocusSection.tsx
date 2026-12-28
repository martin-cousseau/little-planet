'use client';

import {
  KpiCard,
  KpiStrip,
  MetricCard,
  MetricState,
  OnlyYouBadge,
} from './AnalyticsPrimitives';
import { buildBuckets } from './calendar';
import type { ChartDatum, StackedBarDatum } from './chartLayout';
import { StackedBarChart, type StackedLegendEntry } from './charts/StackedBarChart';
import { TrendChart } from './charts/TrendChart';
import type {
  CalendarWindow,
  DataSource,
  FocusSlice,
  GoalMetric,
  Horizon,
  TaskMetric,
  TimeBucket,
  Top3Metric,
} from './contracts';
import {
  formatBucketLabel,
  formatBucketRangeLabel,
  formatDecimal,
  formatHours,
  formatInteger,
  formatPercent,
} from './format';
import {
  aggregateFocus,
  aggregateTop3,
  calculateHitRate,
  focusSecondsToHours,
  getFocusSource,
  getTop3Source,
  OTHER_GOAL_ID,
  type TasksGoalsSummary,
} from './productivity';
import type { PersonalFeedKey } from './useAnalyticsData';

export interface FocusSectionProps {
  window: CalendarWindow;
  horizon: Horizon;
  /** Horizon-aligned buckets for the real Tasks & Goals chart. */
  buckets?: readonly TimeBucket[];
  /** Computed multi-horizon Tasks & Goals summary for the viewer. */
  tasksGoals?: TasksGoalsSummary;
  /** Remote loading state for daily_tasks (personal + shared via RLS). */
  tasksSource?: DataSource<readonly TaskMetric[]>;
  /** Remote loading state for project_goals (personal + shared via RLS). */
  goalsSource?: DataSource<readonly GoalMetric[]>;
  isPreview?: boolean;
  onRetryFeed?: (feed: PersonalFeedKey) => void;
  /** Optional adapter overrides for tests and future schema integration. */
  focusSource?: DataSource<readonly FocusSlice[]>;
  top3Source?: DataSource<readonly Top3Metric[]>;
}

const GOAL_PALETTE = [
  'var(--lp-accent-sage)',
  'var(--lp-accent-honey)',
  'var(--lp-analytics-secondary)',
  'var(--lp-analytics-tertiary)',
  'var(--lp-analytics-quaternary)',
  'var(--lp-sheet-muted)',
];

export function FocusSection({
  window,
  horizon,
  buckets: horizonBuckets,
  tasksGoals,
  tasksSource,
  goalsSource,
  isPreview = false,
  onRetryFeed,
  focusSource = getFocusSource(),
  top3Source = getTop3Source(),
}: FocusSectionProps) {
  const showYear = window.start.slice(0, 4) !== window.endExclusive.slice(0, 4);
  const bucketUnit = horizon === '1Y' || horizon === 'ALL' ? 'month' : 'week';
  const buckets = buildBuckets(window, bucketUnit);

  const showTasksGoalsBlock = tasksGoals !== undefined || tasksSource !== undefined;
  const tasksReady = !isPreview && tasksSource?.status === 'ready' && tasksGoals !== undefined;
  const goalsReady = !isPreview && goalsSource?.status === 'ready' && tasksGoals !== undefined;
  const taskBuckets = horizonBuckets ?? buckets;

  const tasksChartData: StackedBarDatum[] =
    tasksReady && tasksGoals
      ? tasksGoals.buckets.map((entry, index) => {
          const bucket = taskBuckets[index];
          const baseRange = bucket ? formatBucketRangeLabel(bucket) : entry.key;
          return {
            key: entry.key,
            label: bucket ? formatBucketLabel(bucket, showYear) : entry.key,
            tableLabel:
              entry.goalLinkedCount > 0
                ? `${baseRange} (${formatInteger(entry.goalLinkedCount)} goal-linked)`
                : baseRange,
            total: entry.totalCount,
            displayTotal: formatInteger(entry.totalCount),
            partial: bucket?.partial,
            startDay: bucket?.start,
            endExclusiveDay: bucket?.endExclusive,
            segments: [
              {
                id: 'solo',
                label: 'Solo',
                value: entry.soloCount,
                displayValue: formatInteger(entry.soloCount),
                color: 'var(--lp-accent-sage)',
              },
              {
                id: 'shared',
                label: 'Shared together',
                value: entry.sharedCount,
                displayValue: formatInteger(entry.sharedCount),
                color: 'var(--lp-accent-honey)',
              },
            ],
          };
        })
      : [];

  const renderTasksGuard = () => {
    if (isPreview) {
      return (
        <MetricState
          status="idle"
          title="Tasks & goals"
          description="Sign in to a configured account to view your personal tasks and goals history."
        />
      );
    }
    if (!tasksSource || tasksSource.status === 'loading' || tasksSource.status === 'idle') {
      return (
        <MetricState
          status="loading"
          title="Loading tasks & goals…"
          description="Fetching your verified tasks and goals."
        />
      );
    }
    if (tasksSource.status === 'revoked') {
      return (
        <MetricState
          status="revoked"
          title="Tasks & goals"
          description="Your session or space access is no longer active."
        />
      );
    }
    if (tasksSource.status === 'error') {
      return (
        <MetricState
          status="error"
          title="Tasks & goals"
          description={tasksSource.message ?? 'Could not load your tasks right now.'}
          onRetry={
            tasksSource.retryable && onRetryFeed ? () => onRetryFeed('tasks') : undefined
          }
        />
      );
    }
    return null;
  };

  const focusBuckets =
    focusSource.status === 'ready' ? aggregateFocus(focusSource.data, buckets) : null;
  const top3Buckets =
    top3Source.status === 'ready' ? aggregateTop3(top3Source.data, buckets) : null;

  const totalFocusHours = focusBuckets
    ? focusSecondsToHours(focusBuckets.reduce((sum, b) => sum + b.totalSeconds, 0))
    : null;

  const totalTop3Planned = top3Buckets
    ? top3Buckets.reduce((sum, b) => sum + b.planned, 0)
    : 0;
  const totalTop3Completed = top3Buckets
    ? top3Buckets.reduce((sum, b) => sum + b.completed, 0)
    : 0;
  const overallHitRate = top3Buckets
    ? calculateHitRate(totalTop3Completed, totalTop3Planned)
    : null;

  // Build stable stacked legend series for populated focus data.
  const focusSeries: StackedLegendEntry[] = [];
  if (focusBuckets) {
    const seen = new Map<string, string>();
    for (const bucket of focusBuckets) {
      for (const seg of bucket.byGoal) {
        const id = seg.goalId ?? '__unassigned__';
        if (!seen.has(id)) seen.set(id, seg.label);
      }
    }
    let idx = 0;
    for (const [id, label] of seen.entries()) {
      const color =
        id === OTHER_GOAL_ID || id === '__unassigned__'
          ? 'var(--lp-sheet-muted)'
          : (GOAL_PALETTE[idx % (GOAL_PALETTE.length - 1)] ?? 'var(--lp-accent-sage)');
      focusSeries.push({ id, label, color });
      idx += 1;
    }
  }
  const colorByGoalId = new Map(focusSeries.map((s) => [s.id, s.color]));

  const focusChartData: StackedBarDatum[] = focusBuckets
    ? focusBuckets.map((entry, index) => {
        const bucket = buckets[index];
        const totalHours = focusSecondsToHours(entry.totalSeconds);
        return {
          key: entry.key,
          label: bucket ? formatBucketLabel(bucket, showYear) : entry.key,
          tableLabel: bucket ? formatBucketRangeLabel(bucket) : entry.key,
          total: totalHours,
          displayTotal: totalHours > 0 ? formatDecimal(totalHours, 1) : '0',
          partial: bucket?.partial,
          startDay: bucket?.start,
          endExclusiveDay: bucket?.endExclusive,
          segments: entry.byGoal.map((seg) => {
            const id = seg.goalId ?? '__unassigned__';
            const hours = focusSecondsToHours(seg.seconds);
            return {
              id,
              label: seg.label,
              value: hours,
              displayValue: formatDecimal(hours, 1),
              color: colorByGoalId.get(id) ?? 'var(--lp-accent-sage)',
            };
          }),
        };
      })
    : [];

  const top3ChartData: ChartDatum[] = top3Buckets
    ? top3Buckets.map((entry, index) => {
        const bucket = buckets[index];
        return {
          key: entry.key,
          label: bucket ? formatBucketLabel(bucket, showYear) : entry.key,
          tableLabel: bucket
            ? `${formatBucketRangeLabel(bucket)} (${entry.completed}/${entry.planned})`
            : entry.key,
          value: entry.hitRate,
          displayValue: entry.hitRate !== null ? formatPercent(entry.hitRate) : '',
          partial: bucket?.partial,
          startDay: bucket?.start,
          endExclusiveDay: bucket?.endExclusive,
        };
      })
    : [];

  return (
    <div className="space-y-4">
      {showTasksGoalsBlock && (
        <>
          <KpiStrip label="Tasks and goals summary">
            <KpiCard
              label="Completed tasks"
              value={tasksReady && tasksGoals ? formatInteger(tasksGoals.totalCompleted) : '—'}
              detail={
                tasksReady && tasksGoals
                  ? tasksGoals.totalCompleted > 0
                    ? `${formatInteger(tasksGoals.sharedTeamworkCount)} together · ${
                        tasksGoals.goalFocusRatio !== null
                          ? `${formatPercent(tasksGoals.goalFocusRatio)} goal-linked`
                          : '0% goal-linked'
                      }`
                    : 'No tasks completed in range'
                  : undefined
              }
              tone="sage"
            />
            <KpiCard
              label="All-clear days"
              value={tasksReady && tasksGoals ? formatInteger(tasksGoals.allClearDays) : '—'}
              detail={
                tasksReady && tasksGoals
                  ? tasksGoals.completionRate !== null
                    ? `${formatPercent(tasksGoals.completionRate)} completion rate`
                    : '3+ done, 0 remaining'
                  : undefined
              }
            />
            <KpiCard
              label="Goals achieved"
              value={
                goalsReady && tasksGoals
                  ? formatInteger(tasksGoals.goalsAchievedInWindow)
                  : '—'
              }
              detail={
                goalsReady && tasksGoals
                  ? tasksGoals.meanActiveGoalProgress !== null
                    ? `${formatInteger(tasksGoals.activeGoalsCount)} active · avg ${formatPercent(tasksGoals.meanActiveGoalProgress)}`
                    : 'No active goals'
                  : undefined
              }
              tone="amber"
            />
            <KpiCard
              label="Momentum streak"
              value={
                tasksReady && tasksGoals
                  ? `${formatInteger(tasksGoals.activeMomentumStreakDays)}d`
                  : '—'
              }
              detail={
                tasksReady && tasksGoals
                  ? tasksGoals.longestStreakInWindow > 0
                    ? `Best ${formatInteger(tasksGoals.longestStreakInWindow)}d in range`
                    : 'Complete a task to start'
                  : undefined
              }
            />
          </KpiStrip>

          <MetricCard
            title="Tasks & goals"
            subtitle="Completed tasks per period, split solo vs. shared with your partner."
            badge={<OnlyYouBadge />}
          >
            {renderTasksGuard() ??
              (tasksGoals && tasksGoals.totalCompleted === 0 ? (
                <p className="py-6 text-center text-sm text-[var(--lp-sheet-muted)]">
                  Complete a daily task to start your momentum chart.
                </p>
              ) : (
                <StackedBarChart
                  title="Tasks & goals"
                  description="Completed tasks per period split between solo and shared teamwork."
                  data={tasksChartData}
                  series={[
                    { id: 'solo', label: 'Solo', color: 'var(--lp-accent-sage)' },
                    { id: 'shared', label: 'Shared together', color: 'var(--lp-accent-honey)' },
                  ]}
                  totalColumnLabel="Tasks"
                />
              ))}

            {!isPreview && goalsSource?.status === 'error' && (
              <div className="mt-3">
                <MetricState
                  status="error"
                  title="Goals summary unavailable"
                  description={goalsSource.message ?? 'Could not load project goals right now.'}
                  onRetry={
                    goalsSource.retryable && onRetryFeed ? () => onRetryFeed('goals') : undefined
                  }
                />
              </div>
            )}
          </MetricCard>
        </>
      )}

      <KpiStrip label="Focus and Top-3 summary">
        <KpiCard
          label="Focus hours"
          value={
            focusSource.status === 'ready' && totalFocusHours !== null
              ? formatHours(totalFocusHours)
              : 'Not tracked'
          }
          detail={
            focusSource.status === 'not-tracked'
              ? 'Focus blocks aren’t tracked yet.'
              : `${bucketUnit === 'month' ? 'Monthly' : 'Weekly'} totals`
          }
          tone={focusSource.status === 'ready' ? 'sage' : 'neutral'}
        />
        <KpiCard
          label="Top-3 hit rate"
          value={
            top3Source.status === 'ready'
              ? overallHitRate !== null
                ? formatPercent(overallHitRate)
                : '—'
              : 'Not tracked'
          }
          detail={
            top3Source.status === 'not-tracked'
              ? 'Daily Top-3 check-ins aren’t tracked yet.'
              : `${totalTop3Completed}/${totalTop3Planned} completed`
          }
          tone={top3Source.status === 'ready' ? 'amber' : 'neutral'}
        />
      </KpiStrip>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <MetricCard
          title="Focus hours"
          subtitle="Stacked focus duration by goal (top 4 goals, Other, and Unassigned)."
          badge={<OnlyYouBadge />}
        >
          {focusSource.status === 'ready' && focusBuckets ? (
            focusSource.data.length === 0 ? (
              <p className="py-6 text-center text-sm text-[var(--lp-sheet-muted)]">
                No focus blocks logged in this range yet.
              </p>
            ) : (
              <StackedBarChart
                title="Focus hours"
                description="Focus hours stacked by goal."
                data={focusChartData}
                series={focusSeries}
                totalColumnLabel="Hours"
              />
            )
          ) : (
            <MetricState
              status={focusSource.status}
              title="Focus hours"
              description="Focus blocks aren’t tracked yet."
            />
          )}
        </MetricCard>

        <MetricCard
          title="Top-3 hit rate"
          subtitle="Weighted completion percentage of your daily Top-3 priorities."
          badge={<OnlyYouBadge />}
        >
          {top3Source.status === 'ready' && top3Buckets ? (
            totalTop3Planned === 0 ? (
              <p className="py-6 text-center text-sm text-[var(--lp-sheet-muted)]">
                No daily Top-3 priorities planned in this range yet.
              </p>
            ) : (
              <TrendChart
                title="Top-3 hit rate"
                description="Weighted percentage of planned daily Top-3 items completed."
                data={top3ChartData}
                domain={[0, 100]}
                reference={
                  overallHitRate !== null
                    ? {
                        value: overallHitRate,
                        label: `Overall ${formatPercent(overallHitRate)}`,
                        kind: 'baseline',
                      }
                    : undefined
                }
                formatValue={formatPercent}
                rawLabel="Hit rate (%)"
                valueColumnLabel="Hit rate"
              />
            )
          ) : (
            <MetricState
              status={top3Source.status}
              title="Top-3 hit rate"
              description="Daily Top-3 check-ins aren’t tracked yet."
            />
          )}
        </MetricCard>
      </div>
    </div>
  );
}
