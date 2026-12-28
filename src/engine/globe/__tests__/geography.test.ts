import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildGeography,
  countryAtPoint,
  getCountryFocusPoint,
  isPointInBounds,
  resolveAtlasCountryCode,
} from '../geography';

/**
 * Helper building a clockwise spherical GeoJSON ring (D3 convention for exterior rings).
 */
function cwBox(west: number, south: number, east: number, north: number): [number, number][] {
  return [
    [west, south],
    [west, north],
    [east, north],
    [east, south],
    [west, south],
  ];
}

/** Counter-clockwise spherical GeoJSON ring (D3 convention for interior holes). */
function ccwBox(west: number, south: number, east: number, north: number): [number, number][] {
  return [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south],
  ];
}

describe('globe geography indexing and spherical lookup', () => {
  it('converts numeric ISO IDs including leading zeroes and handles missing IDs safely', () => {
    expect(resolveAtlasCountryCode(4)).toBe('AF');
    expect(resolveAtlasCountryCode('4')).toBe('AF');
    expect(resolveAtlasCountryCode('004')).toBe('AF');
    expect(resolveAtlasCountryCode('076')).toBe('BR');
    expect(resolveAtlasCountryCode(352)).toBe('IS');
    expect(resolveAtlasCountryCode(undefined, { name: 'N. Cyprus' })).toBeNull();
    expect(resolveAtlasCountryCode(undefined, { name: 'Kosovo' })).toBeNull();
    expect(resolveAtlasCountryCode(undefined, {})).toBeNull();
  });

  it('indexes polygons, multipolygons, holes, and missing-ID features from synthetic geography', () => {
    const syntheticCollection: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        // Synthetic polygon with a hole (numeric 352 -> IS).
        {
          type: 'Feature',
          id: '352',
          properties: { name: 'Synthetic Island' },
          geometry: {
            type: 'Polygon',
            coordinates: [cwBox(-10, 10, 10, 30), ccwBox(-3, 17, 3, 23)],
          },
        },
        // Synthetic multipolygon with two disjoint islands (numeric 004 -> AF, leading zero).
        {
          type: 'Feature',
          id: '004',
          properties: { name: 'Synthetic Archipelago' },
          geometry: {
            type: 'MultiPolygon',
            coordinates: [[cwBox(20, -20, 30, -10)], [cwBox(35, -20, 42, -12)]],
          },
        },
        // Feature without numeric ID (retained as land polygon with null ISO code).
        {
          type: 'Feature',
          properties: { name: 'Somaliland' },
          geometry: {
            type: 'Polygon',
            coordinates: [cwBox(50, 0, 56, 6)],
          },
        },
      ],
    };

    const geo = buildGeography(syntheticCollection, '110m');
    expect(geo.countries).toHaveLength(3);
    expect(geo.byCode.get('IS')).toHaveLength(1);
    expect(geo.byCode.get('AF')).toHaveLength(1);

    // Point on outer land ring matches IS.
    expect(countryAtPoint({ lat: 12, lng: -8 }, geo)).toBe('IS');
    // Point inside the hole returns null (ocean/enclave cavity).
    expect(countryAtPoint({ lat: 20, lng: 0 }, geo)).toBeNull();
    // Both disjoint multipolygon islands match AF.
    expect(countryAtPoint({ lat: -15, lng: 25 }, geo)).toBe('AF');
    expect(countryAtPoint({ lat: -16, lng: 38 }, geo)).toBe('AF');
    // Open ocean returns null.
    expect(countryAtPoint({ lat: -40, lng: -120 }, geo)).toBeNull();
    // Unmapped territory without numeric ID returns null rather than crashing.
    expect(countryAtPoint({ lat: 3, lng: 53 }, geo)).toBeNull();

    const focusPt = getCountryFocusPoint('IS', geo);
    expect(focusPt).not.toBeNull();
    expect(focusPt!.lat).toBeCloseTo(20, 0);
  });

  it('handles wrapped antimeridian bounding boxes accurately', () => {
    const wrappedBounds = [
      [175, -20],
      [-175, -10],
    ] as const;

    expect(isPointInBounds({ lat: -15, lng: 178 }, wrappedBounds)).toBe(true);
    expect(isPointInBounds({ lat: -15, lng: -178 }, wrappedBounds)).toBe(true);
    expect(isPointInBounds({ lat: -15, lng: 180 }, wrappedBounds)).toBe(true);
    expect(isPointInBounds({ lat: -15, lng: -180 }, wrappedBounds)).toBe(true);
    expect(isPointInBounds({ lat: -15, lng: 0 }, wrappedBounds)).toBe(false);
    expect(isPointInBounds({ lat: 5, lng: 179 }, wrappedBounds)).toBe(false);

    // Synthetic polygon straddling the ±180° antimeridian (numeric 242 -> FJ).
    const antimeridianCollection: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          id: '242',
          properties: { name: 'Synthetic Dateline Island' },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [176, -20],
                [176, -14],
                [-176, -14],
                [-176, -20],
                [176, -20],
              ],
            ],
          },
        },
      ],
    };

    const geo = buildGeography(antimeridianCollection, '110m');
    expect(geo.countries[0]!.bounds[0][0]).toBeGreaterThan(geo.countries[0]!.bounds[1][0]);
    expect(countryAtPoint({ lat: -17, lng: 179 }, geo)).toBe('FJ');
    expect(countryAtPoint({ lat: -17, lng: -179 }, geo)).toBe('FJ');
    expect(countryAtPoint({ lat: -17, lng: 0 }, geo)).toBeNull();
  });

  it('decodes the vendored world-atlas@2.0.2 110m TopoJSON cleanly', () => {
    const topoPath = path.resolve(
      process.cwd(),
      'public/assets/travel/geo/countries-110m.json',
    );
    const topology = JSON.parse(readFileSync(topoPath, 'utf8'));
    const geo = buildGeography(topology, '110m');

    expect(geo.resolution).toBe('110m');
    expect(geo.countries.length).toBeGreaterThan(150);
    // Leading-zero numeric IDs resolve properly (004 -> AF, 076 -> BR, 036 -> AU).
    expect(geo.byCode.has('AF')).toBe(true);
    expect(geo.byCode.has('BR')).toBe(true);
    expect(geo.byCode.has('AU')).toBe(true);
    // Open Pacific ocean returns null.
    expect(countryAtPoint({ lat: 0, lng: -140 }, geo)).toBeNull();
  });
});
