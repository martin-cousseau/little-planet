import type { AABB3D, Direction8, Footprint, MapObjectAnchor, PlatePlacement, ScreenBounds } from './types';

/**
 * Little Planet v2 — 2:1 Isometric Projection Math
 * - A tile is 64 × 32 world pixels, and one elevation step is as tall as a tile
 * - 45° azimuth, 30° orthographic elevation
 * - Continuous zoom, drawn without smoothing
 */

export const TILE_WIDTH = 64;
export const TILE_HEIGHT = 32;
export const ELEVATION_STEP_PX = 32;

export const MIN_ZOOM = 0.55;
export const MAX_ZOOM = 3;

/** Only the retired PhaseZeroShell still zooms in whole steps. */
export type IntegerZoom = 1 | 2 | 3 | 4;

export interface WorldPoint {
  x: number;
  y: number;
  z: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface CameraState {
  originX: number;
  originY: number;
  zoom: number;
}

/** Pass a lower `min` where the whole room only fits below MIN_ZOOM, as on a phone. */
export function clampZoom(value: number, min = MIN_ZOOM): number {
  return Number.isNaN(value) ? min : Math.min(MAX_ZOOM, Math.max(min, value));
}

/** The largest zoom that shows all of `bounds` in a viewport. */
export function fitZoom({ left, right, top, bottom }: ScreenBounds, width: number, height: number): number {
  return clampZoom(Math.min(width / (right - left), height / (bottom - top)), 0);
}

/**
 * Scales a logical world-pixel length into CSS screen pixels at the active camera zoom.
 * Shared by canvas-drawn world badges (e.g. floating mood emojis) and world-space DOM
 * overlays (e.g. pinned map notes) so both scale identically with camera zoom.
 */
export function scaleWorldPx(worldPx: number, zoom: number): number {
  if (!Number.isFinite(worldPx) || !Number.isFinite(zoom) || zoom <= 0) return 0;
  return worldPx * zoom;
}

/**
 * Project a 3D world tile coordinate (x, y, z) to screen pixels.
 * +x goes south-east (right & down), +y goes south-west (left & down), +z goes up.
 */
export function worldToScreen(point: WorldPoint, camera: CameraState): ScreenPoint {
  const logicalX = (point.x - point.y) * (TILE_WIDTH / 2);
  const logicalY = (point.x + point.y) * (TILE_HEIGHT / 2) - point.z * ELEVATION_STEP_PX;

  return {
    x: camera.originX + logicalX * camera.zoom,
    y: camera.originY + logicalY * camera.zoom,
  };
}

/**
 * Inverse-project a screen pixel (sx, sy) back to world tile coordinates at a known elevation z.
 */
export function screenToWorld(screen: ScreenPoint, camera: CameraState, z = 0): WorldPoint {
  const logicalX = (screen.x - camera.originX) / camera.zoom;
  const logicalY = (screen.y - camera.originY) / camera.zoom + z * ELEVATION_STEP_PX;

  const halfW = TILE_WIDTH / 2;
  const halfH = TILE_HEIGHT / 2;

  const x = (logicalX / halfW + logicalY / halfH) / 2;
  const y = (logicalY / halfH - logicalX / halfW) / 2;

  return { x, y, z };
}

export const isoToScreen = worldToScreen;
export const screenToIso = screenToWorld;

export function tileToWorldCenter(tx: number, ty: number, z = 0): WorldPoint {
  return { x: tx + 0.5, y: ty + 0.5, z };
}

export function worldToTile(point: Pick<WorldPoint, 'x' | 'y'>): ScreenPoint {
  return { x: Math.floor(point.x), y: Math.floor(point.y) };
}

/** The back corner of a tile. */
export function tileToWorld(tileX: number, tileY: number, z = 0): WorldPoint {
  return { x: tileX, y: tileY, z };
}

/** World position, on the plane at elevation z, that a pixel of the painted plate shows. */
export function plateToWorld(
  pixel: ScreenPoint, { originX, originY, scale }: Pick<PlatePlacement, 'originX' | 'originY' | 'scale'>, z = 0,
): WorldPoint {
  return screenToWorld(pixel, { originX, originY, zoom: 1 / scale }, z);
}

/** The pixel of the painted plate that shows a world position. */
export function worldToPlate(
  point: WorldPoint, { originX, originY, scale }: Pick<PlatePlacement, 'originX' | 'originY' | 'scale'>,
): ScreenPoint {
  return worldToScreen(point, { originX, originY, zoom: 1 / scale });
}

export function plateToTile(
  pixel: ScreenPoint, plate: Pick<PlatePlacement, 'originX' | 'originY' | 'scale'>, z = 0,
): ScreenPoint {
  return worldToTile(plateToWorld(pixel, plate, z));
}

export interface SpriteLayout {
  /** Offset from the projected back corner of the footprint, in world pixels. */
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Fits a sprite to a footprint without ever stretching it. At a multiplier of 1
 * the sprite is as wide as the projected footprint, which is exact for anything
 * drawn as an isometric box. The multiplier scales about the footprint's center,
 * except that a sprite wider than its footprint (a tree on its trunk) still
 * touches the ground at the footprint's front corner.
 */
export function uniformSpriteLayout(
  footprint: Footprint, sprite: { width: number; height: number },
  anchor: MapObjectAnchor = 'bottom_center', scaleMultiplier = 1,
): SpriteLayout {
  const span = footprint.width + footprint.depth;
  const width = span * TILE_WIDTH / 2 * scaleMultiplier;
  const height = width * sprite.height / sprite.width;
  const centerX = (footprint.width - footprint.depth) * TILE_WIDTH / 4;
  const centerY = span * TILE_HEIGHT / 4;
  const reach = span * TILE_HEIGHT / 4 * Math.min(1, scaleMultiplier);
  const rise = footprint.height * ELEVATION_STEP_PX;
  const top = anchor === 'bottom_center' ? centerY + reach - height
    : anchor === 'top_center' ? centerY - rise - reach
      : centerY - rise / 2 - height / 2;
  return { left: centerX - width / 2, top, width, height };
}

export function footprintToAABB(
  x: number, y: number, z: number, footprint: Footprint, rotation: 0 | 90 | 180 | 270 = 0,
): AABB3D {
  const swap = rotation === 90 || rotation === 270;
  return {
    xMin: x, xMax: x + (swap ? footprint.depth : footprint.width),
    yMin: y, yMax: y + (swap ? footprint.width : footprint.depth),
    zMin: z, zMax: z + footprint.height,
  };
}

export function projectAABBToScreenBounds(box: AABB3D, camera: CameraState): ScreenBounds {
  const { xMin, xMax, yMin, yMax, zMin, zMax } = box;
  const { originX, originY, zoom } = camera;
  return {
    left: originX + (xMin - yMax) * TILE_WIDTH / 2 * zoom,
    right: originX + (xMax - yMin) * TILE_WIDTH / 2 * zoom,
    top: originY + ((xMin + yMin) * TILE_HEIGHT / 2 - zMax * ELEVATION_STEP_PX) * zoom,
    bottom: originY + ((xMax + yMax) * TILE_HEIGHT / 2 - zMin * ELEVATION_STEP_PX) * zoom,
  };
}

/** Traverse the pick ray from the highest plane down, including fractional slabs.
 * Every elevation step advances both world axes by one tile in this projection.
 */
export function pickTileAtScreen(
  screen: ScreenPoint, camera: CameraState, getElevation: (tx: number, ty: number) => number,
  maxElevation = 16, gridWidth = Infinity, gridHeight = Infinity, minElevation = 0,
): WorldPoint | null {
  const base = screenToWorld(screen, camera);
  if (![base.x, base.y, maxElevation].every(Number.isFinite)) return null;
  const entry = Math.min(maxElevation, gridWidth - base.x, gridHeight - base.y);
  if (entry < 0) return null;
  let x = Math.floor(base.x + entry);
  let y = Math.floor(base.y + entry);
  while (x >= 0 && y >= 0) {
    if (x < gridWidth && y < gridHeight) {
      const z = getElevation(x, y);
      if (z >= minElevation && z <= maxElevation &&
          Math.floor(base.x + z) === x && Math.floor(base.y + z) === y) {
        return { x, y, z };
      }
    }
    const exitX = x - base.x;
    const exitY = y - base.y;
    if (Math.max(exitX, exitY) <= minElevation) break;
    if (exitX >= exitY) x--;
    if (exitY >= exitX) y--;
  }
  return null;
}

export const ISO_VERTICAL_SPEED_MULTIPLIER = 0.72;

/** Rotate normalized screen input onto the two ground axes, preserving analog strength. */
export function screenDirectionToIsoVelocity(dx: number, dy: number) {
  const scale = Math.SQRT1_2 / Math.max(1, Math.hypot(dx, dy));
  const vertical = dy * ISO_VERTICAL_SPEED_MULTIPLIER;
  return { vx: (vertical + dx) * scale, vy: (vertical - dx) * scale };
}

const COMPASS: Direction8[] = ['E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE'];

export function velocityToDirection8(vx: number, vy: number, fallback: Direction8 = 'S'): Direction8 {
  if (Math.hypot(vx, vy) < 1e-8) return fallback;
  const octant = Math.round(Math.atan2(vx + vy, vx - vy) / (Math.PI / 4));
  return COMPASS[(octant + 8) % 8] ?? fallback;
}
