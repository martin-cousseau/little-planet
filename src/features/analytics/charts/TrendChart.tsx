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
  splitContinuousSegments,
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

export function TrendChart({
  title,
  description,
  data,
  gaps = [],
  reference,
  domain: explicitDomain,
  formatValue,
  emptyMessage = 'No observations recorded in this range.',
  singlePointHint = 'One observation logged so far. Add another to establish a personal average.',
  rawLabel = 'Daily value',
  rollingLabel = '7-day avg',
  valueColumnLabel = 'Value',
  gapNoun = 'check-in',
  initialWidth,
}: SeriesChartProps) {
  const [pageIndex, setPageIndex] = useState<number | null>(null);

  const validPoints = data.filter(
    (item) => typeof item.value === 'number' && Number.isFinite(item.value),
  );

  if (validPoints.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-[var(--lp-sheet-muted)]">{emptyMessage}</p>
    );
  }

  const allValues = [
    ...data.map((d) => d.value),
    ...data.map((d) => d.rolling ?? null),
  ];
  const domain = explicitDomain
    ? ([explicitDomain[0], explicitDomain[1]] as const)
    : calculateDomain(allValues, reference?.value);

  const hasRolling = data.some(
    (item) => typeof item.rolling === 'number' && Number.isFinite(item.rolling),
  );
  const hasPr = data.some((item) => Boolean(item.isPr));

  const legend: LegendItem[] = [
    { label: rawLabel, kind: 'solid', color: 'var(--lp-accent-sage)' },
    ...(hasRolling
      ? [{ label: rollingLabel, kind: 'dashed' as const, color: 'var(--lp-accent-honey)' }]
      : []),
    ...(reference
      ? [{ label: reference.label, kind: 'reference' as const, color: 'var(--lp-sheet-muted)' }]
      : []),
    ...(hasPr
      ? [{ label: 'Personal record', kind: 'diamond' as const, color: 'var(--lp-analytics-pr)' }]
      : []),
    ...(gaps.length > 0
      ? [{ label: 'Tracking gap', kind: 'gap' as const, color: 'var(--lp-sheet-muted)' }]
      : []),
  ];

  const tableRows: TableRow[] = data.map((item) => ({
    key: item.key,
    cells: [
      item.tableLabel ?? item.label,
      item.value !== null ? item.displayValue : '—',
      item.rolling !== null && item.rolling !== undefined ? formatValue(item.rolling) : '—',
      ...(hasPr ? [item.isPr ? 'PR' : ''] : []),
    ],
  }));

  const tableColumns = [
    { label: 'Period', align: 'left' as const },
    { label: valueColumnLabel, align: 'right' as const },
    { label: rollingLabel, align: 'right' as const },
    ...(hasPr ? [{ label: 'Milestone', align: 'right' as const }] : []),
  ];

  const minSlotWidth = estimateMinimumSlotWidth(data, 42, 11);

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
      note={validPoints.length === 1 ? singlePointHint : undefined}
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

        const guideRatios = [0, 0.5, 1];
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
              const rawSegments = splitContinuousSegments(row);
              const rollingSegments = splitRollingSegments(row, true);
              const indexByKey = new Map(row.map((d, i) => [d.key, i]));

              const rowPoints = row.map((item, index) => {
                const cx = slotCenterX(index, row.length, PAD_X, plotWidth);
                const hasValue =
                  typeof item.value === 'number' && Number.isFinite(item.value);
                const cy = hasValue
                  ? scaleY(item.value!, domain, PLOT_TOP, PLOT_HEIGHT)
                  : null;
                const labelY = cy !== null ? safeCoord(Math.max(12, cy - 9)) : null;
                return { item, cx, hasValue, cy, labelY };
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
                      dataLabels: rowPoints.flatMap((pt) =>
                        pt.labelY !== null && pt.item.displayValue
                          ? [{ cx: pt.cx, y: pt.labelY, text: pt.item.displayValue }]
                          : [],
                      ),
                      markRects: rowPoints.flatMap((pt) => {
                        if (pt.cy === null) return [];
                        const r = pt.item.isPr ? 6 : 3.5;
                        return [
                          {
                            x1: pt.cx - r,
                            y1: pt.cy - r,
                            x2: pt.cx + r,
                            y2: pt.cy + r,
                          },
                        ];
                      }),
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

                    {/* 1. Shaded gap rectangles */}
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

                    {/* 2. Quiet horizontal guide lines */}
                    {guideRatios.map((ratio) => {
                      const y = safeCoord(PLOT_TOP + PLOT_HEIGHT * ratio);
                      return (
                        <line
                          key={ratio}
                          x1={PAD_X}
                          y1={y}
                          x2={safeCoord(width - PAD_X)}
                          y2={y}
                          stroke="var(--lp-sheet-border)"
                          strokeWidth={1}
                        />
                      );
                    })}

                    {/* 3. Labeled reference line */}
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

                    {/* 4. Thin solid raw-data line segments */}
                    {rawSegments.map((segment) => {
                      if (segment.length < 2) return null;
                      const d = segment
                        .map((item, idx) => {
                          const x = slotCenterX(
                            indexByKey.get(item.key) ?? 0,
                            row.length,
                            PAD_X,
                            plotWidth,
                          );
                          const y = scaleY(item.value!, domain, PLOT_TOP, PLOT_HEIGHT);
                          return `${idx === 0 ? 'M' : 'L'} ${x} ${y}`;
                        })
                        .join(' ');
                      return (
                        <path
                          key={`raw-${segment[0]!.key}`}
                          data-chart-raw-path="true"
                          d={d}
                          fill="none"
                          stroke="var(--lp-accent-sage)"
                          strokeWidth={1.75}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      );
                    })}

                    {/* 5. Dashed rolling-average segments */}
                    {rollingSegments.map((segment) => {
                      if (segment.length < 2) return null;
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

                    {/* 6 & 7 & 8 & 9. Points, PR diamonds, direct numeric labels, date captions */}
                    {rowPoints.map(({ item, cx, hasValue, cy, labelY }) => (
                      <g key={item.key}>
                        {hasValue && cy !== null && (
                          <>
                            {item.isPr ? (
                              <polygon
                                data-chart-pr="true"
                                data-chart-point="true"
                                points={`${cx},${safeCoord(cy - 6)} ${safeCoord(cx + 6)},${cy} ${cx},${safeCoord(cy + 6)} ${safeCoord(cx - 6)},${cy}`}
                                fill="var(--lp-sheet-raised)"
                                stroke="var(--lp-analytics-pr)"
                                strokeWidth={2}
                              />
                            ) : (
                              <circle
                                data-chart-point="true"
                                cx={cx}
                                cy={cy}
                                r={3.25}
                                fill="var(--lp-accent-sage)"
                                stroke="var(--lp-sheet-raised)"
                                strokeWidth={1.25}
                              />
                            )}

                            {labelY !== null && (
                              <text
                                data-chart-label="true"
                                x={cx}
                                y={labelY}
                                textAnchor="middle"
                                fontSize={11}
                                fontWeight={item.isPr ? 700 : 600}
                                fill={
                                  item.isPr ? 'var(--lp-analytics-pr)' : 'var(--lp-sheet-ink)'
                                }
                                className="lp-tabular"
                              >
                                {item.displayValue}
                              </text>
                            )}
                          </>
                        )}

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
