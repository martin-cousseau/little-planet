import type { ScreenPoint } from '../isoMath';
import { tileAt, type WalkGrid } from '../pathfinding';
import { arrangeLevel, resolveWalkGrid } from '../sunlitHubLevel';
import type { WalkTile } from '../types';
import { findAssembly } from './definitions';
import { takenBy, tileBlock, tilesIn, type TileRect } from './occupancy';
import type { ObjectPosition } from './ops';
import { LEVEL_TOLERANCE, withBlocked, wouldCutOff } from './reachability';
import { NO_EDITS, type LayoutEdits } from './resolve';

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
  /** Furniture is there. */
  | 'occupied'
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

/** The room without one object, which stays the same for as long as that is being moved around. */
const roomsWithout = new WeakMap<LayoutEdits, Map<string, WalkGrid>>();

function withObject(edits: LayoutEdits, override: LayoutEdits['objects'][number]): LayoutEdits {
  return { ...edits, objects: [...edits.objects.filter(({ object_id }) => object_id !== override.object_id), override] };
}

function roomWithout(edits: LayoutEdits, objectId: string): WalkGrid {
  const rooms = roomsWithout.get(edits) ?? new Map<string, WalkGrid>();
  roomsWithout.set(edits, rooms);
  let grid = rooms.get(objectId);
  if (!grid) {
    grid = resolveWalkGrid(withObject(edits, { object_id: objectId, revision: 0, state: 'stored' }));
    rooms.set(objectId, grid);
  }
  return grid;
}

/** The tiles of an assembly that count: those of what is solid, or of all of a rug. */
function footprintsOf(edits: LayoutEdits, members: readonly string[]): { rects: TileRect[]; solid: boolean } {
  const { segments, props } = arrangeLevel(edits);
  const parts = [...segments, ...props].filter(({ id }) => members.includes(id));
  const solid = parts.some((part) => part.solid);
  return {
    solid,
    rects: parts.filter((part) => part.solid || !solid).map((part) =>
      takenBy(part) ?? tileBlock([{ tileX: part.tileX, tileY: part.tileY, ...part.footprint }])),
  };
}

/**
 * Whether an object of the default map can be put somewhere on the floor. It is put there
 * first, so what is checked are the very tiles that it will block. Edges, structure, and
 * what hangs or stands on something else have rules of their own, which come with the
 * phases that let players move them.
 */
export function checkObjectSpot(
  edits: LayoutEdits, objectId: string, position: ObjectPosition, furniture: readonly Obstacle[] = [],
): SpotProblem | null {
  const assembly = findAssembly(objectId);
  if (
    !assembly?.movable || assembly.placement !== 'floor' || position.host_key !== null ||
    !assembly.rotations.includes(position.rotation) || edits.deletedObjectIds.includes(objectId)
  ) return 'unknown';

  const room = roomWithout(edits, objectId);
  const level = arrangeLevel(NO_EDITS).levels.find(({ id }) => id === position.level_id)?.elevationSteps;
  if (level === undefined || !room.tiles[position.pos_y]?.[position.pos_x]) return 'outside';

  const { rects, solid } = footprintsOf(
    withObject(edits, { object_id: objectId, revision: 0, state: 'placed', ...position }), assembly.members);
  const tiles = rects.flatMap(tilesIn);
  const spot = checkFloor(room, tiles, { solid, level });
  if (spot && !(spot.problem === 'landing' && isHome(assembly.members, position))) return spot.problem;
  if (!solid) return null;
  const taken = furniture.some(({ x, y, width, depth, floor }) => Math.abs(floor - level) <= LEVEL_TOLERANCE &&
    tiles.some((tile) => tile.x >= x && tile.x < x + width && tile.y >= y && tile.y < y + depth));
  if (taken) return 'occupied';
  const before = withBlocked(room, furniture.filter((item) => item.solid).flatMap(tilesIn));
  return wouldCutOff(before, tiles, level) ? 'cutoff' : null;
}

/** The default map was drawn by hand, with a pot on a landing. Something can always go back to where it was. */
function isHome(members: readonly string[], { pos_x, pos_y, rotation }: ObjectPosition): boolean {
  const { rects } = footprintsOf(NO_EDITS, members);
  return rotation === 0 && pos_x === Math.min(...rects.map(({ x }) => x)) && pos_y === Math.min(...rects.map(({ y }) => y));
}
