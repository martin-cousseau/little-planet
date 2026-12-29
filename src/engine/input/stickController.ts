import { screenDirectionToIsoVelocity, velocityToDirection8, type WorldPoint } from '../isoMath';
import {
  findPath, isPathOpen, PLAYER_WALK_SPEED_TILES_PER_SEC, slideMove, stepPathFollower, type WalkGrid,
} from '../pathfinding';
import type { Direction8, MovementInputState } from '../types';

export const STICK_DEADZONE_PX = 6;
export const STICK_MAX_RADIUS_PX = 56;
export const STICK_TAP_MAX_DIST_PX = 10;
export const STICK_TAP_MAX_DURATION_MS = 220;

export interface PointerSample {
  pointerId: number;
  clientX: number;
  clientY: number;
  timeMs: number;
}

export interface StickVisual {
  originX: number;
  originY: number;
  offsetX: number;
  offsetY: number;
}

interface ControllerOptions {
  onTap?: (screenX: number, screenY: number) => void;
  onCancelPath?: () => void;
}

const bindings = new Map([
  ['keyw', 'up'], ['arrowup', 'up'], ['keys', 'down'], ['arrowdown', 'down'],
  ['keya', 'left'], ['arrowleft', 'left'], ['keyd', 'right'], ['arrowright', 'right'],
]);

function normalizedCode(key: string) {
  return (key.length === 1 ? 'key' + key : key).toLowerCase();
}

function manual(dx: number, dy: number, magnitude: number, source: 'keyboard' | 'touch'): MovementInputState {
  const { vx, vy } = screenDirectionToIsoVelocity(dx, dy);
  return { vx: vx * magnitude, vy: vy * magnitude, magnitude, source };
}

const idle: MovementInputState = { vx: 0, vy: 0, magnitude: 0, source: 'none' };

/** No global listeners or clocks. The adapter owns focus, capture and coordinate conversion. */
export class UnifiedMovementController {
  private keys = new Map<string, string>();
  private down?: PointerSample;
  private visual: StickVisual | null = null;
  private touch = idle;
  private path: readonly WorldPoint[] = [];
  private pathInput = idle;

  constructor(private readonly options: ControllerOptions = {}) {}

  get stick(): Readonly<StickVisual> | null { return this.visual; }
  get activePointerId() { return this.down?.pointerId; }
  get hasPath() { return this.path.length > 0; }

  get input(): Readonly<MovementInputState> {
    if (this.keys.size) {
      const held = new Set(this.keys.values());
      const x = Number(held.has('right')) - Number(held.has('left'));
      const y = Number(held.has('down')) - Number(held.has('up'));
      return manual(x, y, x || y ? 1 : 0, 'keyboard');
    }
    return this.visual ? this.touch : this.pathInput;
  }

  setPath(path: readonly WorldPoint[]) {
    if (this.keys.size || this.visual) return;
    this.path = path.slice();
    this.pathInput = path.length ? { ...idle, source: 'path' } : idle;
  }

  cancelPath() {
    if (!this.hasPath) return;
    this.path = [];
    this.pathInput = idle;
    this.options.onCancelPath?.();
  }

  /** After the room has changed: another way to the same place if something is on this one, or as close as one gets. */
  reroute(position: WorldPoint, grid: WalkGrid) {
    const goal = this.path.at(-1);
    if (!goal || isPathOpen(grid, position, this.path)) return;
    this.setPath(findPath(grid, position, goal, { allowNearestReachable: true }));
  }

  onKeyDown(key: string, editable = false) {
    const code = normalizedCode(key);
    const direction = bindings.get(code);
    if (editable || !direction) return false;
    this.keys.set(code, direction);
    this.cancelPath();
    return true;
  }

  onKeyUp(key: string) {
    return this.keys.delete(normalizedCode(key));
  }

  /** For when a text field takes focus. A route that is already set goes on. */
  releaseKeys() {
    this.keys.clear();
  }

  onPointerDown(sample: PointerSample) {
    if (this.down) return false;
    this.down = { ...sample };
    return true;
  }

  onPointerMove(sample: PointerSample) {
    const down = this.down;
    if (!down || down.pointerId !== sample.pointerId) return false;
    const dx = sample.clientX - down.clientX;
    const dy = sample.clientY - down.clientY;
    const distance = Math.hypot(dx, dy);
    if (!this.visual && distance < STICK_TAP_MAX_DIST_PX &&
        sample.timeMs - down.timeMs < STICK_TAP_MAX_DURATION_MS) return true;
    const radius = Math.min(distance, STICK_MAX_RADIUS_PX);
    const ux = distance ? dx / distance : 0;
    const uy = distance ? dy / distance : 0;
    const t = Math.max(0, (radius - STICK_DEADZONE_PX) / (STICK_MAX_RADIUS_PX - STICK_DEADZONE_PX));
    this.visual = { originX: down.clientX, originY: down.clientY, offsetX: ux * radius, offsetY: uy * radius };
    this.touch = manual(ux, uy, t * t * (3 - 2 * t), 'touch');
    this.cancelPath();
    return true;
  }

  onPointerUp(sample: PointerSample, onTap = this.options.onTap) {
    if (!this.onPointerMove(sample)) return false;
    const tap = !this.visual && !this.keys.size;
    this.onPointerCancel(sample.pointerId);
    if (tap) onTap?.(sample.clientX, sample.clientY);
    return true;
  }

  onPointerCancel(pointerId: number) {
    if (pointerId !== this.down?.pointerId) return false;
    this.down = undefined;
    this.visual = null;
    this.touch = idle;
    return true;
  }

  onBlur() {
    this.keys.clear();
    if (this.down) this.onPointerCancel(this.down.pointerId);
    this.cancelPath();
  }

  /** Advance the local entity once per simulation tick. */
  step(position: WorldPoint, dtSeconds: number, grid: WalkGrid, facing: Direction8 = 'S') {
    const speed = PLAYER_WALK_SPEED_TILES_PER_SEC;
    if (this.hasPath) {
      const next = stepPathFollower(position, this.path, dtSeconds, grid);
      this.path = next.remainingPath;
      this.pathInput = next.arrived ? idle : {
        vx: next.velocity.vx / speed, vy: next.velocity.vy / speed, magnitude: 1, source: 'path',
      };
      return { position: next.position, velocity: next.velocity, facing: next.facing };
    }
    const input = this.input;
    const vx = input.vx * speed;
    const vy = input.vy * speed;
    const move = slideMove(position, vx, vy, dtSeconds, grid);
    return {
      position: move.position,
      velocity: { vx: move.blockedX ? 0 : vx, vy: move.blockedY ? 0 : vy },
      facing: velocityToDirection8(vx, vy, facing),
    };
  }
}
