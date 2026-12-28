'use client';

import { useMemo, useState } from 'react';
import type { TravelPeriod, TravelTripSummary } from './contracts';
import {
  SCHENGEN_ESTIMATE_DISCLAIMER,
  SCHENGEN_ESTIMATE_LABEL,
} from './schengen';
import {
  formatDistanceKm,
  formatTravelPeriodLabel,
  selectResidencyBreakdown,
  selectVisitedCountryBreakdown,
} from './travelSelectors';
import { RESIDENCY_THRESHOLD_DAYS, type TravelStats } from './travelStats';
import { TravelTimeline } from './TravelTimeline';

export interface TravelStatsSheetProps {
  stats: TravelStats;
  allTrips: readonly TravelTripSummary[];
  timelineTrips: readonly TravelTripSummary[];
  overlappingActiveStays: readonly TravelTripSummary[];
  period: TravelPeriod;
  availableYears: readonly number[];
  today: string;
  showResidencyThreshold: boolean;
  onSelectPeriod: (period: TravelPeriod) => void;
  onToggleResidencyThreshold: (enabled: boolean) => void;
  onFocusCountry: (countryCode: string) => void;
  onSelectTrip: (id: string) => void;
  onFocusTrip: (trip: TravelTripSummary) => void;
  onClose: () => void;
}

export function TravelStatsSheet({
  stats,
  allTrips,
  timelineTrips,
  overlappingActiveStays,
  period,
  availableYears,
  today,
  showResidencyThreshold,
  onSelectPeriod,
  onToggleResidencyThreshold,
  onFocusCountry,
  onSelectTrip,
  onFocusTrip,
  onClose,
}: TravelStatsSheetProps) {
  const [rangeOpen, setRangeOpen] = useState(period.kind === 'years');

  const ascendingYears = useMemo(
    () => [...availableYears].sort((a, b) => a - b),
    [availableYears],
  );
  const defaultFromYear =
    period.kind === 'years'
      ? period.fromYear
      : (ascendingYears[0] ?? Number(today.slice(0, 4)));
  const defaultToYear =
    period.kind === 'years'
      ? period.toYear
      : (ascendingYears[ascendingYears.length - 1] ?? Number(today.slice(0, 4)));

  const [rangeFrom, setRangeFrom] = useState<number>(defaultFromYear);
  const [rangeTo, setRangeTo] = useState<number>(defaultToYear);

  const visitedCountries = useMemo(
    () => selectVisitedCountryBreakdown(stats),
    [stats],
  );

  const referenceYear =
    period.kind === 'year'
      ? period.year
      : period.kind === 'years'
        ? period.toYear
        : Number(today.slice(0, 4));

  const residencyRows = useMemo(
    () =>
      showResidencyThreshold
        ? selectResidencyBreakdown(allTrips, today, referenceYear)
        : [],
    [showResidencyThreshold, allTrips, today, referenceYear],
  );

  const maxCountryDays = visitedCountries[0]?.days ?? 1;
  const isEmptyPeriod = allTrips.length > 0 && stats.recordedDays === 0;

  return (
    <section
      aria-label="Travel statistics"
      data-testid="travel-stats-sheet"
      className="travel-stats-sheet flex h-full min-h-0 flex-col"
    >
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 px-5 pb-3 pt-4">
        <div className="min-w-0">
          <h2 className="truncate text-[17px] font-semibold tracking-[-0.015em] text-[var(--travel-ink)]">
            Travel statistics
          </h2>
          <p className="text-[12px] text-[var(--travel-muted)]">
            {formatTravelPeriodLabel(period)}
          </p>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close travel statistics"
          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border border-white/15 bg-white/6 px-3.5 text-[12px] font-semibold text-[var(--travel-ink)] hover:bg-white/12"
        >
          Done
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-5 py-4">
        {/* Period tabs */}
        <div className="space-y-2.5">
          <div
            role="tablist"
            aria-label="Filter statistics by period"
            className="flex flex-wrap gap-1.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={period.kind === 'all'}
              onClick={() => {
                setRangeOpen(false);
                onSelectPeriod({ kind: 'all' });
              }}
              className={`min-h-11 rounded-full px-3.5 text-[12px] font-semibold transition-colors ${
                period.kind === 'all'
                  ? 'bg-[var(--travel-ink)] text-[#070a14]'
                  : 'border border-white/14 bg-white/5 text-[var(--travel-muted)] hover:text-[var(--travel-ink)]'
              }`}
            >
              All time
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={period.kind === 'last365d'}
              onClick={() => {
                setRangeOpen(false);
                onSelectPeriod({ kind: 'last365d' });
              }}
              className={`min-h-11 rounded-full px-3.5 text-[12px] font-semibold transition-colors ${
                period.kind === 'last365d'
                  ? 'bg-[var(--travel-ink)] text-[#070a14]'
                  : 'border border-white/14 bg-white/5 text-[var(--travel-muted)] hover:text-[var(--travel-ink)]'
              }`}
            >
              Last 365d
            </button>

            {availableYears.map((year) => {
              const active = period.kind === 'year' && period.year === year;
              return (
                <button
                  key={year}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setRangeOpen(false);
                    onSelectPeriod({ kind: 'year', year });
                  }}
                  className={`lp-tabular min-h-11 rounded-full px-3.5 font-mono text-[12px] font-semibold transition-colors ${
                    active
                      ? 'bg-[var(--travel-ink)] text-[#070a14]'
                      : 'border border-white/14 bg-white/5 text-[var(--travel-muted)] hover:text-[var(--travel-ink)]'
                  }`}
                >
                  {year}
                </button>
              );
            })}

            {ascendingYears.length >= 2 && (
              <button
                type="button"
                role="tab"
                aria-selected={period.kind === 'years'}
                onClick={() => {
                  const nextOpen = !rangeOpen;
                  setRangeOpen(nextOpen);
                  if (nextOpen) {
                    const from = Math.min(rangeFrom, rangeTo);
                    const to = Math.max(rangeFrom, rangeTo);
                    onSelectPeriod({ kind: 'years', fromYear: from, toYear: to });
                  }
                }}
                className={`min-h-11 rounded-full px-3.5 text-[12px] font-semibold transition-colors ${
                  period.kind === 'years'
                    ? 'bg-[var(--travel-ink)] text-[#070a14]'
                    : 'border border-white/14 bg-white/5 text-[var(--travel-muted)] hover:text-[var(--travel-ink)]'
                }`}
              >
                Multi-year
              </button>
            )}
          </div>

          {rangeOpen && ascendingYears.length >= 2 && (
            <div className="flex flex-wrap items-end gap-2 rounded-2xl border border-white/12 bg-white/5 p-3">
              <label className="flex flex-col gap-1 text-[11px] text-[var(--travel-muted)]">
                <span>From year</span>
                <select
                  aria-label="From year"
                  value={rangeFrom}
                  onChange={(event) => {
                    const nextFrom = Number(event.target.value);
                    const nextTo = Math.max(nextFrom, rangeTo);
                    setRangeFrom(nextFrom);
                    setRangeTo(nextTo);
                    onSelectPeriod({ kind: 'years', fromYear: nextFrom, toYear: nextTo });
                  }}
                  className="lp-tabular min-h-11 rounded-xl border border-white/16 bg-[#0d1324] px-3 font-mono text-[14px] text-[var(--travel-ink)]"
                >
                  {ascendingYears.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 text-[11px] text-[var(--travel-muted)]">
                <span>To year</span>
                <select
                  aria-label="To year"
                  value={rangeTo}
                  onChange={(event) => {
                    const nextTo = Number(event.target.value);
                    const nextFrom = Math.min(rangeFrom, nextTo);
                    setRangeFrom(nextFrom);
                    setRangeTo(nextTo);
                    onSelectPeriod({ kind: 'years', fromYear: nextFrom, toYear: nextTo });
                  }}
                  className="lp-tabular min-h-11 rounded-xl border border-white/16 bg-[#0d1324] px-3 font-mono text-[14px] text-[var(--travel-ink)]"
                >
                  {ascendingYears.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
        </div>

        {/* Empty period banner */}
        {isEmptyPeriod && (
          <div className="rounded-2xl border border-white/12 bg-white/5 p-4 text-center">
            <p className="text-[13px] font-medium text-[var(--travel-ink)]">
              No recorded trips in this period
            </p>
            <button
              type="button"
              onClick={() => {
                setRangeOpen(false);
                onSelectPeriod({ kind: 'all' });
              }}
              className="mt-2.5 inline-flex min-h-11 items-center justify-center rounded-full bg-[var(--travel-ink)] px-4 text-[12px] font-semibold text-[#070a14]"
            >
              All time
            </button>
          </div>
        )}

        {/* Overview metrics */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
          <div className="rounded-2xl border border-white/10 bg-white/4 p-3">
            <p className="text-[11px] text-[var(--travel-muted)]">Countries</p>
            <p className="lp-tabular mt-1 font-mono text-[20px] font-semibold text-[var(--travel-ink)]">
              {stats.countryCount}
            </p>
            <p className="lp-tabular font-mono text-[11px] text-[var(--travel-sage)]">
              {stats.worldCoveragePct}% of world
            </p>
          </div>

          <div className="rounded-2xl border border-white/10 bg-white/4 p-3">
            <p className="text-[11px] text-[var(--travel-muted)]">Cities</p>
            <p className="lp-tabular mt-1 font-mono text-[20px] font-semibold text-[var(--travel-ink)]">
              {stats.cityCount}
            </p>
          </div>

          <div className="rounded-2xl border border-white/10 bg-white/4 p-3">
            <p className="text-[11px] text-[var(--travel-muted)]">Trips</p>
            <p className="lp-tabular mt-1 font-mono text-[20px] font-semibold text-[var(--travel-ink)]">
              {stats.tripCount}
            </p>
          </div>

          <div className="rounded-2xl border border-white/10 bg-white/4 p-3">
            <p className="text-[11px] text-[var(--travel-muted)]">Recorded days</p>
            <p className="lp-tabular mt-1 font-mono text-[20px] font-semibold text-[var(--travel-ink)]">
              {stats.recordedDays}
            </p>
          </div>

          <div className="col-span-2 rounded-2xl border border-white/10 bg-white/4 p-3 sm:col-span-2">
            <p className="text-[11px] text-[var(--travel-muted)]">Great-circle distance</p>
            <p className="lp-tabular mt-1 font-mono text-[20px] font-semibold text-[var(--travel-ink)]">
              {formatDistanceKm(stats.totalDistanceKm)}
            </p>
          </div>
        </div>

        {/* Overlapping active stay notice */}
        {overlappingActiveStays.length > 1 && (
          <div
            role="status"
            className="rounded-2xl border border-[var(--travel-honey)]/35 bg-[var(--travel-honey)]/10 px-3.5 py-2.5 text-[12px] text-[var(--travel-ink)]"
          >
            <p className="font-semibold text-[var(--travel-honey)]">
              Multiple active stays overlap today ({overlappingActiveStays.length})
            </p>
            <p className="mt-0.5 text-[var(--travel-muted)]">
              The most recently started stay is displayed first. Complete or edit overlapping stays
              in Manage trips to clarify your timeline.
            </p>
          </div>
        )}

        {/* Schengen 90/180 rolling counter */}
        {stats.schengen && (
          <section
            aria-label={SCHENGEN_ESTIMATE_LABEL}
            data-testid="travel-schengen-card"
            className="rounded-2xl border border-white/12 bg-white/5 p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[13px] font-semibold text-[var(--travel-ink)]">
                {SCHENGEN_ESTIMATE_LABEL}
              </h3>
              <span className="lp-tabular font-mono text-[11px] text-[var(--travel-muted)]">
                {stats.schengen.windowStart} → {stats.schengen.asOf}
              </span>
            </div>

            <p className="lp-tabular mt-2 font-mono text-[16px] font-semibold text-[var(--travel-ink)]">
              {stats.schengen.countedDays} of {stats.schengen.referenceLimit} days recorded in the
              last 180 days.
            </p>

            <div
              aria-hidden="true"
              className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-white/10"
            >
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${Math.min(100, (stats.schengen.countedDays / 90) * 100)}%`,
                  backgroundColor:
                    stats.schengen.countedDays > 90
                      ? 'var(--travel-honey)'
                      : 'var(--travel-sage)',
                }}
              />
            </div>

            <p className="mt-2 text-[12px] text-[var(--travel-muted)]">
              {stats.schengen.countedDays > 90
                ? `${stats.schengen.countedDays - 90} days above the 90-day short-stay reference.`
                : `${stats.schengen.referenceRemaining} reference days remaining in this rolling 180-day window.`}
            </p>

            {stats.schengen.hasAmbiguousRecords && (
              <p className="mt-2 rounded-xl border border-[var(--travel-honey)]/35 bg-[var(--travel-honey)]/10 px-3 py-1.5 text-[11px] text-[var(--travel-honey)]">
                Includes territories with special border coverage (
                {stats.schengen.ambiguousCountries.join(', ')}). Set an explicit Schengen override
                on those trips if needed.
              </p>
            )}

            <p className="mt-2 text-[11px] leading-relaxed text-[var(--travel-muted)]">
              {SCHENGEN_ESTIMATE_DISCLAIMER}
            </p>
          </section>
        )}

        {/* Country day breakdown + optional 183-day reference */}
        <section aria-label="Days by country" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[13px] font-semibold text-[var(--travel-ink)]">
              Days by country
            </h3>

            <button
              type="button"
              role="switch"
              aria-checked={showResidencyThreshold}
              onClick={() => onToggleResidencyThreshold(!showResidencyThreshold)}
              className="inline-flex min-h-11 items-center gap-2 rounded-full border border-white/14 bg-white/5 px-3 text-[11px] font-semibold text-[var(--travel-ink)] hover:bg-white/10"
            >
              <span>183-day reference</span>
              <span
                aria-hidden="true"
                className={`inline-block h-2.5 w-2.5 rounded-full ${
                  showResidencyThreshold ? 'bg-[var(--travel-honey)]' : 'bg-white/25'
                }`}
              />
            </button>
          </div>

          <p className="text-[11px] leading-relaxed text-[var(--travel-muted)]">
            A travel day recorded in two countries counts once toward each country’s presence total
            and once toward global recorded days.
          </p>

          {showResidencyThreshold && (
            <p className="rounded-xl border border-white/10 bg-white/4 px-3 py-2 text-[11px] text-[var(--travel-muted)]">
              Optional {RESIDENCY_THRESHOLD_DAYS}-day calendar-year reference for {referenceYear}.
              Calendar-day totals alone never determine tax residency or legal domicile.
            </p>
          )}

          {visitedCountries.length === 0 ? (
            <p className="rounded-2xl border border-white/10 bg-white/4 px-4 py-4 text-center text-[13px] text-[var(--travel-muted)]">
              No visited countries in this period.
            </p>
          ) : showResidencyThreshold ? (
            <ul className="space-y-2">
              {residencyRows.map((row) => (
                <li key={row.countryCode}>
                  <button
                    type="button"
                    onClick={() => onFocusCountry(row.countryCode)}
                    className="w-full rounded-2xl border border-white/10 bg-white/4 px-3.5 py-2.5 text-left transition-colors hover:bg-white/8"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[13px] font-semibold text-[var(--travel-ink)]">
                        {row.countryName}
                      </span>
                      {row.meetsThresholdInSelectedYear && (
                        <span className="lp-tabular shrink-0 rounded-full bg-[var(--travel-honey)]/20 px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--travel-honey)]">
                          ≥ {RESIDENCY_THRESHOLD_DAYS}d
                        </span>
                      )}
                    </div>
                    <div className="lp-tabular mt-1.5 grid grid-cols-3 gap-2 font-mono text-[11px] text-[var(--travel-muted)]">
                      <span>
                        {referenceYear}:{' '}
                        <strong className="text-[var(--travel-ink)]">{row.selectedYearDays}d</strong>
                      </span>
                      <span>
                        {referenceYear - 1}:{' '}
                        <strong className="text-[var(--travel-ink)]">{row.previousYearDays}d</strong>
                      </span>
                      <span>
                        Lifetime:{' '}
                        <strong className="text-[var(--travel-ink)]">{row.lifetimeDays}d</strong>
                      </span>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <ul className="space-y-2">
              {visitedCountries.map((country) => {
                const barWidth = Math.max(4, Math.round((country.days / maxCountryDays) * 100));
                return (
                  <li key={country.countryCode}>
                    <button
                      type="button"
                      onClick={() => onFocusCountry(country.countryCode)}
                      className="w-full rounded-2xl border border-white/10 bg-white/4 px-3.5 py-2.5 text-left transition-colors hover:bg-white/8"
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span
                          title={country.countryName}
                          className="truncate text-[13px] font-semibold text-[var(--travel-ink)]"
                        >
                          {country.countryName}
                        </span>
                        <span className="lp-tabular shrink-0 font-mono text-[13px] font-semibold text-[var(--travel-ink)]">
                          {country.days}d
                        </span>
                      </div>
                      <div
                        aria-hidden="true"
                        className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10"
                      >
                        <div
                          className="h-full rounded-full bg-[var(--travel-sage)]"
                          style={{ width: `${barWidth}%` }}
                        />
                      </div>
                      <p className="lp-tabular mt-1 font-mono text-[11px] text-[var(--travel-muted)]">
                        {country.visits} {country.visits === 1 ? 'visit' : 'visits'} ·{' '}
                        {country.cities} {country.cities === 1 ? 'city' : 'cities'}
                      </p>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Year breakdown */}
        {stats.years.length > 0 && (
          <section aria-label="Year breakdown" className="space-y-2">
            <h3 className="text-[13px] font-semibold text-[var(--travel-ink)]">By year</h3>
            <ul className="space-y-1.5">
              {stats.years.map((yearRow) => (
                <li key={yearRow.year}>
                  <button
                    type="button"
                    onClick={() => {
                      setRangeOpen(false);
                      onSelectPeriod({ kind: 'year', year: yearRow.year });
                    }}
                    className="flex min-h-11 w-full items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/4 px-3.5 py-2 text-left transition-colors hover:bg-white/8"
                  >
                    <span className="lp-tabular font-mono text-[13px] font-semibold text-[var(--travel-ink)]">
                      {yearRow.year}
                    </span>
                    <span className="lp-tabular font-mono text-[11px] text-[var(--travel-muted)]">
                      {yearRow.recordedDays}d · {yearRow.countryCount} countries ·{' '}
                      {yearRow.cityCount} cities · {yearRow.tripCount} trips
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Travel timeline */}
        <section aria-label="Timeline" className="space-y-2">
          <h3 className="text-[13px] font-semibold text-[var(--travel-ink)]">Timeline</h3>
          <TravelTimeline
            trips={timelineTrips}
            today={today}
            onSelectTrip={onSelectTrip}
            onFocusTrip={onFocusTrip}
          />
        </section>
      </div>
    </section>
  );
}
