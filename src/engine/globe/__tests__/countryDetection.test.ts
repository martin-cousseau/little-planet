import { describe, expect, it } from 'vitest';
import {
  COUNTRY_DWELL_MS,
  createCountryFocusState,
  detectVisibleCountry,
  lockCountryFocus,
  OCEAN_DWELL_MS,
  stepCountryFocus,
  unlockCountryFocus,
} from '../countryDetection';
import { buildGeography } from '../geography';
import type { GlobeCamera, GlobeViewport } from '../types';

function cwBox(west: number, south: number, east: number, north: number): [number, number][] {
  return [
    [west, south],
    [west, north],
    [east, north],
    [east, south],
    [west, south],
  ];
}

const VIEWPORT: GlobeViewport = {
  width: 800,
  height: 800,
  dpr: 2,
  cx: 400,
  cy: 400,
  radius: 300,
};

/**
 * 100% synthetic countries around the equator & prime meridian:
 * - Country A (352 / IS): [-15, -15] to [15, 15] with a narrow ocean channel at [-1.5, -1.5] to [1.5, 1.5]
 * - Country B (554 / NZ): [16, -15] to [40, 15]
 * - Country C (124 / CA): small island [-50, 20] to [-46, 24]
 */
function buildSyntheticGeo() {
  const collection: GeoJSON.FeatureCollection = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        id: '352',
        properties: { name: 'Synthetic Ring Land' },
        geometry: {
          type: 'Polygon',
          coordinates: [
            cwBox(-18, -18, 18, 18),
            // Narrow central ocean lagoon (CCW hole) to test regional dominance.
            [
              [-2, -2],
              [2, -2],
              [2, 2],
              [-2, 2],
              [-2, -2],
            ],
          ],
        },
      },
      {
        type: 'Feature',
        id: '554',
        properties: { name: 'Synthetic Neighbor' },
        geometry: {
          type: 'Polygon',
          coordinates: [cwBox(20, -18, 45, 18)],
        },
      },
      {
        type: 'Feature',
        id: '124',
        properties: { name: 'Synthetic Tiny Island' },
        geometry: {
          type: 'Polygon',
          coordinates: [cwBox(-52, 18, -48, 22)],
        },
      },
    ],
  };
  return buildGeography(collection, '110m');
}

describe('country detection and focus hysteresis', () => {
  const geo = buildSyntheticGeo();

  it('detects the exact center country even for a small island', () => {
    const camera: GlobeCamera = { centerLat: 20, centerLng: -50, zoom: 1 };
    const result = detectVisibleCountry(camera, VIEWPORT, geo);

    expect(result.code).toBe('CA');
    expect(result.confidence).toBeGreaterThanOrEqual(0.5);
  });

  it('uses weighted regional dominance when exact center is narrow ocean surrounded by land', () => {
    // Center (0, 0) lies in the narrow ocean lagoon inside Synthetic Ring Land (IS).
    const camera: GlobeCamera = { centerLat: 0, centerLng: 0, zoom: 1 };
    const result = detectVisibleCountry(camera, VIEWPORT, geo);

    expect(result.code).toBe('IS');
    expect(result.confidence).toBeGreaterThanOrEqual(0.35);
  });

  it('returns null over open ocean without substituting another country', () => {
    const camera: GlobeCamera = { centerLat: -40, centerLng: -120, zoom: 1 };
    const result = detectVisibleCountry(camera, VIEWPORT, geo);

    expect(result.code).toBeNull();
    expect(result.confidence).toBe(0);
  });

  it('applies boundary-crossing and ocean dwell hysteresis before switching focus', () => {
    let state = createCountryFocusState('IS');

    // Brief border glance toward NZ (< COUNTRY_DWELL_MS) keeps current IS focus.
    state = stepCountryFocus(state, { code: 'NZ', confidence: 0.8 }, 1000);
    expect(state.currentCode).toBe('IS');
    expect(state.candidateCode).toBe('NZ');

    state = stepCountryFocus(state, { code: 'NZ', confidence: 0.8 }, 1000 + COUNTRY_DWELL_MS - 50);
    expect(state.currentCode).toBe('IS');

    // Sustained dwell >= COUNTRY_DWELL_MS commits NZ.
    state = stepCountryFocus(state, { code: 'NZ', confidence: 0.8 }, 1000 + COUNTRY_DWELL_MS);
    expect(state.currentCode).toBe('NZ');
    expect(state.candidateCode).toBeNull();

    // Moving over ocean waits OCEAN_DWELL_MS (700ms) before clearing.
    state = stepCountryFocus(state, { code: null, confidence: 0 }, 2000);
    expect(state.currentCode).toBe('NZ');

    state = stepCountryFocus(state, { code: null, confidence: 0 }, 2000 + OCEAN_DWELL_MS - 100);
    expect(state.currentCode).toBe('NZ');

    state = stepCountryFocus(state, { code: null, confidence: 0 }, 2000 + OCEAN_DWELL_MS);
    expect(state.currentCode).toBeNull();
  });

  it('preserves an explicit country lock until explicitly unlocked', () => {
    let state = createCountryFocusState(null);
    state = lockCountryFocus(state, 'CA', 100);
    expect(state.currentCode).toBe('CA');
    expect(state.lockedCode).toBe('CA');

    // Automatic detection of NZ or ocean cannot override an active lock.
    state = stepCountryFocus(state, { code: 'NZ', confidence: 1 }, 500);
    state = stepCountryFocus(state, { code: 'NZ', confidence: 1 }, 1500);
    expect(state.currentCode).toBe('CA');

    // Unlocking resumes normal hysteresis toward detected countries.
    state = unlockCountryFocus(state, 2000);
    expect(state.lockedCode).toBeNull();
    state = stepCountryFocus(state, { code: 'NZ', confidence: 1 }, 2100);
    expect(state.currentCode).toBe('CA');
    state = stepCountryFocus(state, { code: 'NZ', confidence: 1 }, 2100 + COUNTRY_DWELL_MS);
    expect(state.currentCode).toBe('NZ');
  });
});
