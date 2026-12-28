import { describe, expect, it } from 'vitest';
import {
  calculateDomain,
  findGapSpanInRow,
  layoutChartRows,
  scaleY,
  slotCenterX,
  splitContinuousSegments,
  type ChartDatum,
} from '../chartLayout';

describe('chartLayout math', () => {
  it('computes safe padded domains for constant, empty, negative, and zero-baseline values', () => {
    expect(calculateDomain([])).toEqual([0, 1]);
    const constant = calculateDomain([5, 5, 5]);
    expect(constant[0]).toBeLessThan(5);
    expect(constant[1]).toBeGreaterThan(5);

    const zeroBase = calculateDomain([0, 0], undefined, { zeroBaseline: true });
    expect(zeroBase[0]).toBe(0);
    expect(zeroBase[1]).toBeGreaterThan(0);

    const withRef = calculateDomain([1, 2], 4, { zeroBaseline: true });
    expect(withRef[0]).toBe(0);
    expect(withRef[1]).toBeGreaterThanOrEqual(4);
  });

  it('splits dense series chronologically into balanced rows without dropping any points', () => {
    const points = Array.from({ length: 30 }, (_, i) => ({
      key: `2026-12-${String(i + 1).padStart(2, '0')}`,
      label: `12/${i + 1}`,
      value: i,
      displayValue: `${i}.5`,
    }));

    const rows = layoutChartRows(points, 300, 44);
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows) {
      expect(row.length).toBeLessThanOrEqual(Math.floor(300 / 44));
    }
    expect(rows.flat().map((p) => p.key)).toEqual(points.map((p) => p.key));
  });

  it('splits continuous segments at missing (null) measurements', () => {
    const data: ChartDatum[] = [
      { key: '1', label: '1', value: 4, displayValue: '4' },
      { key: '2', label: '2', value: 5, displayValue: '5' },
      { key: '3', label: '3', value: null, displayValue: '' },
      { key: '4', label: '4', value: 6, displayValue: '6' },
    ];
    const segments = splitContinuousSegments(data);
    expect(segments).toHaveLength(2);
    expect(segments[0]!.map((d) => d.key)).toEqual(['1', '2']);
    expect(segments[1]!.map((d) => d.key)).toEqual(['4']);
  });

  it('never produces NaN or Infinity coordinates and maps gap spans accurately', () => {
    expect(Number.isFinite(scaleY(5, [5, 5], 20, 100))).toBe(true);
    expect(Number.isFinite(slotCenterX(0, 1, 12, 300))).toBe(true);
    expect(Number.isFinite(slotCenterX(2, 5, 12, 300))).toBe(true);

    const row = [
      { key: '2026-12-01', startDay: '2026-12-01', endExclusiveDay: '2026-12-02' },
      { key: '2026-12-02', startDay: '2026-12-02', endExclusiveDay: '2026-12-03' },
      { key: '2026-12-03', startDay: '2026-12-03', endExclusiveDay: '2026-12-04' },
      { key: '2026-12-04', startDay: '2026-12-04', endExclusiveDay: '2026-12-05' },
    ];
    expect(
      findGapSpanInRow(row, { start: '2026-12-02', endExclusive: '2026-12-04', days: 2 }),
    ).toEqual({ startIndex: 1, endIndex: 2 });
  });
});
