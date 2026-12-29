import { worldToScreen, screenToWorld, type CameraState, type ScreenPoint, type WorldPoint } from '@/engine/isoMath';
import {
  authoredMountZOffset, BAR_FRAME_BOUNDS, findMatchingTrack, fitsMountHost, mountedAxisOf, mountHostsOf,
  mountKindOf, offsetOnMountHost, pointOnMountHost, SUNLIT_MOUNT_TRACKS, trackZOffsetFor,
} from '@/engine/layout/mounts';
import { tilesIn, type TileBox } from '@/engine/layout/occupancy';
import type { ObjectPosition } from '@/engine/layout/ops';
import { LEVEL_TOLERANCE } from '@/engine/layout/reachability';
import { NO_EDITS, type LayoutEdits } from '@/engine/layout/resolve';
import {
  LOFT_BOUNDS, loungeStepsPlacement, mainStairPlacement, PLATFORM_BOUNDS, resolvedLoungeCells,
} from '@/engine/layout/structure';
import { carries, offsetOn, type TableTop } from '@/engine/layout/tabletops';
import { checkObjectSpot, isStairLanding, outlineOf, turnedBack, type SpotProblem } from '@/engine/layout/validate';
import type { WalkGrid } from '@/engine/pathfinding';
import type { WalkTile } from '@/engine/types';
import { distinctFacingsOf, isFine, isMapItem, type BuildItem, type MapItem } from './buildItem';
import { findCatalogItem, type Rotation } from './catalog';
import { WORLD_PIXELS } from './furnitureArt';
import { surroundingsOf } from './layoutCommit';
import { isDeck, LAYOUT_LEVELS, levelElevation, levelIdAt, levelOfRow, stairLevelsAt, type BuildRoom } from './layoutWorld';
import {
  checkPlacement, furnitureTops, originForTile, pickTabletop, rotatedSize, type Placed,
} from './placement';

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

/**
 * Cycles through the distinct legal facings of an item (never a no-op turn).
 * Without an item, alternates between the two mirrored facings 0 and 1.
 */
export function nextFacing(rotation: Rotation, item?: BuildItem): Rotation {
  if (!item) return rotation % 2 ? 0 : 1;
  const facings = distinctFacingsOf(item);
  if (facings.length <= 1) return facings[0] ?? 0;
  const index = facings.indexOf(rotation);
  if (index >= 0) return facings[(index + 1) % facings.length]!;
  // Current rotation is a visual duplicate of a distinct facing; jump to the next distinct one.
  const sameParity = facings.findIndex((facing) => facing % 2 === rotation % 2);
  return facings[((sameParity >= 0 ? sameParity : 0) + 1) % facings.length]!;
}

/** Steps per tile that something can be moved by. */
const stepsOf = (item: BuildItem) => (isFine(item) ? 2 : 1);

/** The back corner after a turn around the middle. Turning back always returns to the same tile. */
export function turnedOrigin(item: BuildItem, origin: ScreenPoint, from: Rotation, to: Rotation): ScreenPoint {
  const before = rotatedSize(item, from);
  const after = rotatedSize(item, to);
  const steps = stepsOf(item);
  // A hair of tolerance, because the sizes of small things are fractions.
  const snap = (value: number) =>
    (to % 2 ? Math.floor(value * steps + 1e-6) : Math.ceil(value * steps - 1e-6)) / steps + 0;
  return { x: snap(origin.x + (before.width - after.width) / 2), y: snap(origin.y + (before.depth - after.depth) / 2) };
}

/** The tile in the middle of a footprint. It decides which level an item is on. */
export function centerTile(item: BuildItem, rotation: Rotation, origin: ScreenPoint): ScreenPoint {
  const { width, depth } = rotatedSize(item, rotation);
  if (isFine(item)) return { x: Math.floor(origin.x + width / 2), y: Math.floor(origin.y + depth / 2) };
  return { x: origin.x + Math.floor((width - 1) / 2), y: origin.y + Math.floor((depth - 1) / 2) };
}

/** The floor of a level at a tile, whether or not another one lies above it. */
export function floorTile(grid: WalkGrid, { x, y }: ScreenPoint, level: string): WalkTile | undefined {
  const top = grid.tiles[y]?.[x];
  const under = grid.under?.[y]?.[x];
  return [under, top].find((tile) => tile && !tile.stairSlope && levelIdAt(tile.elevation) === level);
}

/**
 * Stays on the level while the column has a floor there, and otherwise steps onto the floor that it
 * has. What comes from below the loft stays below it: the loft has to be chosen or pointed at.
 */
export function levelForTile(grid: WalkGrid, tile: ScreenPoint, level: string): string {
  const top = grid.tiles[tile.y]?.[tile.x];
  if (!top || top.stairSlope || floorTile(grid, tile, level)) return level;
  const under = isDeck(level) ? undefined : grid.under?.[tile.y]?.[tile.x];
  return levelIdAt((under ?? top).elevation);
}

export const PREVIEW_REASONS: Record<SpotProblem, string> = {
  outside: 'Out of bounds',
  stairs: 'On the stairs',
  blocked: 'Blocked tile',
  uneven: 'Uneven floor',
  occupied: 'Overlaps something',
  landing: 'In front of the stairs',
  cutoff: 'Blocks the way',
  headroom: 'Too tall for this spot',
  surface: 'Needs room on a table',
  mount: 'Needs a valid mount',
  unknown: 'Doesn’t fit here',
};

/** A tile, or the outline of something smaller than one. */
export interface PreviewCell extends ScreenPoint {
  width: number;
  depth: number;
  /** False for the tiles that are in the way. */
  ok: boolean;
}

export interface PlacementPreview {
  ok: boolean;
  reason: SpotProblem | null;
  /** Where it would stand, also if it does not fit. */
  elevation: number;
  cells: PreviewCell[];
  /** The same spot in the words of the shared layout, for an object of the map. */
  position?: ObjectPosition;
}

/** Every table that is there, of the map and from the catalog. */
export const topsIn = (room: BuildRoom, placements: readonly Placed[]): TableTop[] =>
  [...(room.tops ?? []), ...furnitureTops(placements)];

/**
 * Whether something fits, tile by tile. The verdict is that of the rules that the server
 * applies too. This only adds what there is to see. `placements` is without the item itself
 * and without what stands on it.
 */
export function previewPlacement(
  room: BuildRoom,
  placements: readonly Placed[],
  item: BuildItem,
  origin: ScreenPoint,
  rotation: Rotation,
  level: string,
): PlacementPreview {
  if (isMapItem(item)) {
    if (item.mounted) return previewMounted(room, placements, item, origin, rotation, level);
    if (item.structureKind) return previewStructure(room, placements, item, origin, rotation, level);
    return item.stackable
      ? previewOnTable(room, placements, item, origin, rotation, level)
      : previewObject(room, placements, item, origin, rotation, level);
  }
  const tiles = tilesIn({ x: origin.x, y: origin.y, ...rotatedSize(item, rotation) });
  const check = checkPlacement(room, placements, item, origin.x, origin.y, rotation, level);
  return {
    ok: check.ok, reason: check.ok ? null : check.reason,
    elevation: check.ok ? check.elevation : levelElevation(level), cells: markTiles(tiles, check.ok ? [] : check.tiles),
  };
}

function markTiles(tiles: readonly ScreenPoint[], wrong: readonly ScreenPoint[]): PreviewCell[] {
  const marked = new Set(wrong.map(({ x, y }) => `${x},${y}`));
  return tiles.map(({ x, y }) => ({ x, y, width: 1, depth: 1, ok: !marked.has(`${x},${y}`) }));
}

function previewObject(
  room: BuildRoom, placements: readonly Placed[], { objectId }: MapItem, origin: ScreenPoint, rotation: Rotation, level: string,
): PlacementPreview {
  const position = { level_id: level, pos_x: origin.x, pos_y: origin.y, rotation, host_key: null };
  const wrong = checkObjectSpot(room.edits ?? NO_EDITS, objectId, position, surroundingsOf(placements));
  const tiles = outlineOf(objectId, rotation)!.tiles.map(({ x, y }) => ({ x: origin.x + x, y: origin.y + y }));
  return {
    ok: !wrong, reason: wrong?.problem ?? null, elevation: levelElevation(level),
    cells: markTiles(tiles, wrong?.tiles ?? []), position,
  };
}

function previewOnTable(
  room: BuildRoom, placements: readonly Placed[], item: MapItem, origin: ScreenPoint, rotation: Rotation, level: string,
): PlacementPreview {
  const box: TileBox = { tileX: origin.x, tileY: origin.y, ...rotatedSize(item, rotation) };
  const top = topsIn(room, placements).find((one) => one.levelId === level && carries(one, box));
  // It keeps the way that it faces, whichever way its table was turned.
  const position = top && {
    level_id: level, ...offsetOn(top, origin), rotation: top.turned ? turnedBack(rotation) : rotation, host_key: top.key,
  };
  const reason = !position || position.pos_x < 0 || position.pos_y < 0 ? 'surface'
    : checkObjectSpot(room.edits ?? NO_EDITS, item.objectId, position, surroundingsOf(placements))?.problem ?? null;
  return {
    ok: reason === null, reason, elevation: top?.z ?? levelElevation(level),
    cells: [{ x: origin.x, y: origin.y, width: box.width, depth: box.depth, ok: reason === null }], position,
  };
}

function previewMounted(
  room: BuildRoom, placements: readonly Placed[], item: MapItem, origin: ScreenPoint, rotation: Rotation, level: string,
): PlacementPreview {
  const edits = room.edits ?? NO_EDITS;
  const kind = mountKindOf(item.objectId);
  const around = surroundingsOf(placements);

  if (kind === 'bar_frame') {
    const pos = { level_id: level, pos_x: Math.round(origin.x), pos_y: Math.round(origin.y), rotation, host_key: null };
    const wrong = checkObjectSpot(edits, item.objectId, pos, around);
    const tiles = outlineOf(item.objectId, rotation)!.tiles.map(({ x, y }) => ({ x: pos.pos_x + x, y: pos.pos_y + y }));
    return {
      ok: !wrong, reason: wrong?.problem ?? null, elevation: levelElevation(level),
      cells: markTiles(tiles, wrong?.tiles ?? []), position: pos,
    };
  }

  // Check hosted mount (e.g. mantel_art on fireplace, pendants on bar_frame).
  for (const host of mountHostsOf(edits)) {
    if (host.kind !== kind || host.levelId !== level) continue;
    const offset = offsetOnMountHost(host, origin);
    const snapped = pointOnMountHost(host, offset);
    if (Math.hypot(snapped.x - origin.x, snapped.y - origin.y) > 0.35) continue;
    const relRotation: Rotation = host.turned ? turnedBack(rotation) : rotation;
    const hostPos: ObjectPosition = {
      level_id: host.levelId, ...offset, rotation: relRotation, host_key: host.key,
    };
    if (!fitsMountHost(host, item.objectId, hostPos)) continue;
    const wrong = checkObjectSpot(edits, item.objectId, hostPos, around);
    const size = rotatedSize(item, rotation);
    return {
      ok: !wrong, reason: wrong?.problem ?? null, elevation: levelElevation(host.levelId),
      cells: [{ x: snapped.x, y: snapped.y, width: size.width, depth: size.depth, ok: !wrong }],
      position: hostPos,
    };
  }

  const posX = Math.round(origin.x);
  const posY = Math.round(origin.y);
  const position: ObjectPosition = { level_id: level, pos_x: posX, pos_y: posY, rotation, host_key: null };
  const wrong = checkObjectSpot(edits, item.objectId, position, around);
  const track = findMatchingTrack(item.objectId, position);
  const targetZ = track ? trackZOffsetFor(item.objectId, track) : null;
  const rise = targetZ !== null ? targetZ - authoredMountZOffset(item.objectId) : 0;
  const tiles = outlineOf(item.objectId, rotation)!.tiles.map(({ x, y }) => ({ x: posX + x, y: posY + y }));
  return {
    ok: !wrong, reason: wrong?.problem ?? null, elevation: levelElevation(level) + rise,
    cells: markTiles(tiles, wrong?.tiles ?? []), position,
  };
}

function previewStructure(
  room: BuildRoom, placements: readonly Placed[], item: MapItem, origin: ScreenPoint, rotation: Rotation, level: string,
): PlacementPreview {
  const edits = room.edits ?? NO_EDITS;
  const around = surroundingsOf(placements);
  const posX = Math.round(origin.x);
  const posY = Math.round(origin.y);

  if (item.structureKind === 'column') {
    return previewObject(room, placements, item, { x: posX, y: posY }, rotation, level);
  }

  if (item.structureKind === 'main_staircase') {
    const position: ObjectPosition = { level_id: 'ground', pos_x: posX, pos_y: posY, rotation, host_key: null };
    const wrong = checkObjectSpot(edits, item.objectId, position, around);
    const placed = mainStairPlacement(position);
    const tiles = placed
      ? placed.bodyTiles
      : outlineOf(item.objectId, rotation)!.tiles.map(({ x, y }) => ({ x: posX + x, y: posY + y }));
    return {
      ok: !wrong, reason: wrong?.problem ?? null, elevation: 0,
      cells: markTiles(tiles, wrong?.tiles ?? []), position,
    };
  }

  if (item.structureKind === 'lounge_steps') {
    const position: ObjectPosition = { level_id: 'lounge', pos_x: posX, pos_y: posY, rotation, host_key: null };
    const wrong = checkObjectSpot(edits, item.objectId, position, around);
    const placed = loungeStepsPlacement(resolvedLoungeCells(edits.platforms), position);
    const tiles = placed
      ? placed.bodyTiles
      : outlineOf(item.objectId, rotation)!.tiles.map(({ x, y }) => ({ x: posX + x, y: posY + y }));
    return {
      ok: !wrong, reason: wrong?.problem ?? null, elevation: 0,
      cells: markTiles(tiles, wrong?.tiles ?? []), position,
    };
  }

  return previewObject(room, placements, item, { x: posX, y: posY }, rotation, level);
}

/** Everywhere that a small thing can stand on a table, in half tiles. */
function tableSpots(top: TableTop, { width, depth }: { width: number; depth: number }): ScreenPoint[] {
  return top.boxes.flatMap(({ tileX, tileY, ...box }) => {
    const along = (from: number, size: number, own: number) => {
      const first = Math.ceil(from * 2 - 0.2);
      return Array.from({ length: Math.max(0, Math.floor((from + size - own) * 2 + 0.2) - first + 1) }, (_, i) => (first + i) / 2);
    };
    return along(tileY, box.depth, depth).flatMap((y) => along(tileX, box.width, width).map((x) => ({ x, y })));
  });
}

/** Every spot on the level where the item fits, from closest to `around` to farthest. */
export function* fitsNear(
  room: BuildRoom,
  placements: readonly Placed[],
  item: BuildItem,
  rotation: Rotation,
  around: ScreenPoint,
  level: string,
): Generator<ScreenPoint> {
  const { grid } = room;
  const size = rotatedSize(item, rotation);
  const wanted = isFine(item) ? { x: around.x + 0.5 - size.width / 2, y: around.y + 0.5 - size.depth / 2 }
    : originForTile(item, rotation, around);
  const spots: ScreenPoint[] = [];
  if (isMapItem(item) && item.structureKind) {
    if (item.structureKind === 'main_staircase') {
      if (rotation % 2 === 0) {
        for (let x = 1; x <= 11; x++) spots.push({ x, y: 17 });
      } else {
        for (let y = 1; y <= 12; y++) spots.push({ x: 16, y });
      }
    } else if (item.structureKind === 'lounge_steps') {
      const loungeCells = resolvedLoungeCells(room.edits?.platforms);
      for (let y = PLATFORM_BOUNDS.minY; y <= PLATFORM_BOUNDS.maxY; y++) {
        for (let x = PLATFORM_BOUNDS.minX; x <= PLATFORM_BOUNDS.maxX + 1; x++) {
          if (loungeStepsPlacement(loungeCells, { level_id: 'lounge', pos_x: x, pos_y: y, rotation, host_key: null })) {
            spots.push({ x, y });
          }
        }
      }
    } else if (item.structureKind === 'column' && level === 'ground') {
      for (let y = LOFT_BOUNDS.minY; y <= LOFT_BOUNDS.maxY; y++) {
        for (let x = LOFT_BOUNDS.minX; x <= LOFT_BOUNDS.maxX; x++) spots.push({ x, y });
      }
    }
  } else if (isMapItem(item) && item.mounted) {
    const edits = room.edits ?? NO_EDITS;
    const kind = mountKindOf(item.objectId);
    if (kind === 'bar_frame') {
      if (level === 'ground') {
        for (let y = BAR_FRAME_BOUNDS.minY; y <= BAR_FRAME_BOUNDS.maxY; y++) {
          for (let x = BAR_FRAME_BOUNDS.minX; x <= BAR_FRAME_BOUNDS.maxX; x++) spots.push({ x, y });
        }
      }
    } else if (kind) {
      for (const host of mountHostsOf(edits)) {
        if (host.kind !== kind || host.levelId !== level) continue;
        for (let py = host.minY; py <= host.maxY; py++) {
          for (let px = host.minX; px <= host.maxX; px++) {
            spots.push(pointOnMountHost(host, { pos_x: px, pos_y: py }));
          }
        }
      }
      const axis = mountedAxisOf(item.objectId, rotation);
      for (const track of SUNLIT_MOUNT_TRACKS) {
        if (track.levelId !== level || !track.kinds.includes(kind)) continue;
        if (track.directional && track.axis !== axis) continue;
        const from = Math.floor(track.min);
        const to = Math.ceil(track.max);
        for (let coord = from; coord <= to; coord++) {
          spots.push(track.axis === 'x' ? { x: coord, y: track.fixed } : { x: track.fixed, y: coord });
        }
      }
    }
  } else if (isFine(item)) {
    for (const top of topsIn(room, placements)) if (top.levelId === level) spots.push(...tableSpots(top, size));
  } else {
    for (let y = 0; y < grid.height; y++) {
      for (let x = 0; x < grid.width; x++) if (floorTile(grid, { x, y }, level)?.walkable) spots.push({ x, y });
    }
  }
  const far = ({ x, y }: ScreenPoint) => Math.hypot(x - wanted.x, y - wanted.y);
  spots.sort((a, b) => far(a) - far(b));
  for (const origin of spots) {
    if (previewPlacement(room, placements, item, origin, rotation, level).ok) yield origin;
  }
}

/** The spot closest to a tile where the item fits on the level, or null if it fits nowhere. */
export function nearestFit(
  room: BuildRoom,
  placements: readonly Placed[],
  item: BuildItem,
  rotation: Rotation,
  around: ScreenPoint,
  level: string,
): ScreenPoint | null {
  return fitsNear(room, placements, item, rotation, around, level).next().value ?? null;
}

/** An open tile in the middle of a level. */
export function levelCenter(grid: WalkGrid, level: string): WorldPoint {
  const open = grid.tiles.flat().flatMap((top) => {
    const tile = floorTile(grid, top, level);
    return tile?.walkable ? [tile] : [];
  });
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

/**
 * The floor at a point of the screen, for whoever arranges a level. From one below the loft, the
 * loft and the top of its stairs are looked through. Null where there is no floor behind them.
 */
export function floorAt(
  { camera, pickTile }: AimView, grid: WalkGrid, point: ScreenPoint, level: string,
): WorldPoint | null {
  const seen = pickTile(point);
  if (isDeck(level) || !seen || !isDeck(levelIdAt(seen.z))) return seen;
  for (const { id, elevation } of [...LAYOUT_LEVELS].reverse()) {
    if (isDeck(id)) continue;
    const { x, y } = screenToWorld(point, camera, elevation);
    const tile = floorTile(grid, { x: Math.floor(x), y: Math.floor(y) }, id);
    if (tile) return { x: tile.x, y: tile.y, z: tile.elevation };
  }
  return null;
}

/** Where an item goes, and on which floor, if its middle is held over a point of the screen. */
export function aimAtPoint(
  point: ScreenPoint,
  { camera, pickTile }: AimView,
  room: BuildRoom,
  placements: readonly Placed[],
  item: BuildItem,
  rotation: Rotation,
  /** The floor that is being arranged. From one below the loft, the loft is looked through. */
  level: string,
): { origin: ScreenPoint; level: string } {
  const { width, depth } = rotatedSize(item, rotation);
  if (isMapItem(item) && item.mounted) {
    const snapped = snapMountedPoint(point, camera, room, placements, item, rotation, level);
    if (snapped) return snapped;
  }
  if (isMapItem(item) && (item.structureKind === 'main_staircase' || item.structureKind === 'lounge_steps')) {
    const snapped = snapStructurePoint(point, camera, room, placements, item, rotation);
    if (snapped) return snapped;
  }
  if (item.stackable) {
    const table = pickTabletop(point, camera, topsIn(room, placements).filter((top) => isDeck(level) || !isDeck(top.levelId)));
    if (table) {
      return { origin: isFine(item) ? snapOnto(table.top, table, { width, depth }) : originForTile(item, rotation, {
        x: Math.floor(table.x), y: Math.floor(table.y),
      }), level: table.top.levelId };
    }
  }
  const floor = floorAt({ camera, pickTile }, room.grid, point, level);
  const spot = screenToWorld(point, camera, floor?.z ?? levelElevation(level));
  const steps = stepsOf(item);
  const snap = (value: number) => Math.round(value * steps) / steps + 0;
  return {
    origin: { x: snap(spot.x - width / 2), y: snap(spot.y - depth / 2) },
    level: floor ? levelIdAt(floor.z) : level,
  };
}

/** The closest half tile where all of a small thing is on the part of the table that is pointed at. */
function snapOnto(top: TableTop, { x, y }: ScreenPoint, size: { width: number; depth: number }): ScreenPoint {
  const wanted = { x: x - size.width / 2, y: y - size.depth / 2 };
  const spots = tableSpots(top, size);
  if (spots.length === 0) return { x: Math.round(wanted.x * 2) / 2, y: Math.round(wanted.y * 2) / 2 };
  const far = (spot: ScreenPoint) => Math.hypot(spot.x - wanted.x, spot.y - wanted.y);
  return spots.reduce((best, spot) => (far(spot) < far(best) ? spot : best));
}

/** Max distance (in tiles) within which a dragged stair or step snaps to a legal edge spot. */
const STRUCTURE_SNAP_TILES = 4;

function snapStructurePoint(
  point: ScreenPoint,
  camera: CameraState,
  room: BuildRoom,
  placements: readonly Placed[],
  item: MapItem,
  rotation: Rotation,
): { origin: ScreenPoint; level: string } | null {
  const worldPt = screenToWorld(point, camera, 0);
  const { width, depth } = rotatedSize(item, rotation);
  const wantedX = worldPt.x - width / 2;
  const wantedY = worldPt.y - depth / 2;
  const candidates: { origin: ScreenPoint; level: string; dist: number }[] = [];

  if (item.structureKind === 'main_staircase') {
    const spots: ScreenPoint[] = rotation % 2 === 0
      ? Array.from({ length: 11 }, (_, i) => ({ x: i + 1, y: 17 }))
      : Array.from({ length: 12 }, (_, i) => ({ x: 16, y: i + 1 }));
    for (const origin of spots) {
      const dist = Math.hypot(origin.x - wantedX, origin.y - wantedY);
      if (dist <= STRUCTURE_SNAP_TILES) {
        candidates.push({ origin, level: 'ground', dist });
      }
    }
  } else if (item.structureKind === 'lounge_steps') {
    const loungeCells = resolvedLoungeCells(room.edits?.platforms);
    for (let y = PLATFORM_BOUNDS.minY; y <= PLATFORM_BOUNDS.maxY; y++) {
      for (let x = PLATFORM_BOUNDS.minX; x <= PLATFORM_BOUNDS.maxX + 1; x++) {
        const placed = loungeStepsPlacement(loungeCells, { level_id: 'lounge', pos_x: x, pos_y: y, rotation, host_key: null });
        if (!placed) continue;
        const cx = rotation % 2 === 0 ? x + 0.5 : x + placed.span / 2;
        const cy = rotation % 2 === 0 ? y + placed.span / 2 : y + 0.5;
        const dist = Math.hypot(worldPt.x - cx, worldPt.y - cy);
        if (dist <= STRUCTURE_SNAP_TILES) {
          candidates.push({ origin: { x, y }, level: 'lounge', dist });
        }
      }
    }
  }

  candidates.sort((a, b) => a.dist - b.dist);
  const best = candidates.find(({ origin, level }) =>
    previewStructure(room, placements, item, origin, rotation, level).ok) ?? candidates[0];
  return best ? { origin: best.origin, level: best.level } : null;
}

/** Max distance (in tiles) within which a dragged mounted fixture snaps to a legal mount track or host. */
const MOUNT_SNAP_TILES = 2.5;

function snapMountedPoint(
  point: ScreenPoint,
  camera: CameraState,
  room: BuildRoom,
  placements: readonly Placed[],
  item: MapItem,
  rotation: Rotation,
  level: string,
): { origin: ScreenPoint; level: string } | null {
  const edits = room.edits ?? NO_EDITS;
  const kind = mountKindOf(item.objectId);
  if (!kind) return null;
  const { width, depth } = rotatedSize(item, rotation);

  type SnapCandidate = { origin: ScreenPoint; level: string; dist: number };
  const candidates: SnapCandidate[] = [];
  const consider = (origin: ScreenPoint, targetLevel: string, dist: number, hostKey: string | null = null) => {
    if (dist <= MOUNT_SNAP_TILES) {
      const preview = previewMounted(room, placements, item, origin, rotation, targetLevel);
      if (preview.ok && preview.position?.host_key === hostKey) candidates.push({ origin, level: targetLevel, dist });
    }
  };

  if (kind === 'bar_frame') {
    const spot = screenToWorld(point, camera, levelElevation('ground'));
    const left = spot.x - width / 2;
    const top = spot.y - depth / 2;
    const closest = { x: Math.round(left), y: Math.round(top) };
    if (previewMounted(room, placements, item, closest, rotation, 'ground').ok) {
      return { origin: closest, level: 'ground' };
    }
    for (let x = Math.ceil(left - MOUNT_SNAP_TILES); x <= left + MOUNT_SNAP_TILES; x++) {
      for (let y = Math.ceil(top - MOUNT_SNAP_TILES); y <= top + MOUNT_SNAP_TILES; y++) {
        consider({ x, y }, 'ground', Math.hypot(x - left, y - top));
      }
    }
  }

  for (const host of mountHostsOf(edits)) {
    if (host.kind !== kind || (!isDeck(level) && isDeck(host.levelId))) continue;
    const relRotation: Rotation = host.turned ? turnedBack(rotation) : rotation;
    if (kind === 'wall_art' && relRotation % 2 !== 0) continue;
    const worldPt = screenToWorld(point, camera, host.z);
    for (let pos_y = host.minY; pos_y <= host.maxY; pos_y++) {
      for (let pos_x = host.minX; pos_x <= host.maxX; pos_x++) {
        const snapped = pointOnMountHost(host, { pos_x, pos_y });
        const dist = Math.hypot(worldPt.x - snapped.x - width / 2, worldPt.y - snapped.y - depth / 2);
        consider(snapped, host.levelId, dist, host.key);
      }
    }
  }

  const axis = mountedAxisOf(item.objectId, rotation);
  const baseZOffset = authoredMountZOffset(item.objectId);
  for (const track of SUNLIT_MOUNT_TRACKS) {
    if (!track.kinds.includes(kind) || (!isDeck(level) && isDeck(track.levelId))) continue;
    if (track.directional && track.axis !== axis) continue;
    const trackZ = levelElevation(track.levelId) + (trackZOffsetFor(item.objectId, track) ?? baseZOffset);
    const worldPt = screenToWorld(point, camera, trackZ);
    const wanted = track.axis === 'x' ? worldPt.x - width / 2 : worldPt.y - depth / 2;
    for (let coord = Math.ceil(wanted - MOUNT_SNAP_TILES); coord <= wanted + MOUNT_SNAP_TILES; coord++) {
      const origin = track.axis === 'x' ? { x: coord, y: track.fixed } : { x: track.fixed, y: coord };
      const pos: ObjectPosition = { level_id: track.levelId, pos_x: origin.x, pos_y: origin.y, rotation, host_key: null };
      if (!findMatchingTrack(item.objectId, pos)) continue;
      const dist = Math.hypot(worldPt.x - (origin.x + width / 2), worldPt.y - (origin.y + depth / 2));
      consider(origin, track.levelId, dist);
    }
  }

  const found = candidates.sort((a, b) => a.dist - b.dist)[0];
  return found ? { origin: found.origin, level: found.level } : null;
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
  /** Part of the floor that is taken by the room itself. */
  blocked: ScreenPoint[];
  stairs: ScreenPoint[];
  /** Open floor at the foot or the head of the stairs. */
  landings: ScreenPoint[];
}

/**
 * Sorts the tiles of one level by what they are good for. What lies below the loft is only
 * shown if one can see through it, or past its edge.
 */
export function levelTiles(grid: WalkGrid, level: string, throughDeck = true, edits?: LayoutEdits): LevelTiles {
  const result: LevelTiles = { open: [], blocked: [], stairs: [], landings: [] };
  const isOpen = (x: number, y: number) =>
    Boolean(floorTile(grid, { x, y }, level)?.walkable) || Boolean(grid.tiles[y]?.[x]?.stairSlope);
  for (let y = 0; y < grid.height; y++) {
    for (let x = 0; x < grid.width; x++) {
      const top = grid.tiles[y]![x]!;
      if (top.stairSlope) {
        if (stairLevelsAt(x, y, edits).includes(level)) result.stairs.push({ x, y });
        continue;
      }
      const tile = floorTile(grid, { x, y }, level);
      if (!tile) continue;
      if (tile !== top && !throughDeck) {
        const rise = top.elevation - tile.elevation;
        const above = grid.tiles[Math.floor(y + 0.5 + rise)]?.[Math.floor(x + 0.5 + rise)];
        if (above && Math.abs(above.elevation - top.elevation) <= LEVEL_TOLERANCE) continue;
      }
      if (tile.walkable) (isStairLanding(grid, tile) ? result.landings : result.open).push({ x, y });
      else {
        // The inside of a wall is no news. Only what borders on open floor is marked.
        let near = false;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) near ||= isOpen(x + dx, y + dy);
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

/** The tiles that furniture stands on, for marking them as taken for the item in hand. */
export function furnitureTiles(placements: readonly Placed[], level: string, item?: BuildItem): ScreenPoint[] {
  return placements.flatMap((placed) => {
    const other = findCatalogItem(placed.catalog_item_id);
    if (!other || other.layer !== (item?.layer ?? 'world') || levelOfRow(placed) !== level) return [];
    // A lamp may go on top of a table, and what stands on a table takes no floor.
    if (item?.stackable && other.surface !== undefined) return [];
    if (placed.elevation > levelElevation(level) + 0.2) return [];
    return tilesIn({ x: placed.tile_x, y: placed.tile_y, ...rotatedSize(other, placed.rotation) });
  });
}
