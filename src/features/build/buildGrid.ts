import { worldToScreen, screenToWorld, type CameraState, type ScreenPoint, type WorldPoint } from '@/engine/isoMath';
import { getElevationAt, type WalkGrid } from '@/engine/pathfinding';
import { findCatalogItem, type CatalogItem, type Rotation } from './catalog';
import { WORLD_PIXELS } from './furnitureArt';
import { LAYOUT_LEVELS, levelIdAt, stairLevelsAt } from './layoutWorld';
import { checkPlacement, originForTile, pickPlacementTile, rotatedSize, type Placed } from './placement';

/**
 * What build mode shows about the floor: the tiles of one level, where the item in
 * hand would stand, and why it would not. Pure, so that the overlay stays thin.
 */

const LEVEL_LABELS: Record<string, string> = {
  terrace: 'Terrace', ground: 'Ground', lounge: 'Lounge', mezzanine: 'Loft',
};

export const BUILD_LEVELS = LAYOUT_LEVELS.map(({ id, elevation }) => ({
  id, elevation, label: LEVEL_LABELS[id] ?? id,
}));
export const DEFAULT_LEVEL = 'ground';

export const levelElevation = (level: string) =>
  BUILD_LEVELS.find(({ id }) => id === level)?.elevation ?? 0;

/** Until rear views exist (LIT-162), a half turn looks the same. Only the two facings that differ are offered. */
export const nextFacing = (rotation: Rotation): Rotation => (rotation % 2 ? 0 : 1);

/** The back corner after a turn around the middle. Turning back always returns to the same tile. */
export function turnedOrigin(item: CatalogItem, origin: ScreenPoint, from: Rotation, to: Rotation): ScreenPoint {
  const before = rotatedSize(item, from);
  const after = rotatedSize(item, to);
  const snap = to % 2 ? Math.floor : Math.ceil;
  // Adding zero turns -0 into 0.
  return {
    x: snap(origin.x + (before.width - after.width) / 2) + 0,
    y: snap(origin.y + (before.depth - after.depth) / 2) + 0,
  };
}

/** The tile in the middle of a footprint. It decides which level an item is on. */
export function centerTile(item: CatalogItem, rotation: Rotation, origin: ScreenPoint): ScreenPoint {
  const { width, depth } = rotatedSize(item, rotation);
  return { x: origin.x + Math.floor((width - 1) / 2), y: origin.y + Math.floor((depth - 1) / 2) };
}

const underAt = (grid: WalkGrid, x: number, y: number) => grid.under?.[y]?.[x];

/** Stays on the level while the column has a floor there, and otherwise steps onto the floor that it has. */
export function levelForTile(grid: WalkGrid, tile: ScreenPoint, level: string): string {
  const top = grid.tiles[tile.y]?.[tile.x];
  if (!top || top.stairSlope) return level;
  const under = underAt(grid, tile.x, tile.y);
  if (under && levelIdAt(under.elevation) === level) return level;
  return levelIdAt(top.elevation);
}

export type PreviewReason = 'outside' | 'stairs' | 'covered' | 'blocked' | 'uneven' | 'occupied';

export const PREVIEW_REASONS: Record<PreviewReason, string> = {
  outside: 'Out of bounds',
  stairs: 'On the stairs',
  covered: 'Under the loft',
  blocked: 'Blocked tile',
  uneven: 'Uneven floor',
  occupied: 'Overlaps furniture',
};

export interface PreviewCell extends ScreenPoint {
  /** False for the tiles that are in the way. */
  ok: boolean;
}

export interface PlacementPreview {
  ok: boolean;
  reason: PreviewReason | null;
  /** Where it would stand, also if it does not fit. */
  elevation: number;
  cells: PreviewCell[];
}

/**
 * Whether the item fits, tile by tile. The verdict is that of `checkPlacement`, which
 * the server applies too. This only adds the level, and words for what is wrong.
 */
export function previewPlacement(
  grid: WalkGrid,
  placements: readonly Placed[],
  item: CatalogItem,
  origin: ScreenPoint,
  rotation: Rotation,
  level: string,
  ignoreId?: string,
): PlacementPreview {
  const { width, depth } = rotatedSize(item, rotation);
  const tiles = Array.from({ length: width * depth }, (_, i) => ({
    x: origin.x + (i % width), y: origin.y + Math.floor(i / width),
  }));
  const at = ({ x, y }: ScreenPoint) => grid.tiles[y]?.[x];
  const center = centerTile(item, rotation, origin);
  const base = at(center);
  const floor = base && !base.stairSlope && levelIdAt(base.elevation) === level
    ? base.elevation : levelElevation(level);

  const refuse = (reason: PreviewReason, wrong: (tile: ScreenPoint) => boolean): PlacementPreview => ({
    ok: false, reason, elevation: floor, cells: tiles.map((tile) => ({ ...tile, ok: !wrong(tile) })),
  });
  const problems: [PreviewReason, (tile: ScreenPoint) => boolean][] = [
    ['outside', (tile) => !at(tile)],
    ['stairs', (tile) => Boolean(at(tile)?.stairSlope)],
    // The shared layout only knows the highest floor of a column so far.
    ['covered', (tile) => {
      const under = underAt(grid, tile.x, tile.y);
      return Boolean(under) && levelIdAt(under!.elevation) === level;
    }],
    ['blocked', (tile) => !at(tile)!.walkable],
  ];
  for (const [reason, wrong] of problems) if (tiles.some(wrong)) return refuse(reason, wrong);

  const check = checkPlacement(grid, placements, item, origin.x, origin.y, rotation, ignoreId);
  if (check.ok) {
    return { ok: true, reason: null, elevation: check.elevation, cells: tiles.map((tile) => ({ ...tile, ok: true })) };
  }
  if (check.reason === 'occupied') {
    const single = { ...item, footprint: { ...item.footprint, width: 1, depth: 1 } };
    return refuse('occupied', (tile) => !checkPlacement(grid, placements, single, tile.x, tile.y, 0, ignoreId).ok);
  }
  return refuse('uneven', (tile) => Math.abs(at(tile)!.elevation - floor) > 0.15);
}

/** The spot closest to a tile where the item fits on the level, or null if it fits nowhere. */
export function nearestFit(
  grid: WalkGrid,
  placements: readonly Placed[],
  item: CatalogItem,
  rotation: Rotation,
  around: ScreenPoint,
  level: string,
  ignoreId?: string,
): ScreenPoint | null {
  const wanted = originForTile(item, rotation, around);
  const spots: { x: number; y: number; far: number }[] = [];
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      const tile = grid.tiles[y]![x]!;
      if (tile.walkable && !tile.stairSlope && levelIdAt(tile.elevation) === level) {
        spots.push({ x, y, far: Math.hypot(x - wanted.x, y - wanted.y) });
      }
    }
  }
  spots.sort((a, b) => a.far - b.far);
  const spot = spots.find((origin) =>
    previewPlacement(grid, placements, item, origin, rotation, level, ignoreId).ok);
  return spot ? { x: spot.x, y: spot.y } : null;
}

/** An open tile in the middle of a level. */
export function levelCenter(grid: WalkGrid, level: string): WorldPoint {
  const open = grid.tiles.flat().filter((tile) =>
    tile.walkable && !tile.stairSlope && levelIdAt(tile.elevation) === level);
  if (open.length === 0) return { x: grid.width / 2, y: grid.height / 2, z: levelElevation(level) };
  const mean = (axis: 'x' | 'y') => open.reduce((sum, tile) => sum + tile[axis], 0) / open.length;
  const [x, y] = [mean('x'), mean('y')];
  const best = open.reduce((a, b) => (Math.hypot(b.x - x, b.y - y) < Math.hypot(a.x - x, a.y - y) ? b : a));
  return { x: best.x + 0.5, y: best.y + 0.5, z: best.elevation };
}

/** The camera, and what lies under a point of the screen. */
export interface AimView {
  camera: CameraState;
  pickTile(screen: ScreenPoint): WorldPoint | null;
}

/** Where the middle of an item goes if it is held over a point of the screen. */
export function aimAtPoint(
  point: ScreenPoint,
  { camera, pickTile }: AimView,
  placements: readonly Placed[],
  item: CatalogItem,
  rotation: Rotation,
  level: string,
  ignoreId?: string,
): { origin: ScreenPoint; level: string } {
  const table = pickPlacementTile(point, camera, null, placements, item, ignoreId);
  if (table) return { origin: originForTile(item, rotation, table), level };
  const floor = pickTile(point);
  const spot = screenToWorld(point, camera, floor?.z ?? levelElevation(level));
  const { width, depth } = rotatedSize(item, rotation);
  return {
    origin: { x: Math.round(spot.x - width / 2) + 0, y: Math.round(spot.y - depth / 2) + 0 },
    level: floor ? levelIdAt(floor.z) : level,
  };
}

const round = (value: number) => Math.round(value * 10) / 10;

/** One tile as a diamond in world pixels, with a height for each corner. */
function diamond(x: number, y: number, height: (x: number, y: number) => number, inset: number): string {
  const corners = [[inset, inset], [1 - inset, inset], [1 - inset, 1 - inset], [inset, 1 - inset]] as const;
  return `M${corners.map(([dx, dy]) => {
    const p = worldToScreen({ x: x + dx, y: y + dy, z: height(x + dx, y + dy) }, WORLD_PIXELS);
    return `${round(p.x)} ${round(p.y)}`;
  }).join('L')}Z`;
}

export const tilePath = (tile: ScreenPoint, elevation: number, inset = 0) =>
  diamond(tile.x, tile.y, () => elevation, inset);

export interface LevelTiles {
  /** Furniture can stand here. */
  open: ScreenPoint[];
  /** Part of the floor that is taken by the room itself, or cannot be built on yet. */
  blocked: ScreenPoint[];
  stairs: ScreenPoint[];
  /** Open floor at the foot or the head of the stairs. */
  landings: ScreenPoint[];
}

/** Open floor next to either end of a flight of stairs. */
function isLanding(grid: WalkGrid, x: number, y: number): boolean {
  const here = grid.tiles[y]![x]!;
  return ([[1, 0], [-1, 0], [0, 1], [0, -1]] as const).some(([dx, dy]) => {
    const slope = grid.tiles[y + dy]?.[x + dx]?.stairSlope;
    if (!slope || slope.axis !== (dx ? 'x' : 'y')) return false;
    // The edge that the two tiles share: the start of the slope if it lies behind this tile's far side.
    const edge = dx + dy > 0 ? slope.zStart : slope.zEnd;
    return Math.abs(edge - here.elevation) < 0.15;
  });
}

/** Sorts the tiles of one level by what they are good for. */
export function levelTiles(grid: WalkGrid, level: string): LevelTiles {
  const result: LevelTiles = { open: [], blocked: [], stairs: [], landings: [] };
  const openHere = (x: number, y: number) => {
    const tile = grid.tiles[y]?.[x];
    return Boolean(tile?.walkable) && (Boolean(tile!.stairSlope) || levelIdAt(tile!.elevation) === level);
  };
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      const tile = grid.tiles[y]![x]!;
      if (tile.stairSlope) {
        if (stairLevelsAt(x, y).includes(level)) result.stairs.push({ x, y });
      } else if (levelIdAt(tile.elevation) !== level) {
        const under = underAt(grid, x, y);
        if (!under || levelIdAt(under.elevation) !== level) continue;
        // Only where the upper floor does not hide it.
        const rise = tile.elevation - under.elevation;
        const above = grid.tiles[Math.floor(y + 0.5 + rise)]?.[Math.floor(x + 0.5 + rise)];
        if (!above || Math.abs(above.elevation - tile.elevation) > 0.15) result.blocked.push({ x, y });
      } else if (tile.walkable) {
        (isLanding(grid, x, y) ? result.landings : result.open).push({ x, y });
      } else {
        // The inside of a wall is no news. Only what borders on open floor is marked.
        let near = false;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) near ||= openHere(x + dx, y + dy);
        if (near) result.blocked.push({ x, y });
      }
    }
  }
  return result;
}

/** All tiles of a kind in one path. Stairs follow their slope. */
export function tilesPath(grid: WalkGrid, tiles: readonly ScreenPoint[], level: string, inset = 0.03): string {
  const elevation = levelElevation(level);
  return tiles.map(({ x, y }) => {
    const slope = grid.tiles[y]?.[x]?.stairSlope;
    if (!slope) return tilePath({ x, y }, elevation, inset);
    return diamond(x, y, (px, py) => {
      const t = slope.axis === 'x' ? px - x : py - y;
      return slope.zStart + (slope.zEnd - slope.zStart) * t;
    }, inset);
  }).join('');
}

/** The tiles that solid furniture stands on, for marking them as taken. */
export function furnitureTiles(
  grid: WalkGrid, placements: readonly Placed[], level: string, item?: CatalogItem, ignoreId?: string,
): ScreenPoint[] {
  return placements.flatMap((placed) => {
    const other = findCatalogItem(placed.catalog_item_id);
    if (!other || placed.id === ignoreId || other.layer !== (item?.layer ?? 'world')) return [];
    // A lamp may go on top of a table, and what stands on a table takes no floor.
    if (item?.stackable && other.surface !== undefined) return [];
    const floor = getElevationAt(grid, placed.tile_x, placed.tile_y);
    if (levelIdAt(floor) !== level || placed.elevation > floor + 0.2) return [];
    const { width, depth } = rotatedSize(other, placed.rotation);
    return Array.from({ length: width * depth }, (_, i) => ({
      x: placed.tile_x + (i % width), y: placed.tile_y + Math.floor(i / width),
    }));
  });
}
