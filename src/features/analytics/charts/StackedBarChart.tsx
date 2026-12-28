'use client';

import { useState } from 'react';
import {
  calculateDomain,
  estimateMinimumSlotWidth,
  layoutChartRows,
  safeCoord,
  scaleY,
  slotCenterX,
  type StackedBarDatum,
} from '../chartLayout';
import type { GapRange } from '../statistics';
import { ChartFrame, type LegendItem, type TableRow } from './ChartFrame';

export interface StackedLegendEntry {
  id: string;
  label: string;
  color: string;
}

export interface StackedBarChartProps {
  title: string;
  description: string;
  data: readonly StackedBarDatum[];
  series: readonly StackedLegendEntry[];
  gaps?: readonly GapRange[];
  gapNoun?: string;
  emptyMessage?: string;
  totalColumnLabel?: string;
  initialWidth?: number;
}

const ROWS_PER_PAGE = 4;
const PLOT_TOP = 26;
const PLOT_HEIGHT = 110;
const SEGMENT_ROW_HEIGHT = 18;
const PLOT_BOTTOM = 28;
const PAD_X = 12;

export function StackedBarChart({
  title,
  description,
  data,
  series,
  gaps = [],
  gapNoun = 'entry',
  emptyMessage = 'No records in this range.',
  totalColumnLabel = 'Total',
  initialWidth,
}: StackedBarChartProps) {
  const [pageIndex, setPageIndex] = useState<number | null>(null);

  if (data.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-[var(--lp-sheet-muted)]">{emptyMessage}</p>
    );
  }

  const domain = calculateDomain(
    [0, ...data.map((d) => d.total)],
    undefined,
    { zeroBaseline: true },
  );
  const hasPartial = data.some((d) => Boolean(d.partial));

  const legend: LegendItem[] = [
    ...series.map((item) => ({ label: item.label, kind: 'bar' as const, color: item.color })),
    ...(hasPartial
      ? [{ label: 'Partial period', kind: 'partial' as const, color: 'var(--lp-sheet-muted)' }]
      : []),
  ];

  const tableColumns = [
    { label: 'Period', align: 'left' as const },
    { label: totalColumnLabel, align: 'right' as const },
    ...series.map((s) => ({ label: s.label, align: 'right' as const })),
  ];

  const tableRows: TableRow[] = data.map((item) => {
    const byId = new Map(item.segments.map((seg) => [seg.id, seg.displayValue]));
    return {
      key: item.key,
      cells: [
        item.tableLabel ?? item.label,
        item.displayTotal,
        ...series.map((s) => byId.get(s.id) ?? '0'),
      ],
    };
  });

  const minSlotWidth = estimateMinimumSlotWidth(data, 44, 11);

  return (
    <ChartFrame
      title={title}
      description={description}
      legend={legend}
      gaps={gaps}
      gapNoun={gapNoun}
      tableColumns={tableColumns}
      tableRows={tableRows}
      initialWidth={initialWidth}
    >
      {({ width, titleId, descId }) => {
        const plotWidth = Math.max(120, width - PAD_X * 2);
        const rows = layoutChartRows(data, plotWidth, minSlotWidth);
        const pageCount = Math.max(1, Math.ceil(rows.length / ROWS_PER_PAGE));
        const activePage = Math.min(pageCount - 1, pageIndex ?? pageCount - 1);
        const visibleRows = rows.slice(
          activePage * ROWS_PER_PAGE,
          (activePage + 1) * ROWS_PER_PAGE,
        );

        const baselineY = scaleY(0, domain, PLOT_TOP, PLOT_HEIGHT);

        return (
          <div className="space-y-3">
            {pageCount > 1 && (
              <div className="flex items-center justify-between gap-2 text-xs text-[var(--lp-sheet-muted)]">
                <button
                  type="button"
                  disabled={activePage <= 0}
                  onClick={() => setPageIndex(Math.max(0, activePage - 1))}
                  className="lp-analytics-chip min-h-11 px-3 font-semibold disabled:opacity-40"
                >
                  Earlier
                </button>
                <span className="lp-tabular">
                  Section {activePage + 1} of {pageCount}
                </span>
                <button
                  type="button"
                  disabled={activePage >= pageCount - 1}
                  onClick={() => setPageIndex(Math.min(pageCount - 1, activePage + 1))}
                  className="lp-analytics-chip min-h-11 px-3 font-semibold disabled:opacity-40"
                >
                  Later
                </button>
              </div>
            )}

            {visibleRows.map((row, rowIdx) => {
              const rowFirst = row[0]!;
              const rowLast = row[row.length - 1]!;
              const slotWidth = plotWidth / Math.max(1, row.length);
              const barWidth = safeCoord(Math.min(36, Math.max(16, slotWidth * 0.58)));

              // Determine if any bar has small non-zero segments that need a caption row below baseline.
              const needsSubRow = row.some((item) => {
                if (item.total <= 0) return false;
                let acc = 0;
                for (const seg of item.segments) {
                  if (seg.value <= 0) continue;
                  const yBottom = scaleY(acc, domain, PLOT_TOP, PLOT_HEIGHT);
                  const yTop = scaleY(acc + seg.value, domain, PLOT_TOP, PLOT_HEIGHT);
                  acc += seg.value;
                  if (yBottom - yTop < 16) return true;
                }
                return false;
              });

              const svgHeight =
                PLOT_TOP + PLOT_HEIGHT + (needsSubRow ? SEGMENT_ROW_HEIGHT : 0) + PLOT_BOTTOM;
              const dateY = safeCoord(svgHeight - 8);
              const subRowY = safeCoord(baselineY + 14);

              const rowTitleId = rowIdx === 0 ? titleId : `${titleId}-r${rowIdx}`;
              const rowDescId = rowIdx === 0 ? descId : `${descId}-r${rowIdx}`;

              return (
                <div key={`${rowFirst.key}-${rowLast.key}`} className="min-w-0">
                  {rows.length > 1 && (
                    <div className="mb-1 flex items-center justify-between text-[11px] font-medium text-[var(--lp-sheet-muted)]">
                      <span>{rowFirst.label}</span>
                      <span>{rowLast.label}</span>
                    </div>
                  )}
                  <svg
                    role="img"
                    aria-labelledby={`${rowTitleId} ${rowDescId}`}
                    viewBox={`0 0 ${width} ${svgHeight}`}
                    className="block h-auto w-full overflow-visible"
                  >
                    <title id={rowTitleId}>{title}</title>
                    <desc id={rowDescId}>{description}</desc>

                    <line
                      x1={PAD_X}
                      y1={baselineY}
                      x2={safeCoord(width - PAD_X)}
                      y2={baselineY}
                      stroke="var(--lp-sheet-border)"
                      strokeWidth={1}
                    />

                    {row.map((item, index) => {
                      const cx = slotCenterX(index, row.length, PAD_X, plotWidth);
                      const x = safeCoord(cx - barWidth / 2);
                      const topTotalY = scaleY(item.total, domain, PLOT_TOP, PLOT_HEIGHT);
                      const labelY = safeCoord(
                        Math.max(12, (item.total > 0 ? topTotalY : baselineY) - 6),
                      );

                      let running = 0;
                      const smallLabels: string[] = [];

                      return (
                        <g key={item.key}>
                          {item.total <= 0 ? (
                            <rect
                              data-chart-bar="true"
                              data-partial={item.partial ? 'true' : 'false'}
                              x={x}
                              y={safeCoord(baselineY - 2)}
                              width={barWidth}
                              height={2}
                              rx={1}
                              fill="var(--lp-sheet-muted)"
                              fillOpacity={0.25}
                            />
                          ) : (
                            item.segments.map((seg) => {
                              if (seg.value <= 0) return null;
                              const yBottom = scaleY(running, domain, PLOT_TOP, PLOT_HEIGHT);
                              const yTop = scaleY(
                                running + seg.value,
                                domain,
                                PLOT_TOP,
                                PLOT_HEIGHT,
                              );
                              running += seg.value;
                              const segHeight = safeCoord(Math.max(2, yBottom - yTop));
                              const showInside = segHeight >= 16 && barWidth >= 20;
                              if (!showInside) {
                                smallLabels.push(seg.displayValue);
                              }

                              return (
                                <g key={`${item.key}-${seg.id}`}>
                                  <rect
                                    data-chart-bar="true"
                                    data-partial={item.partial ? 'true' : 'false'}
                                    x={x}
                                    y={yTop}
                                    width={barWidth}
                                    height={segHeight}
                                    rx={2}
                                    fill={seg.color}
                                    fillOpacity={item.partial ? 0.45 : 0.9}
                                    stroke={item.partial ? seg.color : 'var(--lp-sheet-raised)'}
                                    strokeWidth={item.partial ? 1.25 : 0.75}
                                    strokeDasharray={item.partial ? '3 2' : undefined}
                                  />
                                  {showInside && (
                                    <text
                                      x={cx}
                                      y={safeCoord(yTop + segHeight / 2 + 4)}
                                      textAnchor="middle"
                                      fontSize={11}
                                      fontWeight={600}
                                      fill="#ffffff"
                                      className="lp-tabular"
                                    >
                                      {seg.displayValue}
                                    </text>
                                  )}
                                </g>
                              );
                            })
                          )}

                          {/* Total label above bar */}
                          <text
                            data-chart-label="true"
                            x={cx}
                            y={labelY}
                            textAnchor="middle"
                            fontSize={11}
                            fontWeight={600}
                            fill={
                              item.total === 0 ? 'var(--lp-sheet-muted)' : 'var(--lp-sheet-ink)'
                            }
                            className="lp-tabular"
                          >
                            {item.displayTotal}
                          </text>

                          {/* Aligned small-segment summary beneath bar */}
                          {needsSubRow && smallLabels.length > 0 && (
                            <text
                              x={cx}
                              y={subRowY}
                              textAnchor="middle"
                              fontSize={11}
                              fill="var(--lp-sheet-muted)"
                              className="lp-tabular"
                            >
                              {smallLabels.join('/')}
                            </text>
                          )}

                          <text
                            x={cx}
                            y={dateY}
                            textAnchor="middle"
                            fontSize={11}
                            fill="var(--lp-sheet-muted)"
                            className="lp-tabular"
                          >
                            {item.label}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                </div>
              );
            })}
          </div>
        );
      }}
    </ChartFrame>
  );
}
