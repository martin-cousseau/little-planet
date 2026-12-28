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
  Horizon,
  Top3Metric,
} from './contracts';
import {
  formatBucketLabel,
  formatBucketRangeLabel,
  formatDecimal,
  formatHours,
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
} from './productivity';

export interface FocusSectionProps {
  window: CalendarWindow;
  horizon: Horizon;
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
  focusSource = getFocusSource(),
  top3Source = getTop3Source(),
}: FocusSectionProps) {
  const showYear = window.start.slice(0, 4) !== window.endExclusive.slice(0, 4);
  const bucketUnit = horizon === '1Y' || horizon === 'ALL' ? 'month' : 'week';
  const buckets = buildBuckets(window, bucketUnit);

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
