'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CloseIcon } from '@/hud/icons';
import { useVisualViewportInset } from '@/hud/useVisualViewportInset';
import { JournalMonthCalendar, JournalYearCalendar } from './JournalCalendar';
import { formatMonthKey, monthFromDateKey, type JournalDateKey, type JournalMonth } from './journalCalendar';
import { JournalHistory } from './JournalHistory';
import { today } from './panelKit';
import type { JournalMode } from './types';
import { useJournalDashboard } from './useJournalDashboard';

export interface JournalDashboardProps {
  mode: JournalMode;
  viewerId: string | null;
  spaceId: string | null;
  targetUserId: string | null;
  nickname: string;
  onClose: () => void;
}

function BackArrowIcon({ size = 18 }: { size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className="shrink-0"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m15 18-6-6 6-6" />
    </svg>
  );
}

function pluralize(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * Shared fullscreen journal dashboard parameterized by `mode` ('self' | 'partner').
 * Mounted via body portal using a native modal `<dialog>` for focus trapping and
 * world/HUD gesture isolation on iOS standalone PWAs and desktop browsers.
 */
export function JournalDashboard({
  mode,
  viewerId,
  spaceId,
  targetUserId,
  nickname,
  onClose,
}: JournalDashboardProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const backButtonRef = useRef<HTMLButtonElement | null>(null);
  const yearTriggerRef = useRef<HTMLButtonElement | null>(null);
  const historyHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const handledEscapeRef = useRef(false);
  const titleId = useId();
  const privateDaysHintId = useId();

  const todayKey = today();
  const currentDeviceMonth = monthFromDateKey(todayKey);

  const [view, setView] = useState<'dashboard' | 'year'>('dashboard');
  const [visibleMonth, setVisibleMonth] = useState<JournalMonth>(currentDeviceMonth);
  const [visibleYear, setVisibleYear] = useState<number>(currentDeviceMonth.year);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [selectedMonth, setSelectedMonth] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [activeTag, setActiveTag] = useState<string | null>(null);

  const keyboardInset = useVisualViewportInset();

  // Reset local navigation/filters whenever the target journal changes.
  const targetResetKey = `${mode}:${viewerId ?? ''}:${spaceId ?? ''}:${targetUserId ?? ''}`;
  const [lastResetKey, setLastResetKey] = useState(targetResetKey);
  if (lastResetKey !== targetResetKey) {
    setLastResetKey(targetResetKey);
    setView('dashboard');
    setVisibleMonth(currentDeviceMonth);
    setVisibleYear(currentDeviceMonth.year);
    setSelectedDay(null);
    setSelectedMonth(null);
    setSearch('');
    setActiveTag(null);
  }

  const dashboard = useJournalDashboard({
    mode,
    viewerId,
    spaceId,
    targetUserId,
    selectedDay,
    selectedMonth,
  });

  const handleBack = useCallback(() => {
    if (view === 'year') {
      setView('dashboard');
      requestAnimationFrame(() => yearTriggerRef.current?.focus({ preventScroll: true }));
      return;
    }
    onClose();
  }, [onClose, view]);

  // Open as native modal dialog and restore opener focus before removal.
  useLayoutEffect(() => {
    const opener = document.activeElement;
    const dialog = dialogRef.current;
    if (dialog) {
      if (typeof dialog.showModal === 'function') {
        try {
          if (!dialog.open) dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      } else {
        dialog.setAttribute('open', '');
      }
    }
    backButtonRef.current?.focus({ preventScroll: true });
    return () => {
      if (dialog) {
        if (typeof dialog.close === 'function') {
          try {
            if (dialog.open) dialog.close();
          } catch {
            dialog.removeAttribute('open');
          }
        } else {
          dialog.removeAttribute('open');
        }
      }
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  // Capture Escape so year-view returns to dashboard and dashboard returns to submenu
  // without leaking Escape to GlassDrawer underneath or double-firing with native cancel.
  useEffect(() => {
    function onWindowKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      handledEscapeRef.current = true;
      queueMicrotask(() => {
        handledEscapeRef.current = false;
      });
      handleBack();
    }
    window.addEventListener('keydown', onWindowKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onWindowKeyDown, { capture: true });
  }, [handleBack]);

  function openYearView() {
    if (!dashboard.overview) return;
    setVisibleYear(visibleMonth.year);
    setView('year');
  }

  function handleSelectDayFromMonth(day: JournalDateKey) {
    setSelectedMonth(null);
    setSelectedDay((prev) => (prev === day ? null : day));
    historyHeadingRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }

  function handleSelectMonthFromYear(month: JournalMonth) {
    setVisibleMonth(month);
    setVisibleYear(month.year);
    setSelectedDay(null);
    setSelectedMonth(formatMonthKey(month));
    setView('dashboard');
    requestAnimationFrame(() => yearTriggerRef.current?.focus({ preventScroll: true }));
  }

  function handleSelectDayFromYear(day: JournalDateKey) {
    const nextMonth = monthFromDateKey(day);
    setVisibleMonth(nextMonth);
    setVisibleYear(nextMonth.year);
    setSelectedMonth(null);
    setSelectedDay(day);
    setView('dashboard');
    requestAnimationFrame(() => yearTriggerRef.current?.focus({ preventScroll: true }));
  }

  function handleJumpTodayInYear() {
    setVisibleYear(currentDeviceMonth.year);
    setVisibleMonth(currentDeviceMonth);
  }

  const dashboardTitle = mode === 'self' ? 'My Journal' : `${nickname}'s Journal`;
  const headerTitle = view === 'year' ? 'Year calendar' : dashboardTitle;
  const backLabel = view === 'year' ? 'Back to journal history' : 'Back to Journal';
  const partnerPrivateOnlyDay =
    mode === 'partner' &&
    Boolean(selectedDay) &&
    dashboard.overviewStatus === 'ready' &&
    dashboard.overview?.days.get(selectedDay!) === 'private';

  return createPortal(
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      data-testid="journal-dashboard"
      data-mode={mode}
      onCancel={(event) => {
        event.preventDefault();
        if (handledEscapeRef.current) return;
        handleBack();
      }}
      onKeyDown={(event) => event.stopPropagation()}
      onKeyUp={(event) => event.stopPropagation()}
      className="lp-journal-dashboard fixed inset-0 z-50"
    >
      <div className="lp-journal-layout">
        <header className="lp-glass-panel lp-journal-header">
          <div className="mx-auto flex max-w-[760px] items-center gap-2">
            <button
              ref={backButtonRef}
              type="button"
              onClick={handleBack}
              aria-label={backLabel}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--lp-glass-ink)] transition-colors hover:bg-[var(--lp-glass-wash)]"
            >
              <BackArrowIcon size={20} />
            </button>

            <h1
              id={titleId}
              className="min-w-0 flex-1 line-clamp-2 break-words text-[22px] font-semibold leading-tight tracking-[-0.02em] text-[var(--lp-glass-ink)] sm:text-[24px]"
            >
              {headerTitle}
            </h1>

            {view === 'year' ? (
              <span className="lp-tabular shrink-0 rounded-full border border-[var(--lp-glass-border)] bg-[var(--lp-glass-wash)] px-3 py-1 text-xs font-semibold text-[var(--lp-glass-ink)]">
                {visibleYear}
              </span>
            ) : (
              <button
                type="button"
                onClick={onClose}
                aria-label={`Close ${dashboardTitle}`}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[var(--lp-glass-muted)] transition-colors hover:bg-[var(--lp-glass-wash)] hover:text-[var(--lp-glass-ink)]"
              >
                <CloseIcon size={18} />
              </button>
            )}
          </div>
        </header>

        {view === 'year' && dashboard.overview ? (
          <JournalYearCalendar
            mode={mode}
            year={visibleYear}
            initialMonth={visibleMonth.month}
            todayKey={todayKey}
            overview={dashboard.overview}
            selectedDay={selectedDay}
            onChangeYear={setVisibleYear}
            onJumpToday={handleJumpTodayInYear}
            onSelectMonth={handleSelectMonthFromYear}
            onSelectDay={handleSelectDayFromYear}
          />
        ) : (
          <div
            className="lp-journal-scroll pt-4"
            style={
              keyboardInset > 0
                ? { paddingBottom: `calc(env(safe-area-inset-bottom, 0px) + ${keyboardInset + 24}px)` }
                : undefined
            }
          >
            <div className="mx-auto max-w-[760px] space-y-5">
              {/* Summary pills */}
              {dashboard.overviewStatus === 'ready' && dashboard.overview && (
                <div
                  role="status"
                  aria-label="Journal summary"
                  className="flex flex-wrap items-center gap-2"
                >
                  {mode === 'self' ? (
                    <>
                      <span className="lp-journal-pill lp-tabular inline-flex min-h-9 items-center px-3.5 text-[13px] font-semibold">
                        {pluralize(dashboard.overview.totalEntries ?? 0, 'entry', 'entries')}
                      </span>
                      <span className="lp-journal-pill lp-tabular inline-flex min-h-9 items-center gap-1.5 px-3.5 text-[13px] font-semibold">
                        <span
                          aria-hidden="true"
                          className="h-2 w-2 rotate-45 bg-[var(--lp-accent-honey)]"
                        />
                        {dashboard.overview.sharedCount} shared
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="lp-journal-pill lp-tabular inline-flex min-h-9 items-center gap-1.5 px-3.5 text-[13px] font-semibold">
                        <span
                          aria-hidden="true"
                          className="h-2 w-2 rotate-45 bg-[var(--lp-accent-honey)]"
                        />
                        {pluralize(dashboard.overview.sharedCount, 'shared entry', 'shared entries')}
                      </span>
                      <span
                        aria-describedby={privateDaysHintId}
                        className="lp-journal-pill lp-tabular inline-flex min-h-9 items-center gap-1.5 px-3.5 text-[13px] font-semibold text-[var(--lp-sheet-muted)]"
                      >
                        <span
                          aria-hidden="true"
                          className="h-2 w-2 rounded-full bg-[var(--lp-accent-sage)]"
                        />
                        {pluralize(dashboard.overview.privateDayCount, 'private day', 'private days')}
                      </span>
                      <span id={privateDaysHintId} className="sr-only">
                        Counts days with only unshared entries, not total private entries.
                      </span>
                    </>
                  )}
                </div>
              )}

              {/* Current-month 7-column calendar */}
              <JournalMonthCalendar
                mode={mode}
                month={visibleMonth}
                todayKey={todayKey}
                overview={dashboard.overview}
                overviewStatus={dashboard.overviewStatus}
                overviewError={dashboard.overviewError}
                revoked={dashboard.revoked}
                selectedDay={selectedDay}
                yearTriggerRef={yearTriggerRef}
                onOpenYear={openYearView}
                onSelectDay={handleSelectDayFromMonth}
                onRetry={dashboard.retryOverview}
              />

              {/* Read-only reverse-chronological history */}
              <JournalHistory
                mode={mode}
                entries={dashboard.entries}
                historyStatus={dashboard.historyStatus}
                historyError={dashboard.historyError}
                revoked={dashboard.revoked}
                loadingMore={dashboard.loadingMore}
                loadingAllForSearch={dashboard.loadingAllForSearch}
                hasMore={dashboard.hasMore}
                selectedDay={selectedDay}
                selectedMonth={selectedMonth}
                partnerPrivateOnlyDay={partnerPrivateOnlyDay}
                search={search}
                activeTag={activeTag}
                headingRef={historyHeadingRef}
                onSearchChange={setSearch}
                onTagChange={setActiveTag}
                onClearDateFilter={() => {
                  setSelectedDay(null);
                  setSelectedMonth(null);
                }}
                onLoadMore={() => void dashboard.loadMore()}
                onEnsureAllLoaded={() => void dashboard.ensureAllLoaded()}
                onRetry={dashboard.retryHistory}
              />
            </div>
          </div>
        )}
      </div>
    </dialog>,
    document.body,
  );
}
