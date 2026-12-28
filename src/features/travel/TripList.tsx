'use client';

import type { TravelListMode, TravelTripSummary } from './contracts';
import type { GroupedActiveTrips } from './travelSelectors';

export interface TripListProps {
  mode: TravelListMode;
  groupedActive: GroupedActiveTrips;
  archivedTrips: readonly TravelTripSummary[];
  pendingIds: ReadonlySet<string>;
  canEdit: boolean;
  onChangeMode: (mode: TravelListMode) => void;
  onAddTrip: () => void;
  onInspectTrip: (id: string) => void;
  onEditTrip: (id: string) => void;
  onFocusTrip: (trip: TravelTripSummary) => void;
  onArchiveSingle: (trip: TravelTripSummary) => void;
  onOpenArchiveAll: () => void;
  onUnarchiveTrip: (trip: TravelTripSummary) => void;
  onRequestDelete: (id: string) => void;
  onClose: () => void;
}

function formatDates(trip: TravelTripSummary): string {
  if (trip.status === 'active' && trip.end_date === null) {
    return `${trip.start_date} → Present`;
  }
  if (trip.end_date && trip.end_date !== trip.start_date) {
    return `${trip.start_date} → ${trip.end_date}`;
  }
  return trip.start_date;
}

function TripRow({
  trip,
  pending,
  canEdit,
  isArchived,
  onInspect,
  onEdit,
  onFocus,
  onArchive,
  onUnarchive,
  onDelete,
}: {
  trip: TravelTripSummary;
  pending: boolean;
  canEdit: boolean;
  isArchived: boolean;
  onInspect: () => void;
  onEdit: () => void;
  onFocus: () => void;
  onArchive: () => void;
  onUnarchive: () => void;
  onDelete: () => void;
}) {
  const location = trip.city ? `${trip.city}, ${trip.country_name}` : trip.country_name;

  return (
    <li className="rounded-2xl border border-white/10 bg-white/4 p-3.5">
      <div className="flex items-start justify-between gap-2">
        <button
          type="button"
          onClick={onInspect}
          className="min-w-0 flex-1 text-left"
        >
          <p className="truncate text-[14px] font-semibold text-[var(--travel-ink)]">
            {location}
          </p>
          <p className="lp-tabular mt-0.5 font-mono text-[12px] text-[var(--travel-muted)]">
            {formatDates(trip)}
          </p>
        </button>

        {pending && (
          <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-semibold text-[var(--travel-muted)]">
            Saving…
          </span>
        )}
      </div>

      <div className="mt-2.5 flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={onFocus}
          aria-label={`View ${location} on globe`}
          className="inline-flex min-h-10 items-center justify-center rounded-full border border-white/14 px-3 text-[12px] font-medium text-[var(--travel-ink)] hover:bg-white/10"
        >
          Globe
        </button>

        <button
          type="button"
          onClick={onInspect}
          aria-label={`Inspect ${location}`}
          className="inline-flex min-h-10 items-center justify-center rounded-full border border-white/14 px-3 text-[12px] font-medium text-[var(--travel-ink)] hover:bg-white/10"
        >
          Details
        </button>

        {!isArchived && canEdit && (
          <button
            type="button"
            disabled={pending}
            onClick={onEdit}
            aria-label={`Edit ${location}`}
            className="inline-flex min-h-10 items-center justify-center rounded-full border border-white/14 px-3 text-[12px] font-medium text-[var(--travel-ink)] hover:bg-white/10 disabled:opacity-40"
          >
            Edit
          </button>
        )}

        {!isArchived && trip.status === 'completed' && canEdit && (
          <button
            type="button"
            disabled={pending}
            onClick={onArchive}
            aria-label={`Archive ${location}`}
            className="inline-flex min-h-10 items-center justify-center rounded-full border border-white/14 px-3 text-[12px] font-medium text-[var(--travel-muted)] hover:bg-white/10 hover:text-[var(--travel-ink)] disabled:opacity-40"
          >
            Archive
          </button>
        )}

        {isArchived && canEdit && (
          <button
            type="button"
            disabled={pending}
            onClick={onUnarchive}
            aria-label={`Restore ${location}`}
            className="inline-flex min-h-10 items-center justify-center rounded-full border border-[var(--travel-sage)]/45 bg-[var(--travel-sage)]/14 px-3 text-[12px] font-semibold text-[var(--travel-sage)] hover:bg-[var(--travel-sage)]/22 disabled:opacity-40"
          >
            Restore
          </button>
        )}

        {canEdit && (
          <button
            type="button"
            disabled={pending}
            onClick={onDelete}
            aria-label={`Delete ${location}`}
            className="inline-flex min-h-10 items-center justify-center rounded-full border border-[#d9705f]/35 px-3 text-[12px] font-medium text-[#f1a296] hover:bg-[#d9705f]/15 disabled:opacity-40"
          >
            Delete
          </button>
        )}
      </div>
    </li>
  );
}

export function TripList({
  mode,
  groupedActive,
  archivedTrips,
  pendingIds,
  canEdit,
  onChangeMode,
  onAddTrip,
  onInspectTrip,
  onEditTrip,
  onFocusTrip,
  onArchiveSingle,
  onOpenArchiveAll,
  onUnarchiveTrip,
  onRequestDelete,
  onClose,
}: TripListProps) {
  const activeCount =
    groupedActive.current.length +
    groupedActive.upcoming.length +
    groupedActive.completed.length;

  return (
    <section
      aria-label="Manage trips"
      data-testid="travel-trip-list"
      className="flex h-full min-h-0 flex-col"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 px-5 pb-3 pt-4">
        <h2 className="text-[17px] font-semibold tracking-[-0.015em] text-[var(--travel-ink)]">
          Trips
        </h2>
        <div className="flex items-center gap-2">
          {canEdit && (
            <button
              type="button"
              onClick={onAddTrip}
              className="inline-flex min-h-11 items-center justify-center rounded-full bg-[var(--travel-sage)] px-4 text-[12px] font-semibold text-[#061816] hover:opacity-90"
            >
              + Add
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close trip manager"
            className="inline-flex min-h-11 items-center justify-center rounded-full border border-white/15 bg-white/6 px-3.5 text-[12px] font-semibold text-[var(--travel-ink)] hover:bg-white/12"
          >
            Done
          </button>
        </div>
      </div>

      {/* Active / Archived toggle */}
      <div className="shrink-0 px-5 pt-3">
        <div
          role="tablist"
          aria-label="Trip archive view"
          className="grid grid-cols-2 gap-1 rounded-2xl bg-white/8 p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'active'}
            onClick={() => onChangeMode('active')}
            className={`min-h-11 rounded-xl text-[13px] font-semibold transition-colors ${
              mode === 'active'
                ? 'bg-[var(--travel-ink)] text-[#070a14]'
                : 'text-[var(--travel-muted)] hover:text-[var(--travel-ink)]'
            }`}
          >
            Active ({activeCount})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'archived'}
            onClick={() => onChangeMode('archived')}
            className={`min-h-11 rounded-xl text-[13px] font-semibold transition-colors ${
              mode === 'archived'
                ? 'bg-[var(--travel-ink)] text-[#070a14]'
                : 'text-[var(--travel-muted)] hover:text-[var(--travel-ink)]'
            }`}
          >
            Archived ({archivedTrips.length})
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 py-4">
        {mode === 'active' ? (
          activeCount === 0 ? (
            <div className="rounded-2xl border border-white/10 bg-white/4 px-4 py-8 text-center">
              <p className="text-[14px] font-medium text-[var(--travel-ink)]">
                No active trips yet
              </p>
              <p className="mt-1 text-[12px] text-[var(--travel-muted)]">
                Record your journeys to illuminate them on the globe.
              </p>
              {canEdit && (
                <button
                  type="button"
                  onClick={onAddTrip}
                  className="mt-4 inline-flex min-h-11 items-center justify-center rounded-full bg-[var(--travel-sage)] px-5 text-[13px] font-semibold text-[#061816]"
                >
                  Add your first trip
                </button>
              )}
            </div>
          ) : (
            <>
              {groupedActive.current.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--travel-sage)]">
                    Current
                  </h3>
                  <ul className="space-y-2">
                    {groupedActive.current.map((trip) => (
                      <TripRow
                        key={trip.id}
                        trip={trip}
                        pending={pendingIds.has(trip.id)}
                        canEdit={canEdit}
                        isArchived={false}
                        onInspect={() => onInspectTrip(trip.id)}
                        onEdit={() => onEditTrip(trip.id)}
                        onFocus={() => onFocusTrip(trip)}
                        onArchive={() => onArchiveSingle(trip)}
                        onUnarchive={() => onUnarchiveTrip(trip)}
                        onDelete={() => onRequestDelete(trip.id)}
                      />
                    ))}
                  </ul>
                </div>
              )}

              {groupedActive.upcoming.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--travel-honey)]">
                    Upcoming
                  </h3>
                  <ul className="space-y-2">
                    {groupedActive.upcoming.map((trip) => (
                      <TripRow
                        key={trip.id}
                        trip={trip}
                        pending={pendingIds.has(trip.id)}
                        canEdit={canEdit}
                        isArchived={false}
                        onInspect={() => onInspectTrip(trip.id)}
                        onEdit={() => onEditTrip(trip.id)}
                        onFocus={() => onFocusTrip(trip)}
                        onArchive={() => onArchiveSingle(trip)}
                        onUnarchive={() => onUnarchiveTrip(trip)}
                        onDelete={() => onRequestDelete(trip.id)}
                      />
                    ))}
                  </ul>
                </div>
              )}

              {groupedActive.completed.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[var(--travel-muted)]">
                      Completed
                    </h3>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={onOpenArchiveAll}
                        className="inline-flex min-h-9 items-center rounded-full border border-white/14 px-3 text-[11px] font-semibold text-[var(--travel-ink)] hover:bg-white/10"
                      >
                        Archive completed trips
                      </button>
                    )}
                  </div>
                  <ul className="space-y-2">
                    {groupedActive.completed.map((trip) => (
                      <TripRow
                        key={trip.id}
                        trip={trip}
                        pending={pendingIds.has(trip.id)}
                        canEdit={canEdit}
                        isArchived={false}
                        onInspect={() => onInspectTrip(trip.id)}
                        onEdit={() => onEditTrip(trip.id)}
                        onFocus={() => onFocusTrip(trip)}
                        onArchive={() => onArchiveSingle(trip)}
                        onUnarchive={() => onUnarchiveTrip(trip)}
                        onDelete={() => onRequestDelete(trip.id)}
                      />
                    ))}
                  </ul>
                </div>
              )}
            </>
          )
        ) : archivedTrips.length === 0 ? (
          <div className="rounded-2xl border border-white/10 bg-white/4 px-4 py-8 text-center">
            <p className="text-[13px] text-[var(--travel-muted)]">
              Completed trips you archive will appear here
            </p>
          </div>
        ) : (
          <ul className="space-y-2" aria-label="Archived trips">
            {archivedTrips.map((trip) => (
              <TripRow
                key={trip.id}
                trip={trip}
                pending={pendingIds.has(trip.id)}
                canEdit={canEdit}
                isArchived={true}
                onInspect={() => onInspectTrip(trip.id)}
                onEdit={() => onEditTrip(trip.id)}
                onFocus={() => onFocusTrip(trip)}
                onArchive={() => onArchiveSingle(trip)}
                onUnarchive={() => onUnarchiveTrip(trip)}
                onDelete={() => onRequestDelete(trip.id)}
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
