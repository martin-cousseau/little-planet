import {
  pickTileAtScreen, scaleWorldPx, worldToScreen, type ScreenPoint, type WorldPoint,
} from '@/engine/isoMath';
import { getElevationAt, tileAt, type WalkGrid } from '@/engine/pathfinding';
import type { PickTileOptions } from '@/engine/types';
import { getMoodBadgeScreenMetrics, MOOD_BADGE_DIAMETER } from '@/features/mood/moodBadgeMetrics';
import type { MapPinnedNote } from '@/lib/supabase/client';
import { WORLD_PIXELS } from '../build/furnitureArt';
import { onSameFloor } from '../shared/sameFloor';

/** 24-hour lifetime for pinned map notes. */
export const PIN_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * World-pixel geometry for map pins, proportioned relative to the floating mood badge
 * (`MOOD_BADGE_DIAMETER = 28` world px) so both scale identically with `camera.zoom`.
 */
export const PIN_COLLAPSED_DIAMETER_WORLD = 24;
export const PIN_COLLAPSED_ICON_WORLD = 12;
export const PIN_PREVIEW_DIAMETER_WORLD = MOOD_BADGE_DIAMETER;
export const PIN_PREVIEW_ICON_WORLD = 14;
export const PIN_MARKER_ANCHOR_OFFSET_WORLD = 3;
export const PIN_SHADOW_WIDTH_WORLD = 14;
export const PIN_SHADOW_HEIGHT_WORLD = 4;

/**
 * Continuous low-zoom readability curve for unwrapped reading bubbles:
 * - `zoom >= 1`: `zoom` (identical to floating mood badges)
 * - `0 < zoom < 1`: `0.85 + 0.15 * zoom` (monotonic and readable at low opening zooms)
 */
export const PIN_BUBBLE_LOW_ZOOM_FLOOR = 0.85;
export const PIN_BUBBLE_LOW_ZOOM_SLOPE = 0.15;

/** Compact base-pixel geometry for unwrapped pinned note bubbles (1:1 at `zoom = 1`, scaled by `getPinBubbleScreenScale`). */
export const PIN_BUBBLE_MIN_WIDTH_WORLD = 84;
export const PIN_BUBBLE_MAX_WIDTH_WORLD = 156;
export const PIN_BUBBLE_PADDING_X_WORLD = 7;
export const PIN_BUBBLE_PADDING_Y_WORLD = 6;
export const PIN_BUBBLE_RADIUS_WORLD = 12;
export const PIN_BUBBLE_TEXT_SIZE_WORLD = 12;
export const PIN_BUBBLE_META_SIZE_WORLD = 10;
export const PIN_BUBBLE_HEADER_ICON_BOX_WORLD = 16;
export const PIN_BUBBLE_HEADER_ICON_WORLD = 10;
export const PIN_BUBBLE_ANCHOR_OFFSET_WORLD = 8;
export const PIN_BUBBLE_TAIL_SIZE_WORLD = 8;
export const PIN_BUBBLE_TAIL_INSET_WORLD = 14;

/** Action button geometry inside an unwrapped note card (base px, scaled by `getPinBubbleScreenScale`). */
export const PIN_ACTION_BUTTON_WORLD = 24;
export const PIN_ACTION_ICON_WORLD = 13;

/** Viewport margin (CSS px) used when clamping unwrapped note bubbles and edit cards. */
export const PIN_VIEWPORT_EDGE_MARGIN_PX = 12;

/** Unzoomed 1:1 CSS dimensions used only while actively editing so iOS 16px textareas stay zoom-free. */
export const PIN_EDIT_CARD_WIDTH_CSS = 216;
export const PIN_EDIT_CARD_EST_HEIGHT_CSS = 168;
export const PIN_EDIT_CARD_ANCHOR_OFFSET_CSS = 12;
export const PIN_EDIT_CARD_TAIL_INSET_CSS = 16;

/** Keyboard-safe placement composer dimensions & margins (CSS px). */
export const PIN_COMPOSER_WIDTH_CSS = 296;
export const PIN_COMPOSER_EST_HEIGHT_CSS = 208;
export const PIN_COMPOSER_EDGE_MARGIN_PX = 14;
export const PIN_COMPOSER_TOP_CLEARANCE_PX = 68;

/** Maximum trimmed character length matching DB check constraint. */
export const PIN_MAX_LENGTH = 240;

/** Distance (in world tiles) below which a collapsed pin unwraps. */
export const PIN_EXPAND_RADIUS = 1.4;

/** Distance (in world tiles) beyond which a proximity-expanded pin re-collapses (hysteresis). */
export const PIN_COLLAPSE_RADIUS = 1.7;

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

/** How far next to the room a pin can be put, in tiles. */
const PIN_ROOM_MARGIN = 2;
/** Keeps a pin off the very edge of its tile, so that rounding never moves it to the next one. */
const PIN_TILE_INSET = 0.001;

const clampTo = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** What a tap for a pin asks the renderer. */
export interface PinPointView {
  /** Whether the loft has faded because the player is below it. Then a tap means the floor there. */
  readonly deckSeeThrough: boolean;
  pickTile(screen: ScreenPoint, options?: PickTileOptions): WorldPoint | null;
  screenToWorld(screen: ScreenPoint, z?: number): WorldPoint;
}

/** Where a tap puts a pin, with the height of the floor that is seen there. Null next to the room for `z`. */
export function pinPointAt(
  view: PinPointView, screen: ScreenPoint, { width, height }: Pick<WalkGrid, 'width' | 'height'>,
): { x: number; y: number; z: number | null } | null {
  const tile = view.pickTile(screen, { throughDeck: view.deckSeeThrough });
  const { x, y } = view.screenToWorld(screen, tile?.z);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (!tile) {
    return {
      x: clampTo(x, -PIN_ROOM_MARGIN, width + PIN_ROOM_MARGIN),
      y: clampTo(y, -PIN_ROOM_MARGIN, height + PIN_ROOM_MARGIN),
      z: null,
    };
  }
  return {
    x: clampTo(x, tile.x + PIN_TILE_INSET, tile.x + 1 - PIN_TILE_INSET),
    y: clampTo(y, tile.y + PIN_TILE_INSET, tile.y + 1 - PIN_TILE_INSET),
    z: tile.z,
  };
}

/**
 * The spot on the floor that a pin marks. The stored height only says which floor is meant, so
 * that a pin follows its floor when that is raised or lowered. Without one it is the highest floor.
 */
export function pinGround(grid: WalkGrid, { x, y, z }: { x: number; y: number; z: number | null }): WorldPoint {
  return { x, y, z: getElevationAt(grid, x, y, z ?? undefined) };
}

/**
 * Where a pin is in relation to a floor that lies above another one: on it, covered by it as seen
 * by the player, or in open view.
 */
export type PinFloor = 'deck' | 'covered' | 'open';

export function pinFloorOf(grid: WalkGrid, ground: WorldPoint): PinFloor {
  const { under } = grid;
  if (!under) return 'open';
  const deckAt = (x: number, y: number) => (under[y]?.[x] ? grid.tiles[y]?.[x] : undefined);
  const x = Math.floor(ground.x);
  const y = Math.floor(ground.y);
  const deck = deckAt(x, y);
  if (deck && tileAt(grid, x, y, ground.z) === deck) return 'deck';
  const above = pickTileAtScreen(
    worldToScreen(ground, WORLD_PIXELS), WORLD_PIXELS, (tx, ty) => deckAt(tx, ty)?.elevation ?? NaN,
    undefined, grid.width, grid.height);
  return above && above.z > ground.z ? 'covered' : 'open';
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
  /** Each pin with the spot that it marks. */
  pins: readonly { id: string; ground: WorldPoint }[];
  playerPos: WorldPoint;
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
 * Pure per-tick proximity-only expansion state machine with hysteresis.
 *
 * Pins unwrap only when the avatar walks close on the same floor: there is no click/tap expansion.
 * - Expands when `dist < expandRadius` (default 1.4 tiles) and only re-collapses
 *   when `dist > collapseRadius` (default 1.7 tiles), preventing boundary flicker.
 * - A pin on another floor is out of reach, however close it is on the map.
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
    const { x, y, z } = pin.ground;
    const dist = Math.hypot(input.playerPos.x - x, input.playerPos.y - y);
    const wasProximity = prev.proximityIds.has(pin.id);
    const isProximity = onSameFloor(input.playerPos.z, z) &&
      (wasProximity ? dist <= collapseRadius : dist < expandRadius);
    if (isProximity) nextProximityIds.add(pin.id);

    const isExpanded = isProximity;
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

/**
 * Computes the continuous screen scale for unwrapped reading bubbles:
 * - For `zoom >= 1`: `zoom` (identical to floating mood emojis).
 * - For `0 < zoom < 1`: `0.85 + 0.15 * zoom` (monotonic, preserves readability at low zoom).
 * Returns `0` for invalid or non-positive zoom values.
 */
export function getPinBubbleScreenScale(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0) return 0;
  return zoom >= 1
    ? zoom
    : PIN_BUBBLE_LOW_ZOOM_FLOOR + PIN_BUBBLE_LOW_ZOOM_SLOPE * zoom;
}

/**
 * Computes the local DOM `transform: scale(...)` factor applied to an unwrapped reading
 * bubble wrapper inside `.lp-world` (which already scales by `zoom`), anchored at the pin's
 * world position `(0, 0)`, so the net screen scale equals `getPinBubbleScreenScale(zoom)`.
 * - For `zoom >= 1`: `1`.
 * - For `0 < zoom < 1`: `(0.85 + 0.15 * zoom) / zoom`.
 */
export function getPinBubbleDomScale(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0) return 1;
  if (zoom >= 1) return 1;
  return getPinBubbleScreenScale(zoom) / zoom;
}

/** Scales a base unwrapped-bubble dimension (px at `zoom = 1`) to CSS screen pixels. */
export function scalePinBubblePx(basePx: number, zoom: number): number {
  if (!Number.isFinite(basePx)) return 0;
  return scaleWorldPx(basePx, getPinBubbleScreenScale(zoom));
}

export interface PinScaledMetrics {
  zoom: number;
  bubbleScreenScale: number;
  bubbleDomScale: number;
  moodBadgeDiameterPx: number;
  collapsedDiameterPx: number;
  collapsedIconPx: number;
  previewDiameterPx: number;
  previewIconPx: number;
  markerAnchorOffsetPx: number;
  bubbleMinWidthPx: number;
  bubbleMaxWidthPx: number;
  bubblePaddingXPx: number;
  bubblePaddingYPx: number;
  bubbleRadiusPx: number;
  bubbleTextSizePx: number;
  bubbleMetaSizePx: number;
  bubbleHeaderIconBoxPx: number;
  bubbleHeaderIconPx: number;
  bubbleAnchorOffsetPx: number;
  bubbleTailSizePx: number;
  actionButtonPx: number;
  actionIconPx: number;
}

/**
 * Computes CSS-pixel dimensions of map pins at `zoom`:
 * - Collapsed markers and placement previews scale linearly with `scaleWorldPx(px, zoom)`,
 *   matching floating mood badges (`24 * zoom` and `28 * zoom`).
 * - Unwrapped reading bubbles and action buttons scale continuously with
 *   `getPinBubbleScreenScale(zoom)`, clamping bubble widths to `viewportWidth` when set.
 */
export function getPinScaledMetrics(zoom: number, viewportWidth?: number): PinScaledMetrics {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 0;
  const bubbleScreenScale = getPinBubbleScreenScale(safeZoom);
  const bubbleDomScale = getPinBubbleDomScale(safeZoom);
  const mood = getMoodBadgeScreenMetrics(safeZoom);
  const maxViewportWidth =
    viewportWidth !== undefined && Number.isFinite(viewportWidth) && viewportWidth > 0
      ? Math.max(0, viewportWidth - PIN_VIEWPORT_EDGE_MARGIN_PX * 2)
      : Infinity;

  return {
    zoom: safeZoom,
    bubbleScreenScale,
    bubbleDomScale,
    moodBadgeDiameterPx: mood.diameterPx,
    collapsedDiameterPx: scaleWorldPx(PIN_COLLAPSED_DIAMETER_WORLD, safeZoom),
    collapsedIconPx: scaleWorldPx(PIN_COLLAPSED_ICON_WORLD, safeZoom),
    previewDiameterPx: scaleWorldPx(PIN_PREVIEW_DIAMETER_WORLD, safeZoom),
    previewIconPx: scaleWorldPx(PIN_PREVIEW_ICON_WORLD, safeZoom),
    markerAnchorOffsetPx: scaleWorldPx(PIN_MARKER_ANCHOR_OFFSET_WORLD, safeZoom),
    bubbleMinWidthPx: Math.min(scalePinBubblePx(PIN_BUBBLE_MIN_WIDTH_WORLD, safeZoom), maxViewportWidth),
    bubbleMaxWidthPx: Math.min(scalePinBubblePx(PIN_BUBBLE_MAX_WIDTH_WORLD, safeZoom), maxViewportWidth),
    bubblePaddingXPx: scalePinBubblePx(PIN_BUBBLE_PADDING_X_WORLD, safeZoom),
    bubblePaddingYPx: scalePinBubblePx(PIN_BUBBLE_PADDING_Y_WORLD, safeZoom),
    bubbleRadiusPx: scalePinBubblePx(PIN_BUBBLE_RADIUS_WORLD, safeZoom),
    bubbleTextSizePx: scalePinBubblePx(PIN_BUBBLE_TEXT_SIZE_WORLD, safeZoom),
    bubbleMetaSizePx: scalePinBubblePx(PIN_BUBBLE_META_SIZE_WORLD, safeZoom),
    bubbleHeaderIconBoxPx: scalePinBubblePx(PIN_BUBBLE_HEADER_ICON_BOX_WORLD, safeZoom),
    bubbleHeaderIconPx: scalePinBubblePx(PIN_BUBBLE_HEADER_ICON_WORLD, safeZoom),
    bubbleAnchorOffsetPx: scalePinBubblePx(PIN_BUBBLE_ANCHOR_OFFSET_WORLD, safeZoom),
    bubbleTailSizePx: scalePinBubblePx(PIN_BUBBLE_TAIL_SIZE_WORLD, safeZoom),
    actionButtonPx: scalePinBubblePx(PIN_ACTION_BUTTON_WORLD, safeZoom),
    actionIconPx: scalePinBubblePx(PIN_ACTION_ICON_WORLD, safeZoom),
  };
}

export interface PinScreenBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

/**
 * Screen-pixel bounding box of a collapsed or placement-preview mail marker anchored
 * at `anchor` (in CSS viewport coordinates) at `zoom`.
 */
export function getPinMarkerScreenBounds(
  anchor: ScreenPoint,
  zoom: number,
  variant: 'collapsed' | 'preview' = 'collapsed',
): PinScreenBounds {
  const diameterWorld =
    variant === 'preview' ? PIN_PREVIEW_DIAMETER_WORLD : PIN_COLLAPSED_DIAMETER_WORLD;
  const diameter = scaleWorldPx(diameterWorld, zoom);
  const offset = scaleWorldPx(PIN_MARKER_ANCHOR_OFFSET_WORLD, zoom);
  const half = diameter / 2;
  const bottom = anchor.y - offset;
  return {
    left: anchor.x - half,
    right: anchor.x + half,
    top: bottom - diameter,
    bottom,
    width: diameter,
    height: diameter,
  };
}

export interface PinBubbleBoundsInput {
  anchor: ScreenPoint;
  zoom: number;
  /** Bubble width in world pixels (or CSS pixels when `unzoomed` is true). Defaults to `PIN_BUBBLE_MAX_WIDTH_WORLD`. */
  widthWorldPx?: number;
  /** Bubble height in world pixels (or CSS pixels when `unzoomed` is true). */
  heightWorldPx: number;
  /** When set, clamps horizontal bounds inside `[edgeMarginPx, viewportWidth - edgeMarginPx]` while keeping the tail attached. */
  viewportWidth?: number;
  edgeMarginPx?: number;
  /** Set true for the unzoomed inline edit card (`scale = 1`). */
  unzoomed?: boolean;
}

export interface PinBubbleScreenBounds extends PinScreenBounds {
  /** Horizontal distance in CSS pixels from `left` to the tail tip (points at `anchor.x`). */
  tailOffsetPx: number;
}

/**
 * Computes the scaled CSS-pixel bounds of an unwrapped pinned note bubble anchored above
 * `anchor`, mirroring the CSS viewport clamping and anchor-attached tail geometry.
 * Reading bubbles scale with `getPinBubbleScreenScale(zoom)`; inline edit cards (`unzoomed`)
 * stay at 1:1 CSS pixels.
 */
export function getPinBubbleScreenBounds(input: PinBubbleBoundsInput): PinBubbleScreenBounds {
  const {
    anchor,
    zoom,
    widthWorldPx = PIN_BUBBLE_MAX_WIDTH_WORLD,
    heightWorldPx,
    viewportWidth,
    edgeMarginPx = PIN_VIEWPORT_EDGE_MARGIN_PX,
    unzoomed = false,
  } = input;

  const effectiveScale = unzoomed ? 1 : getPinBubbleScreenScale(zoom);
  const maxAvailableWidth =
    viewportWidth !== undefined && Number.isFinite(viewportWidth) && viewportWidth > 0
      ? Math.max(0, viewportWidth - edgeMarginPx * 2)
      : Infinity;
  const width = Math.min(scaleWorldPx(widthWorldPx, effectiveScale), maxAvailableWidth);
  const height = scaleWorldPx(heightWorldPx, effectiveScale);
  const anchorOffsetBase = unzoomed
    ? PIN_EDIT_CARD_ANCHOR_OFFSET_CSS
    : PIN_BUBBLE_ANCHOR_OFFSET_WORLD;
  const tailInsetBase = unzoomed ? PIN_EDIT_CARD_TAIL_INSET_CSS : PIN_BUBBLE_TAIL_INSET_WORLD;
  const anchorOffset = scaleWorldPx(anchorOffsetBase, effectiveScale);
  const tailInset = Math.min(width / 2, scaleWorldPx(tailInsetBase, effectiveScale));

  let shift = -width / 2;
  if (viewportWidth !== undefined && Number.isFinite(viewportWidth) && viewportWidth > 0) {
    const minShift = edgeMarginPx - anchor.x;
    const maxShift = viewportWidth - edgeMarginPx - anchor.x - width;
    const clampedToViewport = Math.max(minShift, Math.min(shift, maxShift));
    shift = Math.max(-width + tailInset, Math.min(clampedToViewport, -tailInset));
  }

  const left = anchor.x + shift;
  const bottom = anchor.y - anchorOffset;
  return {
    left,
    right: left + width,
    top: bottom - height,
    bottom,
    width,
    height,
    tailOffsetPx: -shift,
  };
}

export interface PinComposerPositionInput {
  anchorScreen: ScreenPoint | null;
  zoom: number;
  viewportWidth: number;
  viewportHeight: number;
  keyboardInset?: number;
  safeTop?: number;
  safeBottom?: number;
  safeLeft?: number;
  safeRight?: number;
  composerWidth?: number;
  composerHeight?: number;
}

export interface ClampedPinComposerPosition {
  left: number;
  top: number;
  placement: 'above' | 'below';
}

function resolvePinVerticalBounds(
  viewportHeight: number,
  cardHeight: number,
  keyboardInset: number,
  safeTop: number,
  safeBottom: number,
): { minTop: number; availableBottom: number } {
  const minTop = Math.max(0, Number.isFinite(safeTop) ? safeTop : 0) + PIN_COMPOSER_TOP_CLEARANCE_PX;
  const safeInsetBottom = Math.max(0, Number.isFinite(safeBottom) ? safeBottom : 0);
  const safeKeyboard = Math.max(0, Number.isFinite(keyboardInset) ? keyboardInset : 0);
  const bottomClearance = safeKeyboard > 0 ? safeKeyboard + 12 : safeInsetBottom + 12;
  const availableBottom = Math.max(minTop + cardHeight, viewportHeight - bottomClearance);
  return { minTop, availableBottom };
}

/**
 * Anchors and clamps the keyboard-safe note composer above (or below near the top HUD)
 * the zoom-scaled placement preview marker so it never covers the marker, top bar, or keyboard.
 */
export function clampPinComposerPosition(
  input: PinComposerPositionInput,
): ClampedPinComposerPosition {
  const {
    anchorScreen,
    zoom,
    viewportWidth,
    viewportHeight,
    keyboardInset = 0,
    safeTop = 0,
    safeBottom = 0,
    safeLeft = 0,
    safeRight = 0,
    composerWidth = PIN_COMPOSER_WIDTH_CSS,
    composerHeight = PIN_COMPOSER_EST_HEIGHT_CSS,
  } = input;

  const minLeft = Math.max(0, Number.isFinite(safeLeft) ? safeLeft : 0) + PIN_COMPOSER_EDGE_MARGIN_PX;
  const rightMargin =
    Math.max(0, Number.isFinite(safeRight) ? safeRight : 0) + PIN_COMPOSER_EDGE_MARGIN_PX;

  const cardWidth = Math.min(
    composerWidth,
    Math.max(220, viewportWidth - minLeft - rightMargin),
  );
  const { minTop, availableBottom } = resolvePinVerticalBounds(
    viewportHeight,
    composerHeight,
    keyboardInset,
    safeTop,
    safeBottom,
  );

  let targetX = viewportWidth / 2;
  let targetY = availableBottom - composerHeight / 2;
  let placement: 'above' | 'below' = 'above';

  if (
    anchorScreen &&
    Number.isFinite(anchorScreen.x) &&
    Number.isFinite(anchorScreen.y) &&
    Number.isFinite(zoom) &&
    zoom > 0
  ) {
    targetX = anchorScreen.x;
    const previewBounds = getPinMarkerScreenBounds(anchorScreen, zoom, 'preview');
    const shadowHalfHeight = scaleWorldPx(PIN_SHADOW_HEIGHT_WORLD / 2, zoom);
    const aboveTop = previewBounds.top - composerHeight - 10;
    if (aboveTop >= minTop) {
      targetY = aboveTop;
      placement = 'above';
    } else {
      targetY = anchorScreen.y + shadowHalfHeight + 10;
      placement = 'below';
    }
  }

  const left = Math.round(
    Math.max(minLeft, Math.min(targetX - cardWidth / 2, viewportWidth - cardWidth - rightMargin)),
  );
  const top = Math.round(
    Math.max(minTop, Math.min(targetY, availableBottom - composerHeight)),
  );
  return { left, top, placement };
}

export interface PinEditCardShiftInput {
  /** Screen-space anchor of the pin `(0, 0)` origin. */
  anchorScreen: ScreenPoint | null;
  viewportHeight: number;
  keyboardInset?: number;
  safeTop?: number;
  safeBottom?: number;
  cardHeight?: number;
  anchorOffsetPx?: number;
}

export interface ClampedPinEditCardShift {
  /** Vertical translate delta in CSS px applied to `.lp-pin-card-editing` (negative lifts up). */
  shiftY: number;
  /** Resulting top edge of the edit card in viewport CSS px, or null when anchor is missing. */
  top: number | null;
  /** True when the card shifted away from its natural pin anchor (pointer tail hides). */
  detached: boolean;
}

/**
 * Shares the same safe-top & soft-keyboard vertical clamping band as `clampPinComposerPosition`
 * for the unzoomed 1:1 inline pin edit card rendered inside `MapPinsOverlay`.
 */
export function clampPinEditCardShift(
  input: PinEditCardShiftInput,
): ClampedPinEditCardShift {
  const {
    anchorScreen,
    viewportHeight,
    keyboardInset = 0,
    safeTop = 0,
    safeBottom = 0,
    cardHeight = PIN_EDIT_CARD_EST_HEIGHT_CSS,
    anchorOffsetPx = PIN_EDIT_CARD_ANCHOR_OFFSET_CSS,
  } = input;

  if (
    !anchorScreen ||
    !Number.isFinite(anchorScreen.y) ||
    !Number.isFinite(viewportHeight) ||
    viewportHeight <= 0
  ) {
    return { shiftY: 0, top: null, detached: false };
  }

  const { minTop, availableBottom } = resolvePinVerticalBounds(
    viewportHeight,
    cardHeight,
    keyboardInset,
    safeTop,
    safeBottom,
  );
  const maxTop = availableBottom - cardHeight;
  const naturalBottom = anchorScreen.y - anchorOffsetPx;
  const naturalTop = naturalBottom - cardHeight;
  const clampedTop = Math.round(Math.max(minTop, Math.min(naturalTop, maxTop)));
  const shiftY = Math.round(clampedTop - naturalTop);
  return {
    shiftY,
    top: clampedTop,
    detached: Math.abs(shiftY) > 4,
  };
}
