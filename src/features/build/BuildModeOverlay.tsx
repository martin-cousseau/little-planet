'use client';

import {
  memo, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode, type RefObject,
} from 'react';
import { worldToScreen } from '@/engine/isoMath';
import { outlineOf, type SpotProblem } from '@/engine/layout/validate';
import type { HeldItem, ScreenBounds } from '@/engine/types';
import { CheckIcon, CloseIcon } from '@/hud/icons';
import { audioEngine } from '@/lib/audio';
import { useWorldStore } from '@/store/worldStore';
import { SearchIcon, WarningIcon } from '../shared/icons';
import { deriveCamera, useCameraTransform, type WorldView } from '../shared/worldView';
import { BUILD_ZOOM, frameWorld, freeCenter, panBy, shiftIntoView, tilesTooSmall } from './buildCamera';
import { BuildGesture, type GestureSample, type GestureTarget } from './buildGesture';
import { floorAt, levelCenter, nearestFit, PREVIEW_REASONS, type PlacementPreview } from './buildGrid';
import { isMapItem } from './buildItem';
import { aimViewOf, createGestureHost, handMiddle, isNearHand, keyNear } from './buildPointer';
import { handOf, itemOf, previewOf, rescueFor, settingOf, stuckIn, useBuildStore, type Hand } from './buildStore';
import { boxPath, footprintPath, WORLD_PIXELS } from './furnitureArt';
import { boundsOf, heldOf } from './held';
import { isDeck, levelElevation, levelIdAt } from './layoutWorld';
import { furnitureHitPath } from './nb3Furniture';
import { rotatedSize } from './placement';
import { selectables, type Selectable } from './selectable';
import { EdgeHandles, PaintOverlay, PlatformOverlay } from './SurfaceOverlay';
import { TileGrid } from './TileGridOverlay';

interface HitAreaProps {
  target: Selectable;
  selected: boolean;
  /** False while something is in hand. Then a tap means the floor behind it. */
  selectable: boolean;
  stuckProblem?: SpotProblem;
}

function HitPath({ bounds: { left, top, right, bottom }, path, active = true, ghost = false }: {
  bounds: ScreenBounds;
  path: string;
  active?: boolean;
  /** That of the item in hand. */
  ghost?: boolean;
}) {
  return (
    <svg
      aria-hidden="true"
      width={right - left}
      height={bottom - top}
      viewBox={`${left} ${top} ${right - left} ${bottom - top}`}
      className="pointer-events-none absolute block overflow-visible"
      style={{ left, top }}
    >
      <path data-ghost-hit={ghost || undefined} d={path} fill="transparent" pointerEvents={active ? 'all' : 'none'} />
    </svg>
  );
}

/**
 * An invisible target above something that the canvas shows, and a ring around it once it is selected.
 * Taps and drags are up to `BuildGesture`; the click here is that of a keyboard or a screen reader.
 */
const HitArea = memo(function HitArea({ target, selected, selectable, stuckProblem }: HitAreaProps) {
  const { key, label, origin, bounds, hit, ring, zIndex, throughDeck } = target;
  const tappable = selectable && !throughDeck;
  function select() {
    audioEngine.play('ui.inspectorTap');
    useBuildStore.getState().select(key);
  }
  return (
    <div
      role={selectable ? 'button' : undefined}
      tabIndex={selectable ? 0 : undefined}
      aria-label={selectable
        ? (stuckProblem ? `Select ${label}, stuck: ${PREVIEW_REASONS[stuckProblem]}` : `Select ${label}`)
        : undefined}
      aria-pressed={selectable ? selected : undefined}
      data-build-key={key}
      onClick={(event) => {
        if (selectable && event.detail === 0) select();
      }}
      onKeyDown={(event) => {
        if (selectable && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          select();
        }
      }}
      className={`absolute ${tappable ? 'cursor-grab' : ''}`}
      style={{ left: origin.x, top: origin.y, zIndex }}
    >
      {selected && (
        <svg aria-hidden="true" className="absolute left-0 top-0 h-px w-px overflow-visible">
          {/* As long as it is in hand, this is where it came from. */}
          <path d={ring} className="lp-footprint" data-tone={selectable ? 'selected' : 'from'} />
        </svg>
      )}
      <HitPath bounds={bounds} path={hit} active={tappable} />
    </div>
  );
});

/** The canvas above the tiles, on which the engine draws the item in hand. */
function HeldCanvas({ view }: { view: RefObject<WorldView | null> }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let raf = 0;
    function paint(now: number) {
      raf = requestAnimationFrame(paint);
      const held = heldOf(useBuildStore.getState());
      if (held && ref.current) view.current?.drawHeld?.(ref.current, held, now);
    }
    // After the frame of the stage, like the camera of the overlay. See `useCameraTransform`.
    const timer = setTimeout(() => {
      raf = requestAnimationFrame(paint);
    });
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(raf);
    };
  }, [view]);
  return <canvas ref={ref} aria-hidden="true" data-held-canvas="" className="pointer-events-none absolute inset-0 h-full w-full" />;
}

/** What the canvas cannot do for the item in hand: take the pointer, and say whether it fits. */
function HeldHandle({ held, hit, reason }: { held: HeldItem; hit: string; reason: PlacementPreview['reason'] }) {
  const { at, ok, lift, objects, furniture } = held;
  const origin = worldToScreen(at, WORLD_PIXELS);
  const bounds = useMemo(() => boundsOf({ objects, furniture }), [objects, furniture]);
  const middle = (bounds.left + bounds.right) / 2;
  return (
    <div
      data-build-ghost=""
      data-ok={ok}
      className="absolute"
      style={{ left: origin.x, top: origin.y }}
    >
      <div className="absolute cursor-grab" style={{ top: -lift }}>
        <HitPath bounds={bounds} path={hit} ghost />
      </div>
      <div className="absolute" style={{ left: middle, top: bounds.top - lift - 8 }}>
        <div className="lp-unzoom">
          <p
            className="lp-ghost-badge"
            data-tone={ok ? 'ok' : 'bad'}
            style={{ '--wx': `${origin.x + middle}px` } as CSSProperties}
          >
            <span className="lp-ghost-mark">{ok ? <CheckIcon size={15} /> : <CloseIcon size={15} />}</span>
            {reason && <span className="pr-2.5">{PREVIEW_REASONS[reason]}</span>}
          </p>
        </div>
      </div>
    </div>
  );
}

/** What of an item in hand can be grabbed. */
function handlePath({ item, rotation }: Hand): string {
  if (!isMapItem(item)) return furnitureHitPath(item, rotation);
  const { width, depth } = rotatedSize(item, rotation);
  return boxPath({ xMin: 0, xMax: width, yMin: 0, yMax: depth, zMin: 0, zMax: item.footprint.height });
}

/** Where a finger has to hit tiles, they have to be large enough for it. */
const isPhone = () => window.innerWidth < 768 || window.innerHeight <= 520;

const mapSize = (element: HTMLElement | null) => ({
  width: element?.clientWidth || window.innerWidth, height: element?.clientHeight || window.innerHeight,
});

/** The drag goes on over the palette, and after the element under the finger has changed. */
function capture(element: HTMLElement, pointerId: number) {
  try {
    element.setPointerCapture(pointerId);
  } catch {
    // The pointer has left already. Its end arrives as a cancel.
  }
}

interface BuildModeOverlayProps {
  view: RefObject<WorldView | null>;
  /** Optional world-pixel children layered inside `.lp-world`. */
  children?: ReactNode;
}

function ActiveBuildOverlay({ view, children }: BuildModeOverlayProps) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const aboveRef = useRef<HTMLDivElement>(null);
  const gestureRef = useRef<BuildGesture | null>(null);
  const [tooSmall, setTooSmall] = useState(false);
  useCameraTransform(worldRef, view, ({ zoom }) => setTooSmall(tilesTooSmall(zoom) && isPhone()));
  useCameraTransform(aboveRef, view);

  const layout = useBuildStore((state) => state.layout);
  const placements = useBuildStore((state) => state.placements);
  const catalogId = useBuildStore((state) => state.selectedCatalogItemId);
  const catalogVariant = useBuildStore((state) => state.selectedVariant);
  const rotation = useBuildStore((state) => state.rotation);
  const selectedKey = useBuildStore((state) => state.selectedKey);
  const moving = useBuildStore((state) => state.moving);
  const aim = useBuildStore((state) => state.aim);
  const aimSource = useBuildStore((state) => state.aimSource);
  const dragging = useBuildStore((state) => state.dragging);
  const level = useBuildStore((state) => state.level);
  const brush = useBuildStore(state => state.brush);
  const homeLevel = useBuildStore((state) => state.homeLevel);
  const preview = useBuildStore(previewOf);
  const held = useBuildStore(heldOf);
  const stuck = useBuildStore(stuckIn);
  const rescue = useBuildStore(rescueFor);

  const hand = useMemo(() => handOf({
    layout, moving, rotation, selectedCatalogItemId: catalogId, selectedVariant: catalogVariant, selectedKey,
  }), [layout, moving, rotation, catalogId, catalogVariant, selectedKey]);
  const holding = hand !== null;
  const heldKey = hand?.key;
  const { room, others } = useBuildStore((state) => settingOf(state, heldKey));
  const targets = brush !== 'arrange' ? [] : selectables(layout, placements, homeLevel);
  const hit = useMemo(() => hand && handlePath(hand), [hand]);
  const stuckByKey = useMemo(() => new Map(stuck.map(({ key, problem }) => [key, problem])), [stuck]);
  const rescueOutline = useMemo(() => {
    if (holding || !selectedKey || !rescue) return null;
    const item = itemOf(layout, selectedKey)?.item;
    if (!item) return null;
    const size = isMapItem(item) ? outlineOf(item.objectId, rescue.rotation) : rotatedSize(item, rescue.rotation);
    if (!size) return null;
    const inset = Math.min(0.04, size.width / 4, size.depth / 4);
    return {
      origin: worldToScreen({ x: rescue.origin.x, y: rescue.origin.y, z: levelElevation(rescue.level) }, WORLD_PIXELS),
      path: footprintPath(size.width, size.depth, inset),
    };
  }, [holding, selectedKey, rescue, layout]);

  useEffect(() => {
    const host = createGestureHost(view, () => mapSize(surfaceRef.current));
    const gesture = new BuildGesture(host);
    gestureRef.current = gesture;
    // A second finger may also come down on the palette.
    function onPointerDown(event: globalThis.PointerEvent) {
      if (event.pointerType !== 'mouse') gesture.otherPointerDown(event.pointerId);
    }
    window.addEventListener('pointerdown', onPointerDown, { capture: true });
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, { capture: true });
      gesture.dispose();
      host.dispose();
      gestureRef.current = null;
    };
  }, [view]);

  // On a phone the whole room is on the screen at first, with tiles far too small for a finger.
  useEffect(() => {
    const current = view.current;
    if (!current || !isPhone()) return;
    const { zoom } = deriveCamera(current);
    if (!tilesTooSmall(zoom)) return;
    const { width, height } = mapSize(surfaceRef.current);
    const { x, y, z } = useWorldStore.getState().localPlayer;
    frameWorld(current, { x, y, z }, freeCenter(width, height), BUILD_ZOOM);
    return () => {
      // Back to the whole room, unless the player has chosen a zoom of their own meanwhile.
      if (Math.abs(deriveCamera(current).zoom - BUILD_ZOOM) < 0.01) current.setZoom?.(zoom);
    };
  }, [view]);

  // Something new appears on the map right away, so that it can be placed without a mouse too.
  useEffect(() => {
    if (!holding) return;
    surfaceRef.current?.focus({ preventScroll: true });
    const state = useBuildStore.getState();
    const fresh = handOf(state);
    if (!fresh || state.aim) return;
    const { width, height } = mapSize(surfaceRef.current);
    const setting = settingOf(state, fresh.key);
    const seen = view.current &&
      floorAt(aimViewOf(view.current), setting.room.grid, freeCenter(width, height), state.homeLevel);
    const floor = seen ? levelIdAt(seen.z) : state.level;
    const around = seen ?? levelCenter(setting.room.grid, floor);
    const tile = { x: Math.floor(around.x), y: Math.floor(around.y) };
    const spot = nearestFit(setting.room, setting.others, fresh.item, fresh.rotation, tile, floor) ?? tile;
    state.aimAt(spot.x, spot.y, 'start', floor);
  }, [holding, catalogId, heldKey, view]);

  // The arrow keys and the level chips can take it to where nobody is looking.
  useEffect(() => {
    if (!aim || !view.current || (aimSource !== 'key' && aimSource !== 'start')) return;
    const middle = handMiddle(view.current);
    if (!middle) return;
    const { width, height } = mapSize(surfaceRef.current);
    const shift = shiftIntoView(middle, width, height);
    if (shift) panBy(view.current, shift.x, shift.y);
  }, [aim, aimSource, view]);

  function sampleOf(event: PointerEvent<HTMLElement>): GestureSample {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      id: event.pointerId, type: event.pointerType === 'mouse' ? 'mouse' : 'touch',
      x: event.clientX - box.left, y: event.clientY - box.top,
    };
  }

  function targetOf(event: PointerEvent<HTMLElement>, sample: GestureSample): GestureTarget {
    if (brush !== 'arrange') return { kind: 'floor' };
    const hit = event.target instanceof Element ? event.target : null;
    const near = sample.type === 'touch' ? view.current : null;
    if (holding) {
      return hit?.closest('[data-ghost-hit]') || (near && isNearHand(near, sample))
        ? { kind: 'ghost' } : { kind: 'floor' };
    }
    const over = hit?.closest<HTMLElement>('[data-build-key]')?.dataset.buildKey ?? null;
    const id = near ? keyNear(near, sample, over) : over;
    return id ? { kind: 'item', id } : { kind: 'floor' };
  }

  function zoomIn() {
    if (!view.current) return;
    const { width, height } = mapSize(surfaceRef.current);
    const center = freeCenter(width, height);
    const world = floorAt(aimViewOf(view.current), room.grid, center, homeLevel) ?? view.current.screenToWorld(center);
    frameWorld(view.current, world, center, BUILD_ZOOM);
  }

  return (
    <>
      <div
        ref={surfaceRef}
        role="group"
        aria-label="Map"
        tabIndex={-1}
        data-build-surface=""
        className={`pointer-events-auto absolute inset-0 touch-none outline-none ${
          dragging ? 'cursor-grabbing' : holding ? 'cursor-crosshair' : ''}`}
        onPointerDown={(event) => {
          if (event.pointerType === 'mouse' && event.button !== 0) return;
          const sample = sampleOf(event);
          gestureRef.current?.pointerDown(sample, targetOf(event, sample));
          capture(event.currentTarget, event.pointerId);
        }}
        onPointerMove={(event) => gestureRef.current?.pointerMove(sampleOf(event))}
        onPointerUp={(event) => gestureRef.current?.pointerUp(sampleOf(event))}
        onPointerCancel={(event) => gestureRef.current?.pointerCancel(event.pointerId)}
        onLostPointerCapture={(event) => gestureRef.current?.pointerCancel(event.pointerId)}
        // A long press belongs to the furniture, not to the menu of the browser.
        onContextMenu={(event) => event.preventDefault()}
      >
        <div ref={worldRef} className="lp-world">
          <TileGrid
            grid={room.grid}
            edits={room.edits}
            level={level}
            throughDeck={!isDeck(homeLevel)}
            placements={others}
            item={hand?.item}
          />
          {targets.map((target) => (
            <HitArea
              key={target.key}
              target={target}
              selected={target.key === selectedKey}
              selectable={!holding}
              stuckProblem={stuckByKey.get(target.key)}
            />
          ))}
          {rescueOutline && (
            <svg
              aria-hidden="true"
              data-rescue-outline=""
              className="pointer-events-none absolute h-px w-px overflow-visible"
              style={{ left: rescueOutline.origin.x, top: rescueOutline.origin.y }}
            >
              <path d={rescueOutline.path} className="lp-footprint" data-tone="rescue" />
            </svg>
          )}
          {children}
          {brush === 'edges' && <EdgeHandles level={level} />}
        </div>
        {held && <HeldCanvas view={view} />}
        <div ref={aboveRef} className="lp-world">
          {targets.map((target) => {
            if (!stuckByKey.has(target.key) || target.key === heldKey) return null;
            const middle = target.origin.x + (target.bounds.left + target.bounds.right) / 2;
            const top = target.origin.y + target.bounds.top - 6;
            return (
              <div
                key={target.key}
                aria-hidden="true"
                data-stuck-badge={target.key}
                data-dimmed={target.throughDeck || undefined}
                data-selected={target.key === selectedKey || undefined}
                className="lp-stuck-pin pointer-events-none absolute"
                style={{ left: middle, top }}
              >
                <div className="lp-unzoom">
                  <span className="lp-stuck-badge">
                    <WarningIcon size={14} />
                  </span>
                </div>
              </div>
            );
          })}
          {held && hit && preview && <HeldHandle held={held} hit={hit} reason={preview.reason} />}
        </div>
      </div>
      {(brush === 'platform-raise' || brush === 'platform-lower') && (
        <PlatformOverlay key={`${brush}:${layout.resetRevision}`} mode={brush} view={view} />
      )}
      {brush !== 'arrange' && brush !== 'pan' && brush !== 'edges' && brush !== 'platform-raise' && brush !== 'platform-lower' && (
        <PaintOverlay key={`${level}:${brush}:${layout.resetRevision}`} level={level} brush={brush} view={view} />
      )}
      {tooSmall && !dragging && (
        <button
          type="button"
          onClick={zoomIn}
          className="lp-build-zoom lp-glass-pill lp-arrive pointer-events-auto flex h-11 items-center gap-2 rounded-full px-4 text-[13px] font-semibold"
        >
          <SearchIcon size={15} />
          Zoom in to place things
        </button>
      )}
    </>
  );
}

function PassiveWorldChildren({ view, children }: { view: RefObject<WorldView | null>; children: ReactNode }) {
  const worldRef = useRef<HTMLDivElement>(null);
  useCameraTransform(worldRef, view);
  return <div ref={worldRef} className="lp-world">{children}</div>;
}

/**
 * Interactive Build Mode overlay: the tiles of the floor, hit targets, the selection ring and the
 * canvas for the item in hand. The engine draws everything that is a picture, and when Build Mode
 * is closed this component renders nothing at all.
 */
export function BuildModeOverlay({ view, children }: BuildModeOverlayProps) {
  const active = useBuildStore((state) => state.buildModeActive);
  if (!active) {
    return children ? <PassiveWorldChildren view={view}>{children}</PassiveWorldChildren> : null;
  }
  return <ActiveBuildOverlay view={view}>{children}</ActiveBuildOverlay>;
}
