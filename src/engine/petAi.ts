import { velocityToDirection8, type WorldPoint } from './isoMath';
import {
  findPath, getElevationAt, isWalkable, stepPathFollower, tileAt, type WalkGrid,
} from './pathfinding';
import type {
  CharacterAction, Direction8, PetDeathStage, PetEntity, PetMood, PetPalette,
  PetRoutineState, PetSpecies,
} from './types';

export const LOVED_SECONDS = 6;
export const DYING_SETTLE_SECONDS = 0.15;

export type PetAnchorTag =
  | 'sunspot'
  | 'fireplace_rug'
  | 'conservatory_bay'
  | 'atrium_floor'
  | 'terrace'
  | 'mezzanine'
  | 'botanical'
  | 'lounge_rug'
  | 'lounge_perimeter'
  | 'doorway'
  | 'olive_tree'
  | 'mezz_railing'
  | 'bookshelf'
  | 'conservatory_sill';

export interface PetAnchorPoint {
  id: string;
  label: string;
  x: number;
  y: number;
  /** Exact surface elevation in engine elevation steps. */
  z: number;
  /** Floor-band elevation for 16-bit depth-map comparison. */
  depthBaseZ: number;
  kind: 'walkable' | 'perch';
  /** Preferred resting facing when settled on this anchor. */
  facing: Direction8;
  /** Semantic tags used by species profiles to filter destinations. */
  tags: readonly PetAnchorTag[];
}

export interface PetPlayerRef {
  id: string;
  position: WorldPoint;
  isLocal: boolean;
}

export interface PetStepContext {
  grid: WalkGrid;
  /** Active players in the room (local + partner) for social species (dog, shiba). */
  players: readonly PetPlayerRef[];
  /** Optional custom anchor set (defaults to SUNLIT_PET_ANCHORS). */
  anchors?: readonly PetAnchorPoint[];
}

export interface FlightArc {
  from: WorldPoint;
  to: WorldPoint;
  fromDepthBaseZ: number;
  toDepthBaseZ: number;
  /** Peak added Z height (in elevation steps) above linear interpolation. */
  peakArcZ: number;
  durationSec: number;
  elapsedSec: number;
  targetAnchorId: string | null;
  landingIsPerch: boolean;
}

export interface HopBurst {
  hopsRemaining: number;
  hopDurationSec: number;
  hopElapsedSec: number;
  peakArcZ: number;
}

export interface PetAiState {
  id: string;
  species: PetSpecies;
  position: WorldPoint;
  groundZ: number;
  arcOffsetZ: number;
  depthBaseZ: number;
  isPerched: boolean;
  perchAnchorId: string | null;
  facing: Direction8;
  routineState: PetRoutineState;
  /** Engine CharacterAction mapped for IsoRenderer walk-cycle & sleep hooks. */
  action: CharacterAction;
  path: readonly WorldPoint[];
  speed: number;
  /** Countdown (seconds) in current timed state (nap, groom, idle, twitch, perch, greet). */
  stateTimerSec: number;
  /** Secondary timer (e.g. look-around or ear-twitch tick within a pause). */
  subTimerSec: number;
  /** Continuous [0, 1) phase for species micro-motion (wag, wing flutter, ear twitch, groom). */
  subAnimPhase: number;
  /** Active parabolic flight (owl perch-to-perch or perch-to-ground). */
  flight: FlightArc | null;
  /** Active hop cadence (bunny bursts, owl ground hops). */
  hop: HopBurst | null;
  /** Target anchor ID once path completes (triggers species-specific arrival state like nap). */
  pendingAnchorId: string | null;
  pendingArrivalState: PetRoutineState | null;
  lastAnchorId: string | null;
  /** Player ID currently being greeted/followed by dog/shiba. */
  followingPlayerId: string | null;
  /** Consecutive follow hops so dog/shiba doesn't glue permanently to a player. */
  followHops: number;
  /** Fox perimeter patrol direction (+1 clockwise, -1 counter-clockwise). */
  patrolDirection: 1 | -1;
  /** Starting arcOffsetZ when frozen mid-air for death settling over DYING_SETTLE_SECONDS. */
  dyingInitialArcZ: number;
  mood: PetMood;
  energy: number;
  lovedTimerSec: number;
  called: boolean;
  seed: number;
}

/**
 * Verified walkable floor anchors (26) and elevated architectural owl perches (10)
 * for the Sunlit Conservatory & Coffee Loft (44x36 grid).
 */
export const SUNLIT_PET_ANCHORS: readonly PetAnchorPoint[] = [
  // Ground & Mezzanine Walkable Anchors
  { id: 'fireplace_rug', label: 'Fireplace Hearth Rug', x: 4.5, y: 28.5, z: 0.764, depthBaseZ: 0.764, kind: 'walkable', facing: 'SE', tags: ['sunspot', 'fireplace_rug', 'lounge_rug'] },
  { id: 'lounge_rug_south', label: 'Cozy Lounge Rug South', x: 8.5, y: 30.5, z: 0.772, depthBaseZ: 0.772, kind: 'walkable', facing: 'SW', tags: ['sunspot', 'lounge_rug'] },
  { id: 'lounge_rug_north', label: 'Lounge Rug North', x: 8.5, y: 26.5, z: 0.772, depthBaseZ: 0.772, kind: 'walkable', facing: 'SE', tags: ['lounge_rug'] },
  { id: 'lounge_rug_east', label: 'Lounge Rug East Edge', x: 12.5, y: 28.5, z: 0.754, depthBaseZ: 0.754, kind: 'walkable', facing: 'E', tags: ['lounge_rug'] },
  { id: 'conservatory_sunbeam_n', label: 'Conservatory Sunbeam North', x: 23.5, y: 3.5, z: 0.059, depthBaseZ: 0.059, kind: 'walkable', facing: 'SW', tags: ['sunspot', 'conservatory_bay'] },
  { id: 'conservatory_sunbeam_e', label: 'Conservatory Sunbeam East', x: 26.5, y: 5.5, z: 0.049, depthBaseZ: 0.049, kind: 'walkable', facing: 'S', tags: ['sunspot', 'conservatory_bay'] },
  { id: 'conservatory_planter_edge', label: 'Conservatory Planter Edge', x: 21.5, y: 5.5, z: 0.049, depthBaseZ: 0.049, kind: 'walkable', facing: 'SE', tags: ['botanical', 'conservatory_bay'] },
  { id: 'mezz_sunbeam', label: 'Mezzanine Window Sunbeam', x: 7.5, y: 4.5, z: 4.899, depthBaseZ: 4.899, kind: 'walkable', facing: 'SE', tags: ['sunspot', 'mezzanine'] },
  { id: 'mezz_landing', label: 'Mezzanine Stair Landing', x: 12.5, y: 15.5, z: 4.899, depthBaseZ: 4.899, kind: 'walkable', facing: 'S', tags: ['mezzanine'] },
  { id: 'mezz_desk_floor', label: 'Mezzanine Study Desk Floor', x: 10.5, y: 10.5, z: 4.899, depthBaseZ: 4.899, kind: 'walkable', facing: 'SE', tags: ['mezzanine'] },
  { id: 'atrium_center', label: 'Central Atrium Honey-Oak Floor', x: 20.5, y: 22.5, z: 0.049, depthBaseZ: 0.049, kind: 'walkable', facing: 'SE', tags: ['atrium_floor'] },
  { id: 'atrium_east', label: 'East Atrium Open Floor', x: 28.5, y: 21.5, z: 0.049, depthBaseZ: 0.049, kind: 'walkable', facing: 'SW', tags: ['atrium_floor'] },
  { id: 'coffee_bar_front', label: 'Espresso Bar Front', x: 30.5, y: 16.5, z: 0.049, depthBaseZ: 0.049, kind: 'walkable', facing: 'W', tags: ['atrium_floor'] },
  { id: 'entry_arch_center', label: 'Garden Entrance Archway', x: 23.5, y: 34.5, z: 0.049, depthBaseZ: 0.049, kind: 'walkable', facing: 'N', tags: ['terrace', 'doorway'] },
  { id: 'entry_terrace_west', label: 'West Entry Terrace', x: 16.5, y: 33.5, z: 0.0, depthBaseZ: 0.0, kind: 'walkable', facing: 'SE', tags: ['terrace'] },
  { id: 'botanical_south', label: 'Botanical Planter South', x: 23.5, y: 17.5, z: 0.059, depthBaseZ: 0.059, kind: 'walkable', facing: 'S', tags: ['botanical', 'atrium_floor'] },
  { id: 'botanical_west', label: 'Botanical Planter West', x: 18.5, y: 14.5, z: 0.0, depthBaseZ: 0.0, kind: 'walkable', facing: 'SE', tags: ['botanical'] },
  { id: 'botanical_east', label: 'Botanical Planter East', x: 28.5, y: 13.5, z: 0.0, depthBaseZ: 0.0, kind: 'walkable', facing: 'SW', tags: ['botanical'] },
  { id: 'conservatory_floor_n', label: 'Conservatory Bay Floor', x: 24.5, y: 2.5, z: 0.049, depthBaseZ: 0.049, kind: 'walkable', facing: 'S', tags: ['conservatory_bay'] },
  { id: 'doorway_west', label: 'Doorway Perimeter West', x: 18.5, y: 33.5, z: 0.0, depthBaseZ: 0.0, kind: 'walkable', facing: 'E', tags: ['doorway', 'lounge_perimeter'] },
  { id: 'doorway_east', label: 'Doorway Perimeter East', x: 29.5, y: 33.5, z: 0.0, depthBaseZ: 0.0, kind: 'walkable', facing: 'W', tags: ['doorway', 'lounge_perimeter'] },
  { id: 'lounge_north_edge', label: 'Lounge Platform North Rim', x: 12.5, y: 23.5, z: 0.686, depthBaseZ: 0.686, kind: 'walkable', facing: 'SW', tags: ['lounge_perimeter'] },
  { id: 'lounge_bookshelf_front', label: 'Lounge Bookshelf Front', x: 4.5, y: 24.5, z: 0.686, depthBaseZ: 0.686, kind: 'walkable', facing: 'SE', tags: ['lounge_perimeter'] },
  { id: 'lounge_sw_corner', label: 'Lounge South-West Corner', x: 3.5, y: 33.5, z: 0.686, depthBaseZ: 0.686, kind: 'walkable', facing: 'NE', tags: ['lounge_perimeter'] },
  { id: 'atrium_se_perimeter', label: 'South-East Perimeter Wall', x: 36.5, y: 25.5, z: 0.0, depthBaseZ: 0.0, kind: 'walkable', facing: 'NW', tags: ['lounge_perimeter'] },
  { id: 'atrium_ne_perimeter', label: 'North-East Perimeter Walk', x: 36.5, y: 5.5, z: 0.0, depthBaseZ: 0.0, kind: 'walkable', facing: 'SW', tags: ['lounge_perimeter'] },

  // Elevated Architectural Perch Anchors (Owl)
  { id: 'perch_olive_bough_w', label: 'Olive Tree West Bough', x: 23.1, y: 13.1, z: 5.15, depthBaseZ: 0.0, kind: 'perch', facing: 'SE', tags: ['olive_tree'] },
  { id: 'perch_olive_bough_e', label: 'Olive Tree East Bough', x: 24.1, y: 12.5, z: 4.9, depthBaseZ: 0.0, kind: 'perch', facing: 'SW', tags: ['olive_tree'] },
  { id: 'perch_olive_rim', label: 'Olive Planter Limestone Rim', x: 23.6, y: 15.2, z: 1.86, depthBaseZ: 0.0, kind: 'perch', facing: 'S', tags: ['olive_tree'] },
  { id: 'perch_mezz_rail_e', label: 'Mezzanine East Balustrade', x: 15.76, y: 9.0, z: 7.3, depthBaseZ: 4.899, kind: 'perch', facing: 'SE', tags: ['mezz_railing'] },
  { id: 'perch_mezz_rail_corner', label: 'Mezzanine Corner Post', x: 15.76, y: 16.9, z: 7.3, depthBaseZ: 4.899, kind: 'perch', facing: 'S', tags: ['mezz_railing'] },
  { id: 'perch_mezz_rail_s', label: 'Mezzanine South Balustrade', x: 6.0, y: 16.9, z: 7.3, depthBaseZ: 4.899, kind: 'perch', facing: 'SW', tags: ['mezz_railing'] },
  { id: 'perch_lounge_bookshelf', label: 'Lounge Bookshelf Crown', x: 2.3, y: 23.8, z: 7.05, depthBaseZ: 0.686, kind: 'perch', facing: 'SE', tags: ['bookshelf'] },
  { id: 'perch_mezz_bookshelf', label: 'Mezzanine Bookshelf Crown', x: 2.1, y: 10.8, z: 10.78, depthBaseZ: 4.899, kind: 'perch', facing: 'SE', tags: ['bookshelf'] },
  { id: 'perch_conservatory_sill_w', label: 'Conservatory Sill West', x: 21.5, y: 0.5, z: 1.91, depthBaseZ: 0.0, kind: 'perch', facing: 'SE', tags: ['conservatory_sill'] },
  { id: 'perch_conservatory_sill_e', label: 'Conservatory Sill East', x: 26.5, y: 0.5, z: 1.91, depthBaseZ: 0.0, kind: 'perch', facing: 'SW', tags: ['conservatory_sill'] },
];

const FOX_PERIMETER_RING: readonly string[] = [
  'doorway_west',
  'entry_arch_center',
  'doorway_east',
  'atrium_se_perimeter',
  'atrium_ne_perimeter',
  'lounge_north_edge',
  'lounge_bookshelf_front',
  'lounge_sw_corner',
];

const OWL_LOOK_DIRECTIONS: readonly Direction8[] = ['SE', 'S', 'SW', 'E', 'W'];
const FOX_SCOUT_DIRECTIONS: readonly Direction8[] = ['SE', 'NE', 'SW'];
const BUNNY_GLANCE_DIRECTIONS: readonly Direction8[] = ['SE', 'SW', 'S', 'E', 'W'];

/** mulberry32 PRNG. Returns a number in [0, 1) and the next seed. */
export function random(seed: number): [number, number] {
  const next = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(next ^ (next >>> 15), 1 | next);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return [((t ^ (t >>> 14)) >>> 0) / 4294967296, next];
}

/** Deterministic FNV-1a + Murmur3 finalizer so even short sequential IDs ('a', 'b') diverge cleanly. */
export function seedOf(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b);
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35);
  hash ^= hash >>> 16;
  return hash | 0;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function onFloor(grid: WalkGrid, x: number, y: number, z?: number): WorldPoint {
  return { x, y, z: getElevationAt(grid, x, y, z) };
}

/**
 * Returns the exact point if walkable, or the center of the closest walkable tile.
 * Pass `z` to stay on the same floor where one lies above another.
 */
export function nearestWalkable(grid: WalkGrid, x: number, y: number, z?: number): WorldPoint | null {
  if (isWalkable(grid, Math.floor(x), Math.floor(y), z)) return onFloor(grid, x, y, z);
  let best: { x: number; y: number; z: number; distance: number } | null = null;
  for (const row of grid.tiles) {
    for (const { x: tx, y: ty } of row) {
      const tile = tileAt(grid, tx, ty, z);
      if (!tile?.walkable) continue;
      const cx = tx + 0.5;
      const cy = ty + 0.5;
      const climb = grid.under && z !== undefined ? Math.abs(tile.elevation - z) : 0;
      const distance = Math.hypot(cx - x, cy - y) + climb;
      if (!best || distance < best.distance) best = { x: cx, y: cy, z: tile.elevation, distance };
    }
  }
  return best ? onFloor(grid, best.x, best.y, best.z) : null;
}

export function actionForRoutine(routine: PetRoutineState): CharacterAction {
  if (routine === 'nap') return 'sleep';
  if (
    routine === 'walk' ||
    routine === 'prowl' ||
    routine === 'trot' ||
    routine === 'hop' ||
    routine === 'dart' ||
    routine === 'flutter'
  ) {
    return 'walk';
  }
  return 'idle';
}

function effectiveMood(lovedTimerSec: number, mood: PetMood): PetMood {
  return lovedTimerSec > 0 ? 'loved' : mood;
}

function randRange(seed: number, min: number, max: number): [number, number] {
  const [u, next] = random(seed);
  return [min + u * (max - min), next];
}

function pickFrom<T>(seed: number, list: readonly T[]): [T, number] {
  const [u, next] = random(seed);
  return [list[Math.floor(u * list.length)]!, next];
}

function anchorsForGrid(
  grid: WalkGrid,
  anchors: readonly PetAnchorPoint[],
  kind: 'walkable' | 'perch',
): PetAnchorPoint[] {
  return anchors.filter((a) => {
    if (a.kind !== kind) return false;
    if (a.x < 0 || a.y < 0 || a.x >= grid.width || a.y >= grid.height) return false;
    if (kind === 'walkable') return isWalkable(grid, Math.floor(a.x), Math.floor(a.y), a.z);
    return true;
  });
}

function remainingPathLength(pos: WorldPoint, path: readonly WorldPoint[]): number {
  let total = 0;
  let from = pos;
  for (const wp of path) {
    total += Math.hypot(wp.x - from.x, wp.y - from.y);
    from = wp;
  }
  return total;
}

function findRandomLocalWalkable(
  grid: WalkGrid,
  origin: WorldPoint,
  seed: number,
  minDist: number,
  maxDist: number,
  maxPathLen = 18,
): { path: WorldPoint[]; seed: number } {
  let curSeed = seed;
  for (let attempt = 0; attempt < 10; attempt++) {
    const [angleRoll, s1] = random(curSeed);
    const [distRoll, s2] = random(s1);
    curSeed = s2;
    const angle = angleRoll * Math.PI * 2;
    const dist = minDist + distRoll * (maxDist - minDist);
    const gx = Math.floor(origin.x + Math.cos(angle) * dist);
    const gy = Math.floor(origin.y + Math.sin(angle) * dist);
    if (!isWalkable(grid, gx, gy, origin.z)) continue;
    const path = findPath(grid, origin, { x: gx + 0.5, y: gy + 0.5, z: origin.z }, { maxIterations: 320 });
    if (path.length > 0 && path.length <= maxPathLen) {
      return { path, seed: curSeed };
    }
  }
  return { path: [], seed: curSeed };
}

/** Finds a walkable tile ~1.3–2.2 tiles from a player so greeting dogs never overlap the player's shoes. */
function findPoliteOffsetTile(
  grid: WalkGrid,
  petPos: WorldPoint,
  playerPos: WorldPoint,
): WorldPoint | null {
  const baseAngle = Math.atan2(petPos.y - playerPos.y, petPos.x - playerPos.x);
  const angleOffsets = [0, Math.PI / 4, -Math.PI / 4, Math.PI / 2, -Math.PI / 2, (3 * Math.PI) / 4, -(3 * Math.PI) / 4, Math.PI];
  const radii = [1.45, 1.85, 2.25];
  const playerTx = Math.floor(playerPos.x);
  const playerTy = Math.floor(playerPos.y);

  for (const radius of radii) {
    let best: { pt: WorldPoint; score: number } | null = null;
    for (const delta of angleOffsets) {
      const tx = Math.floor(playerPos.x + Math.cos(baseAngle + delta) * radius);
      const ty = Math.floor(playerPos.y + Math.sin(baseAngle + delta) * radius);
      if (tx === playerTx && ty === playerTy) continue;
      if (!isWalkable(grid, tx, ty, playerPos.z)) continue;
      const cx = tx + 0.5;
      const cy = ty + 0.5;
      const distToPlayer = Math.hypot(cx - playerPos.x, cy - playerPos.y);
      if (distToPlayer < 0.95) continue;
      const distToPet = Math.hypot(cx - petPos.x, cy - petPos.y);
      if (!best || distToPet < best.score) {
        best = { pt: { x: cx, y: cy, z: getElevationAt(grid, cx, cy, playerPos.z) }, score: distToPet };
      }
    }
    if (best) return best.pt;
  }
  return null;
}

function startFlightArc(
  state: PetAiState,
  to: WorldPoint,
  toDepthBaseZ: number,
  targetAnchorId: string | null,
  landingIsPerch: boolean,
  called = false,
): PetAiState {
  const from = { ...state.position };
  const d = Math.hypot(to.x - from.x, to.y - from.y);
  const durationSec = clamp(d / 4.2, 0.65, 3.2);
  const peakArcZ = clamp(1.1 + d * 0.14, 1.2, 3.4);
  const facing = velocityToDirection8(to.x - from.x, to.y - from.y, state.facing);
  return {
    ...state,
    routineState: 'flutter',
    action: 'walk',
    facing,
    path: [],
    speed: 4.2,
    hop: null,
    isPerched: false,
    perchAnchorId: null,
    pendingAnchorId: targetAnchorId,
    pendingArrivalState: landingIsPerch ? 'perch' : 'idle',
    called,
    flight: {
      from,
      to,
      fromDepthBaseZ: state.depthBaseZ,
      toDepthBaseZ,
      peakArcZ,
      durationSec,
      elapsedSec: 0,
      targetAnchorId,
      landingIsPerch,
    },
    mood: effectiveMood(state.lovedTimerSec, 'curious'),
  };
}

/** Creates an initialized deterministic PetAiState for a pet in the given grid. */
export function createPetAiState(
  pet: { id: string; species: PetSpecies; x: number; y: number; mood: PetMood; energy: number },
  grid: WalkGrid,
  anchors: readonly PetAnchorPoint[] = SUNLIT_PET_ANCHORS,
): PetAiState {
  const [roll, s1] = random(seedOf(pet.id));
  const [dirRoll, s2] = random(s1);
  const [waitSec, seed] = randRange(s2, 0.45, 1.85);
  const facing: Direction8 = dirRoll < 0.5 ? 'SE' : 'SW';

  // If an owl was saved near an elevated perch off the walkable floor, snap to that perch.
  let position = nearestWalkable(grid, pet.x, pet.y) ?? { x: pet.x, y: pet.y, z: 0 };
  let depthBaseZ = position.z;
  let isPerched = false;
  let perchAnchorId: string | null = null;
  let routineState: PetRoutineState = 'idle';

  if (pet.species === 'owl' && !isWalkable(grid, Math.floor(pet.x), Math.floor(pet.y))) {
    const perches = anchorsForGrid(grid, anchors, 'perch');
    let bestPerch: { anchor: PetAnchorPoint; dist: number } | null = null;
    for (const anchor of perches) {
      const dist = Math.hypot(anchor.x - pet.x, anchor.y - pet.y);
      if (dist <= 1.2 && (!bestPerch || dist < bestPerch.dist)) {
        bestPerch = { anchor, dist };
      }
    }
    if (bestPerch) {
      position = { x: bestPerch.anchor.x, y: bestPerch.anchor.y, z: bestPerch.anchor.z };
      depthBaseZ = bestPerch.anchor.depthBaseZ;
      isPerched = true;
      perchAnchorId = bestPerch.anchor.id;
      routineState = 'perch';
    }
  }

  return {
    id: pet.id,
    species: pet.species,
    position,
    groundZ: position.z,
    arcOffsetZ: 0,
    depthBaseZ,
    isPerched,
    perchAnchorId,
    facing,
    routineState,
    action: actionForRoutine(routineState),
    path: [],
    speed: 0,
    stateTimerSec: waitSec,
    subTimerSec: 1.2 + roll * 1.4,
    subAnimPhase: roll,
    flight: null,
    hop: null,
    pendingAnchorId: null,
    pendingArrivalState: null,
    lastAnchorId: perchAnchorId,
    followingPlayerId: null,
    followHops: 0,
    patrolDirection: roll < 0.5 ? 1 : -1,
    dyingInitialArcZ: 0,
    mood: pet.mood === 'loved' ? 'happy' : pet.mood,
    energy: clamp(pet.energy, 0, 100),
    lovedTimerSec: 0,
    called: false,
    seed,
  };
}

/** Handles a player pat: pauses locomotion, shows loved heart mood, and restores energy. */
export function applyPetPat(state: PetAiState, energy: number): PetAiState {
  if (state.routineState === 'dying') return state;
  // Mid-flight owl finishes landing smoothly while glowing with love.
  if (state.flight) {
    return {
      ...state,
      mood: 'loved',
      lovedTimerSec: LOVED_SECONDS,
      energy: clamp(energy, 0, 100),
    };
  }
  return {
    ...state,
    routineState: 'loved',
    action: 'idle',
    path: [],
    speed: 0,
    hop: null,
    arcOffsetZ: 0,
    position: { x: state.position.x, y: state.position.y, z: state.groundZ },
    called: false,
    pendingAnchorId: null,
    pendingArrivalState: null,
    followingPlayerId: null,
    stateTimerSec: 2.6,
    mood: 'loved',
    lovedTimerSec: LOVED_SECONDS,
    energy: clamp(energy, 0, 100),
  };
}

/** Sends a pet over to the caller (owls swoop down from perches via parabolic flight). */
export function applyPetCall(
  state: PetAiState,
  grid: WalkGrid,
  target: { x: number; y: number; z?: number },
): PetAiState {
  if (state.routineState === 'dying') return state;

  if (state.species === 'owl' && (state.isPerched || state.flight !== null)) {
    const landing =
      findPoliteOffsetTile(grid, state.position, { x: target.x, y: target.y, z: target.z ?? 0 }) ??
      nearestWalkable(grid, target.x, target.y, target.z);
    if (!landing) return state;
    return startFlightArc(state, landing, landing.z, null, false, true);
  }

  const fullPath = findPath(grid, state.position, target, { allowNearestReachable: true });
  const path = fullPath.length > 1 ? fullPath.slice(0, -1) : fullPath;
  if (path.length === 0) {
    return {
      ...state,
      routineState: 'idle',
      action: 'idle',
      path: [],
      speed: 0,
      hop: null,
      arcOffsetZ: 0,
      position: { x: state.position.x, y: state.position.y, z: state.groundZ },
      stateTimerSec: 2.5,
      called: false,
      mood: effectiveMood(state.lovedTimerSec, 'happy'),
    };
  }

  const moveRoutine: PetRoutineState =
    state.species === 'dog' || state.species === 'shiba'
      ? 'trot'
      : state.species === 'bunny'
        ? 'hop'
        : state.species === 'cat'
          ? 'prowl'
          : 'walk';

  return {
    ...state,
    routineState: moveRoutine,
    action: 'walk',
    path,
    hop: moveRoutine === 'hop'
      ? { hopsRemaining: 99, hopDurationSec: 0.34, hopElapsedSec: 0, peakArcZ: 0.34 }
      : null,
    isPerched: false,
    perchAnchorId: null,
    pendingAnchorId: null,
    pendingArrivalState: null,
    followingPlayerId: null,
    called: true,
    mood: effectiveMood(state.lovedTimerSec, 'happy'),
  };
}

/** Freezes horizontal motion immediately when the 3-stage Grim Reaper death sequence starts. */
export function freezePetForDeath(
  state: PetAiState,
  grid?: WalkGrid,
  target?: { x: number; y: number },
  anchors: readonly PetAnchorPoint[] = SUNLIT_PET_ANCHORS,
): PetAiState {
  if (state.routineState === 'dying' && !target) return state;

  let position = state.position;
  let groundZ = state.groundZ;
  let depthBaseZ = state.depthBaseZ;
  let isPerched = state.isPerched;
  let perchAnchorId = state.perchAnchorId;
  let arcOffsetZ = state.arcOffsetZ;

  if (target) {
    let matchedPerch: PetAnchorPoint | null = null;
    if (state.species === 'owl') {
      let bestDist = 1.2;
      for (const anchor of anchors) {
        if (anchor.kind !== 'perch') continue;
        const dist = Math.hypot(anchor.x - target.x, anchor.y - target.y);
        if (dist <= bestDist) {
          bestDist = dist;
          matchedPerch = anchor;
        }
      }
    }

    if (matchedPerch) {
      groundZ = matchedPerch.z;
      depthBaseZ = matchedPerch.depthBaseZ;
      isPerched = true;
      perchAnchorId = matchedPerch.id;
    } else {
      groundZ = grid ? getElevationAt(grid, target.x, target.y, state.groundZ) : state.groundZ;
      depthBaseZ = groundZ;
      isPerched = false;
      perchAnchorId = null;
    }

    arcOffsetZ = 0;
    position = { x: target.x, y: target.y, z: groundZ };
  }

  return {
    ...state,
    position,
    groundZ,
    depthBaseZ,
    isPerched,
    perchAnchorId,
    arcOffsetZ,
    routineState: 'dying',
    action: 'idle',
    path: [],
    speed: 0,
    flight: null,
    hop: null,
    called: false,
    followingPlayerId: null,
    pendingAnchorId: null,
    pendingArrivalState: null,
    dyingInitialArcZ: arcOffsetZ,
    stateTimerSec: arcOffsetZ > 0 ? DYING_SETTLE_SECONDS : 0,
  };
}

/** Restores a pet from a cancelled (unconfirmed broadcast hint) death back to normal roaming. */
export function unfreezePetFromDeath(state: PetAiState, grid: WalkGrid): PetAiState {
  if (state.routineState !== 'dying') return state;
  const landed =
    state.species === 'owl' && state.isPerched
      ? { x: state.position.x, y: state.position.y, z: state.groundZ }
      : (nearestWalkable(grid, state.position.x, state.position.y, state.groundZ) ?? {
          x: state.position.x,
          y: state.position.y,
          z: getElevationAt(grid, state.position.x, state.position.y, state.groundZ),
        });
  return {
    ...state,
    position: landed,
    groundZ: landed.z,
    depthBaseZ: state.isPerched ? state.depthBaseZ : landed.z,
    arcOffsetZ: 0,
    dyingInitialArcZ: 0,
    routineState: state.isPerched ? 'perch' : 'idle',
    action: 'idle',
    path: [],
    speed: 0,
    flight: null,
    hop: null,
    stateTimerSec: 0.8,
  };
}

// --- Species Decision Helpers -----------------------------------------------

function chooseCatNext(state: PetAiState, grid: WalkGrid, anchors: readonly PetAnchorPoint[]): PetAiState {
  let seed = state.seed;
  const feel = (m: PetMood) => effectiveMood(state.lovedTimerSec, m);
  const sunspots = anchorsForGrid(grid, anchors, 'walkable').filter((a) => a.tags.includes('sunspot'));

  const pickSunspotPath = (forceNap: boolean): PetAiState | null => {
    if (sunspots.length === 0) return null;
    let target: PetAnchorPoint;
    if (forceNap) {
      // Low energy -> always path to the nearest sunspot to curl up and nap.
      target = [...sunspots].sort(
        (a, b) =>
          Math.hypot(a.x - state.position.x, a.y - state.position.y) -
          Math.hypot(b.x - state.position.x, b.y - state.position.y),
      )[0]!;
    } else {
      // Prefer different sunspot than current; weight fireplace_rug and conservatory sunbeams.
      const others = sunspots.filter((a) => a.id !== state.lastAnchorId);
      const pool = others.length > 0 ? others : sunspots;
      const weighted: PetAnchorPoint[] = [];
      for (const spot of pool) {
        weighted.push(spot);
        if (spot.id === 'fireplace_rug' || spot.id.startsWith('conservatory_sunbeam')) {
          weighted.push(spot);
        }
      }
      const [picked, s1] = pickFrom(seed, weighted);
      target = picked;
      seed = s1;
    }
    const dist = Math.hypot(target.x - state.position.x, target.y - state.position.y);
    if (dist <= 1.2) {
      const [napSec, s2] = randRange(seed, 12, 22);
      return {
        ...state,
        seed: s2,
        routineState: 'nap',
        action: 'sleep',
        facing: target.facing,
        path: [],
        speed: 0,
        lastAnchorId: target.id,
        pendingAnchorId: null,
        pendingArrivalState: null,
        stateTimerSec: napSec,
        mood: feel('sleepy'),
      };
    }
    const path = findPath(grid, state.position, target, { allowNearestReachable: true });
    if (path.length === 0) return null;
    return {
      ...state,
      seed,
      routineState: 'prowl',
      action: 'walk',
      path,
      pendingAnchorId: target.id,
      pendingArrivalState: forceNap ? 'nap' : null,
      mood: feel(forceNap ? 'sleepy' : 'curious'),
    };
  };

  if (state.energy < 28) {
    const heading = pickSunspotPath(true);
    if (heading) return heading;
    const [napSec, s1] = randRange(seed, 12, 20);
    return {
      ...state,
      seed: s1,
      routineState: 'nap',
      action: 'sleep',
      path: [],
      speed: 0,
      stateTimerSec: napSec,
      mood: feel('sleepy'),
    };
  }

  const [roll, s1] = random(seed);
  seed = s1;

  // 55% different sunspot anchor, 30% slow local prowl, 15% idle watch
  if (roll < 0.55) {
    const heading = pickSunspotPath(false);
    if (heading) return heading;
  }

  if (roll < 0.85) {
    const local = findRandomLocalWalkable(grid, state.position, seed, 3, 7, 14);
    seed = local.seed;
    if (local.path.length > 0) {
      return {
        ...state,
        seed,
        routineState: 'prowl',
        action: 'walk',
        path: local.path,
        pendingAnchorId: null,
        pendingArrivalState: null,
        mood: feel('curious'),
      };
    }
  }

  const [idleSec, s2] = randRange(seed, 2.5, 4.5);
  return {
    ...state,
    seed: s2,
    routineState: 'idle',
    action: 'idle',
    path: [],
    speed: 0,
    stateTimerSec: idleSec,
    mood: feel('curious'),
  };
}

function chooseDogOrShibaNext(
  state: PetAiState,
  grid: WalkGrid,
  players: readonly PetPlayerRef[],
  anchors: readonly PetAnchorPoint[],
): PetAiState {
  const isDog = state.species === 'dog';
  const detectRadius = isDog ? 8.5 : 7.0;
  const greetProb = isDog ? 0.55 : 0.42;
  const feel = (m: PetMood) => effectiveMood(state.lovedTimerSec, m);
  let seed = state.seed;

  if (state.energy < 20) {
    const [napSec, s1] = randRange(seed, 8, 14);
    return {
      ...state,
      seed: s1,
      routineState: 'nap',
      action: 'sleep',
      path: [],
      speed: 0,
      followingPlayerId: null,
      followHops: 0,
      arcOffsetZ: 0,
      position: { x: state.position.x, y: state.position.y, z: state.groundZ },
      stateTimerSec: napSec,
      mood: feel('sleepy'),
    };
  }

  // Social greet / polite-offset follow when a player is nearby
  const nearby = players
    .map((p) => ({ player: p, dist: Math.hypot(p.position.x - state.position.x, p.position.y - state.position.y) }))
    .filter((entry) => entry.dist <= detectRadius)
    .sort((a, b) => a.dist - b.dist);

  const [socialRoll, s1] = random(seed);
  seed = s1;

  if (nearby.length > 0 && state.energy >= 25 && state.followHops < 2 && socialRoll < greetProb) {
    const targetPlayer = nearby[0]!.player;
    const dist = nearby[0]!.dist;
    if (dist >= 1.0 && dist <= 2.1) {
      const [greetSec, s2] = randRange(seed, 3.0, 5.5);
      return {
        ...state,
        seed: s2,
        routineState: 'greet',
        action: 'idle',
        facing: velocityToDirection8(
          targetPlayer.position.x - state.position.x,
          targetPlayer.position.y - state.position.y,
          state.facing,
        ),
        path: [],
        speed: 0,
        followingPlayerId: targetPlayer.id,
        followHops: state.followHops + 1,
        stateTimerSec: greetSec,
        mood: feel('playful'),
      };
    }
    const offset = findPoliteOffsetTile(grid, state.position, targetPlayer.position);
    if (offset) {
      const path = findPath(grid, state.position, offset, { allowNearestReachable: true });
      if (path.length > 0) {
        return {
          ...state,
          seed,
          routineState: 'trot',
          action: 'walk',
          path,
          followingPlayerId: targetPlayer.id,
          pendingAnchorId: null,
          pendingArrivalState: 'greet',
          mood: feel('playful'),
        };
      }
    }
  }

  // Independent exploration across atrium, terrace, and mezzanine
  const exploreAnchors = anchorsForGrid(grid, anchors, 'walkable').filter(
    (a) =>
      a.id !== state.lastAnchorId &&
      (a.tags.includes('atrium_floor') || a.tags.includes('terrace') || a.tags.includes('mezzanine')),
  );
  const [roll, s2] = random(seed);
  seed = s2;

  if (roll < 0.6 && exploreAnchors.length > 0) {
    const [dest, s3] = pickFrom(seed, exploreAnchors);
    seed = s3;
    const path = findPath(grid, state.position, dest, { allowNearestReachable: true });
    if (path.length > 0) {
      return {
        ...state,
        seed,
        routineState: 'trot',
        action: 'walk',
        path,
        followingPlayerId: null,
        followHops: 0,
        pendingAnchorId: dest.id,
        pendingArrivalState: null,
        mood: feel(state.energy > 65 ? 'playful' : 'happy'),
      };
    }
  }

  const local = findRandomLocalWalkable(grid, state.position, seed, 4, 10, 20);
  seed = local.seed;
  if (local.path.length > 0) {
    return {
      ...state,
      seed,
      routineState: 'trot',
      action: 'walk',
      path: local.path,
      followingPlayerId: null,
      followHops: 0,
      pendingAnchorId: null,
      pendingArrivalState: null,
      mood: feel('happy'),
    };
  }

  const [idleSec, s4] = randRange(seed, 1.8, 3.8);
  return {
    ...state,
    seed: s4,
    routineState: 'idle',
    action: 'idle',
    path: [],
    speed: 0,
    followingPlayerId: null,
    followHops: 0,
    stateTimerSec: idleSec,
    mood: feel('happy'),
  };
}

function chooseOwlNext(state: PetAiState, grid: WalkGrid, anchors: readonly PetAnchorPoint[]): PetAiState {
  let seed = state.seed;
  const feel = (m: PetMood) => effectiveMood(state.lovedTimerSec, m);
  const perches = anchorsForGrid(grid, anchors, 'perch');
  const groundSpots = anchorsForGrid(grid, anchors, 'walkable').filter(
    (a) => a.id === 'botanical_south' || a.id === 'mezz_desk_floor' || a.id === 'conservatory_floor_n',
  );

  // If perched and low energy, tuck in for a perch nap
  if (state.isPerched && state.energy < 30 && state.routineState !== 'nap') {
    const [napSec, s1] = randRange(seed, 8, 14);
    return {
      ...state,
      seed: s1,
      routineState: 'nap',
      action: 'sleep',
      stateTimerSec: napSec,
      mood: feel('sleepy'),
    };
  }

  if (state.isPerched) {
    const [roll, s1] = random(seed);
    seed = s1;
    const otherPerches = perches.filter((p) => p.id !== state.perchAnchorId);
    // 70% perch-to-perch flutter, 30% swoop down to ground
    if (roll < 0.7 && otherPerches.length > 0) {
      const [target, s2] = pickFrom(seed, otherPerches);
      return startFlightArc({ ...state, seed: s2 }, { x: target.x, y: target.y, z: target.z }, target.depthBaseZ, target.id, true);
    }
    const landingPool = groundSpots.length > 0 ? groundSpots : anchorsForGrid(grid, anchors, 'walkable');
    if (landingPool.length > 0) {
      const [ground, s2] = pickFrom(seed, landingPool);
      const gz = getElevationAt(grid, ground.x, ground.y, ground.z);
      return startFlightArc({ ...state, seed: s2 }, { x: ground.x, y: ground.y, z: gz }, gz, ground.id, false);
    }
    // Custom tiny grid without ground anchors -> flutter to nearest walkable tile
    const fallback = nearestWalkable(grid, state.position.x, state.position.y);
    if (fallback) {
      return startFlightArc({ ...state, seed }, fallback, fallback.z, null, false);
    }
  }

  // Currently on ground: flutter back up to an elevated perch (75%), or short ground hop (25%)
  const [roll, s1] = random(seed);
  seed = s1;
  if (perches.length > 0 && (roll < 0.75 || state.lastAnchorId === 'owl_ground_hop')) {
    const otherPerches = perches.filter((p) => p.id !== state.lastAnchorId);
    const [target, s2] = pickFrom(seed, otherPerches.length > 0 ? otherPerches : perches);
    return startFlightArc({ ...state, seed: s2 }, { x: target.x, y: target.y, z: target.z }, target.depthBaseZ, target.id, true);
  }

  const local = findRandomLocalWalkable(grid, state.position, seed, 2, 4, 8);
  seed = local.seed;
  if (local.path.length > 0) {
    const [hopsRoll, s2] = randRange(seed, 1, 3.99);
    return {
      ...state,
      seed: s2,
      routineState: 'hop',
      action: 'walk',
      path: local.path,
      hop: {
        hopsRemaining: Math.floor(hopsRoll),
        hopDurationSec: 0.55,
        hopElapsedSec: 0,
        peakArcZ: 0.28,
      },
      pendingAnchorId: 'owl_ground_hop',
      pendingArrivalState: 'idle',
      mood: feel('curious'),
    };
  }

  const [idleSec, s2] = randRange(seed, 2.5, 4.5);
  return {
    ...state,
    seed: s2,
    routineState: 'idle',
    action: 'idle',
    stateTimerSec: idleSec,
    mood: feel('curious'),
  };
}

function chooseBunnyNext(state: PetAiState, grid: WalkGrid, anchors: readonly PetAnchorPoint[]): PetAiState {
  let seed = state.seed;
  const feel = (m: PetMood) => effectiveMood(state.lovedTimerSec, m);

  // Resume remaining path after a twitch pause if we still have waypoints
  if (state.path.length > 0 && state.energy >= 22) {
    const [hopsRoll, s1] = randRange(seed, 2, 4.99);
    return {
      ...state,
      seed: s1,
      routineState: 'hop',
      action: 'walk',
      hop: {
        hopsRemaining: Math.floor(hopsRoll),
        hopDurationSec: 0.38,
        hopElapsedSec: 0,
        peakArcZ: 0.36,
      },
      mood: feel('playful'),
    };
  }

  const favAnchors = anchorsForGrid(grid, anchors, 'walkable').filter(
    (a) =>
      a.id !== state.lastAnchorId &&
      (a.tags.includes('botanical') || a.tags.includes('lounge_rug') || a.tags.includes('fireplace_rug')),
  );

  // Low energy -> nap
  if (state.energy < 22) {
    const [napSec, s1] = randRange(seed, 7, 12);
    return {
      ...state,
      seed: s1,
      routineState: 'nap',
      action: 'sleep',
      path: [],
      speed: 0,
      hop: null,
      arcOffsetZ: 0,
      position: { x: state.position.x, y: state.position.y, z: state.groundZ },
      stateTimerSec: napSec,
      mood: feel('sleepy'),
    };
  }

  const [roll, s1] = random(seed);
  seed = s1;

  // 12% chance to nap when settled on a rug anchor
  const onRug = anchors.some(
    (a) => a.id === state.lastAnchorId && (a.tags.includes('lounge_rug') || a.tags.includes('fireplace_rug')),
  );
  if (onRug && roll < 0.12) {
    const [napSec, s2] = randRange(seed, 7, 12);
    return {
      ...state,
      seed: s2,
      routineState: 'nap',
      action: 'sleep',
      path: [],
      speed: 0,
      hop: null,
      stateTimerSec: napSec,
      mood: feel('sleepy'),
    };
  }

  // Pick a botanical/rug destination or short 2–5 tile local hop
  let path: WorldPoint[] = [];
  let pendingAnchorId: string | null = null;
  if (roll < 0.65 && favAnchors.length > 0) {
    const [dest, s2] = pickFrom(seed, favAnchors);
    seed = s2;
    path = findPath(grid, state.position, dest, { allowNearestReachable: true });
    pendingAnchorId = dest.id;
  }
  if (path.length === 0) {
    const local = findRandomLocalWalkable(grid, state.position, seed, 2, 5, 10);
    seed = local.seed;
    path = local.path;
    pendingAnchorId = null;
  }

  if (path.length > 0) {
    const [hopsRoll, s2] = randRange(seed, 2, 4.99);
    return {
      ...state,
      seed: s2,
      routineState: 'hop',
      action: 'walk',
      path,
      hop: {
        hopsRemaining: Math.floor(hopsRoll),
        hopDurationSec: 0.38,
        hopElapsedSec: 0,
        peakArcZ: 0.36,
      },
      pendingAnchorId,
      pendingArrivalState: 'twitch',
      mood: feel('playful'),
    };
  }

  const [twitchSec, s2] = randRange(seed, 1.8, 4.2);
  return {
    ...state,
    seed: s2,
    routineState: 'twitch',
    action: 'idle',
    path: [],
    speed: 0,
    hop: null,
    stateTimerSec: twitchSec,
    subTimerSec: 0.8,
    mood: feel('curious'),
  };
}

function chooseFoxNext(state: PetAiState, grid: WalkGrid, anchors: readonly PetAnchorPoint[]): PetAiState {
  let seed = state.seed;
  const feel = (m: PetMood) => effectiveMood(state.lovedTimerSec, m);
  const walkableAnchors = anchorsForGrid(grid, anchors, 'walkable');
  const byId = new Map(walkableAnchors.map((a) => [a.id, a]));

  // Low energy -> curl up near lounge bookshelf or SW corner
  if (state.energy < 22) {
    const dens = ['lounge_bookshelf_front', 'lounge_sw_corner']
      .map((id) => byId.get(id))
      .filter((a): a is PetAnchorPoint => !!a);
    if (dens.length > 0) {
      const [den, s1] = pickFrom(seed, dens);
      seed = s1;
      const dist = Math.hypot(den.x - state.position.x, den.y - state.position.y);
      if (dist <= 1.4) {
        const [napSec, s2] = randRange(seed, 8, 14);
        return {
          ...state,
          seed: s2,
          routineState: 'nap',
          action: 'sleep',
          path: [],
          speed: 0,
          stateTimerSec: napSec,
          mood: feel('sleepy'),
        };
      }
      const path = findPath(grid, state.position, den, { allowNearestReachable: true });
      if (path.length > 0) {
        return {
          ...state,
          seed,
          routineState: 'walk',
          action: 'walk',
          path,
          pendingAnchorId: den.id,
          pendingArrivalState: 'nap',
          mood: feel('sleepy'),
        };
      }
    }
    const [napSec, s1] = randRange(seed, 8, 14);
    return {
      ...state,
      seed: s1,
      routineState: 'nap',
      action: 'sleep',
      path: [],
      speed: 0,
      stateTimerSec: napSec,
      mood: feel('sleepy'),
    };
  }

  // Advance around the ordered perimeter ring (20% chance to reverse direction at corners)
  let patrolDirection = state.patrolDirection;
  const [flipRoll, s1] = random(seed);
  seed = s1;
  if (flipRoll < 0.2) patrolDirection = patrolDirection === 1 ? -1 : 1;

  const ringAnchors = FOX_PERIMETER_RING.map((id) => byId.get(id)).filter((a): a is PetAnchorPoint => !!a);
  const [gaitRoll, s2] = random(seed);
  seed = s2;
  const isDart = gaitRoll >= 0.6; // 60% walk patrol, 40% quick playful dart

  if (ringAnchors.length > 0) {
    let idx = ringAnchors.findIndex((a) => a.id === state.lastAnchorId);
    if (idx < 0) {
      // Find closest perimeter node to join the ring
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < ringAnchors.length; i++) {
        const d = Math.hypot(ringAnchors[i]!.x - state.position.x, ringAnchors[i]!.y - state.position.y);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      idx = bestIdx;
    } else {
      idx = (idx + patrolDirection + ringAnchors.length) % ringAnchors.length;
    }
    const dest = ringAnchors[idx]!;
    let path = findPath(grid, state.position, dest, { allowNearestReachable: true });
    if (isDart && path.length > 6) {
      // Quick 3-6 tile burst along the patrol leg
      const [burstLen, s3] = randRange(seed, 3, 6.99);
      seed = s3;
      path = path.slice(0, Math.floor(burstLen));
    }
    if (path.length > 0) {
      const arrivedAtNode = Math.hypot(path.at(-1)!.x - dest.x, path.at(-1)!.y - dest.y) <= 1.2;
      return {
        ...state,
        seed,
        patrolDirection,
        routineState: isDart ? 'dart' : 'walk',
        action: 'walk',
        path,
        pendingAnchorId: arrivedAtNode ? dest.id : null,
        pendingArrivalState: 'idle',
        mood: feel(isDart ? 'playful' : 'curious'),
      };
    }
  }

  // Fallback for custom grids without Sunlit perimeter anchors
  const local = findRandomLocalWalkable(grid, state.position, seed, 3, 6, 12);
  seed = local.seed;
  if (local.path.length > 0) {
    return {
      ...state,
      seed,
      patrolDirection,
      routineState: isDart ? 'dart' : 'walk',
      action: 'walk',
      path: local.path,
      pendingAnchorId: null,
      pendingArrivalState: 'idle',
      mood: feel(isDart ? 'playful' : 'curious'),
    };
  }

  const [idleSec, s3] = randRange(seed, 1.6, 3.4);
  return {
    ...state,
    seed: s3,
    patrolDirection,
    routineState: 'idle',
    action: 'idle',
    stateTimerSec: idleSec,
    mood: feel('curious'),
  };
}

function decideNext(state: PetAiState, ctx: PetStepContext): PetAiState {
  const anchors = ctx.anchors ?? SUNLIT_PET_ANCHORS;
  switch (state.species) {
    case 'cat':
      return chooseCatNext(state, ctx.grid, anchors);
    case 'dog':
    case 'shiba':
      return chooseDogOrShibaNext(state, ctx.grid, ctx.players, anchors);
    case 'owl':
      return chooseOwlNext(state, ctx.grid, anchors);
    case 'bunny':
      return chooseBunnyNext(state, ctx.grid, anchors);
    case 'fox':
      return chooseFoxNext(state, ctx.grid, anchors);
  }
}

function onGroundArrival(state: PetAiState, ctx: PetStepContext): PetAiState {
  const anchors = ctx.anchors ?? SUNLIT_PET_ANCHORS;
  const anchor = state.pendingAnchorId
    ? anchors.find((a) => a.id === state.pendingAnchorId) ?? null
    : null;
  const feel = (m: PetMood) => effectiveMood(state.lovedTimerSec, m);
  let seed = state.seed;

  const base: PetAiState = {
    ...state,
    path: [],
    speed: 0,
    hop: null,
    arcOffsetZ: 0,
    position: { x: state.position.x, y: state.position.y, z: state.groundZ },
    called: false,
    pendingAnchorId: null,
    pendingArrivalState: null,
    lastAnchorId: state.pendingAnchorId ?? state.lastAnchorId,
    facing: anchor ? anchor.facing : state.facing,
  };

  if (state.called) {
    const [waitSec, s1] = randRange(seed, 3.5, 5.0);
    return {
      ...base,
      seed: s1,
      routineState: 'idle',
      action: 'idle',
      stateTimerSec: waitSec,
      mood: feel('happy'),
    };
  }

  // Dog / Shiba greeting arrival
  if (state.pendingArrivalState === 'greet' && state.followingPlayerId) {
    const player = ctx.players.find((p) => p.id === state.followingPlayerId);
    const [greetSec, s1] = randRange(seed, 3.0, 5.5);
    return {
      ...base,
      seed: s1,
      routineState: 'greet',
      action: 'idle',
      facing: player
        ? velocityToDirection8(player.position.x - base.position.x, player.position.y - base.position.y, base.facing)
        : base.facing,
      followHops: base.followHops + 1,
      stateTimerSec: greetSec,
      mood: feel('playful'),
    };
  }

  // Cat sunspot arrival -> 65% nap, 35% groom
  if (state.species === 'cat' && (state.pendingArrivalState === 'nap' || anchor?.tags.includes('sunspot'))) {
    const [roll, s1] = random(seed);
    seed = s1;
    if (state.pendingArrivalState === 'nap' || roll < 0.65) {
      const [napSec, s2] = randRange(seed, 12, 22);
      return {
        ...base,
        seed: s2,
        routineState: 'nap',
        action: 'sleep',
        stateTimerSec: napSec,
        mood: feel('sleepy'),
      };
    }
    const [groomSec, s2] = randRange(seed, 3.5, 5.5);
    return {
      ...base,
      seed: s2,
      routineState: 'groom',
      action: 'idle',
      stateTimerSec: groomSec,
      mood: feel('happy'),
    };
  }

  // Fox arrival at den for nap or perimeter corner scout
  if (state.species === 'fox') {
    if (state.pendingArrivalState === 'nap') {
      const [napSec, s1] = randRange(seed, 8, 14);
      return {
        ...base,
        seed: s1,
        routineState: 'nap',
        action: 'sleep',
        stateTimerSec: napSec,
        mood: feel('sleepy'),
      };
    }
    const [scoutSec, s1] = randRange(seed, 1.6, 3.4);
    const [scoutDir, s2] = pickFrom(s1, FOX_SCOUT_DIRECTIONS);
    return {
      ...base,
      seed: s2,
      routineState: 'idle',
      action: 'idle',
      facing: scoutDir,
      stateTimerSec: scoutSec,
      mood: feel('curious'),
    };
  }

  // Bunny arrival -> twitch pause
  if (state.species === 'bunny') {
    const [twitchSec, s1] = randRange(seed, 1.8, 4.2);
    const [earTick, s2] = randRange(s1, 0.7, 1.3);
    return {
      ...base,
      seed: s2,
      routineState: 'twitch',
      action: 'idle',
      stateTimerSec: twitchSec,
      subTimerSec: earTick,
      mood: feel('curious'),
    };
  }

  // Owl ground hop arrival -> brief ground idle before flying back up
  if (state.species === 'owl') {
    const [idleSec, s1] = randRange(seed, 2.5, 4.5);
    return {
      ...base,
      seed: s1,
      routineState: 'idle',
      action: 'idle',
      stateTimerSec: idleSec,
      mood: feel('curious'),
    };
  }

  // Dog / Shiba / Cat general arrival -> brief idle pause
  const [idleSec, s1] = randRange(seed, 1.8, 3.8);
  return {
    ...base,
    seed: s1,
    routineState: 'idle',
    action: 'idle',
    stateTimerSec: idleSec,
    mood: feel('happy'),
  };
}

function speciesSpeedSpec(state: PetAiState): { targetSpeed: number; accel: number; energyCost: number } {
  if (state.called) {
    switch (state.species) {
      case 'cat': return { targetSpeed: 1.9, accel: 5.5, energyCost: 0.45 };
      case 'dog': return { targetSpeed: 2.7, accel: 7.5, energyCost: 0.55 };
      case 'shiba': return { targetSpeed: 2.55, accel: 7.5, energyCost: 0.55 };
      case 'fox': return { targetSpeed: 2.5, accel: 8.5, energyCost: 0.55 };
      case 'bunny': return { targetSpeed: 2.2, accel: 9.0, energyCost: 0.5 };
      case 'owl': return { targetSpeed: 1.5, accel: 6.0, energyCost: 0.45 };
    }
  }
  switch (state.species) {
    case 'cat':
      return { targetSpeed: 0.85, accel: 4.2, energyCost: 0.35 };
    case 'dog':
      return {
        targetSpeed: state.pendingArrivalState === 'greet' ? 2.4 : 1.85,
        accel: 6.8,
        energyCost: 0.55,
      };
    case 'shiba':
      return {
        targetSpeed: state.pendingArrivalState === 'greet' ? 2.25 : 1.65,
        accel: 7.2,
        energyCost: 0.52,
      };
    case 'fox':
      return state.routineState === 'dart'
        ? { targetSpeed: 2.95, accel: 8.5, energyCost: 0.72 }
        : { targetSpeed: 1.35, accel: 7.5, energyCost: 0.48 };
    case 'bunny':
      return { targetSpeed: 1.55, accel: 9.0, energyCost: 0.48 };
    case 'owl':
      return { targetSpeed: 1.05, accel: 6.0, energyCost: 0.4 };
  }
}

function stepFlight(state: PetAiState, dt: number, ctx: PetStepContext): PetAiState {
  const flight = state.flight!;
  const elapsedSec = Math.min(flight.durationSec, flight.elapsedSec + dt);
  const t = clamp(elapsedSec / flight.durationSec, 0, 1);
  const s = t * t * (3 - 2 * t);
  const x = lerp(flight.from.x, flight.to.x, s);
  const y = lerp(flight.from.y, flight.to.y, s);
  const linearZ = lerp(flight.from.z, flight.to.z, s);
  const arcOffsetZ = 4 * flight.peakArcZ * t * (1 - t);
  const depthBaseZ = lerp(flight.fromDepthBaseZ, flight.toDepthBaseZ, s);
  const facing = velocityToDirection8(flight.to.x - flight.from.x, flight.to.y - flight.from.y, state.facing);
  const energy = Math.max(0, state.energy - 0.55 * dt);

  if (t < 1) {
    return {
      ...state,
      position: { x, y, z: linearZ + arcOffsetZ },
      groundZ: linearZ,
      arcOffsetZ,
      depthBaseZ,
      isPerched: false,
      facing,
      routineState: 'flutter',
      action: 'walk',
      subAnimPhase: (elapsedSec * 6.5) % 1,
      energy,
      flight: { ...flight, elapsedSec },
    };
  }

  // Land cleanly on target perch or walkable floor
  const anchors = ctx.anchors ?? SUNLIT_PET_ANCHORS;
  const landedAnchor = flight.targetAnchorId
    ? anchors.find((a) => a.id === flight.targetAnchorId) ?? null
    : null;
  const feel = (m: PetMood) => effectiveMood(state.lovedTimerSec, m);

  if (flight.landingIsPerch) {
    const [perchSec, s1] = randRange(state.seed, 5.5, 13.0);
    const [lookSec, s2] = randRange(s1, 2.2, 3.8);
    const wantsNap = energy < 30;
    const [napSec, s3] = wantsNap ? randRange(s2, 8, 14) : [perchSec, s2];
    const routine: PetRoutineState = wantsNap ? 'nap' : 'perch';
    return {
      ...state,
      seed: s3,
      position: { ...flight.to },
      groundZ: flight.to.z,
      arcOffsetZ: 0,
      depthBaseZ: flight.toDepthBaseZ,
      isPerched: true,
      perchAnchorId: flight.targetAnchorId,
      lastAnchorId: flight.targetAnchorId,
      pendingAnchorId: null,
      pendingArrivalState: null,
      facing: landedAnchor ? landedAnchor.facing : facing,
      routineState: routine,
      action: actionForRoutine(routine),
      speed: 0,
      flight: null,
      called: false,
      stateTimerSec: napSec,
      subTimerSec: lookSec,
      subAnimPhase: 0,
      energy,
      mood: feel(wantsNap ? 'sleepy' : 'curious'),
    };
  }

  const [groundIdleSec, s1] = randRange(state.seed, 2.5, 4.5);
  return {
    ...state,
    seed: s1,
    position: { ...flight.to },
    groundZ: flight.to.z,
    arcOffsetZ: 0,
    depthBaseZ: flight.toDepthBaseZ,
    isPerched: false,
    perchAnchorId: null,
    lastAnchorId: flight.targetAnchorId,
    pendingAnchorId: null,
    pendingArrivalState: null,
    facing: landedAnchor ? landedAnchor.facing : facing,
    routineState: 'idle',
    action: 'idle',
    speed: 0,
    flight: null,
    called: false,
    stateTimerSec: state.called ? 4.0 : groundIdleSec,
    subAnimPhase: 0,
    energy,
    mood: feel(state.called ? 'happy' : 'curious'),
  };
}

/** Pure, deterministic step function advancing a pet's species-specific routine by `dtSeconds`. */
export function stepPetAi(state: PetAiState, dtSeconds: number, ctx: PetStepContext): PetAiState {
  if (!(dtSeconds > 0)) return state;
  const dt = Math.min(0.25, dtSeconds);

  // Dying pet: horizontal position frozen; airborne pets settle smoothly to groundZ within 0.15s.
  if (state.routineState === 'dying') {
    if (state.arcOffsetZ <= 0) return state;
    const nextTimer = Math.max(0, state.stateTimerSec - dt);
    const nextArc = nextTimer <= 0
      ? 0
      : state.dyingInitialArcZ * (nextTimer / DYING_SETTLE_SECONDS);
    return {
      ...state,
      stateTimerSec: nextTimer,
      arcOffsetZ: nextArc,
      position: { x: state.position.x, y: state.position.y, z: state.groundZ + nextArc },
    };
  }

  const next: PetAiState = { ...state };

  // Countdown loved glow
  if (next.lovedTimerSec > 0) {
    next.lovedTimerSec = Math.max(0, next.lovedTimerSec - dt);
    if (next.lovedTimerSec === 0 && next.mood === 'loved') {
      next.mood = next.routineState === 'nap' ? 'sleepy' : 'happy';
    }
  }

  // Active parabolic owl flight bypasses walkable-tile checks cleanly
  if (next.flight) {
    return stepFlight(next, dt, ctx);
  }

  // Perched owl bypasses ground furniture unstick checks
  if (next.isPerched) {
    const isNap = next.routineState === 'nap';
    const gain = isNap ? 1.8 : 0.18;
    next.energy = Math.min(100, next.energy + gain * dt);
    next.subAnimPhase = (next.subAnimPhase + dt * (isNap ? 0.3 : 0.5)) % 1;
    next.stateTimerSec -= dt;

    if (!isNap && next.routineState === 'perch') {
      next.subTimerSec -= dt;
      if (next.subTimerSec <= 0) {
        const [newDir, s1] = pickFrom(next.seed, OWL_LOOK_DIRECTIONS);
        const [lookSec, s2] = randRange(s1, 2.2, 3.8);
        next.facing = newDir;
        next.seed = s2;
        next.subTimerSec = lookSec;
      }
    }

    if (next.stateTimerSec <= 0 || (isNap && next.energy >= 95)) {
      return decideNext(next, ctx);
    }
    return next;
  }

  // Ground furniture unstick guard: if furniture was placed under a grounded pet, slide to nearestWalkable
  if (!isWalkable(ctx.grid, Math.floor(next.position.x), Math.floor(next.position.y), next.position.z)) {
    const free = nearestWalkable(ctx.grid, next.position.x, next.position.y, next.position.z);
    if (!free) return next;
    return {
      ...next,
      position: free,
      groundZ: free.z,
      arcOffsetZ: 0,
      depthBaseZ: free.z,
      path: [],
      speed: 0,
      hop: null,
      called: false,
      routineState: 'idle',
      action: 'idle',
      stateTimerSec: 0.35,
    };
  }

  const isGroundMoving =
    next.routineState === 'walk' ||
    next.routineState === 'prowl' ||
    next.routineState === 'trot' ||
    next.routineState === 'hop' ||
    next.routineState === 'dart';

  // Stationary grounded states: idle, nap, groom, twitch, greet, loved
  if (!isGroundMoving) {
    const isNap = next.routineState === 'nap';
    const energyGain = isNap ? 1.8 : 0.16;
    next.energy = Math.min(100, next.energy + energyGain * dt);
    next.stateTimerSec -= dt;

    // Species micro-animation phase & interactive stationary behaviors
    if (next.routineState === 'greet') {
      next.subAnimPhase = (next.subAnimPhase + dt * 2.2) % 1;
      const bounceZ = 0.22 * Math.abs(Math.sin(next.subAnimPhase * Math.PI));
      next.arcOffsetZ = bounceZ;
      next.position = { x: next.position.x, y: next.position.y, z: next.groundZ + bounceZ };

      const targetPlayer = next.followingPlayerId
        ? ctx.players.find((p) => p.id === next.followingPlayerId)
        : undefined;
      if (targetPlayer) {
        next.facing = velocityToDirection8(
          targetPlayer.position.x - next.position.x,
          targetPlayer.position.y - next.position.y,
          next.facing,
        );
        const dist = Math.hypot(
          targetPlayer.position.x - next.position.x,
          targetPlayer.position.y - next.position.y,
        );
        if (dist > 3.2 && next.energy > 35 && next.followHops < 2) {
          const offset = findPoliteOffsetTile(ctx.grid, next.position, targetPlayer.position);
          if (offset) {
            const path = findPath(ctx.grid, next.position, offset, { allowNearestReachable: true });
            if (path.length > 0) {
              return {
                ...next,
                routineState: 'trot',
                action: 'walk',
                path,
                arcOffsetZ: 0,
                position: { x: next.position.x, y: next.position.y, z: next.groundZ },
                pendingArrivalState: 'greet',
                mood: effectiveMood(next.lovedTimerSec, 'playful'),
              };
            }
          }
        }
      }
    } else if (next.routineState === 'loved') {
      next.subAnimPhase = (next.subAnimPhase + dt * 3.0) % 1;
      next.arcOffsetZ = 0;
      next.position = { x: next.position.x, y: next.position.y, z: next.groundZ };
    } else if (next.routineState === 'groom') {
      next.subAnimPhase = (next.subAnimPhase + dt * 1.2) % 1;
    } else if (next.routineState === 'twitch') {
      // Ear-twitch pulse every 1.1-1.8s
      next.subTimerSec -= dt;
      if (next.subTimerSec <= 0) {
        const [tick, s1] = randRange(next.seed, 1.1, 1.8);
        const [glanceRoll, s2] = random(s1);
        next.seed = s2;
        next.subTimerSec = tick;
        next.subAnimPhase = 0;
        if (glanceRoll < 0.45) {
          const [dir, s3] = pickFrom(next.seed, BUNNY_GLANCE_DIRECTIONS);
          next.facing = dir;
          next.seed = s3;
        }
      } else {
        next.subAnimPhase = Math.min(0.99, next.subAnimPhase + dt);
      }
    } else {
      next.subAnimPhase = (next.subAnimPhase + dt * (isNap ? 0.3 : 0.6)) % 1;
    }

    const napDone = isNap && (next.energy >= 95 || (next.stateTimerSec <= 0 && next.energy >= 55));

    // Cat transitions from nap -> groom before deciding next destination
    if (next.species === 'cat' && napDone) {
      const [groomSec, s1] = randRange(next.seed, 2.5, 4.0);
      return {
        ...next,
        seed: s1,
        routineState: 'groom',
        action: 'idle',
        stateTimerSec: groomSec,
        mood: effectiveMood(next.lovedTimerSec, 'happy'),
      };
    }

    if ((!isNap && next.stateTimerSec <= 0) || napDone) {
      if (next.routineState === 'greet') {
        next.arcOffsetZ = 0;
        next.position = { x: next.position.x, y: next.position.y, z: next.groundZ };
        next.followingPlayerId = null;
        next.followHops = 0;
      }
      return decideNext(next, ctx);
    }

    return next;
  }

  // Ground locomotion: guard against newly placed furniture blocking the remaining path
  if (next.path.length === 0) {
    return onGroundArrival(next, ctx);
  }
  if (next.path.some((wp) => !isWalkable(ctx.grid, Math.floor(wp.x), Math.floor(wp.y), wp.z))) {
    return {
      ...next,
      path: [],
      speed: 0,
      hop: null,
      arcOffsetZ: 0,
      position: { x: next.position.x, y: next.position.y, z: next.groundZ },
      called: false,
      routineState: 'idle',
      action: 'idle',
      stateTimerSec: 0.35,
    };
  }

  const { targetSpeed, accel, energyCost } = speciesSpeedSpec(next);
  const rem = remainingPathLength(next.position, next.path);
  let wanted = Math.min(targetSpeed, 0.35 + rem * 2.0);

  // Rhythmic hop bursts for bunny and ground-hopping owl
  let hop = next.hop ? { ...next.hop } : null;
  let arcOffsetZ = 0;
  let burstFinished = false;

  if (next.routineState === 'hop' && hop) {
    hop.hopElapsedSec += dt;
    while (hop.hopElapsedSec >= hop.hopDurationSec) {
      hop.hopElapsedSec -= hop.hopDurationSec;
      hop.hopsRemaining -= 1;
      if (hop.hopsRemaining <= 0) {
        burstFinished = true;
        hop = null;
        break;
      }
    }
    if (hop) {
      const hopT = clamp(hop.hopElapsedSec / hop.hopDurationSec, 0, 1);
      const hopSin = Math.sin(Math.PI * hopT);
      arcOffsetZ = hop.peakArcZ * hopSin;
      wanted *= 0.35 + 0.65 * hopSin;
      next.subAnimPhase = hopT;
    }
  } else {
    const phaseRate = next.routineState === 'dart' ? 2.4 : 1.1;
    next.subAnimPhase = (next.subAnimPhase + dt * phaseRate) % 1;
  }

  next.speed += (wanted - next.speed) * (1 - Math.exp(-accel * dt));
  const step = stepPathFollower(next.position, next.path, dt, ctx.grid, next.speed);
  const groundZ = step.position.z;
  next.groundZ = groundZ;
  next.depthBaseZ = groundZ;
  next.arcOffsetZ = step.arrived || burstFinished ? 0 : arcOffsetZ;
  next.position = { x: step.position.x, y: step.position.y, z: groundZ + next.arcOffsetZ };
  next.path = step.remainingPath;
  next.hop = step.arrived ? null : hop;

  if (Math.hypot(step.velocity.vx, step.velocity.vy) > 0.05) {
    next.facing = step.facing;
  }
  next.energy = Math.max(0, next.energy - energyCost * dt);

  if (step.arrived) {
    return onGroundArrival(next, ctx);
  }

  // Bunny finishes a rhythmic hop burst -> brief ear-twitch pause before resuming remaining path
  if (burstFinished && next.species === 'bunny') {
    const [twitchSec, s1] = randRange(next.seed, 1.8, 3.6);
    const [earTick, s2] = randRange(s1, 0.7, 1.3);
    return {
      ...next,
      seed: s2,
      routineState: 'twitch',
      action: 'idle',
      speed: 0,
      hop: null,
      arcOffsetZ: 0,
      position: { x: next.position.x, y: next.position.y, z: next.groundZ },
      stateTimerSec: twitchSec,
      subTimerSec: earTick,
      mood: effectiveMood(next.lovedTimerSec, 'curious'),
    };
  }

  // Owl finishes ground hop burst -> brief idle before fluttering back up
  if (burstFinished && next.species === 'owl') {
    const [idleSec, s1] = randRange(next.seed, 2.2, 4.0);
    return {
      ...next,
      seed: s1,
      routineState: 'idle',
      action: 'idle',
      path: [],
      speed: 0,
      hop: null,
      arcOffsetZ: 0,
      position: { x: next.position.x, y: next.position.y, z: next.groundZ },
      stateTimerSec: idleSec,
      mood: effectiveMood(next.lovedTimerSec, 'curious'),
    };
  }

  return next;
}

/** Projects pure AI simulation state + store metadata into an engine `PetEntity`. */
export function toPetEntity(
  state: PetAiState,
  meta: {
    name: string;
    variant: string;
    palette: PetPalette;
    animPhaseOffset?: number;
    heartBurstAtMs?: number;
    deathStage?: PetDeathStage;
    deathElapsedMs?: number;
  },
): PetEntity {
  return {
    id: state.id,
    name: meta.name,
    species: state.species,
    variant: meta.variant,
    palette: meta.palette,
    mood: state.mood,
    routineState: state.routineState,
    position: { ...state.position },
    groundZ: state.groundZ,
    arcOffsetZ: state.arcOffsetZ,
    depthBaseZ: state.depthBaseZ,
    isPerched: state.isPerched,
    facing: state.facing,
    action: state.action,
    animPhaseOffset: meta.animPhaseOffset ?? ((Math.abs(seedOf(state.id)) % 1000) / 1000) * 4,
    subAnimPhase: state.subAnimPhase,
    heartBurstAtMs: meta.heartBurstAtMs,
    deathStage: meta.deathStage,
    deathElapsedMs: meta.deathElapsedMs,
  };
}
