'use client';

export interface ArchiveConfirmationProps {
  count: number;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ArchiveConfirmation({
  count,
  busy,
  onCancel,
  onConfirm,
}: ArchiveConfirmationProps) {
  const stayWord = count === 1 ? 'stay' : 'stays';

  return (
    <section
      aria-label="Archive completed trips confirmation"
      data-testid="travel-archive-confirmation"
      className="flex h-full flex-col justify-between p-5"
    >
      <div>
        <h2 className="text-[18px] font-semibold tracking-[-0.015em] text-[var(--travel-ink)]">
          Archive completed trips?
        </h2>

        <p className="mt-3 text-[14px] leading-relaxed text-[var(--travel-ink)]/92">
          Move{' '}
          <strong className="lp-tabular font-mono font-semibold text-[var(--travel-sage)]">
            {count}
          </strong>{' '}
          completed {stayWord} to Archived.
        </p>

        <p className="mt-2 text-[13px] leading-relaxed text-[var(--travel-muted)]">
          They will remain on your globe and continue to count toward your statistics.
        </p>
      </div>

      <div className="mt-6 flex items-center justify-end gap-2.5">
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="inline-flex min-h-11 items-center justify-center rounded-full border border-white/18 bg-white/6 px-5 text-[13px] font-semibold text-[var(--travel-ink)] transition-colors hover:bg-white/12 disabled:opacity-45"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={busy || count === 0}
          onClick={onConfirm}
          className="inline-flex min-h-11 items-center justify-center rounded-full bg-[var(--travel-sage)] px-5 text-[13px] font-semibold text-[#061816] transition-opacity hover:opacity-90 disabled:opacity-45"
        >
          {busy ? 'Archiving…' : 'Archive'}
        </button>
      </div>
    </section>
  );
}
