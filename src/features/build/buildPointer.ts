import type { RefObject } from 'react';
import { TILE_HEIGHT, worldToScreen, type ScreenPoint } from '@/engine/isoMath';
import { audioEngine } from '@/lib/audio';
import { deriveCamera, type WorldView } from '../shared/worldView';
import { panBy } from './buildCamera';
import type { GestureHost, GesturePointer } from './buildGesture';
import { aimAtPoint } from './buildGrid';
import { handOf, previewOf, useBuildStore, type AimSource } from './buildStore';
import { findCatalogItem } from './catalog';
import { rotatedSize } from './placement';

/** Between the fingertip and the front corner of the footprint that floats above it. */
const FINGER_CLEARANCE_PX = 46;
/** A finger that only rests on an item after picking it up does not move it yet. */
const FINGER_REST_PX = 6;
/** How far from the middle of something small a finger still means it. */
const TOUCH_REACH_PX = 26;

const store = useBuildStore.getState;

/** Where the middle of the footprint in hand is on the screen. */
export function handMiddle(view: WorldView): ScreenPoint | null {
  const state = store();
  const hand = handOf(state);
  const preview = previewOf(state);
  if (!hand || !preview || !state.aim) return null;
  const { width, depth } = rotatedSize(hand.item, hand.rotation);
  const { aim: { x, y } } = state;
  return worldToScreen({ x: x + width / 2, y: y + depth / 2, z: preview.elevation }, deriveCamera(view));
}

/** Holds the item in hand over a point of the map. */
export function aimAtScreen(view: WorldView, point: ScreenPoint, source: AimSource): void {
  const { placements, level, aimAt } = store();
  const hand = handOf(store());
  if (!hand) return;
  const aimed = aimAtPoint(
    point, { camera: deriveCamera(view), pickTile: (screen) => view.pickTile(screen) },
    placements, hand.item, hand.rotation, level, hand.placementId);
  aimAt(aimed.origin.x, aimed.origin.y, source, aimed.level);
}

/** The placed item that a finger next to it was meant for. */
export function placementNear(view: WorldView, point: ScreenPoint): string | null {
  const camera = deriveCamera(view);
  let best: { id: string; far: number } | null = null;
  for (const { id, catalog_item_id, rotation, tile_x, tile_y, elevation } of store().placements) {
    const item = findCatalogItem(catalog_item_id);
    if (!item) continue;
    const { width, depth } = rotatedSize(item, rotation);
    const middle = worldToScreen(
      { x: tile_x + width / 2, y: tile_y + depth / 2, z: elevation + item.footprint.height / 2 }, camera);
    const far = Math.hypot(point.x - middle.x, point.y - middle.y);
    if (far <= TOUCH_REACH_PX && (!best || far < best.far)) best = { id, far };
  }
  return best?.id ?? null;
}

/** Whether a finger is on the footprint in hand, or right next to something small. */
export function isNearHand(view: WorldView, point: ScreenPoint): boolean {
  const middle = handMiddle(view);
  return middle !== null && Math.hypot(point.x - middle.x, point.y - middle.y) <= TOUCH_REACH_PX;
}

/** Connects the gestures to the store and to the camera. */
export function createGestureHost(view: RefObject<WorldView | null>): GestureHost & { dispose: () => void } {
  let pickedUp = false;
  let drag: {
    from: ScreenPoint;
    /** From the middle of the footprint to the pointer. */
    grab: ScreenPoint;
    moved: boolean;
    before: { aim: ScreenPoint | null; level: string; aimSource: AimSource };
    pickedUp: boolean;
  } | null = null;
  let shift = { x: 0, y: 0 };
  let frame = 0;

  function flushPan() {
    frame = 0;
    if (view.current) panBy(view.current, shift.x, shift.y);
    shift = { x: 0, y: 0 };
  }

  return {
    holding: () => handOf(store()) !== null,

    pickUp(id) {
      store().selectPlacement(id);
      pickedUp = store().startMoving();
      return pickedUp;
    },

    dragStart(point, type) {
      const { aim, level, aimSource, setDragging } = store();
      const middle = view.current && handMiddle(view.current);
      drag = {
        from: point,
        grab: middle ? { x: point.x - middle.x, y: point.y - middle.y } : { x: 0, y: 0 },
        moved: type === 'mouse' || !pickedUp,
        before: { aim, level, aimSource },
        pickedUp,
      };
      setDragging(true);
      if (type === 'touch' && pickedUp) {
        // Android only. iOS has no vibration for web pages.
        navigator.vibrate?.(12);
        audioEngine.play('ui.inspectorTap');
      }
      pickedUp = false;
    },

    dragMove(point: ScreenPoint, type: GesturePointer) {
      const hand = handOf(store());
      if (!drag || !hand || !view.current) return;
      drag.moved ||= Math.hypot(point.x - drag.from.x, point.y - drag.from.y) > FINGER_REST_PX;
      if (!drag.moved) return;
      if (type === 'mouse') {
        aimAtScreen(view.current, { x: point.x - drag.grab.x, y: point.y - drag.grab.y }, 'pointer');
        return;
      }
      const { width, depth } = rotatedSize(hand.item, hand.rotation);
      const half = ((width + depth) * TILE_HEIGHT * deriveCamera(view.current).zoom) / 4;
      aimAtScreen(view.current, { x: point.x, y: point.y - half - FINGER_CLEARANCE_PX }, 'pointer');
    },

    dragEnd(type) {
      drag = null;
      store().setDragging(false);
      if (type === 'mouse') store().confirm();
    },

    dragCancel() {
      const { setDragging, stepBack, aimAt } = store();
      setDragging(false);
      if (drag?.pickedUp) stepBack();
      else if (drag?.before.aim) aimAt(drag.before.aim.x, drag.before.aim.y, drag.before.aimSource, drag.before.level);
      drag = null;
    },

    pan(dx, dy) {
      shift = { x: shift.x + dx, y: shift.y + dy };
      frame ||= requestAnimationFrame(flushPan);
    },

    tapItem(id) {
      audioEngine.play('ui.inspectorTap');
      store().selectPlacement(id);
    },

    tapFloor(point, type) {
      if (!handOf(store())) {
        store().selectPlacement(null);
        return;
      }
      if (!view.current) return;
      aimAtScreen(view.current, point, type === 'mouse' ? 'hover' : 'pointer');
      if (type === 'mouse') store().confirm();
    },

    hover(point) {
      const { aimSource } = store();
      if (view.current && (aimSource === 'start' || aimSource === 'hover')) aimAtScreen(view.current, point, 'hover');
    },

    dispose() {
      cancelAnimationFrame(frame);
    },
  };
}
