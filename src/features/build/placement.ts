import { sortRenderables } from '@/engine/depthSort';
import {
  projectAABBToScreenBounds, screenToWorld, type CameraState, type ScreenPoint,
} from '@/engine/isoMath';
import { findAssembly } from '@/engine/layout/definitions';
import { tilesIn, type TileBox } from '@/engine/layout/occupancy';
import { furnitureKey } from '@/engine/layout/ops';
import { cutsOff, withBlocked, wouldCutOff } from '@/engine/layout/reachability';
import { furnitureSpriteId } from '@/engine/layout/resolve';
import { carries, isTaken, type SmallThing, type TableTop } from '@/engine/layout/tabletops';
import { checkFloor, tilesWithoutHeadroom, type Obstacle, type SpotProblem } from '@/engine/layout/validate';
import { tileAt, type WalkGrid } from '@/engine/pathfinding';
import type { AABB3D, MapObjectPlacement, RenderableItem, ScreenBounds } from '@/engine/types';
import type { WorldPlacement } from '@/lib/supabase/client';
import { findCatalogItem, type CatalogItem, type Rotation } from './catalog';
import { WORLD_PIXELS } from './furnitureArt';
import { LAYOUT_LEVELS, levelElevation, levelIdAt, levelOfRow, type BuildRoom } from './layoutWorld';

/** The part of a stored placement that decides where it stands. */
export type Placed = Pick<
  WorldPlacement,
  'id' | 'catalog_item_id' | 'tile_x' | 'tile_y' | 'elevation' | 'rotation'
> & {
  /** Null or missing for what has not been touched since layouts became shared. */
  level_id?: string | null;
  host_key?: string | null;
};

export type PlacementCheck =
  /** `ground` is the floor below, and `host` the table that a small thing stands on. */
  | { ok: true; elevation: number; ground: number; host: TableTop | null }
  /** With the tiles that are in the way. */
  | { ok: false; reason: SpotProblem; tiles: ScreenPoint[] };

/** The column keeps two decimals. Rounding here keeps local and stored rows the same. */
const roundElevation = (elevation: number) => Math.round(elevation * 100) / 100;

export function rotatedSize(item: Pick<CatalogItem, 'footprint'>, rotation: Rotation) {
  const { width, depth } = item.footprint;
  return rotation % 2 ? { width: depth, depth: width } : { width, depth };
}

/** The back corner that puts the middle of an item on the tapped tile. */
export function originForTile(item: Pick<CatalogItem, 'footprint'>, rotation: Rotation, tile: ScreenPoint): ScreenPoint {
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

/** A small thing from the catalog is counted as a whole tile, and is drawn in the middle of it. */
const SMALL_INSET = 0.25;

function bodyOf(item: CatalogItem, rotation: Rotation, x: number, y: number): TileBox {
  const { width, depth } = rotatedSize(item, rotation);
  return {
    tileX: x + SMALL_INSET, tileY: y + SMALL_INSET, width: width - 2 * SMALL_INSET, depth: depth - 2 * SMALL_INSET,
  };
}

/** The tables among the furniture. */
export function furnitureTops(placements: readonly Placed[]): TableTop[] {
  return placements.flatMap((placed) => {
    const item = findCatalogItem(placed.catalog_item_id);
    if (item?.surface === undefined) return [];
    const { id, tile_x: x, tile_y: y, elevation, rotation } = placed;
    return [{
      key: furnitureKey(id), levelId: levelOfRow(placed), z: elevation + item.surface, corner: { x, y },
      boxes: [{ tileX: x, tileY: y, ...rotatedSize(item, rotation) }], turned: rotation % 2 === 1,
    }];
  });
}

/** The small things among the furniture, on a table or not. */
export function furnitureThings(placements: readonly Placed[]): SmallThing[] {
  return placements.flatMap((placed) => {
    const item = findCatalogItem(placed.catalog_item_id);
    if (!item?.stackable) return [];
    const { id, tile_x, tile_y, elevation, rotation } = placed;
    return [{ key: furnitureKey(id), z: elevation, ...bodyOf(item, rotation, tile_x, tile_y) }];
  });
}

/** Furniture on the floor, as an object of the map meets it. Rugs are in nobody's way. */
export function furnitureObstacles(placements: readonly Placed[]): Obstacle[] {
  return placements.flatMap((placed) => {
    const item = findCatalogItem(placed.catalog_item_id);
    if (item?.layer !== 'world' || placed.host_key) return [];
    return [{
      x: placed.tile_x, y: placed.tile_y, ...rotatedSize(item, placed.rotation),
      floor: levelElevation(levelOfRow(placed)), solid: placed.level_id != null,
    }];
  });
}

/** The highest table on a floor that carries a small thing with its back corner on a tile. */
function topBelow(tops: readonly TableTop[], levelId: string, body: TileBox): TableTop | null {
  return tops.filter((top) => top.levelId === levelId && carries(top, body))
    .reduce<TableTop | null>((best, top) => (best && best.z >= top.z ? best : top), null);
}

function occupiedTiles(
  placements: readonly Placed[],
  item: CatalogItem,
  tiles: readonly ScreenPoint[],
  onLevel: string,
): ScreenPoint[] {
  const rivals = placements.flatMap((placed) => {
    const other = findCatalogItem(placed.catalog_item_id);
    return other?.layer === item.layer && levelOfRow(placed) === onLevel ? [{ placed, other }] : [];
  });
  return tiles.filter((tile) => rivals.some(({ placed, other }) => covers(placed, other, tile)));
}

/**
 * Whether an item can stand at (x, y) on its own: every tile below it is open,
 * level floor (or a table for a small thing), and it fits below any loft above.
 * Leaves other furniture, stair landings and cut-off checks to `checkPlacement`.
 */
export function checkStanding(
  room: BuildRoom,
  placements: readonly Placed[],
  item: CatalogItem,
  x: number,
  y: number,
  rotation: Rotation,
  levelId?: string,
): PlacementCheck {
  const grid = item.layer === 'floor' ? room.bare ?? room.grid : room.grid;
  const tiles = tilesOf(item, rotation, x, y);
  const onLevel = levelId ?? levelIdAt(grid.tiles[y]?.[x]?.elevation ?? 0);
  if (item.stackable) {
    const body = bodyOf(item, rotation, x, y);
    const host = topBelow([...(room.tops ?? []), ...furnitureTops(placements)], onLevel, body);
    if (host) {
      return { ok: true, elevation: roundElevation(host.z), ground: levelElevation(onLevel), host };
    }
  }

  const level = levelId === undefined ? undefined : levelElevation(levelId);
  const wrong = checkFloor(grid, tiles, { solid: false, level });
  if (wrong) return { ok: false, reason: wrong.problem, tiles: wrong.tiles };
  const ground = Math.max(...tiles.map((tile) => tileAt(grid, tile.x, tile.y, level)!.elevation));
  if (item.layer === 'world') {
    const low = tilesWithoutHeadroom(tiles, ground, item.footprint.height);
    if (low.length > 0) return { ok: false, reason: 'headroom', tiles: low };
  }
  return { ok: true, elevation: roundElevation(ground), ground, host: null };
}

/**
 * Whether an item fits with its back corner on (x, y), and at which height it
 * would stand. Every tile below it has to be open, level floor. Rugs go under
 * furniture, and small things go on top of tables. What people have to walk around
 * may neither stand in front of the stairs, nor reach into the loft, nor cut off a part of the room.
 *
 * `levelId` is the floor that is meant. Without it, that is the highest one there.
 */
export function checkPlacement(
  room: BuildRoom,
  placements: readonly Placed[],
  item: CatalogItem,
  x: number,
  y: number,
  rotation: Rotation,
  levelId?: string,
): PlacementCheck {
  const standing = checkStanding(room, placements, item, x, y, rotation, levelId);
  if (!standing.ok) return standing;
  const tiles = tilesOf(item, rotation, x, y);
  if (standing.host) {
    const body = bodyOf(item, rotation, x, y);
    return isTaken(standing.host, body, [...(room.things ?? []), ...furnitureThings(placements)])
      ? { ok: false, reason: 'occupied', tiles }
      : standing;
  }

  const grid = item.layer === 'floor' ? room.bare ?? room.grid : room.grid;
  const { ground } = standing;
  const taken = occupiedTiles(placements, item, tiles, levelIdAt(ground));
  if (taken.length > 0) return { ok: false, reason: 'occupied', tiles: taken };
  if (item.layer === 'world') {
    const level = levelId === undefined ? undefined : levelElevation(levelId);
    const onLanding = checkFloor(grid, tiles, { solid: true, level });
    if (onLanding) return { ok: false, reason: onLanding.problem, tiles: onLanding.tiles };
    if (wouldCutOff(avatarGrid(grid, placements), tiles, ground)) return { ok: false, reason: 'cutoff', tiles };
  }
  return standing;
}

/**
 * Whether an item can be put back onto a spot it stood on before, even if a new
 * item could not be placed there now. Still refuses missing floor tiles and spots
 * that another piece of furniture has taken since, and works out height and host
 * from the current room as `settlePlacements` does.
 */
export function checkRestore(
  room: BuildRoom,
  placements: readonly Placed[],
  item: CatalogItem,
  x: number,
  y: number,
  rotation: Rotation,
  levelId: string | null,
): PlacementCheck {
  const tiles = tilesOf(item, rotation, x, y);
  if (levelId !== null && !LAYOUT_LEVELS.some(({ id }) => id === levelId)) {
    return { ok: false, reason: 'outside', tiles };
  }
  const level = levelId === null ? undefined : levelElevation(levelId);
  const floors = tiles.map((tile) => tileAt(room.grid, tile.x, tile.y, level));
  if (floors.some((tile) => !tile)) {
    return { ok: false, reason: 'outside', tiles: tiles.filter((_, i) => !floors[i]) };
  }
  const ground = Math.max(...floors.map((tile) => tile!.elevation));
  const onLevel = levelOfRow({ level_id: levelId, tile_x: x, tile_y: y, elevation: ground });
  if (item.stackable) {
    const body = bodyOf(item, rotation, x, y);
    const host = topBelow([...(room.tops ?? []), ...furnitureTops(placements)], onLevel, body);
    if (host) {
      return isTaken(host, body, [...(room.things ?? []), ...furnitureThings(placements)])
        ? { ok: false, reason: 'occupied', tiles }
        : { ok: true, elevation: roundElevation(Math.max(ground, host.z)), ground, host };
    }
  }
  const taken = occupiedTiles(placements, item, tiles, onLevel);
  if (taken.length > 0) return { ok: false, reason: 'occupied', tiles: taken };
  return { ok: true, elevation: roundElevation(ground), ground, host: null };
}

/**
 * Puts every item at the height of the floor, or of the table, that is below it now.
 * A stored height can be from before the floor was changed. This is only for showing:
 * nothing is saved, and since the result depends on the tiles alone, both players see
 * the same. Rows that already fit are returned as they are.
 */
export function settlePlacements<T extends Placed>(room: BuildRoom, placements: T[]): T[] {
  let changed = false;
  const settle = (placed: T, tops: readonly TableTop[]): T => {
    const item = findCatalogItem(placed.catalog_item_id);
    if (!item) return placed;
    const { rotation, tile_x, tile_y } = placed;
    const levelId = levelOfRow(placed);
    const level = placed.level_id == null ? undefined : levelElevation(levelId);
    const ground = Math.max(...tilesOf(item, rotation, tile_x, tile_y)
      .map((tile) => tileAt(room.grid, tile.x, tile.y, level)?.elevation ?? -Infinity));
    const top = item.stackable ? topBelow(tops, levelId, bodyOf(item, rotation, tile_x, tile_y)) : null;
    const elevation = roundElevation(Math.max(ground, top?.z ?? -Infinity));
    if (!Number.isFinite(elevation) || elevation === placed.elevation) return placed;
    changed = true;
    return { ...placed, elevation };
  };
  const isSmall = (placed: T) => Boolean(findCatalogItem(placed.catalog_item_id)?.stackable);
  const standing = placements.map((placed) => (isSmall(placed) ? placed : settle(placed, [])));
  const tops = [...(room.tops ?? []), ...furnitureTops(standing)];
  const settled = standing.map((placed) => (isSmall(placed) ? settle(placed, tops) : placed));
  return changed ? settled : placements;
}

/** The furniture that stands on something, which is a table of the map or one from the catalog. */
export function standingOn<T extends Placed>(placements: readonly T[], key: string): T[] {
  const table = placements.find(({ id }) => furnitureKey(id) === key);
  const [top] = table ? furnitureTops([table]) : [];
  return placements.filter((placed) => {
    if (placed.host_key) return placed.host_key === key;
    // Rows from before layouts were shared do not say what they stand on.
    const item = findCatalogItem(placed.catalog_item_id);
    return top !== undefined && item?.stackable === true && placed.elevation > table!.elevation + 0.1 &&
      levelOfRow(placed) === top.levelId && covers(table!, findCatalogItem(table!.catalog_item_id)!, { x: placed.tile_x, y: placed.tile_y });
  });
}

/** The table top that is seen at a point of the screen, and the point on it. The highest one is in front. */
export function pickTabletop(
  screen: ScreenPoint, camera: CameraState, tops: readonly TableTop[],
): (ScreenPoint & { top: TableTop }) | null {
  let best: (ScreenPoint & { top: TableTop }) | null = null;
  for (const top of tops) {
    if (best && best.top.z >= top.z) continue;
    const { x, y } = screenToWorld(screen, camera, top.z);
    const isOn = top.boxes.some(({ tileX, tileY, width, depth }) =>
      x >= tileX && x < tileX + width && y >= tileY && y < tileY + depth);
    if (isOn) best = { x, y, top };
  }
  return best;
}

/** Closes the tiles of solid furniture, each on its own floor. */
function blockFurniture(grid: WalkGrid, placements: readonly Placed[]): WalkGrid {
  const levels = new Map<string, ScreenPoint[]>();
  for (const placed of placements) {
    const item = findCatalogItem(placed.catalog_item_id);
    // What stands on a table of the map is on tiles that are closed anyway.
    if (item?.layer !== 'world') continue;
    const level = levelOfRow(placed);
    levels.set(level, [...(levels.get(level) ?? []), ...tilesOf(item, placed.rotation, placed.tile_x, placed.tile_y)]);
  }
  return [...levels].reduce((open, [level, tiles]) => withBlocked(open, tiles, levelElevation(level)), grid);
}

/** The walk grid with all of the furniture in it. Pets have always walked around every piece. */
export function withFurniture(grid: WalkGrid, placements: readonly Placed[]): WalkGrid {
  return blockFurniture(grid, placements);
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
  const all = blockFurniture(grid, solid);
  if (all === grid || !cutsOff(grid, all)) return all;
  return [...solid].sort((a, b) => (a.id < b.id ? -1 : 1)).reduce((open, placed) => {
    const next = blockFurniture(open, [placed]);
    return next !== open && cutsOff(open, next) ? open : next;
  }, grid);
}

/** z-index steps between two pieces of furniture. Pets fit in between. */
const DEPTH_STEP = 1000;

export interface DepthOrder {
  /** Of a placement, or of a sprite of the map. */
  of(id: string): number;
  /** Where something small at a point in the world goes between the furniture. */
  at(x: number, y: number, z: number): number;
}

const overlaps = (a: ScreenBounds, b: ScreenBounds) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** What something is drawn on top of, whatever the two boxes say. */
export function hostSpriteId(hostKey: string | null | undefined): string | undefined {
  if (!hostKey) return undefined;
  const id = hostKey.slice(2);
  return hostKey.startsWith('u:') ? furnitureSpriteId(id) : findAssembly(id)?.members[0];
}

/** The same depth sort as the canvas, turned into z-index values. */
export function depthOrder(placements: readonly Placed[], objects: readonly MapObjectPlacement[] = []): DepthOrder {
  type Entry = RenderableItem & { screenBounds: ScreenBounds };
  const sorted = sortRenderables([
    ...placements.flatMap((placed): Entry[] => {
      const item = findCatalogItem(placed.catalog_item_id);
      if (!item) return [];
      const { width, depth } = rotatedSize(item, placed.rotation);
      const aabb: AABB3D = {
        xMin: placed.tile_x, xMax: placed.tile_x + width,
        yMin: placed.tile_y, yMax: placed.tile_y + depth,
        zMin: placed.elevation, zMax: placed.elevation + item.footprint.height,
      };
      return [{
        id: furnitureSpriteId(placed.id), kind: 'furniture', parentId: hostSpriteId(placed.host_key), aabb,
        screenBounds: projectAABBToScreenBounds(aabb, WORLD_PIXELS),
        layerOrder: item.layer === 'floor' ? 0 : 1,
      }];
    }),
    ...objects.map(({ id, parentId, aabb, screenBounds, layer }): Entry => ({
      id, kind: 'map_object', parentId, aabb, screenBounds, layerOrder: layer === 'floor_decal' ? 0 : 1,
    })),
  ]);
  const ranks = new Map(sorted.map(({ id }, index) => [id, (index + 1) * DEPTH_STEP]));
  return {
    of: (id) => ranks.get(furnitureSpriteId(id)) ?? ranks.get(id) ?? DEPTH_STEP,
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
