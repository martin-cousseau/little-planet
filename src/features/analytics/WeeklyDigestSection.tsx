'use client';

import { useMemo, useState } from 'react';
import { KpiCard, KpiStrip, MetricCard, MetricState } from './AnalyticsPrimitives';
import { buildBuckets, resolveBucketUnit, resolveWindow, startOfWeek } from './calendar';
import type { ChartDatum } from './chartLayout';
import { BarChart } from './charts/BarChart';
import type {
  AnalyticsClock,
  CalendarWindow,
  DataSource,
  Horizon,
  RoomDigestInput,
} from './contracts';
import {
  aggregateRoomActivityHistory,
  buildWeeklyDigest,
  digestWindowEnding,
  earliestSharedEventDay,
  isSunday,
  latestArchiveSunday,
  nextDigestWindow,
  previousDigestWindow,
} from './digest';
import {
  formatBucketLabel,
  formatBucketRangeLabel,
  formatDateRange,
  formatInteger,
  formatShortDate,
} from './format';
import type { DigestFeedKey, RoomDigestData } from './useRoomDigest';

export interface WeeklyDigestSectionProps {
  digestData: RoomDigestData;
  clock: AnalyticsClock;
  horizon: Horizon;
  isPreview: boolean;
  onRetryFeed: (feed: DigestFeedKey) => void;
}

type RecapMode = 'live' | 'archive';

function anySourceStatus(
  sources: readonly DataSource<unknown>[],
): 'loading' | 'revoked' | 'ready' {
  if (sources.some((s) => s.status === 'revoked')) return 'revoked';
  if (sources.some((s) => s.status === 'loading' || s.status === 'idle')) return 'loading';
  return 'ready';
}

export function WeeklyDigestSection({
  digestData,
  clock,
  horizon,
  isPreview,
  onRetryFeed,
}: WeeklyDigestSectionProps) {
  const [mode, setMode] = useState<RecapMode>('live');
  const latestArchive = useMemo(() => latestArchiveSunday(clock.today), [clock.today]);
  const latestArchiveWindow = useMemo(
    () => digestWindowEnding(latestArchive),
    [latestArchive],
  );
  const [archiveWindow, setArchiveWindow] = useState<CalendarWindow>(latestArchiveWindow);

  const liveWindow = useMemo(() => digestWindowEnding(clock.today), [clock.today]);
  const activeWindow = mode === 'live' ? liveWindow : archiveWindow;

  const sharedInput = useMemo<RoomDigestInput>(
    () => ({
      sessions: digestData.sessions.status === 'ready' ? digestData.sessions.data : [],
      credits: digestData.credits.status === 'ready' ? digestData.credits.data : [],
      gifts: digestData.gifts.status === 'ready' ? digestData.gifts.data : [],
      tasks: digestData.tasks.status === 'ready' ? digestData.tasks.data : [],
      goals: digestData.goals.status === 'ready' ? digestData.goals.data : [],
    }),
    [
      digestData.sessions,
      digestData.credits,
      digestData.gifts,
      digestData.tasks,
      digestData.goals,
    ],
  );

  const earliestDay = useMemo(
    () => earliestSharedEventDay(sharedInput, clock),
    [sharedInput, clock],
  );

  const earliestArchiveStart = useMemo(
    () => (earliestDay ? startOfWeek(earliestDay) : latestArchiveWindow.start),
    [earliestDay, latestArchiveWindow.start],
  );

  const canGoPrevious = mode === 'archive' && archiveWindow.start > earliestArchiveStart;
  const canGoNext = mode === 'archive' && archiveWindow.start < latestArchiveWindow.start;

  const digest = useMemo(
    () => buildWeeklyDigest(sharedInput, activeWindow, clock),
    [sharedInput, activeWindow, clock],
  );

  const historyWindow = useMemo(
    () => resolveWindow(horizon, clock.today, earliestDay),
    [horizon, clock.today, earliestDay],
  );
  const historyUnit = useMemo(
    () => resolveBucketUnit(horizon, historyWindow),
    [horizon, historyWindow],
  );
  const historyBuckets = useMemo(
    () => buildBuckets(historyWindow, historyUnit),
    [historyWindow, historyUnit],
  );
  const roomHistory = useMemo(
    () => aggregateRoomActivityHistory(sharedInput, historyBuckets, clock),
    [sharedInput, historyBuckets, clock],
  );

  if (isPreview) {
    return (
      <MetricCard
        title="Weekly room digest"
        subtitle="Shared room milestones and Sunlit Coin activity."
      >
        <MetricState
          status="idle"
          title="Sign in to view your room digest"
          description="Shared room recaps require a configured Supabase account and an active space membership."
        />
      </MetricCard>
    );
  }

  const overall = anySourceStatus([
    digestData.sessions,
    digestData.credits,
    digestData.gifts,
    digestData.tasks,
    digestData.goals,
  ]);

  if (overall === 'revoked') {
    return (
      <MetricCard title="Weekly room digest">
        <MetricState
          status="revoked"
          title="Room digest unavailable"
          description="Your session or space membership is no longer active."
        />
      </MetricCard>
    );
  }

  const sessionsError = digestData.sessions.status === 'error' ? digestData.sessions : null;
  const creditsError = digestData.credits.status === 'error' ? digestData.credits : null;
  const giftsError = digestData.gifts.status === 'error' ? digestData.gifts : null;
  const tasksError = digestData.tasks.status === 'error' ? digestData.tasks : null;
  const goalsError = digestData.goals.status === 'error' ? digestData.goals : null;

  const isQuietWeek =
    overall === 'ready' &&
    !sessionsError &&
    !creditsError &&
    !giftsError &&
    !tasksError &&
    !goalsError &&
    digest.sharedSessions === 0 &&
    digest.rewardedWorkouts === 0 &&
    digest.coinsEarned === 0 &&
    digest.milestones.length === 0 &&
    digest.sharedTasksCompleted === 0 &&
    digest.sharedGoalsAchieved === 0;

  const liveHeading = isSunday(clock.today) ? 'Sunday room digest' : 'Last 7 days';
  const cardHeading = mode === 'live' ? liveHeading : 'Sunday recap';
  const rangeText = formatDateRange(activeWindow, clock.today.slice(0, 4));
  const showHistoryYear =
    historyWindow.start.slice(0, 4) !== historyWindow.endExclusive.slice(0, 4);

  const hasAnySharedHistory = earliestDay !== null;
  const historyChartData: ChartDatum[] = roomHistory.map((item, index) => {
    const bucket = historyBuckets[index];
    return {
      key: item.key,
      label: bucket ? formatBucketLabel(bucket, showHistoryYear) : item.key,
      tableLabel: bucket
        ? `${formatBucketRangeLabel(bucket)} · ${item.sharedSessions} sessions, ${item.rewardedWorkouts} rewarded`
        : item.key,
      value: item.coinsEarned,
      displayValue: formatInteger(item.coinsEarned),
      partial: bucket?.partial,
      startDay: bucket?.start,
      endExclusiveDay: bucket?.endExclusive,
    };
  });

  return (
    <div className="space-y-4">
      <MetricCard
        title={cardHeading}
        subtitle={`${rangeText} · Shared room sources only (never private journals, solo tasks, or cycle logs).`}
        action={
          <div role="group" aria-label="Digest mode" className="flex flex-wrap gap-1.5">
            <button
              type="button"
              aria-pressed={mode === 'live'}
              onClick={() => setMode('live')}
              className="lp-analytics-chip min-h-11 px-3 text-xs font-semibold"
            >
              {liveHeading}
            </button>
            <button
              type="button"
              aria-pressed={mode === 'archive'}
              onClick={() => {
                setArchiveWindow(latestArchiveWindow);
                setMode('archive');
              }}
              className="lp-analytics-chip min-h-11 px-3 text-xs font-semibold"
            >
              Sunday recaps
            </button>
          </div>
        }
      >
        {mode === 'archive' && (
          <div
            role="group"
            aria-label="Sunday recap navigation"
            className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--lp-sheet-border)] bg-[var(--lp-sheet-card)] p-2"
          >
            <button
              type="button"
              disabled={!canGoPrevious}
              onClick={() => setArchiveWindow((current) => previousDigestWindow(current))}
              className="lp-analytics-chip min-h-11 px-3.5 text-xs font-semibold disabled:opacity-40"
            >
              Previous
            </button>

            <span className="lp-tabular text-xs font-semibold text-[var(--lp-sheet-ink)]">
              {rangeText}
            </span>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!canGoNext}
                onClick={() => setArchiveWindow((current) => nextDigestWindow(current))}
                className="lp-analytics-chip min-h-11 px-3.5 text-xs font-semibold disabled:opacity-40"
              >
                Next
              </button>
              <button
                type="button"
                disabled={archiveWindow.start === latestArchiveWindow.start}
                onClick={() => setArchiveWindow(latestArchiveWindow)}
                className="lp-analytics-chip min-h-11 px-3 text-xs font-semibold disabled:opacity-40"
              >
                Latest
              </button>
            </div>
          </div>
        )}

        {overall === 'loading' ? (
          <MetricState
            status="loading"
            title="Loading room digest…"
            description="Gathering shared sessions, coin rewards, and unlocked gifts."
          />
        ) : (
          <div className="space-y-4">
            {(sessionsError || creditsError || giftsError || tasksError || goalsError) && (
              <div className="space-y-2">
                {sessionsError && (
                  <MetricState
                    status="error"
                    title="Shared gym sessions unavailable"
                    description={sessionsError.message ?? 'Could not load shared gym sessions.'}
                    onRetry={
                      sessionsError.retryable ? () => onRetryFeed('roomSessions') : undefined
                    }
                  />
                )}
                {creditsError && (
                  <MetricState
                    status="error"
                    title="Shared coin rewards unavailable"
                    description={creditsError.message ?? 'Could not load shared coin credits.'}
                    onRetry={
                      creditsError.retryable ? () => onRetryFeed('roomCredits') : undefined
                    }
                  />
                )}
                {giftsError && (
                  <MetricState
                    status="error"
                    title="Shared milestones unavailable"
                    description={giftsError.message ?? 'Could not load room gifts.'}
                    onRetry={giftsError.retryable ? () => onRetryFeed('roomGifts') : undefined}
                  />
                )}
                {tasksError && (
                  <MetricState
                    status="error"
                    title="Shared tasks unavailable"
                    description={tasksError.message ?? 'Could not load shared tasks.'}
                    onRetry={tasksError.retryable ? () => onRetryFeed('roomTasks') : undefined}
                  />
                )}
                {goalsError && (
                  <MetricState
                    status="error"
                    title="Shared goals unavailable"
                    description={goalsError.message ?? 'Could not load shared goals.'}
                    onRetry={goalsError.retryable ? () => onRetryFeed('roomGoals') : undefined}
                  />
                )}
              </div>
            )}

            {isQuietWeek ? (
              <div className="lp-analytics-subcard py-8 text-center">
                <p className="text-sm font-semibold text-[var(--lp-sheet-ink)]">
                  A quiet week in your room.
                </p>
                <p className="mt-1 text-xs text-[var(--lp-sheet-muted)]">
                  No shared sessions, tasks, goals, coin earnings, or gifts were recorded during{' '}
                  {rangeText}.
                </p>
              </div>
            ) : (
              <>
                <KpiStrip label="Weekly room digest metrics">
                  <KpiCard
                    label="Gym sessions logged"
                    value={
                      digestData.sessions.status === 'ready'
                        ? formatInteger(digest.sharedSessions)
                        : '—'
                    }
                    detail="Shared Life Hub sessions"
                    tone="sage"
                  />
                  <KpiCard
                    label="Tracker workouts rewarded"
                    value={
                      digestData.credits.status === 'ready'
                        ? formatInteger(digest.rewardedWorkouts)
                        : '—'
                    }
                    detail="Credited to the room ledger"
                  />
                  <KpiCard
                    label="Sunlit Coins earned"
                    value={
                      digestData.credits.status === 'ready'
                        ? `+${formatInteger(digest.coinsEarned)}`
                        : '—'
                    }
                    detail="Positive room credits"
                    tone="amber"
                  />
                  <KpiCard
                    label="Shared milestones"
                    value={
                      digestData.gifts.status === 'ready'
                        ? formatInteger(digest.milestones.length)
                        : '—'
                    }
                    detail="Room gifts unlocked"
                  />
                </KpiStrip>

                <div
                  role="region"
                  aria-label="Shared tasks and goals"
                  className="grid grid-cols-2 gap-3"
                >
                  <KpiCard
                    label="Shared tasks together"
                    value={
                      digestData.tasks.status === 'ready'
                        ? formatInteger(digest.sharedTasksCompleted)
                        : '—'
                    }
                    detail="Completed together (shared only)"
                    tone="sage"
                  />
                  <KpiCard
                    label="Shared goals achieved"
                    value={
                      digestData.goals.status === 'ready'
                        ? formatInteger(digest.sharedGoalsAchieved)
                        : '—'
                    }
                    detail="Shared milestones finished"
                    tone="amber"
                  />
                </div>
              </>
            )}

            <p className="text-xs leading-relaxed text-[var(--lp-sheet-muted)]">
              Tracker workout rewards reflect when the room received credit. Offline sync and
              deleted private workout logs can produce differences from personal tracker history.
            </p>
          </div>
        )}
      </MetricCard>

      {digestData.gifts.status === 'ready' && digest.milestones.length > 0 && (
        <MetricCard
          title="Milestones unlocked"
          subtitle={`Shared room gifts unlocked during ${rangeText}.`}
        >
          <ul className="space-y-2" aria-label="Unlocked room gifts">
            {digest.milestones.map((milestone, idx) => (
              <li
                key={`${milestone.day}-${milestone.label}-${idx}`}
                className="lp-analytics-subcard flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
              >
                <span className="font-semibold text-[var(--lp-sheet-ink)]">{milestone.label}</span>
                <span className="lp-tabular shrink-0 font-mono text-[var(--lp-sheet-muted)]">
                  {formatShortDate(milestone.day, clock.today.slice(0, 4))}
                </span>
              </li>
            ))}
          </ul>
        </MetricCard>
      )}

      {overall === 'ready' && hasAnySharedHistory && (
        <MetricCard
          title="Room activity history"
          subtitle={`Sunlit Coins earned across your selected ${horizon} horizon.`}
        >
          <BarChart
            title="Room Sunlit Coins earned"
            description="Positive Sunlit Coin credits earned in your shared room."
            data={historyChartData}
            formatValue={(value) => formatInteger(value)}
            rawLabel="Coins earned"
            valueColumnLabel="Coins"
          />
        </MetricCard>
      )}
    </div>
  );
}
