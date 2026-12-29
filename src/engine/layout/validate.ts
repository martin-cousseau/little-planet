import type { ScreenPoint } from '../isoMath';
import { tileAt, type WalkGrid } from '../pathfinding';
import { arrangeLevel, loadSunlitHub, resolveWalkGrid } from '../sunlitHubLevel';
import type { WalkTile } from '../types';
import { findAssembly, SUNLIT_LAYOUT } from './definitions';
import {
  authoredMountZOffset, BAR_FRAME_BOUNDS, findMatchingTrack, fitsMountHost, isMountOccupied, mountedBoxAt,
  supportedBy, trackZOffsetFor,
  mountedBoxOnHost, mountedPlacementsOf, mountHostsOf, mountKindOf,
} from './mounts';
import { takenBy, tileBlock, tilesIn, type TileRect } from './occupancy';
import { objectKey, type LayoutRotation, type ObjectPosition } from './ops';
import { allLevelsReachable, cutsOff, LEVEL_TOLERANCE, withBlocked, wouldCutOff } from './reachability';
import { NO_EDITS, type LayoutEdits } from './resolve';
import {
  cellId, isDraggableStructure, isLoungeConnected, isUnderLoft, LOUNGE_ELEVATION, LOUNGE_STEPS_HOME,
  loungeStepsPlacement, type LoungeStepsPlacement, MAIN_STAIR_HOME, type MainStairPlacement,
  mainStairPlacement, MEZZANINE_ELEVATION, resolvedLoungeCells, structureKindOf,
} from './structure';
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
  /** It would stick through a floor that lies above. */
  | 'headroom'
  /** It belongs on a table, and there is none, or too little of it. */
  | 'surface'
  /** It hangs on a wall, loft edge, beam, or fixture host, and there is no legal mount there. */
  | 'mount'
  /** It cannot be moved, or not to a place like this. */
  | 'unknown';

/** Open floor at the foot or the head of a flight of stairs. It has to stay clear. */
export function isStairLanding(grid: WalkGrid, { x, y, elevation }: WalkTile): boolean {
  return landingEdges(grid, { x, y, elevation }) !== '';
}

function landingEdges(grid: WalkGrid, { x, y, elevation }: Pick<WalkTile, 'x' | 'y' | 'elevation'>): string {
  const edges: string[] = [];
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
    const slope = grid.tiles[y + dy]?.[x + dx]?.stairSlope;
    if (!slope || slope.axis !== (dx ? 'x' : 'y')) continue;
    const edge = dx + dy > 0 ? slope.zStart : slope.zEnd;
    if (Math.abs(edge - elevation) < LEVEL_TOLERANCE) edges.push(`${dx},${dy}:${slope.flight}`);
  }
  return edges.join('|');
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

/**
 * The tiles where something as tall as `height` on a floor at `level` reaches into a floor that
 * lies above it. That goes by the slab as it is drawn, so whatever fits is clearly below it.
 */
export function tilesWithoutHeadroom(tiles: readonly ScreenPoint[], level: number, height: number): ScreenPoint[] {
  const { levels, slabs } = loadSunlitHub().layout;
  const decks = slabs.filter(({ levelId, aabb }) =>
    aabb.zMin > level && levels.some(({ id, floorRenderLayer }) => id === levelId && floorRenderLayer === 'mezzanine'));
  return tiles.filter(({ x, y }) => decks.some(({ aabb: { xMin, xMax, yMin, yMax, zMin } }) =>
    x < xMax && x + 1 > xMin && y < yMax && y + 1 > yMin && level + height > zMin));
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
  /** Rugs may lie under furniture but cannot cover a stair slope. */
  rugs?: readonly Obstacle[];
  /** Compare commits against the previously walkable room, even after applying the draft. */
  previous?: LayoutEdits;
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
  } else if (first && assembly?.movable && (assembly.placement === 'floor' || assembly.placement === 'mounted' || isDraggableStructure(objectId))) {
    const structureKind = structureKindOf(objectId);
    const used = structureKind === 'main_staircase'
      ? [first]
      : (() => {
        const hasSolid = parts.some((part) => part.solid);
        return parts.filter((part) => part.solid || !hasSolid);
      })();
    const solid = used.some((part) => part.solid);
    const rects = used.map((part) =>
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
const bareByEdits = new WeakMap<LayoutEdits, WalkGrid>();

const ALL_DELETABLE_STORED = SUNLIT_LAYOUT.assemblies
  .filter(({ movable, deletable }) => movable && deletable)
  .map(({ id }) => ({ object_id: id, revision: 0, state: 'stored' as const }));

/** The floor and the walls (with any platform or stair changes), for a rug, which may lie under anything movable. */
export function bareRoom(edits?: LayoutEdits): WalkGrid {
  if (!edits || (!edits.platforms && !edits.objects.some(({ object_id, state }) =>
    state === 'placed' && (object_id === 'main_staircase' || object_id === 'lounge_steps')))) {
    return bare ??= resolveWalkGrid({ objects: ALL_DELETABLE_STORED, deletedObjectIds: [] });
  }
  let grid = bareByEdits.get(edits);
  if (!grid) {
    const structural = edits.objects.filter(({ object_id, state }) =>
      state === 'placed' && (object_id === 'main_staircase' || object_id === 'lounge_steps'));
    grid = resolveWalkGrid({
      objects: [...ALL_DELETABLE_STORED, ...structural],
      deletedObjectIds: [],
      platforms: edits.platforms,
    });
    bareByEdits.set(edits, grid);
  }
  return grid;
}

const ALL_LEVEL_ELEVATIONS: readonly number[] = arrangeLevel(NO_EDITS).levels.map(({ elevationSteps }) => elevationSteps);

/**
 * Whether an object of the default map can stand or hang somewhere: on open floor, on a
 * table if it is small, along a legal mount track/host, or as a constrained structure.
 */
export function checkObjectSpot(
  edits: LayoutEdits, objectId: string, position: ObjectPosition, around: Surroundings = {},
  { restore = false }: { restore?: boolean } = {},
): FloorCheck | null {
  const refuse = (problem: SpotProblem, tiles: ScreenPoint[] = []): FloorCheck => ({ problem, tiles });
  const assembly = findAssembly(objectId);
  const outline = outlineOf(objectId, position.rotation);
  if (!assembly || !outline || !assembly.rotations.includes(position.rotation) ||
      edits.deletedObjectIds.includes(objectId)) return refuse('unknown');
  if (assembly.placement === 'surface') return checkTableSpot(edits, objectId, position, around);
  if (assembly.placement === 'mounted') return checkMountedSpot(edits, objectId, position, outline, around);
  if (assembly.placement === 'structure') return checkStructureSpot(edits, objectId, position, outline, around);
  if (position.host_key !== null) return refuse('unknown');

  return checkFloorStandingSpot(edits, objectId, position, outline, around, restore);
}

function checkFloorStandingSpot(
  edits: LayoutEdits, objectId: string, position: ObjectPosition, outline: Outline, around: Surroundings,
  restore = false,
): FloorCheck | null {
  const refuse = (problem: SpotProblem, tiles: ScreenPoint[] = []): FloorCheck => ({ problem, tiles });
  const level = arrangeLevel(NO_EDITS).levels.find(({ id }) => id === position.level_id)?.elevationSteps;
  const tiles = outline.tiles.map(({ x, y }) => ({ x: position.pos_x + x, y: position.pos_y + y }));
  if (level === undefined) return refuse('outside', tiles);
  const { solid } = outline;
  const room = solid ? roomWithout(edits, objectId) : bareRoom(edits);
  // The default map was drawn by hand, with a pot on a landing and flower beds outside. What
  // stood in nobody's way at first can always go back, unless something has come there since.
  const checked = isHome(objectId, position) ? tilesFreeAtHome(objectId, tiles, level, solid, room) : tiles;
  const spot = checkFloor(room, checked, { solid: solid && !restore, level });
  if (spot || !solid) return spot;
  const { obstacles = [] } = around;
  const taken = tiles.filter((tile) => obstacles.some(({ x, y, width, depth, floor }) =>
    Math.abs(floor - level) <= LEVEL_TOLERANCE &&
    tile.x >= x && tile.x < x + width && tile.y >= y && tile.y < y + depth));
  if (taken.length > 0) return refuse('occupied', taken);
  if (restore) return null;
  // What holds up the loft has to reach it.
  if (findAssembly(objectId)?.placement === 'floor' && !isHome(objectId, position)) {
    const low = tilesWithoutHeadroom(tiles, level, outline.height);
    if (low.length > 0) return refuse('headroom', low);
  }
  let before = room;
  for (const item of obstacles) if (item.solid) before = withBlocked(before, tilesIn(item), item.floor);
  return wouldCutOff(before, tiles, level) ? refuse('cutoff', tiles) : null;
}

function hitObstacles(
  tiles: readonly ScreenPoint[], obstacles: readonly Obstacle[], elevation: number,
): ScreenPoint[] {
  return tiles.filter((tile) => obstacles.some(({ x, y, width, depth, floor }) =>
    Math.abs(floor - elevation) <= LEVEL_TOLERANCE &&
    tile.x >= x && tile.x < x + width && tile.y >= y && tile.y < y + depth));
}

function withSolidObstacles(grid: WalkGrid, obstacles: readonly Obstacle[]): WalkGrid {
  let result = grid;
  for (const item of obstacles) if (item.solid) result = withBlocked(result, tilesIn(item), item.floor);
  return result;
}

function objectTiles(edits: LayoutEdits, levelId: string, layer: 'solid' | 'rug'): Set<string> {
  const level = arrangeLevel(edits);
  const taken = new Set<string>();
  for (const obj of [...level.segments, ...level.props]) {
    if (obj.levelId !== levelId || (layer === 'solid' ? !obj.solid : obj.layer !== 'floor_decal')) continue;
    const rect = takenBy(obj);
    if (!rect) continue;
    for (const pt of tilesIn(rect)) taken.add(cellId(pt.x, pt.y));
  }
  return taken;
}

function otherStairTiles(edits: LayoutEdits, ownFlight: string): Set<string> {
  const taken = new Set<string>();
  for (const link of arrangeLevel(edits).stairs) {
    if (link.id === ownFlight) continue;
    for (const { tileX, tileY } of link.tiles) taken.add(cellId(tileX, tileY));
  }
  return taken;
}

function checkStructureSpot(
  edits: LayoutEdits, objectId: string, position: ObjectPosition, outline: Outline, around: Surroundings,
): FloorCheck | null {
  const refuse = (problem: SpotProblem, tiles: ScreenPoint[] = []): FloorCheck => ({ problem, tiles });
  const kind = structureKindOf(objectId);
  if (kind === 'column') {
    const tiles = outline.tiles.map(({ x, y }) => ({ x: position.pos_x + x, y: position.pos_y + y }));
    if (position.host_key !== null || position.level_id !== 'ground') return refuse('unknown', tiles);
    const outsideLoft = tiles.filter(({ x, y }) => !isUnderLoft(x, y));
    if (outsideLoft.length > 0) return refuse('unknown', outsideLoft);
    return checkFloorStandingSpot(edits, objectId, position, outline, around);
  }

  const { obstacles = [] } = around;
  const loungeCells = resolvedLoungeCells(edits.platforms);
  const main = kind === 'main_staircase';
  const placement = main ? mainStairPlacement(position)
    : kind === 'lounge_steps' ? loungeStepsPlacement(loungeCells, position) : null;
  if (!placement) return refuse('unknown');

  const wrong = checkFlightClearance(edits, placement, main, around);
  if (wrong) return wrong;

  const nextEdits: LayoutEdits = {
    ...edits,
    objects: [
      ...edits.objects.filter(({ object_id }) => object_id !== objectId),
      { object_id: objectId, revision: 0, state: 'placed', ...position },
    ],
  };
  const before = withSolidObstacles(resolveWalkGrid(around.previous ?? edits), obstacles);
  const after = withSolidObstacles(resolveWalkGrid(nextEdits), obstacles);
  return !reachesEveryLevel(after) || cutsOff(before, after)
    ? refuse('cutoff', [...placement.bodyTiles]) : null;
}

function checkFlightClearance(
  edits: LayoutEdits, placement: MainStairPlacement | LoungeStepsPlacement, main: boolean, around: Surroundings,
): FloorCheck | null {
  const refuse = (problem: SpotProblem, tiles: ScreenPoint[]): FloorCheck => ({ problem, tiles });
  const loungeCells = resolvedLoungeCells(edits.platforms);
  const { obstacles = [] } = around;
  // Inspect the objects directly. A slope makes its grid tile walkable even over a solid.
  const groundSolids = objectTiles(edits, 'ground', 'solid');
  const foreign = otherStairTiles(edits, main ? 'stairs_ground_mezzanine' : 'stairs_ground_lounge');
  const ground = [...placement.bodyTiles, ...placement.footLandingTiles];
  const onStairs = ground.filter(({ x, y }) => foreign.has(cellId(x, y)));
  if (onStairs.length) return refuse('stairs', onStairs);
  const uneven = ground.filter(({ x, y }) => loungeCells.has(cellId(x, y)));
  if (uneven.length) return refuse('uneven', uneven);
  const blocked = ground.filter(({ x, y }) => groundSolids.has(cellId(x, y)));
  if (blocked.length) return refuse('blocked', blocked);
  const rugs = objectTiles(edits, 'ground', 'rug');
  const taken = [
    ...hitObstacles(ground, obstacles, 0),
    ...hitObstacles(placement.bodyTiles, around.rugs ?? [], 0),
    ...placement.bodyTiles.filter(({ x, y }) => rugs.has(cellId(x, y))),
  ];
  if (taken.length) return refuse('occupied', taken);

  const heads = placement.headLandingTiles;
  const solids = objectTiles(edits, main ? 'mezzanine' : 'lounge', 'solid');
  const occupied = hitObstacles(heads, obstacles, main ? MEZZANINE_ELEVATION : LOUNGE_ELEVATION);
  const closed = heads.filter(pt => solids.has(cellId(pt.x, pt.y)) || occupied.includes(pt));
  // The authored lounge has furnishings along part of its wide landing.
  if (closed.length && (main || closed.length * 2 >= heads.length)) {
    return refuse(occupied.length ? 'occupied' : 'blocked', closed);
  }

  return null;
}

/**
 * Validates a reshaped lounge platform (`afterEdits`) against all standing objects,
 * furniture, stairs, lounge steps, and walkability so no object floats and no actor is stranded.
 */
export function checkPlatformLayout(
  beforeEdits: LayoutEdits,
  afterEdits: LayoutEdits,
  around: Surroundings = {},
  furnitureFootprints: readonly { levelId: string; tiles: readonly ScreenPoint[] }[] = [],
): FloorCheck | null {
  const wrong = checkStructure(afterEdits, around, furnitureFootprints);
  if (wrong) return wrong;
  // The walk grid must stay connected and reach every level without stranding any area.
  const { obstacles = [] } = around;
  const before = withSolidObstacles(resolveWalkGrid(beforeEdits), obstacles);
  const after = withSolidObstacles(resolveWalkGrid(afterEdits), obstacles);
  return reachesEveryLevel(after) && !cutsOff(before, after) ? null : { problem: 'cutoff', tiles: [] };
}

/** Whether every floor of the map can still be reached on foot. */
export const reachesEveryLevel = (grid: WalkGrid) => allLevelsReachable(grid, ALL_LEVEL_ELEVATIONS);

/**
 * Whether the platform and both flights hold together as they are: nothing floats above
 * the platform or sinks into it, and each flight has a clear foot and head. Looks at a
 * single layout, so it can also judge one that is already stored.
 */
export function checkStructure(
  afterEdits: LayoutEdits,
  around: Surroundings = {},
  furnitureFootprints: readonly { levelId: string; tiles: readonly ScreenPoint[] }[] = [],
): FloorCheck | null {
  const refuse = (problem: SpotProblem, tiles: ScreenPoint[] = []): FloorCheck => ({ problem, tiles });
  const loungeCells = resolvedLoungeCells(afterEdits.platforms);
  if (!isLoungeConnected(loungeCells)) return refuse('cutoff');

  const resolved = arrangeLevel(afterEdits);
  const objectsById = new Map([...resolved.segments, ...resolved.props].map((item) => [item.id, item]));

  // No authored floor/column/bar_frame/post object may float over lowered floor or sink into raised platform.
  for (const assembly of SUNLIT_LAYOUT.assemblies) {
    if (assembly.placement === 'shell' || assembly.placement === 'edge' || assembly.placement === 'surface') continue;
    const structureKind = structureKindOf(assembly.id);
    if (structureKind === 'main_staircase' || structureKind === 'lounge_steps' || structureKind === 'lounge_platform') continue;
    const parts = assembly.members.flatMap((id) => objectsById.get(id) ?? []);
    if (parts.length === 0) continue;
    const levelId = parts[0]!.levelId;
    if (levelId !== 'lounge' && levelId !== 'ground') continue;

    // Wall-mounted posts touching the floor on the lounge left wall (`x = 1`) cannot float when x = 1 lowers.
    if (assembly.placement === 'mounted') {
      if (assembly.id === 'bar_frame') {
        const solidParts = parts.filter((part) => part.solid);
        const bad = solidParts
          .flatMap((part) => tilesIn(takenBy(part) ?? tileBlock([{ tileX: part.tileX, tileY: part.tileY, ...part.footprint }])))
          .filter(({ x, y }) => loungeCells.has(cellId(x, y)));
        if (bad.length > 0) return refuse('occupied', bad);
      } else if (levelId === 'lounge' && parts[0]!.zOffset === 0) {
        const bad: ScreenPoint[] = [];
        for (const part of parts) {
          const rect = tileBlock([{ tileX: part.tileX, tileY: part.tileY, ...part.footprint }]);
          for (const pt of tilesIn(rect)) {
            if (!loungeCells.has(cellId(pt.x, pt.y))) bad.push(pt);
          }
        }
        if (bad.length > 0) return refuse('occupied', bad);
      }
      continue;
    }

    const solidParts = parts.filter((part) => part.solid);
    const checked = solidParts.length > 0 ? solidParts : parts;
    const footprintTiles = checked.flatMap((part) =>
      tilesIn(takenBy(part) ?? tileBlock([{ tileX: part.tileX, tileY: part.tileY, ...part.footprint }])));
    const bad = footprintTiles.filter(({ x, y }) =>
      levelId === 'lounge' ? !loungeCells.has(cellId(x, y)) : loungeCells.has(cellId(x, y)));
    if (bad.length > 0) return refuse('occupied', bad);
  }

  // No placed catalog furniture (including rugs) may float or sink.
  for (const item of furnitureFootprints) {
    if (item.levelId !== 'lounge' && item.levelId !== 'ground') continue;
    const bad = item.tiles.filter(({ x, y }) =>
      item.levelId === 'lounge' ? !loungeCells.has(cellId(x, y)) : loungeCells.has(cellId(x, y)));
    if (bad.length > 0) return refuse('occupied', bad);
  }

  // Both routes (main staircase and lounge steps) must remain valid on the reshaped platform.
  for (const [id, home] of [['main_staircase', MAIN_STAIR_HOME], ['lounge_steps', LOUNGE_STEPS_HOME]] as const) {
    const row = afterEdits.objects.find(item => item.object_id === id);
    if (row?.state === 'stored' || afterEdits.deletedObjectIds.includes(id)) return refuse('cutoff');
    const position = row?.state === 'placed' ? row : home;
    const main = id === 'main_staircase';
    const placement = main ? mainStairPlacement(position) : loungeStepsPlacement(loungeCells, position);
    if (!placement) return refuse('unknown');
    const wrong = checkFlightClearance(afterEdits, placement, main, around);
    if (wrong) return wrong;
  }
  return null;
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

function tilesFreeAtHome(
  objectId: string, tiles: ScreenPoint[], level: number, solid: boolean, current: WalkGrid,
): ScreenPoint[] {
  const original = roomWithout(NO_EDITS, objectId);
  return tiles.filter(tile => {
    const exception = checkFloor(original, [tile], { solid, level })?.problem;
    if (!exception || checkFloor(current, [tile], { solid, level })?.problem !== exception) return true;
    const before = tileAt(original, tile.x, tile.y, level);
    const after = tileAt(current, tile.x, tile.y, level);
    if (before?.elevation !== after?.elevation || after?.stairSlope) return true;
    // A landing exemption belongs to the same end of the same flight.
    return exception === 'landing' && landingEdges(original, before!) !== landingEdges(current, after!);
  });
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
export function checkObject(
  edits: LayoutEdits, objectId: string, around: Surroundings = {}, options?: { restore?: boolean },
): FloorCheck | null {
  const edit = edits.objects.find(({ object_id }) => object_id === objectId);
  if (edit?.state === 'stored') return null;
  if (edit?.state === 'placed') return checkObjectSpot(edits, objectId, edit, around, options);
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
