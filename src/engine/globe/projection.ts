import { geoOrthographic, type GeoProjection } from 'd3-geo';
import type {
  GeoPoint,
  GlobeCamera,
  GlobeViewport,
  ProjectedPoint,
  ScreenPoint,
} from './types';

export const DEG_TO_RAD = Math.PI / 180;
export const RAD_TO_DEG = 180 / Math.PI;

/** Small numerical tolerance on spherical dot product at the limb. */
export const HORIZON_TOLERANCE = 1e-6;

/** Radius threshold below which inverse projection returns camera center. */
const CENTER_EPSILON = 1e-9;

/** Default latitude clamp for interactive camera pitch (avoids pole flips). */
export const DEFAULT_MAX_LATITUDE = 85;

/**
 * Normalizes a longitude in degrees into [-180, 180].
 * Positive multiples of 180 (e.g. 180, 540) normalize to 180; negative ones to -180.
 */
export function wrapLongitude(degrees: number): number {
  if (!Number.isFinite(degrees)) return 0;
  let wrapped = ((((degrees + 180) % 360) + 360) % 360) - 180;
  if (wrapped === -180 && degrees > 0) {
    wrapped = 180;
  }
  return wrapped === 0 ? 0 : wrapped;
}

/**
 * Clamps latitude to [-maxAbsLatitude, maxAbsLatitude].
 * Defaults to 85° for interactive camera clamping; pass 90 for full geographic coordinates.
 */
export function clampLatitude(degrees: number, maxAbsLatitude = DEFAULT_MAX_LATITUDE): number {
  if (!Number.isFinite(degrees)) return 0;
  const limit = Math.max(0, Math.min(90, Math.abs(maxAbsLatitude)));
  if (degrees > limit) return limit;
  if (degrees < -limit) return -limit;
  return degrees === 0 ? 0 : degrees;
}

/** Converts geographic coordinates in degrees to a 3D Cartesian unit vector. */
export function geoToUnitVector(point: GeoPoint): readonly [number, number, number] {
  const phi = point.lat * DEG_TO_RAD;
  const lambda = point.lng * DEG_TO_RAD;
  const cosPhi = Math.cos(phi);
  return [cosPhi * Math.cos(lambda), cosPhi * Math.sin(lambda), Math.sin(phi)];
}

/**
 * Orthographic projection of a geographic point (degrees) to screen CSS pixels.
 * Depth is the cosine of the angular distance from camera center in [-1, 1];
 * points with depth >= -HORIZON_TOLERANCE lie on the visible hemisphere.
 */
export function projectPoint(
  point: GeoPoint,
  camera: GlobeCamera,
  viewport: GlobeViewport,
): ProjectedPoint {
  const phi = point.lat * DEG_TO_RAD;
  const lambda = point.lng * DEG_TO_RAD;
  const phi0 = camera.centerLat * DEG_TO_RAD;
  const lambda0 = camera.centerLng * DEG_TO_RAD;
  const dLambda = lambda - lambda0;

  const cosPhi = Math.cos(phi);
  const sinPhi = Math.sin(phi);
  const cosPhi0 = Math.cos(phi0);
  const sinPhi0 = Math.sin(phi0);
  const cosD = Math.cos(dLambda);
  const sinD = Math.sin(dLambda);

  const x = viewport.radius * cosPhi * sinD;
  const y = viewport.radius * (cosPhi0 * sinPhi - sinPhi0 * cosPhi * cosD);
  const depth = sinPhi0 * sinPhi + cosPhi0 * cosPhi * cosD;

  return {
    x: viewport.cx + x,
    y: viewport.cy - y,
    depth,
    visible: depth >= -HORIZON_TOLERANCE,
  };
}

/**
 * Inverse orthographic projection from screen CSS pixels to geographic coordinates (degrees).
 * Returns null for points outside the visible Earth disc.
 */
export function invertPoint(
  point: ScreenPoint,
  camera: GlobeCamera,
  viewport: GlobeViewport,
): GeoPoint | null {
  if (!Number.isFinite(viewport.radius) || viewport.radius <= 0) {
    return null;
  }

  const x = (point.x - viewport.cx) / viewport.radius;
  const y = (viewport.cy - point.y) / viewport.radius;
  const rho = Math.hypot(x, y);

  if (rho > 1 + 1e-9) {
    return null;
  }

  if (rho < CENTER_EPSILON) {
    return {
      lat: clampLatitude(camera.centerLat, 90),
      lng: wrapLongitude(camera.centerLng),
    };
  }

  const rhoClamped = Math.min(1, rho);
  const c = Math.asin(rhoClamped);
  const sinC = Math.sin(c);
  const cosC = Math.cos(c);

  const phi0 = camera.centerLat * DEG_TO_RAD;
  const lambda0 = camera.centerLng * DEG_TO_RAD;
  const sinPhi0 = Math.sin(phi0);
  const cosPhi0 = Math.cos(phi0);

  const sinPhi = Math.max(-1, Math.min(1, cosC * sinPhi0 + (y * sinC * cosPhi0) / rhoClamped));
  const phi = Math.asin(sinPhi);
  const lambda =
    lambda0 + Math.atan2(x * sinC, rhoClamped * cosPhi0 * cosC - y * sinPhi0 * sinC);

  return {
    lat: clampLatitude(phi * RAD_TO_DEG, 90),
    lng: wrapLongitude(lambda * RAD_TO_DEG),
  };
}

/**
 * Configures a D3 orthographic projection matching `projectPoint` / `invertPoint` exactly.
 */
export function createOrthographicProjection(
  camera: GlobeCamera,
  viewport: GlobeViewport,
): GeoProjection {
  return geoOrthographic()
    .translate([viewport.cx, viewport.cy])
    .scale(viewport.radius)
    .rotate([-camera.centerLng, -camera.centerLat, 0])
    .clipAngle(90)
    .precision(0.5);
}

/**
 * Updates an existing D3 orthographic projection in place to avoid per-frame allocations.
 */
export function syncOrthographicProjection(
  projection: GeoProjection,
  camera: GlobeCamera,
  viewport: GlobeViewport,
): GeoProjection {
  return projection
    .translate([viewport.cx, viewport.cy])
    .scale(viewport.radius)
    .rotate([-camera.centerLng, -camera.centerLat, 0]);
}

/**
 * Computes pixel-budget-aware DPR per spec Section 4.7.
 */
export function computeEffectiveDpr(width: number, height: number, rawDpr: number): number {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return 1;
  }
  const safeDpr = Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1;
  const isCompact = width < 768;
  const pixelBudget = isCompact ? 3_000_000 : 6_000_000;
  const maxDpr = isCompact ? 3 : 2.5;
  const budgetDpr = Math.sqrt(pixelBudget / (width * height));
  return Math.max(0.5, Math.min(safeDpr, maxDpr, budgetDpr));
}

export interface ViewportLayoutOptions {
  sideReservePx?: number;
  verticalReservePx?: number;
}

/**
 * Computes centered globe viewport dimensions in CSS pixels.
 * Keeps the Earth centered symmetrically while leaving breathing room for header/footer chrome.
 */
export function computeGlobeViewport(
  width: number,
  height: number,
  dpr: number,
  zoom: number,
  options: ViewportLayoutOptions = {},
): GlobeViewport {
  const safeW = Math.max(0, Number.isFinite(width) ? width : 0);
  const safeH = Math.max(0, Number.isFinite(height) ? height : 0);
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;

  const isCompactPortrait = safeW < 768 && safeH >= safeW;
  const sideReserve =
    options.sideReservePx ?? (isCompactPortrait ? Math.max(14, safeW * 0.055) : Math.max(24, safeW * 0.08));
  const verticalReserve =
    options.verticalReservePx ?? (isCompactPortrait ? Math.max(76, safeH * 0.14) : Math.max(58, safeH * 0.1));

  const baseRadius = Math.max(0, Math.min(safeW / 2 - sideReserve, safeH / 2 - verticalReserve));

  return {
    width: safeW,
    height: safeH,
    dpr: computeEffectiveDpr(safeW, safeH, dpr),
    cx: safeW / 2,
    cy: safeH / 2,
    radius: baseRadius * safeZoom,
  };
}
