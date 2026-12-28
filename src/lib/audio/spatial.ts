import { SUNLIT_ELEVATION_PER_METRE } from '@/engine/atriumWorld';
import type { WorldPosition } from './types';

/**
 * Tiles per elevation step: 1 tile = 0.5 m horizontally, 1 m = SUNLIT_ELEVATION_PER_METRE steps.
 * ≈ 0.8165.
 */
export const ELEVATION_TO_TILES = 2 / SUNLIT_ELEVATION_PER_METRE;

export interface SpatialConfig {
  /** Full-volume zone around the listener, in tiles. */
  refDistance?: number;
  /** Silence beyond this distance, in tiles. */
  maxDistance?: number;
  rolloff?: number;
  /** Tiles for full left/right pan at zoom 1. */
  panSpanTiles?: number;
  /** Never hard-pan in headphones. */
  maxPan?: number;
  /** Gain multiplier when source and listener are on different floors (|dz| >= 2). */
  verticalMuffleGain?: number;
  cullThreshold?: number;
}

export interface SpatialOptions extends SpatialConfig {
  /** Camera zoom (> 0). Zooming in widens the stereo image. */
  zoom?: number;
  /** When false, panning is bypassed while distance attenuation stays. */
  spatialEnabled?: boolean;
}

export interface SpatialResult {
  gain: number;
  pan: number;
  audible: boolean;
  distance: number;
  lowpassHz: number;
}

export const SPATIAL_DEFAULTS: Required<SpatialConfig> = Object.freeze({
  refDistance: 2.5,
  maxDistance: 26,
  rolloff: 1.35,
  panSpanTiles: 12,
  maxPan: 0.82,
  verticalMuffleGain: 0.68,
  cullThreshold: 0.015,
});

const FLOOR_SEPARATION = 2;
const LOWPASS_NEAR_HZ = 16000;
const LOWPASS_FAR_HZ = 3200;
const LOWPASS_FLOOR_FACTOR = 0.65;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const finite = (value: number | undefined, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

/** Smooth clamped inverse-distance with a cosine tail to exactly 0 at maxDistance. */
export function distanceGain(distance: number, refDistance: number, maxDistance: number, rolloff: number): number {
  if (distance <= refDistance) return 1;
  if (distance >= maxDistance) return 0;
  const u = (distance - refDistance) / (maxDistance - refDistance);
  const inverse = refDistance / (refDistance + rolloff * (distance - refDistance));
  const window = (1 + Math.cos(Math.PI * u)) / 2;
  return inverse * (0.35 + 0.65 * window);
}

/** Pure isometric gain/pan/low-pass for a sound at `source` heard from `listener`. */
export function computeSpatialGainPan(
  source: WorldPosition,
  listener: WorldPosition,
  options: SpatialOptions = {},
): SpatialResult {
  const refDistance = Math.max(0.001, finite(options.refDistance, SPATIAL_DEFAULTS.refDistance));
  const maxDistance = Math.max(refDistance + 0.001, finite(options.maxDistance, SPATIAL_DEFAULTS.maxDistance));
  const rolloff = Math.max(0, finite(options.rolloff, SPATIAL_DEFAULTS.rolloff));
  const panSpanTiles = Math.max(0.001, finite(options.panSpanTiles, SPATIAL_DEFAULTS.panSpanTiles));
  const maxPan = clamp(finite(options.maxPan, SPATIAL_DEFAULTS.maxPan), 0, 1);
  const muffle = clamp(finite(options.verticalMuffleGain, SPATIAL_DEFAULTS.verticalMuffleGain), 0, 1);
  const cullThreshold = Math.max(0, finite(options.cullThreshold, SPATIAL_DEFAULTS.cullThreshold));
  const zoom = clamp(finite(options.zoom, 1), 0.55, 3);

  const dx = finite(source.x, 0) - finite(listener.x, 0);
  const dy = finite(source.y, 0) - finite(listener.y, 0);
  const dz = finite(source.z, 0) - finite(listener.z, 0);
  const distance = Math.sqrt(dx * dx + dy * dy + (ELEVATION_TO_TILES * dz) ** 2);

  const otherFloor = Math.abs(dz) >= FLOOR_SEPARATION;
  const gDist = distanceGain(distance, refDistance, maxDistance, rolloff);
  const gain = clamp(gDist * (otherFloor ? muffle : 1), 0, 1);

  let pan = 0;
  if (options.spatialEnabled !== false) {
    const span = panSpanTiles / zoom;
    pan = clamp((dx - dy) / span, -maxPan, maxPan);
    if (Object.is(pan, -0)) pan = 0;
  }

  const t = clamp(distance / maxDistance, 0, 1);
  const lowpassHz =
    (LOWPASS_NEAR_HZ + (LOWPASS_FAR_HZ - LOWPASS_NEAR_HZ) * t) * (otherFloor ? LOWPASS_FLOOR_FACTOR : 1);

  return { gain, pan, audible: gain >= cullThreshold, distance, lowpassHz };
}
