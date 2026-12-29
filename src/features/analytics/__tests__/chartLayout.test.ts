import { describe, expect, it } from 'vitest';
import {
  calculateDomain,
  findGapSpanInRow,
  layoutChartRows,
  measureSvgTextRect,
  placeReferenceLabel,
  rectOverlapArea,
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

  it('places reference labels on the right above the line when clear and avoids colliding data labels and marks', () => {
    const assertNoDataLabelOverlap = (
      label: string,
      placement: ReturnType<typeof placeReferenceLabel>,
      dataLabels: readonly { cx: number; y: number; text: string }[],
    ) => {
      const refRect = measureSvgTextRect(placement.x, placement.y, label, placement.textAnchor);
      for (const dl of dataLabels) {
        const dlRect = measureSvgTextRect(dl.cx, dl.y, dl.text, 'middle');
        expect(rectOverlapArea(refRect, dlRect, 4, 2)).toBe(0);
      }
    };

    // 1. Collision-free chart keeps right-aligned default above reference line
    const clearLabels = [
      { cx: 50, y: 110, text: '1' },
      { cx: 150, y: 110, text: '1' },
      { cx: 270, y: 110, text: '1' },
    ];
    const clearPlacement = placeReferenceLabel({
      label: 'Ref 4/wk',
      refY: 40,
      plotLeft: 12,
      plotRight: 316,
      minY: 12,
      maxY: 136,
      dataLabels: clearLabels,
    });
    expect(clearPlacement).toEqual({ x: 316, y: 36, textAnchor: 'end' });

    // 2. Right-side data label within 14px flips reference label to clear left edge
    const rightCollisionLabels = [
      { cx: 50, y: 90, text: '2' },
      { cx: 150, y: 95, text: '1' },
      { cx: 278, y: 34, text: '4' },
    ];
    const leftFlip = placeReferenceLabel({
      label: 'Ref 4/wk',
      refY: 40,
      plotLeft: 12,
      plotRight: 316,
      minY: 12,
      maxY: 136,
      dataLabels: rightCollisionLabels,
    });
    expect(leftFlip.textAnchor).toBe('start');
    expect(leftFlip.x).toBe(12);
    expect(leftFlip.y).toBe(36);
    assertNoDataLabelOverlap('Ref 4/wk', leftFlip, rightCollisionLabels);

    // 3. All bars at the reference level: offsets above data labels without overlapping bars
    const allAtRefLabels = [
      { cx: 50, y: 33.8, text: '4' },
      { cx: 126, y: 33.8, text: '4' },
      { cx: 202, y: 33.8, text: '4' },
      { cx: 278, y: 33.8, text: '4' },
    ];
    const barMarks = allAtRefLabels.map((dl) => ({
      x1: dl.cx - 14,
      y1: 39.8,
      x2: dl.cx + 14,
      y2: 138,
    }));
    const barOffset = placeReferenceLabel({
      label: 'Ref 4/wk',
      refY: 39.8,
      plotLeft: 12,
      plotRight: 316,
      minY: 12,
      maxY: 136,
      dataLabels: allAtRefLabels,
      markRects: barMarks,
    });
    expect(barOffset.y).toBeGreaterThanOrEqual(12);
    expect(barOffset.y).toBeLessThanOrEqual(33.8 - 15);
    assertNoDataLabelOverlap('Ref 4/wk', barOffset, allAtRefLabels);
    const barRefRect = measureSvgTextRect(barOffset.x, barOffset.y, 'Ref 4/wk', barOffset.textAnchor);
    for (const mark of barMarks) {
      expect(rectOverlapArea(barRefRect, mark, 2, 2)).toBe(0);
    }

    // 4. All points at top of explicit domain [1, 6] (refY = 26, labelY = 17): moves cleanly below
    const topLabels = [
      { cx: 50, y: 17, text: '6.0' },
      { cx: 150, y: 17, text: '6.0' },
      { cx: 278, y: 17, text: '6.0' },
    ];
    const topMarks = topLabels.map((dl) => ({
      x1: dl.cx - 3.5,
      y1: 26 - 3.5,
      x2: dl.cx + 3.5,
      y2: 26 + 3.5,
    }));
    const topPlacement = placeReferenceLabel({
      label: 'Baseline 6.0 · Radiant (n=3)',
      refY: 26,
      plotLeft: 12,
      plotRight: 316,
      minY: 12,
      maxY: 136,
      dataLabels: topLabels,
      markRects: topMarks,
    });
    expect(topPlacement.y).toBeGreaterThan(26);
    expect(topPlacement.y).toBeLessThanOrEqual(136);
    assertNoDataLabelOverlap('Baseline 6.0 · Radiant (n=3)', topPlacement, topLabels);

    // 5. All points at bottom of domain (refY = 138, labelY = 129): stays within maxY and clears labels above
    const bottomLabels = [
      { cx: 50, y: 129, text: '1.0' },
      { cx: 150, y: 129, text: '1.0' },
      { cx: 278, y: 129, text: '1.0' },
    ];
    const bottomPlacement = placeReferenceLabel({
      label: 'Baseline 1.0 (n=3)',
      refY: 138,
      plotLeft: 12,
      plotRight: 316,
      minY: 12,
      maxY: 136,
      dataLabels: bottomLabels,
    });
    expect(bottomPlacement.y).toBeLessThanOrEqual(136);
    expect(bottomPlacement.y).toBeLessThanOrEqual(129 - 15);
    assertNoDataLabelOverlap('Baseline 1.0 (n=3)', bottomPlacement, bottomLabels);
  });
});
