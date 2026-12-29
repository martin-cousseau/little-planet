/**
 * Which tiles something stands on. The walk grid, the footprint that build mode
 * shows and the rules for a new spot all ask here, so they can never disagree.
 */

/** A tile is taken once something covers more than this much of it, along both axes. */
export const COLLISION_INSET = 0.3;

/** A footprint as it was drawn, in fractions of tiles. */
export interface TileBox {
  tileX: number;
  tileY: number;
  width: number;
  depth: number;
}

/** A rectangle of whole tiles. */
export interface TileRect {
  x: number;
  y: number;
  width: number;
  depth: number;
}

/** The tiles along one axis that are covered far enough, as a first and a last one. Empty if first > last. */
function coveredSpan(start: number, size: number): [number, number] {
  const covered = (tile: number) =>
    Math.min(tile + 1, start + size) - Math.max(tile, start) > COLLISION_INSET;
  let first = Math.floor(start);
  let last = Math.ceil(start + size) - 1;
  while (first <= last && !covered(first)) first++;
  while (last >= first && !covered(last)) last--;
  return [first, last];
}

/** The tiles that a footprint takes, or null for something as thin as a railing. */
export function occupiedRect({ tileX, tileY, width, depth }: TileBox): TileRect | null {
  const [left, right] = coveredSpan(tileX, width);
  const [back, front] = coveredSpan(tileY, depth);
  return left > right || back > front
    ? null : { x: left, y: back, width: right - left + 1, depth: front - back + 1 };
}

/** Something in a level. */
export interface StandingObject {
  tileX: number;
  tileY: number;
  footprint: { width: number; depth: number };
  /**
   * The tiles that it takes, if it has been moved. Some footprints cover a tile by exactly
   * `COLLISION_INSET`. Measured anew somewhere else, rounding could decide the other way.
   */
  taken?: TileRect | null;
}

export function takenBy({ tileX, tileY, footprint: { width, depth }, taken }: StandingObject): TileRect | null {
  return taken === undefined ? occupiedRect({ tileX, tileY, width, depth }) : taken;
}

/** The same, except that along a thin side it is the tile in the middle. This is what a position refers to. */
function anchorRect({ tileX, tileY, width, depth }: TileBox): TileRect {
  const span = (start: number, size: number) => {
    const [first, last] = coveredSpan(start, size);
    return first > last ? [Math.floor(start + size / 2), 1] as const : [first, last - first + 1] as const;
  };
  const [x, columns] = span(tileX, width);
  const [y, rows] = span(tileY, depth);
  return { x, y, width: columns, depth: rows };
}

/** The smallest rectangle of tiles around everything that belongs together. */
export function tileBlock(boxes: readonly TileBox[]): TileRect {
  const rects = boxes.map(anchorRect);
  const x = Math.min(...rects.map((rect) => rect.x));
  const y = Math.min(...rects.map((rect) => rect.y));
  return {
    x, y,
    width: Math.max(...rects.map((rect) => rect.x + rect.width)) - x,
    depth: Math.max(...rects.map((rect) => rect.y + rect.depth)) - y,
  };
}

export function tilesIn({ x, y, width, depth }: TileRect): { x: number; y: number }[] {
  return Array.from({ length: width * depth }, (_, i) => ({ x: x + (i % width), y: y + Math.floor(i / width) }));
}

export {
  BAR_FRAME_BOUNDS,
  distinctAssemblyRotations,
  mountKindOf,
  mountLevelsOf,
  SUNLIT_MOUNT_TRACKS,
  type MountKind,
  type MountTrack,
} from './mountTracks';
