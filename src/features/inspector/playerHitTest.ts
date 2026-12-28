/**
 * Which player, if any, is under a tap on the stage.
 *
 * Boxes follow the calibrated NB3 sprite as IsoRenderer draws it: the soles at
 * the projected ground point (elevation included), the figure about 156 world
 * pixels tall, everything scaled by the camera zoom. Where the two players
 * overlap, the one drawn last, in front, wins, the same as the depth sort.
 *
 * Wiring it into a tap handler takes three lines:
 *   const hit = pickPlayerAtScreenPoint({ x, y }, scene.players, renderer.camera);
 *   if (hit) { openInspector(hit); return; }
 */

import { worldToScreen, type CameraState, type ScreenPoint, type WorldPoint } from '@/engine/isoMath';
import { NB3_CELL_HEIGHT, NB3_FOOT_Y, NB3_RENDER_SCALE } from '@/engine/paperDoll';
import type { PlayerEntity, ScreenBounds } from '@/engine/types';
import type { InspectorTarget } from './inspectorData';

/** Sprite pixels from the soles to the top of the hair, inside a 96 × 144 NB3 cell. */
const NB3_FIGURE_SPRITE_HEIGHT = 128;
/** Sprite pixels across the shoulders and arms, the widest part of the figure. */
const NB3_FIGURE_SPRITE_WIDTH = 56;

/** ≈ 156 world pixels, the height the Sunlit Conservatory is calibrated to. */
export const NB3_HIT_HEIGHT = NB3_FIGURE_SPRITE_HEIGHT * NB3_RENDER_SCALE;
/** ≈ 68 world pixels. */
export const NB3_HIT_WIDTH = NB3_FIGURE_SPRITE_WIDTH * NB3_RENDER_SCALE;
/** The shoes reach a little below the ground point. */
export const NB3_HIT_BELOW_FEET = (NB3_CELL_HEIGHT - NB3_FOOT_Y) * NB3_RENDER_SCALE;

/** World coordinates with optional elevation (defaults to 0). */
export type HittablePosition = Pick<WorldPoint, 'x' | 'y'> & { z?: number };

/** Just what hit testing reads, so scene players and lightweight stand-ins both fit. */
export type HittablePlayer = Pick<PlayerEntity, 'isLocal'> & { position: HittablePosition };

export interface PlayerHitOptions {
  /** Extra screen pixels around each box, for fingers. Defaults to 0. */
  paddingPx?: number;
}

function toWorldPoint(position: HittablePosition): WorldPoint {
  return { x: position.x, y: position.y, z: position.z ?? 0 };
}

export function playerTarget(player: Pick<HittablePlayer, 'isLocal'>): InspectorTarget {
  return player.isLocal ? 'self' : 'partner';
}

/** Where the figure is on screen, in the canvas-local CSS pixels of the camera. */
export function playerScreenBounds(
  player: Pick<HittablePlayer, 'position'>, camera: CameraState, paddingPx = 0,
): ScreenBounds {
  const pad = Number.isFinite(paddingPx) ? Math.max(0, paddingPx) : 0;
  const foot = worldToScreen(toWorldPoint(player.position), camera);
  const halfWidth = (NB3_HIT_WIDTH / 2) * camera.zoom;
  return {
    left: foot.x - halfWidth - pad,
    right: foot.x + halfWidth + pad,
    top: foot.y - NB3_HIT_HEIGHT * camera.zoom - pad,
    bottom: foot.y + NB3_HIT_BELOW_FEET * camera.zoom + pad,
  };
}

function contains({ left, right, top, bottom }: ScreenBounds, { x, y }: ScreenPoint): boolean {
  return x >= left && x <= right && y >= top && y <= bottom;
}

/**
 * Positive when `a` is drawn after `b`. Like `sortRenderables`: nearer along
 * x + y first, then higher up, then lower on screen.
 */
export function compareDrawOrder(a: HittablePlayer, b: HittablePlayer, camera: CameraState): number {
  const posA = toWorldPoint(a.position);
  const posB = toWorldPoint(b.position);
  const depth = (posA.x + posA.y) - (posB.x + posB.y);
  if (Math.abs(depth) > 1e-6) return depth;
  const height = posA.z - posB.z;
  if (Math.abs(height) > 1e-6) return height;
  return worldToScreen(posA, camera).y - worldToScreen(posB, camera).y;
}

/** The frontmost player whose figure covers `point`, or null for a tap on the world. */
export function pickPlayerAtScreenPoint(
  point: ScreenPoint,
  players: readonly HittablePlayer[],
  camera: CameraState,
  { paddingPx = 0 }: PlayerHitOptions = {},
): InspectorTarget | null {
  if (
    !Number.isFinite(point.x)
    || !Number.isFinite(point.y)
    || !Number.isFinite(camera.originX)
    || !Number.isFinite(camera.originY)
    || !Number.isFinite(camera.zoom)
    || camera.zoom <= 0
  ) {
    return null;
  }
  let front: HittablePlayer | null = null;
  for (const player of players) {
    if (!contains(playerScreenBounds(player, camera, paddingPx), point)) continue;
    if (!front || compareDrawOrder(player, front, camera) > 0) front = player;
  }
  return front ? playerTarget(front) : null;
}
