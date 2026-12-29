import { PreparedDepthGraph, sortRenderables } from './depthSort';
import {
  boundsEqual, sameFurnitureDrawable, unionBounds, type FurnitureDrawable,
} from './furnitureArt';
import type { MapObjectPlacement, ModularFloorSlab, RenderableItem, ScreenBounds } from './types';

export type MapDrawable = RenderableItem & { kind: 'map_object'; screenBounds: ScreenBounds } & (
  { placement: MapObjectPlacement; slab?: undefined } | { slab: ModularFloorSlab; placement?: undefined }
);

export type StillDrawable = MapDrawable | FurnitureDrawable;

export function overlaps(a: ScreenBounds, b: ScreenBounds): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

export function intersectBounds(a: ScreenBounds, b: ScreenBounds): ScreenBounds | null {
  if (!overlaps(a, b)) return null;
  return {
    left: Math.max(a.left, b.left),
    right: Math.min(a.right, b.right),
    top: Math.max(a.top, b.top),
    bottom: Math.min(a.bottom, b.bottom),
  };
}

export function paintBoundsOf(item: StillDrawable): ScreenBounds {
  return item.kind === 'furniture' ? item.paintBounds : item.screenBounds;
}

/**
 * The regions where two surviving items have reversed places in drawing order.
 * Uses an O(N) fast path when the surviving subsequence has no inversions.
 */
export function swappedAreas<T extends StillDrawable>(
  before: readonly T[],
  after: readonly T[],
): ScreenBounds[] {
  if (before === after || before.length < 2 || after.length < 2) return [];
  const rankAfter = new Map<string, number>();
  for (let i = 0; i < after.length; i++) rankAfter.set(after[i]!.id, i);

  const stayed: T[] = [];
  const stayedRanks: number[] = [];
  let inOrder = true;
  let prevRank = -1;
  for (let i = 0; i < before.length; i++) {
    const item = before[i]!;
    const rank = rankAfter.get(item.id);
    if (rank === undefined) continue;
    if (rank < prevRank) inOrder = false;
    prevRank = rank;
    stayed.push(item);
    stayedRanks.push(rank);
  }
  if (inOrder) return [];

  const areas: ScreenBounds[] = [];
  for (let i = 0; i < stayed.length; i++) {
    const rank = stayedRanks[i]!;
    const a = paintBoundsOf(stayed[i]!);
    for (let j = i + 1; j < stayed.length; j++) {
      if (stayedRanks[j]! > rank) continue;
      const intersection = intersectBounds(a, paintBoundsOf(stayed[j]!));
      if (intersection) areas.push(intersection);
    }
  }
  return areas;
}

/**
 * Computes the exact global chunk keys (`${column},${row}`) touched by `areas`
 * at `scale` (device pixels per world pixel), expanded outward by `margin` device pixels.
 */
export function affectedChunkKeys(
  areas: readonly ScreenBounds[],
  scale: number,
  chunkSize = 512,
  margin = 2,
): Set<string> {
  const keys = new Set<string>();
  for (const area of areas) {
    if (area.left >= area.right || area.top >= area.bottom) continue;
    const devLeft = Math.floor(area.left * scale) - margin;
    const devRight = Math.ceil(area.right * scale) + margin;
    const devTop = Math.floor(area.top * scale) - margin;
    const devBottom = Math.ceil(area.bottom * scale) + margin;
    const colStart = Math.floor(devLeft / chunkSize);
    const colEnd = Math.ceil(devRight / chunkSize);
    const rowStart = Math.floor(devTop / chunkSize);
    const rowEnd = Math.ceil(devBottom / chunkSize);
    for (let row = rowStart; row < rowEnd; row++) {
      for (let col = colStart; col < colEnd; col++) {
        keys.add(`${col},${row}`);
      }
    }
  }
  return keys;
}

/** Immutable snapshot of everything static in a modular room (map geometry + placed furniture). */
export interface StillRoom {
  readonly mapDecals: readonly MapDrawable[];
  readonly mapItems: readonly MapDrawable[];
  readonly furniture: readonly FurnitureDrawable[];
  /** Sorted back-to-front floor decals (furniture decals + ranked map decals). */
  readonly decals: readonly StillDrawable[];
  /** Sorted back-to-front world geometry (world furniture + ranked map objects & slabs). */
  readonly world: readonly StillDrawable[];
  /** Foreground overlay furniture in scene input order. */
  readonly overlays: readonly FurnitureDrawable[];
  /** Reusable static dependency graph for per-frame actor sorting. */
  readonly worldGraph: PreparedDepthGraph<StillDrawable>;
  /** Bounding box of all placed furniture paint bounds, or null when empty. */
  readonly furnitureBounds: ScreenBounds | null;
}

export function createStillRoom(
  mapDecals: readonly MapDrawable[],
  mapItems: readonly MapDrawable[],
  furniture: readonly FurnitureDrawable[] = [],
): StillRoom {
  const furnitureDecals: FurnitureDrawable[] = [];
  const furnitureWorld: FurnitureDrawable[] = [];
  const overlays: FurnitureDrawable[] = [];
  let furnitureBounds: ScreenBounds | null = null;

  for (const item of furniture) {
    furnitureBounds = furnitureBounds ? unionBounds(furnitureBounds, item.paintBounds) : item.paintBounds;
    if (item.layer === 'floor_decal') furnitureDecals.push(item);
    else if (item.layer === 'overlay') overlays.push(item);
    else furnitureWorld.push(item);
  }

  const decals: readonly StillDrawable[] =
    furnitureDecals.length === 0 ? mapDecals : sortRenderables<StillDrawable>([...furnitureDecals, ...mapDecals]);
  const worldInputs: readonly StillDrawable[] =
    furnitureWorld.length === 0 ? mapItems : [...furnitureWorld, ...mapItems];
  const worldGraph = new PreparedDepthGraph<StillDrawable>(worldInputs);

  return {
    mapDecals,
    mapItems,
    furniture: [...furniture],
    decals,
    world: worldGraph.staticOrder,
    overlays,
    worldGraph,
    furnitureBounds,
  };
}

/**
 * Returns the logical world-pixel damage rectangles between two still-room snapshots
 * that share the same map layout (furniture edits and any resulting order inversions).
 */
export function diffStillRoomFurniture(before: StillRoom, after: StillRoom): ScreenBounds[] {
  if (before === after) return [];
  const areas: ScreenBounds[] = [];
  const oldById = new Map<string, FurnitureDrawable>();
  for (const item of before.furniture) oldById.set(item.id, item);

  for (const item of after.furniture) {
    const previous = oldById.get(item.id);
    oldById.delete(item.id);
    if (!previous) {
      areas.push(item.paintBounds);
      continue;
    }
    if (sameFurnitureDrawable(previous, item)) continue;
    areas.push(previous.paintBounds);
    if (!boundsEqual(previous.paintBounds, item.paintBounds)) {
      areas.push(item.paintBounds);
    }
  }
  for (const removed of oldById.values()) {
    areas.push(removed.paintBounds);
  }

  areas.push(
    ...swappedAreas(before.decals, after.decals),
    ...swappedAreas(before.world, after.world),
    ...swappedAreas(before.overlays, after.overlays),
  );
  return areas;
}
