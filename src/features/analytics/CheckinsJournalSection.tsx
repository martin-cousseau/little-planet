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
import { MOOD_LEVELS, moodLabelForScore, type MeasurementTrend } from './checkins';
import type { DataSource } from './contracts';
import {
  formatBucketLabel,
  formatBucketRangeLabel,
  formatDecimal,
  formatHours,
  formatInteger,
  formatShortDate,
} from './format';
import type { PersonalAnalyticsSelection } from './selectors';
import type { PersonalAnalyticsData, PersonalFeedKey } from './useAnalyticsData';

export interface CheckinsJournalSectionProps {
  selection: PersonalAnalyticsSelection;
  data: PersonalAnalyticsData;
  isPreview: boolean;
  onRetryFeed: (feed: PersonalFeedKey) => void;
}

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
        description="Sign in to a configured account to inspect your personal check-ins and journal."
      />
    );
  }
  if (source.status === 'loading' || source.status === 'idle') {
    return (
      <MetricState
        status="loading"
        title={`Loading ${title.toLowerCase()}…`}
        description="Fetching verified owner-only records."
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
        description={source.message ?? 'Could not load this data.'}
        onRetry={source.retryable ? onRetry : undefined}
      />
    );
  }
  return null;
}

function DailyDetailDisclosure({
  label,
  trend,
  formatValue,
}: {
  label: string;
  trend: MeasurementTrend;
  formatValue: (value: number) => string;
}) {
  const observed = trend.daily.filter((point) => point.value !== null);
  if (observed.length === 0) return null;

  return (
    <details className="mt-2.5 rounded-2xl border border-[var(--lp-sheet-border)] bg-[var(--lp-sheet-card)]/50 px-3 py-2 text-xs">
      <summary className="cursor-pointer select-none py-1 font-semibold text-[var(--lp-sheet-ink)]">
        Daily detail ({observed.length} days)
      </summary>
      <ul className="mt-2 grid max-h-48 grid-cols-2 gap-1.5 overflow-y-auto sm:grid-cols-3">
        {observed.map((point) => (
          <li
            key={point.day}
            className="lp-tabular flex items-center justify-between rounded-xl border border-[var(--lp-sheet-border)] bg-[var(--lp-sheet-raised)] px-2.5 py-1.5"
          >
            <span className="text-[var(--lp-sheet-muted)]">{formatShortDate(point.day)}</span>
            <span className="font-mono font-semibold text-[var(--lp-sheet-ink)]">
              {formatValue(point.value!)}
            </span>
          </li>
        ))}
      </ul>
      <span className="sr-only">{label} daily measurements</span>
    </details>
  );
}

export function CheckinsJournalSection({
  selection,
  data,
  isPreview,
  onRetryFeed,
}: CheckinsJournalSectionProps) {
  const [showAllTags, setShowAllTags] = useState(false);

  const { buckets, checkins, journal, window, unit } = selection;
  const showYear = window.start.slice(0, 4) !== window.endExclusive.slice(0, 4);
  const isAggregated = unit !== 'day';

  const toTrendData = (
    trend: MeasurementTrend,
    formatter: (value: number) => string,
  ): ChartDatum[] =>
    trend.display.map((point, index) => {
      const bucket = buckets[index];
      return {
        key: point.day,
        label: bucket ? formatBucketLabel(bucket, showYear) : point.day,
        tableLabel: bucket ? formatBucketRangeLabel(bucket) : point.day,
        value: point.value,
        displayValue: point.value !== null ? formatter(point.value) : '',
        rolling: point.rolling,
        startDay: bucket?.start ?? point.day,
        endExclusiveDay: bucket?.endExclusive,
      };
    });

  const moodData = toTrendData(checkins.mood, (v) => formatDecimal(v, 1));
  const energyData = toTrendData(checkins.energy, (v) => formatDecimal(v, 1));
  const sleepData = toTrendData(checkins.sleep, (v) => formatDecimal(v, 1));

  const journalCadenceData: StackedBarDatum[] = journal.buckets.map((entry, index) => {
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

  const wordsBarData: ChartDatum[] = journal.buckets.map((entry, index) => {
    const bucket = buckets[index];
    const words = entry.words ?? 0;
    return {
      key: entry.key,
      label: bucket ? formatBucketLabel(bucket, showYear) : entry.key,
      tableLabel: bucket ? formatBucketRangeLabel(bucket) : entry.key,
      value: entry.words,
      displayValue: entry.words !== null ? formatInteger(words) : '—',
      partial: bucket?.partial,
      startDay: bucket?.start,
      endExclusiveDay: bucket?.endExclusive,
    };
  });

  const visibleTags = showAllTags ? journal.tags : journal.tags.slice(0, 5);
  const maxTagCount = journal.tags[0]?.entries ?? 1;
  const journalReady = !isPreview && data.journal.status === 'ready';

  return (
    <div className="space-y-5">
      {/* Check-in trends */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <MetricCard
          title="Mood"
          subtitle="Ordinal mood scale (1–6) from your daily check-ins."
          badge={<OnlyYouBadge />}
        >
          {renderSourceState(data.checkins, 'Mood', isPreview, () => onRetryFeed('checkins')) ?? (
            <>
              <ul
                aria-label="Mood ordinal scale legend"
                className="mb-3 flex flex-wrap gap-1.5 text-[11px] text-[var(--lp-sheet-muted)]"
              >
                {MOOD_LEVELS.map((level) => (
                  <li
                    key={level.id}
                    className="lp-tabular rounded-full border border-[var(--lp-sheet-border)] bg-[var(--lp-sheet-card)] px-2 py-0.5"
                  >
                    <span className="font-mono font-semibold text-[var(--lp-sheet-ink)]">
                      {level.score}
                    </span>{' '}
                    {level.label}
                  </li>
                ))}
              </ul>
              <TrendChart
                title="Mood"
                description="Ordinal mood score from 1 (Stressed) to 6 (Radiant)."
                data={moodData}
                gaps={checkins.mood.gaps}
                domain={[1, 6]}
                reference={
                  checkins.mood.baseline !== null
                    ? {
                        value: checkins.mood.baseline,
                        label: `Baseline ${formatDecimal(checkins.mood.baseline, 1)} · ${moodLabelForScore(checkins.mood.baseline)} (n=${checkins.mood.observedDays})`,
                        kind: 'baseline',
                      }
                    : undefined
                }
                formatValue={(value) => formatDecimal(value, 1)}
                emptyMessage="Your check-in trends will appear after your first check-in."
                rawLabel={isAggregated ? 'Period mean' : 'Daily mood'}
                valueColumnLabel="Mood (1–6)"
                gapNoun="check-in"
              />
              {isAggregated && (
                <DailyDetailDisclosure
                  label="Mood"
                  trend={checkins.mood}
                  formatValue={(v) => `${formatDecimal(v, 1)} (${moodLabelForScore(v)})`}
                />
              )}
            </>
          )}
        </MetricCard>

        <MetricCard
          title="Energy"
          subtitle="Daily energy score on a 1–5 scale."
          badge={<OnlyYouBadge />}
        >
          {renderSourceState(data.checkins, 'Energy', isPreview, () => onRetryFeed('checkins')) ?? (
            <>
              <TrendChart
                title="Energy"
                description="Energy rating from 1 to 5 across daily check-ins."
                data={energyData}
                gaps={checkins.energy.gaps}
                domain={[1, 5]}
                reference={
                  checkins.energy.baseline !== null
                    ? {
                        value: checkins.energy.baseline,
                        label: `Baseline ${formatDecimal(checkins.energy.baseline, 1)} (n=${checkins.energy.observedDays})`,
                        kind: 'baseline',
                      }
                    : undefined
                }
                formatValue={(value) => formatDecimal(value, 1)}
                emptyMessage="Your check-in trends will appear after your first check-in."
                rawLabel={isAggregated ? 'Period mean' : 'Daily energy'}
                valueColumnLabel="Energy (1–5)"
                gapNoun="check-in"
              />
              {isAggregated && (
                <DailyDetailDisclosure
                  label="Energy"
                  trend={checkins.energy}
                  formatValue={(v) => `${formatDecimal(v, 1)} / 5`}
                />
              )}
            </>
          )}
        </MetricCard>

        <MetricCard
          title="Sleep"
          subtitle={
            !isPreview && data.checkins.status === 'ready'
              ? `${formatInteger(checkins.sleep.observedDays)} tracked nights in range. Unlogged nights remain blank.`
              : 'Hours of sleep recorded in daily check-ins.'
          }
          badge={<OnlyYouBadge />}
          className="lg:col-span-2"
        >
          {renderSourceState(data.checkins, 'Sleep', isPreview, () => onRetryFeed('checkins')) ?? (
            <>
              <TrendChart
                title="Sleep"
                description="Sleep duration in hours from daily check-ins."
                data={sleepData}
                gaps={checkins.sleep.gaps}
                reference={
                  checkins.sleep.baseline !== null
                    ? {
                        value: checkins.sleep.baseline,
                        label: `Baseline ${formatHours(checkins.sleep.baseline)} (n=${checkins.sleep.observedDays})`,
                        kind: 'baseline',
                      }
                    : undefined
                }
                formatValue={(value) => formatHours(value)}
                emptyMessage="Your check-in trends will appear after your first check-in."
                rawLabel={isAggregated ? 'Period mean (h)' : 'Sleep (h)'}
                valueColumnLabel="Sleep (h)"
                gapNoun="sleep log"
              />
              {isAggregated && (
                <DailyDetailDisclosure
                  label="Sleep"
                  trend={checkins.sleep}
                  formatValue={formatHours}
                />
              )}
            </>
          )}
        </MetricCard>
      </div>

      {/* Owner-only Journal analytics */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <h2 className="text-[18px] font-semibold tracking-[-0.015em] text-[var(--lp-sheet-ink)]">
            Journal
          </h2>
          <OnlyYouBadge />
        </div>

        <KpiStrip label="Journal summary">
          <KpiCard
            label="Entries"
            value={journalReady ? formatInteger(journal.totalEntries) : '—'}
            detail={
              journalReady
                ? `${formatInteger(journal.privateEntries)} private · ${formatInteger(journal.sharedEntries)} shared`
                : undefined
            }
            tone="sage"
          />
          <KpiCard
            label="Current streak"
            value={journalReady ? `${formatInteger(journal.streaks.current)}d` : '—'}
            detail={journalReady ? 'Across full journal history' : undefined}
          />
          <KpiCard
            label="Best streak in range"
            value={journalReady ? `${formatInteger(journal.streaks.longest)}d` : '—'}
            detail={
              journalReady ? `${formatInteger(journal.streaks.activeDays)} active days` : undefined
            }
          />
          <KpiCard
            label="Total words"
            value={
              journalReady && journal.totalWords !== null
                ? formatInteger(journal.totalWords)
                : '—'
            }
            detail={
              journalReady && journal.averageWords !== null
                ? `${formatInteger(journal.averageWords)} avg / entry`
                : data.wordCountStatus === 'loading'
                  ? 'Counting words…'
                  : undefined
            }
            tone="amber"
          />
        </KpiStrip>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <MetricCard
            title="Journal cadence"
            subtitle="Entries per period split by private and shared."
            badge={<OnlyYouBadge />}
          >
            {renderSourceState(data.journal, 'Journal cadence', isPreview, () =>
              onRetryFeed('journal'),
            ) ?? (
              journal.totalEntries === 0 ? (
                <p className="py-6 text-center text-sm text-[var(--lp-sheet-muted)]">
                  Your journal activity will appear here after your first entry.
                </p>
              ) : (
                <StackedBarChart
                  title="Journal cadence"
                  description="Count of private and shared journal entries per period."
                  data={journalCadenceData}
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
            title="Journal activity"
            subtitle="Occupied journaling days in your selected range."
            badge={<OnlyYouBadge />}
          >
            {renderSourceState(data.journal, 'Journal activity', isPreview, () =>
              onRetryFeed('journal'),
            ) ?? (
              <ActivityHeatmap
                title="Journal activity heatmap"
                window={window}
                activityByDay={journal.activityByDay}
                unitLabel="entry"
                unitPlural="entries"
              />
            )}
          </MetricCard>

          <MetricCard
            title="Words written"
            subtitle="Computed server-side from your entries. Body text never leaves the server."
            badge={<OnlyYouBadge />}
          >
            {renderSourceState(data.journal, 'Words written', isPreview, () =>
              onRetryFeed('journal'),
            ) ??
              (journal.totalEntries === 0 ? (
                <p className="py-6 text-center text-sm text-[var(--lp-sheet-muted)]">
                  Your journal activity will appear here after your first entry.
                </p>
              ) : data.wordCountStatus === 'loading' ? (
                <MetricState
                  status="loading"
                  title="Counting words…"
                  description="Entry cadence and streaks are ready while word counts finish loading."
                />
              ) : data.wordCountStatus === 'error' || journal.totalWords === null ? (
                <MetricState
                  status="error"
                  title="Word counts incomplete"
                  description={
                    data.wordCountError ??
                    'Word totals are withheld until every entry in this range is counted.'
                  }
                  onRetry={() => onRetryFeed('wordCounts')}
                />
              ) : (
                <BarChart
                  title="Words written"
                  description="Total words written per period."
                  data={wordsBarData}
                  formatValue={(value) => formatInteger(value)}
                  rawLabel="Words"
                  valueColumnLabel="Words"
                />
              ))}
          </MetricCard>

          <MetricCard
            title="Most-used tags"
            subtitle="Normalized tags counted once per entry."
            badge={<OnlyYouBadge />}
          >
            {renderSourceState(data.journal, 'Most-used tags', isPreview, () =>
              onRetryFeed('journal'),
            ) ??
              (journal.tags.length === 0 ? (
                <p className="py-6 text-center text-sm text-[var(--lp-sheet-muted)]">
                  No tags used in this range yet.
                </p>
              ) : (
                <div className="space-y-3">
                  <ul className="space-y-2.5" aria-label="Most-used journal tags">
                    {visibleTags.map((item) => {
                      const pct = Math.max(8, Math.round((item.entries / maxTagCount) * 100));
                      return (
                        <li key={item.tag} className="space-y-1">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="truncate font-semibold text-[var(--lp-sheet-ink)]">
                              #{item.tag}
                            </span>
                            <span className="lp-tabular shrink-0 font-mono text-[var(--lp-sheet-muted)]">
                              {formatInteger(item.entries)}{' '}
                              {item.entries === 1 ? 'entry' : 'entries'}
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

                  {journal.tags.length > 5 && (
                    <button
                      type="button"
                      onClick={() => setShowAllTags((prev) => !prev)}
                      className="lp-analytics-chip min-h-11 px-3.5 text-xs font-semibold"
                    >
                      {showAllTags
                        ? 'Show top 5 tags'
                        : `Show all ${formatInteger(journal.tags.length)} tags`}
                    </button>
                  )}
                </div>
              ))}
          </MetricCard>
        </div>
      </div>
    </div>
  );
}
