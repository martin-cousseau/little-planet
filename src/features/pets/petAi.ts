import type { WorldPoint } from '@/engine/isoMath';
import { findPath, getElevationAt, isWalkable, stepPathFollower, type WalkGrid } from '@/engine/pathfinding';
import type { PetMood } from '@/lib/supabase/client';

/**
 * How a pet spends its day. Pure: a step takes a motion and returns the next
 * one, and all chance comes from the seed inside it, so a run can be repeated.
 */
export interface PetMotion {
  /** Feet, in tiles. */
  position: WorldPoint;
  /** As seen on screen. */
  facing: 'left' | 'right';
  activity: 'walk' | 'idle' | 'rest';
  /** Tile centers still to visit. */
  path: readonly WorldPoint[];
  /** Tiles per second, eased towards what the pet wants to do. */
  speed: number;
  /** Seconds until it thinks of something new. Only counts while it stands. */
  wait: number;
  mood: PetMood;
  /** 0 to 100, with fractions. */
  energy: number;
  /** Seconds left of glowing after a pat. */
  loved: number;
  /** On its way because somebody called. */
  called: boolean;
  seed: number;
}

export const LOVED_SECONDS = 6;
const CRUISE_SPEED = 1.05;
const CALLED_SPEED = 2.1;
const ACCELERATION = 5;
/** How far a stroll goes, in tiles each way. */
const STROLL = 5;
const MAX_STROLL_STEPS = 12;
/** Energy per second. A full pet strolls for some minutes before it naps. */
const WALK_COST = 0.45;
const IDLE_GAIN = 0.12;
const REST_GAIN = 1.6;
const TIRED = 22;
const RESTED = 70;

/** mulberry32. Returns a number in [0, 1) and the next seed. */
export function random(seed: number): [number, number] {
  const next = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(next ^ (next >>> 15), 1 | next);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return [((t ^ (t >>> 14)) >>> 0) / 4294967296, next];
}

/** Stable across reloads, and different for every pet. */
export function seedOf(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return hash | 0;
}

function onFloor(grid: WalkGrid, x: number, y: number): WorldPoint {
  return { x, y, z: getElevationAt(grid, x, y) };
}

/** The point itself on open floor, or else the middle of the closest open tile. */
export function nearestWalkable(grid: WalkGrid, x: number, y: number): WorldPoint | null {
  if (isWalkable(grid, Math.floor(x), Math.floor(y))) return onFloor(grid, x, y);
  let best: { x: number; y: number; distance: number } | null = null;
  for (const tile of grid.tiles.flat()) {
    if (!tile.walkable) continue;
    const distance = Math.hypot(tile.x + 0.5 - x, tile.y + 0.5 - y);
    if (!best || distance < best.distance) best = { x: tile.x + 0.5, y: tile.y + 0.5, distance };
  }
  return best && onFloor(grid, best.x, best.y);
}

export function createMotion(
  pet: { id: string; x: number; y: number; mood: PetMood; energy: number },
  grid: WalkGrid,
): PetMotion {
  const [chance, seed] = random(seedOf(pet.id));
  return {
    position: nearestWalkable(grid, pet.x, pet.y) ?? { x: pet.x, y: pet.y, z: 0 },
    facing: chance < 0.5 ? 'left' : 'right',
    activity: 'idle',
    path: [],
    speed: 0,
    wait: 0.5 + chance * 2,
    // A pat from an earlier visit has worn off.
    mood: pet.mood === 'loved' ? 'happy' : pet.mood,
    energy: pet.energy,
    loved: 0,
    called: false,
    seed,
  };
}

/** A pat. The pet stops, and glows for a while. */
export function pat(motion: PetMotion, energy: number): PetMotion {
  return {
    ...motion, activity: 'idle', path: [], speed: 0, called: false,
    wait: 2.5, mood: 'loved', loved: LOVED_SECONDS, energy,
  };
}

/** Sends the pet to somebody who called, or as close as it can get. */
export function callTo(motion: PetMotion, grid: WalkGrid, target: { x: number; y: number }): PetMotion {
  // Not onto the feet of whoever called.
  const path = findPath(grid, motion.position, target, { allowNearestReachable: true }).slice(0, -1);
  if (path.length === 0) return { ...motion, activity: 'idle', path, wait: 3, mood: 'happy' };
  return { ...motion, activity: 'walk', path, called: true, mood: 'happy' };
}

function rest(motion: PetMotion, seconds: number): PetMotion {
  return {
    ...motion, activity: 'rest', path: [], speed: 0, called: false, wait: seconds,
    mood: motion.loved > 0 ? 'loved' : 'sleepy',
  };
}

function decide(motion: PetMotion, grid: WalkGrid): PetMotion {
  const [roll, afterRoll] = random(motion.seed);
  const [spread, seed] = random(afterRoll);
  const next = { ...motion, seed };
  const feel = (mood: PetMood) => (motion.loved > 0 ? 'loved' : mood);

  if (motion.energy < TIRED || (motion.activity === 'rest' && motion.energy < RESTED)) {
    return rest(next, 6 + spread * 8);
  }
  if (roll < 0.08) return rest(next, 5 + spread * 6);
  if (roll < 0.28) return { ...next, activity: 'idle', wait: 2 + spread * 3, mood: feel('curious') };

  for (let attempt = 0; attempt < 6; attempt++) {
    const [dx, afterX] = random(next.seed);
    const [dy, afterY] = random(afterX);
    next.seed = afterY;
    const goal = {
      x: Math.floor(motion.position.x + (dx * 2 - 1) * STROLL),
      y: Math.floor(motion.position.y + (dy * 2 - 1) * STROLL),
    };
    if (!isWalkable(grid, goal.x, goal.y)) continue;
    const path = findPath(grid, motion.position, goal, { maxIterations: 220 });
    if (path.length === 0 || path.length > MAX_STROLL_STEPS) continue;
    return {
      ...next, activity: 'walk', path,
      mood: feel(motion.energy > 65 && spread < 0.45 ? 'playful' : 'happy'),
    };
  }
  return { ...next, activity: 'idle', wait: 1.5 + spread * 2, mood: feel('curious') };
}

function remaining({ position, path }: PetMotion): number {
  let length = 0;
  let from: { x: number; y: number } = position;
  for (const point of path) {
    length += Math.hypot(point.x - from.x, point.y - from.y);
    from = point;
  }
  return length;
}

/** Advances a pet by `dt` seconds. It never leaves the open tiles of the grid. */
export function stepPet(motion: PetMotion, dt: number, grid: WalkGrid): PetMotion {
  if (!(dt > 0)) return motion;
  let next = { ...motion };

  if (next.loved > 0) {
    next.loved = Math.max(0, next.loved - dt);
    if (next.loved === 0 && next.mood === 'loved') next.mood = 'happy';
  }

  // Somebody put a sofa where it was sitting.
  if (!isWalkable(grid, Math.floor(next.position.x), Math.floor(next.position.y))) {
    const free = nearestWalkable(grid, next.position.x, next.position.y);
    if (!free) return next;
    next = { ...next, position: free, path: [], activity: 'idle', speed: 0, wait: 0.6, called: false };
  }

  if (next.activity !== 'walk') {
    next.energy = Math.min(100, next.energy + (next.activity === 'rest' ? REST_GAIN : IDLE_GAIN) * dt);
    next.wait -= dt;
    return next.wait > 0 ? next : decide(next, grid);
  }

  if (next.path.some(({ x, y }) => !isWalkable(grid, Math.floor(x), Math.floor(y)))) {
    return { ...next, path: [], activity: 'idle', speed: 0, wait: 0.4, called: false };
  }

  const cruise = next.called ? CALLED_SPEED : next.mood === 'playful' ? CRUISE_SPEED * 1.5 : CRUISE_SPEED;
  // Slows down for the last steps instead of stopping dead.
  const wanted = Math.min(cruise, 0.3 + remaining(next) * 1.8);
  next.speed += (wanted - next.speed) * (1 - Math.exp(-ACCELERATION * dt));
  const step = stepPathFollower(next.position, next.path, dt, grid, next.speed);
  const across = step.velocity.vx - step.velocity.vy;
  next.position = step.position;
  next.path = step.remainingPath;
  if (Math.abs(across) > 0.05) next.facing = across > 0 ? 'right' : 'left';
  next.energy = Math.max(0, next.energy - WALK_COST * dt);
  if (!step.arrived) return next;

  const [chance, seed] = random(next.seed);
  return {
    ...next, seed, activity: 'idle', speed: 0, called: false,
    wait: next.called ? 5 : 1.2 + chance * 3.5,
  };
}
