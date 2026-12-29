import type { DayKey } from './contracts';
import type { GapRange } from './statistics';

export interface ChartDatum {
  key: string;
  label: string;
  tableLabel?: string;
  value: number | null;
  displayValue: string;
  rolling?: number | null;
  isPr?: boolean;
  partial?: boolean;
  detail?: string;
  startDay?: DayKey;
  endExclusiveDay?: DayKey;
}

export interface ChartReference {
  value: number;
  label: string;
  kind: 'baseline' | 'target';
}

export interface SeriesChartProps {
  title: string;
  description: string;
  data: readonly ChartDatum[];
  gaps?: readonly GapRange[];
  reference?: ChartReference;
  domain?: readonly [number, number];
  formatValue: (value: number) => string;
  emptyMessage?: string;
  singlePointHint?: string;
  rawLabel?: string;
  rollingLabel?: string;
  valueColumnLabel?: string;
  gapNoun?: string;
  initialWidth?: number;
}

export interface StackedSegment {
  id: string;
  label: string;
  value: number;
  displayValue: string;
  color: string;
}

export interface StackedBarDatum {
  key: string;
  label: string;
  tableLabel?: string;
  total: number;
  displayTotal: string;
  partial?: boolean;
  segments: readonly StackedSegment[];
  startDay?: DayKey;
  endExclusiveDay?: DayKey;
}

/**
 * Calculates a safe, finite `[min, max]` vertical domain with padding for constant data.
 * Always guarantees `max > min` so SVG coordinates never produce `NaN` or `Infinity`.
 */
export function calculateDomain(
  values: readonly (number | null)[],
  reference?: number,
  options: { zeroBaseline?: boolean } = {},
): [number, number] {
  const finite: number[] = [];
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      finite.push(value);
    }
  }
  if (typeof reference === 'number' && Number.isFinite(reference)) {
    finite.push(reference);
  }

  if (finite.length === 0) {
    return [0, 1];
  }

  let min = Math.min(...finite);
  const max = Math.max(...finite);

  if (options.zeroBaseline) {
    min = Math.min(0, min);
    if (max <= min) {
      return [min, min + 1];
    }
    const pad = Math.max(0.5, (max - min) * 0.14);
    return [min, max + pad];
  }

  if (max === min) {
    const pad = Math.max(0.5, Math.abs(min) * 0.15);
    return [min - pad, max + pad];
  }

  const pad = (max - min) * 0.12;
  return [min - pad, max + pad];
}

/** Estimates minimum slot width needed so `>= 11px` direct labels never collide. */
export function estimateMinimumSlotWidth(
  data: readonly { displayValue?: string; displayTotal?: string; label: string }[],
  floor = 38,
  fontSize = 11,
): number {
  let maxChars = 0;
  for (const item of data) {
    const valLen = (item.displayValue ?? item.displayTotal ?? '').length;
    const lblLen = item.label.length;
    if (valLen > maxChars) maxChars = valLen;
    if (lblLen > maxChars) maxChars = lblLen;
  }
  const estimated = Math.ceil(maxChars * fontSize * 0.68) + 12;
  return Math.max(floor, estimated);
}

/**
 * Splits a dense series chronologically into balanced rows that fit `availableWidth`
 * without shrinking label font size or dropping any points.
 */
export function layoutChartRows<T>(
  data: readonly T[],
  availableWidth: number,
  minimumLabelWidth: number,
): T[][] {
  if (data.length === 0) return [];
  const safeWidth = Math.max(120, Number.isFinite(availableWidth) ? availableWidth : 328);
  const safeSlot = Math.max(24, Number.isFinite(minimumLabelWidth) ? minimumLabelWidth : 40);
  const maxPerRow = Math.max(1, Math.floor(safeWidth / safeSlot));

  if (data.length <= maxPerRow) {
    return [[...data]];
  }

  const rowCount = Math.ceil(data.length / maxPerRow);
  const perRow = Math.min(maxPerRow, Math.ceil(data.length / rowCount));
  const rows: T[][] = [];
  for (let i = 0; i < data.length; i += perRow) {
    rows.push(data.slice(i, i + perRow));
  }
  return rows;
}

/**
 * Splits a series into contiguous runs of non-null numeric observations so
 * line segments never connect across missing days.
 */
export function splitContinuousSegments(data: readonly ChartDatum[]): ChartDatum[][] {
  const segments: ChartDatum[][] = [];
  let current: ChartDatum[] = [];

  for (const datum of data) {
    if (typeof datum.value === 'number' && Number.isFinite(datum.value)) {
      current.push(datum);
    } else if (current.length > 0) {
      segments.push(current);
      current = [];
    }
  }
  if (current.length > 0) {
    segments.push(current);
  }

  return segments;
}

/** Splits a series into contiguous runs where `rolling` is finite (and raw `value` is present). */
export function splitRollingSegments(
  data: readonly ChartDatum[],
  requireRawValue = true,
): ChartDatum[][] {
  const segments: ChartDatum[][] = [];
  let current: ChartDatum[] = [];

  for (const datum of data) {
    const hasRolling = typeof datum.rolling === 'number' && Number.isFinite(datum.rolling);
    const hasRaw = !requireRawValue || (typeof datum.value === 'number' && Number.isFinite(datum.value));
    if (hasRolling && hasRaw) {
      current.push(datum);
    } else if (current.length > 0) {
      segments.push(current);
      current = [];
    }
  }
  if (current.length > 0) {
    segments.push(current);
  }

  return segments;
}

export function safeCoord(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10) / 10;
}

export function scaleY(
  value: number,
  domain: readonly [number, number],
  plotTop: number,
  plotHeight: number,
): number {
  const [min, max] = domain;
  const span = max - min;
  if (!Number.isFinite(value) || !Number.isFinite(span) || span <= 0) {
    return safeCoord(plotTop + plotHeight / 2);
  }
  const ratio = (value - min) / span;
  const clamped = Math.min(1.02, Math.max(-0.02, ratio));
  return safeCoord(plotTop + plotHeight * (1 - clamped));
}

export function slotCenterX(
  index: number,
  count: number,
  plotLeft: number,
  plotWidth: number,
): number {
  if (count <= 1) return safeCoord(plotLeft + plotWidth / 2);
  return safeCoord(plotLeft + ((index + 0.5) / count) * plotWidth);
}

/** Finds inclusive slot index span overlapping `gap` within one chart row. */
export function findGapSpanInRow(
  row: readonly { key: string; startDay?: DayKey; endExclusiveDay?: DayKey }[],
  gap: GapRange,
): { startIndex: number; endIndex: number } | null {
  let startIndex = -1;
  let endIndex = -1;

  for (let i = 0; i < row.length; i++) {
    const item = row[i]!;
    const itemStart = item.startDay ?? item.key;
    const itemEnd = item.endExclusiveDay;
    const overlaps = itemEnd
      ? itemStart < gap.endExclusive && itemEnd > gap.start
      : itemStart >= gap.start && itemStart < gap.endExclusive;

    if (overlaps) {
      if (startIndex === -1) startIndex = i;
      endIndex = i;
    }
  }

  return startIndex >= 0 ? { startIndex, endIndex } : null;
}

export interface ObstacleRect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface DataLabelGeometry {
  cx: number;
  y: number;
  text: string;
}

export interface PlaceReferenceLabelInput {
  label: string;
  refY: number;
  plotLeft: number;
  plotRight: number;
  minY: number;
  maxY: number;
  dataLabels: readonly DataLabelGeometry[];
  /** Secondary visual marks (bars, data points, PR diamonds) to avoid when possible. */
  markRects?: readonly ObstacleRect[];
  fontSize?: number;
}

export interface ReferenceLabelPlacement {
  x: number;
  y: number;
  textAnchor: 'start' | 'end';
}

const DEFAULT_LABEL_FONT_SIZE = 11;
const DATA_LABEL_PAD_X = 4;
const DATA_LABEL_PAD_Y = 2;
const MARK_PAD = 2;

export function estimateSvgTextWidth(
  text: string,
  fontSize = DEFAULT_LABEL_FONT_SIZE,
): number {
  if (!text) return 0;
  return Math.max(12, Math.ceil(text.length * fontSize * 0.68));
}

export function measureSvgTextRect(
  x: number,
  y: number,
  text: string,
  anchor: 'start' | 'middle' | 'end',
  fontSize = DEFAULT_LABEL_FONT_SIZE,
): ObstacleRect {
  const width = estimateSvgTextWidth(text, fontSize);
  const ascent = Math.ceil(fontSize * 0.9);
  const descent = Math.ceil(fontSize * 0.27);
  const x1 = anchor === 'start' ? x : anchor === 'end' ? x - width : x - width / 2;
  return {
    x1,
    y1: y - ascent,
    x2: x1 + width,
    y2: y + descent,
  };
}

export function rectOverlapArea(
  a: ObstacleRect,
  b: ObstacleRect,
  padX = 0,
  padY = 0,
): number {
  const ox = Math.min(a.x2 + padX, b.x2) - Math.max(a.x1 - padX, b.x1);
  const oy = Math.min(a.y2 + padY, b.y2) - Math.max(a.y1 - padY, b.y1);
  return ox > 0 && oy > 0 ? ox * oy : 0;
}

/**
 * Places a chart reference-line label (`Baseline ...`, `Ref ...`) without covering
 * direct numeric data labels. Prefers right-aligned above the reference line when
 * collision-free, then tries left-aligned above, below the line, and the nearest
 * collision-free vertical offset within `[minY, maxY]`.
 */
export function placeReferenceLabel({
  label,
  refY,
  plotLeft,
  plotRight,
  minY,
  maxY,
  dataLabels,
  markRects = [],
  fontSize = DEFAULT_LABEL_FONT_SIZE,
}: PlaceReferenceLabelInput): ReferenceLabelPlacement {
  const safeLeft = safeCoord(plotLeft);
  const safeRight = safeCoord(Math.max(plotLeft, plotRight));
  const safeMinY = safeCoord(minY);
  const safeMaxY = safeCoord(Math.max(minY, maxY));
  const clampY = (value: number) =>
    safeCoord(Math.min(safeMaxY, Math.max(safeMinY, value)));

  const ascent = Math.ceil(fontSize * 0.9);
  const descent = Math.ceil(fontSize * 0.27);
  const minBaselineGap = ascent + descent + DATA_LABEL_PAD_Y;

  const preferredAbove = clampY(refY - 4);
  const preferredBelowRaw = refY + ascent + 3;

  const labelRects = dataLabels.map((dl) => ({
    dl,
    rect: measureSvgTextRect(dl.cx, dl.y, dl.text, 'middle', fontSize),
  }));

  let best: {
    placement: ReferenceLabelPlacement;
    dataLabelHits: number;
    dataLabelOverlap: number;
    markHits: number;
    markOverlap: number;
    proximity: number;
    anchorPenalty: number;
  } | null = null;

  const anchors: readonly ('end' | 'start')[] = ['end', 'start'];

  for (const anchor of anchors) {
    const x = anchor === 'end' ? safeRight : safeLeft;
    const sampleRect = measureSvgTextRect(x, preferredAbove, label, anchor, fontSize);
    const rx1 = sampleRect.x1;
    const rx2 = sampleRect.x2;

    const candidateYs = new Set<number>();
    const addCandidateY = (rawY: number) => {
      if (!Number.isFinite(rawY)) return;
      const y = safeCoord(rawY);
      if (y >= safeMinY && y <= safeMaxY) {
        candidateYs.add(y);
      }
    };

    addCandidateY(preferredAbove);
    addCandidateY(preferredBelowRaw);
    addCandidateY(safeMinY);
    addCandidateY(safeMaxY);
    addCandidateY(refY - 4 - minBaselineGap);
    addCandidateY(preferredBelowRaw + minBaselineGap);

    for (const { dl, rect } of labelRects) {
      if (rect.x2 >= rx1 - DATA_LABEL_PAD_X && rect.x1 <= rx2 + DATA_LABEL_PAD_X) {
        addCandidateY(dl.y - minBaselineGap);
        addCandidateY(dl.y + minBaselineGap);
      }
    }

    for (const mr of markRects) {
      if (mr.x2 >= rx1 - MARK_PAD && mr.x1 <= rx2 + MARK_PAD) {
        addCandidateY(mr.y1 - descent - MARK_PAD);
        addCandidateY(mr.y2 + ascent + MARK_PAD);
      }
    }

    const anchorPenalty = anchor === 'end' ? 0 : 1;

    for (const y of candidateYs) {
      const refRect = measureSvgTextRect(x, y, label, anchor, fontSize);

      let dataLabelHits = 0;
      let dataLabelOverlap = 0;
      for (const { rect } of labelRects) {
        const area = rectOverlapArea(refRect, rect, DATA_LABEL_PAD_X, DATA_LABEL_PAD_Y);
        if (area > 0) {
          dataLabelHits += 1;
          dataLabelOverlap += area;
        }
      }

      let markHits = 0;
      let markOverlap = 0;
      for (const mr of markRects) {
        const area = rectOverlapArea(refRect, mr, MARK_PAD, MARK_PAD);
        if (area > 0) {
          markHits += 1;
          markOverlap += area;
        }
      }

      const proximity = Math.min(
        Math.abs(y - preferredAbove),
        Math.abs(y - preferredBelowRaw) + 2,
      );

      const candidate = {
        placement: { x, y, textAnchor: anchor },
        dataLabelHits,
        dataLabelOverlap,
        markHits,
        markOverlap,
        proximity,
        anchorPenalty,
      };

      if (
        !best ||
        candidate.dataLabelHits < best.dataLabelHits ||
        (candidate.dataLabelHits === best.dataLabelHits &&
          (candidate.dataLabelOverlap < best.dataLabelOverlap ||
            (candidate.dataLabelOverlap === best.dataLabelOverlap &&
              (candidate.markHits < best.markHits ||
                (candidate.markHits === best.markHits &&
                  (candidate.markOverlap < best.markOverlap ||
                    (candidate.markOverlap === best.markOverlap &&
                      (candidate.proximity < best.proximity ||
                        (candidate.proximity === best.proximity &&
                          candidate.anchorPenalty < best.anchorPenalty)))))))))
      ) {
        best = candidate;
      }
    }
  }

  return best?.placement ?? { x: safeRight, y: preferredAbove, textAnchor: 'end' };
}
