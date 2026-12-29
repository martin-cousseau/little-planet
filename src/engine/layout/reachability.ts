import type { WorldPoint } from '../isoMath';
import { getElevationAt, stepBetween, stepPathFollower, tileAt, type WalkGrid } from '../pathfinding';
import type { WalkTile } from '../types';
import { tilesIn } from './occupancy';

/** What can be reached on foot, and what a change to the room would cut off. */

/** Tiles that may be closed off without anybody missing them, such as the gap behind a plant. */
export const MAX_POCKET = 3;
/** Floor boards and rugs differ by a hair. A step does not. In elevation steps. */
export const LEVEL_TOLERANCE = 0.15;
/** How fast whoever is in the way of something new steps aside. */
const STEP_OUT_TILES_PER_SEC = 5;

interface Regions {
  /** The region of every floor tile, first the highest floors and then those below. -1 where nobody can stand. */
  labels: Int32Array;
  /** The biggest region: the room. Undefined if there is no open floor. */
  main?: number;
}

const known = new WeakMap<WalkGrid, Regions>();

const floorsOf = ({ tiles, under }: WalkGrid) => (under ? [tiles, under] : [tiles]);

function indexOf(grid: WalkGrid, tile: WalkTile): number {
  const upper = grid.tiles[tile.y]?.[tile.x] === tile;
  return tile.y * grid.width + tile.x + (upper ? 0 : grid.width * grid.height);
}

/**
 * Diagonal steps need both ways around their corner to be open, so they never lead
 * anywhere that straight steps do not.
 */
function regionsOf(grid: WalkGrid): Regions {
  const cached = known.get(grid);
  if (cached) return cached;
  const labels = new Int32Array(grid.width * grid.height * (grid.under ? 2 : 1)).fill(-1);
  const sizes: number[] = [];
  for (const floor of floorsOf(grid)) {
    for (const row of floor) {
      for (const start of row) {
        if (!start?.walkable || labels[indexOf(grid, start)] !== -1) continue;
        const region = sizes.length;
        const open = [start];
        labels[indexOf(grid, start)] = region;
        for (let next = 0; next < open.length; next++) {
          for (const tile of stepsFrom(grid, open[next]!)) {
            if (labels[indexOf(grid, tile)] !== -1) continue;
            labels[indexOf(grid, tile)] = region;
            open.push(tile);
          }
        }
        sizes.push(open.length);
      }
    }
  }
  const regions = { labels, main: sizes.length > 0 ? sizes.indexOf(Math.max(...sizes)) : undefined };
  known.set(grid, regions);
  return regions;
}

/** How many separate parts the open floor has, and how many tiles there are in the biggest one. */
export function measureFloor(grid: WalkGrid): { regions: number; open: number } {
  const { labels, main } = regionsOf(grid);
  return { regions: new Set(labels).size - (labels.includes(-1) ? 1 : 0), open: labels.filter((l) => l === main).length };
}

/** Whether somebody at this point stands in the room, and not inside of something or closed in. */
export function isReachable(grid: WalkGrid, { x, y, z }: WorldPoint): boolean {
  const tile = tileAt(grid, Math.floor(x), Math.floor(y), z);
  const { labels, main } = regionsOf(grid);
  return tile !== undefined && tile.walkable && labels[indexOf(grid, tile)] === main;
}

/** Whether every required level elevation has at least one walkable tile in the main connected region. */
export function allLevelsReachable(grid: WalkGrid, elevations: readonly number[]): boolean {
  const { labels, main } = regionsOf(grid);
  if (main === undefined) return false;
  const reached = new Set<number>();
  for (const floor of floorsOf(grid)) {
    for (const row of floor) {
      for (const tile of row) {
        if (!tile?.walkable || tile.stairSlope || labels[indexOf(grid, tile)] !== main) continue;
        for (const z of elevations) {
          if (Math.abs(tile.elevation - z) <= LEVEL_TOLERANCE) reached.add(z);
        }
      }
    }
  }
  return elevations.every(z => reached.has(z));
}

/** Whether a change to the room cuts off part of what could be reached before. Both grids are of the same size. */
export function cutsOff(before: WalkGrid, after: WalkGrid, pocket = MAX_POCKET): boolean {
  const old = regionsOf(before);
  const { labels, main } = regionsOf(after);
  const lost = new Map<number, number>();
  for (let i = 0; i < labels.length; i++) {
    const region = labels[i]!;
    if (region === -1 || region === main || old.labels[i] !== old.main) continue;
    const size = (lost.get(region) ?? 0) + 1;
    if (size > pocket) return true;
    lost.set(region, size);
  }
  return false;
}

/** The point itself if it can be reached, or the closest place that can. The same floor comes first. */
export function nearestReachable(grid: WalkGrid, point: WorldPoint): WorldPoint | null {
  const { x, y, z } = point;
  if (isReachable(grid, point)) return { x, y, z: getElevationAt(grid, x, y, z) };
  const { labels, main } = regionsOf(grid);
  let best: { tile: WalkTile; otherFloor: boolean; distance: number } | null = null;
  for (const floor of floorsOf(grid)) {
    for (const row of floor) {
      for (const tile of row) {
        if (!tile?.walkable || labels[indexOf(grid, tile)] !== main) continue;
        const climb = Math.abs(tile.elevation - z);
        const otherFloor = climb > LEVEL_TOLERANCE;
        if (best && otherFloor && !best.otherFloor) continue;
        const distance = Math.hypot(tile.x + 0.5 - x, tile.y + 0.5 - y) + climb;
        if (!best || (best.otherFloor && !otherFloor) || distance < best.distance) best = { tile, otherFloor, distance };
      }
    }
  }
  if (!best) return null;
  const { tile } = best;
  return { x: tile.x + 0.5, y: tile.y + 0.5, z: getElevationAt(grid, tile.x + 0.5, tile.y + 0.5, tile.elevation) };
}

/**
 * One frame of stepping aside, straight to the closest place that can be reached. Null for
 * whoever is free to go. It needs no memory: on the way, the closest place stays the closest.
 */
export function stepOut(grid: WalkGrid, position: WorldPoint, dtSeconds: number) {
  if (isReachable(grid, position)) return null;
  const goal = nearestReachable(grid, position);
  return goal && stepPathFollower(position, [goal], dtSeconds, grid, STEP_OUT_TILES_PER_SEC);
}

/** The grid with something solid on these tiles, on the highest floor there or on the one closest to `z`. */
export function withBlocked(grid: WalkGrid, blocked: Iterable<{ x: number; y: number }>, z?: number): WalkGrid {
  const tiles = grid.tiles.slice();
  const under = grid.under?.slice();
  let changed = false;
  for (const { x, y } of blocked) {
    const tile = tileAt(grid, x, y, z);
    if (!tile) continue;
    changed = true;
    const upper = grid.tiles[y]![x] === tile;
    const [rows, old] = upper || !under ? [tiles, grid.tiles] : [under, grid.under!];
    if (rows[y] === old[y]) rows[y] = old[y]!.slice() as WalkTile[];
    rows[y]![x] = { ...tile, walkable: false };
  }
  return changed ? { ...grid, tiles, ...(under && { under }) } : grid;
}

/** Whether something solid on these tiles would cut off part of what can be reached now. */
export function wouldCutOff(grid: WalkGrid, blocked: readonly { x: number; y: number }[], z?: number): boolean {
  const closed = withBlocked(grid, blocked, z);
  // Mostly one can walk around it right along its sides. Then the rest of the room need not be looked at.
  const near = new Set(blocked.flatMap(({ x, y }) => tilesIn({ x: x - 1, y: y - 1, width: 3, depth: 3 }).map(keyOf)));
  const taken = new Set(blocked.map(({ x, y }) => tileAt(grid, x, y, z)));
  const exits = new Set([...taken].flatMap((tile) => (tile ? stepsFrom(grid, tile) : [])).filter((tile) => !taken.has(tile)));
  const around = [...exits].slice(0, 1);
  const seen = new Set(around);
  for (const tile of around) {
    for (const next of stepsFrom(closed, tile)) {
      if (seen.has(next) || !near.has(keyOf(next))) continue;
      seen.add(next);
      around.push(next);
    }
  }
  return [...exits].some((tile) => !seen.has(tile)) && cutsOff(grid, closed);
}

const keyOf = ({ x, y }: { x: number; y: number }) => `${x},${y}`;

/** Where one straight step can lead. */
function stepsFrom(grid: WalkGrid, tile: WalkTile): WalkTile[] {
  return ([[1, 0], [-1, 0], [0, 1], [0, -1]] as const)
    .flatMap(([dx, dy]) => stepBetween(grid, tile, tile.x + dx, tile.y + dy) ?? []);
}
