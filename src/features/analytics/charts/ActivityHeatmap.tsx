'use client';

import { useMemo, useState } from 'react';
import { WEEKDAY_LABELS } from '@/features/life/journalCalendar';
import { addDays, nextMonth, startOfMonth } from '../calendar';
import type { CalendarWindow, DayKey } from '../contracts';
import { formatShortDate } from '../format';

export interface ActivityHeatmapProps {
  title: string;
  window: CalendarWindow;
  activityByDay: ReadonlyMap<DayKey, number>;
  unitLabel: string;
  unitPlural?: string;
}

interface MonthGrid {
  monthKey: string;
  title: string;
  cells: Array<{
    day: DayKey;
    dayNumber: number;
    count: number;
    inWindow: boolean;
  } | null>;
}

const MONTH_TITLE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'long',
  year: 'numeric',
});

const MONTHS_PER_PAGE = 3;

function buildMonthGrid(
  monthStart: DayKey,
  window: CalendarWindow,
  activityByDay: ReadonlyMap<DayKey, number>,
): MonthGrid {
  const year = Number(monthStart.slice(0, 4));
  const month = Number(monthStart.slice(5, 7));
  const firstDate = new Date(Date.UTC(year, month - 1, 1));
  const leading = (firstDate.getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

  const cells: MonthGrid['cells'] = [];
  for (let i = 0; i < leading; i++) cells.push(null);

  for (let dayNum = 1; dayNum <= daysInMonth; dayNum++) {
    const key = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
    const inWindow = key >= window.start && key < window.endExclusive;
    cells.push({
      day: key,
      dayNumber: dayNum,
      count: inWindow ? (activityByDay.get(key) ?? 0) : 0,
      inWindow,
    });
  }

  while (cells.length % 7 !== 0) cells.push(null);

  return {
    monthKey: monthStart.slice(0, 7),
    title: MONTH_TITLE_FORMATTER.format(firstDate),
    cells,
  };
}

function intensityLevel(count: number, maxCount: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0;
  if (maxCount <= 1) return 3;
  const ratio = count / maxCount;
  if (ratio <= 0.25) return 1;
  if (ratio <= 0.5) return 2;
  if (ratio <= 0.75) return 3;
  return 4;
}

const LEVEL_STYLES: Record<0 | 1 | 2 | 3 | 4, string> = {
  0: 'bg-[var(--lp-sheet-card)] text-[var(--lp-sheet-muted)] border-[var(--lp-sheet-border)]',
  1: 'bg-[var(--lp-accent-sage)]/25 text-[var(--lp-sheet-ink)] border-[var(--lp-accent-sage)]/35',
  2: 'bg-[var(--lp-accent-sage)]/48 text-[var(--lp-sheet-ink)] border-[var(--lp-accent-sage)]/55',
  3: 'bg-[var(--lp-accent-sage)]/75 text-white border-[var(--lp-accent-sage)]',
  4: 'bg-[var(--lp-accent-sage)] text-white border-[var(--lp-accent-sage)]',
};

export function ActivityHeatmap({
  title,
  window,
  activityByDay,
  unitLabel,
  unitPlural = `${unitLabel}s`,
}: ActivityHeatmapProps) {
  const [pageOffset, setPageOffset] = useState(0);

  const months = useMemo(() => {
    if (window.start >= window.endExclusive) return [];
    const lastInclusive = addDays(window.endExclusive, -1);
    const list: MonthGrid[] = [];
    let cursor = startOfMonth(window.start);
    const lastMonthStart = startOfMonth(lastInclusive);

    while (cursor <= lastMonthStart) {
      list.push(buildMonthGrid(cursor, window, activityByDay));
      cursor = nextMonth(cursor);
    }
    // Newest month first when browsing long histories, displayed chronologically within each page.
    return list;
  }, [activityByDay, window]);

  const maxCount = useMemo(() => {
    let max = 0;
    for (const value of activityByDay.values()) {
      if (value > max) max = value;
    }
    return max;
  }, [activityByDay]);

  const pageCount = Math.max(1, Math.ceil(months.length / MONTHS_PER_PAGE));
  const clampedPage = Math.min(pageCount - 1, Math.max(0, pageCount - 1 - pageOffset));
  const visibleMonths = months.slice(
    clampedPage * MONTHS_PER_PAGE,
    (clampedPage + 1) * MONTHS_PER_PAGE,
  );

  return (
    <div className="space-y-3" aria-label={title}>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--lp-sheet-muted)]">
        <div className="flex items-center gap-1.5" aria-label="Activity intensity legend">
          <span>0</span>
          {([0, 1, 2, 3, 4] as const).map((level) => (
            <span
              key={level}
              aria-hidden="true"
              className={`inline-block h-3.5 w-3.5 rounded-[4px] border ${LEVEL_STYLES[level]}`}
            />
          ))}
          <span className="lp-tabular">{maxCount > 1 ? `${maxCount}+` : '1+'}</span>
        </div>

        {pageCount > 1 && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={clampedPage <= 0}
              onClick={() => setPageOffset((prev) => Math.min(pageCount - 1, prev + 1))}
              className="lp-analytics-chip min-h-11 px-3 text-xs font-semibold disabled:opacity-40 sm:min-h-9 sm:px-2.5"
            >
              Earlier
            </button>
            <span className="lp-tabular text-[11px]">
              {clampedPage + 1}/{pageCount}
            </span>
            <button
              type="button"
              disabled={clampedPage >= pageCount - 1}
              onClick={() => setPageOffset((prev) => Math.max(0, prev - 1))}
              className="lp-analytics-chip min-h-11 px-3 text-xs font-semibold disabled:opacity-40 sm:min-h-9 sm:px-2.5"
            >
              Later
            </button>
          </div>
        )}
      </div>

      <div className="space-y-4">
        {visibleMonths.map((month) => (
          <div key={month.monthKey} className="space-y-1.5">
            <p className="text-xs font-semibold text-[var(--lp-sheet-ink)]">{month.title}</p>
            <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-medium text-[var(--lp-sheet-muted)]">
              {WEEKDAY_LABELS.map((dayName) => (
                <span key={dayName} aria-hidden="true">
                  {dayName}
                </span>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1" role="grid" aria-label={`${month.title} activity`}>
              {month.cells.map((cell, idx) => {
                if (!cell) {
                  return <div key={`${month.monthKey}-blank-${idx}`} className="h-9" aria-hidden="true" />;
                }
                const level = cell.inWindow ? intensityLevel(cell.count, maxCount) : 0;
                const noun = cell.count === 1 ? unitLabel : unitPlural;
                const ariaLabel = cell.inWindow
                  ? `${formatShortDate(cell.day)}: ${cell.count} ${noun}`
                  : `${formatShortDate(cell.day)}: outside selected range`;

                return (
                  <div
                    key={cell.day}
                    role="gridcell"
                    aria-label={ariaLabel}
                    data-day={cell.day}
                    data-count={cell.count}
                    className={`lp-tabular flex h-9 flex-col items-center justify-center rounded-lg border text-[11px] leading-tight ${
                      cell.inWindow
                        ? LEVEL_STYLES[level]
                        : 'border-transparent bg-transparent text-[var(--lp-sheet-muted)]/35'
                    }`}
                  >
                    <span className="text-[10px] opacity-75">{cell.dayNumber}</span>
                    {cell.inWindow && cell.count > 0 && (
                      <span className="font-mono text-[11px] font-bold leading-none">
                        {cell.count}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
