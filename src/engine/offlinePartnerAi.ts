import type { WorldPoint } from './isoMath';
import { stepOut } from './layout/reachability';
import { findPath, getElevationAt, isPathOpen, stepPathFollower, type WalkGrid } from './pathfinding';
import type { HubStation, StationId } from './sunlitHubLevel';
import type { CharacterAction, Direction8 } from './types';

export type OfflinePartnerMode = 'wander' | 'pause' | 'sleep';

export interface OfflinePartnerPose {
  position: WorldPoint;
  facing: Direction8;
  action: CharacterAction;
  mode: OfflinePartnerMode;
}

export interface OfflinePartnerAiOptions {
  position: WorldPoint;
  /** Places in the room that are worth a visit. */
  stations: readonly HubStation[];
  facing?: Direction8;
  /** Injectable PRNG for deterministic tests. */
  rng?: () => number;
}

/** Relaxed conservatory stroll speed — noticeably calmer than the active player. */
export const OFFLINE_PARTNER_SPEED_TILES_PER_SEC = 2.35;

const PAUSE_MIN_SEC = 3.0;
const PAUSE_MAX_SEC = 6.5;
const INITIAL_PAUSE_MIN_SEC = 1.4;
const INITIAL_PAUSE_MAX_SEC = 2.8;
const SLEEP_MIN_SEC = 10.0;
const SLEEP_MAX_SEC = 18.0;
const NAP_PROBABILITY = 0.35;
const STATION_PROBABILITY = 0.7;
const MIN_WANDER_DISTANCE = 3.0;

const LOOK_DIRECTIONS: readonly Direction8[] = ['SE', 'S', 'SW', 'E', 'W'];
const NAP_STATION_ID: StationId = 'living_nook';

function randomBetween(rng: () => number, min: number, max: number): number {
  return min + rng() * (max - min);
}

/**
 * Independent autonomous behavior for an offline partner.
 * Alternates between strolling to conservatory stations/walkable tiles,
 * pausing to look around, and napping in the cozy lounge with Zzz.
 * Completely decoupled from local player input.
 */
export class OfflinePartnerAi {
  private position: WorldPoint;
  private facing: Direction8;
  private mode: OfflinePartnerMode = 'pause';
  private path: WorldPoint[] = [];
  private timerSec: number;
  private lookTimerSec: number;
  private headingToNap = false;
  private paused = false;
  private lastStationId: StationId | null = null;
  private stations: readonly HubStation[];
  /** The grid of the last step. */
  private grid?: WalkGrid;
  private readonly rng: () => number;
  private walkableCache: { grid: WalkGrid; tiles: WorldPoint[] } | null = null;

  constructor(options: OfflinePartnerAiOptions) {
    this.rng = options.rng ?? Math.random;
    this.stations = options.stations;
    this.position = { ...options.position };
    this.facing = options.facing ?? 'SW';
    this.timerSec = randomBetween(this.rng, INITIAL_PAUSE_MIN_SEC, INITIAL_PAUSE_MAX_SEC);
    this.lookTimerSec = this.timerSec * 0.55;
  }

  get pose(): OfflinePartnerPose {
    return {
      position: { ...this.position },
      facing: this.facing,
      action: this.paused ? 'idle' : this.currentAction(),
      mode: this.paused ? 'pause' : this.mode,
    };
  }

  /** Pauses autonomous wandering/napping during partner interactions (e.g., kiss approach/hold). */
  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      this.mode = 'pause';
      this.path = [];
      this.headingToNap = false;
    } else {
      this.enterPause(1.8, 3.6);
    }
  }

  /** The room has been rearranged. */
  setStations(stations: readonly HubStation[]): void {
    this.stations = stations;
  }

  /** Turns the offline partner immediately (e.g., face-to-face lock during a kiss). */
  setFacing(facing: Direction8): void {
    this.facing = facing;
  }

  /** Keeps the AI anchored to the partner's live multiplayer pose for seamless disconnect handoff. */
  syncFromOnline(pose: { position: WorldPoint; facing: Direction8 }): void {
    this.position = { ...pose.position };
    this.facing = pose.facing;
    this.mode = 'pause';
    this.path = [];
    this.headingToNap = false;
    this.timerSec = randomBetween(this.rng, INITIAL_PAUSE_MIN_SEC, INITIAL_PAUSE_MAX_SEC);
    this.lookTimerSec = this.timerSec * 0.55;
  }

  step(dtSeconds: number, grid: WalkGrid): OfflinePartnerPose {
    if (this.paused) return this.pose;
    const dt = Math.max(0, dtSeconds);
    if (dt === 0) return this.pose;

    const aside = stepOut(grid, this.position, dt);
    if (aside) {
      // Something was put right here. Ends in a pause, like any other walk without a path.
      this.position = aside.position;
      this.facing = aside.facing;
      this.mode = 'wander';
      this.path = [];
      this.headingToNap = false;
      return this.pose;
    }
    if (grid !== this.grid) {
      this.grid = grid;
      const surfaceZ = getElevationAt(grid, this.position.x, this.position.y, this.position.z);
      if (Math.abs(surfaceZ - this.position.z) > 0.01) {
        this.position = { ...this.position, z: surfaceZ };
      }
      if (!isPathOpen(grid, this.position, this.path)) this.enterPause(0.4, 1.2);
    }

    if (this.mode === 'wander') {
      this.stepWander(dt, grid);
    } else if (this.mode === 'sleep') {
      this.timerSec -= dt;
      if (this.timerSec <= 0) {
        this.enterPause(1.5, 3.0);
      }
    } else {
      this.timerSec -= dt;
      this.lookTimerSec -= dt;
      if (this.lookTimerSec <= 0 && this.timerSec > 0.6) {
        this.facing = LOOK_DIRECTIONS[Math.floor(this.rng() * LOOK_DIRECTIONS.length)] ?? 'SW';
        this.lookTimerSec = this.timerSec + 1;
      }
      if (this.timerSec <= 0) {
        this.chooseNextActivity(grid);
      }
    }

    return this.pose;
  }

  private currentAction(): CharacterAction {
    if (this.mode === 'wander') return 'walk';
    if (this.mode === 'sleep') return 'sleep';
    return 'idle';
  }

  private enterPause(minSec = PAUSE_MIN_SEC, maxSec = PAUSE_MAX_SEC): void {
    this.mode = 'pause';
    this.path = [];
    this.headingToNap = false;
    this.timerSec = randomBetween(this.rng, minSec, maxSec);
    this.lookTimerSec = this.timerSec * 0.5;
  }

  private enterSleep(): void {
    this.mode = 'sleep';
    this.path = [];
    this.headingToNap = false;
    this.facing = this.rng() < 0.5 ? 'SE' : 'SW';
    this.timerSec = randomBetween(this.rng, SLEEP_MIN_SEC, SLEEP_MAX_SEC);
  }

  private stepWander(dt: number, grid: WalkGrid): void {
    if (this.path.length === 0) {
      if (this.headingToNap) this.enterSleep();
      else this.enterPause();
      return;
    }

    const step = stepPathFollower(
      this.position,
      this.path,
      dt,
      grid,
      OFFLINE_PARTNER_SPEED_TILES_PER_SEC,
    );
    this.position = step.position;
    if (step.velocity.vx !== 0 || step.velocity.vy !== 0) {
      this.facing = step.facing;
    }
    this.path = step.remainingPath;

    if (step.arrived) {
      if (this.headingToNap) this.enterSleep();
      else this.enterPause();
    }
  }

  private chooseNextActivity(grid: WalkGrid): void {
    const wantsNap = this.rng() < NAP_PROBABILITY;
    if (wantsNap) {
      const lounge = this.stations.find((s) => s.id === NAP_STATION_ID);
      if (lounge) {
        const dist = Math.hypot(lounge.x - this.position.x, lounge.y - this.position.y);
        if (dist <= 2.2) {
          this.enterSleep();
          return;
        }
        const path = findPath(grid, this.position, { x: lounge.x, y: lounge.y, z: lounge.z }, {
          allowNearestReachable: true,
        });
        if (path.length > 0) {
          this.mode = 'wander';
          this.path = path;
          this.headingToNap = true;
          this.lastStationId = lounge.id;
          return;
        }
      }
      // Fallback: nap right here if lounge is unreachable on a custom grid.
      this.enterSleep();
      return;
    }

    const target = this.pickWanderTarget(grid);
    if (!target) {
      this.enterPause();
      return;
    }
    const path = findPath(grid, this.position, target, { allowNearestReachable: true });
    if (path.length === 0) {
      this.enterPause();
      return;
    }
    this.mode = 'wander';
    this.path = path;
    this.headingToNap = false;
  }

  private pickWanderTarget(grid: WalkGrid): WorldPoint | null {
    if (this.rng() < STATION_PROBABILITY && this.stations.length > 0) {
      const candidates = this.stations.filter((s) => {
        if (s.id === this.lastStationId) return false;
        const tx = Math.floor(s.x);
        const ty = Math.floor(s.y);
        return Boolean(grid.tiles[ty]?.[tx]);
      });
      if (candidates.length > 0) {
        const picked = candidates[Math.floor(this.rng() * candidates.length)]!;
        this.lastStationId = picked.id;
        return { x: picked.x, y: picked.y, z: getElevationAt(grid, picked.x, picked.y, picked.z) };
      }
    }

    const walkable = this.getWalkableTiles(grid);
    if (walkable.length === 0) return null;
    for (let attempt = 0; attempt < 8; attempt++) {
      const tile = walkable[Math.floor(this.rng() * walkable.length)]!;
      const dist = Math.hypot(tile.x - this.position.x, tile.y - this.position.y);
      if (dist >= MIN_WANDER_DISTANCE) {
        this.lastStationId = null;
        return tile;
      }
    }
    this.lastStationId = null;
    return walkable[Math.floor(this.rng() * walkable.length)] ?? null;
  }

  private getWalkableTiles(grid: WalkGrid): WorldPoint[] {
    if (this.walkableCache && this.walkableCache.grid === grid) {
      return this.walkableCache.tiles;
    }
    const tiles: WorldPoint[] = [];
    for (const row of grid.tiles) {
      for (const tile of row) {
        if (tile.walkable) {
          tiles.push({
            x: tile.x + 0.5,
            y: tile.y + 0.5,
            z: tile.elevation,
          });
        }
      }
    }
    this.walkableCache = { grid, tiles };
    return tiles;
  }
}
