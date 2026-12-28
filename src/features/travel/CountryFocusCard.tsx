'use client';

import { countryLabel, isSchengenCountry } from './countries';
import type { SchengenSummary } from './schengen';
import type { CountryStats } from './travelStats';

export interface CountryFocusCardProps {
  countryCode: string | null;
  countryStats: CountryStats | null;
  schengen: SchengenSummary | null;
  showResidencyThreshold: boolean;
  canEdit: boolean;
  onInspectCountry?: (countryCode: string) => void;
  onAddTripInCountry?: (countryCode: string) => void;
}

function formatDayCount(days: number): string {
  return days === 1 ? '1 day' : `${days} days`;
}

function formatShortDate(day: string): string {
  const [year, month, dayPart] = day.split('-');
  if (!year || !month || !dayPart) return day;
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(dayPart)));
  if (!Number.isFinite(date.getTime())) return day;
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(date);
}

export function CountryFocusCard({
  countryCode,
  countryStats,
  schengen,
  showResidencyThreshold,
  canEdit,
  onInspectCountry,
  onAddTripInCountry,
}: CountryFocusCardProps) {
  if (!countryCode) return null;

  const displayName = countryStats?.countryName ?? countryLabel(countryCode);
  const isVisited = countryStats !== null && countryStats.days > 0 && countryStats.visits > 0;
  const isPlannedOnly = !isVisited && countryStats !== null && countryStats.plannedVisits > 0;
  const showSchengenCue =
    schengen !== null && isSchengenCountry(countryCode) && (isVisited || isPlannedOnly);

  return (
    <aside
      aria-label={`Focused country: ${displayName}`}
      aria-live="polite"
      data-testid="travel-country-focus-card"
      data-interactive="true"
      className="travel-side-card w-[min(224px,22vw)] min-w-[176px] rounded-[20px] p-3.5 text-left"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--travel-muted)]">
          In view
        </span>
        <span className="lp-tabular font-mono text-[10px] uppercase text-[var(--travel-muted)]">
          {countryCode}
        </span>
      </div>

      <h2
        title={displayName}
        className="mt-1 break-words text-[15px] font-semibold leading-snug tracking-[-0.01em] text-[var(--travel-ink)]"
      >
        {displayName}
      </h2>

      {isVisited && countryStats ? (
        <>
          {countryStats.current && (
            <span className="mt-1.5 inline-flex items-center gap-1.5 rounded-full bg-[var(--travel-sage)]/18 px-2 py-0.5 text-[11px] font-semibold text-[var(--travel-sage)]">
              <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[var(--travel-sage)]" />
              Current stay
            </span>
          )}

          <dl className="mt-3 space-y-1.5 text-[12px]">
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-[var(--travel-muted)]">Days</dt>
              <dd className="lp-tabular font-mono text-[14px] font-semibold text-[var(--travel-ink)]">
                {countryStats.days}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-[var(--travel-muted)]">Visits</dt>
              <dd className="lp-tabular font-mono text-[13px] font-medium text-[var(--travel-ink)]">
                {countryStats.visits}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-[var(--travel-muted)]">Cities</dt>
              <dd className="lp-tabular font-mono text-[13px] font-medium text-[var(--travel-ink)]">
                {countryStats.cities}
              </dd>
            </div>
          </dl>

          {countryStats.cityNames.length > 0 && (
            <p
              title={countryStats.cityNames.join(', ')}
              className="mt-2 truncate text-[11px] text-[var(--travel-muted)]"
            >
              {countryStats.cityNames.slice(0, 3).join(' · ')}
              {countryStats.cityNames.length > 3 ? ` +${countryStats.cityNames.length - 3}` : ''}
            </p>
          )}

          {countryStats.years.length > 0 && (
            <p className="mt-1 text-[11px] text-[var(--travel-muted)]">
              Years:{' '}
              <span className="lp-tabular font-mono text-[var(--travel-ink)]/85">
                {countryStats.years.slice(0, 4).join(', ')}
                {countryStats.years.length > 4 ? '…' : ''}
              </span>
            </p>
          )}

          <p className="mt-1.5 text-[11px] text-[var(--travel-muted)]">
            {countryStats.activeTrips > 0 && (
              <span>{countryStats.activeTrips} active</span>
            )}
            {countryStats.activeTrips > 0 && countryStats.completedTrips > 0 && ' · '}
            {countryStats.completedTrips > 0 && (
              <span>{countryStats.completedTrips} completed</span>
            )}
          </p>

          {countryStats.lastVisit && (
            <p className="mt-1 text-[11px] text-[var(--travel-muted)]">
              Last stay{' '}
              <span className="lp-tabular font-mono text-[var(--travel-ink)]/85">
                {formatShortDate(countryStats.lastVisit)}
              </span>
            </p>
          )}

          {showResidencyThreshold && countryStats.meetsResidencyThreshold && (
            <p className="mt-2 rounded-xl border border-[var(--travel-honey)]/35 bg-[var(--travel-honey)]/12 px-2.5 py-1 text-[11px] text-[var(--travel-honey)]">
              183-day reference reached ({formatDayCount(countryStats.days)})
            </p>
          )}

          {showSchengenCue && schengen && (
            <p className="mt-2 border-t border-white/10 pt-2 text-[11px] text-[var(--travel-muted)]">
              Schengen est.:{' '}
              <span className="lp-tabular font-mono text-[var(--travel-ink)]">
                {schengen.countedDays}/90d
              </span>
            </p>
          )}

          {onInspectCountry && (
            <button
              type="button"
              onClick={() => onInspectCountry(countryCode)}
              className="mt-2.5 inline-flex min-h-9 w-full items-center justify-center rounded-full border border-white/14 bg-white/6 px-3 text-[12px] font-semibold text-[var(--travel-ink)] transition-colors hover:bg-white/12"
            >
              View breakdown
            </button>
          )}
        </>
      ) : isPlannedOnly && countryStats ? (
        <>
          <span className="mt-1.5 inline-flex items-center gap-1.5 rounded-full bg-[var(--travel-honey)]/16 px-2 py-0.5 text-[11px] font-semibold text-[var(--travel-honey)]">
            Upcoming
          </span>
          <p className="mt-2 text-[12px] text-[var(--travel-muted)]">
            <span className="lp-tabular font-mono font-semibold text-[var(--travel-ink)]">
              {countryStats.plannedVisits}
            </span>{' '}
            {countryStats.plannedVisits === 1 ? 'planned stay' : 'planned stays'}
          </p>
          {showSchengenCue && schengen && (
            <p className="mt-2 border-t border-white/10 pt-2 text-[11px] text-[var(--travel-muted)]">
              Schengen est.:{' '}
              <span className="lp-tabular font-mono text-[var(--travel-ink)]">
                {schengen.countedDays}/90d
              </span>
            </p>
          )}
        </>
      ) : (
        <>
          <p className="mt-2 text-[12px] text-[var(--travel-muted)]">Not visited yet</p>
          {canEdit && onAddTripInCountry && (
            <button
              type="button"
              onClick={() => onAddTripInCountry(countryCode)}
              className="mt-2.5 inline-flex min-h-9 w-full items-center justify-center rounded-full border border-white/14 bg-white/6 px-3 text-[12px] font-semibold text-[var(--travel-ink)] transition-colors hover:bg-white/12"
            >
              Log stay
            </button>
          )}
        </>
      )}
    </aside>
  );
}
