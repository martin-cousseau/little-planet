import type { ScreenPoint } from '../isoMath';
import { tileAt, type WalkGrid } from '../pathfinding';
import { arrangeLevel, resolveWalkGrid } from '../sunlitHubLevel';
import type { WalkTile } from '../types';
import { findAssembly, SUNLIT_LAYOUT } from './definitions';
import {
  authoredMountZOffset, BAR_FRAME_BOUNDS, findMatchingTrack, fitsMountHost, isMountOccupied, mountedBoxAt,
  supportedBy, trackZOffsetFor,
  mountedBoxOnHost, mountedPlacementsOf, mountHostsOf, mountKindOf,
} from './mounts';
import { takenBy, tileBlock, tilesIn, type TileRect } from './occupancy';
import { objectKey, type LayoutRotation, type ObjectPosition } from './ops';
import { LEVEL_TOLERANCE, withBlocked, wouldCutOff } from './reachability';
import { NO_EDITS, type LayoutEdits } from './resolve';
import { carries, isTaken, pointOn, tabletopsOf, type SmallThing, type TableTop } from './tabletops';

/**
 * The rules for where things may stand. Pure, and without the browser or the server in
 * them: build mode asks for its preview, and the route asks again before it saves.
 */

export type SpotProblem =
  | 'outside'
  /** On a flight of stairs. */
  | 'stairs'
  /** On another floor, or on two at once. */
  | 'uneven'
  /** Something of the room is there. */
  | 'blocked'
  /** In front of a flight of stairs. */
  | 'landing'
  /** Part of the room could not be reached any more. */
  | 'cutoff'
  /** Something else is there. */
  | 'occupied'
  /** It belongs on a table, and there is none, or too little of it. */
  | 'surface'
  /** It hangs on a wall, loft edge, beam, or fixture host, and there is no legal mount there. */
  | 'mount'
  /** It cannot be moved, or not to a place like this. */
  | 'unknown';

/** Open floor at the foot or the head of a flight of stairs. It has to stay clear. */
export function isStairLanding(grid: WalkGrid, { x, y, elevation }: WalkTile): boolean {
  return ([[1, 0], [-1, 0], [0, 1], [0, -1]] as const).some(([dx, dy]) => {
    const slope = grid.tiles[y + dy]?.[x + dx]?.stairSlope;
    if (!slope || slope.axis !== (dx ? 'x' : 'y')) return false;
    // The edge that the two tiles share: the start of the slope if it lies behind this tile's far side.
    const edge = dx + dy > 0 ? slope.zStart : slope.zEnd;
    return Math.abs(edge - elevation) < LEVEL_TOLERANCE;
  });
}

const FLOOR_RULES: readonly [SpotProblem, (tile: WalkTile | undefined, floor: number, grid: WalkGrid) => boolean][] = [
  ['outside', (tile) => !tile],
  ['stairs', (tile) => Boolean(tile!.stairSlope)],
  ['blocked', (tile) => !tile!.walkable],
  ['uneven', (tile, floor) => Math.abs(tile!.elevation - floor) > LEVEL_TOLERANCE],
];

export interface FloorCheck {
  problem: SpotProblem;
  /** The tiles that are in the way. */
  tiles: ScreenPoint[];
}

/**
 * Whether every tile is open floor of the same height. `level` is the height of the floor
 * that is meant. Without it, it is the highest one there. What is `solid` also has to keep
 * clear of the stairs.
 */
export function checkFloor(
  grid: WalkGrid, tiles: readonly ScreenPoint[], { solid, level }: { solid: boolean; level?: number },
): FloorCheck | null {
  const floors = tiles.map(({ x, y }) => tileAt(grid, x, y, level));
  const floor = level ?? Math.max(...floors.map((tile) => tile?.elevation ?? -Infinity));
  const failing = (wrong: (tile: WalkTile | undefined) => boolean) => tiles.filter((_, i) => wrong(floors[i]));
  for (const [problem, wrong] of FLOOR_RULES) {
    const found = failing((tile) => wrong(tile, floor, grid));
    if (found.length > 0) return { problem, tiles: found };
  }
  const landings = solid ? failing((tile) => isStairLanding(grid, tile!)) : [];
  return landings.length > 0 ? { problem: 'landing', tiles: landings } : null;
}

/** Furniture as an object of the map meets it. */
export interface Obstacle extends TileRect {
  /** The height of the floor that it stands on. */
  floor: number;
  /** Whether people have to walk around it. */
  solid: boolean;
}

/** The furniture of the space, which is not part of the map. */
export interface Surroundings {
  /** What stands on the floor. */
  obstacles?: readonly Obstacle[];
  tops?: readonly TableTop[];
  things?: readonly SmallThing[];
}

/** What an object takes up, seen from the back corner of its footprint. */
export interface Outline {
  width: number;
  depth: number;
  height: number;
  /** The tiles that count: those of what is solid, or of all of a rug. None for what stands on a table. */
  tiles: readonly ScreenPoint[];
  solid: boolean;
}

interface Home {
  outline: Outline;
  corner: ScreenPoint;
  levelId: string;
}

const homes = new Map<string, Home | null>();

/** An object as the default map has it. Null for what cannot be moved around the room yet. */
function homeOf(objectId: string): Home | null {
  const known = homes.get(objectId);
  if (known !== undefined) return known;
  const assembly = findAssembly(objectId);
  const { segments, props } = arrangeLevel(NO_EDITS);
  const parts = [...segments, ...props].filter(({ id }) => assembly?.members.includes(id));
  let home: Home | null = null;
  const [first] = parts;
  if (first && assembly?.movable && assembly.placement === 'surface') {
    const { width, depth, height } = first.footprint;
    home = {
      outline: { width, depth, height, tiles: [], solid: false },
      corner: { x: first.tileX, y: first.tileY }, levelId: first.levelId,
    };
  } else if (first && assembly?.movable && (assembly.placement === 'floor' || assembly.placement === 'mounted')) {
    const solid = parts.some((part) => part.solid);
    const rects = parts.filter((part) => part.solid || !solid).map((part) =>
      takenBy(part) ?? tileBlock([{ tileX: part.tileX, tileY: part.tileY, ...part.footprint }]));
    const corner = { x: Math.min(...rects.map(({ x }) => x)), y: Math.min(...rects.map(({ y }) => y)) };
    const blockWidth = Math.max(...rects.map(({ x, width }) => x + width)) - corner.x;
    const blockDepth = Math.max(...rects.map(({ y, depth }) => y + depth)) - corner.y;
    const tiles = solid
      ? rects.flatMap(tilesIn).map(({ x, y }) => ({ x: x - corner.x, y: y - corner.y }))
      : tilesIn({ x: 0, y: 0, width: blockWidth, depth: blockDepth });
    home = {
      outline: {
        width: blockWidth,
        depth: blockDepth,
        height: Math.max(...parts.map(({ zOffset, footprint }) => Math.max(footprint.height, zOffset + footprint.height))),
        tiles, solid,
      },
      corner, levelId: first.levelId,
    };
  }
  homes.set(objectId, home);
  return home;
}

/** Turning mirrors the picture, which swaps the two axes of the floor. */
export function outlineOf(objectId: string, rotation: LayoutRotation): Outline | null {
  const outline = homeOf(objectId)?.outline;
  if (!outline || rotation % 2 === 0) return outline ?? null;
  const { width, depth, tiles } = outline;
  return { ...outline, width: depth, depth: width, tiles: tiles.map(({ x, y }) => ({ x: y, y: x })) };
}

/** Where an object is on the floor of the default map, on whole tiles. Null for what stands on something else. */
export function homePosition(objectId: string): ObjectPosition | null {
  const home = findAssembly(objectId)?.host === undefined ? homeOf(objectId) : null;
  return home && {
    level_id: home.levelId, pos_x: home.corner.x, pos_y: home.corner.y, rotation: 0, host_key: null,
  };
}

/** The room without one object, which stays the same for as long as that is being moved around. */
const roomsWithout = new WeakMap<LayoutEdits, Map<string, WalkGrid>>();

function roomWithout(edits: LayoutEdits, objectId: string): WalkGrid {
  const rooms = roomsWithout.get(edits) ?? new Map<string, WalkGrid>();
  roomsWithout.set(edits, rooms);
  let grid = rooms.get(objectId);
  if (!grid) {
    const others = edits.objects.filter(({ object_id }) => object_id !== objectId);
    grid = resolveWalkGrid({ ...edits, objects: [...others, { object_id: objectId, revision: 0, state: 'stored' }] });
    rooms.set(objectId, grid);
  }
  return grid;
}

let bare: WalkGrid | undefined;

/** The floor and the walls, for a rug, which may lie under anything that can be moved. */
export function bareRoom(): WalkGrid {
  return bare ??= resolveWalkGrid({
    objects: SUNLIT_LAYOUT.assemblies.filter(({ movable, deletable }) => movable && deletable)
      .map(({ id }) => ({ object_id: id, revision: 0, state: 'stored' })),
    deletedObjectIds: [],
  });
}

/**
 * Whether an object of the default map can stand or hang somewhere: on open floor, on a
 * table if it is small, or along a legal mount track/host if it is mounted.
 */
export function checkObjectSpot(
  edits: LayoutEdits, objectId: string, position: ObjectPosition, around: Surroundings = {},
): FloorCheck | null {
  const refuse = (problem: SpotProblem, tiles: ScreenPoint[] = []): FloorCheck => ({ problem, tiles });
  const assembly = findAssembly(objectId);
  const outline = outlineOf(objectId, position.rotation);
  if (!assembly || !outline || !assembly.rotations.includes(position.rotation) ||
      edits.deletedObjectIds.includes(objectId)) return refuse('unknown');
  if (assembly.placement === 'surface') return checkTableSpot(edits, objectId, position, around);
  if (assembly.placement === 'mounted') return checkMountedSpot(edits, objectId, position, outline, around);
  if (position.host_key !== null) return refuse('unknown');

  return checkFloorStandingSpot(edits, objectId, position, outline, around);
}

function checkFloorStandingSpot(
  edits: LayoutEdits, objectId: string, position: ObjectPosition, outline: Outline, around: Surroundings,
): FloorCheck | null {
  const refuse = (problem: SpotProblem, tiles: ScreenPoint[] = []): FloorCheck => ({ problem, tiles });
  const level = arrangeLevel(NO_EDITS).levels.find(({ id }) => id === position.level_id)?.elevationSteps;
  const tiles = outline.tiles.map(({ x, y }) => ({ x: position.pos_x + x, y: position.pos_y + y }));
  if (level === undefined) return refuse('outside', tiles);
  const { solid } = outline;
  const room = solid ? roomWithout(edits, objectId) : bareRoom();
  // The default map was drawn by hand, with a pot on a landing and flower beds outside. What
  // stood in nobody's way at first can always go back, unless something has come there since.
  const spot = checkFloor(room, isHome(objectId, position) ? tilesFreeAtHome(objectId, tiles, level, solid) : tiles, { solid, level });
  if (spot || !solid) return spot;
  const { obstacles = [] } = around;
  const taken = tiles.filter((tile) => obstacles.some(({ x, y, width, depth, floor }) =>
    Math.abs(floor - level) <= LEVEL_TOLERANCE &&
    tile.x >= x && tile.x < x + width && tile.y >= y && tile.y < y + depth));
  if (taken.length > 0) return refuse('occupied', taken);
  let before = room;
  for (const item of obstacles) if (item.solid) before = withBlocked(before, tilesIn(item), item.floor);
  return wouldCutOff(before, tiles, level) ? refuse('cutoff', tiles) : null;
}

function checkMountedSpot(
  edits: LayoutEdits, objectId: string, position: ObjectPosition, outline: Outline, around: Surroundings,
): FloorCheck | null {
  const refuse = (problem: SpotProblem, tiles: ScreenPoint[] = []): FloorCheck => ({ problem, tiles });
  const kind = mountKindOf(objectId);
  if (!kind) return refuse('unknown');

  const level = arrangeLevel(NO_EDITS).levels.find(({ id }) => id === position.level_id)?.elevationSteps;
  const tiles = outline.tiles.map(({ x, y }) => ({ x: position.pos_x + x, y: position.pos_y + y }));
  if (level === undefined) return refuse('outside', tiles);

  // Overhead coffee-bar timber frame anchors its two solid posts on the high-ceiling ground floor.
  if (kind === 'bar_frame') {
    if (position.host_key !== null || position.level_id !== 'ground') return refuse('mount', tiles);
    if (
      position.pos_x < BAR_FRAME_BOUNDS.minX || position.pos_x > BAR_FRAME_BOUNDS.maxX ||
      position.pos_y < BAR_FRAME_BOUNDS.minY || position.pos_y > BAR_FRAME_BOUNDS.maxY
    ) return refuse('mount', tiles);
    return checkFloorStandingSpot(edits, objectId, position, outline, around);
  }

  // Hosted mounted fixtures (`mantel_art` on `a:fireplace`, `pendant_0..2` on `a:bar_frame`).
  if (position.host_key !== null) {
    const host = mountHostsOf(edits).find(({ key }) => key === position.host_key);
    if (!host || !fitsMountHost(host, objectId, position)) return refuse('mount');
    const box = mountedBoxOnHost(host, objectId, position);
    if (!box) return refuse('mount');
    if (isMountOccupied(mountedPlacementsOf(edits), kind, host.levelId, box, objectId, authoredMountZOffset(objectId))) {
      return refuse('occupied');
    }
    return null;
  }

  // Unhosted mounted fixtures along a matching wall bay, cornice rail, loft overhang, beam, or post track.
  const track = findMatchingTrack(objectId, position);
  if (!track) return refuse('mount', tiles);
  const box = mountedBoxAt(objectId, position);
  if (!box) return refuse('mount', tiles);
  const bottom = trackZOffsetFor(objectId, track) ?? authoredMountZOffset(objectId);
  if (isMountOccupied(mountedPlacementsOf(edits), kind, position.level_id, box, objectId, bottom)) {
    return refuse('occupied', tiles);
  }
  return null;
}

function isHome(objectId: string, position: ObjectPosition): boolean {
  const home = homePosition(objectId);
  return home !== null && (Object.keys(home) as (keyof ObjectPosition)[]).every((key) => home[key] === position[key]);
}

function tilesFreeAtHome(objectId: string, tiles: ScreenPoint[], level: number, solid: boolean): ScreenPoint[] {
  const room = roomWithout(NO_EDITS, objectId);
  return tiles.filter((tile) => checkFloor(room, [tile], { solid, level }) === null);
}

function checkTableSpot(
  edits: LayoutEdits, objectId: string, position: ObjectPosition, around: Surroundings,
): FloorCheck | null {
  const own = tabletopsOf(edits);
  const top = [...own.tops, ...(around.tops ?? [])].find(({ key }) => key === position.host_key);
  if (!top) return { problem: 'surface', tiles: [] };
  const { x, y } = pointOn(top, position);
  // It is turned along with its table.
  const { width, depth } = outlineOf(objectId, top.turned ? turnedBack(position.rotation) : position.rotation)!;
  const box = { tileX: x, tileY: y, width, depth };
  if (!carries(top, box)) return { problem: 'surface', tiles: [] };
  const taken = isTaken(top, box, [...own.things, ...(around.things ?? [])], objectKey(objectId));
  return taken ? { problem: 'occupied', tiles: [] } : null;
}

/** The other of the two facings that look different. */
export const turnedBack = (rotation: LayoutRotation) => (rotation ^ 1) as LayoutRotation;

/** The same for an object that is there already, wherever that is. Nothing is wrong with one that is not on the map. */
export function checkObject(edits: LayoutEdits, objectId: string, around: Surroundings = {}): FloorCheck | null {
  const edit = edits.objects.find(({ object_id }) => object_id === objectId);
  if (edit?.state === 'stored') return null;
  if (edit?.state === 'placed') return checkObjectSpot(edits, objectId, edit, around);
  const home = homePosition(objectId);
  if (home) return checkObjectSpot(edits, objectId, home, around);
  const assembly = findAssembly(objectId);
  const host = assembly?.host;
  if (host === undefined) return null;
  if (assembly?.placement === 'mounted') {
    const mountHost = mountHostsOf(edits).find(({ key }) => key === objectKey(host));
    if (!mountHost) return { problem: 'mount', tiles: [] };
    const own = mountedPlacementsOf(edits);
    const mine = own.find(({ key }) => key === objectKey(objectId));
    if (!mine || !supportedBy(mountHost, mine)) return { problem: 'mount', tiles: [] };
    return isMountOccupied(own, mine.kind, mountHost.levelId, mine, objectId, mine.bottom)
      ? { problem: 'occupied', tiles: [] } : null;
  }
  // On the table that it came with, where it may stand between two half tiles.
  const own = tabletopsOf(edits);
  const top = own.tops.find(({ key }) => key === objectKey(host));
  const box = own.things.find(({ key }) => key === objectKey(objectId));
  return top && box && isTaken(top, box, [...own.things, ...(around.things ?? [])], box.key)
    ? { problem: 'occupied', tiles: [] } : null;
}
