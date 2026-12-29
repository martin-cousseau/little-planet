'use client';

import { useState } from 'react';
import {
  KpiCard,
  KpiStrip,
  MetricCard,
  MetricState,
  OnlyYouBadge,
} from './AnalyticsPrimitives';
import type { ChartDatum, StackedBarDatum } from './chartLayout';
import { ActivityHeatmap } from './charts/ActivityHeatmap';
import { BarChart } from './charts/BarChart';
import { StackedBarChart } from './charts/StackedBarChart';
import { TrendChart } from './charts/TrendChart';
import { moodLabelForScore } from './checkins';
import type { DataSource, DayKey } from './contracts';
import {
  formatBucketLabel,
  formatBucketRangeLabel,
  formatDecimal,
  formatHours,
  formatInteger,
} from './format';
import { DEFAULT_WEEKLY_GYM_REFERENCE, equivalentMonthlyReference } from './gym';
import type { PersonalAnalyticsSelection } from './selectors';
import type { PersonalAnalyticsData, PersonalFeedKey } from './useAnalyticsData';

type ActivityMode = 'checkins' | 'journal' | 'gym';

export interface OverviewSectionProps {
  selection: PersonalAnalyticsSelection;
  data: PersonalAnalyticsData;
  isPreview: boolean;
  onRetryFeed: (feed: PersonalFeedKey) => void;
}

function sourceGuard(
  source: DataSource<unknown>,
  title: string,
  isPreview: boolean,
  onRetry: () => void,
) {
  if (isPreview) {
    return (
      <MetricState
        status="idle"
        title={title}
        description="Sign in to a configured account to view your personal history."
      />
    );
  }
  if (source.status === 'loading' || source.status === 'idle') {
    return (
      <MetricState
        status="loading"
        title={`Loading ${title.toLowerCase()}…`}
        description="Fetching your verified records."
      />
    );
  }
  if (source.status === 'revoked') {
    return (
      <MetricState
        status="revoked"
        title={title}
        description="Your session or space access is no longer active."
      />
    );
  }
  if (source.status === 'error') {
    return (
      <MetricState
        status="error"
        title={title}
        description={source.message ?? 'Could not load this section.'}
        onRetry={source.retryable ? onRetry : undefined}
      />
    );
  }
  return null;
}

export function OverviewSection({
  selection,
  data,
  isPreview,
  onRetryFeed,
}: OverviewSectionProps) {
  const [activityMode, setActivityMode] = useState<ActivityMode>('checkins');

  const { buckets, checkins, journal, gym, window, checkinActivityByDay, unit } = selection;
  const showYear = window.start.slice(0, 4) !== window.endExclusive.slice(0, 4);

  const checkinsReady = !isPreview && data.checkins.status === 'ready';
  const journalReady = !isPreview && data.journal.status === 'ready';
  const workoutsReady = !isPreview && data.workouts.status === 'ready';

  const moodChartData: ChartDatum[] = checkins.mood.display.map((point, index) => {
    const bucket = buckets[index];
    return {
      key: point.day,
      label: bucket ? formatBucketLabel(bucket, showYear) : point.day,
      tableLabel: bucket ? formatBucketRangeLabel(bucket) : point.day,
      value: point.value,
      displayValue: point.value !== null ? formatDecimal(point.value, 1) : '',
      rolling: point.rolling,
      startDay: bucket?.start ?? point.day,
      endExclusiveDay: bucket?.endExclusive,
    };
  });

  const journalChartData: StackedBarDatum[] = journal.buckets.map((entry, index) => {
    const bucket = buckets[index];
    return {
      key: entry.key,
      label: bucket ? formatBucketLabel(bucket, showYear) : entry.key,
      tableLabel: bucket ? formatBucketRangeLabel(bucket) : entry.key,
      total: entry.entries,
      displayTotal: formatInteger(entry.entries),
      partial: bucket?.partial,
      startDay: bucket?.start,
      endExclusiveDay: bucket?.endExclusive,
      segments: [
        {
          id: 'private',
          label: 'Private',
          value: entry.private,
          displayValue: formatInteger(entry.private),
          color: 'var(--lp-accent-sage)',
        },
        {
          id: 'shared',
          label: 'Shared',
          value: entry.shared,
          displayValue: formatInteger(entry.shared),
          color: 'var(--lp-accent-honey)',
        },
      ],
    };
  });

  const gymChartData: ChartDatum[] = gym.buckets.map((entry, index) => {
    const bucket = buckets[index];
    return {
      key: entry.key,
      label: bucket ? formatBucketLabel(bucket, showYear) : entry.key,
      tableLabel: bucket ? formatBucketRangeLabel(bucket) : entry.key,
      value: entry.sessions,
      displayValue: formatInteger(entry.sessions),
      rolling: entry.rollingSessions,
      partial: bucket?.partial,
      startDay: bucket?.start,
      endExclusiveDay: bucket?.endExclusive,
    };
  });

  const gymReference =
    unit === 'week'
      ? {
          value: DEFAULT_WEEKLY_GYM_REFERENCE,
          label: `Ref ${DEFAULT_WEEKLY_GYM_REFERENCE}/wk`,
          kind: 'target' as const,
        }
      : unit === 'month'
        ? {
            value: equivalentMonthlyReference(DEFAULT_WEEKLY_GYM_REFERENCE),
            label: `Ref ${formatDecimal(equivalentMonthlyReference(DEFAULT_WEEKLY_GYM_REFERENCE), 1)}/mo`,
            kind: 'target' as const,
          }
        : undefined;

  const activeMap: ReadonlyMap<DayKey, number> =
    activityMode === 'checkins'
      ? checkinActivityByDay
      : activityMode === 'journal'
        ? journal.activityByDay
        : gym.activityByDay;

  const activeActivitySource =
    activityMode === 'checkins'
      ? data.checkins
      : activityMode === 'journal'
        ? data.journal
        : data.workouts;

  const activityUnit =
    activityMode === 'checkins'
      ? { singular: 'check-in', plural: 'check-ins' }
      : activityMode === 'journal'
        ? { singular: 'entry', plural: 'entries' }
        : { singular: 'workout', plural: 'workouts' };

  return (
    <div className="space-y-4">
      <KpiStrip label="Overview summary">
        <KpiCard
          label="Check-in days"
          value={checkinsReady ? formatInteger(checkins.checkinDays) : '—'}
          detail={
            checkinsReady && checkins.mood.baseline !== null
              ? `Avg mood ${formatDecimal(checkins.mood.baseline, 1)} (${moodLabelForScore(checkins.mood.baseline)})`
              : checkinsReady
                ? 'Mood scale 1–6'
                : undefined
          }
          tone="sage"
        />
        <KpiCard
          label="Entries"
          value={journalReady ? formatInteger(journal.totalEntries) : '—'}
          detail={
            journalReady
              ? `${formatInteger(journal.streaks.current)}d current streak`
              : undefined
          }
        />
        <KpiCard
          label="Workouts"
          value={workoutsReady ? formatInteger(gym.totalSessions) : '—'}
          detail={
            workoutsReady
              ? `${formatDecimal(gym.sessionsPerWeek, 1)} / wk`
              : undefined
          }
          tone="amber"
        />
        <KpiCard
          label="Avg. sleep"
          value={
            checkinsReady && checkins.sleep.baseline !== null
              ? formatHours(checkins.sleep.baseline)
              : checkinsReady && checkins.sleep.latest !== null
                ? formatHours(checkins.sleep.latest)
                : '—'
          }
          detail={
            checkinsReady
              ? `${formatInteger(checkins.sleep.observedDays)} tracked nights`
              : undefined
          }
        />
      </KpiStrip>

      <MetricCard
        title="Activity"
        subtitle="Monday-first calendar counts across your selected horizon."
        badge={<OnlyYouBadge />}
        action={
          <div role="group" aria-label="Activity calendar source" className="flex flex-wrap gap-1.5">
            {(
              [
                ['checkins', 'Check-ins'],
                ['journal', 'Journal'],
                ['gym', 'Gym'],
              ] as const
            ).map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                aria-pressed={activityMode === mode}
                onClick={() => setActivityMode(mode)}
                className="lp-analytics-chip min-h-11 px-3 text-xs font-semibold sm:min-h-9 sm:px-2.5"
              >
                {label}
              </button>
            ))}
          </div>
        }
      >
        {sourceGuard(activeActivitySource, 'Activity', isPreview, () =>
          onRetryFeed(activityMode === 'gym' ? 'workouts' : activityMode),
        ) ?? (
          <ActivityHeatmap
            title={`Overview ${activityMode} calendar`}
            window={window}
            activityByDay={activeMap}
            unitLabel={activityUnit.singular}
            unitPlural={activityUnit.plural}
          />
        )}
      </MetricCard>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <MetricCard
          title="Mood"
          subtitle="Ordinal mood scale (1 Stressed – 6 Radiant) with 7-day rolling average."
          badge={<OnlyYouBadge />}
        >
          {sourceGuard(data.checkins, 'Mood trend', isPreview, () => onRetryFeed('checkins')) ?? (
            <TrendChart
              title="Mood trend"
              description="Ordinal mood score from daily check-ins."
              data={moodChartData}
              gaps={checkins.mood.gaps}
              domain={[1, 6]}
              reference={
                checkins.mood.baseline !== null
                  ? {
                      value: checkins.mood.baseline,
                      label: `Baseline ${formatDecimal(checkins.mood.baseline, 1)} (n=${checkins.mood.observedDays})`,
                      kind: 'baseline',
                    }
                  : undefined
              }
              formatValue={(value) => formatDecimal(value, 1)}
              emptyMessage="Your check-in trends will appear after your first check-in."
              rawLabel={unit === 'day' ? 'Daily mood' : 'Period mean'}
              valueColumnLabel="Mood"
              gapNoun="check-in"
            />
          )}
        </MetricCard>

        <MetricCard
          title="Journal cadence"
          subtitle="Private and explicitly shared entries in your journal."
          badge={<OnlyYouBadge />}
        >
          {sourceGuard(data.journal, 'Journal cadence', isPreview, () =>
            onRetryFeed('journal'),
          ) ?? (
            journal.totalEntries === 0 ? (
              <p className="py-6 text-center text-sm text-[var(--lp-sheet-muted)]">
                Your journal activity will appear here after your first entry.
              </p>
            ) : (
              <StackedBarChart
                title="Journal cadence"
                description="Private and shared journal entries per period."
                data={journalChartData}
                series={[
                  { id: 'private', label: 'Private', color: 'var(--lp-accent-sage)' },
                  { id: 'shared', label: 'Shared', color: 'var(--lp-accent-honey)' },
                ]}
                gaps={journal.gaps}
                gapNoun="journal entry"
                totalColumnLabel="Entries"
              />
            )
          )}
        </MetricCard>

        <MetricCard
          title="Gym frequency"
          subtitle="Completed tracker workouts by local finish date."
          badge={<OnlyYouBadge />}
          className="lg:col-span-2"
        >
          {sourceGuard(data.workouts, 'Gym frequency', isPreview, () =>
            onRetryFeed('workouts'),
          ) ?? (
            gym.totalSessions === 0 ? (
              <p className="py-6 text-center text-sm text-[var(--lp-sheet-muted)]">
                Finish a workout in Gym to start your training history.
              </p>
            ) : (
              <BarChart
                title="Gym frequency"
                description="Completed workouts across the selected horizon."
                data={gymChartData}
                gaps={gym.gaps}
                reference={gymReference}
                formatValue={(value) => formatDecimal(value, 1)}
                rawLabel="Workouts"
                rollingLabel={unit === 'month' ? '28-day pace' : '4-week avg'}
                valueColumnLabel="Workouts"
                gapNoun="logged session"
              />
            )
          )}
        </MetricCard>
      </div>
    </div>
  );
}
