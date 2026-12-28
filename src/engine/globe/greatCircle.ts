import { geoInterpolate } from 'd3-geo';
import {
  clampLatitude,
  DEG_TO_RAD,
  geoToUnitVector,
  HORIZON_TOLERANCE,
  projectPoint,
  RAD_TO_DEG,
  wrapLongitude,
} from './projection';
import type { GeoPoint, GlobeArc, GlobeCamera, GlobeViewport, ScreenPoint } from './types';

const COINCIDENT_THRESHOLD_RAD = 1e-5;
const ANTIPODAL_DOT_THRESHOLD = -0.999999;

function dot3(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalize3(v: readonly [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len <= 1e-12) return [1, 0, 0];
  return [v[0] / len, v[1] / len, v[2] / len];
}

function unitVectorToGeo(v: readonly [number, number, number]): GeoPoint {
  const [x, y, z] = normalize3(v);
  const lat = Math.asin(Math.max(-1, Math.min(1, z))) * RAD_TO_DEG;
  const lng = Math.atan2(y, x) * RAD_TO_DEG;
  return {
    lat: clampLatitude(lat, 90),
    lng: wrapLongitude(lng),
  };
}

/** Great-circle angular distance in degrees between two geographic points. */
export function angularDistanceDegrees(from: GeoPoint, to: GeoPoint): number {
  const a = geoToUnitVector(from);
  const b = geoToUnitVector(to);
  const clampedDot = Math.max(-1, Math.min(1, dot3(a, b)));
  return Math.acos(clampedDot) * RAD_TO_DEG;
}

/**
 * Generates spherical great-circle samples between two geographic endpoints.
 *
 * - Returns an empty array for coincident or invalid endpoints.
 * - Preserves exact normalized start and end coordinates.
 * - Handles nearly antipodal points deterministically via an orthogonal reference axis.
 * - Subdivides arcs into roughly `maxStepDegrees` steps (default ~2°).
 */
export function buildGreatCircle(
  from: GeoPoint,
  to: GeoPoint,
  maxStepDegrees = 2,
): readonly GeoPoint[] {
  if (
    !Number.isFinite(from.lat) ||
    !Number.isFinite(from.lng) ||
    !Number.isFinite(to.lat) ||
    !Number.isFinite(to.lng)
  ) {
    return [];
  }

  const start: GeoPoint = {
    lat: clampLatitude(from.lat, 90),
    lng: wrapLongitude(from.lng),
  };
  const end: GeoPoint = {
    lat: clampLatitude(to.lat, 90),
    lng: wrapLongitude(to.lng),
  };

  const vecA = geoToUnitVector(start);
  const vecB = geoToUnitVector(end);
  const dot = Math.max(-1, Math.min(1, dot3(vecA, vecB)));
  const omegaRad = Math.acos(dot);

  if (omegaRad < COINCIDENT_THRESHOLD_RAD) {
    return [];
  }

  const stepDeg = Math.max(0.25, Number.isFinite(maxStepDegrees) ? maxStepDegrees : 2);
  const steps = Math.max(2, Math.ceil((omegaRad * RAD_TO_DEG) / stepDeg));
  const samples: GeoPoint[] = [start];

  if (dot <= ANTIPODAL_DOT_THRESHOLD) {
    // Deterministic orthogonal direction for antipodal / near-antipodal endpoints.
    const ref: readonly [number, number, number] =
      Math.abs(vecA[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const ortho = normalize3(cross3(vecA, ref));

    for (let i = 1; i < steps; i += 1) {
      const theta = (i / steps) * Math.PI;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      samples.push(
        unitVectorToGeo([
          cosT * vecA[0] + sinT * ortho[0],
          cosT * vecA[1] + sinT * ortho[1],
          cosT * vecA[2] + sinT * ortho[2],
        ]),
      );
    }
    samples.push(end);
    return samples;
  }

  const interpolate = geoInterpolate([start.lng, start.lat], [end.lng, end.lat]);
  for (let i = 1; i < steps; i += 1) {
    const [lng, lat] = interpolate(i / steps);
    samples.push({
      lat: clampLatitude(lat, 90),
      lng: wrapLongitude(lng),
    });
  }
  samples.push(end);

  return samples;
}

/**
 * Computes the exact horizon intersection point on the unit sphere between
 * two adjacent great-circle samples where `depth` crosses zero.
 */
function interpolateHorizonScreenPoint(
  a: GeoPoint,
  depthA: number,
  b: GeoPoint,
  depthB: number,
  camera: GlobeCamera,
  viewport: GlobeViewport,
): ScreenPoint {
  const denom = depthA - depthB;
  const t = Math.abs(denom) > 1e-12 ? Math.max(0, Math.min(1, depthA / denom)) : 0.5;

  const vA = geoToUnitVector(a);
  const vB = geoToUnitVector(b);
  const mid = normalize3([
    vA[0] + (vB[0] - vA[0]) * t,
    vA[1] + (vB[1] - vA[1]) * t,
    vA[2] + (vB[2] - vA[2]) * t,
  ]);

  const geo = unitVectorToGeo(mid);
  const projected = projectPoint(geo, camera, viewport);
  return { x: projected.x, y: projected.y };
}

/**
 * Projects a sampled great-circle path to visible screen-space polylines.
 *
 * Splits and clips precisely at the orthographic horizon so no back-side chords
 * or ghost segments ever appear across the hidden hemisphere.
 */
export function projectVisibleArc(
  samples: readonly GeoPoint[],
  camera: GlobeCamera,
  viewport: GlobeViewport,
): readonly ScreenPoint[][] {
  if (samples.length < 2 || viewport.radius <= 0) {
    return [];
  }

  const projected = samples.map((point) => projectPoint(point, camera, viewport));
  const segments: ScreenPoint[][] = [];
  let current: ScreenPoint[] = [];

  const flush = () => {
    if (current.length >= 2) {
      segments.push(current);
    }
    current = [];
  };

  for (let i = 0; i < projected.length; i += 1) {
    const curr = projected[i]!;
    const currVisible = curr.depth >= -HORIZON_TOLERANCE;

    if (i === 0) {
      if (currVisible) {
        current.push({ x: curr.x, y: curr.y });
      }
      continue;
    }

    const prev = projected[i - 1]!;
    const prevVisible = prev.depth >= -HORIZON_TOLERANCE;

    if (prevVisible && currVisible) {
      if (current.length === 0) {
        current.push({ x: prev.x, y: prev.y });
      }
      current.push({ x: curr.x, y: curr.y });
    } else if (prevVisible && !currVisible) {
      const horizon = interpolateHorizonScreenPoint(
        samples[i - 1]!,
        prev.depth,
        samples[i]!,
        curr.depth,
        camera,
        viewport,
      );
      if (current.length === 0) {
        current.push({ x: prev.x, y: prev.y });
      }
      current.push(horizon);
      flush();
    } else if (!prevVisible && currVisible) {
      flush();
      const horizon = interpolateHorizonScreenPoint(
        samples[i - 1]!,
        prev.depth,
        samples[i]!,
        curr.depth,
        camera,
        viewport,
      );
      current.push(horizon, { x: curr.x, y: curr.y });
    } else {
      flush();
    }
  }

  flush();
  return segments;
}

export interface ChronologicalStayInput {
  id: string;
  start_date: string;
  end_date: string | null;
  status: 'planned' | 'active' | 'completed';
  lat: number | null;
  lng: number | null;
}

/**
 * Builds chronological great-circle arc descriptors between consecutive eligible stays.
 *
 * Rules (spec Section 5.5):
 * - Sorts by `start_date ASC, end_date ASC NULLS LAST, id ASC`.
 * - Never bridges across an intervening stay with missing coordinates.
 * - Skips identical geographic endpoints.
 * - Suppresses ambiguous overlapping stays where ordering is indeterminate.
 */
export function buildChronologicalArcs(
  stays: readonly ChronologicalStayInput[],
): GlobeArc[] {
  if (stays.length < 2) return [];

  const sorted = [...stays].sort((a, b) => {
    if (a.start_date !== b.start_date) {
      return a.start_date < b.start_date ? -1 : 1;
    }
    if (a.end_date !== b.end_date) {
      if (a.end_date === null) return 1;
      if (b.end_date === null) return -1;
      return a.end_date < b.end_date ? -1 : 1;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const arcs: GlobeArc[] = [];

  for (let i = 0; i < sorted.length - 1; i += 1) {
    const from = sorted[i]!;
    const to = sorted[i + 1]!;

    // Never connect across an intervening stay with missing coordinates.
    if (
      from.lat === null ||
      from.lng === null ||
      to.lat === null ||
      to.lng === null ||
      !Number.isFinite(from.lat) ||
      !Number.isFinite(from.lng) ||
      !Number.isFinite(to.lat) ||
      !Number.isFinite(to.lng)
    ) {
      continue;
    }

    // Suppress ambiguous overlapping itineraries (same start day or strictly overlapping interior).
    if (from.start_date === to.start_date) {
      continue;
    }
    if (from.end_date !== null && from.end_date > to.start_date) {
      continue;
    }

    const fromPt: GeoPoint = { lat: from.lat, lng: from.lng };
    const toPt: GeoPoint = { lat: to.lat, lng: to.lng };
    const distRad = angularDistanceDegrees(fromPt, toPt) * DEG_TO_RAD;
    if (distRad < COINCIDENT_THRESHOLD_RAD) {
      continue;
    }

    arcs.push({
      id: `${from.id}->${to.id}`,
      fromId: from.id,
      toId: to.id,
      from: fromPt,
      to: toPt,
      planned: from.status === 'planned' || to.status === 'planned',
    });
  }

  return arcs;
}
