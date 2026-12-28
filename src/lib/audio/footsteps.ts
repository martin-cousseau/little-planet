/**
 * LIT-79 Phase 2 — Spatial stride-synced footsteps & elevation surface classifier.
 *
 * Stride semantics match `advanceWalkCycle` in `src/engine/pathfinding.ts`:
 * - Accumulates horizontal ground distance while `isMoving` is true.
 * - Ignores teleports where a single-frame delta exceeds `MAX_STRIDE_STEP_TILES` (2 tiles).
 * - Resets accumulated distance to 0 when the actor is idle.
 * - Emits one footstep whenever `Math.floor(distanceTiles / FOOTSTEP_STRIDE_TILES)` advances,
 *   where `FOOTSTEP_STRIDE_TILES = WALK_STRIDE_TILES_PER_FRAME * 2` (1.3 tiles = one footfall
 *   every two walk-cycle frames, corresponding to contact phases 1 and 3 of the 4-frame cycle).
 * - Alternates `'left'` and `'right'` feet (±5% pitch) with a 140 ms per-actor minimum interval.
 */
import {
  getElevationAt,
  MAX_STRIDE_STEP_TILES,
  WALK_STRIDE_TILES_PER_FRAME,
  type WalkGrid,
} from '@/engine/pathfinding';
import { findCatalogItem } from '@/features/build/catalog';
import { rotatedSize, type Placed } from '@/features/build/placement';
import type { SynthRecipe } from './synthSfx';
import type {
  FootSide,
  FootstepSoundId,
  FootstepSurface,
  PlayingSound,
  SoundId,
  SoundOptions,
  StairDirection,
  WorldPosition,
} from './types';

/** Ground distance between consecutive footfalls: 2 walk frames = 1.3 tiles. */
export const FOOTSTEP_STRIDE_TILES = WALK_STRIDE_TILES_PER_FRAME * 2;

/** Minimum interval between emitted footsteps for the same actor (ms). */
export const FOOTSTEP_MIN_INTERVAL_MS = 140;

/** Elevation tolerance when checking whether a placed floor-layer rug sits under an actor. */
const FLOOR_RUG_Z_TOLERANCE = 0.5;

/** Vertical delta threshold (in elevation steps) for stair ascent/descent pitch shift. */
const STAIR_DZ_EPSILON = 0.01;

export const FOOTSTEP_SOUND_BY_SURFACE: Readonly<Record<FootstepSurface, FootstepSoundId>> = Object.freeze({
  wood: 'step.wood',
  mezzanine_wood: 'step.mezzanine_wood',
  stairs: 'step.stairs',
  stone: 'step.stone',
  rug: 'step.rug',
});

/**
 * Classifies the walking surface under `position` using the real hub walk grid
 * (`SUNLIT_ELEVATION` / `SUNLIT_STAIRS`) and placed floor-layer rugs.
 *
 * Priority order (plan §3.1):
 * 1. Placed floor-layer rug (`item.layer === 'floor'`) covering `(floor(x), floor(y))` at matching floor height.
 * 2. Stair tile (`tile.stairSlope` defined).
 * 3. Mezzanine loft floorboards (`z >= 4.0`, e.g. `4.899`).
 * 4. Built-in lounge rug zone (`z >= 0.74`, e.g. `0.754`–`0.772`).
 * 5. Raised lounge wood platform & entrance steps (`z >= 0.30`, e.g. `0.343` / `0.686`).
 * 6. Conservatory stone/tile inlay strips (`z >= 0.04`, e.g. `0.049` / `0.059`).
 * 7. Main honey-oak atrium floorboards (`0.0`).
 */
export function resolveFootstepSurface(
  grid: WalkGrid,
  placements: readonly Placed[],
  position: WorldPosition,
): FootstepSurface {
  const x = Number.isFinite(position.x) ? position.x : 0;
  const y = Number.isFinite(position.y) ? position.y : 0;
  const tx = Math.floor(x);
  const ty = Math.floor(y);
  const tile = grid.tiles[ty]?.[tx];
  const z =
    typeof position.z === 'number' && Number.isFinite(position.z)
      ? position.z
      : getElevationAt(grid, x, y);

  for (const placed of placements) {
    const item = findCatalogItem(placed.catalog_item_id);
    if (!item || item.layer !== 'floor') continue;
    const { width, depth } = rotatedSize(item, placed.rotation);
    if (
      tx >= placed.tile_x &&
      tx < placed.tile_x + width &&
      ty >= placed.tile_y &&
      ty < placed.tile_y + depth &&
      Math.abs(z - placed.elevation) <= FLOOR_RUG_Z_TOLERANCE
    ) {
      return 'rug';
    }
  }

  if (tile?.stairSlope) return 'stairs';
  if (z >= 4.0) return 'mezzanine_wood';
  if (z >= 0.74) return 'rug';
  if (z >= 0.3) return 'wood';
  if (z >= 0.04) return 'stone';
  return 'wood';
}

// --- Procedural surface recipes (plan §2.2) --------------------------------

function footPitch(options: SoundOptions, extra = 1): number {
  const side = options.foot === 'left' ? 0.95 : options.foot === 'right' ? 1.05 : 1;
  const custom =
    typeof options.pitch === 'number' && Number.isFinite(options.pitch)
      ? Math.min(2, Math.max(0.5, options.pitch))
      : 1;
  return side * extra * custom;
}

const stepWood: SynthRecipe = (v, at, options) => {
  const p = footPitch(options) * v.jitter(0.02);
  v.noiseBurst({
    kind: 'pink',
    at,
    filter: 'bandpass',
    freq: 420 * p,
    q: 2.2,
    peak: 0.14,
    attack: 0.003,
    decay: 0.062,
    to: v.output,
  });
  v.tone({
    type: 'sine',
    at,
    freq: [[0, 135 * p], [0.045, 72 * p]],
    peak: 0.13,
    attack: 0.003,
    decay: 0.052,
    to: v.output,
  });
};

const stepMezzanineWood: SynthRecipe = (v, at, options) => {
  const p = footPitch(options) * v.jitter(0.02);
  // Base oak step plus hollow resonant upper-loft floorboard formant (240 Hz, Q 4.5).
  v.noiseBurst({
    kind: 'pink',
    at,
    filter: 'bandpass',
    freq: 420 * p,
    q: 2.2,
    peak: 0.13,
    attack: 0.003,
    decay: 0.065,
    to: v.output,
  });
  v.noiseBurst({
    kind: 'pink',
    at,
    filter: 'bandpass',
    freq: 240 * p,
    q: 4.5,
    peak: 0.15,
    attack: 0.004,
    decay: 0.081,
    to: v.output,
  });
  v.tone({
    type: 'sine',
    at,
    freq: [[0, 135 * p], [0.055, 72 * p]],
    peak: 0.13,
    attack: 0.003,
    decay: 0.072,
    to: v.output,
  });
};

const stepStairs: SynthRecipe = (v, at, options) => {
  const dirShift =
    options.stairDirection === 'up' ? 1.04 : options.stairDirection === 'down' ? 0.96 : 1;
  const p = footPitch(options, dirShift) * v.jitter(0.02);
  v.noiseBurst({
    kind: 'pink',
    at,
    filter: 'bandpass',
    freq: 620 * p,
    q: 2.6,
    peak: 0.15,
    attack: 0.002,
    decay: 0.072,
    to: v.output,
  });
  v.tone({
    type: 'triangle',
    at,
    freq: [[0, 175 * p], [0.055, 95 * p]],
    peak: 0.12,
    attack: 0.002,
    decay: 0.068,
    to: v.output,
  });
};

const stepStone: SynthRecipe = (v, at, options) => {
  const p = footPitch(options) * v.jitter(0.025);
  v.noiseBurst({
    kind: 'white',
    at,
    filter: 'highpass',
    freq: 1800 * p,
    q: 1.5,
    peak: 0.095,
    attack: 0.002,
    decay: 0.022,
    to: v.output,
  });
  v.tone({
    type: 'sine',
    at,
    freq: [[0, 1100 * p], [0.018, 760 * p]],
    peak: 0.09,
    attack: 0.001,
    decay: 0.024,
    to: v.output,
  });
};

const stepRug: SynthRecipe = (v, at, options) => {
  const p = footPitch(options) * v.jitter(0.025);
  v.noiseBurst({
    kind: 'brown',
    at,
    filter: 'lowpass',
    freq: 340 * p,
    q: 0.7,
    peak: 0.12,
    attack: 0.012,
    decay: 0.058,
    to: v.output,
  });
};

export const FOOTSTEP_RECIPES: Readonly<Record<FootstepSoundId, SynthRecipe>> = {
  'step.wood': stepWood,
  'step.mezzanine_wood': stepMezzanineWood,
  'step.stairs': stepStairs,
  'step.stone': stepStone,
  'step.rug': stepRug,
};

// --- Stride driver ---------------------------------------------------------

export interface FootstepPlayer {
  play(id: SoundId, options?: SoundOptions): PlayingSound | null;
  playSpatial(
    id: SoundId,
    position: WorldPosition,
    listener?: WorldPosition | null,
    options?: SoundOptions & { zoom?: number },
  ): PlayingSound | null;
}

export interface FootstepActorInput {
  id: string;
  isLocal: boolean;
  position: WorldPosition;
  /** Either pass `isMoving` directly or an engine `action` (`'walk'` counts as moving). */
  isMoving?: boolean;
  action?: string;
}

export interface FootstepFrameInput {
  grid: WalkGrid;
  placements?: readonly Placed[];
  actors: readonly FootstepActorInput[];
  nowMs: number;
  zoom?: number;
}

export interface FootstepEvent {
  actorId: string;
  isLocal: boolean;
  surface: FootstepSurface;
  soundId: FootstepSoundId;
  foot: FootSide;
  stairDirection: StairDirection;
  position: WorldPosition;
  dz: number;
}

interface ActorStrideState {
  x: number;
  y: number;
  z: number;
  distanceTiles: number;
  lastStepMs: number;
  emittedCount: number;
}

/**
 * Per-frame footstep stride tracker for the local player and online/offline partner.
 * Local footsteps play centered (pan 0, gain 1); partner footsteps route through
 * `playSpatial` for distance attenuation, isometric panning, and cross-floor muffle.
 */
export class FootstepDriver {
  private readonly states = new Map<string, ActorStrideState>();

  constructor(private readonly player: FootstepPlayer) {}

  update(input: FootstepFrameInput): FootstepEvent[] {
    const { grid, actors, nowMs, zoom = 1 } = input;
    const placements = input.placements ?? [];
    const present = new Set<string>();
    const localActor = actors.find((actor) => actor.isLocal) ?? null;
    const listenerPos = localActor ? localActor.position : null;
    const emitted: FootstepEvent[] = [];

    for (const actor of actors) {
      present.add(actor.id);
      const x = Number.isFinite(actor.position.x) ? actor.position.x : 0;
      const y = Number.isFinite(actor.position.y) ? actor.position.y : 0;
      const z =
        typeof actor.position.z === 'number' && Number.isFinite(actor.position.z)
          ? actor.position.z
          : getElevationAt(grid, x, y);
      const isMoving = actor.isMoving ?? actor.action === 'walk';

      const prev = this.states.get(actor.id);
      if (!prev) {
        this.states.set(actor.id, {
          x,
          y,
          z,
          distanceTiles: 0,
          lastStepMs: -Infinity,
          emittedCount: 0,
        });
        continue;
      }

      if (!isMoving) {
        prev.x = x;
        prev.y = y;
        prev.z = z;
        prev.distanceTiles = 0;
        continue;
      }

      const step = Math.hypot(x - prev.x, y - prev.y);
      const dz = z - prev.z;
      prev.x = x;
      prev.y = y;
      prev.z = z;

      // Ignore teleports (matching advanceWalkCycle semantics).
      if (step > MAX_STRIDE_STEP_TILES) continue;

      const prevStride = Math.floor((prev.distanceTiles + 1e-9) / FOOTSTEP_STRIDE_TILES);
      const nextDistance = prev.distanceTiles + step;
      const nextStride = Math.floor((nextDistance + 1e-9) / FOOTSTEP_STRIDE_TILES);
      prev.distanceTiles = nextDistance;

      if (nextStride <= prevStride) continue;
      if (nowMs - prev.lastStepMs < FOOTSTEP_MIN_INTERVAL_MS) continue;

      const foot: FootSide = prev.emittedCount % 2 === 0 ? 'left' : 'right';
      prev.lastStepMs = nowMs;
      prev.emittedCount += 1;

      const position: WorldPosition = { x, y, z };
      const surface = resolveFootstepSurface(grid, placements, position);
      const soundId = FOOTSTEP_SOUND_BY_SURFACE[surface];
      const stairDirection: StairDirection =
        surface === 'stairs'
          ? dz > STAIR_DZ_EPSILON
            ? 'up'
            : dz < -STAIR_DZ_EPSILON
              ? 'down'
              : 'flat'
          : 'flat';

      const options: SoundOptions = { foot, stairDirection };
      if (actor.isLocal || !listenerPos) {
        this.player.play(soundId, options);
      } else {
        this.player.playSpatial(soundId, position, listenerPos, { ...options, zoom });
      }

      emitted.push({
        actorId: actor.id,
        isLocal: actor.isLocal,
        surface,
        soundId,
        foot,
        stairDirection,
        position,
        dz,
      });
    }

    for (const id of this.states.keys()) {
      if (!present.has(id)) this.states.delete(id);
    }

    return emitted;
  }

  reset(): void {
    this.states.clear();
  }
}
