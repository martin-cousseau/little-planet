import { describe, expect, it } from 'vitest';
import {
  angularDistanceDegrees,
  buildChronologicalArcs,
  buildGreatCircle,
  projectVisibleArc,
} from '../greatCircle';
import type { GlobeCamera, GlobeViewport } from '../types';

const VIEWPORT: GlobeViewport = {
  width: 800,
  height: 600,
  dpr: 2,
  cx: 400,
  cy: 300,
  radius: 220,
};

describe('great-circle arcs and horizon clipping', () => {
  it('preserves exact endpoints and follows the shortest northern great circle', () => {
    const from = { lat: 45, lng: -60 };
    const to = { lat: 45, lng: 20 };
    const samples = buildGreatCircle(from, to, 2);

    expect(samples.length).toBeGreaterThan(15);
    expect(samples[0]).toEqual(from);
    expect(samples[samples.length - 1]).toEqual(to);

    // Midpoint of a northern hemisphere great circle curves poleward (> 45°).
    const mid = samples[Math.floor(samples.length / 2)]!;
    expect(mid.lat).toBeGreaterThan(45);
    expect(mid.lng).toBeCloseTo(-20, 0);
  });

  it('returns an empty array for coincident endpoints', () => {
    expect(buildGreatCircle({ lat: 12.5, lng: -45.25 }, { lat: 12.5, lng: -45.25 })).toEqual([]);
  });

  it('handles near-antipodal and exact antipodal points deterministically without NaN', () => {
    const a = { lat: 20, lng: 30 };
    const b = { lat: -20, lng: -150 };

    const first = buildGreatCircle(a, b, 5);
    const second = buildGreatCircle(a, b, 5);

    expect(first).toEqual(second);
    expect(first.length).toBeGreaterThan(20);
    expect(first[0]).toEqual(a);
    expect(first[first.length - 1]).toEqual(b);
    expect(first.every((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng))).toBe(true);
  });

  it('takes the shortest path across the antimeridian dateline', () => {
    const westOfDateline = { lat: 10, lng: 170 };
    const eastOfDateline = { lat: 10, lng: -170 };

    expect(angularDistanceDegrees(westOfDateline, eastOfDateline)).toBeLessThan(21);

    const samples = buildGreatCircle(westOfDateline, eastOfDateline, 2);
    expect(samples.length).toBeGreaterThanOrEqual(10);
    // Every intermediate longitude stays near ±180°, never drifting near 0°.
    for (const pt of samples) {
      expect(Math.abs(pt.lng)).toBeGreaterThan(169);
    }
  });

  it('clips horizon-crossing arcs cleanly and omits fully hidden back-side arcs', () => {
    const camera: GlobeCamera = { centerLat: 0, centerLng: 0, zoom: 1 };

    // Fully back-side arc: 120°E to 160°E while camera faces 0°.
    const backSamples = buildGreatCircle({ lat: 0, lng: 120 }, { lat: 0, lng: 160 }, 2);
    expect(projectVisibleArc(backSamples, camera, VIEWPORT)).toEqual([]);

    // Arc crossing from visible front (0°) past the eastern limb (130°E).
    const crossingSamples = buildGreatCircle({ lat: 0, lng: 0 }, { lat: 0, lng: 130 }, 2);
    const polylines = projectVisibleArc(crossingSamples, camera, VIEWPORT);
    expect(polylines).toHaveLength(1);

    const line = polylines[0]!;
    expect(line[0]!.x).toBeCloseTo(VIEWPORT.cx, 3);
    // Final clipped point lies on the visible disc rim (distance ≈ radius).
    const last = line[line.length - 1]!;
    const distFromCenter = Math.hypot(last.x - VIEWPORT.cx, last.y - VIEWPORT.cy);
    expect(distFromCenter).toBeCloseTo(VIEWPORT.radius, 1);

    // Every projected point lies within the globe disc (no chords across hidden back side).
    for (const pt of line) {
      expect(Math.hypot(pt.x - VIEWPORT.cx, pt.y - VIEWPORT.cy)).toBeLessThanOrEqual(
        VIEWPORT.radius + 0.5,
      );
    }
  });

  it('builds chronological arcs while respecting coordinate gaps and overlapping stays', () => {
    const arcs = buildChronologicalArcs([
      {
        id: 'stay-3',
        start_date: '2026-03-01',
        end_date: '2026-03-10',
        status: 'planned',
        lat: -33.4,
        lng: -70.6,
      },
      {
        id: 'stay-1',
        start_date: '2026-01-01',
        end_date: '2026-01-10',
        status: 'completed',
        lat: 64.1,
        lng: -21.9,
      },
      {
        id: 'stay-2',
        start_date: '2026-01-10',
        end_date: '2026-02-01',
        status: 'completed',
        lat: 45.4,
        lng: -75.7,
      },
      {
        id: 'stay-gap',
        start_date: '2026-02-05',
        end_date: '2026-02-15',
        status: 'completed',
        lat: null,
        lng: null,
      },
    ]);

    // Connects stay-1 -> stay-2, but does NOT bridge across stay-gap to stay-3.
    expect(arcs).toHaveLength(1);
    expect(arcs[0]!.fromId).toBe('stay-1');
    expect(arcs[0]!.toId).toBe('stay-2');
    expect(arcs[0]!.planned).toBe(false);
  });
});
