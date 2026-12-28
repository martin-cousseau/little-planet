import { describe, expect, it } from 'vitest';
import {
  clampLatitude,
  computeEffectiveDpr,
  computeGlobeViewport,
  createOrthographicProjection,
  invertPoint,
  projectPoint,
  wrapLongitude,
} from '../projection';
import type { GlobeCamera, GlobeViewport } from '../types';

const VIEWPORT: GlobeViewport = {
  width: 800,
  height: 600,
  dpr: 2,
  cx: 400,
  cy: 300,
  radius: 220,
};

describe('globe orthographic projection', () => {
  it('projects the camera center exactly to viewport center with depth 1', () => {
    const camera: GlobeCamera = { centerLat: 24, centerLng: -35, zoom: 1 };
    const projected = projectPoint({ lat: 24, lng: -35 }, camera, VIEWPORT);

    expect(projected.x).toBeCloseTo(VIEWPORT.cx, 6);
    expect(projected.y).toBeCloseTo(VIEWPORT.cy, 6);
    expect(projected.depth).toBeCloseTo(1, 6);
    expect(projected.visible).toBe(true);
  });

  it('places points 90 degrees away on the horizon rim and marks >90 degrees hidden', () => {
    const camera: GlobeCamera = { centerLat: 0, centerLng: 0, zoom: 1 };

    const eastRim = projectPoint({ lat: 0, lng: 90 }, camera, VIEWPORT);
    expect(eastRim.x).toBeCloseTo(VIEWPORT.cx + VIEWPORT.radius, 6);
    expect(eastRim.y).toBeCloseTo(VIEWPORT.cy, 6);
    expect(eastRim.depth).toBeCloseTo(0, 6);
    expect(eastRim.visible).toBe(true);

    const westRim = projectPoint({ lat: 0, lng: -90 }, camera, VIEWPORT);
    expect(westRim.x).toBeCloseTo(VIEWPORT.cx - VIEWPORT.radius, 6);
    expect(westRim.y).toBeCloseTo(VIEWPORT.cy, 6);
    expect(westRim.visible).toBe(true);

    const hidden = projectPoint({ lat: 0, lng: 92 }, camera, VIEWPORT);
    expect(hidden.depth).toBeLessThan(0);
    expect(hidden.visible).toBe(false);

    const antipode = projectPoint({ lat: 0, lng: 180 }, camera, VIEWPORT);
    expect(antipode.depth).toBeCloseTo(-1, 6);
    expect(antipode.visible).toBe(false);
  });

  it('round-trips projectPoint and invertPoint across hemispheres and tilted cameras', () => {
    const camera: GlobeCamera = { centerLat: 28, centerLng: -15, zoom: 1 };
    const samples = [
      { lat: 28, lng: -15 },
      { lat: 55, lng: 12 },
      { lat: -10, lng: -45 },
      { lat: 4, lng: 30 },
      { lat: 70, lng: -60 },
    ];

    for (const pt of samples) {
      const projected = projectPoint(pt, camera, VIEWPORT);
      expect(projected.visible).toBe(true);

      const inverted = invertPoint({ x: projected.x, y: projected.y }, camera, VIEWPORT);
      expect(inverted).not.toBeNull();
      expect(inverted!.lat).toBeCloseTo(pt.lat, 5);
      expect(inverted!.lng).toBeCloseTo(pt.lng, 5);
    }
  });

  it('handles North and South poles cleanly in forward and inverse projection', () => {
    const equatorCam: GlobeCamera = { centerLat: 0, centerLng: 0, zoom: 1 };
    const north = projectPoint({ lat: 90, lng: 0 }, equatorCam, VIEWPORT);
    expect(north.x).toBeCloseTo(VIEWPORT.cx, 6);
    expect(north.y).toBeCloseTo(VIEWPORT.cy - VIEWPORT.radius, 6);
    expect(north.visible).toBe(true);

    const invertedNorth = invertPoint({ x: north.x, y: north.y }, equatorCam, VIEWPORT);
    expect(invertedNorth).not.toBeNull();
    expect(invertedNorth!.lat).toBeCloseTo(90, 5);

    const south = projectPoint({ lat: -90, lng: 45 }, equatorCam, VIEWPORT);
    expect(south.x).toBeCloseTo(VIEWPORT.cx, 6);
    expect(south.y).toBeCloseTo(VIEWPORT.cy + VIEWPORT.radius, 6);
    expect(south.visible).toBe(true);

    const invertedSouth = invertPoint({ x: south.x, y: south.y }, equatorCam, VIEWPORT);
    expect(invertedSouth).not.toBeNull();
    expect(invertedSouth!.lat).toBeCloseTo(-90, 5);
  });

  it('normalizes longitudes across the antimeridian and projects consistently', () => {
    expect(wrapLongitude(0)).toBe(0);
    expect(wrapLongitude(180)).toBe(180);
    expect(wrapLongitude(-180)).toBe(-180);
    expect(wrapLongitude(181)).toBe(-179);
    expect(wrapLongitude(-181)).toBe(179);
    expect(wrapLongitude(360)).toBe(0);
    expect(wrapLongitude(-540)).toBe(-180);

    const pacificCam: GlobeCamera = { centerLat: -15, centerLng: 179, zoom: 1 };
    const eastOfDateline = { lat: -15, lng: -178 };
    const projected = projectPoint(eastOfDateline, pacificCam, VIEWPORT);
    expect(projected.visible).toBe(true);
    expect(projected.x).toBeGreaterThan(VIEWPORT.cx);

    const roundTrip = invertPoint({ x: projected.x, y: projected.y }, pacificCam, VIEWPORT);
    expect(roundTrip).not.toBeNull();
    expect(roundTrip!.lat).toBeCloseTo(-15, 5);
    expect(roundTrip!.lng).toBeCloseTo(-178, 5);
  });

  it('rejects screen points outside the globe disc and degenerate radii', () => {
    const camera: GlobeCamera = { centerLat: 0, centerLng: 0, zoom: 1 };

    expect(
      invertPoint({ x: VIEWPORT.cx + VIEWPORT.radius + 5, y: VIEWPORT.cy }, camera, VIEWPORT),
    ).toBeNull();
    expect(
      invertPoint({ x: VIEWPORT.cx + VIEWPORT.radius * 0.8, y: VIEWPORT.cy + VIEWPORT.radius * 0.8 }, camera, VIEWPORT),
    ).toBeNull();
    expect(
      invertPoint({ x: VIEWPORT.cx, y: VIEWPORT.cy }, camera, { ...VIEWPORT, radius: 0 }),
    ).toBeNull();
  });

  it('matches D3 geoOrthographic projection output for visible coordinates', () => {
    const camera: GlobeCamera = { centerLat: 15, centerLng: -40, zoom: 1 };
    const d3Proj = createOrthographicProjection(camera, VIEWPORT);
    const point = { lat: 35, lng: -20 };

    const manual = projectPoint(point, camera, VIEWPORT);
    const fromD3 = d3Proj([point.lng, point.lat]);

    expect(fromD3).not.toBeNull();
    expect(manual.x).toBeCloseTo(fromD3![0], 4);
    expect(manual.y).toBeCloseTo(fromD3![1], 4);
  });

  it('clamps latitude and computes pixel-budgeted DPR and symmetric centered viewports', () => {
    expect(clampLatitude(95)).toBe(85);
    expect(clampLatitude(-95)).toBe(-85);
    expect(clampLatitude(95, 90)).toBe(90);

    // Compact mobile budget: 3M pixels max, max DPR 3.
    const mobileDpr = computeEffectiveDpr(402, 874, 3);
    expect(mobileDpr).toBeGreaterThan(2);
    expect(402 * 874 * mobileDpr * mobileDpr).toBeLessThanOrEqual(3_000_005);

    // Desktop budget: 6M pixels max, max DPR 2.5.
    const desktopDpr = computeEffectiveDpr(1920, 1080, 3);
    expect(desktopDpr).toBeLessThanOrEqual(2.5);
    expect(1920 * 1080 * desktopDpr * desktopDpr).toBeLessThanOrEqual(6_000_005);

    const vp = computeGlobeViewport(1440, 900, 2, 1.5);
    expect(vp.cx).toBe(720);
    expect(vp.cy).toBe(450);
    expect(vp.radius).toBeGreaterThan(0);
    const baseVp = computeGlobeViewport(1440, 900, 2, 1);
    expect(vp.radius).toBeCloseTo(baseVp.radius * 1.5, 6);
  });
});
