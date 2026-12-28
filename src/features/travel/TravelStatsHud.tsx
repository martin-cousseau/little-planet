'use client';

import { useRef } from 'react';
import type { TravelPeriod } from './contracts';
import { countryLabel } from './countries';
import { CountryFocusCard } from './CountryFocusCard';
import type { StatisticsVisibility } from './travelPreferences';
import { formatDistanceKm, formatTravelPeriodLabel } from './travelSelectors';
import type { CountryStats, TravelStats } from './travelStats';

export interface TravelStatsHudProps {
  stats: TravelStats;
  totalTripsCount: number;
  period: TravelPeriod;
  availableYears: readonly number[];
  focusedCountryCode: string | null;
  focusedCountryStats: CountryStats | null;
  statsVisibility: StatisticsVisibility;
  isDesktopLayout: boolean;
  showResidencyThreshold: boolean;
  canEdit: boolean;
  onSelectPeriod: (period: TravelPeriod) => void;
  onExpandStatistics: () => void;
  onShowStatistics: () => void;
  onAddTrip: (prefillCountryCode?: string) => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetView: () => void;
}

function PlusIcon() {
  return (
    <svg
      aria-hidden="true"
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M5 12h14M12 5v14" />
    </svg>
  );
}

function MinusIcon() {
  return (
    <svg
      aria-hidden="true"
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M5 12h14" />
    </svg>
  );
}

function ResetViewIcon() {
  return (
    <svg
      aria-hidden="true"
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
    </svg>
  );
}

function ChevronUpIcon() {
  return (
    <svg
      aria-hidden="true"
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m18 15-6-6-6 6" />
    </svg>
  );
}

function GlobeZoomControls({
  onZoomOut,
  onZoomIn,
  onResetView,
}: {
  onZoomOut: () => void;
  onZoomIn: () => void;
  onResetView: () => void;
}) {
  return (
    <div
      role="group"
      aria-label="Globe controls"
      data-interactive="true"
      className="travel-pill inline-flex items-center gap-0.5 rounded-full p-1"
    >
      <button
        type="button"
        onClick={onZoomOut}
        aria-label="Zoom out"
        title="Zoom out"
        className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--travel-ink)] transition-colors hover:bg-white/10"
      >
        <MinusIcon />
      </button>
      <button
        type="button"
        onClick={onZoomIn}
        aria-label="Zoom in"
        title="Zoom in"
        className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--travel-ink)] transition-colors hover:bg-white/10"
      >
        <PlusIcon />
      </button>
      <button
        type="button"
        onClick={onResetView}
        aria-label="Reset globe view"
        title="Reset view"
        className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--travel-ink)] transition-colors hover:bg-white/10"
      >
        <ResetViewIcon />
      </button>
    </div>
  );
}

export function TravelStatsHud({
  stats,
  totalTripsCount,
  period,
  availableYears,
  focusedCountryCode,
  focusedCountryStats,
  statsVisibility,
  isDesktopLayout,
  showResidencyThreshold,
  canEdit,
  onSelectPeriod,
  onExpandStatistics,
  onShowStatistics,
  onAddTrip,
  onZoomIn,
  onZoomOut,
  onResetView,
}: TravelStatsHudProps) {
  const dragStartYRef = useRef<number | null>(null);

  const focusedCountryName = focusedCountryCode
    ? (focusedCountryStats?.countryName ?? countryLabel(focusedCountryCode))
    : null;

  // Hidden statistics mode: keep Earth unobstructed with only discreet restore + zoom controls.
  if (statsVisibility === 'hidden') {
    return (
      <footer className="travel-hud travel-footer">
        <button
          type="button"
          onClick={onShowStatistics}
          data-testid="travel-restore-stats"
          aria-label="Show statistics overlay"
          className="travel-pill inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-[12px] font-semibold"
        >
          <span>Show stats</span>
        </button>

        <GlobeZoomControls
          onZoomOut={onZoomOut}
          onZoomIn={onZoomIn}
          onResetView={onResetView}
        />
      </footer>
    );
  }

  // Compute prev/next year stepping for desktop period selector.
  const activeYearIndex =
    period.kind === 'year' ? availableYears.indexOf(period.year) : -1;

  const stepYear = (direction: 'older' | 'newer') => {
    if (availableYears.length === 0) return;
    if (period.kind !== 'year') {
      onSelectPeriod({ kind: 'year', year: availableYears[0]! });
      return;
    }
    const nextIdx =
      direction === 'older'
        ? Math.min(availableYears.length - 1, activeYearIndex + 1)
        : Math.max(0, activeYearIndex - 1);
    const nextYear = availableYears[nextIdx];
    if (nextYear !== undefined) {
      onSelectPeriod({ kind: 'year', year: nextYear });
    }
  };

  // Compact / iPhone PWA layout: single bottom summary handle, zero permanent side cards.
  if (!isDesktopLayout) {
    const mobileSummaryText = (() => {
      if (focusedCountryName) {
        if (focusedCountryStats && focusedCountryStats.days > 0) {
          const dayLabel = focusedCountryStats.days === 1 ? '1 day' : `${focusedCountryStats.days} days`;
          return `${focusedCountryName} · ${dayLabel}`;
        }
        if (focusedCountryStats && focusedCountryStats.plannedVisits > 0) {
          return `${focusedCountryName} · Upcoming`;
        }
        return `${focusedCountryName} · Not visited`;
      }
      if (totalTripsCount === 0) {
        return 'No trips recorded yet';
      }
      return `${stats.countryCount} ${stats.countryCount === 1 ? 'country' : 'countries'} · ${stats.cityCount} ${stats.cityCount === 1 ? 'city' : 'cities'} · ${stats.tripCount} ${stats.tripCount === 1 ? 'trip' : 'trips'}`;
    })();

    return (
      <footer className="travel-hud travel-compact-footer">
        <div className="flex w-full items-center justify-end px-1 pb-2">
          <GlobeZoomControls
            onZoomOut={onZoomOut}
            onZoomIn={onZoomIn}
            onResetView={onResetView}
          />
        </div>

        <div
          data-testid="travel-mobile-summary-bar"
          data-interactive="true"
          onPointerDown={(event) => {
            dragStartYRef.current = event.clientY;
          }}
          onPointerUp={(event) => {
            if (dragStartYRef.current !== null && dragStartYRef.current - event.clientY >= 24) {
              onExpandStatistics();
            }
            dragStartYRef.current = null;
          }}
          onPointerCancel={() => {
            dragStartYRef.current = null;
          }}
          className="travel-mobile-handle flex w-full items-center gap-2 rounded-[22px] px-3 py-1.5"
        >
          <button
            type="button"
            onClick={onExpandStatistics}
            aria-expanded={statsVisibility === 'expanded'}
            aria-label="Expand travel statistics"
            className="flex min-h-12 min-w-0 flex-1 items-center justify-between gap-3 rounded-2xl px-2 text-left"
          >
            <span className="min-w-0 flex-1">
              <span
                aria-hidden="true"
                className="mx-auto mb-1 block h-1 w-8 rounded-full bg-white/25"
              />
              <span
                data-testid="travel-focused-country"
                title={mobileSummaryText}
                className="lp-tabular block truncate text-[13px] font-semibold tracking-[-0.01em] text-[var(--travel-ink)]"
              >
                {mobileSummaryText}
              </span>
            </span>
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/8 text-[var(--travel-ink)]">
              <ChevronUpIcon />
            </span>
          </button>

          {totalTripsCount === 0 && canEdit && (
            <button
              type="button"
              onClick={() => onAddTrip(focusedCountryCode ?? undefined)}
              className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-full bg-[var(--travel-sage)] px-3.5 text-[12px] font-semibold text-[#061816]"
            >
              Add trip
            </button>
          )}
        </div>
      </footer>
    );
  }

  // Desktop layout (>= 1024px): quiet floating left summary, right focused country card, centered bottom period bar.
  return (
    <>
      <section
        aria-label="Travel summary"
        data-testid="travel-global-summary"
        className="travel-hud travel-desktop-left"
      >
        <div
          data-interactive="true"
          className="travel-side-card w-[min(224px,22vw)] min-w-[176px] rounded-[20px] p-4"
        >
          <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--travel-muted)]">
            {formatTravelPeriodLabel(period)}
          </p>

          <dl className="mt-2.5 space-y-2 text-[12px]">
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-[var(--travel-muted)]">Countries</dt>
              <dd className="lp-tabular font-mono text-[15px] font-semibold text-[var(--travel-ink)]">
                {stats.countryCount}
                <span className="ml-1 text-[11px] font-normal text-[var(--travel-muted)]">
                  ({stats.worldCoveragePct}%)
                </span>
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-[var(--travel-muted)]">Cities</dt>
              <dd className="lp-tabular font-mono text-[14px] font-semibold text-[var(--travel-ink)]">
                {stats.cityCount}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-[var(--travel-muted)]">Trips</dt>
              <dd className="lp-tabular font-mono text-[14px] font-semibold text-[var(--travel-ink)]">
                {stats.tripCount}
              </dd>
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <dt className="text-[var(--travel-muted)]">Distance</dt>
              <dd className="lp-tabular font-mono text-[12px] font-medium text-[var(--travel-ink)]/90">
                {formatDistanceKm(stats.totalDistanceKm)}
              </dd>
            </div>
          </dl>

          {totalTripsCount === 0 && canEdit ? (
            <button
              type="button"
              onClick={() => onAddTrip()}
              className="mt-3.5 inline-flex min-h-11 w-full items-center justify-center rounded-full bg-[var(--travel-sage)] px-3.5 text-[12px] font-semibold text-[#061816] transition-opacity hover:opacity-90"
            >
              Add your first trip
            </button>
          ) : (
            <button
              type="button"
              onClick={onExpandStatistics}
              className="mt-3.5 inline-flex min-h-10 w-full items-center justify-center rounded-full border border-white/14 bg-white/6 px-3 text-[12px] font-semibold text-[var(--travel-ink)] transition-colors hover:bg-white/12"
            >
              View breakdown
            </button>
          )}
        </div>
      </section>

      <div className="travel-hud travel-desktop-right">
        <CountryFocusCard
          countryCode={focusedCountryCode}
          countryStats={focusedCountryStats}
          schengen={stats.schengen}
          showResidencyThreshold={showResidencyThreshold}
          canEdit={canEdit}
          onInspectCountry={onExpandStatistics}
          onAddTripInCountry={(code) => onAddTrip(code)}
        />
      </div>

      <footer className="travel-hud travel-footer">
        <div
          aria-live="polite"
          data-testid="travel-focused-country"
          className="travel-pill inline-flex min-h-11 items-center gap-2 rounded-full px-3.5 text-[12px]"
        >
          <span
            aria-hidden="true"
            className="h-2 w-2 rounded-full"
            style={{
              backgroundColor: focusedCountryName ? 'var(--travel-sage)' : 'var(--travel-muted)',
            }}
          />
          <span className="max-w-[160px] truncate font-medium">
            {focusedCountryName ?? 'Open Ocean'}
          </span>
        </div>

        <nav
          aria-label="Statistics period"
          data-interactive="true"
          className="travel-pill inline-flex items-center gap-1 rounded-full p-1"
        >
          <button
            type="button"
            aria-pressed={period.kind === 'all'}
            onClick={() => onSelectPeriod({ kind: 'all' })}
            className={`min-h-9 rounded-full px-3 text-[12px] font-semibold transition-colors ${
              period.kind === 'all'
                ? 'bg-white/18 text-[var(--travel-ink)]'
                : 'text-[var(--travel-muted)] hover:text-[var(--travel-ink)]'
            }`}
          >
            All time
          </button>

          <button
            type="button"
            aria-pressed={period.kind === 'last365d'}
            onClick={() => onSelectPeriod({ kind: 'last365d' })}
            className={`min-h-9 rounded-full px-3 text-[12px] font-semibold transition-colors ${
              period.kind === 'last365d'
                ? 'bg-white/18 text-[var(--travel-ink)]'
                : 'text-[var(--travel-muted)] hover:text-[var(--travel-ink)]'
            }`}
          >
            Last 365d
          </button>

          {availableYears.length > 0 && (
            <div className="inline-flex items-center">
              <button
                type="button"
                aria-label="Previous year"
                onClick={() => stepYear('older')}
                disabled={
                  period.kind === 'year' && activeYearIndex >= availableYears.length - 1
                }
                className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--travel-muted)] hover:bg-white/10 hover:text-[var(--travel-ink)] disabled:opacity-35"
              >
                ‹
              </button>
              <button
                type="button"
                aria-pressed={period.kind === 'year' || period.kind === 'years'}
                onClick={() => {
                  const defaultYear =
                    period.kind === 'year' ? period.year : availableYears[0]!;
                  onSelectPeriod({ kind: 'year', year: defaultYear });
                }}
                className={`lp-tabular min-h-9 rounded-full px-2.5 font-mono text-[12px] font-semibold transition-colors ${
                  period.kind === 'year' || period.kind === 'years'
                    ? 'bg-white/18 text-[var(--travel-ink)]'
                    : 'text-[var(--travel-muted)] hover:text-[var(--travel-ink)]'
                }`}
              >
                {period.kind === 'year'
                  ? period.year
                  : period.kind === 'years'
                    ? `${period.fromYear}–${period.toYear}`
                    : availableYears[0]}
              </button>
              <button
                type="button"
                aria-label="Next year"
                onClick={() => stepYear('newer')}
                disabled={period.kind === 'year' && activeYearIndex <= 0}
                className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--travel-muted)] hover:bg-white/10 hover:text-[var(--travel-ink)] disabled:opacity-35"
              >
                ›
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={onExpandStatistics}
            className="min-h-9 rounded-full px-3 text-[12px] font-semibold text-[var(--travel-muted)] transition-colors hover:bg-white/10 hover:text-[var(--travel-ink)]"
          >
            Timeline
          </button>
        </nav>

        <GlobeZoomControls
          onZoomOut={onZoomOut}
          onZoomIn={onZoomIn}
          onResetView={onResetView}
        />
      </footer>
    </>
  );
}
