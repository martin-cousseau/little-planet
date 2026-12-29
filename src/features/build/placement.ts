import { sortRenderables } from '@/engine/depthSort';
import {
  projectAABBToScreenBounds, screenToWorld, type CameraState, type ScreenPoint,
} from '@/engine/isoMath';
import { tilesIn } from '@/engine/layout/occupancy';
import { cutsOff, withBlocked, wouldCutOff } from '@/engine/layout/reachability';
import { checkFloor, type SpotProblem } from '@/engine/layout/validate';
import type { WalkGrid } from '@/engine/pathfinding';
import type { AABB3D, ScreenBounds } from '@/engine/types';
import type { WorldPlacement } from '@/lib/supabase/client';
import { findCatalogItem, type CatalogItem, type Rotation } from './catalog';
import { WORLD_PIXELS } from './furnitureArt';

/** The part of a stored placement that decides where it stands. */
export type Placed = Pick<
  WorldPlacement,
  'id' | 'catalog_item_id' | 'tile_x' | 'tile_y' | 'elevation' | 'rotation'
> & {
  /** Null or missing for what has not been touched since layouts became shared. */
  level_id?: string | null;
};

export type PlacementCheck =
  /** `ground` is the floor below, and `host` the table that a small thing stands on. */
  | { ok: true; elevation: number; ground: number; host: Placed | null }
  | { ok: false; reason: 'blocked' | 'uneven' | 'occupied' | 'landing' | 'cutoff' };

export const PLACEMENT_REASONS: Record<Extract<PlacementCheck, { ok: false }>['reason'], string> = {
  blocked: 'That spot isn’t open floor.',
  uneven: 'The floor isn’t level there.',
  occupied: 'Something is already there.',
  landing: 'The way to the stairs has to stay clear.',
  cutoff: 'Nobody could get past it there.',
};

const FLOOR_REASONS: Partial<Record<SpotProblem, 'uneven' | 'landing'>> = {
  uneven: 'uneven', stairs: 'uneven', landing: 'landing',
};

/** The column keeps two decimals. Rounding here keeps local and stored rows the same. */
const roundElevation = (elevation: number) => Math.round(elevation * 100) / 100;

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
  return tilesIn({ x, y, ...rotatedSize(item, rotation) });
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
 * furniture, and small things go on top of tables. What people have to walk around
 * may neither stand in front of the stairs nor cut off a part of the room.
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
  const refusal = (solid: boolean): PlacementCheck | null => {
    const wrong = checkFloor(grid, tiles, { solid });
    return wrong && { ok: false, reason: FLOOR_REASONS[wrong.problem] ?? 'blocked' };
  };
  const wrong = refusal(false);
  if (wrong) return wrong;
  const ground = Math.max(...tiles.map((tile) => grid.tiles[tile.y]![tile.x]!.elevation));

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
  if (item.layer === 'world' && !host) {
    const blocksStairs = refusal(true);
    if (blocksStairs) return blocksStairs;
    const before = avatarGrid(grid, placements.filter(({ id }) => id !== ignoreId));
    if (wouldCutOff(before, tiles)) return { ok: false, reason: 'cutoff' };
  }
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

const solidTiles = ({ catalog_item_id, rotation, tile_x, tile_y }: Placed): ScreenPoint[] => {
  const item = findCatalogItem(catalog_item_id);
  return item?.layer === 'world' ? tilesOf(item, rotation, tile_x, tile_y) : [];
};

/** The walk grid with all of the furniture in it. Pets have always walked around every piece. */
export function withFurniture(grid: WalkGrid, placements: readonly Placed[]): WalkGrid {
  return withBlocked(grid, placements.flatMap(solidTiles));
}

/**
 * The walk grid for people.
 *
 * Decision (LIT-159): furniture is solid for people once somebody has placed or moved it
 * in a shared layout. That is when `checkPlacement` made sure that it leaves a way around,
 * and when the row got its `level_id`. Before, people could walk through all furniture, so
 * rooms were arranged without any regard for that. Making those rows solid could lock
 * somebody in, so they keep their place and stay passable until they are next moved.
 *
 * A piece can also have been valid when it was put down and be in the way now, because the
 * room around it has changed. It is let through as well: being able to walk through a chair
 * is odd, but being stuck behind it is worse. Going by id gives both players the same result.
 */
export function avatarGrid(grid: WalkGrid, placements: readonly Placed[]): WalkGrid {
  const solid = placements.filter(({ level_id }) => level_id != null);
  // An item in hand is checked on every tile that it passes, among furniture that stays the same.
  if (lastAvatarGrid?.grid !== grid || lastAvatarGrid.solid.length !== solid.length ||
      lastAvatarGrid.solid.some((placed, i) => placed !== solid[i])) {
    lastAvatarGrid = { grid, solid, result: solidGrid(grid, solid) };
  }
  return lastAvatarGrid.result;
}

let lastAvatarGrid: { grid: WalkGrid; solid: readonly Placed[]; result: WalkGrid } | undefined;

function solidGrid(grid: WalkGrid, solid: readonly Placed[]): WalkGrid {
  const all = withFurniture(grid, solid);
  if (all === grid || !cutsOff(grid, all)) return all;
  return [...solid].sort((a, b) => (a.id < b.id ? -1 : 1)).reduce((open, placed) => {
    const tiles = solidTiles(placed);
    return wouldCutOff(open, tiles) ? open : withBlocked(open, tiles);
  }, grid);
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
