import { MAX_ZOOM, TILE_WIDTH, worldToScreen, type ScreenPoint, type WorldPoint } from '@/engine/isoMath';
import { deriveCamera, type WorldView } from '../shared/worldView';

/** A tile that is narrower than this on the screen cannot be aimed at with a finger. */
export const MIN_TILE_PX = 36;
/** A little above the minimum, so that a small pinch does not fall below it right away. */
export const BUILD_ZOOM = 40 / TILE_WIDTH;

export const tilesTooSmall = (zoom: number) => zoom * TILE_WIDTH < MIN_TILE_PX;

/** So little that nobody can see it, and enough to move the camera with. */
const NUDGE = 1e-6;

/**
 * Moves the camera without zooming. The renderer only knows how to zoom around a
 * point. Zooming by a millionth around a point that is far away is a shift.
 * Call it once per frame, because the renderer keeps only the last request.
 */
export function panBy(view: WorldView, dx: number, dy: number): void {
  if (!view.setZoom || (dx === 0 && dy === 0)) return;
  const { zoom } = deriveCamera(view);
  const factor = zoom * (1 + NUDGE) < MAX_ZOOM ? 1 + NUDGE : 1 - NUDGE;
  view.setZoom(zoom * factor, { x: dx / (1 - factor), y: dy / (1 - factor) });
}

/** Brings a point of the world to a point of the screen, and zooms in if it is further out than `minZoom`. */
export function frameWorld(view: WorldView, world: WorldPoint, target: ScreenPoint, minZoom: number): void {
  const camera = deriveCamera(view);
  const now = worldToScreen(world, camera);
  const factor = Math.max(camera.zoom, minZoom) / camera.zoom;
  if (factor < 1.002) {
    panBy(view, target.x - now.x, target.y - now.y);
    return;
  }
  view.setZoom?.(camera.zoom * factor, {
    x: (target.x - now.x * factor) / (1 - factor),
    y: (target.y - now.y * factor) / (1 - factor),
  });
}

/** The same places as in phase23.css: next to the map on a wide or a low screen, and below it otherwise. */
export const SIDE_PALETTE_QUERY = '(min-width: 768px), (max-height: 520px) and (orientation: landscape)';

interface Insets { left: number; top: number; right: number; bottom: number }

/** How much of the map the toolbar, the palette and the action card cover. */
function coveredInsets(): Insets {
  const side = typeof window !== 'undefined' && Boolean(window.matchMedia?.(SIDE_PALETTE_QUERY).matches);
  return side ? { left: 16, top: 76, right: 330, bottom: 130 } : { left: 12, top: 124, right: 12, bottom: 250 };
}

/** The middle of the part of the map that nothing covers. */
export function freeCenter(width: number, height: number): ScreenPoint {
  const { left, top, right, bottom } = coveredInsets();
  return { x: (left + Math.max(left, width - right)) / 2, y: (top + Math.max(top, height - bottom)) / 2 };
}

const MARGIN = 48;
/** An item reaches up from the tiles that it stands on. */
const HEADROOM = 130;

/** The shift that brings a footprint back into the free part of the map, or null if it is there already. */
export function shiftIntoView(point: ScreenPoint, width: number, height: number): ScreenPoint | null {
  const { left, top, right, bottom } = coveredInsets();
  const into = (value: number, from: number, to: number) =>
    (to <= from ? (from + to) / 2 : Math.min(to, Math.max(from, value))) - value;
  const x = into(point.x, left + MARGIN, width - right - MARGIN);
  const y = into(point.y, top + HEADROOM, height - bottom - MARGIN);
  return x === 0 && y === 0 ? null : { x, y };
}
