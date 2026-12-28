'use client';

import Link from 'next/link';

export interface TravelMenuProps {
  canEdit: boolean;
  eligibleArchiveCount: number;
  archivedCount: number;
  statsHidden: boolean;
  autoRotate: boolean;
  reducedMotion: boolean;
  onAddTrip: () => void;
  onManageTrips: () => void;
  onOpenStatistics: () => void;
  onOpenArchiveConfirmation: () => void;
  onOpenArchivedTrips: () => void;
  onToggleStatsVisibility: () => void;
  onToggleAutoRotate: () => void;
  onResetGlobeView: () => void;
  onClose: () => void;
}

const MENU_ROW =
  'flex min-h-12 w-full items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5 text-left text-[14px] font-medium text-[var(--travel-ink)] transition-colors enabled:hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-40';

export function TravelMenu({
  canEdit,
  eligibleArchiveCount,
  archivedCount,
  statsHidden,
  autoRotate,
  reducedMotion,
  onAddTrip,
  onManageTrips,
  onOpenStatistics,
  onOpenArchiveConfirmation,
  onOpenArchivedTrips,
  onToggleStatsVisibility,
  onToggleAutoRotate,
  onResetGlobeView,
  onClose,
}: TravelMenuProps) {
  const archiveDisabled = !canEdit || eligibleArchiveCount === 0;

  return (
    <section
      aria-label="Travel Planet menu"
      data-testid="travel-menu"
      className="flex h-full min-h-0 flex-col"
    >
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 px-5 pb-3 pt-4">
        <h2 className="text-[17px] font-semibold tracking-[-0.015em] text-[var(--travel-ink)]">
          Travel Planet
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Travel menu"
          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border border-white/15 bg-white/6 px-3.5 text-[12px] font-semibold text-[var(--travel-ink)] hover:bg-white/12"
        >
          Close
        </button>
      </div>

      <nav
        aria-label="Travel actions"
        className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain px-3 py-3"
      >
        <button
          type="button"
          disabled={!canEdit}
          onClick={onAddTrip}
          className={MENU_ROW}
        >
          <span>Add trip</span>
          {!canEdit && (
            <span className="text-[11px] text-[var(--travel-muted)]">Read-only</span>
          )}
        </button>

        <button type="button" onClick={onManageTrips} className={MENU_ROW}>
          <span>Manage trips</span>
        </button>

        <button type="button" onClick={onOpenStatistics} className={MENU_ROW}>
          <span>Travel statistics</span>
        </button>

        <hr className="my-2 border-white/10" />

        <button
          type="button"
          disabled={archiveDisabled}
          onClick={onOpenArchiveConfirmation}
          className={MENU_ROW}
        >
          <span>Archive completed trips</span>
          {eligibleArchiveCount > 0 && (
            <span className="lp-tabular rounded-full bg-white/12 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--travel-ink)]">
              {eligibleArchiveCount}
            </span>
          )}
        </button>

        <button type="button" onClick={onOpenArchivedTrips} className={MENU_ROW}>
          <span>Archived trips</span>
          {archivedCount > 0 && (
            <span className="lp-tabular font-mono text-[12px] text-[var(--travel-muted)]">
              {archivedCount}
            </span>
          )}
        </button>

        <hr className="my-2 border-white/10" />

        <button type="button" onClick={onToggleStatsVisibility} className={MENU_ROW}>
          <span>{statsHidden ? 'Show statistics' : 'Hide statistics'}</span>
        </button>

        <button
          type="button"
          disabled={reducedMotion}
          onClick={onToggleAutoRotate}
          className={MENU_ROW}
        >
          <span>{autoRotate ? 'Pause rotation' : 'Resume rotation'}</span>
        </button>

        <button type="button" onClick={onResetGlobeView} className={MENU_ROW}>
          <span>Reset globe view</span>
        </button>

        <hr className="my-2 border-white/10" />

        <Link
          href="/"
          replace
          prefetch={false}
          className="flex min-h-12 w-full items-center justify-between gap-3 rounded-2xl px-3.5 py-2.5 text-left text-[14px] font-medium text-[var(--travel-ink)] transition-colors hover:bg-white/10"
        >
          <span>Return to Sunlit</span>
        </Link>
      </nav>
    </section>
  );
}
