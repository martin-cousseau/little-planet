import { sortRenderables } from '@/engine/depthSort';
import {
  projectAABBToScreenBounds, screenToWorld, type CameraState, type ScreenPoint,
} from '@/engine/isoMath';
import { isWalkable, type WalkGrid } from '@/engine/pathfinding';
import type { AABB3D, ScreenBounds } from '@/engine/types';
import type { WorldPlacement } from '@/lib/supabase/client';
import { findCatalogItem, type CatalogItem, type Rotation } from './catalog';
import { WORLD_PIXELS } from './furnitureArt';

/** The part of a stored placement that decides where it stands. */
export type Placed = Pick<
  WorldPlacement,
  'id' | 'catalog_item_id' | 'tile_x' | 'tile_y' | 'elevation' | 'rotation'
>;

export type PlacementCheck =
  /** `ground` is the floor below, and `host` the table that a small thing stands on. */
  | { ok: true; elevation: number; ground: number; host: Placed | null }
  | { ok: false; reason: 'blocked' | 'uneven' | 'occupied' };

export const PLACEMENT_REASONS: Record<Extract<PlacementCheck, { ok: false }>['reason'], string> = {
  blocked: 'That spot isn’t open floor.',
  uneven: 'The floor isn’t level there.',
  occupied: 'Something is already there.',
};

/** The column keeps two decimals. Rounding here keeps local and stored rows the same. */
const roundElevation = (elevation: number) => Math.round(elevation * 100) / 100;

/** Floor boards and rugs differ by a hair. A step does not. */
const LEVEL_TOLERANCE = 0.15;

export function rotatedSize(item: CatalogItem, rotation: Rotation) {
  const { width, depth } = item.footprint;
  return rotation % 2 ? { width: depth, depth: width } : { width, depth };
}

/** The back corner that puts the middle of an item on the tapped tile. */
export function originForTile(item: CatalogItem, rotation: Rotation, tile: ScreenPoint): ScreenPoint {
  const { width, depth } = rotatedSize(item, rotation);
  return { x: tile.x - Math.floor((width - 1) / 2), y: tile.y - Math.floor((depth - 1) / 2) };
}

function tilesOf(item: CatalogItem, rotation: Rotation, x: number, y: number): ScreenPoint[] {
  const { width, depth } = rotatedSize(item, rotation);
  return Array.from({ length: width * depth }, (_, i) => ({
    x: x + (i % width),
    y: y + Math.floor(i / width),
  }));
}

function covers(placed: Placed, item: CatalogItem, tile: ScreenPoint): boolean {
  const { width, depth } = rotatedSize(item, placed.rotation);
  return tile.x >= placed.tile_x && tile.x < placed.tile_x + width &&
    tile.y >= placed.tile_y && tile.y < placed.tile_y + depth;
}

/** Everything whose footprint includes the tile. */
function occupants(placements: readonly Placed[], tile: ScreenPoint, ignoreId?: string) {
  return placements.flatMap((placed) => {
    const item = findCatalogItem(placed.catalog_item_id);
    return item && placed.id !== ignoreId && covers(placed, item, tile) ? [{ placed, item }] : [];
  });
}

/**
 * Whether an item fits with its back corner on (x, y), and at which height it
 * would stand. Every tile below it has to be open, level floor. Rugs go under
 * furniture, and small things go on top of tables.
 */
export function checkPlacement(
  grid: WalkGrid,
  placements: readonly Placed[],
  item: CatalogItem,
  x: number,
  y: number,
  rotation: Rotation,
  ignoreId?: string,
): PlacementCheck {
  const tiles = tilesOf(item, rotation, x, y);
  if (!tiles.every((tile) => isWalkable(grid, tile.x, tile.y))) return { ok: false, reason: 'blocked' };
  const floor = tiles.map((tile) => grid.tiles[tile.y]![tile.x]!);
  const heights = floor.map((tile) => tile.elevation);
  const ground = Math.max(...heights);
  if (floor.some((tile) => tile.stairSlope) || ground - Math.min(...heights) > LEVEL_TOLERANCE) {
    return { ok: false, reason: 'uneven' };
  }

  let elevation = ground;
  let host: Placed | null = null;
  for (const tile of tiles) {
    const rivals = occupants(placements, tile, ignoreId).filter(({ item: other }) => other.layer === item.layer);
    if (rivals.length === 0) continue;
    const table = rivals.find(({ item: other }) => other.surface !== undefined);
    // One thing per tile of a table top.
    if (!item.stackable || !table || rivals.length > 1) return { ok: false, reason: 'occupied' };
    elevation = table.placed.elevation + table.item.surface!;
    host = table.placed;
  }
  // The column keeps two decimals. Rounding here keeps local and stored rows the same.
  return { ok: true, elevation: roundElevation(elevation), ground, host };

}

/**
 * Puts every item at the height of the floor, or of the table, that is below it now.
 * A stored height can be from before the floor was changed. This is only for showing:
 * nothing is saved, and since the result depends on the tiles alone, both players see
 * the same. Rows that already fit are returned as they are.
 */
export function settlePlacements<T extends Placed>(grid: WalkGrid, placements: T[]): T[] {
  const groundBelow = (item: CatalogItem, placed: Placed) =>
    Math.max(...tilesOf(item, placed.rotation, placed.tile_x, placed.tile_y)
      .map((tile) => grid.tiles[tile.y]?.[tile.x]?.elevation ?? -Infinity));

  let changed = false;
  const settled = placements.map((placed) => {
    const item = findCatalogItem(placed.catalog_item_id);
    if (!item) return placed;
    let height = groundBelow(item, placed);
    if (item.stackable) {
      // It can only share a tile with a table by standing on it. See `checkPlacement`.
      for (const tile of tilesOf(item, placed.rotation, placed.tile_x, placed.tile_y)) {
        for (const { placed: table, item: other } of occupants(placements, tile, placed.id)) {
          if (other.layer !== item.layer || other.surface === undefined) continue;
          height = Math.max(height, groundBelow(other, table) + other.surface);
        }
      }
    }
    const elevation = roundElevation(height);
    if (!Number.isFinite(elevation) || elevation === placed.elevation) return placed;
    changed = true;
    return { ...placed, elevation };
  });
  return changed ? settled : placements;
}

/** Whether something stands on this item. It would be left floating in the air. */
export function isCarrying(placements: readonly Placed[], id: string): boolean {
  const placed = placements.find((row) => row.id === id);
  const item = findCatalogItem(placed?.catalog_item_id);
  if (!placed || !item || item.surface === undefined) return false;
  return tilesOf(item, placed.rotation, placed.tile_x, placed.tile_y).some((tile) =>
    occupants(placements, tile, id).some((other) => other.placed.elevation > placed.elevation + 0.1));
}

/**
 * The tile under the pointer. For something small, a table top that is seen at
 * that point comes before the floor behind it.
 */
export function pickPlacementTile(
  screen: ScreenPoint,
  camera: CameraState,
  floorTile: ScreenPoint | null,
  placements: readonly Placed[],
  item: CatalogItem,
  ignoreId?: string,
): ScreenPoint | null {
  if (item.stackable) {
    let best: { tile: ScreenPoint; height: number } | null = null;
    for (const placed of placements) {
      const table = findCatalogItem(placed.catalog_item_id);
      if (placed.id === ignoreId || table?.surface === undefined) continue;
      const height = placed.elevation + table.surface;
      const point = screenToWorld(screen, camera, height);
      const tile = { x: Math.floor(point.x), y: Math.floor(point.y) };
      if (covers(placed, table, tile) && (!best || height > best.height)) best = { tile, height };
    }
    if (best) return best.tile;
  }
  return floorTile;
}

/** The walk grid with the furniture in it. Pets go around what players may pass through. */
export function withFurniture(grid: WalkGrid, placements: readonly Placed[]): WalkGrid {
  const solid = placements.filter(({ catalog_item_id }) => findCatalogItem(catalog_item_id)?.layer === 'world');
  if (solid.length === 0) return grid;
  const tiles = grid.tiles.slice();
  for (const { catalog_item_id, rotation, tile_x, tile_y } of solid) {
    for (const { x, y } of tilesOf(findCatalogItem(catalog_item_id)!, rotation, tile_x, tile_y)) {
      const row = tiles[y];
      if (!row?.[x]) continue;
      if (row === grid.tiles[y]) tiles[y] = row.slice();
      tiles[y]![x] = { ...row[x], walkable: false };
    }
  }
  return { ...grid, tiles };
}

/** z-index steps between two pieces of furniture. Pets fit in between. */
const DEPTH_STEP = 1000;

export interface DepthOrder {
  of(id: string): number;
  /** Where something small at a point in the world goes between the furniture. */
  at(x: number, y: number, z: number): number;
}

const overlaps = (a: ScreenBounds, b: ScreenBounds) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** The same depth sort as the canvas, turned into z-index values. */
export function depthOrder(placements: readonly Placed[]): DepthOrder {
  const sorted = sortRenderables(
    placements.flatMap((placed) => {
      const item = findCatalogItem(placed.catalog_item_id);
      if (!item) return [];
      const { width, depth } = rotatedSize(item, placed.rotation);
      const aabb: AABB3D = {
        xMin: placed.tile_x, xMax: placed.tile_x + width,
        yMin: placed.tile_y, yMax: placed.tile_y + depth,
        zMin: placed.elevation, zMax: placed.elevation + item.footprint.height,
      };
      return [{
        id: placed.id, kind: 'furniture' as const, aabb,
        screenBounds: projectAABBToScreenBounds(aabb, WORLD_PIXELS),
        layerOrder: item.layer === 'floor' ? 0 : 1,
      }];
    }),
  );
  const ranks = new Map(sorted.map(({ id }, index) => [id, (index + 1) * DEPTH_STEP]));
  return {
    of: (id) => ranks.get(id) ?? DEPTH_STEP,
    at(x, y, z) {
      const box: AABB3D = { xMin: x - 0.4, xMax: x + 0.4, yMin: y - 0.4, yMax: y + 0.4, zMin: z, zMax: z + 1.4 };
      const bounds = projectAABBToScreenBounds(box, WORLD_PIXELS);
      let above = 0;
      for (const { id, aabb, screenBounds, layerOrder } of sorted) {
        const inFront = layerOrder === 0 || x >= aabb.xMax || y >= aabb.yMax || z >= aabb.zMax - 0.05;
        if (inFront && overlaps(bounds, screenBounds)) above = ranks.get(id)!;
      }
      return above + 1 + Math.min(DEPTH_STEP - 2, Math.max(0, Math.round((x + y) * 10)));
    },
  };
}
