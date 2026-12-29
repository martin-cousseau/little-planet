'use client';

import {
  useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode, type RefObject,
} from 'react';
import { worldToScreen, type ScreenPoint } from '@/engine/isoMath';
import type { WalkGrid } from '@/engine/pathfinding';
import { CheckIcon, CloseIcon } from '@/hud/icons';
import { audioEngine } from '@/lib/audio';
import { useWorldStore } from '@/store/worldStore';
import { SearchIcon } from '../shared/icons';
import { deriveCamera, useCameraTransform, type WorldView } from '../shared/worldView';
import { BUILD_ZOOM, frameWorld, freeCenter, panBy, shiftIntoView, tilesTooSmall } from './buildCamera';
import { BuildGesture, type GestureSample, type GestureTarget } from './buildGesture';
import { levelCenter, nearestFit, PREVIEW_REASONS, tilePath, type PlacementPreview } from './buildGrid';
import { createGestureHost, handMiddle, isNearHand, placementNear } from './buildPointer';
import { handOf, previewOf, useBuildStore, type Hand } from './buildStore';
import { findCatalogItem, type CatalogItem } from './catalog';
import { footprintPath, WORLD_PIXELS } from './furnitureArt';
import { FurnitureSprite } from './FurnitureSprite';
import type { LayoutPlacement } from './layoutContracts';
import { levelIdAt } from './layoutWorld';
import { furnitureHitPath, furnitureSpriteLayout } from './nb3Furniture';
import { depthOrder, rotatedSize } from './placement';
import { TileGrid } from './TileGridOverlay';

/** Above every hit target and selection ring. */
const ON_TOP = 1_000_000;

interface PlacedHitAreaProps {
  item: CatalogItem;
  placement: LayoutPlacement;
  zIndex: number;
  selected: boolean;
  /** False while something is in hand. Then a tap means the floor behind it. */
  selectable: boolean;
}

/**
 * Invisible hit target & optional selection ring for a canvas-rendered placement.
 * Placed furniture artwork is rendered natively inside `IsoRenderer` (zero `<img>` DOM nodes).
 * Taps and drags are up to `BuildGesture`; the click here is that of a keyboard or a screen reader.
 */
function PlacedHitArea({ item, placement, zIndex, selected, selectable }: PlacedHitAreaProps) {
  const { id, rotation, tile_x: x, tile_y: y, elevation: z } = placement;
  const origin = worldToScreen({ x, y, z }, WORLD_PIXELS);
  const layout = furnitureSpriteLayout(item, rotation);
  const { width, depth } = rotatedSize(item, rotation);
  function select() {
    audioEngine.play('ui.inspectorTap');
    useBuildStore.getState().selectPlacement(id);
  }
  return (
    <div
      role={selectable ? 'button' : undefined}
      tabIndex={selectable ? 0 : undefined}
      aria-label={selectable ? `Select ${item.label}` : undefined}
      aria-pressed={selectable ? selected : undefined}
      data-placed-furniture-hit={item.id}
      data-placement-id={id}
      onClick={(event) => {
        if (selectable && event.detail === 0) select();
      }}
      onKeyDown={(event) => {
        if (selectable && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          select();
        }
      }}
      className={`absolute ${selectable ? 'cursor-grab' : ''}`}
      style={{ left: origin.x, top: origin.y, zIndex }}
    >
      {selected && selectable && (
        <svg aria-hidden="true" className="absolute left-0 top-0 h-px w-px overflow-visible">
          <path d={footprintPath(width, depth, 0.04)} className="lp-footprint" data-tone="selected" />
        </svg>
      )}
      <svg
        aria-hidden="true"
        width={layout.width}
        height={layout.height}
        viewBox={`${layout.left} ${layout.top} ${layout.width} ${layout.height}`}
        className="pointer-events-none absolute block overflow-visible"
        style={{ left: layout.left, top: layout.top }}
      >
        <path d={furnitureHitPath(item, rotation)} fill="transparent" pointerEvents={selectable ? 'all' : 'none'} />
      </svg>
    </div>
  );
}

interface GhostPreviewProps {
  hand: Hand;
  aim: ScreenPoint;
  preview: PlacementPreview;
  dragging: boolean;
}

/** The item in hand above the exact tiles that it would take. */
function GhostPreview({ hand: { item, variant, rotation }, aim, preview, dragging }: GhostPreviewProps) {
  const { ok, reason, elevation, cells } = preview;
  const origin = worldToScreen({ ...aim, z: elevation }, WORLD_PIXELS);
  const layout = furnitureSpriteLayout(item, rotation);
  const { width, depth } = rotatedSize(item, rotation);
  const tone = ok ? 'ok' : 'bad';
  const cellPath = (wanted: boolean) => cells.filter((cell) => cell.ok === wanted)
    .map(({ x, y }) => tilePath({ x: x - aim.x, y: y - aim.y }, 0, 0.04)).join('');
  return (
    <div
      data-build-ghost=""
      data-ok={ok}
      data-dragging={dragging || undefined}
      className="absolute"
      style={{ left: origin.x, top: origin.y, zIndex: ON_TOP }}
    >
      <svg aria-hidden="true" className="absolute left-0 top-0 h-px w-px overflow-visible">
        <path d={cellPath(true)} className="lp-footprint-cell" data-tone={tone} />
        <path d={cellPath(false)} className="lp-footprint-cell" data-tone="wrong" />
        <path d={footprintPath(width, depth)} className="lp-footprint" data-tone={tone} />
        <path d={footprintPath(width, depth, 0.2)} className="lp-ghost-shadow" />
      </svg>
      <div className="lp-ghost-lift absolute" style={{ left: layout.left, top: layout.top }}>
        <FurnitureSprite item={item} variant={variant} rotation={rotation} floating />
        <svg
          aria-hidden="true"
          width={layout.width}
          height={layout.height}
          viewBox={`${layout.left} ${layout.top} ${layout.width} ${layout.height}`}
          className="pointer-events-none absolute left-0 top-0 block cursor-grab overflow-visible"
        >
          <path d={furnitureHitPath(item, rotation)} data-ghost-hit="" fill="transparent" pointerEvents="all" />
        </svg>
      </div>
      <div className="absolute" style={{ left: layout.left + layout.width / 2, top: layout.top - 18 }}>
        <div className="lp-unzoom">
          <p
            className="lp-ghost-badge"
            data-tone={tone}
            style={{ '--wx': `${origin.x + layout.left + layout.width / 2}px` } as CSSProperties}
          >
            <span className="lp-ghost-mark">{ok ? <CheckIcon size={15} /> : <CloseIcon size={15} />}</span>
            {reason && <span className="pr-2.5">{PREVIEW_REASONS[reason]}</span>}
          </p>
        </div>
      </div>
    </div>
  );
}

/** Where an item came from, as long as it is in hand. */
function OldPlace({ placement, item }: { placement: LayoutPlacement; item: CatalogItem }) {
  const { tile_x: x, tile_y: y, elevation: z, rotation } = placement;
  const origin = worldToScreen({ x, y, z }, WORLD_PIXELS);
  const { width, depth } = rotatedSize(item, rotation);
  return (
    <svg
      aria-hidden="true"
      className="absolute h-px w-px overflow-visible"
      style={{ left: origin.x, top: origin.y }}
    >
      <path d={footprintPath(width, depth, 0.04)} className="lp-footprint" data-tone="from" />
    </svg>
  );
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
  grid: WalkGrid;
  /** Optional world-pixel children layered inside `.lp-world`. */
  children?: ReactNode;
}

function ActiveBuildOverlay({ view, grid, children }: BuildModeOverlayProps) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const gestureRef = useRef<BuildGesture | null>(null);
  const [tooSmall, setTooSmall] = useState(false);
  useCameraTransform(worldRef, view, ({ zoom }) => setTooSmall(tilesTooSmall(zoom) && isPhone()));

  const placements = useBuildStore((state) => state.placements);
  const catalogId = useBuildStore((state) => state.selectedCatalogItemId);
  const catalogVariant = useBuildStore((state) => state.selectedVariant);
  const rotation = useBuildStore((state) => state.rotation);
  const selectedId = useBuildStore((state) => state.selectedPlacementId);
  const moving = useBuildStore((state) => state.moving);
  const aim = useBuildStore((state) => state.aim);
  const aimSource = useBuildStore((state) => state.aimSource);
  const dragging = useBuildStore((state) => state.dragging);
  const level = useBuildStore((state) => state.level);
  const preview = useBuildStore(previewOf);

  const depth = useMemo(() => depthOrder(placements), [placements]);
  const hand = useMemo(() => handOf({
    placements, moving, rotation,
    selectedCatalogItemId: catalogId, selectedVariant: catalogVariant, selectedPlacementId: selectedId,
  }), [placements, moving, rotation, catalogId, catalogVariant, selectedId]);
  const holding = hand !== null;
  const oldPlace = moving ? placements.find((row) => row.id === selectedId) : undefined;
  const oldItem = findCatalogItem(oldPlace?.catalog_item_id);

  useEffect(() => {
    const host = createGestureHost(view);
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
    const seen = view.current?.pickTile(freeCenter(width, height));
    const floor = seen ? levelIdAt(seen.z) : state.level;
    const around = seen ?? levelCenter(grid, floor);
    const tile = { x: Math.floor(around.x), y: Math.floor(around.y) };
    const spot = nearestFit(grid, state.placements, fresh.item, fresh.rotation, tile, floor) ?? tile;
    state.aimAt(spot.x, spot.y, 'start', floor);
  }, [holding, catalogId, grid, view]);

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
    const hit = event.target instanceof Element ? event.target : null;
    const near = sample.type === 'touch' ? view.current : null;
    if (holding) {
      return hit?.closest('[data-ghost-hit]') || (near && isNearHand(near, sample))
        ? { kind: 'ghost' } : { kind: 'floor' };
    }
    const id = hit?.closest<HTMLElement>('[data-placement-id]')?.dataset.placementId
      ?? (near && placementNear(near, sample));
    return id ? { kind: 'item', id } : { kind: 'floor' };
  }

  function zoomIn() {
    if (!view.current) return;
    const { width, height } = mapSize(surfaceRef.current);
    const center = freeCenter(width, height);
    const world = view.current.pickTile(center) ?? view.current.screenToWorld(center);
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
          <TileGrid grid={grid} level={level} placements={placements} hand={hand} />
          {placements.map((placement) => {
            const item = findCatalogItem(placement.catalog_item_id);
            return item && (
              <PlacedHitArea
                key={placement.id}
                item={item}
                placement={placement}
                zIndex={depth.of(placement.id)}
                selected={placement.id === selectedId}
                selectable={!holding}
              />
            );
          })}
          {oldPlace && oldItem && <OldPlace placement={oldPlace} item={oldItem} />}
          {hand && aim && preview && <GhostPreview hand={hand} aim={aim} preview={preview} dragging={dragging} />}
          {children}
        </div>
      </div>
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
 * item in hand. Placed furniture renders natively inside `IsoRenderer`; when Build Mode is closed
 * this component renders zero furniture DOM nodes.
 */
export function BuildModeOverlay({ view, grid, children }: BuildModeOverlayProps) {
  const active = useBuildStore((state) => state.buildModeActive);
  if (!active) {
    return children ? <PassiveWorldChildren view={view}>{children}</PassiveWorldChildren> : null;
  }
  return <ActiveBuildOverlay view={view} grid={grid}>{children}</ActiveBuildOverlay>;
}
