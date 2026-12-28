'use client';

import { addDays, daysBetween, isValidDayKey } from '@/features/analytics/calendar';
import type { TravelTripSummary } from './contracts';

export interface TravelTimelineProps {
  trips: readonly TravelTripSummary[];
  today: string;
  onSelectTrip?: (id: string) => void;
  onFocusTrip?: (trip: TravelTripSummary) => void;
}

function formatDateRange(trip: TravelTripSummary): string {
  if (trip.status === 'active' && trip.end_date === null) {
    return `${trip.start_date} → Present`;
  }
  if (trip.end_date && trip.end_date !== trip.start_date) {
    return `${trip.start_date} → ${trip.end_date}`;
  }
  return trip.start_date;
}

function computeStayDays(trip: TravelTripSummary, today: string): number | null {
  if (trip.status === 'planned') return null;
  if (!isValidDayKey(trip.start_date) || trip.start_date > today) return null;
  const effectiveEnd =
    trip.end_date === null || trip.end_date > today ? today : trip.end_date;
  if (!isValidDayKey(effectiveEnd) || effectiveEnd < trip.start_date) return null;
  return daysBetween(trip.start_date, addDays(effectiveEnd, 1));
}

export function TravelTimeline({
  trips,
  today,
  onSelectTrip,
  onFocusTrip,
}: TravelTimelineProps) {
  if (trips.length === 0) {
    return (
      <p className="rounded-2xl border border-white/10 bg-white/4 px-4 py-5 text-center text-[13px] text-[var(--travel-muted)]">
        No recorded stays in this timeline window.
      </p>
    );
  }

  return (
    <ol className="space-y-2" aria-label="Travel timeline">
      {trips.map((trip) => {
        const location = trip.city ? `${trip.city}, ${trip.country_name}` : trip.country_name;
        const stayDays = computeStayDays(trip, today);
        return (
          <li
            key={trip.id}
            className="flex items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/4 px-3.5 py-2.5"
          >
            <button
              type="button"
              onClick={() => onSelectTrip?.(trip.id)}
              className="min-w-0 flex-1 text-left"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-[13px] font-semibold text-[var(--travel-ink)]">
                  {location}
                </span>
                {trip.status === 'active' && (
                  <span className="rounded-full bg-[var(--travel-sage)]/18 px-2 py-0.5 text-[10px] font-semibold text-[var(--travel-sage)]">
                    Active
                  </span>
                )}
                {trip.status === 'planned' && (
                  <span className="rounded-full bg-[var(--travel-honey)]/18 px-2 py-0.5 text-[10px] font-semibold text-[var(--travel-honey)]">
                    Planned
                  </span>
                )}
                {trip.archived_at !== null && (
                  <span className="rounded-full border border-white/15 px-2 py-0.5 text-[10px] font-medium text-[var(--travel-muted)]">
                    Archived
                  </span>
                )}
              </div>
              <p className="lp-tabular mt-0.5 font-mono text-[11px] text-[var(--travel-muted)]">
                {formatDateRange(trip)}
                {stayDays !== null ? ` · ${stayDays}d` : ''}
              </p>
            </button>

            {onFocusTrip && (
              <button
                type="button"
                onClick={() => onFocusTrip(trip)}
                aria-label={`Focus ${location} on globe`}
                className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-full border border-white/14 px-3 text-[11px] font-semibold text-[var(--travel-ink)] transition-colors hover:bg-white/10"
              >
                Globe
              </button>
            )}
          </li>
        );
      })}
    </ol>
  );
}
