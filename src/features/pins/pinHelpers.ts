import type { MapPinnedNote } from '@/lib/supabase/client';

/** 24-hour lifetime for pinned map notes. */
export const PIN_TTL_MS = 24 * 60 * 60 * 1000;

/** Maximum trimmed character length matching DB check constraint. */
export const PIN_MAX_LENGTH = 240;

/** Distance (in world tiles) below which a collapsed pin unwraps. */
export const PIN_EXPAND_RADIUS = 2.8;

/** Distance (in world tiles) beyond which a proximity-expanded pin re-collapses (hysteresis). */
export const PIN_COLLAPSE_RADIUS = 3.4;

/** Client-side expiry pruning interval (30 seconds). */
export const PIN_PRUNE_INTERVAL_MS = 30_000;

/** Author id used in signed-out local preview mode. */
export const LOCAL_PIN_AUTHOR_ID = 'local-player';

/** Returns true when `pin` has a valid future `expires_at` timestamp relative to `nowMs`. */
export function isPinActive(
  pin: Pick<MapPinnedNote, 'expires_at'>,
  nowMs: number = Date.now(),
): boolean {
  const expiresMs = Date.parse(pin.expires_at);
  return Number.isFinite(expiresMs) && expiresMs > nowMs;
}

/** Filters a list of pinned notes down to only those still active at `nowMs`. */
export function pruneExpiredPins<T extends Pick<MapPinnedNote, 'expires_at'>>(
  pins: readonly T[],
  nowMs: number = Date.now(),
): T[] {
  return pins.filter((pin) => isPinActive(pin, nowMs));
}

/** Trims note text and validates it is non-empty and within `PIN_MAX_LENGTH`. */
export function sanitizePinText(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  return trimmed.slice(0, PIN_MAX_LENGTH);
}

/** Concise remaining-time hint shown inside an expanded note card (e.g. "23h left", "45m left"). */
export function formatPinRemainingTime(
  expiresAt: string,
  nowMs: number = Date.now(),
): string {
  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs)) return '';
  const remainingMs = expiresMs - nowMs;
  if (remainingMs <= 0) return 'Expired';
  const hours = Math.floor(remainingMs / (60 * 60 * 1000));
  if (hours >= 1) return `${hours}h left`;
  const minutes = Math.floor(remainingMs / (60 * 1000));
  if (minutes >= 1) return `${minutes}m left`;
  return '<1m left';
}

/** Returns true when `actorId` authored `pin`. */
export function isPinAuthor(
  pin: Pick<MapPinnedNote, 'user_id'>,
  actorId: string | null | undefined,
): boolean {
  return Boolean(actorId) && pin.user_id === actorId;
}

export interface PinExpansionSnapshot {
  seeded: boolean;
  proximityIds: ReadonlySet<string>;
  expandedIds: ReadonlySet<string>;
}

export function createInitialExpansionSnapshot(): PinExpansionSnapshot {
  return {
    seeded: false,
    proximityIds: new Set<string>(),
    expandedIds: new Set<string>(),
  };
}

export interface StepPinExpansionInput {
  pins: readonly Pick<MapPinnedNote, 'id' | 'world_x' | 'world_y'>[];
  playerPos: { x: number; y: number };
  manuallyExpandedIds: ReadonlySet<string>;
  editingPinId: string | null;
  expandRadius?: number;
  collapseRadius?: number;
  /** Suppress unwrap transition reporting (used when silently seeding initial load state). */
  silent?: boolean;
}

export interface StepPinExpansionResult {
  snapshot: PinExpansionSnapshot;
  /** Pin IDs that transitioned collapsed -> expanded on this step. */
  newlyExpandedIds: string[];
}

/**
 * Pure per-tick proximity + tap expansion state machine with hysteresis.
 *
 * - Expands when `dist < expandRadius` (default 2.8 tiles) and only re-collapses
 *   when `dist > collapseRadius` (default 3.4 tiles), preventing boundary flicker.
 * - Reports each pin in `newlyExpandedIds` strictly once per collapsed -> expanded
 *   transition so `pin.unwrap` never spams across frames.
 * - Initial evaluation (`!prev.seeded`) or `silent: true` seeds expanded state without
 *   emitting any sound triggers.
 */
export function stepPinExpansionState(
  prev: PinExpansionSnapshot,
  input: StepPinExpansionInput,
): StepPinExpansionResult {
  const expandRadius = input.expandRadius ?? PIN_EXPAND_RADIUS;
  const collapseRadius = input.collapseRadius ?? PIN_COLLAPSE_RADIUS;
  const silent = Boolean(input.silent) || !prev.seeded;

  const nextProximityIds = new Set<string>();
  const nextExpandedIds = new Set<string>();
  const newlyExpandedIds: string[] = [];

  for (const pin of input.pins) {
    const dist = Math.hypot(input.playerPos.x - pin.world_x, input.playerPos.y - pin.world_y);
    const wasProximity = prev.proximityIds.has(pin.id);
    const isProximity = wasProximity ? dist <= collapseRadius : dist < expandRadius;
    if (isProximity) nextProximityIds.add(pin.id);

    const isExpanded =
      isProximity || input.manuallyExpandedIds.has(pin.id) || input.editingPinId === pin.id;
    if (isExpanded) {
      nextExpandedIds.add(pin.id);
      if (!silent && !prev.expandedIds.has(pin.id)) {
        newlyExpandedIds.push(pin.id);
      }
    }
  }

  return {
    snapshot: {
      seeded: true,
      proximityIds: nextProximityIds,
      expandedIds: nextExpandedIds,
    },
    newlyExpandedIds,
  };
}
