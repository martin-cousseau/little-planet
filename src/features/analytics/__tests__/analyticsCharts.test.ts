// @vitest-environment happy-dom
import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { mount } from '@/features/shared/__tests__/dom';
import {
  measureSvgTextRect,
  rectOverlapArea,
  type ChartDatum,
} from '../chartLayout';
import { BarChart } from '../charts/BarChart';
import { StackedBarChart } from '../charts/StackedBarChart';
import { TrendChart } from '../charts/TrendChart';

function assertNoInvalidSvgNumbers(container: HTMLElement) {
  const svgs = [...container.querySelectorAll('svg')];
  expect(svgs.length).toBeGreaterThan(0);
  for (const svg of svgs) {
    expect(svg.innerHTML).not.toMatch(/NaN|Infinity/);
  }
}

function assertReferenceLabelClearsDataLabels(container: HTMLElement) {
  const svgs = [...container.querySelectorAll('svg[role="img"]')];
  expect(svgs.length).toBeGreaterThan(0);

  for (const svg of svgs) {
    const refLabel = svg.querySelector<SVGTextElement>('[data-chart-reference-label="true"]');
    expect(refLabel, 'expected rendered reference label').not.toBeNull();

    const rx = Number(refLabel!.getAttribute('x'));
    const ry = Number(refLabel!.getAttribute('y'));
    const anchor = (refLabel!.getAttribute('text-anchor') ?? 'end') as 'start' | 'middle' | 'end';
    const refText = refLabel!.textContent ?? '';
    expect(Number.isFinite(rx) && Number.isFinite(ry)).toBe(true);

    const refRect = measureSvgTextRect(rx, ry, refText, anchor, 11);
    const dataLabels = [...svg.querySelectorAll<SVGTextElement>('[data-chart-label="true"]')];
    expect(dataLabels.length).toBeGreaterThan(0);

    for (const dl of dataLabels) {
      const dx = Number(dl.getAttribute('x'));
      const dy = Number(dl.getAttribute('y'));
      const dlText = dl.textContent ?? '';
      const dlRect = measureSvgTextRect(dx, dy, dlText, 'middle', 11);
      expect(
        rectOverlapArea(refRect, dlRect, 4, 2),
        `reference "${refText}" at (${rx},${ry}, ${anchor}) overlapped data label "${dlText}" at (${dx},${dy})`,
      ).toBe(0);
    }
  }
}

describe('handwritten inline SVG charts', () => {
  it('renders direct labels for every point, dashed rolling paths, baselines, gaps, disconnected missing segments, PR diamonds, and accessible table', async () => {
    const data: ChartDatum[] = [
      { key: '2026-12-20', label: '12/20', value: 4, displayValue: '4', rolling: 4, startDay: '2026-12-20' },
      { key: '2026-12-21', label: '12/21', value: 5, displayValue: '5', rolling: 4.5, isPr: true, startDay: '2026-12-21' },
      { key: '2026-12-22', label: '12/22', value: null, displayValue: '', rolling: null, startDay: '2026-12-22' },
      { key: '2026-12-23', label: '12/23', value: null, displayValue: '', rolling: null, startDay: '2026-12-23' },
      { key: '2026-12-24', label: '12/24', value: null, displayValue: '', rolling: null, startDay: '2026-12-24' },
      { key: '2026-12-25', label: '12/25', value: 6, displayValue: '6', rolling: 5, startDay: '2026-12-25' },
      { key: '2026-12-26', label: '12/26', value: 5, displayValue: '5', rolling: 5.2, startDay: '2026-12-26' },
    ];

    const view = await mount(
      createElement(TrendChart, {
        title: 'Mood trend',
        description: 'Mood points with rolling mean and gap.',
        data,
        gaps: [{ start: '2026-12-22', endExclusive: '2026-12-25', days: 3 }],
        reference: { value: 5, label: 'Baseline 5.0 (n=4)', kind: 'baseline' },
        domain: [1, 6],
        formatValue: (v) => v.toFixed(1),
        initialWidth: 340,
      }),
    );

    try {
      assertNoInvalidSvgNumbers(view.container);

      // Every raw mark has a direct numeric label
      const points = view.container.querySelectorAll('[data-chart-point="true"]');
      const labels = view.container.querySelectorAll('[data-chart-label="true"]');
      expect(points).toHaveLength(4);
      expect(labels).toHaveLength(4);
      expect([...labels].map((el) => el.textContent)).toEqual(['4', '5', '6', '5']);

      // Disconnected raw line segments across the 3-day missing gap (2 separate paths)
      expect(view.container.querySelectorAll('[data-chart-raw-path="true"]')).toHaveLength(2);

      // Dashed rolling-average paths present
      expect(view.container.querySelectorAll('[data-chart-rolling="true"]').length).toBeGreaterThanOrEqual(2);

      // Baseline reference and gap rectangle present
      expect(view.container.querySelector('[data-chart-reference="true"]')).not.toBeNull();
      expect(view.container.querySelector('[data-chart-gap="true"]')).not.toBeNull();

      // PR diamond present
      expect(view.container.querySelectorAll('[data-chart-pr="true"]')).toHaveLength(1);

      // Collapsible accessible table exposes exact values
      expect(view.container.querySelector('table')).not.toBeNull();
      expect(view.container.querySelectorAll('tbody tr')).toHaveLength(7);
    } finally {
      await view.unmount();
    }
  });

  it('renders single observation safely without fabricated lines and splits dense 30D series across rows at mobile width', async () => {
    const singleView = await mount(
      createElement(TrendChart, {
        title: 'Single point',
        description: 'One observation.',
        data: [{ key: '2026-12-28', label: '12/28', value: 7.5, displayValue: '7.5' }],
        formatValue: (v) => `${v} h`,
        initialWidth: 320,
      }),
    );
    try {
      assertNoInvalidSvgNumbers(singleView.container);
      expect(singleView.container.querySelectorAll('[data-chart-point="true"]')).toHaveLength(1);
      expect(singleView.container.querySelectorAll('[data-chart-raw-path="true"]')).toHaveLength(0);
      expect(singleView.container.textContent).toContain('7.5');
    } finally {
      await singleView.unmount();
    }

    // Dense 30-day series at 320px splits into multiple SVG rows without dropping any data points
    const dense: ChartDatum[] = Array.from({ length: 30 }, (_, i) => ({
      key: `2026-12-${String(i + 1).padStart(2, '0')}`,
      label: `12/${i + 1}`,
      value: 5 + (i % 3),
      displayValue: `${5 + (i % 3)}.0`,
    }));

    const denseView = await mount(
      createElement(TrendChart, {
        title: 'Dense 30D',
        description: '30 points at phone width.',
        data: dense,
        formatValue: (v) => v.toFixed(1),
        initialWidth: 320,
      }),
    );
    try {
      assertNoInvalidSvgNumbers(denseView.container);
      // Multiple rows created so no labels overlap, while preserving all points via rows/pagination
      expect(denseView.container.querySelectorAll('svg[role="img"]').length).toBeGreaterThan(1);
      expect(denseView.container.querySelectorAll('tbody tr')).toHaveLength(30);
    } finally {
      await denseView.unmount();
    }
  });

  it('marks partial periods and labels every bar in BarChart and StackedBarChart', async () => {
    const barView = await mount(
      createElement(BarChart, {
        title: 'Weekly workouts',
        description: 'Weekly counts with partial current week.',
        data: [
          { key: '2026-12-14', label: 'Dec 14', value: 4, displayValue: '4', rolling: 3.5, partial: false },
          { key: '2026-12-21', label: 'Dec 21', value: 0, displayValue: '0', rolling: 3.0, partial: false },
          { key: '2026-12-28', label: 'Dec 28', value: 1, displayValue: '1', rolling: null, partial: true },
        ],
        reference: { value: 4, label: 'Ref 4/wk', kind: 'target' },
        formatValue: (v) => v.toFixed(1),
        initialWidth: 328,
      }),
    );

    try {
      assertNoInvalidSvgNumbers(barView.container);
      expect(barView.container.querySelectorAll('[data-partial="true"]')).toHaveLength(1);
      const labels = [...barView.container.querySelectorAll('[data-chart-label="true"]')].map(
        (el) => el.textContent,
      );
      expect(labels).toEqual(['4', '0', '1']);
    } finally {
      await barView.unmount();
    }

    const stackedView = await mount(
      createElement(StackedBarChart, {
        title: 'Journal split',
        description: 'Private and shared counts.',
        data: [
          {
            key: '2026-12-21',
            label: 'Dec 21',
            total: 3,
            displayTotal: '3',
            segments: [
              { id: 'private', label: 'Private', value: 2, displayValue: '2', color: '#5b9e8d' },
              { id: 'shared', label: 'Shared', value: 1, displayValue: '1', color: '#d89b62' },
            ],
          },
          {
            key: '2026-12-28',
            label: 'Dec 28',
            total: 0,
            displayTotal: '0',
            partial: true,
            segments: [],
          },
        ],
        series: [
          { id: 'private', label: 'Private', color: '#5b9e8d' },
          { id: 'shared', label: 'Shared', color: '#d89b62' },
        ],
        initialWidth: 328,
      }),
    );

    try {
      assertNoInvalidSvgNumbers(stackedView.container);
      const totals = [...stackedView.container.querySelectorAll('[data-chart-label="true"]')].map(
        (el) => el.textContent,
      );
      expect(totals).toEqual(['3', '0']);
      expect(stackedView.container.querySelectorAll('[data-partial="true"]').length).toBeGreaterThanOrEqual(1);
    } finally {
      await stackedView.unmount();
    }
  });

  it('places TrendChart and BarChart reference labels without covering data labels near the baseline (QA-24)', async () => {
    const scenarios: Array<{
      name: string;
      kind: 'trend' | 'bar';
      width: number;
      domain?: readonly [number, number];
      reference: { value: number; label: string; kind: 'baseline' | 'target' };
      data: ChartDatum[];
    }> = [
      {
        name: 'TrendChart long mood baseline on narrow iPhone with values oscillating around baseline',
        kind: 'trend',
        width: 328,
        domain: [1, 6],
        reference: { value: 4.8, label: 'Baseline 4.8 · Good (n=6)', kind: 'baseline' },
        data: [
          { key: 'd1', label: '12/23', value: 4, displayValue: '4.0' },
          { key: 'd2', label: '12/24', value: 5, displayValue: '5.0' },
          { key: 'd3', label: '12/25', value: 5, displayValue: '5.0' },
          { key: 'd4', label: '12/26', value: 5, displayValue: '5.0' },
          { key: 'd5', label: '12/27', value: 5, displayValue: '5.0' },
          { key: 'd6', label: '12/28', value: 5, displayValue: '5.0' },
        ],
      },
      {
        name: 'TrendChart constant ceiling series on laptop width',
        kind: 'trend',
        width: 520,
        domain: [1, 6],
        reference: { value: 6, label: 'Baseline 6.0 · Radiant (n=5)', kind: 'baseline' },
        data: [
          { key: 'd1', label: '12/24', value: 6, displayValue: '6.0' },
          { key: 'd2', label: '12/25', value: 6, displayValue: '6.0' },
          { key: 'd3', label: '12/26', value: 6, displayValue: '6.0' },
          { key: 'd4', label: '12/27', value: 6, displayValue: '6.0' },
          { key: 'd5', label: '12/28', value: 6, displayValue: '6.0' },
        ],
      },
      {
        name: 'TrendChart zig-zag across baseline at phone width',
        kind: 'trend',
        width: 328,
        domain: [1, 6],
        reference: { value: 4.5, label: 'Baseline 4.5 (n=6)', kind: 'baseline' },
        data: [
          { key: 'd1', label: '12/23', value: 5, displayValue: '5.0' },
          { key: 'd2', label: '12/24', value: 4, displayValue: '4.0' },
          { key: 'd3', label: '12/25', value: 5, displayValue: '5.0' },
          { key: 'd4', label: '12/26', value: 4, displayValue: '4.0' },
          { key: 'd5', label: '12/27', value: 5, displayValue: '5.0' },
          { key: 'd6', label: '12/28', value: 4, displayValue: '4.0' },
        ],
      },
      {
        name: 'BarChart rightmost bar at target pace flips label to clear edge',
        kind: 'bar',
        width: 328,
        reference: { value: 4, label: 'Ref 4/wk', kind: 'target' },
        data: [
          { key: 'w1', label: 'Dec 7', value: 2, displayValue: '2' },
          { key: 'w2', label: 'Dec 14', value: 1, displayValue: '1' },
          { key: 'w3', label: 'Dec 21', value: 3, displayValue: '3' },
          { key: 'w4', label: 'Dec 28', value: 4, displayValue: '4' },
        ],
      },
      {
        name: 'BarChart all bars matching target pace on laptop width',
        kind: 'bar',
        width: 520,
        reference: { value: 4, label: 'Ref 4/wk', kind: 'target' },
        data: [
          { key: 'w1', label: 'Dec 7', value: 4, displayValue: '4' },
          { key: 'w2', label: 'Dec 14', value: 4, displayValue: '4' },
          { key: 'w3', label: 'Dec 21', value: 4, displayValue: '4' },
          { key: 'w4', label: 'Dec 28', value: 4, displayValue: '4' },
        ],
      },
    ];

    for (const scenario of scenarios) {
      const view = await mount(
        createElement(scenario.kind === 'trend' ? TrendChart : BarChart, {
          title: scenario.name,
          description: scenario.name,
          data: scenario.data,
          domain: scenario.domain,
          reference: scenario.reference,
          formatValue: (v: number) => v.toFixed(1),
          initialWidth: scenario.width,
        }),
      );
      try {
        assertNoInvalidSvgNumbers(view.container);
        assertReferenceLabelClearsDataLabels(view.container);
      } finally {
        await view.unmount();
      }
    }

    // Verify BarChart rightmost collision specifically flips to start anchor while staying right on the reference line
    const barFlipView = await mount(
      createElement(BarChart, {
        title: 'Right bar collision',
        description: 'Rightmost bar reaches target.',
        data: [
          { key: 'w1', label: 'Dec 7', value: 1, displayValue: '1' },
          { key: 'w2', label: 'Dec 14', value: 1, displayValue: '1' },
          { key: 'w3', label: 'Dec 21', value: 1, displayValue: '1' },
          { key: 'w4', label: 'Dec 28', value: 4, displayValue: '4' },
        ],
        reference: { value: 4, label: 'Ref 4/wk', kind: 'target' },
        formatValue: (v: number) => v.toFixed(1),
        initialWidth: 328,
      }),
    );
    try {
      const refText = barFlipView.container.querySelector('[data-chart-reference-label="true"]');
      expect(refText?.getAttribute('text-anchor')).toBe('start');
      assertReferenceLabelClearsDataLabels(barFlipView.container);
    } finally {
      await barFlipView.unmount();
    }
  });
});
