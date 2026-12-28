/**
 * Little Planet v2 — 2:1 Isometric Projection Math
 * Aligned with the studio_64 / nb3-pixel-craft spatial ruler:
 * - 32 logical px = 1 meter (1 tile width = 32px, 1 tile height = 16px)
 * - 45° azimuth, 30° orthographic elevation
 * - Integer display zoom levels (2x, 3x, 4x) for zero-mixel rendering
 */

export const TILE_WIDTH = 32;
export const TILE_HEIGHT = 16;
export const ELEVATION_STEP_PX = 16;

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
  zoom: IntegerZoom;
}

/**
 * Clamp any numeric zoom value to the nearest supported integer zoom (1..4).
 */
export function clampIntegerZoom(value: number): IntegerZoom {
  const rounded = Math.round(value);
  if (rounded <= 1) return 1;
  if (rounded >= 4) return 4;
  return rounded as IntegerZoom;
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
