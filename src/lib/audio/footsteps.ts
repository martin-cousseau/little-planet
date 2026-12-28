/**
 * Spatial stride-synced wooden footsteps (LIT-79 / LIT-95).
 *
 * Every walking surface (main floor, raised platforms, mezzanine loft, stairs, stone inlay,
 * built-in lounge rug, and placed floor rugs) plays the unified crisp wooden `'step.wood'` recipe.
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
import type { Placed } from '@/features/build/placement';
import type { SynthRecipe } from './synthSfx';
import type {
  FootSide,
  FootstepSoundId,
  PlayingSound,
  SoundId,
  SoundOptions,
  WorldPosition,
} from './types';

/** Ground distance between consecutive footfalls: 2 walk frames = 1.3 tiles. */
export const FOOTSTEP_STRIDE_TILES = WALK_STRIDE_TILES_PER_FRAME * 2;

/** Minimum interval between emitted footsteps for the same actor (ms). */
export const FOOTSTEP_MIN_INTERVAL_MS = 140;

// --- Procedural wooden footstep recipe (plan §2.2) -------------------------

function footPitch(options: SoundOptions): number {
  const side = options.foot === 'left' ? 0.95 : options.foot === 'right' ? 1.05 : 1;
  const custom =
    typeof options.pitch === 'number' && Number.isFinite(options.pitch)
      ? Math.min(2, Math.max(0.5, options.pitch))
      : 1;
  return side * custom;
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

export const FOOTSTEP_RECIPES: Readonly<Record<FootstepSoundId, SynthRecipe>> = {
  'step.wood': stepWood,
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
  soundId: FootstepSoundId;
  foot: FootSide;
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
      const soundId: FootstepSoundId = 'step.wood';
      const options: SoundOptions = { foot };
      if (actor.isLocal || !listenerPos) {
        this.player.play(soundId, options);
      } else {
        this.player.playSpatial(soundId, position, listenerPos, { ...options, zoom });
      }

      emitted.push({
        actorId: actor.id,
        isLocal: actor.isLocal,
        soundId,
        foot,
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
