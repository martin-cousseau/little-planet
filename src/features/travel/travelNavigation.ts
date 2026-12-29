import type { WorldPoint } from '@/engine/isoMath';
import { getElevationAt, isWalkable, type WalkGrid } from '@/engine/pathfinding';
import { useWorldStore } from '@/store/worldStore';

export interface SunlitReturnPosition {
  userId: string;
  spaceId: string;
  worldId: string;
  x: number;
  y: number;
  /** Tells the loft from the floor below it. */
  z?: number;
  capturedAt: number;
}

export interface ConsumeReturnPositionContext {
  userId: string;
  spaceId: string;
  worldId: string;
  grid: WalkGrid;
  nowMs?: number;
}

/** Maximum lifetime for a one-use return position snapshot (30 minutes). */
export const SUNLIT_RETURN_TTL_MS = 30 * 60 * 1000;

/** Sentinel space ID used only for unauthenticated local demo preview sessions. */
export const LOCAL_PREVIEW_SPACE_ID = 'local-demo';

/**
 * One-use in-memory navigation snapshot (spec Section 9.5).
 * Never written to query strings, localStorage, sessionStorage, or cookies.
 */
let pendingReturnPosition: SunlitReturnPosition | null = null;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Captures the player's current Sunlit isometric coordinates in memory before
 * navigating to `/travel`. Safe in SSR and environments where browser storage
 * is restricted or throws.
 */
export function rememberSunlitReturnPosition(
  snapshot?: SunlitReturnPosition | null,
): SunlitReturnPosition | null {
  if (snapshot !== undefined) {
    if (
      snapshot === null ||
      !isNonEmptyString(snapshot.userId) ||
      !isNonEmptyString(snapshot.spaceId) ||
      !isNonEmptyString(snapshot.worldId) ||
      !Number.isFinite(snapshot.x) ||
      !Number.isFinite(snapshot.y) ||
      !Number.isFinite(snapshot.capturedAt)
    ) {
      pendingReturnPosition = null;
      return null;
    }

    pendingReturnPosition = {
      userId: snapshot.userId,
      spaceId: snapshot.spaceId,
      worldId: snapshot.worldId,
      x: snapshot.x,
      y: snapshot.y,
      z: snapshot.z,
      capturedAt: snapshot.capturedAt,
    };
    return pendingReturnPosition;
  }

  const state = useWorldStore.getState();
  const userId = state.userId ?? state.localPlayer.id;
  const spaceId = state.spaceId ?? LOCAL_PREVIEW_SPACE_ID;
  const worldId = state.worldId ?? state.currentHubId;
  const { x, y, z } = state.localPlayer;

  if (
    !isNonEmptyString(userId) ||
    !isNonEmptyString(spaceId) ||
    !isNonEmptyString(worldId) ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  ) {
    pendingReturnPosition = null;
    return null;
  }

  pendingReturnPosition = {
    userId,
    spaceId,
    worldId,
    x,
    y,
    z,
    capturedAt: Date.now(),
  };

  return pendingReturnPosition;
}

/** Reads the currently held return snapshot without consuming it (for diagnostics/tests). */
export function peekSunlitReturnPosition(): Readonly<SunlitReturnPosition> | null {
  return pendingReturnPosition;
}

/** Explicitly clears any pending return snapshot. */
export function clearSunlitReturnPosition(): void {
  pendingReturnPosition = null;
}

/**
 * Consumes the one-use return position snapshot if and only if it matches the
 * active user, space, world, expiry window, and walkable Sunlit floor tile.
 * Always clears the stored snapshot on invocation so stale coordinates cannot leak.
 */
export function consumeSunlitReturnPosition(
  context: ConsumeReturnPositionContext,
): WorldPoint | null {
  const snapshot = pendingReturnPosition;
  pendingReturnPosition = null;

  if (!snapshot) return null;

  if (
    snapshot.userId !== context.userId ||
    snapshot.spaceId !== context.spaceId ||
    snapshot.worldId !== context.worldId
  ) {
    return null;
  }

  const nowMs = context.nowMs ?? Date.now();
  const ageMs = nowMs - snapshot.capturedAt;
  if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > SUNLIT_RETURN_TTL_MS) {
    return null;
  }

  if (!Number.isFinite(snapshot.x) || !Number.isFinite(snapshot.y)) {
    return null;
  }

  const tx = Math.floor(snapshot.x);
  const ty = Math.floor(snapshot.y);
  if (!isWalkable(context.grid, tx, ty, snapshot.z)) {
    return null;
  }

  const z = getElevationAt(context.grid, snapshot.x, snapshot.y, snapshot.z);
  if (!Number.isFinite(z)) {
    return null;
  }

  return {
    x: snapshot.x,
    y: snapshot.y,
    z,
  };
}
