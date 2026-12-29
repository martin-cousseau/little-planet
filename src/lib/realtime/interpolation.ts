/**
 * Little Planet v2 — Multiplayer Types & Remote Player Interpolation
 * Pure TypeScript interpolation layer for 12 Hz Supabase Broadcast movement updates.
 */

export type Direction = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';

export type PlayerAction = 'idle' | 'walk' | 'sit' | 'type' | 'sip' | 'emote';

export type EmoteId = 'wave' | 'heart' | 'coffee' | 'cheer' | 'clap';

export type PlayerActivity = 'idle' | 'building' | 'studying' | 'gym' | 'journal';

export interface OutfitConfig {
  presentation?: 'female' | 'male';
  skinTone: string;
  hairStyle: string;
  hairColor: string;
  top: string;
  bottom: string;
  accessory: string;
  /**
   * Footwear catalog id. Omitted or "none" keeps the shoes painted on the
   * bottom; any other id is an NB3 shoes layer drawn over the bottom.
   */
  shoes?: string;
}

export interface Position3D {
  x: number;
  y: number;
  z: number;
}

export interface PositionSample extends Position3D {
  dir: Direction;
  action: PlayerAction;
  seq: number;
  timestamp: number;
}

export interface InterpolatedPose extends Position3D {
  dir: Direction;
  action: PlayerAction;
}

export interface RemotePlayerInterpolatorOptions {
  /** Render delay behind incoming timestamps in ms (default: 90ms for 12 Hz updates). */
  interpolationDelayMs?: number;
  /** Snap immediately if distance between consecutive samples exceeds this many tiles (default: 6). */
  teleportThreshold?: number;
  /** Settle `walk` action to `idle` if no movement sample arrives within this window (default: 400ms). */
  idleSettleMs?: number;
  /** Maximum buffered snapshots retained in memory (default: 32). */
  maxBufferSize?: number;
  /** Maximum gap between two samples treated as continuous motion (default: 500ms). */
  maxContinuousGapMs?: number;
}

export const DEFAULT_INTERPOLATION_DELAY_MS = 90;
export const DEFAULT_TELEPORT_THRESHOLD = 6;
export const DEFAULT_IDLE_SETTLE_MS = 400;
export const DEFAULT_MAX_BUFFER_SIZE = 32;
export const DEFAULT_MAX_CONTINUOUS_GAP_MS = 500;

/**
 * Clamp a numeric value into [min, max].
 */
export function clamp(v: number, min: number, max: number): number {
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

/**
 * Linearly interpolate between two 3D tile coordinates, clamping t into [0, 1].
 */
export function lerpPosition(a: Position3D, b: Position3D, t: number): Position3D {
  const alpha = clamp(t, 0, 1);
  return {
    x: a.x + (b.x - a.x) * alpha,
    y: a.y + (b.y - a.y) * alpha,
    z: a.z + (b.z - a.z) * alpha,
  };
}

/**
 * Euclidean 3D distance in world tile units.
 */
export function distance3D(a: Position3D, b: Position3D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  return Math.hypot(dx, dy, dz);
}

/**
 * Smoothly interpolates a remote player's 3D world pose from 12 Hz Broadcast samples.
 * - Rejects out-of-order / duplicate `seq` packets.
 * - Snaps immediately on teleports exceeding `teleportThreshold`.
 * - Settles `walk` -> `idle` when no fresh packet arrives for > `idleSettleMs`.
 */
export class RemotePlayerInterpolator {
  private readonly interpolationDelayMs: number;
  private readonly teleportThreshold: number;
  private readonly idleSettleMs: number;
  private readonly maxBufferSize: number;
  private readonly maxContinuousGapMs: number;

  private buffer: PositionSample[] = [];
  private lastSeq: number | null = null;
  private lastSample: PositionSample | null = null;

  constructor(options: RemotePlayerInterpolatorOptions = {}) {
    this.interpolationDelayMs = options.interpolationDelayMs ?? DEFAULT_INTERPOLATION_DELAY_MS;
    this.teleportThreshold = options.teleportThreshold ?? DEFAULT_TELEPORT_THRESHOLD;
    this.idleSettleMs = options.idleSettleMs ?? DEFAULT_IDLE_SETTLE_MS;
    this.maxBufferSize = Math.max(2, options.maxBufferSize ?? DEFAULT_MAX_BUFFER_SIZE);
    this.maxContinuousGapMs = options.maxContinuousGapMs ?? DEFAULT_MAX_CONTINUOUS_GAP_MS;
  }

  /**
   * Push a newly received remote sample.
   * Returns `true` if accepted, `false` if ignored as out-of-order or duplicate.
   */
  pushSample(sample: PositionSample): boolean {
    if (this.lastSeq !== null && sample.seq <= this.lastSeq) {
      return false;
    }

    const previous = this.lastSample;
    this.lastSeq = sample.seq;
    this.lastSample = sample;

    if (previous !== null && distance3D(previous, sample) > this.teleportThreshold) {
      // Teleport detected: snap immediately by discarding prior history.
      this.buffer = [sample];
      return true;
    }

    this.buffer.push(sample);
    if (this.buffer.length > this.maxBufferSize) {
      this.buffer.splice(0, this.buffer.length - this.maxBufferSize);
    }

    return true;
  }

  /**
   * Sample the interpolated pose at the given wall-clock / monotonic timestamp `now` (ms).
   * Returns `null` if no samples have been received yet.
   */
  sample(now: number): InterpolatedPose | null {
    const latest = this.lastSample;
    const first = this.buffer[0];
    if (!latest || !first) {
      return null;
    }

    const settledAction: PlayerAction =
      latest.action === 'walk' && now - latest.timestamp > this.idleSettleMs
        ? 'idle'
        : latest.action;

    if (this.buffer.length === 1) {
      return {
        x: first.x,
        y: first.y,
        z: first.z,
        dir: latest.dir,
        action: settledAction,
      };
    }

    const renderTime = now - this.interpolationDelayMs;
    const newest = this.buffer[this.buffer.length - 1];
    if (!newest) {
      return {
        x: first.x,
        y: first.y,
        z: first.z,
        dir: latest.dir,
        action: settledAction,
      };
    }

    if (renderTime <= first.timestamp) {
      return {
        x: first.x,
        y: first.y,
        z: first.z,
        dir: latest.dir,
        action: settledAction,
      };
    }

    if (renderTime >= newest.timestamp) {
      // Prune everything except the newest snapshot once caught up.
      this.buffer = [newest];
      return {
        x: newest.x,
        y: newest.y,
        z: newest.z,
        dir: latest.dir,
        action: settledAction,
      };
    }

    // Locate bracketing pair [prev, next] where prev.timestamp <= renderTime <= next.timestamp.
    let bracketIndex = 0;
    for (let i = 0; i < this.buffer.length - 1; i++) {
      const a = this.buffer[i];
      const b = this.buffer[i + 1];
      if (!a || !b) continue;
      if (a.timestamp <= renderTime && renderTime <= b.timestamp) {
        bracketIndex = i;
        break;
      }
    }

    const prev = this.buffer[bracketIndex];
    const next = this.buffer[bracketIndex + 1];
    if (!prev || !next) {
      return {
        x: newest.x,
        y: newest.y,
        z: newest.z,
        dir: latest.dir,
        action: settledAction,
      };
    }

    // Prune older snapshots that precede the active bracket.
    if (bracketIndex > 0) {
      this.buffer.splice(0, bracketIndex);
    }

    const rawSpan = next.timestamp - prev.timestamp;
    let alpha = 1;
    if (rawSpan > 0) {
      if (rawSpan > this.maxContinuousGapMs) {
        // After an idle gap (0 Hz when stopped), glide smoothly over the interpolation delay window.
        const effectiveStart = next.timestamp - this.interpolationDelayMs;
        const effectiveSpan = Math.max(1, next.timestamp - effectiveStart);
        alpha = clamp((renderTime - effectiveStart) / effectiveSpan, 0, 1);
      } else {
        alpha = clamp((renderTime - prev.timestamp) / rawSpan, 0, 1);
      }
    }

    const pos = lerpPosition(prev, next, alpha);
    return {
      x: pos.x,
      y: pos.y,
      z: pos.z,
      dir: latest.dir,
      action: settledAction,
    };
  }

  /**
   * Returns the most recent accepted raw sample, if any.
   */
  getLatestSample(): PositionSample | null {
    return this.lastSample;
  }

  /**
   * Returns the highest sequence number accepted so far, or null if none.
   */
  getLastSeq(): number | null {
    return this.lastSeq;
  }

  /**
   * Returns true if at least one sample has been buffered.
   */
  hasSamples(): boolean {
    return this.lastSample !== null;
  }

  /**
   * Reset all buffered history (e.g., on world change or disconnect).
   */
  reset(): void {
    this.buffer = [];
    this.lastSeq = null;
    this.lastSample = null;
  }
}
