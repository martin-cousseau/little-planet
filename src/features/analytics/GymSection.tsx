'use client';

import { useState } from 'react';
import { formatVolume, formatWeight } from '@/features/gym/format';
import {
  KpiCard,
  KpiStrip,
  MetricCard,
  MetricState,
  OnlyYouBadge,
} from './AnalyticsPrimitives';
import type { ChartDatum } from './chartLayout';
import { BarChart } from './charts/BarChart';
import { TrendChart } from './charts/TrendChart';
import type { BodyweightMetric, DataSource, Horizon, TimeBucket } from './contracts';
import {
  formatBucketLabel,
  formatBucketRangeLabel,
  formatCompactKg,
  formatDecimal,
  formatDuration,
  formatInteger,
  formatKg,
  formatShortDate,
} from './format';
import {
  aggregateBodyweight,
  DEFAULT_WEEKLY_GYM_REFERENCE,
  equivalentMonthlyReference,
  type LiftSeries,
} from './gym';
import { MUSCLE_GROUP_LABELS } from './muscleGroups';
import { getBodyweightSource } from './productivity';
import type { PersonalAnalyticsSelection } from './selectors';
import type { PersonalAnalyticsData, PersonalFeedKey } from './useAnalyticsData';

export interface GymSectionProps {
  selection: PersonalAnalyticsSelection;
  data: PersonalAnalyticsData;
  horizon: Horizon;
  isPreview: boolean;
  selectedExercise: string | null;
  onSelectExercise: (exerciseKey: string) => void;
  onRetryFeed: (feed: PersonalFeedKey) => void;
  /** Optional adapter override for tests or future weigh-in integration. */
  bodyweightSource?: DataSource<readonly BodyweightMetric[]>;
}

type FrequencyGranularity = 'week' | 'month';
type LiftDisplayMode = 'e1rm' | 'topSet';

function renderSourceState(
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
        description="Sign in to a configured account to inspect your training history."
      />
    );
  }
  if (source.status === 'loading' || source.status === 'idle') {
    return (
      <MetricState
        status="loading"
        title={`Loading ${title.toLowerCase()}…`}
        description="Loading your full authenticated workout history."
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
        description={source.message ?? 'Could not load gym data.'}
        onRetry={source.retryable ? onRetry : undefined}
      />
    );
  }
  return null;
}

function defaultFrequencyMode(horizon: Horizon, spanDays: number): FrequencyGranularity {
  if (horizon === '1Y') return 'month';
  if (horizon === 'ALL' && spanDays > 120) return 'month';
  return 'week';
}

function buildLiftChartData(
  series: LiftSeries,
  mode: LiftDisplayMode,
  buckets: readonly TimeBucket[],
  unit: 'day' | 'week' | 'month',
  showYear: boolean,
): ChartDatum[] {
  if (unit === 'day' || series.points.length <= 16) {
    return series.points.map((point) => {
      const value = mode === 'e1rm' ? point.e1rmKg : point.topWeightKg;
      const isPr = mode === 'e1rm' ? point.e1rmPr || point.weightPr : point.weightPr;
      return {
        key: point.workoutId,
        label: formatShortDate(point.day, showYear ? '' : point.day.slice(0, 4)),
        tableLabel: `${formatShortDate(point.day, '')} (${formatWeight(point.topWeightKg)} × ${point.topReps})`,
        value,
        displayValue:
          mode === 'e1rm'
            ? formatDecimal(point.e1rmKg, 1)
            : `${formatWeight(point.topWeightKg)}×${point.topReps}`,
        isPr,
        startDay: point.day,
      };
    });
  }

  // Long horizons: retain maximum lift per bucket while preserving any PR marker.
  const bucketed: ChartDatum[] = [];
  for (const bucket of buckets) {
    const inBucket = series.points.filter(
      (point) => point.day >= bucket.start && point.day < bucket.endExclusive,
    );
    if (inBucket.length === 0) {
      bucketed.push({
        key: bucket.key,
        label: formatBucketLabel(bucket, showYear),
        tableLabel: formatBucketRangeLabel(bucket),
        value: null,
        displayValue: '',
        startDay: bucket.start,
        endExclusiveDay: bucket.endExclusive,
      });
      continue;
    }

    let best = inBucket[0]!;
    let anyWeightPr = false;
    let anyE1rmPr = false;
    for (const point of inBucket) {
      if (point.weightPr) anyWeightPr = true;
      if (point.e1rmPr) anyE1rmPr = true;
      const challenger = mode === 'e1rm' ? point.e1rmKg : point.topWeightKg;
      const current = mode === 'e1rm' ? best.e1rmKg : best.topWeightKg;
      if (
        challenger > current ||
        (challenger === current && point.topReps > best.topReps)
      ) {
        best = point;
      }
    }

    const value = mode === 'e1rm' ? best.e1rmKg : best.topWeightKg;
    bucketed.push({
      key: bucket.key,
      label: formatBucketLabel(bucket, showYear),
      tableLabel: `${formatBucketRangeLabel(bucket)} (${formatWeight(best.topWeightKg)} × ${best.topReps})`,
      value,
      displayValue:
        mode === 'e1rm'
          ? formatDecimal(best.e1rmKg, 1)
          : `${formatWeight(best.topWeightKg)}×${best.topReps}`,
      isPr: mode === 'e1rm' ? anyE1rmPr || anyWeightPr : anyWeightPr,
      partial: bucket.partial,
      startDay: bucket.start,
      endExclusiveDay: bucket.endExclusive,
    });
  }

  return bucketed;
}

export function GymSection({
  selection,
  data,
  horizon,
  isPreview,
  selectedExercise,
  onSelectExercise,
  onRetryFeed,
  bodyweightSource = getBodyweightSource(),
}: GymSectionProps) {
  const { gym, buckets, window, unit } = selection;
  const spanDays = buckets.reduce((sum, b) => sum + b.days, 0);
  const defaultMode = defaultFrequencyMode(horizon, spanDays);

  const [freqOverride, setFreqOverride] = useState<FrequencyGranularity | null>(null);
  const [weeklyReference, setWeeklyReference] = useState(DEFAULT_WEEKLY_GYM_REFERENCE);
  const [liftMode, setLiftMode] = useState<LiftDisplayMode>('e1rm');

  const showYear = window.start.slice(0, 4) !== window.endExclusive.slice(0, 4);
  const workoutsReady = !isPreview && data.workouts.status === 'ready';
  const setsReady = !isPreview && data.sets.status === 'ready';

  const freqMode = horizon === '7D' ? 'week' : (freqOverride ?? defaultMode);
  const activeFreqBuckets =
    horizon === '7D'
      ? gym.buckets
      : freqMode === 'week'
        ? gym.weeklyBuckets
        : gym.monthlyBuckets;
  const activeFreqTimeBuckets =
    horizon === '7D'
      ? buckets
      : freqMode === 'week'
        ? gym.weeklyTimeBuckets
        : gym.monthlyTimeBuckets;

  const frequencyData: ChartDatum[] = activeFreqBuckets.map((entry, index) => {
    const bucket = activeFreqTimeBuckets[index];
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

  const frequencyReference =
    horizon === '7D'
      ? undefined
      : freqMode === 'week'
        ? {
            value: weeklyReference,
            label: `Ref ${weeklyReference}/wk`,
            kind: 'target' as const,
          }
        : {
            value: equivalentMonthlyReference(weeklyReference),
            label: `Ref ${formatDecimal(equivalentMonthlyReference(weeklyReference), 1)}/mo`,
            kind: 'target' as const,
          };

  const volumeData: ChartDatum[] = gym.buckets.map((entry, index) => {
    const bucket = buckets[index];
    return {
      key: entry.key,
      label: bucket ? formatBucketLabel(bucket, showYear) : entry.key,
      tableLabel: bucket ? formatBucketRangeLabel(bucket) : entry.key,
      value: entry.volumeKg,
      displayValue: entry.volumeKg > 0 ? formatCompactKg(entry.volumeKg) : '0',
      partial: bucket?.partial,
      startDay: bucket?.start,
      endExclusiveDay: bucket?.endExclusive,
    };
  });

  const activeLift =
    gym.lifts.find((series) => series.key === selectedExercise) ?? gym.lifts[0] ?? null;

  const liftChartData = activeLift
    ? buildLiftChartData(activeLift, liftMode, buckets, unit, showYear)
    : [];

  const muscleEntries = [...gym.muscleGroups.entries()];
  const maxMuscleSets = Math.max(1, ...muscleEntries.map(([, count]) => count));
  const maxSessionSets = Math.max(1, ...gym.sessionBreakdown.map((item) => item.completedSets));

  const bodyweightTrend =
    bodyweightSource.status === 'ready'
      ? aggregateBodyweight(bodyweightSource.data, window, buckets)
      : null;

  return (
    <div className="space-y-4">
      <KpiStrip label="Gym summary">
        <KpiCard
          label="Workouts"
          value={workoutsReady ? formatInteger(gym.totalSessions) : '—'}
          detail={
            workoutsReady
              ? `${formatDecimal(gym.sessionsPerWeek, 1)} / wk · ${formatDecimal(gym.sessionsPerMonth, 1)} / mo`
              : undefined
          }
          tone="sage"
        />
        <KpiCard
          label="Training time"
          value={workoutsReady ? formatDuration(gym.totalDurationSeconds) : '—'}
          detail={
            workoutsReady && gym.totalSessions > 0
              ? `${formatDuration(gym.totalDurationSeconds / gym.totalSessions)} avg`
              : undefined
          }
        />
        <KpiCard
          label="Completed sets"
          value={setsReady ? formatInteger(gym.completedSets) : '—'}
          detail={
            data.sets.status === 'loading'
              ? 'Loading sets…'
              : setsReady
                ? `${formatInteger(gym.sessionBreakdown.length)} session types`
                : undefined
          }
        />
        <KpiCard
          label="External load"
          value={workoutsReady ? formatVolume(gym.totalVolumeKg) : '—'}
          detail={
            workoutsReady && gym.totalSessions > 0
              ? `${formatVolume(gym.totalVolumeKg / gym.totalSessions)} / session`
              : undefined
          }
          tone="amber"
        />
      </KpiStrip>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <MetricCard
          title="Workout frequency"
          subtitle={
            horizon === '7D'
              ? `Daily activity · ${formatInteger(gym.totalSessions)} of ${weeklyReference} weekly reference sessions`
              : `Reference pace: ${weeklyReference} sessions/week (session-only display reference).`
          }
          badge={<OnlyYouBadge />}
          action={
            <div className="flex flex-wrap items-center gap-1.5">
              {horizon !== '7D' && (
                <div role="group" aria-label="Frequency grouping" className="flex flex-wrap gap-1">
                  {(['week', 'month'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      aria-pressed={freqMode === mode}
                      onClick={() => setFreqOverride(mode)}
                      className="lp-analytics-chip min-h-11 px-3 text-xs font-semibold capitalize sm:min-h-9 sm:px-2.5"
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              )}
              <div
                role="group"
                aria-label="Weekly reference sessions"
                className="flex items-center gap-1 rounded-full border border-[var(--lp-sheet-border)] bg-[var(--lp-sheet-card)] px-0.5 text-xs sm:px-1.5 sm:py-0.5"
              >
                <button
                  type="button"
                  aria-label="Decrease weekly reference"
                  disabled={weeklyReference <= 1}
                  onClick={() => setWeeklyReference((v) => Math.max(1, v - 1))}
                  className="flex h-11 w-11 items-center justify-center rounded-full font-bold disabled:opacity-35 sm:h-8 sm:w-8"
                >
                  −
                </button>
                <span className="lp-tabular px-1 font-mono font-semibold">
                  {weeklyReference}/wk
                </span>
                <button
                  type="button"
                  aria-label="Increase weekly reference"
                  disabled={weeklyReference >= 7}
                  onClick={() => setWeeklyReference((v) => Math.min(7, v + 1))}
                  className="flex h-11 w-11 items-center justify-center rounded-full font-bold disabled:opacity-35 sm:h-8 sm:w-8"
                >
                  +
                </button>
              </div>
            </div>
          }
        >
          {renderSourceState(data.workouts, 'Workout frequency', isPreview, () =>
            onRetryFeed('workouts'),
          ) ??
            (gym.totalSessions === 0 ? (
              <p className="py-6 text-center text-sm text-[var(--lp-sheet-muted)]">
                Finish a workout in Gym to start your training history.
              </p>
            ) : (
              <BarChart
                title="Workout frequency"
                description="Completed workouts per period with reference pace."
                data={frequencyData}
                gaps={gym.gaps}
                reference={frequencyReference}
                formatValue={(value) => formatDecimal(value, 1)}
                rawLabel="Sessions"
                rollingLabel={freqMode === 'month' ? '28-day pace' : '4-week avg'}
                valueColumnLabel="Sessions"
                gapNoun="logged session"
              />
            ))}
        </MetricCard>

        <MetricCard
          title="Lift progression & PRs"
          subtitle="Epley estimated 1RM and heaviest top set from full training history."
          badge={<OnlyYouBadge />}
          action={
            setsReady && gym.lifts.length > 0 ? (
              <div role="group" aria-label="Lift metric mode" className="flex flex-wrap gap-1">
                <button
                  type="button"
                  aria-pressed={liftMode === 'e1rm'}
                  onClick={() => setLiftMode('e1rm')}
                  className="lp-analytics-chip min-h-11 px-3 text-xs font-semibold sm:min-h-9 sm:px-2.5"
                >
                  e1RM
                </button>
                <button
                  type="button"
                  aria-pressed={liftMode === 'topSet'}
                  onClick={() => setLiftMode('topSet')}
                  className="lp-analytics-chip min-h-11 px-3 text-xs font-semibold sm:min-h-9 sm:px-2.5"
                >
                  Top set
                </button>
              </div>
            ) : undefined
          }
        >
          {renderSourceState(data.workouts, 'Lift progression', isPreview, () =>
            onRetryFeed('workouts'),
          ) ??
            renderSourceState(data.sets, 'Exercise sets', isPreview, () => onRetryFeed('sets')) ??
            (gym.totalSessions === 0 ? (
              <p className="py-6 text-center text-sm text-[var(--lp-sheet-muted)]">
                Finish a workout in Gym to start your training history.
              </p>
            ) : gym.lifts.length === 0 || !activeLift ? (
              <p className="py-6 text-center text-sm text-[var(--lp-sheet-muted)]">
                No weighted sets logged in this range. Bodyweight or zero-load sets are counted in
                your set totals above.
              </p>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex min-w-0 flex-[1_1_14rem] items-center gap-2 text-xs">
                    <span className="shrink-0 font-semibold text-[var(--lp-sheet-muted)]">
                      Exercise
                    </span>
                    <select
                      aria-label="Select exercise"
                      value={activeLift.key}
                      onChange={(event) => onSelectExercise(event.target.value)}
                      className="min-h-11 min-w-0 flex-1 rounded-xl border border-[var(--lp-sheet-border)] bg-[var(--lp-sheet-card)] px-3 text-sm font-semibold text-[var(--lp-sheet-ink)]"
                    >
                      {gym.lifts.map((series) => (
                        <option key={series.key} value={series.key}>
                          {series.label} ({series.points.length})
                        </option>
                      ))}
                    </select>
                  </label>
                  <span className="lp-tabular max-w-full shrink-0 rounded-full border border-[var(--lp-sheet-border)] bg-[var(--lp-sheet-card)] px-2.5 py-1 text-xs font-semibold text-[var(--lp-sheet-ink)]">
                    Best{' '}
                    {liftMode === 'e1rm' && activeLift.bestE1rmKg !== null
                      ? formatKg(activeLift.bestE1rmKg)
                      : activeLift.bestWeightKg !== null
                        ? formatKg(activeLift.bestWeightKg)
                        : '—'}
                    {activeLift.prCount > 0 ? ` · ${activeLift.prCount} PR` : ''}
                  </span>
                </div>

                <TrendChart
                  title={`${activeLift.label} progression`}
                  description={`${liftMode === 'e1rm' ? 'Estimated 1RM' : 'Heaviest top set'} for ${activeLift.label}.`}
                  data={liftChartData}
                  formatValue={(value) => formatKg(value)}
                  rawLabel={liftMode === 'e1rm' ? 'Est. 1RM (kg)' : 'Top weight (kg)'}
                  valueColumnLabel={liftMode === 'e1rm' ? 'Est. 1RM' : 'Top set'}
                  singlePointHint="Baseline session established. Future sessions beating this lift will be marked as PRs."
                />

                {unit !== 'day' && activeLift.points.length > 0 && (
                  <details className="rounded-2xl border border-[var(--lp-sheet-border)] bg-[var(--lp-sheet-card)]/50 px-3 py-2 text-xs">
                    <summary className="cursor-pointer select-none py-1 font-semibold text-[var(--lp-sheet-ink)]">
                      Per-workout lift log ({activeLift.points.length})
                    </summary>
                    <ul className="mt-2 max-h-48 space-y-1.5 overflow-y-auto">
                      {activeLift.points.map((point) => (
                        <li
                          key={point.workoutId}
                          className="lp-tabular flex items-center justify-between gap-2 rounded-xl border border-[var(--lp-sheet-border)] bg-[var(--lp-sheet-raised)] px-2.5 py-1.5"
                        >
                          <span className="text-[var(--lp-sheet-muted)]">
                            {formatShortDate(point.day, '')}
                          </span>
                          <span className="font-mono font-semibold text-[var(--lp-sheet-ink)]">
                            {formatWeight(point.topWeightKg)} × {point.topReps} · e1RM{' '}
                            {formatKg(point.e1rmKg)}
                            {point.weightPr || point.e1rmPr ? ' · PR' : ''}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            ))}
        </MetricCard>

        <MetricCard
          title="Training volume"
          subtitle="Total external-load volume (kg) per period."
          badge={<OnlyYouBadge />}
        >
          {renderSourceState(data.workouts, 'Training volume', isPreview, () =>
            onRetryFeed('workouts'),
          ) ??
            (gym.totalSessions === 0 ? (
              <p className="py-6 text-center text-sm text-[var(--lp-sheet-muted)]">
                Finish a workout in Gym to start your training history.
              </p>
            ) : (
              <BarChart
                title="Training volume"
                description="External load volume in kilograms per period."
                data={volumeData}
                formatValue={(value) => formatVolume(value)}
                rawLabel="Volume (kg)"
                valueColumnLabel="Volume"
              />
            ))}
        </MetricCard>

        <MetricCard
          title="Bodyweight"
          subtitle="Daily bodyweight measurements with 7-day rolling average."
          badge={<OnlyYouBadge />}
        >
          {bodyweightSource.status === 'ready' && bodyweightTrend ? (
            <TrendChart
              title="Bodyweight"
              description="Daily bodyweight measurements in kilograms."
              data={bodyweightTrend.display.map((point, index) => {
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
              })}
              gaps={bodyweightTrend.gaps}
              reference={
                bodyweightTrend.baseline !== null
                  ? {
                      value: bodyweightTrend.baseline,
                      label: `Baseline ${formatKg(bodyweightTrend.baseline)} (n=${bodyweightTrend.observedDays})`,
                      kind: 'baseline',
                    }
                  : undefined
              }
              formatValue={formatKg}
              rawLabel="Bodyweight (kg)"
              valueColumnLabel="Weight (kg)"
              gapNoun="weigh-in"
            />
          ) : (
            <MetricState
              status="not-tracked"
              title="Bodyweight"
              description="Bodyweight measurements aren’t tracked yet. Your trend will appear here once logging is available."
            />
          )}
        </MetricCard>

        <MetricCard
          title="Program sessions"
          subtitle="Exact completed sets and volume grouped by historical program session."
          badge={<OnlyYouBadge />}
        >
          {renderSourceState(data.workouts, 'Program sessions', isPreview, () =>
            onRetryFeed('workouts'),
          ) ??
            renderSourceState(data.sets, 'Session sets', isPreview, () => onRetryFeed('sets')) ??
            (gym.sessionBreakdown.length === 0 ? (
              <p className="py-6 text-center text-sm text-[var(--lp-sheet-muted)]">
                No completed sessions recorded in this range.
              </p>
            ) : (
              <ul className="space-y-2.5" aria-label="Completed sets by program session">
                {gym.sessionBreakdown.map((item) => {
                  const pct = Math.max(8, Math.round((item.completedSets / maxSessionSets) * 100));
                  return (
                    <li key={item.key} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="truncate font-semibold text-[var(--lp-sheet-ink)]">
                          {item.label}
                        </span>
                        <span className="lp-tabular shrink-0 font-mono text-[var(--lp-sheet-muted)]">
                          {formatInteger(item.completedSets)} sets · {formatVolume(item.volumeKg)}
                        </span>
                      </div>
                      <div className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--lp-sheet-card)]">
                        <div
                          className="h-full rounded-full bg-[var(--lp-accent-sage)]"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            ))}
        </MetricCard>

        <MetricCard
          title="Estimated primary muscle groups"
          subtitle="Compound exercises are counted once under their primary group. Custom exercises appear as Unclassified."
          badge={<OnlyYouBadge />}
        >
          {renderSourceState(data.workouts, 'Muscle groups', isPreview, () =>
            onRetryFeed('workouts'),
          ) ??
            renderSourceState(data.sets, 'Exercise sets', isPreview, () => onRetryFeed('sets')) ??
            (muscleEntries.length === 0 ? (
              <p className="py-6 text-center text-sm text-[var(--lp-sheet-muted)]">
                No completed sets recorded in this range.
              </p>
            ) : (
              <ul className="space-y-2.5" aria-label="Estimated primary muscle groups">
                {muscleEntries.map(([group, count]) => {
                  const pct = Math.max(8, Math.round((count / maxMuscleSets) * 100));
                  return (
                    <li key={group} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-[var(--lp-sheet-ink)]">
                          {MUSCLE_GROUP_LABELS[group]}
                        </span>
                        <span className="lp-tabular font-mono text-[var(--lp-sheet-muted)]">
                          {formatInteger(count)} {count === 1 ? 'set' : 'sets'}
                        </span>
                      </div>
                      <div className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--lp-sheet-card)]">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${pct}%`,
                            backgroundColor:
                              group === 'unclassified'
                                ? 'var(--lp-sheet-muted)'
                                : 'var(--lp-accent-honey)',
                          }}
                        />
                      </div>
                    </li>
                  );
                })}
              </ul>
            ))}
        </MetricCard>
      </div>
    </div>
  );
}
