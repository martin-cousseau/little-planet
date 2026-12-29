import { useEffect, useRef, type RefObject } from 'react';
import type { CameraState, ScreenPoint, WorldPoint } from '@/engine/isoMath';
import { TILE_HEIGHT, TILE_WIDTH } from '@/engine/isoMath';
import type { HeldItem, PickTileOptions } from '@/engine/types';

/** The parts of IsoRenderer that the overlays use. */
export interface WorldView {
  screenToWorld(screen: ScreenPoint, z?: number): WorldPoint;
  pickTile(screen: ScreenPoint, options?: PickTileOptions): WorldPoint | null;
  pickPet(screen: ScreenPoint): string | null;
  /** How opaque a floor above another one is shown right now. Solid if it is missing. */
  readonly deckAlpha?: number;
  /** Eases to a zoom level, while the point of the screen at `pivot` stays where it is. */
  setZoom?(value: number, pivot?: ScreenPoint): void;
  /** Shows the item in hand on a canvas above the map. Call it on every frame. */
  drawHeld?(canvas: HTMLCanvasElement, held: HeldItem, nowMs: number): void;
}

const PROBE_PX = 64;

/** The camera of a view, worked out from where two points of the screen lie in the world. */
export function deriveCamera(view: Pick<WorldView, 'screenToWorld'>): CameraState {
  const a = view.screenToWorld({ x: 0, y: 0 });
  const b = view.screenToWorld({ x: PROBE_PX, y: 0 });
  // Unzoomed world pixels, as in worldToScreen.
  const across = (point: WorldPoint) => (point.x - point.y) * (TILE_WIDTH / 2);
  const zoom = PROBE_PX / (across(b) - across(a));
  return {
    originX: -across(a) * zoom,
    originY: -(a.x + a.y) * (TILE_HEIGHT / 2) * zoom,
    zoom,
  };
}

/**
 * Keeps an `.lp-world` element on the camera, without rendering. `onFrame` runs on every frame,
 * for what changes while the camera stands still.
 */
export function useCameraTransform(
  element: RefObject<HTMLElement | null>,
  view: RefObject<WorldView | null>,
  onCameraUpdate?: (camera: CameraState, element: HTMLElement) => void,
  onFrame?: (view: WorldView, element: HTMLElement) => void,
): void {
  const onCameraUpdateRef = useRef(onCameraUpdate);
  const onFrameRef = useRef(onFrame);
  useEffect(() => {
    onCameraUpdateRef.current = onCameraUpdate;
    onFrameRef.current = onFrame;
  }, [onCameraUpdate, onFrame]);

  useEffect(() => {
    let raf = 0;
    let last = '';
    function follow() {
      raf = requestAnimationFrame(follow);
      if (!view.current || !element.current) return;
      onFrameRef.current?.(view.current, element.current);
      const camera = deriveCamera(view.current);
      const { originX, originY, zoom } = camera;
      if (!Number.isFinite(zoom) || zoom <= 0) return;
      const transform = `translate(${originX.toFixed(2)}px, ${originY.toFixed(2)}px) scale(${zoom.toFixed(5)})`;
      if (transform === last) return;
      last = transform;
      element.current.style.transform = transform;
      element.current.style.setProperty('--lp-zoom', zoom.toFixed(5));
      element.current.style.setProperty('--lp-origin-x', `${originX.toFixed(2)}px`);
      element.current.style.setProperty('--lp-origin-y', `${originY.toFixed(2)}px`);
      onCameraUpdateRef.current?.(camera, element.current);
      element.current.dataset.cameraReady = 'true';
    }
    // Frame callbacks run in the order in which they were asked for. The stage
    // mounts after its children, so waiting a moment puts this after the camera
    // has moved, and the overlays never trail it by a frame.
    const timer = setTimeout(() => {
      raf = requestAnimationFrame(follow);
    });
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(raf);
    };
  }, [element, view]);
}
