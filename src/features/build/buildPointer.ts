import type { RefObject } from 'react';
import { TILE_HEIGHT, worldToScreen, type ScreenPoint } from '@/engine/isoMath';
import { audioEngine } from '@/lib/audio';
import { deriveCamera, type WorldView } from '../shared/worldView';
import { edgePanSpeed, panBy } from './buildCamera';
import type { GestureHost, GesturePointer } from './buildGesture';
import { aimAtPoint, type AimView } from './buildGrid';
import { handOf, previewOf, settingOf, useBuildStore, type AimSource } from './buildStore';
import { rotatedSize } from './placement';
import { selectables } from './selectable';

/** Between the fingertip and the front corner of the footprint that floats above it. */
const FINGER_CLEARANCE_PX = 46;
/** A finger that only rests on an item after picking it up does not move it yet. */
const FINGER_REST_PX = 6;
/** How far from the middle of something small a finger still means it. */
const TOUCH_REACH_PX = 26;
/** The same for something on a table. The table around it wants to be touched too. */
const SMALL_REACH_PX = 16;
/** The longest step of a moving map, for a tab that was away in the middle of a drag. */
const MAX_FRAME_SECONDS = 0.05;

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

export const aimViewOf = (view: WorldView): AimView => ({
  camera: deriveCamera(view), pickTile: (screen) => view.pickTile(screen),
});

/** Holds the item in hand over a point of the map. */
export function aimAtScreen(view: WorldView, point: ScreenPoint, source: AimSource): void {
  const { homeLevel, aimAt } = store();
  const hand = handOf(store());
  if (!hand) return;
  const { room, others } = settingOf(store(), hand.key);
  const aimed = aimAtPoint(point, aimViewOf(view), room, others, hand.item, hand.rotation, homeLevel);
  aimAt(aimed.origin.x, aimed.origin.y, source, aimed.level);
}

/**
 * What a finger was meant for, by its key. `hit` is what it has landed on, if anything.
 * That goes for a table too, as long as there is nothing on it right below the finger.
 */
export function keyNear(view: WorldView, point: ScreenPoint, hit: string | null): string | null {
  const camera = deriveCamera(view);
  const { layout, placements, homeLevel } = store();
  let best: { key: string; far: number } | null = null;
  for (const { key, middle, small, throughDeck } of selectables(layout, placements, homeLevel)) {
    if (throughDeck || (hit !== null && !small)) continue;
    const { x, y } = worldToScreen(middle, camera);
    const far = Math.hypot(point.x - x, point.y - y);
    if (far <= (hit === null ? TOUCH_REACH_PX : SMALL_REACH_PX) && (!best || far < best.far)) best = { key, far };
  }
  return best?.key ?? hit;
}

/** Whether a finger is on the footprint in hand, or right next to something small. */
export function isNearHand(view: WorldView, point: ScreenPoint): boolean {
  const middle = handMiddle(view);
  return middle !== null && Math.hypot(point.x - middle.x, point.y - middle.y) <= TOUCH_REACH_PX;
}

/** Connects the gestures to the store and to the camera. `size` is that of the map on the screen. */
export function createGestureHost(
  view: RefObject<WorldView | null>, size: () => { width: number; height: number },
): GestureHost & { dispose: () => void } {
  let pickedUp = false;
  let drag: {
    from: ScreenPoint;
    /** Where the pointer is now. */
    at: ScreenPoint;
    type: GesturePointer;
    /** From the middle of the footprint to the pointer. */
    grab: ScreenPoint;
    moved: boolean;
    before: { aim: ScreenPoint | null; level: string; aimSource: AimSource };
    pickedUp: boolean;
  } | null = null;
  let shift = { x: 0, y: 0 };
  let frame = 0;
  let edgeFrame = 0;
  let edgeTime: number | null = null;

  function flushPan() {
    frame = 0;
    if (view.current) panBy(view.current, shift.x, shift.y);
    shift = { x: 0, y: 0 };
  }

  /** Holds the item over the pointer, wherever the camera is by now. */
  function follow() {
    const hand = handOf(store());
    if (!drag?.moved || !hand || !view.current) return;
    const { at, grab, type } = drag;
    if (type === 'mouse') {
      aimAtScreen(view.current, { x: at.x - grab.x, y: at.y - grab.y }, 'pointer');
      return;
    }
    const { width, depth } = rotatedSize(hand.item, hand.rotation);
    const half = ((width + depth) * TILE_HEIGHT * deriveCamera(view.current).zoom) / 4;
    aimAtScreen(view.current, { x: at.x, y: at.y - half - FINGER_CLEARANCE_PX }, 'pointer');
  }

  /** Near an edge the map moves along, for as long as the item is held there. */
  function panAtEdge(now: number) {
    edgeFrame = 0;
    const seconds = Math.min(MAX_FRAME_SECONDS, (now - (edgeTime ?? now)) / 1000);
    edgeTime = null;
    if (!drag?.moved || !view.current) return;
    // The camera has moved since the last frame, and the floor below the pointer with it.
    follow();
    const { width, height } = size();
    const speed = edgePanSpeed(drag.at, drag.from, width, height);
    if (speed.x === 0 && speed.y === 0) return;
    edgeTime = now;
    panBy(view.current, speed.x * seconds, speed.y * seconds);
    edgeFrame = requestAnimationFrame(panAtEdge);
  }

  function endDrag() {
    cancelAnimationFrame(edgeFrame);
    edgeFrame = 0;
    edgeTime = null;
    drag = null;
  }

  return {
    holding: () => handOf(store()) !== null,

    pickUp(key) {
      store().select(key);
      pickedUp = store().startMoving();
      return pickedUp;
    },

    dragStart(point, type) {
      const { aim, level, aimSource, setDragging } = store();
      const middle = view.current && handMiddle(view.current);
      drag = {
        from: point,
        at: point,
        type,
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

    dragMove(point) {
      if (!drag) return;
      drag.at = point;
      drag.moved ||= Math.hypot(point.x - drag.from.x, point.y - drag.from.y) > FINGER_REST_PX;
      follow();
      if (drag.moved) edgeFrame ||= requestAnimationFrame(panAtEdge);
    },

    dragEnd(type) {
      endDrag();
      store().setDragging(false);
      if (type === 'mouse') store().confirm();
    },

    dragCancel() {
      const { setDragging, stepBack, aimAt } = store();
      setDragging(false);
      if (drag?.pickedUp) stepBack();
      else if (drag?.before.aim) aimAt(drag.before.aim.x, drag.before.aim.y, drag.before.aimSource, drag.before.level);
      endDrag();
    },

    pan(dx, dy) {
      shift = { x: shift.x + dx, y: shift.y + dy };
      frame ||= requestAnimationFrame(flushPan);
    },

    tapItem(key) {
      audioEngine.play('ui.inspectorTap');
      store().select(key);
    },

    tapFloor(point, type) {
      if (!handOf(store())) {
        if (store().brush !== 'arrange') return;
        store().select(null);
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
      endDrag();
    },
  };
}
