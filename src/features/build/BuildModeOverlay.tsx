'use client';

import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { worldToScreen, type ScreenPoint } from '@/engine/isoMath';
import { getElevationAt, type WalkGrid } from '@/engine/pathfinding';
import { audioEngine } from '@/lib/audio';
import type { WorldPlacement } from '@/lib/supabase/client';
import { MoveIcon, RotateIcon, TrashIcon } from '../shared/icons';
import { ICON_BUTTON } from '../shared/ui';
import { deriveCamera, useCameraTransform, type WorldView } from '../shared/worldView';
import { useBuildStore } from './buildStore';
import { findCatalogItem, type CatalogItem, type Rotation } from './catalog';
import { footprintPath, WORLD_PIXELS } from './furnitureArt';
import { FurnitureSprite } from './FurnitureSprite';
import { furnitureHitPath, furnitureSpriteLayout } from './nb3Furniture';
import { checkPlacement, depthOrder, originForTile, pickPlacementTile, rotatedSize } from './placement';

const TAP_MAX_PX = 10;
/** Above every hit target and selection ring. */
const ON_TOP = 1_000_000;

interface PlacedHitAreaProps {
  item: CatalogItem;
  rotation: Rotation;
  x: number;
  y: number;
  elevation: number;
  zIndex: number;
  /** The color of a line around the footprint when selected. */
  ring?: string;
  label?: string;
  onSelect?: () => void;
}

/**
 * Invisible hit target & optional selection ring for a canvas-rendered placement.
 * Placed furniture artwork is rendered natively inside `IsoRenderer` (zero `<img>` DOM nodes).
 */
function PlacedHitArea({
  item, rotation, x, y, elevation, zIndex, ring, label, onSelect,
}: PlacedHitAreaProps) {
  const origin = worldToScreen({ x, y, z: elevation }, WORLD_PIXELS);
  const layout = furnitureSpriteLayout(item, rotation);
  const { width, depth } = rotatedSize(item, rotation);
  const viewBox = `${layout.left} ${layout.top} ${layout.width} ${layout.height}`;
  return (
    <div
      role={onSelect ? 'button' : undefined}
      tabIndex={onSelect ? 0 : undefined}
      aria-label={onSelect ? label : undefined}
      data-placed-furniture-hit={item.id}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (onSelect && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          onSelect();
        }
      }}
      className={`absolute ${onSelect ? 'cursor-pointer' : ''}`}
      style={{ left: origin.x, top: origin.y, zIndex }}
    >
      {ring && (
        <svg aria-hidden="true" className="absolute left-0 top-0 h-px w-px overflow-visible">
          <path
            d={footprintPath(width, depth, 0.04)}
            fill={ring}
            fillOpacity="0.28"
            stroke={ring}
            strokeWidth="2.5"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      )}
      {onSelect && (
        <div
          className="pointer-events-none absolute"
          style={{ left: layout.left, top: layout.top, width: layout.width, height: layout.height }}
        >
          <svg
            aria-hidden="true"
            width={layout.width}
            height={layout.height}
            viewBox={viewBox}
            className="pointer-events-none absolute inset-0 block overflow-visible"
          >
            <path
              d={furnitureHitPath(item, rotation)}
              fill="transparent"
              pointerEvents="all"
            />
          </svg>
        </div>
      )}
    </div>
  );
}

interface GhostPreviewProps {
  item: CatalogItem;
  variant: string | null;
  rotation: Rotation;
  x: number;
  y: number;
  elevation: number;
  ring: string;
}

/** Interactive placement / move preview ghost rendered only while aiming in Build Mode. */
function GhostPreview({ item, variant, rotation, x, y, elevation, ring }: GhostPreviewProps) {
  const origin = worldToScreen({ x, y, z: elevation }, WORLD_PIXELS);
  const layout = furnitureSpriteLayout(item, rotation);
  const { width, depth } = rotatedSize(item, rotation);
  return (
    <div
      data-build-ghost=""
      className="lp-placing absolute"
      style={{ left: origin.x, top: origin.y, zIndex: ON_TOP - 1 }}
    >
      <svg aria-hidden="true" className="absolute left-0 top-0 h-px w-px overflow-visible">
        <path
          d={footprintPath(width, depth, 0.04)}
          fill={ring}
          fillOpacity="0.28"
          stroke={ring}
          strokeWidth="2.5"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className="absolute" style={{ left: layout.left, top: layout.top, opacity: 0.85 }}>
        <FurnitureSprite item={item} variant={variant} rotation={rotation} />
      </div>
    </div>
  );
}

function Handles({ placement, item }: { placement: WorldPlacement; item: CatalogItem }) {
  const { rotate, startMoving, removeSelected } = useBuildStore.getState();
  const { width, depth } = rotatedSize(item, placement.rotation);
  const top = worldToScreen({
    x: placement.tile_x + width / 2, y: placement.tile_y + depth / 2,
    z: placement.elevation + item.footprint.height,
  }, WORLD_PIXELS);
  return (
    <div className="absolute" style={{ left: top.x, top: top.y - 14, zIndex: ON_TOP }}>
      <div className="lp-unzoom">
        <div
          role="toolbar"
          aria-label={item.label}
          className="lp-glass-panel lp-arrive pointer-events-auto absolute bottom-0 left-0 flex -translate-x-1/2 gap-0.5 rounded-full p-1"
        >
          <button type="button" onClick={rotate} aria-label="Rotate" title="Rotate" className={ICON_BUTTON}>
            <RotateIcon size={17} />
          </button>
          <button type="button" onClick={startMoving} aria-label="Move" title="Move" className={ICON_BUTTON}>
            <MoveIcon size={17} />
          </button>
          <button type="button" onClick={removeSelected} aria-label="Remove" title="Remove" className={ICON_BUTTON}>
            <TrashIcon size={17} />
          </button>
        </div>
      </div>
    </div>
  );
}

interface BuildModeOverlayProps {
  view: RefObject<WorldView | null>;
  grid: WalkGrid;
  /** Optional world-pixel children layered inside `.lp-world`. */
  children?: ReactNode;
}

function ActiveBuildOverlay({ view, grid, children }: BuildModeOverlayProps) {
  const worldRef = useRef<HTMLDivElement>(null);
  const pressed = useRef<{ id: number; x: number; y: number } | null>(null);
  /** Where the item in hand would go. */
  const [aim, setAim] = useState<ScreenPoint | null>(null);
  useCameraTransform(worldRef, view);

  const placements = useBuildStore((state) => state.placements);
  const catalogId = useBuildStore((state) => state.selectedCatalogItemId);
  const catalogVariant = useBuildStore((state) => state.selectedVariant);
  const catalogRotation = useBuildStore((state) => state.rotation);
  const selectedId = useBuildStore((state) => state.selectedPlacementId);
  const moving = useBuildStore((state) => state.moving);
  const { placeAt, moveSelectedTo, selectPlacement, setHiddenPlacementId } = useBuildStore.getState();

  const depth = useMemo(() => depthOrder(placements), [placements]);
  const selected = placements.find((row) => row.id === selectedId);
  const selectedItem = findCatalogItem(selected?.catalog_item_id);

  // The item that the next tap puts down, new or picked up from where it was.
  const picked = catalogId ? findCatalogItem(catalogId) : moving ? selectedItem : undefined;
  const hand = picked && {
    item: picked,
    variant: catalogId ? catalogVariant : (selected?.variant ?? null),
    rotation: catalogId ? catalogRotation : (selected?.rotation ?? 0),
    ignoreId: catalogId ? undefined : selected?.id,
  };

  // While an existing item is being moved with an active ghost preview, hide the original on canvas.
  const hiddenId = moving && aim && selectedId ? selectedId : null;
  useEffect(() => {
    setHiddenPlacementId(hiddenId);
    return () => setHiddenPlacementId(null);
  }, [hiddenId, setHiddenPlacementId]);

  function originUnder(event: PointerEvent<HTMLElement>): ScreenPoint | null {
    if (!hand || !view.current) return null;
    const box = event.currentTarget.getBoundingClientRect();
    const point = { x: event.clientX - box.left, y: event.clientY - box.top };
    const tile = pickPlacementTile(
      point, deriveCamera(view.current), view.current.pickTile(point), placements, hand.item, hand.ignoreId);
    return tile && originForTile(hand.item, hand.rotation, tile);
  }

  function release(event: PointerEvent<HTMLElement>) {
    const start = pressed.current;
    pressed.current = null;
    if (start?.id !== event.pointerId) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > TAP_MAX_PX) return;
    if (!hand) {
      selectPlacement(null);
      return;
    }
    const origin = originUnder(event);
    if (!origin) return;
    const done = catalogId ? placeAt(origin.x, origin.y) : moveSelectedTo(origin.x, origin.y);
    // Without a mouse there is no hover, so a refused tap shows what is in the way.
    setAim(done ? null : origin);
  }

  const check = hand && aim &&
    checkPlacement(grid, placements, hand.item, aim.x, aim.y, hand.rotation, hand.ignoreId);

  return (
    <>
      <div
        data-build-surface=""
        className={`pointer-events-auto absolute inset-0 touch-none ${hand ? 'cursor-crosshair' : ''}`}
        onPointerDown={(event) => {
          // A second finger is a pinch, and never puts anything down.
          pressed.current = event.isPrimary && event.button === 0
            ? { id: event.pointerId, x: event.clientX, y: event.clientY }
            : null;
        }}
        onPointerMove={(event) => {
          if (event.pointerType !== 'mouse') return;
          const next = originUnder(event);
          if (next?.x !== aim?.x || next?.y !== aim?.y) setAim(next);
        }}
        onPointerUp={release}
        onPointerCancel={() => { pressed.current = null; }}
        onPointerLeave={(event) => {
          if (event.pointerType === 'mouse') setAim(null);
        }}
      />
      <div ref={worldRef} className="lp-world">
        {placements.map((placement) => {
          const item = findCatalogItem(placement.catalog_item_id);
          // While it is being moved, only the ghost shows. It comes back if nothing is under it.
          if (!item || (moving && aim && placement.id === selectedId)) return null;
          const isSelected = placement.id === selectedId;
          const selectable = !hand;
          if (!isSelected && !selectable) return null;
          return (
            <PlacedHitArea
              key={placement.id}
              item={item}
              rotation={placement.rotation}
              x={placement.tile_x}
              y={placement.tile_y}
              elevation={placement.elevation}
              zIndex={depth.of(placement.id)}
              ring={isSelected ? '#fff6e8' : undefined}
              label={`Select ${item.label}`}
              onSelect={selectable ? () => {
                audioEngine.play('ui.inspectorTap');
                selectPlacement(placement.id);
              } : undefined}
            />
          );
        })}
        {hand && aim && check && (
          <GhostPreview
            item={hand.item}
            variant={hand.variant}
            rotation={hand.rotation}
            x={aim.x}
            y={aim.y}
            elevation={check.ok ? check.elevation : getElevationAt(grid, aim.x, aim.y)}
            ring={check.ok ? '#8fd0b8' : '#e5705f'}
          />
        )}
        {selected && selectedItem && !hand && <Handles placement={selected} item={selectedItem} />}
        {children}
      </div>
    </>
  );
}

function PassiveWorldChildren({ view, children }: { view: RefObject<WorldView | null>; children: ReactNode }) {
  const worldRef = useRef<HTMLDivElement>(null);
  useCameraTransform(worldRef, view);
  return <div ref={worldRef} className="lp-world">{children}</div>;
}

/**
 * Interactive Build Mode overlay (hit targets, selection ring, handles, and placement ghost).
 * Placed furniture renders natively inside `IsoRenderer`; when Build Mode is closed this
 * component renders zero furniture DOM nodes.
 */
export function BuildModeOverlay({ view, grid, children }: BuildModeOverlayProps) {
  const active = useBuildStore((state) => state.buildModeActive);
  if (!active) {
    return children ? <PassiveWorldChildren view={view}>{children}</PassiveWorldChildren> : null;
  }
  return <ActiveBuildOverlay view={view} grid={grid}>{children}</ActiveBuildOverlay>;
}
