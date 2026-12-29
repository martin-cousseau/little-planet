import { footprintToAABB, tileToWorldCenter, velocityToDirection8, worldToTile, type WorldPoint } from './isoMath';
import { MinHeap } from './minHeap';
import type { FurniturePlacement, StairSlope, WalkTile } from './types';

export { ISO_VERTICAL_SPEED_MULTIPLIER } from './isoMath';
export const PLAYER_WALK_SPEED_PX_PER_SEC = 208;
export const PLAYER_WALK_SPEED_TILES_PER_SEC = 6.5;
/** A walk cycle steps through the sprite columns 0 -> 1 -> 0 -> 2. */
export const WALK_CYCLE_FRAMES = 4;
/** Ground covered by one walk frame, so that a full cycle spans 2.6 tiles at any speed. */
export const WALK_STRIDE_TILES_PER_FRAME = 0.65;
/** Cadence for a walk whose distance is not tracked. */
export const WALK_ANIM_FPS = 6.25;
/** A longer step between two frames is a teleport and not a stride. */
export const MAX_STRIDE_STEP_TILES = 2;
export const STRIDE_LIFT_PX = 2;
/** How fast the body sinks back to the ground after a stop, per second. */
const STRIDE_SETTLE_RATE = 18;
/** In sprite pixels. Less than this cannot be seen. */
const STRIDE_SETTLED_PX = 0.05;
export const BREATH_CYCLE_SEC = 3.4;
export const BLINK_INTERVAL_SEC = 4.3;
export const BLINK_DURATION_SEC = 0.13;
// Above the 0.28 m lounge platform and its 0.14 m entrance steps (0.686 elevation steps).
export const MAX_STEP_HEIGHT = 0.75;

export interface WalkGrid {
  width: number;
  height: number;
  /** The highest floor of every column. */
  tiles: WalkTile[][];
  /** The floor below a mezzanine, sparse. Reached by passing a `z` closer to it than to `tiles`. */
  under?: (WalkTile | undefined)[][];
  /** The highest curb anybody climbs without stairs. MAX_STEP_HEIGHT unless the room has real stairs. */
  maxStep?: number;
}

/** The floor of a column that is closest to elevation z, or the highest one. */
export function tileAt(grid: WalkGrid, tx: number, ty: number, z?: number): WalkTile | undefined {
  const top = grid.tiles[ty]?.[tx];
  const under = grid.under?.[ty]?.[tx];
  if (!under || !top || z === undefined || !Number.isFinite(z)) return top;
  return Math.abs(under.elevation - z) < Math.abs(top.elevation - z) ? under : top;
}

export function buildWalkGrid(
  width: number, height: number, floorHeightmap: readonly (readonly number[])[],
  furniture: readonly FurniturePlacement[] = [], stairs: readonly StairSlope[] = [],
): WalkGrid {
  const tiles = Array.from({ length: height }, (_, y) =>
    Array.from({ length: width }, (_, x): WalkTile => {
      const elevation = floorHeightmap[y]?.[x] ?? 0;
      return { x, y, elevation, walkable: Number.isFinite(elevation) };
    }));
  for (const slope of stairs) {
    const tile = tiles[slope.tileY]?.[slope.tileX];
    if (tile) tile.stairSlope = slope;
  }
  for (const item of furniture) {
    const box = footprintToAABB(item.x, item.y, item.z, item, item.rotation);
    for (let y = Math.max(0, Math.floor(box.yMin)); y < Math.min(height, box.yMax); y++) {
      for (let x = Math.max(0, Math.floor(box.xMin)); x < Math.min(width, box.xMax); x++) {
        const tile = tiles[y]![x]!;
        if (!item.walkable && item.layer !== 'floor_decal' && item.layer !== 'overlay') tile.walkable = false;
        if (item.stackableSurfaceZ !== undefined) {
          tile.surfaceZ = Math.max(tile.surfaceZ ?? -Infinity, item.stackableSurfaceZ);
        }
      }
    }
  }
  return { width, height, tiles };
}

/** Pass the actor's current z in a room where one floor lies above another. */
export function getElevationAt(grid: WalkGrid, x: number, y: number, z?: number): number {
  const tile = tileAt(grid, Math.floor(x), Math.floor(y), z);
  const slope = tile?.stairSlope;
  if (!slope) return tile?.elevation ?? 0;
  const t = slope.axis === 'x' ? x - slope.tileX : y - slope.tileY;
  return slope.zStart + (slope.zEnd - slope.zStart) * t;
}

export function isWalkable(grid: WalkGrid, tx: number, ty: number, z?: number): boolean {
  return tileAt(grid, tx, ty, z)?.walkable ?? false;
}

/** Compare the heights at the shared edge. Stairs have closed sides. */
function connected(a: WalkTile | undefined, b: WalkTile | undefined, maxStep = MAX_STEP_HEIGHT): boolean {
  if (!a?.walkable || !b?.walkable) return false;
  const axis = a.x === b.x ? 'y' : 'x';
  const up = a[axis] < b[axis];
  const start = a.stairSlope;
  const end = b.stairSlope;
  if ((start && start.axis !== axis) || (end && end.axis !== axis)) return false;
  const from = start ? (up ? start.zEnd : start.zStart) : a.elevation;
  const to = end ? (up ? end.zStart : end.zEnd) : b.elevation;
  return Math.abs(from - to) <= maxStep;
}

/** The floor of the neighboring column that one step leads to. */
function stepTo(grid: WalkGrid, from: WalkTile | undefined, tx: number, ty: number): WalkTile | undefined {
  const top = grid.tiles[ty]?.[tx];
  if (connected(from, top, grid.maxStep)) return top;
  const under = grid.under?.[ty]?.[tx];
  return connected(from, under, grid.maxStep) ? under : undefined;
}

/** Where a step from a tile to one of its eight neighbors ends, if it can be made. */
function neighborOf(grid: WalkGrid, a: WalkTile | undefined, tx: number, ty: number): WalkTile | undefined {
  if (!a || Math.max(Math.abs(a.x - tx), Math.abs(a.y - ty)) !== 1) return undefined;
  if (a.x === tx || a.y === ty) return stepTo(grid, a, tx, ty);
  const b = stepTo(grid, stepTo(grid, a, tx, a.y), tx, ty);
  // Both ways around the corner have to lead to the same floor.
  return b && b === stepTo(grid, stepTo(grid, a, a.x, ty), tx, ty)
    && Math.abs(a.elevation - b.elevation) <= MAX_STEP_HEIGHT ? b : undefined;
}

export function canMoveBetween(
  grid: WalkGrid, x: number, y: number, tx: number, ty: number, z?: number,
): boolean {
  return neighborOf(grid, tileAt(grid, x, y, z), tx, ty) !== undefined;
}

type TilePoint = Pick<WorldPoint, 'x' | 'y'>;
type FloorPoint = TilePoint & { z?: number };

function octile(x: number, y: number) {
  return Math.max(x, y) + (Math.SQRT2 - 1) * Math.min(x, y);
}

interface SearchNode extends TilePoint {
  tile: WalkTile;
  cost: number;
  estimate: number;
  distance: number;
  parent?: SearchNode;
}

/**
 * Returns tile-center waypoints excluding the start. Empty means no movement.
 * Where one floor lies above another, the `z` of start and goal says which one is meant.
 */
export function findPath(
  grid: WalkGrid, start: FloorPoint, goal: FloorPoint,
  { maxIterations = grid.width * grid.height * (grid.under ? 2 : 1), allowNearestReachable = false } = {},
): WorldPoint[] {
  const from = worldToTile(start);
  const to = worldToTile(goal);
  const origin = tileAt(grid, from.x, from.y, start.z);
  const target = tileAt(grid, to.x, to.y, goal.z);
  if (!origin?.walkable || (!allowNearestReachable && !target?.walkable)) return [];
  const frontier = new MinHeap<SearchNode>((a, b) =>
    a.estimate - b.estimate || a.distance - b.distance || a.y - b.y || a.x - b.x);
  const floorSize = grid.width * grid.height;
  const best = new Float64Array(floorSize * (grid.under ? 2 : 1)).fill(Infinity);
  const indexOf = (tile: WalkTile) =>
    tile.y * grid.width + tile.x + (grid.tiles[tile.y]![tile.x] === tile ? 0 : floorSize);
  // Right above or below the goal is still a flight of stairs away.
  const wrongFloor = (tile: WalkTile) => (target && tile.x === to.x && tile.y === to.y && tile !== target ? 1 : 0);
  function enqueue(tile: WalkTile, cost: number, parent?: SearchNode) {
    const { x, y } = tile;
    const index = indexOf(tile);
    if (cost >= best[index]!) return;
    best[index] = cost;
    const distance = octile(Math.abs(x - to.x), Math.abs(y - to.y)) + wrongFloor(tile);
    frontier.push({ x, y, tile, cost, distance, estimate: cost + distance, parent });
  }
  enqueue(origin, 0);
  let nearest: SearchNode | undefined;
  let iterations = 0;
  while (iterations < maxIterations) {
    const node = frontier.pop();
    if (!node) break;
    if (node.cost !== best[indexOf(node.tile)]) continue;
    iterations++;
    if (!nearest || node.distance < nearest.distance ||
        (node.distance === nearest.distance && node.cost < nearest.cost)) nearest = node;
    if (!node.distance) break;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const next = neighborOf(grid, node.tile, node.x + dx, node.y + dy);
        if (next) enqueue(next, node.cost + (dx && dy ? Math.SQRT2 : 1), node);
      }
    }
  }
  if (!nearest || (nearest.distance && !allowNearestReachable)) return [];
  const path: WorldPoint[] = [];
  for (let node: SearchNode = nearest; node.parent; node = node.parent) {
    const center = tileToWorldCenter(node.x, node.y);
    center.z = getElevationAt(grid, center.x, center.y, node.tile.elevation);
    path.push(center);
  }
  return path.reverse();
}

/** Spend a frame's entire movement budget, including across waypoint boundaries. */
export function stepPathFollower(
  currentPos: WorldPoint, path: readonly WorldPoint[], dtSeconds: number, grid: WalkGrid,
  speedTilesPerSec = PLAYER_WALK_SPEED_TILES_PER_SEC,
) {
  let { x, y, z } = currentPos;
  let budget = Math.max(0, dtSeconds) * Math.max(0, speedTilesPerSec);
  let index = 0;
  let vx = 0;
  let vy = 0;
  for (const goal of path) {
    const dx = goal.x - x;
    const dy = goal.y - y;
    const distance = Math.hypot(dx, dy);
    if (distance > 1e-8) {
      if (budget <= 0) break;
      vx = dx / distance * speedTilesPerSec;
      vy = dy / distance * speedTilesPerSec;
      if (distance > budget + 1e-8) {
        x += dx * budget / distance;
        y += dy * budget / distance;
        break;
      }
      budget -= distance;
    }
    x = goal.x;
    y = goal.y;
    z = goal.z;
    index++;
  }
  const arrived = index === path.length;
  return {
    position: { x, y, z: getElevationAt(grid, x, y, z) },
    velocity: arrived ? { vx: 0, vy: 0 } : { vx, vy },
    facing: velocityToDirection8(vx, vy), remainingPath: path.slice(index), arrived,
  };
}

/** Slide a square footprint along walls. Sweep the leading edge in short steps
 * so even a long frame cannot skip a solid tile or a stair entrance. */
export function slideMove(
  currentPos: WorldPoint, vx: number, vy: number, dtSeconds: number, grid: WalkGrid, radius = 0.2,
) {
  const position = { ...currentPos };
  const dt = Math.max(0, dtSeconds);
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(vx), Math.abs(vy)) * dt * 4));
  const r = Math.max(0, Math.min(0.499, radius));
  function advance(axis: 'x' | 'y', delta: number) {
    if (!delta) return false;
    const cross = axis === 'x' ? position.y : position.x;
    const sign = Math.sign(delta);
    const target = position[axis] + delta;
    const edge = Math.floor(target + sign * r);
    const center = Math.floor(position[axis]);
    if (edge !== center) {
      for (let i = Math.floor(cross - r); i <= Math.floor(cross + r); i++) {
        const valid = axis === 'x'
          ? canMoveBetween(grid, center, i, edge, i, position.z)
          : canMoveBetween(grid, i, center, i, edge, position.z);
        if (!valid) {
          const limit = sign > 0 ? center + 1 - r - 1e-8 : center + r + 1e-8;
          if ((limit - position[axis]) * sign > 0) position[axis] = limit;
          return true;
        }
      }
    }
    position[axis] = target;
    return false;
  }
  let blockedX = false;
  let blockedY = false;
  for (let i = 0; i < steps; i++) {
    blockedX = advance('x', vx * dt / steps) || blockedX;
    blockedY = advance('y', vy * dt / steps) || blockedY;
    position.z = getElevationAt(grid, position.x, position.y, position.z);
  }
  return { position, blockedX, blockedY };
}

/** One smooth rise and fall of the body for every walk cycle. */
function strideLift(walkFrames: number): number {
  return STRIDE_LIFT_PX * Math.abs(Math.sin(walkFrames * Math.PI / WALK_CYCLE_FRAMES));
}

/** How far an actor is into its walk, measured on the ground and not by the clock. */
export interface WalkCycle extends TilePoint {
  /** Ground covered since the actor last stood still. */
  distanceTiles: number;
  /** How high the stride holds the body. Sinks to 0 after a stop. */
  strideLiftPx: number;
}

/** Call once per rendered frame with the actor's current position. */
export function advanceWalkCycle(
  previous: WalkCycle | undefined, { x, y }: TilePoint, isMoving: boolean, dtSeconds: number,
): WalkCycle {
  if (!previous) return { x, y, distanceTiles: 0, strideLiftPx: 0 };
  if (!isMoving) {
    const lift = previous.strideLiftPx * Math.exp(-STRIDE_SETTLE_RATE * Math.max(0, dtSeconds));
    return { x, y, distanceTiles: 0, strideLiftPx: lift < STRIDE_SETTLED_PX ? 0 : lift };
  }
  const step = Math.hypot(x - previous.x, y - previous.y);
  const distanceTiles = previous.distanceTiles + (step > MAX_STRIDE_STEP_TILES ? 0 : step);
  return { x, y, distanceTiles, strideLiftPx: strideLift(distanceTiles / WALK_STRIDE_TILES_PER_FRAME) };
}

/** Without a walk cycle, the feet of a moving actor follow the clock at WALK_ANIM_FPS. */
export function sampleLivingMotion(
  timeSec: number, phaseOffset: number, isMoving: boolean, walkCycle?: WalkCycle,
) {
  const t = timeSec + phaseOffset;
  const blinkTime = ((t % BLINK_INTERVAL_SEC) + BLINK_INTERVAL_SEC) % BLINK_INTERVAL_SEC;
  const walkFrames = walkCycle ? walkCycle.distanceTiles / WALK_STRIDE_TILES_PER_FRAME : t * WALK_ANIM_FPS;
  const frame = Math.floor(walkFrames) % WALK_CYCLE_FRAMES;
  return {
    walkFrameIndex: isMoving ? (frame + WALK_CYCLE_FRAMES) % WALK_CYCLE_FRAMES : 0,
    strideLiftPx: walkCycle?.strideLiftPx ?? (isMoving ? strideLift(walkFrames) : 0),
    breathOffsetPx: Math.round(Math.sin(t * Math.PI * 2 / BREATH_CYCLE_SEC)),
    isBlinking: blinkTime >= BLINK_INTERVAL_SEC - BLINK_DURATION_SEC,
  };
}
