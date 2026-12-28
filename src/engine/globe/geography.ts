import { geoBounds, geoCentroid, geoContains } from 'd3-geo';
import { feature } from 'topojson-client';
import type { GeometryCollection, Topology } from 'topojson-specification';
import { countryCodeFromAtlasId } from '@/features/travel/countries';
import { clampLatitude, wrapLongitude } from './projection';
import type { GeoBoundsBox, GeoPoint, GlobeGeography, IndexedCountry } from './types';

export type { GlobeGeography, IndexedCountry } from './types';

const BOUNDS_EPSILON = 1e-6;

/**
 * Reviewed exception map for world-atlas@2.0.2 features that lack an official
 * ISO 3166-1 numeric identifier. Retained as land polygons with `code: null`
 * so disputed or composite territories never create ocean holes or false ISO matches.
 */
export const ATLAS_NAME_EXCEPTION_MAP: Readonly<Record<string, string | null>> = {
  'N. Cyprus': null,
  Somaliland: null,
  Kosovo: null,
  'Indian Ocean Ter.': null,
  'Siachen Glacier': null,
};

export function resolveAtlasCountryCode(
  id: string | number | undefined,
  properties?: Record<string, unknown> | null,
): string | null {
  const fromNumeric = countryCodeFromAtlasId(id);
  if (fromNumeric !== null) {
    return fromNumeric;
  }

  const name = typeof properties?.name === 'string' ? properties.name.trim() : '';
  if (name.length > 0 && Object.hasOwn(ATLAS_NAME_EXCEPTION_MAP, name)) {
    return ATLAS_NAME_EXCEPTION_MAP[name] ?? null;
  }

  return null;
}

function isTopologyWithCountries(
  value: unknown,
): value is Topology<{ countries: GeometryCollection }> {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.type !== 'Topology') return false;
  if (typeof candidate.objects !== 'object' || candidate.objects === null) return false;
  const objects = candidate.objects as Record<string, unknown>;
  return typeof objects.countries === 'object' && objects.countries !== null;
}

function isGeoFeatureCollection(
  value: unknown,
): value is GeoJSON.FeatureCollection<GeoJSON.Geometry> {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return candidate.type === 'FeatureCollection' && Array.isArray(candidate.features);
}

function computeBoundsArea(bounds: GeoBoundsBox): number {
  const [[west, south], [east, north]] = bounds;
  if (
    !Number.isFinite(west) ||
    !Number.isFinite(east) ||
    !Number.isFinite(south) ||
    !Number.isFinite(north)
  ) {
    return Infinity;
  }
  const lngSpan = west <= east ? east - west : 360 - west + east;
  const latSpan = Math.max(0, north - south);
  return lngSpan * latSpan;
}

/**
 * Checks whether a geographic point lies inside a spherical bounding box
 * produced by `d3-geo` `geoBounds()`, including boxes wrapping across the antimeridian
 * where `west > east`.
 */
export function isPointInBounds(point: GeoPoint, bounds: GeoBoundsBox): boolean {
  const [[west, south], [east, north]] = bounds;
  if (
    !Number.isFinite(west) ||
    !Number.isFinite(east) ||
    !Number.isFinite(south) ||
    !Number.isFinite(north)
  ) {
    return false;
  }

  const lat = clampLatitude(point.lat, 90);
  if (lat < south - BOUNDS_EPSILON || lat > north + BOUNDS_EPSILON) {
    return false;
  }

  const lng = wrapLongitude(point.lng);

  if (west <= east) {
    if (lng >= west - BOUNDS_EPSILON && lng <= east + BOUNDS_EPSILON) {
      return true;
    }
    // Treat +180 and -180 as the same meridian.
    if (
      Math.abs(lng) >= 180 - BOUNDS_EPSILON &&
      (west <= -180 + BOUNDS_EPSILON || east >= 180 - BOUNDS_EPSILON)
    ) {
      return true;
    }
    return false;
  }

  // Wrapped antimeridian bounds: e.g. west = 177.3, east = -179.8.
  return lng >= west - BOUNDS_EPSILON || lng <= east + BOUNDS_EPSILON;
}

/**
 * Decodes a world-atlas TopoJSON topology (or GeoJSON FeatureCollection) once,
 * indexing each country polygon with its ISO alpha-2 code and spherical bounding box.
 */
export function buildGeography(
  topology: unknown,
  resolution: '110m' | '50m',
): GlobeGeography {
  let rawFeatures: GeoJSON.Feature[];

  if (isTopologyWithCountries(topology)) {
    const converted = feature(topology, topology.objects.countries);
    rawFeatures = converted.features;
  } else if (isGeoFeatureCollection(topology)) {
    rawFeatures = topology.features;
  } else {
    throw new Error('Invalid geography topology: expected TopoJSON with objects.countries.');
  }

  const countries: IndexedCountry[] = [];
  const byCode = new Map<string, IndexedCountry[]>();

  for (const raw of rawFeatures) {
    const geom = raw.geometry;
    if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) {
      continue;
    }

    const polygonFeature: GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon> = {
      type: 'Feature',
      id: raw.id,
      properties: raw.properties ?? {},
      geometry: geom,
    };

    const [[west, south], [east, north]] = geoBounds(polygonFeature);
    const bounds: GeoBoundsBox = [
      [west, south],
      [east, north],
    ];
    const code = resolveAtlasCountryCode(
      raw.id as string | number | undefined,
      (raw.properties as Record<string, unknown> | null) ?? null,
    );

    const indexed: IndexedCountry = {
      code,
      geometry: polygonFeature,
      bounds,
      boundsArea: computeBoundsArea(bounds),
    };

    countries.push(indexed);

    if (code !== null) {
      const bucket = byCode.get(code);
      if (bucket) {
        bucket.push(indexed);
      } else {
        byCode.set(code, [indexed]);
      }
    }
  }

  return {
    countries,
    byCode,
    resolution,
  };
}

/**
 * Returns the ISO alpha-2 country code containing `point`, or `null` over open ocean
 * or unmapped disputed polygons. Uses bounds pre-filtering before spherical `geoContains`.
 */
export function countryAtPoint(
  point: GeoPoint,
  geography: GlobeGeography,
): string | null {
  if (!Number.isFinite(point.lat) || !Number.isFinite(point.lng)) {
    return null;
  }

  const lng = wrapLongitude(point.lng);
  const lat = clampLatitude(point.lat, 90);
  const normalizedPoint: GeoPoint = { lat, lng };
  const coord: [number, number] = [lng, lat];

  let bestMatch: IndexedCountry | null = null;

  for (const entry of geography.countries) {
    if (!isPointInBounds(normalizedPoint, entry.bounds)) {
      continue;
    }
    if (!geoContains(entry.geometry, coord)) {
      continue;
    }
    if (bestMatch === null || entry.boundsArea < bestMatch.boundsArea) {
      bestMatch = entry;
    }
  }

  return bestMatch?.code ?? null;
}

/**
 * Computes a representative geographic focus point for a country present in `geography`.
 */
export function getCountryFocusPoint(
  code: string,
  geography: GlobeGeography,
): GeoPoint | null {
  const entries = geography.byCode.get(code.toUpperCase());
  if (!entries || entries.length === 0) return null;

  const primary = entries[0]!;
  const [lng, lat] = geoCentroid(primary.geometry);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  return {
    lat: clampLatitude(lat, 90),
    lng: wrapLongitude(lng),
  };
}
