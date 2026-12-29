'use client';

import { useState } from 'react';
import {
  calculateDomain,
  estimateMinimumSlotWidth,
  findGapSpanInRow,
  layoutChartRows,
  placeReferenceLabel,
  safeCoord,
  scaleY,
  slotCenterX,
  splitRollingSegments,
  type SeriesChartProps,
} from '../chartLayout';
import { ChartFrame, type LegendItem, type TableRow } from './ChartFrame';

const ROWS_PER_PAGE = 4;
const PLOT_TOP = 26;
const PLOT_HEIGHT = 112;
const PLOT_BOTTOM = 28;
const SVG_HEIGHT = PLOT_TOP + PLOT_HEIGHT + PLOT_BOTTOM;
const PAD_X = 12;

export function BarChart({
  title,
  description,
  data,
  gaps = [],
  reference,
  domain: explicitDomain,
  formatValue,
  emptyMessage = 'No activity recorded in this range.',
  rawLabel = 'Count',
  rollingLabel = '4-week avg',
  valueColumnLabel = 'Value',
  gapNoun = 'logged session',
  initialWidth,
}: SeriesChartProps) {
  const [pageIndex, setPageIndex] = useState<number | null>(null);

  if (data.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-[var(--lp-sheet-muted)]">{emptyMessage}</p>
    );
  }

  const allValues = [
    0,
    ...data.map((d) => d.value),
    ...data.map((d) => d.rolling ?? null),
  ];
  const domain = explicitDomain
    ? ([explicitDomain[0], explicitDomain[1]] as const)
    : calculateDomain(allValues, reference?.value, { zeroBaseline: true });

  const hasRolling = data.some(
    (item) => typeof item.rolling === 'number' && Number.isFinite(item.rolling),
  );
  const hasPartial = data.some((item) => Boolean(item.partial));

  const legend: LegendItem[] = [
    { label: rawLabel, kind: 'bar', color: 'var(--lp-accent-sage)' },
    ...(hasPartial
      ? [{ label: 'Partial period', kind: 'partial' as const, color: 'var(--lp-accent-sage)' }]
      : []),
    ...(hasRolling
      ? [{ label: rollingLabel, kind: 'dashed' as const, color: 'var(--lp-accent-honey)' }]
      : []),
    ...(reference
      ? [{ label: reference.label, kind: 'reference' as const, color: 'var(--lp-sheet-muted)' }]
      : []),
  ];

  const tableRows: TableRow[] = data.map((item) => ({
    key: item.key,
    cells: [
      item.tableLabel ?? item.label,
      item.value !== null ? item.displayValue : '—',
      ...(hasRolling
        ? [item.rolling !== null && item.rolling !== undefined ? formatValue(item.rolling) : '—']
        : []),
    ],
  }));

  const tableColumns = [
    { label: 'Period', align: 'left' as const },
    { label: valueColumnLabel, align: 'right' as const },
    ...(hasRolling ? [{ label: rollingLabel, align: 'right' as const }] : []),
  ];

  const minSlotWidth = estimateMinimumSlotWidth(data, 40, 11);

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
        const refY = reference ? scaleY(reference.value, domain, PLOT_TOP, PLOT_HEIGHT) : null;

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
              const barWidth = safeCoord(Math.min(34, Math.max(14, slotWidth * 0.56)));
              const rollingSegments = splitRollingSegments(row, false);
              const indexByKey = new Map(row.map((d, i) => [d.key, i]));

              const rowBars = row.map((item, index) => {
                const cx = slotCenterX(index, row.length, PAD_X, plotWidth);
                const x = safeCoord(cx - barWidth / 2);
                const value = item.value ?? 0;
                const topY = scaleY(value, domain, PLOT_TOP, PLOT_HEIGHT);
                const barHeight = safeCoord(Math.max(0, baselineY - topY));
                const barY = barHeight > 0 ? topY : safeCoord(baselineY - 2);
                const drawnHeight = barHeight > 0 ? barHeight : 2;
                const labelY = safeCoord(
                  Math.max(12, (barHeight > 0 ? topY : baselineY) - 6),
                );
                return { item, cx, x, value, barHeight, barY, drawnHeight, labelY };
              });

              const refLabelPlacement =
                reference && refY !== null
                  ? placeReferenceLabel({
                      label: reference.label,
                      refY,
                      plotLeft: PAD_X,
                      plotRight: safeCoord(width - PAD_X),
                      minY: 12,
                      maxY: safeCoord(PLOT_TOP + PLOT_HEIGHT - 2),
                      dataLabels: rowBars.flatMap((bar) =>
                        bar.item.displayValue
                          ? [{ cx: bar.cx, y: bar.labelY, text: bar.item.displayValue }]
                          : [],
                      ),
                      markRects: rowBars.map((bar) => ({
                        x1: bar.x,
                        y1: bar.barY,
                        x2: safeCoord(bar.x + barWidth),
                        y2: safeCoord(bar.barY + bar.drawnHeight),
                      })),
                    })
                  : null;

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
                    viewBox={`0 0 ${width} ${SVG_HEIGHT}`}
                    className="block h-auto w-full overflow-visible"
                  >
                    <title id={rowTitleId}>{title}</title>
                    <desc id={rowDescId}>{description}</desc>

                    {/* Gap highlights */}
                    {gaps.map((gap) => {
                      const span = findGapSpanInRow(row, gap);
                      if (!span) return null;
                      const x = safeCoord(PAD_X + span.startIndex * slotWidth);
                      const w = safeCoord((span.endIndex - span.startIndex + 1) * slotWidth);
                      return (
                        <rect
                          key={`${gap.start}-${gap.endExclusive}`}
                          data-chart-gap="true"
                          x={x}
                          y={PLOT_TOP}
                          width={Math.max(4, w)}
                          height={PLOT_HEIGHT}
                          rx={6}
                          fill="var(--lp-sheet-muted)"
                          fillOpacity={0.11}
                        />
                      );
                    })}

                    {/* Zero baseline and mid guide */}
                    <line
                      x1={PAD_X}
                      y1={baselineY}
                      x2={safeCoord(width - PAD_X)}
                      y2={baselineY}
                      stroke="var(--lp-sheet-border)"
                      strokeWidth={1}
                    />
                    <line
                      x1={PAD_X}
                      y1={safeCoord(PLOT_TOP + PLOT_HEIGHT * 0.5)}
                      x2={safeCoord(width - PAD_X)}
                      y2={safeCoord(PLOT_TOP + PLOT_HEIGHT * 0.5)}
                      stroke="var(--lp-sheet-border)"
                      strokeWidth={1}
                      strokeOpacity={0.65}
                    />

                    {/* Reference line */}
                    {reference && refY !== null && refLabelPlacement && (
                      <g data-chart-reference="true">
                        <line
                          x1={PAD_X}
                          y1={refY}
                          x2={safeCoord(width - PAD_X)}
                          y2={refY}
                          stroke="var(--lp-sheet-muted)"
                          strokeWidth={1}
                          strokeDasharray="2 4"
                        />
                        <text
                          data-chart-reference-label="true"
                          x={refLabelPlacement.x}
                          y={refLabelPlacement.y}
                          textAnchor={refLabelPlacement.textAnchor}
                          fontSize={11}
                          fill="var(--lp-sheet-muted)"
                          className="lp-tabular"
                        >
                          {reference.label}
                        </text>
                      </g>
                    )}

                    {/* Bars + direct numeric labels */}
                    {rowBars.map(({ item, cx, x, value, barHeight, barY, drawnHeight, labelY }) => (
                      <g key={item.key}>
                        <rect
                          data-chart-bar="true"
                          data-partial={item.partial ? 'true' : 'false'}
                          x={x}
                          y={barY}
                          width={barWidth}
                          height={drawnHeight}
                          rx={barHeight > 4 ? 5 : 1}
                          fill="var(--lp-accent-sage)"
                          fillOpacity={
                            barHeight === 0 ? 0.25 : item.partial ? 0.35 : 0.88
                          }
                          stroke={item.partial ? 'var(--lp-accent-sage)' : 'none'}
                          strokeWidth={item.partial ? 1.5 : 0}
                          strokeDasharray={item.partial ? '3 2' : undefined}
                        />

                        <text
                          data-chart-label="true"
                          x={cx}
                          y={labelY}
                          textAnchor="middle"
                          fontSize={11}
                          fontWeight={600}
                          fill={value === 0 ? 'var(--lp-sheet-muted)' : 'var(--lp-sheet-ink)'}
                          className="lp-tabular"
                        >
                          {item.displayValue}
                        </text>

                        <text
                          x={cx}
                          y={safeCoord(SVG_HEIGHT - 8)}
                          textAnchor="middle"
                          fontSize={11}
                          fill="var(--lp-sheet-muted)"
                          className="lp-tabular"
                        >
                          {item.label}
                        </text>
                      </g>
                    ))}

                    {/* Dashed moving-average / pace line */}
                    {rollingSegments.map((segment) => {
                      if (segment.length < 2) {
                        const only = segment[0]!;
                        const cx = slotCenterX(
                          indexByKey.get(only.key) ?? 0,
                          row.length,
                          PAD_X,
                          plotWidth,
                        );
                        const cy = scaleY(only.rolling!, domain, PLOT_TOP, PLOT_HEIGHT);
                        return (
                          <circle
                            key={`roll-dot-${only.key}`}
                            data-chart-rolling="true"
                            cx={cx}
                            cy={cy}
                            r={2.5}
                            fill="var(--lp-accent-honey)"
                          />
                        );
                      }
                      const d = segment
                        .map((item, idx) => {
                          const x = slotCenterX(
                            indexByKey.get(item.key) ?? 0,
                            row.length,
                            PAD_X,
                            plotWidth,
                          );
                          const y = scaleY(item.rolling!, domain, PLOT_TOP, PLOT_HEIGHT);
                          return `${idx === 0 ? 'M' : 'L'} ${x} ${y}`;
                        })
                        .join(' ');
                      return (
                        <path
                          key={`roll-${segment[0]!.key}`}
                          data-chart-rolling="true"
                          d={d}
                          fill="none"
                          stroke="var(--lp-accent-honey)"
                          strokeWidth={2}
                          strokeDasharray="5 4"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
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
