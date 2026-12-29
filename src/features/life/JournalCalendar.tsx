'use client';

import { useEffect, useMemo, useRef, type KeyboardEvent, type RefObject } from 'react';
import {
  buildJournalMonth,
  buildJournalYear,
  formatJournalFullDate,
  formatMonthName,
  formatMonthTitle,
  statusAccessibleLabel,
  WEEKDAY_LABELS,
  type JournalDateKey,
  type JournalDayCell,
  type JournalMonth,
  type JournalMonthGrid,
} from './journalCalendar';
import type { JournalCalendarStatus, JournalMode, JournalOverview } from './types';
import type { DashboardLoadStatus } from './useJournalDashboard';

function ChevronRightIcon({ size = 16 }: { size?: number }) {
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
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

function ChevronLeftIcon({ size = 16 }: { size?: number }) {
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

/**
 * Distinct non-color-only status indicators across month and year calendars:
 * - shared: gold diamond
 * - private (self): filled sage circle
 * - private (partner): sage lock-circle
 * - not_entered: muted hollow ring
 */
export function JournalStatusMarker({
  status,
  mode,
  compact = false,
}: {
  status: JournalCalendarStatus;
  mode: JournalMode;
  compact?: boolean;
}) {
  const size = compact ? 10 : 12;

  if (status === 'shared') {
    return (
      <svg
        aria-hidden="true"
        width={size}
        height={size}
        viewBox="0 0 12 12"
        className="shrink-0 text-[var(--lp-accent-honey)]"
      >
        <polygon points="6,1 11,6 6,11 1,6" fill="currentColor" />
      </svg>
    );
  }

  if (status === 'private') {
    if (mode === 'partner') {
      return (
        <svg
          aria-hidden="true"
          width={size}
          height={size}
          viewBox="0 0 12 12"
          fill="none"
          className="shrink-0 text-[var(--lp-accent-sage)]"
        >
          <circle cx="6" cy="6" r="5" stroke="currentColor" strokeWidth="1.4" />
          <rect x="3.8" y="5.6" width="4.4" height="3.2" rx="0.8" fill="currentColor" />
          <path d="M4.6 5.6V4.5a1.4 1.4 0 0 1 2.8 0v1.1" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      );
    }
    return (
      <svg
        aria-hidden="true"
        width={size}
        height={size}
        viewBox="0 0 12 12"
        className="shrink-0 text-[var(--lp-accent-sage)]"
      >
        <circle cx="6" cy="6" r="4.2" fill="currentColor" />
      </svg>
    );
  }

  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 12 12"
      fill="none"
      className="shrink-0 text-[var(--lp-sheet-muted)] opacity-45"
    >
      <circle cx="6" cy="6" r="3.6" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

const SELF_LEGEND: readonly { status: JournalCalendarStatus; label: string }[] = [
  { status: 'private', label: 'Entered' },
  { status: 'shared', label: 'Shared' },
  { status: 'not_entered', label: 'Not entered' },
];

const PARTNER_LEGEND: readonly { status: JournalCalendarStatus; label: string }[] = [
  { status: 'shared', label: 'Entered (shared)' },
  { status: 'private', label: 'Not shared / Private' },
  { status: 'not_entered', label: 'Not entered' },
];

export function JournalLegend({ mode }: { mode: JournalMode }) {
  const items = mode === 'self' ? SELF_LEGEND : PARTNER_LEGEND;
  return (
    <ul
      aria-label="Calendar legend"
      className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-[var(--lp-sheet-muted)]"
    >
      {items.map((item) => (
        <li key={item.status} className="inline-flex items-center gap-1.5">
          <JournalStatusMarker status={item.status} mode={mode} />
          <span>{item.label}</span>
        </li>
      ))}
    </ul>
  );
}

function JournalMonthGridTable({
  grid,
  mode,
  todayKey,
  selectedDay,
  compact = false,
  onSelectDay,
}: {
  grid: JournalMonthGrid;
  mode: JournalMode;
  todayKey: string;
  selectedDay: string | null;
  compact?: boolean;
  onSelectDay: (day: JournalDateKey) => void;
}) {
  const buttonRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const weeks = useMemo(() => {
    const rows: Array<Array<JournalDayCell | null>> = [];
    for (let i = 0; i < grid.cells.length; i += 7) {
      rows.push(grid.cells.slice(i, i + 7));
    }
    return rows;
  }, [grid.cells]);

  const dayCells = useMemo(
    () => grid.cells.filter((cell): cell is JournalDayCell => cell !== null),
    [grid.cells],
  );
  const daysInMonth = dayCells.length;

  const focusDayNumber = useMemo(() => {
    const selectedCell = selectedDay ? dayCells.find((cell) => cell.key === selectedDay) : undefined;
    if (selectedCell) return selectedCell.day;
    const todayCell = dayCells.find((cell) => cell.isToday);
    return todayCell ? todayCell.day : 1;
  }, [dayCells, selectedDay]);

  function handleDayKeyDown(event: KeyboardEvent<HTMLButtonElement>, day: number, colIndex: number) {
    let targetDay: number | null = null;
    if (event.key === 'ArrowLeft') targetDay = Math.max(1, day - 1);
    else if (event.key === 'ArrowRight') targetDay = Math.min(daysInMonth, day + 1);
    else if (event.key === 'ArrowUp') targetDay = Math.max(1, day - 7);
    else if (event.key === 'ArrowDown') targetDay = Math.min(daysInMonth, day + 7);
    else if (event.key === 'Home') targetDay = Math.max(1, day - colIndex);
    else if (event.key === 'End') targetDay = Math.min(daysInMonth, day + (6 - colIndex));

    if (targetDay !== null && targetDay !== day) {
      event.preventDefault();
      buttonRefs.current.get(targetDay)?.focus();
    }
  }

  return (
    <table
      role="grid"
      aria-label={formatMonthTitle(grid.month)}
      className="w-full table-fixed border-collapse"
    >
      <thead>
        <tr>
          {WEEKDAY_LABELS.map((label) => (
            <th
              key={label}
              scope="col"
              className={`pb-1.5 text-center font-medium text-[var(--lp-sheet-muted)] ${
                compact ? 'text-[10px]' : 'text-[11px]'
              }`}
            >
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {weeks.map((week, weekIndex) => (
          <tr key={weekIndex}>
            {week.map((cell, colIndex) => {
              if (!cell) {
                return (
                  <td
                    key={`pad-${weekIndex}-${colIndex}`}
                    aria-hidden="true"
                    className={compact ? 'p-0.5' : 'p-0.5'}
                  >
                    <div className={compact ? 'h-11 sm:h-9' : 'h-11'} />
                  </td>
                );
              }

              const isSelected = selectedDay === cell.key;
              const isQuietFuture = cell.key > todayKey && cell.status === 'not_entered';
              const fullLabel = `${formatJournalFullDate(cell.key)}, ${statusAccessibleLabel(
                cell.status,
                mode,
              )}`;

              return (
                <td key={cell.key} className="p-0.5 text-center">
                  <button
                    ref={(node) => {
                      if (node) buttonRefs.current.set(cell.day, node);
                      else buttonRefs.current.delete(cell.day);
                    }}
                    type="button"
                    tabIndex={cell.day === focusDayNumber ? 0 : -1}
                    aria-label={fullLabel}
                    aria-current={cell.isToday ? 'date' : undefined}
                    aria-pressed={isSelected}
                    data-day={cell.key}
                    data-status={cell.status}
                    onClick={() => onSelectDay(cell.key)}
                    onKeyDown={(event) => handleDayKeyDown(event, cell.day, colIndex)}
                    className={`lp-tabular mx-auto flex w-full flex-col items-center justify-center rounded-xl transition-colors ${
                      compact ? 'h-11 gap-0.5 text-xs sm:h-9' : 'min-h-11 gap-1 text-[13px]'
                    } ${
                      isSelected
                        ? 'bg-[var(--lp-accent-honey)]/22 font-semibold text-[var(--lp-sheet-ink)] ring-1 ring-[var(--lp-accent-honey)]'
                        : 'hover:bg-[var(--lp-sheet-card)]'
                    } ${isQuietFuture ? 'text-[var(--lp-sheet-muted)] opacity-60' : 'text-[var(--lp-sheet-ink)]'}`}
                  >
                    <span
                      className={`flex items-center justify-center leading-none ${
                        cell.isToday
                          ? 'h-5 min-w-5 rounded-full px-1 font-semibold ring-1 ring-[var(--lp-accent-honey)]'
                          : ''
                      }`}
                    >
                      {cell.day}
                    </span>
                    <JournalStatusMarker status={cell.status} mode={mode} compact={compact} />
                  </button>
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function JournalMonthCalendar({
  mode,
  month,
  todayKey,
  overview,
  overviewStatus,
  overviewError,
  revoked,
  selectedDay,
  yearTriggerRef,
  onOpenYear,
  onSelectDay,
  onRetry,
}: {
  mode: JournalMode;
  month: JournalMonth;
  todayKey: string;
  overview: JournalOverview | null;
  overviewStatus: DashboardLoadStatus;
  overviewError: string | null;
  revoked: boolean;
  selectedDay: string | null;
  yearTriggerRef: RefObject<HTMLButtonElement | null>;
  onOpenYear: () => void;
  onSelectDay: (day: JournalDateKey) => void;
  onRetry: () => void;
}) {
  const grid = useMemo(
    () => (overview ? buildJournalMonth(month, overview.days, todayKey) : null),
    [month, overview, todayKey],
  );

  if (overviewStatus === 'loading' || overviewStatus === 'idle') {
    return (
      <section aria-label="Monthly calendar" className="lp-journal-card p-4 sm:p-5">
        <p role="status" className="py-8 text-center text-sm text-[var(--lp-sheet-muted)]">
          Loading calendar…
        </p>
      </section>
    );
  }

  if (overviewStatus === 'error' || !grid) {
    return (
      <section aria-label="Monthly calendar" className="lp-journal-card p-4 sm:p-5">
        <div role="alert" className="py-6 text-center">
          <p className="text-sm text-[var(--lp-sheet-ink)]">
            {overviewError ?? 'We couldn’t load this journal. Please try again.'}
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
      </section>
    );
  }

  return (
    <section
      aria-label="Monthly calendar"
      data-testid="journal-month-calendar"
      onClick={(event) => {
        if ((event.target as HTMLElement).closest('button')) return;
        onOpenYear();
      }}
      className="lp-journal-card cursor-pointer p-4 sm:p-5"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold tracking-[-0.015em] text-[var(--lp-sheet-ink)]">
          {formatMonthTitle(month)}
        </h2>
        <button
          ref={yearTriggerRef}
          type="button"
          onClick={onOpenYear}
          aria-label={`View ${month.year} calendar`}
          className="inline-flex min-h-11 items-center gap-1 rounded-full px-3 text-[13px] font-semibold text-[var(--lp-sheet-muted)] transition-colors hover:bg-[var(--lp-sheet-card)] hover:text-[var(--lp-sheet-ink)]"
        >
          <span>View year</span>
          <ChevronRightIcon size={15} />
        </button>
      </div>

      <JournalMonthGridTable
        grid={grid}
        mode={mode}
        todayKey={todayKey}
        selectedDay={selectedDay}
        onSelectDay={onSelectDay}
      />

      <div className="mt-3.5 border-t border-[var(--lp-sheet-border)] pt-3">
        <JournalLegend mode={mode} />
      </div>
    </section>
  );
}

export function JournalYearCalendar({
  mode,
  year,
  initialMonth,
  todayKey,
  overview,
  selectedDay,
  onChangeYear,
  onJumpToday,
  onSelectMonth,
  onSelectDay,
}: {
  mode: JournalMode;
  year: number;
  initialMonth: number;
  todayKey: string;
  overview: JournalOverview;
  selectedDay: string | null;
  onChangeYear: (year: number) => void;
  onJumpToday: () => void;
  onSelectMonth: (month: JournalMonth) => void;
  onSelectDay: (day: JournalDateKey) => void;
}) {
  const months = useMemo(
    () => buildJournalYear(year, overview.days, todayKey),
    [overview.days, todayKey, year],
  );
  const monthRefs = useRef<Map<number, HTMLElement>>(new Map());

  useEffect(() => {
    const node = monthRefs.current.get(initialMonth);
    node?.scrollIntoView?.({ block: 'nearest' });
  }, [initialMonth, year]);

  return (
    <div
      data-testid="journal-year-calendar"
      aria-label={`${year} calendar`}
      className="lp-journal-scroll pt-4"
    >
      <div className="mx-auto max-w-[760px] space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onChangeYear(year - 1)}
              aria-label={`Previous year (${year - 1})`}
              className="lp-journal-pill inline-flex min-h-11 items-center gap-1 px-3.5 text-[13px] font-semibold transition-colors hover:opacity-85"
            >
              <ChevronLeftIcon size={15} />
              <span>Previous</span>
            </button>
            <button
              type="button"
              onClick={onJumpToday}
              className="lp-journal-pill inline-flex min-h-11 items-center px-3.5 text-[13px] font-semibold transition-colors hover:opacity-85"
            >
              Today
            </button>
            <button
              type="button"
              onClick={() => onChangeYear(year + 1)}
              aria-label={`Next year (${year + 1})`}
              className="lp-journal-pill inline-flex min-h-11 items-center gap-1 px-3.5 text-[13px] font-semibold transition-colors hover:opacity-85"
            >
              <span>Next</span>
              <ChevronRightIcon size={15} />
            </button>
          </div>
          <span className="lp-tabular text-sm font-semibold text-[var(--lp-sheet-muted)]">
            {year}
          </span>
        </div>

        <div className="lp-journal-card px-4 py-3">
          <JournalLegend mode={mode} />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {months.map((grid) => {
            const monthTitle = formatMonthTitle(grid.month);
            return (
              <section
                key={grid.month.month}
                ref={(node) => {
                  if (node) monthRefs.current.set(grid.month.month, node);
                  else monthRefs.current.delete(grid.month.month);
                }}
                aria-label={monthTitle}
                data-month={grid.month.month}
                className="lp-journal-card p-3.5"
              >
                <div className="mb-2 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => onSelectMonth(grid.month)}
                    aria-label={`Open ${monthTitle}`}
                    className="inline-flex min-h-11 w-full items-center justify-between rounded-xl px-2 text-left text-[15px] font-semibold text-[var(--lp-sheet-ink)] transition-colors hover:bg-[var(--lp-sheet-card)]"
                  >
                    <span>{formatMonthName(grid.month.month)}</span>
                    <ChevronRightIcon size={15} />
                  </button>
                </div>

                <JournalMonthGridTable
                  grid={grid}
                  mode={mode}
                  todayKey={todayKey}
                  selectedDay={selectedDay}
                  compact
                  onSelectDay={onSelectDay}
                />
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}
