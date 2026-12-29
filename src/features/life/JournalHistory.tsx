'use client';

import { useEffect, useMemo, type RefObject } from 'react';
import { formatJournalFullDate, formatMonthTitle, type JournalMonth } from './journalCalendar';
import { filterJournal } from './journalFilter';
import type { JournalEntry, JournalMode } from './types';
import type { DashboardLoadStatus } from './useJournalDashboard';

/**
 * Intentionally read-only journal card contract.
 * No edit, delete, or sharing mutation props exist on history cards.
 */
interface JournalEntryCardProps {
  entry: JournalEntry;
  mode: JournalMode;
}

export function JournalEntryCard({ entry, mode }: JournalEntryCardProps) {
  const formattedDate = formatJournalFullDate(entry.entry_date);
  const hasTitle = entry.title.trim().length > 0;

  return (
    <article className="lp-journal-card p-4 sm:p-5">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="break-words text-base font-semibold leading-snug text-[var(--lp-sheet-ink)]">
            {hasTitle ? entry.title : formattedDate}
          </h3>
          {hasTitle && (
            <p className="mt-0.5 text-xs text-[var(--lp-sheet-muted)]">{formattedDate}</p>
          )}
        </div>
        {mode === 'self' && entry.is_shared && (
          <span className="inline-flex shrink-0 items-center rounded-full border border-[var(--lp-accent-honey)]/45 bg-[var(--lp-accent-honey)]/15 px-2.5 py-0.5 text-[11px] font-semibold text-[var(--lp-sheet-ink)]">
            Shared
          </span>
        )}
      </header>

      <p className="lp-journal-entry-body mt-3 text-base leading-relaxed text-[var(--lp-sheet-ink)]">
        {entry.body}
      </p>

      {entry.tags.length > 0 && (
        <ul aria-label="Entry tags" className="mt-3 flex flex-wrap gap-1.5">
          {entry.tags.map((tag) => (
            <li
              key={tag}
              className="rounded-full bg-[var(--lp-sheet-card)] px-2.5 py-0.5 text-xs font-medium text-[var(--lp-sheet-muted)]"
            >
              #{tag}
            </li>
          ))}
        </ul>
      )}
    </article>
  );
}

function monthFromKey(monthKey: string): JournalMonth {
  return {
    year: Number(monthKey.slice(0, 4)),
    month: Number(monthKey.slice(5, 7)),
  };
}

export interface JournalHistoryProps {
  mode: JournalMode;
  entries: readonly JournalEntry[];
  historyStatus: DashboardLoadStatus;
  historyError: string | null;
  revoked: boolean;
  loadingMore: boolean;
  loadingAllForSearch: boolean;
  hasMore: boolean;
  selectedDay: string | null;
  selectedMonth: string | null;
  partnerPrivateOnlyDay: boolean;
  search: string;
  activeTag: string | null;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onSearchChange: (value: string) => void;
  onTagChange: (tag: string | null) => void;
  onClearDateFilter: () => void;
  onLoadMore: () => void;
  onEnsureAllLoaded: () => void;
  onRetry: () => void;
}

export function JournalHistory({
  mode,
  entries,
  historyStatus,
  historyError,
  revoked,
  loadingMore,
  loadingAllForSearch,
  hasMore,
  selectedDay,
  selectedMonth,
  partnerPrivateOnlyDay,
  search,
  activeTag,
  headingRef,
  onSearchChange,
  onTagChange,
  onClearDateFilter,
  onLoadMore,
  onEnsureAllLoaded,
  onRetry,
}: JournalHistoryProps) {
  const isFilteringText = mode === 'self' && (search.trim().length > 0 || activeTag !== null);

  useEffect(() => {
    if (isFilteringText && hasMore && !loadingAllForSearch) {
      onEnsureAllLoaded();
    }
  }, [hasMore, isFilteringText, loadingAllForSearch, onEnsureAllLoaded]);

  const tags = useMemo(() => {
    if (mode !== 'self') return [];
    return [...new Set(entries.flatMap((entry) => entry.tags))].sort();
  }, [entries, mode]);

  const effectiveTag = activeTag && tags.includes(activeTag) ? activeTag : null;
  const visibleEntries = useMemo(
    () => (mode === 'self' ? filterJournal(entries, search, effectiveTag) : [...entries]),
    [effectiveTag, entries, mode, search],
  );

  const hasDateFilter = Boolean(selectedDay || selectedMonth);
  const filterDescription = selectedDay
    ? formatJournalFullDate(selectedDay)
    : selectedMonth
      ? formatMonthTitle(monthFromKey(selectedMonth))
      : null;

  let emptyCopy = 'A quiet place for your thoughts.';
  if (partnerPrivateOnlyDay) {
    emptyCopy = 'There’s an entry on this day, but it hasn’t been shared.';
  } else if (selectedDay) {
    emptyCopy = 'No entries for this day.';
  } else if (selectedMonth) {
    emptyCopy = 'No entries for this month.';
  } else if (isFilteringText) {
    emptyCopy = 'Nothing matches.';
  } else if (mode === 'partner') {
    emptyCopy = 'No shared entries yet.';
  }

  return (
    <section aria-label={mode === 'self' ? 'Journal history' : 'Shared entries'} className="space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="text-base font-semibold tracking-[-0.015em] text-[var(--lp-sheet-ink)] outline-none"
        >
          {mode === 'self' ? 'History' : 'Shared entries'}
        </h2>
        {hasDateFilter && (
          <button
            type="button"
            onClick={onClearDateFilter}
            className="lp-journal-pill inline-flex min-h-11 items-center px-3.5 text-xs font-semibold transition-opacity hover:opacity-85 sm:min-h-10"
          >
            Show all entries
          </button>
        )}
      </div>

      {filterDescription && (
        <p className="text-xs font-medium text-[var(--lp-sheet-muted)]">
          Showing {filterDescription}
        </p>
      )}

      {mode === 'self' && (entries.length > 0 || search.length > 0) && (
        <div className="space-y-2.5">
          <input
            type="search"
            value={search}
            placeholder="Search your journal"
            aria-label="Search your journal"
            onChange={(event) => onSearchChange(event.target.value)}
            className="lp-journal-search"
          />
          {tags.length > 0 && (
            <div role="group" aria-label="Filter by tag" className="flex flex-wrap gap-1.5">
              {tags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  aria-pressed={tag === effectiveTag}
                  onClick={() => onTagChange(tag === effectiveTag ? null : tag)}
                  className={`min-h-11 rounded-full px-3 text-xs font-semibold transition-colors sm:min-h-9 ${
                    tag === effectiveTag
                      ? 'bg-[var(--lp-cream)] text-[var(--lp-espresso)] ring-1 ring-[var(--lp-sheet-border)]'
                      : 'bg-[var(--lp-sheet-card)] text-[var(--lp-sheet-muted)] hover:text-[var(--lp-sheet-ink)]'
                  }`}
                >
                  #{tag}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {loadingAllForSearch && (
        <p role="status" className="text-xs text-[var(--lp-sheet-muted)]">
          Loading entries…
        </p>
      )}

      {historyStatus === 'loading' && (
        <p role="status" className="py-8 text-center text-sm text-[var(--lp-sheet-muted)]">
          Loading entries…
        </p>
      )}

      {historyStatus === 'error' && (
        <div role="alert" className="lp-journal-card p-5 text-center">
          <p className="text-sm text-[var(--lp-sheet-ink)]">
            {historyError ?? 'We couldn’t load this journal. Please try again.'}
          </p>
          {!revoked && (
            <button
              type="button"
              onClick={onRetry}
              className="mt-3 inline-flex min-h-11 items-center justify-center rounded-full bg-[var(--lp-cream)] px-5 text-sm font-semibold text-[var(--lp-espresso)] transition-opacity hover:opacity-90"
            >
              Try again
            </button>
          )}
        </div>
      )}

      {historyStatus === 'ready' && visibleEntries.length === 0 && (
        <div className="lp-journal-card px-5 py-8 text-center">
          <p className="text-sm leading-relaxed text-[var(--lp-sheet-muted)]">{emptyCopy}</p>
        </div>
      )}

      {historyStatus === 'ready' && visibleEntries.length > 0 && (
        <ul className="space-y-3">
          {visibleEntries.map((entry) => (
            <li key={entry.id}>
              <JournalEntryCard entry={entry} mode={mode} />
            </li>
          ))}
        </ul>
      )}

      {historyStatus === 'ready' && historyError && !revoked && (
        <div role="alert" className="lp-journal-card p-4 text-center">
          <p className="text-xs text-[var(--lp-sheet-muted)]">{historyError}</p>
        </div>
      )}

      {historyStatus === 'ready' && hasMore && !isFilteringText && (
        <div className="pt-1 text-center">
          <button
            type="button"
            disabled={loadingMore}
            onClick={onLoadMore}
            className="lp-journal-pill inline-flex min-h-11 items-center justify-center px-5 text-sm font-semibold transition-opacity hover:opacity-85 disabled:opacity-50"
          >
            {loadingMore ? 'Loading…' : 'Load earlier entries'}
          </button>
        </div>
      )}
    </section>
  );
}
