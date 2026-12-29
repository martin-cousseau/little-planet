'use client';

import { useEffect, useState } from 'react';
import { addDays, daysBetween, isValidDayKey } from '@/features/analytics/calendar';
import type { TravelMutationTarget, TravelTrip, TravelTripSummary } from './contracts';

export interface TripDetailsProps {
  trip: TravelTripSummary;
  today: string;
  pending: boolean;
  canEdit: boolean;
  loadDetail?: (id: string, signal?: AbortSignal) => Promise<TravelTrip>;
  onFocusGlobe: (trip: TravelTripSummary) => void;
  onEdit: (id: string) => void;
  onCompleteTrip: (target: TravelMutationTarget, endDate: string) => Promise<boolean>;
  onArchiveSingle: (trip: TravelTripSummary) => void;
  onUnarchive: (trip: TravelTripSummary) => void;
  onRequestDelete: (id: string) => void;
  onBack: () => void;
}

const SCHENGEN_LABELS = {
  auto: 'Automatic',
  include: 'Included (override)',
  exclude: 'Excluded (override)',
} as const;

export function TripDetails({
  trip,
  today,
  pending,
  canEdit,
  loadDetail,
  onFocusGlobe,
  onEdit,
  onCompleteTrip,
  onArchiveSingle,
  onUnarchive,
  onRequestDelete,
  onBack,
}: TripDetailsProps) {
  const tripKey = `${trip.id}:${trip.revision}`;
  const [notesRecord, setNotesRecord] = useState<{
    key: string;
    status: 'loaded' | 'error';
    notes: string | null;
  } | null>(null);

  const notesState = !loadDetail
    ? ({ status: 'idle' } as const)
    : notesRecord?.key === tripKey
      ? notesRecord
      : ({ status: 'loading' } as const);

  const [completing, setCompleting] = useState(false);
  const [departureDate, setDepartureDate] = useState(() =>
    today >= trip.start_date ? today : trip.start_date,
  );
  const [completeError, setCompleteError] = useState<string | null>(null);

  // Fetch full details (including notes) strictly on demand and discard on unmount/id change.
  useEffect(() => {
    if (!loadDetail) return;

    const controller = new AbortController();
    let active = true;

    loadDetail(trip.id, controller.signal)
      .then((detail) => {
        if (!active || controller.signal.aborted) return;
        setNotesRecord({ key: tripKey, status: 'loaded', notes: detail.notes });
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return;
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setNotesRecord({ key: tripKey, status: 'error', notes: null });
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [loadDetail, trip.id, tripKey]);

  const location = trip.city ? `${trip.city}, ${trip.country_name}` : trip.country_name;
  const isArchived = trip.archived_at !== null;

  const stayDays = (() => {
    if (trip.status === 'planned') return null;
    if (!isValidDayKey(trip.start_date) || trip.start_date > today) return null;
    const effectiveEnd =
      trip.end_date === null || trip.end_date > today ? today : trip.end_date;
    if (!isValidDayKey(effectiveEnd) || effectiveEnd < trip.start_date) return null;
    return daysBetween(trip.start_date, addDays(effectiveEnd, 1));
  })();

  const handleConfirmComplete = async () => {
    if (!isValidDayKey(departureDate)) {
      setCompleteError('Select a valid departure date.');
      return;
    }
    if (departureDate < trip.start_date) {
      setCompleteError('Departure must be on or after arrival.');
      return;
    }
    if (departureDate > today) {
      setCompleteError('Completed stays cannot end in the future.');
      return;
    }
    setCompleteError(null);
    const ok = await onCompleteTrip({ id: trip.id, revision: trip.revision }, departureDate);
    if (ok) {
      setCompleting(false);
    }
  };

  return (
    <section
      aria-label={`Trip details: ${location}`}
      data-testid="travel-trip-details"
      className="flex h-full min-h-0 flex-col"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 px-5 pb-3 pt-4">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back"
          className="inline-flex min-h-11 items-center rounded-full border border-white/14 px-3.5 text-[12px] font-semibold text-[var(--travel-ink)] hover:bg-white/10"
        >
          ‹ Back
        </button>

        <h2 className="min-w-0 flex-1 truncate text-center text-[15px] font-semibold text-[var(--travel-ink)]">
          Stay details
        </h2>

        <button
          type="button"
          onClick={() => onFocusGlobe(trip)}
          className="inline-flex min-h-11 items-center rounded-full border border-white/14 px-3.5 text-[12px] font-semibold text-[var(--travel-ink)] hover:bg-white/10"
        >
          Globe
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 py-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--travel-ink)]">
              {location}
            </h3>
            <span className="lp-tabular rounded-full border border-white/14 px-2 py-0.5 font-mono text-[11px] text-[var(--travel-muted)]">
              {trip.country_code}
            </span>
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px]">
            <span className="rounded-full bg-white/10 px-2.5 py-0.5 font-semibold capitalize text-[var(--travel-ink)]">
              {trip.status}
            </span>
            {isArchived && (
              <span className="rounded-full border border-white/18 px-2.5 py-0.5 font-medium text-[var(--travel-muted)]">
                Archived
              </span>
            )}
            {stayDays !== null && (
              <span className="lp-tabular font-mono text-[var(--travel-sage)]">
                {stayDays} {stayDays === 1 ? 'day' : 'days'}
              </span>
            )}
          </div>
        </div>

        <dl className="space-y-2.5 rounded-2xl border border-white/10 bg-white/4 p-4 text-[13px]">
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-[var(--travel-muted)]">Arrival</dt>
            <dd className="lp-tabular font-mono text-[var(--travel-ink)]">{trip.start_date}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-[var(--travel-muted)]">Departure</dt>
            <dd className="lp-tabular font-mono text-[var(--travel-ink)]">
              {trip.end_date ?? (trip.status === 'active' ? 'Present' : 'Not set')}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <dt className="text-[var(--travel-muted)]">Schengen counting</dt>
            <dd className="text-[var(--travel-ink)]">
              {SCHENGEN_LABELS[trip.schengen_override]}
            </dd>
          </div>
          {trip.lat !== null && trip.lng !== null && (
            <div className="flex items-baseline justify-between gap-3">
              <dt className="text-[var(--travel-muted)]">Coordinates</dt>
              <dd className="lp-tabular font-mono text-[12px] text-[var(--travel-muted)]">
                {trip.lat.toFixed(4)}, {trip.lng.toFixed(4)}
              </dd>
            </div>
          )}
        </dl>

        {/* On-demand notes */}
        <div className="rounded-2xl border border-white/10 bg-white/4 p-4">
          <h4 className="text-[12px] font-semibold uppercase tracking-[0.1em] text-[var(--travel-muted)]">
            Notes
          </h4>
          {notesState.status === 'loading' && (
            <p className="mt-2 text-[13px] text-[var(--travel-muted)]">Loading notes…</p>
          )}
          {notesState.status === 'error' && (
            <p className="mt-2 text-[13px] text-[var(--travel-muted)]">
              Could not load notes right now.
            </p>
          )}
          {notesState.status === 'loaded' && (
            <p className="mt-2 whitespace-pre-wrap break-words text-[14px] leading-relaxed text-[var(--travel-ink)]/90">
              {notesState.notes && notesState.notes.trim().length > 0
                ? notesState.notes
                : 'No notes added.'}
            </p>
          )}
          {notesState.status === 'idle' && (
            <p className="mt-2 text-[13px] text-[var(--travel-muted)]">No notes loaded.</p>
          )}
        </div>

        {/* Inline mark-completed flow for active stays */}
        {completing && trip.status === 'active' && !isArchived && canEdit && (
          <div className="space-y-3 rounded-2xl border border-[var(--travel-sage)]/35 bg-[var(--travel-sage)]/10 p-4">
            <label className="block min-w-0 text-[12px] font-semibold text-[var(--travel-ink)]">
              Departure date
              <input
                type="date"
                aria-label="Completion departure date"
                min={trip.start_date}
                max={today}
                value={departureDate}
                onChange={(event) => {
                  setDepartureDate(event.target.value);
                  setCompleteError(null);
                }}
                className="lp-tabular mt-1.5 block min-h-11 w-full rounded-xl border border-white/18 bg-[#0b1121] px-3 font-mono text-[16px] text-[var(--travel-ink)]"
              />
            </label>
            {completeError && (
              <p role="alert" className="text-[12px] text-[#f4b0a5]">
                {completeError}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={pending}
                onClick={() => setCompleting(false)}
                className="min-h-11 rounded-full border border-white/16 px-4 text-[12px] font-semibold text-[var(--travel-ink)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={pending}
                onClick={() => void handleConfirmComplete()}
                className="min-h-11 rounded-full bg-[var(--travel-sage)] px-4 text-[12px] font-semibold text-[#061816]"
              >
                {pending ? 'Saving…' : 'Confirm completion'}
              </button>
            </div>
          </div>
        )}

        {/* Action controls */}
        {canEdit && (
          <div className="flex flex-wrap gap-2 pt-1">
            {!isArchived && (
              <button
                type="button"
                disabled={pending}
                onClick={() => onEdit(trip.id)}
                className="inline-flex min-h-11 flex-1 items-center justify-center rounded-full bg-[var(--travel-ink)] px-4 text-[13px] font-semibold text-[#070a14] hover:opacity-90 disabled:opacity-40"
              >
                Edit trip
              </button>
            )}

            {trip.status === 'active' && !isArchived && !completing && (
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  setDepartureDate(today >= trip.start_date ? today : trip.start_date);
                  setCompleteError(null);
                  setCompleting(true);
                }}
                className="inline-flex min-h-11 flex-1 items-center justify-center rounded-full border border-[var(--travel-sage)]/50 bg-[var(--travel-sage)]/16 px-4 text-[13px] font-semibold text-[var(--travel-sage)] hover:bg-[var(--travel-sage)]/24 disabled:opacity-40"
              >
                Mark completed
              </button>
            )}

            {trip.status === 'completed' && !isArchived && (
              <button
                type="button"
                disabled={pending}
                onClick={() => onArchiveSingle(trip)}
                className="inline-flex min-h-11 flex-1 items-center justify-center rounded-full border border-white/16 px-4 text-[13px] font-semibold text-[var(--travel-ink)] hover:bg-white/10 disabled:opacity-40"
              >
                Archive stay
              </button>
            )}

            {isArchived && (
              <button
                type="button"
                disabled={pending}
                onClick={() => onUnarchive(trip)}
                className="inline-flex min-h-11 flex-1 items-center justify-center rounded-full bg-[var(--travel-sage)] px-4 text-[13px] font-semibold text-[#061816] hover:opacity-90 disabled:opacity-40"
              >
                Restore from archive
              </button>
            )}

            <button
              type="button"
              disabled={pending}
              onClick={() => onRequestDelete(trip.id)}
              className="inline-flex min-h-11 items-center justify-center rounded-full border border-[#d9705f]/40 px-4 text-[13px] font-semibold text-[#f1a296] hover:bg-[#d9705f]/15 disabled:opacity-40"
            >
              Delete
            </button>
          </div>
        )}

        {isArchived && (
          <p className="text-[12px] text-[var(--travel-muted)]">
            Restore this stay to Active before editing its details.
          </p>
        )}
      </div>
    </section>
  );
}
