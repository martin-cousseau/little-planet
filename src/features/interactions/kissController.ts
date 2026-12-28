import type { WorldPoint } from '@/engine/isoMath';
import { MAX_STEP_HEIGHT, type WalkGrid } from '@/engine/pathfinding';
import { sampleKissAnimation } from './kissCanvasFx';
import {
  computePairFacings,
  computeScreenUnitVector,
  findNearestAdjacentTile,
  KISS_ADJACENT_MAX_DIST,
} from './kissDirection';
import type {
  DiagonalFacing,
  KissInteractionPayload,
  KissPhase,
  PlayerKissVisual,
  WorldKissEffect,
} from './kissTypes';

export const KISS_DURATION_MS = 2200;
export const KISS_COOLDOWN_MS = 1500;
export const KISS_GRACE_LOCK_MS = 500;
export const APPROACH_REPATH_DIST = 0.8;
export const APPROACH_REPATH_INTERVAL_MS = 350;
export const APPROACH_TIMEOUT_MS = 8000;
export const REMOTE_START_SKEW_CAP_MS = 450;
export const SEEN_ID_LIMIT = 64;
export const SEEN_ID_TTL_MS = 60_000;

export type KissBlockedReason = 'unreachable' | 'timeout' | 'no-partner';

export interface KissStartEvent {
  id: string;
  initiatedByLocal: boolean;
  at: WorldPoint;
}

export interface KissCompleteEvent {
  id: string;
  initiatedByLocal: boolean;
  fromUserId: string;
  toUserId: string;
}

export interface KissControllerCallbacks {
  onBroadcastKiss?: (payload: KissInteractionPayload) => void;
  onKissStart?: (event: KissStartEvent) => void;
  onKissComplete?: (event: KissCompleteEvent) => void;
  onBlocked?: (reason: KissBlockedReason) => void;
}

export interface KissRequestInput {
  nowMs: number;
  wallNowMs: number;
  localPos: WorldPoint;
  partnerPos: WorldPoint | null;
  localUserId: string;
  partnerUserId: string;
  worldId?: string;
  grid: WalkGrid;
}

export interface KissRequestResult {
  started: boolean;
  phase: KissPhase;
  setPath?: WorldPoint[];
  cancelPath?: boolean;
  reason?: KissBlockedReason | 'busy';
}

export interface RemoteKissContext {
  nowMs: number;
  wallNowMs: number;
  localUserId: string;
  partnerUserId: string | null;
}

export interface KissStepInput {
  nowMs: number;
  wallNowMs: number;
  localPos: WorldPoint;
  partnerPos: WorldPoint | null;
  localUserId: string;
  partnerUserId: string;
  worldId?: string;
  grid: WalkGrid;
  manualSteering: boolean;
  hasActivePath: boolean;
  reducedMotion?: boolean;
}

export interface KissStepOutput {
  phase: KissPhase;
  setPath?: WorldPoint[];
  cancelPath?: boolean;
  lockLocalMovement: boolean;
  pauseOfflinePartner: boolean;
  localFacingOverride: DiagonalFacing | null;
  partnerFacingOverride: DiagonalFacing | null;
  localVisual: PlayerKissVisual | null;
  partnerVisual: PlayerKissVisual | null;
  worldEffect: WorldKissEffect | null;
}

interface ActiveKissSession {
  id: string;
  initiatedByLocal: boolean;
  fromUserId: string;
  toUserId: string;
  startedAtPerfMs: number;
  remoteMidPoint: { x: number; y: number } | null;
}

interface ApproachState {
  startedAtMs: number;
  lastRepathAtMs: number;
  lastPartnerPos: WorldPoint;
  maxArrivalDist: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function idleOutput(phase: KissPhase = 'idle'): KissStepOutput {
  return {
    phase,
    lockLocalMovement: false,
    pauseOfflinePartner: false,
    localFacingOverride: null,
    partnerFacingOverride: null,
    localVisual: null,
    partnerVisual: null,
    worldEffect: null,
  };
}

/**
 * Deterministic finite-state controller for partner kissing:
 * `idle -> approaching -> kissing -> cooldown -> idle`
 * with live Realtime deduplication, approach repathing, and clean manual-move cancellation.
 */
export class KissController {
  private readonly callbacks: KissControllerCallbacks;
  private phase: KissPhase = 'idle';
  private approach: ApproachState | null = null;
  private activeKiss: ActiveKissSession | null = null;
  private cooldownUntilMs = 0;
  private idCounter = 0;
  private readonly seenIds = new Map<string, number>();

  constructor(callbacks: KissControllerCallbacks = {}) {
    this.callbacks = callbacks;
  }

  getPhase(): KissPhase {
    return this.phase;
  }

  hasSeenInteraction(id: string): boolean {
    return this.seenIds.has(id);
  }

  shouldPauseOfflinePartner(): boolean {
    return this.phase === 'approaching' || this.phase === 'kissing';
  }

  isMovementLocked(): boolean {
    return this.phase === 'kissing';
  }

  canInterrupt(nowMs: number): boolean {
    if (this.phase === 'approaching') return true;
    if (this.phase === 'kissing' && this.activeKiss) {
      return nowMs - this.activeKiss.startedAtPerfMs >= KISS_GRACE_LOCK_MS;
    }
    return true;
  }

  /** Local player initiates a kiss from the PartnerActionMenu. */
  requestKiss(input: KissRequestInput): KissRequestResult {
    const { nowMs, wallNowMs, localPos, partnerPos, localUserId, partnerUserId, worldId, grid } = input;
    this.pruneSeenIds(nowMs);

    if (this.phase === 'cooldown' && nowMs >= this.cooldownUntilMs) {
      this.phase = 'idle';
    }
    if (this.phase !== 'idle') {
      return { started: false, phase: this.phase, reason: 'busy' };
    }
    if (!partnerPos) {
      this.callbacks.onBlocked?.('no-partner');
      return { started: false, phase: 'idle', reason: 'no-partner' };
    }

    const dist = Math.hypot(partnerPos.x - localPos.x, partnerPos.y - localPos.y);
    const dz = Math.abs(partnerPos.z - localPos.z);

    if (dist <= KISS_ADJACENT_MAX_DIST && dz <= MAX_STEP_HEIGHT) {
      this.enterLocalKiss({ nowMs, wallNowMs, localPos, partnerPos, localUserId, partnerUserId, worldId });
      return { started: true, phase: 'kissing', cancelPath: true };
    }

    const adjacent = findNearestAdjacentTile(grid, localPos, partnerPos);
    if (!adjacent) {
      this.callbacks.onBlocked?.('unreachable');
      return { started: false, phase: 'idle', reason: 'unreachable' };
    }

    this.phase = 'approaching';
    this.approach = {
      startedAtMs: nowMs,
      lastRepathAtMs: nowMs,
      lastPartnerPos: { ...partnerPos },
      maxArrivalDist: adjacent.maxArrivalDist,
    };

    return {
      started: true,
      phase: 'approaching',
      setPath: adjacent.path,
    };
  }

  /**
   * Accepts an incoming Realtime `'interaction'` broadcast (`kind === 'kiss'`).
   * Deduplicates by `payload.id` and synchronizes the 2.2 s kiss sequence.
   */
  receiveRemoteInteraction(payload: KissInteractionPayload, ctx: RemoteKissContext): boolean {
    if (payload.kind !== 'kiss' || !payload.id) return false;
    this.pruneSeenIds(ctx.nowMs);
    if (this.seenIds.has(payload.id)) return false;

    const isRecipient = payload.toUserId === ctx.localUserId;
    const isFromCurrentPartner =
      ctx.partnerUserId !== null && payload.fromUserId === ctx.partnerUserId;
    if (!isRecipient && !isFromCurrentPartner) return false;

    this.recordSeenId(payload.id, ctx.nowMs);

    const skewElapsed = clamp(ctx.wallNowMs - payload.startedAt, 0, REMOTE_START_SKEW_CAP_MS);
    this.approach = null;
    this.phase = 'kissing';
    this.activeKiss = {
      id: payload.id,
      initiatedByLocal: false,
      fromUserId: payload.fromUserId,
      toUserId: payload.toUserId,
      startedAtPerfMs: ctx.nowMs - skewElapsed,
      remoteMidPoint: { x: payload.atTileX, y: payload.atTileY },
    };

    this.callbacks.onKissStart?.({
      id: payload.id,
      initiatedByLocal: false,
      at: { x: payload.atTileX, y: payload.atTileY, z: 0 },
    });

    return true;
  }

  /** Cancels an active approach without disrupting an active kiss. */
  cancelApproach(): boolean {
    if (this.phase !== 'approaching') return false;
    this.approach = null;
    this.phase = 'idle';
    return true;
  }

  /**
   * Called on manual movement / ground tap. Cancels approach immediately;
   * cancels an active kiss only after `KISS_GRACE_LOCK_MS` (without awarding mood boost).
   */
  interruptByManualMove(nowMs: number): boolean {
    if (this.phase === 'approaching') {
      this.approach = null;
      this.phase = 'idle';
      return true;
    }
    if (this.phase === 'kissing' && this.activeKiss) {
      if (nowMs - this.activeKiss.startedAtPerfMs < KISS_GRACE_LOCK_MS) {
        return false;
      }
      this.activeKiss = null;
      this.phase = 'idle';
      return true;
    }
    return false;
  }

  /** Per-frame simulation tick. */
  step(input: KissStepInput): KissStepOutput {
    const {
      nowMs,
      wallNowMs,
      localPos,
      partnerPos,
      localUserId,
      partnerUserId,
      worldId,
      grid,
      manualSteering,
      hasActivePath,
      reducedMotion = false,
    } = input;

    this.pruneSeenIds(nowMs);

    if (this.phase === 'cooldown') {
      if (nowMs >= this.cooldownUntilMs) {
        this.phase = 'idle';
      }
      return idleOutput(this.phase);
    }

    if (this.phase === 'idle') {
      return idleOutput('idle');
    }

    if (this.phase === 'approaching') {
      const approach = this.approach;
      if (!approach) {
        this.phase = 'idle';
        return idleOutput('idle');
      }
      if (manualSteering) {
        this.approach = null;
        this.phase = 'idle';
        return idleOutput('idle');
      }
      if (!partnerPos) {
        this.approach = null;
        this.phase = 'idle';
        this.callbacks.onBlocked?.('no-partner');
        return { ...idleOutput('idle'), cancelPath: true };
      }

      const dist = Math.hypot(partnerPos.x - localPos.x, partnerPos.y - localPos.y);
      const dz = Math.abs(partnerPos.z - localPos.z);

      if (dist <= approach.maxArrivalDist && dz <= MAX_STEP_HEIGHT) {
        this.enterLocalKiss({
          nowMs,
          wallNowMs,
          localPos,
          partnerPos,
          localUserId,
          partnerUserId,
          worldId,
        });
        return {
          ...this.sampleActiveKiss(nowMs, localPos, partnerPos, reducedMotion),
          cancelPath: true,
        };
      }

      if (nowMs - approach.startedAtMs >= APPROACH_TIMEOUT_MS) {
        this.approach = null;
        this.phase = 'idle';
        this.callbacks.onBlocked?.('timeout');
        return { ...idleOutput('idle'), cancelPath: true };
      }

      const partnerDrift = Math.hypot(
        partnerPos.x - approach.lastPartnerPos.x,
        partnerPos.y - approach.lastPartnerPos.y,
      );
      const canRepath = nowMs - approach.lastRepathAtMs >= APPROACH_REPATH_INTERVAL_MS;
      const needsRepath = (partnerDrift > APPROACH_REPATH_DIST || !hasActivePath) && canRepath;

      if (needsRepath) {
        const nextAdjacent = findNearestAdjacentTile(grid, localPos, partnerPos);
        approach.lastRepathAtMs = nowMs;
        if (nextAdjacent) {
          approach.lastPartnerPos = { ...partnerPos };
          approach.maxArrivalDist = nextAdjacent.maxArrivalDist;
          return {
            phase: 'approaching',
            setPath: nextAdjacent.path,
            lockLocalMovement: false,
            pauseOfflinePartner: true,
            localFacingOverride: null,
            partnerFacingOverride: null,
            localVisual: null,
            partnerVisual: null,
            worldEffect: null,
          };
        }
        if (!hasActivePath) {
          this.approach = null;
          this.phase = 'idle';
          this.callbacks.onBlocked?.('unreachable');
          return idleOutput('idle');
        }
      }

      return {
        phase: 'approaching',
        lockLocalMovement: false,
        pauseOfflinePartner: true,
        localFacingOverride: null,
        partnerFacingOverride: null,
        localVisual: null,
        partnerVisual: null,
        worldEffect: null,
      };
    }

    // phase === 'kissing'
    const session = this.activeKiss;
    if (!session || !partnerPos) {
      this.activeKiss = null;
      this.phase = 'idle';
      return idleOutput('idle');
    }

    const elapsedMs = nowMs - session.startedAtPerfMs;
    if (manualSteering && elapsedMs >= KISS_GRACE_LOCK_MS) {
      this.activeKiss = null;
      this.phase = 'idle';
      return idleOutput('idle');
    }

    if (elapsedMs >= KISS_DURATION_MS) {
      this.activeKiss = null;
      this.phase = 'cooldown';
      this.cooldownUntilMs = nowMs + KISS_COOLDOWN_MS;
      this.callbacks.onKissComplete?.({
        id: session.id,
        initiatedByLocal: session.initiatedByLocal,
        fromUserId: session.fromUserId,
        toUserId: session.toUserId,
      });
      return idleOutput('cooldown');
    }

    return this.sampleActiveKiss(nowMs, localPos, partnerPos, reducedMotion);
  }

  reset(): void {
    this.phase = 'idle';
    this.approach = null;
    this.activeKiss = null;
    this.cooldownUntilMs = 0;
    this.seenIds.clear();
  }

  private enterLocalKiss(args: {
    nowMs: number;
    wallNowMs: number;
    localPos: WorldPoint;
    partnerPos: WorldPoint;
    localUserId: string;
    partnerUserId: string;
    worldId?: string;
  }): void {
    const { nowMs, wallNowMs, localPos, partnerPos, localUserId, partnerUserId, worldId } = args;
    this.idCounter += 1;
    const id = `kiss-${localUserId}-${wallNowMs}-${this.idCounter}`;
    this.recordSeenId(id, nowMs);

    const midX = (localPos.x + partnerPos.x) / 2;
    const midY = (localPos.y + partnerPos.y) / 2;
    const midZ = (localPos.z + partnerPos.z) / 2;

    this.approach = null;
    this.phase = 'kissing';
    this.activeKiss = {
      id,
      initiatedByLocal: true,
      fromUserId: localUserId,
      toUserId: partnerUserId,
      startedAtPerfMs: nowMs,
      remoteMidPoint: { x: midX, y: midY },
    };

    const payload: KissInteractionPayload = {
      kind: 'kiss',
      id,
      fromUserId: localUserId,
      toUserId: partnerUserId,
      atTileX: midX,
      atTileY: midY,
      startedAt: wallNowMs,
      ...(worldId ? { worldId } : {}),
    };

    this.callbacks.onBroadcastKiss?.(payload);
    this.callbacks.onKissStart?.({
      id,
      initiatedByLocal: true,
      at: { x: midX, y: midY, z: midZ },
    });
  }

  private sampleActiveKiss(
    nowMs: number,
    localPos: WorldPoint,
    partnerPos: WorldPoint,
    reducedMotion: boolean,
  ): KissStepOutput {
    const session = this.activeKiss!;
    const elapsedMs = Math.max(0, nowMs - session.startedAtPerfMs);
    const progress = clamp(elapsedMs / KISS_DURATION_MS, 0, 1);
    const sample = sampleKissAnimation(progress, reducedMotion);

    const { fromFacing: localFacing, toFacing: partnerFacing } = computePairFacings(
      localPos,
      partnerPos,
    );
    const unit = computeScreenUnitVector(localPos, partnerPos);

    const localVisual: PlayerKissVisual = {
      leanX: unit.ux * sample.leanAmountPx,
      leanY: unit.uy * sample.leanAmountPx,
      bounceY: sample.bounceY,
      blushAlpha: sample.blushAlpha,
      haloAlpha: sample.haloAlpha,
    };

    const partnerVisual: PlayerKissVisual = {
      leanX: -unit.ux * sample.leanAmountPx,
      leanY: -unit.uy * sample.leanAmountPx,
      bounceY: sample.bounceY,
      blushAlpha: sample.blushAlpha,
      haloAlpha: sample.haloAlpha,
    };

    const dist = Math.hypot(partnerPos.x - localPos.x, partnerPos.y - localPos.y);
    const midPoint: WorldPoint =
      dist <= 3.5
        ? {
            x: (localPos.x + partnerPos.x) / 2,
            y: (localPos.y + partnerPos.y) / 2,
            z: (localPos.z + partnerPos.z) / 2,
          }
        : session.remoteMidPoint
          ? { x: session.remoteMidPoint.x, y: session.remoteMidPoint.y, z: localPos.z }
          : { ...localPos };

    const worldEffect: WorldKissEffect = {
      id: session.id,
      midPoint,
      progress,
      fromFacing: localFacing,
      toFacing: partnerFacing,
    };

    return {
      phase: 'kissing',
      lockLocalMovement: true,
      pauseOfflinePartner: true,
      localFacingOverride: localFacing,
      partnerFacingOverride: partnerFacing,
      localVisual,
      partnerVisual,
      worldEffect,
    };
  }

  private recordSeenId(id: string, nowMs: number): void {
    this.seenIds.set(id, nowMs);
    while (this.seenIds.size > SEEN_ID_LIMIT) {
      const oldest = this.seenIds.keys().next().value;
      if (oldest === undefined) break;
      this.seenIds.delete(oldest);
    }
  }

  private pruneSeenIds(nowMs: number): void {
    for (const [id, seenAt] of this.seenIds.entries()) {
      if (nowMs - seenAt > SEEN_ID_TTL_MS) {
        this.seenIds.delete(id);
      }
    }
  }
}
