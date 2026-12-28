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
