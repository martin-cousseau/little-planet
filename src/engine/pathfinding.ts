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
/** Half the width of the square that an actor takes up on the floor. */
const BODY_RADIUS = 0.2;
/** How far from the low end of a flight a route goes through its side. */
const SIDE_ENTRY_INSET = 0.05;
/** How far past the open part of a flight's side one may be heading and still be led onto it. */
const SIDE_ENTRY_REACH = 1;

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
  return tile ? heightOn(tile, x, y) : 0;
}

/** The height of a tile's own floor at a point on it or on its border. */
function heightOn({ stairSlope: slope, elevation }: WalkTile, x: number, y: number): number {
  if (!slope) return elevation;
  const t = slope.axis === 'x' ? x - slope.tileX : y - slope.tileY;
  return slope.zStart + (slope.zEnd - slope.zStart) * t;
}

export function isWalkable(grid: WalkGrid, tx: number, ty: number, z?: number): boolean {
  return tileAt(grid, tx, ty, z)?.walkable ?? false;
}

/** How far b lies above a, at a point of the edge that they share. */
function rise(a: WalkTile, b: WalkTile, along: number): number {
  const [x, y] = a.x === b.x ? [along, Math.max(a.y, b.y)] : [Math.max(a.x, b.x), along];
  return heightOn(b, x, y) - heightOn(a, x, y);
}

/**
 * Whether the shared edge can be crossed all the way from `lo` to `hi`. Only the heights
 * on both sides decide. They are linear, so the ends of the stretch speak for the rest:
 * the lanes of a flight always meet, and its side is open as far up as one can step.
 * A lone ramp, which is not part of a flight, has closed sides.
 */
function connected(
  a: WalkTile | undefined, b: WalkTile | undefined, lo: number, hi: number, maxStep = MAX_STEP_HEIGHT,
): boolean {
  if (!a?.walkable || !b?.walkable) return false;
  const axis = a.x === b.x ? 'y' : 'x';
  if ([a.stairSlope, b.stairSlope].some(slope => slope && !slope.flight && slope.axis !== axis)) return false;
  return Math.max(Math.abs(rise(a, b, lo)), Math.abs(rise(a, b, hi))) <= maxStep + 1e-9;
}

/** The floor of the neighboring column that one step leads to, over a stretch of the shared edge. */
function stepTo(
  grid: WalkGrid, from: WalkTile | undefined, tx: number, ty: number, lo: number, hi = lo,
): WalkTile | undefined {
  const top = grid.tiles[ty]?.[tx];
  if (connected(from, top, lo, hi, grid.maxStep)) return top;
  const under = grid.under?.[ty]?.[tx];
  return connected(from, under, lo, hi, grid.maxStep) ? under : undefined;
}

/**
 * Whether a body can go from one column or row of tiles into the next, with its middle at
 * `cross` on the other axis. Returns the first line of tiles that is in the way.
 */
function blockedLine(
  grid: WalkGrid, axis: 'x' | 'y', from: number, to: number, cross: number, r: number, z: number,
): number | undefined {
  for (let i = Math.floor(cross - r); i <= Math.floor(cross + r); i++) {
    const lo = Math.max(i, cross - r);
    const hi = Math.min(i + 1, cross + r);
    const next = axis === 'x'
      ? stepTo(grid, tileAt(grid, from, i, z), to, i, lo, hi)
      : stepTo(grid, tileAt(grid, i, from, z), i, to, lo, hi);
    if (!next) return i;
  }
  return undefined;
}

/** The floor of the neighboring column that one straight step leads to, if it can be made. */
export function stepBetween(grid: WalkGrid, from: WalkTile | undefined, tx: number, ty: number): WalkTile | undefined {
  if (!from) return undefined;
  const middle = (from.x === tx ? tx : ty) + 0.5;
  return stepTo(grid, from, tx, ty, middle - BODY_RADIUS, middle + BODY_RADIUS);
}

/** Where a straight step between the middles of two neighboring tiles ends, if it can be made. */
function neighborOf(grid: WalkGrid, a: WalkTile | undefined, tx: number, ty: number): WalkTile | undefined {
  if (!a || Math.max(Math.abs(a.x - tx), Math.abs(a.y - ty)) !== 1) return undefined;
  if (a.x === tx || a.y === ty) return stepBetween(grid, a, tx, ty);
  // Right over the corner, where the body touches the end of all four edges.
  const x = Math.max(a.x, tx);
  const y = Math.max(a.y, ty);
  const beside = (tile: number, corner: number) => corner + (tile < corner ? -BODY_RADIUS : BODY_RADIUS);
  const b = stepTo(grid, stepTo(grid, a, tx, a.y, y, beside(a.y, y)), tx, ty, x, beside(tx, x));
  // Both ways around the corner have to lead to the same floor.
  return b && b === stepTo(grid, stepTo(grid, a, a.x, ty, x, beside(a.x, x)), tx, ty, y, beside(ty, y))
    && Math.abs(heightOn(a, x, y) - heightOn(b, x, y)) <= MAX_STEP_HEIGHT ? b : undefined;
}

/** Whether one can walk straight from the middle of a tile to that of one of its eight neighbors. */
export function canMoveBetween(
  grid: WalkGrid, x: number, y: number, tx: number, ty: number, z?: number,
): boolean {
  return neighborOf(grid, tileAt(grid, x, y, z), tx, ty) !== undefined;
}

/** Whether a path from `findPath` can still be walked to its end, after the room has changed. */
export function isPathOpen(grid: WalkGrid, from: WorldPoint, path: readonly WorldPoint[]): boolean {
  let [x, y, z] = [Math.floor(from.x), Math.floor(from.y), from.z];
  return path.every((next) => {
    const [tx, ty] = [Math.floor(next.x), Math.floor(next.y)];
    const open = x === tx && y === ty ? isWalkable(grid, tx, ty, next.z) : canMoveBetween(grid, x, y, tx, ty, z);
    [x, y, z] = [tx, ty, next.z];
    return open;
  });
}

type TilePoint = Pick<WorldPoint, 'x' | 'y'>;
type FloorPoint = TilePoint & { z?: number };

const distanceToCenter = (point: TilePoint, tile: TilePoint) =>
  Math.hypot(point.x - tile.x - 0.5, point.y - tile.y - 0.5);

function octile(x: number, y: number) {
  return Math.max(x, y) + (Math.SQRT2 - 1) * Math.min(x, y);
}

/**
 * The way onto or off the side of a flight that is too high in the middle of the tile:
 * next to its low end, where the step is the smallest, if the whole body fits through.
 */
function sideEntry(grid: WalkGrid, a: WalkTile, tx: number, ty: number): { tile: WalkTile; via: TilePoint } | undefined {
  const axis = a.x === tx ? 'y' : 'x';
  const start = axis === 'x' ? ty : tx;
  for (const b of [grid.tiles[ty]?.[tx], grid.under?.[ty]?.[tx]]) {
    if (!b || !(a.stairSlope ?? b.stairSlope)) continue;
    const lowEnd = Math.abs(rise(a, b, start)) < Math.abs(rise(a, b, start + 1));
    const cross = start + (lowEnd ? SIDE_ENTRY_INSET : 1 - SIDE_ENTRY_INSET);
    if (stepTo(grid, a, tx, ty, cross) !== b) continue;
    if (blockedLine(grid, axis, a[axis], b[axis], cross, BODY_RADIUS, a.elevation) !== undefined) continue;
    const edge = Math.max(a[axis], b[axis]);
    return { tile: b, via: axis === 'x' ? { x: edge, y: cross } : { x: cross, y: edge } };
  }
  return undefined;
}

/** Whether a straight line from a point on a tile to one on a neighbor only crosses open edges. */
function isStraightWay(grid: WalkGrid, tile: WalkTile, from: TilePoint, to: TilePoint, goal: WalkTile): boolean {
  const crossings = (['x', 'y'] as const).filter(axis => tile[axis] !== goal[axis]).map((axis) => {
    const edge = Math.max(tile[axis], goal[axis]);
    return { axis, t: (edge - from[axis]) / (to[axis] - from[axis]) };
  }).sort((a, b) => a.t - b.t);
  let at: WalkTile | undefined = tile;
  for (const { axis, t } of crossings) {
    if (!at) return false;
    at = axis === 'x'
      ? stepTo(grid, at, goal.x, at.y, from.y + (to.y - from.y) * t)
      : stepTo(grid, at, at.x, goal.y, from.x + (to.x - from.x) * t);
  }
  return at === goal;
}

interface SearchNode extends TilePoint {
  tile: WalkTile;
  cost: number;
  estimate: number;
  distance: number;
  parent?: SearchNode;
  /** Where the way from the parent leads through the side of a flight. */
  via?: TilePoint;
}

/**
 * Returns tile-center waypoints excluding the start. Empty means no movement.
 * Between two of them there is another one where the side of a flight can only be crossed there.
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
  function enqueue(tile: WalkTile, cost: number, parent?: SearchNode, via?: TilePoint) {
    const { x, y } = tile;
    const index = indexOf(tile);
    if (cost >= best[index]!) return;
    best[index] = cost;
    const distance = octile(Math.abs(x - to.x), Math.abs(y - to.y)) + wrongFloor(tile);
    frontier.push({ x, y, tile, cost, distance, estimate: cost + distance, parent, via });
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
        if (next) {
          enqueue(next, node.cost + (dx && dy ? Math.SQRT2 : 1), node);
        } else if (!dx !== !dy) {
          const entry = sideEntry(grid, node.tile, node.x + dx, node.y + dy);
          // The middles of both tiles are equally far from the crossing.
          if (entry) enqueue(entry.tile, node.cost + 2 * distanceToCenter(entry.via, node), node, entry.via);
        }
      }
    }
  }
  if (!nearest || (nearest.distance && !allowNearestReachable)) return [];
  const path: WorldPoint[] = [];
  const pointOn = (tile: WalkTile, { x, y }: TilePoint): WorldPoint => ({ x, y, z: heightOn(tile, x, y) });
  for (let node: SearchNode = nearest; node.parent; node = node.parent) {
    const center = pointOn(node.tile, tileToWorldCenter(node.x, node.y));
    path.push(center);
    if (node.via) path.push(pointOn(node.tile, node.via));
    // The first step starts anywhere on its tile. The middle is where all others start.
    else if (node.parent.tile === origin && !isStraightWay(grid, origin, start, center, node.tile)) {
      path.push(pointOn(origin, tileToWorldCenter(origin.x, origin.y)));
    }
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

/**
 * The side of a flight closes where it gets too high to step over. Returns the last place
 * before that, going from `from` towards `to` along `axis`, where a whole body still fits
 * through into the column or row `beside`. Nothing if the middle of the body is already past it.
 */
function lastSideEntry(
  grid: WalkGrid, axis: 'x' | 'y', from: WorldPoint, to: number, beside: number, r: number,
): number | undefined {
  const maxStep = grid.maxStep ?? MAX_STEP_HEIGHT;
  const sign = Math.sign(to - from[axis]);
  const across = axis === 'x' ? 'y' : 'x';
  const own = Math.floor(from[across]);
  let near = from[axis];
  for (let line = Math.floor(near); (to + sign * r - near) * sign > 0; line += sign) {
    const far = sign > 0 ? line + 1 : line;
    const tile = axis === 'x' ? tileAt(grid, line, own, from.z) : tileAt(grid, own, line, from.z);
    const next = axis === 'x' ? stepTo(grid, tile, line, beside, near) : stepTo(grid, tile, beside, line, near);
    if (!tile || !next) return undefined;
    const end = rise(tile, next, far);
    if (Math.abs(end) > maxStep + 1e-9) {
      if (!next.stairSlope?.flight || next.stairSlope.axis !== axis) return undefined;
      const start = rise(tile, next, near);
      const closed = near + (far - near) * (Math.sign(end) * maxStep - start) / (end - start);
      const entry = closed - sign * (r + 1e-8);
      return blockedLine(grid, across, own, beside, entry, r, from.z) === undefined ? entry : undefined;
    }
    near = far;
  }
  return undefined;
}

/** Slide a square footprint along walls. Sweep the leading edge in short steps
 * so even a long frame cannot skip a solid tile or a stair entrance. Where only a
 * shoulder is in the way at the end of a flight, the body slides around the corner.
 * Whoever heads up along a flight and towards it steps on where its side is still open. */
export function slideMove(
  currentPos: WorldPoint, vx: number, vy: number, dtSeconds: number, grid: WalkGrid, radius = BODY_RADIUS,
) {
  const position = { ...currentPos };
  const dt = Math.max(0, dtSeconds);
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(vx), Math.abs(vy)) * dt * 4));
  const r = Math.max(0, Math.min(0.499, radius));
  /** How far a body that is stuck with one shoulder has to go sideways to fit past. */
  function wayAround(axis: 'x' | 'y', from: number, to: number, cross: number, line: number): number {
    const middle = Math.floor(cross);
    if (line === middle) return 0;
    const own = axis === 'x' ? tileAt(grid, from, middle, position.z) : tileAt(grid, middle, from, position.z);
    const next = stepTo(grid, own, axis === 'x' ? to : middle, axis === 'x' ? middle : to,
      Math.max(middle, cross - r), Math.min(middle + 1, cross + r));
    if (!next || !(own?.stairSlope?.flight || next.stairSlope?.flight)) return 0;
    return line > middle ? line - r - 1e-8 - cross : line + 1 + r + 1e-8 - cross;
  }
  /**
   * A move along the side of a flight, for a body that also heads towards it. It would take the
   * body past the open part of the side before it gets there, so it waits at the end of that part,
   * or goes back to it if only a shoulder is past it. Sliding on would lead away from the flight.
   */
  function alongSide(axis: 'x' | 'y', delta: number, inward: number): number {
    if (!delta || !inward) return delta;
    const across = axis === 'x' ? 'y' : 'x';
    const side = Math.sign(inward);
    const own = Math.floor(position[across]);
    const entry = lastSideEntry(grid, axis, position, position[axis] + delta, own + side, r);
    if (entry === undefined || (position[axis] + delta - entry) * delta <= 0) return delta;
    // Whoever would only touch the side much further on is walking past the flight.
    const gap = Math.max(0, (side > 0 ? own + 1 - position[across] : position[across] - own) - r);
    const touch = position[axis] + delta * gap / Math.abs(inward);
    if ((touch - entry) * Math.sign(delta) > SIDE_ENTRY_REACH) return delta;
    return Math.max(-Math.abs(delta), Math.min(Math.abs(delta), entry - position[axis]));
  }
  /** Returns undefined after a free move, or else the way around what is there, which is 0 if there is none. */
  function advance(axis: 'x' | 'y', delta: number): number | undefined {
    if (!delta) return undefined;
    const cross = axis === 'x' ? position.y : position.x;
    const sign = Math.sign(delta);
    const target = position[axis] + delta;
    const edge = Math.floor(target + sign * r);
    const center = Math.floor(position[axis]);
    if (edge !== center) {
      const line = blockedLine(grid, axis, center, edge, cross, r, position.z);
      if (line !== undefined) {
        const limit = sign > 0 ? center + 1 - r - 1e-8 : center + r + 1e-8;
        if ((limit - position[axis]) * sign > 0) position[axis] = limit;
        return wayAround(axis, center, edge, cross, line);
      }
    }
    position[axis] = target;
    return undefined;
  }
  let blockedX = false;
  let blockedY = false;
  for (let i = 0; i < steps; i++) {
    const dx = vx * dt / steps;
    const dy = vy * dt / steps;
    const aroundX = advance('x', alongSide('x', dx, dy));
    const aroundY = advance('y', alongSide('y', dy, dx));
    // Never against a sideways move that is still free. That one leads somewhere else.
    if (aroundX && (dy * aroundX >= 0 || aroundY !== undefined)) {
      position.y += Math.sign(aroundX) * Math.min(Math.abs(aroundX), Math.abs(dx));
    } else {
      blockedX ||= aroundX !== undefined;
    }
    if (aroundY && (dx * aroundY >= 0 || aroundX !== undefined)) {
      position.x += Math.sign(aroundY) * Math.min(Math.abs(aroundY), Math.abs(dy));
    } else {
      blockedY ||= aroundY !== undefined;
    }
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
