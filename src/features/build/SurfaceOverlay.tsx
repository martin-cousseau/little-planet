import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { screenToWorld, worldToScreen, type ScreenPoint } from '@/engine/isoMath';
import {
  LOUNGE_ELEVATION, mainStairPlacement, parsePlatformKey, platformKey, resolvedLoungeCells, cellId,
} from '@/engine/layout/structure';
import { edges, floorCells, floorCellsOf, floorKey, type FloorCell, type SurfaceValue } from '@/engine/layout/surfaces';
import { arrangeLevel } from '@/engine/sunlitHubLevel';
import { deriveCamera, useCameraTransform, type WorldView } from '../shared/worldView';
import { tilePath } from './buildGrid';
import { useBuildStore } from './buildStore';
import type { LayoutContents } from './layoutCommit';
import { WORLD_PIXELS } from './furnitureArt';
import { layoutEdits, levelElevation } from './layoutWorld';

export function EdgeHandles({ level }: { level: string }) {
  const { objects, deletedObjectIds } = useBuildStore(state => state.layout);
  const stairRow = objects.find(row => row.object_id === 'main_staircase' && row.state === 'placed');
  const stairOpen = stairRow?.state === 'placed' ? mainStairPlacement(stairRow) : null;
  const visible = edges.filter((edge) => {
    if (edge.levelId !== level || deletedObjectIds.includes(edge.id)) return false;
    if (!stairOpen) return true;
    if (stairOpen.edge === 'south' && edge.id.startsWith('railing_south_')) {
      return !(edge.tileX >= stairOpen.openStart - 0.1 && edge.tileX + edge.footprint.width <= stairOpen.openEnd + 0.1);
    }
    if (stairOpen.edge === 'east' && edge.id.startsWith('railing_east_')) {
      return !(edge.tileY >= stairOpen.openStart - 0.1 && edge.tileY + edge.footprint.depth <= stairOpen.openEnd + 0.1);
    }
    return true;
  });
  return visible.map(({ id, tileX, tileY, footprint }, i) => {
    const hidden = objects.some(row => row.object_id === id && row.state === 'stored');
    const { x, y } = worldToScreen({
      x: tileX + footprint.width / 2, y: tileY + footprint.depth / 2, z: levelElevation(level),
    }, WORLD_PIXELS);
    const label = `${hidden ? 'Restore' : 'Remove'} ${id.startsWith('rail') ? 'railing' : 'half wall'} ${i + 1}`;
    return (
      <button
        key={id}
        type="button"
        title={label}
        aria-label={label}
        style={{ left: x, top: y }}
        className="lp-unzoom lp-glass-panel pointer-events-auto absolute h-11 w-11 -translate-x-1/2 -translate-y-1/2 rounded-full text-xl"
        onPointerDown={event => event.stopPropagation()}
        onClick={() => useBuildStore.getState().toggleEdge(id)}
      >{hidden ? '+' : '−'}</button>
    );
  });
}

interface Stroke {
  id: number;
  last: ScreenPoint;
  cells: Set<string>;
}

/** Sample between events too, so a quick swipe leaves no gaps. */
export function extendStroke(
  stroke: Stroke, at: ScreenPoint, level: string, validCells: ReadonlyMap<string, FloorCell> = floorCells,
) {
  const { last, cells } = stroke;
  const dx = at.x - last.x;
  const dy = at.y - last.y;
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) * 2));
  for (let i = 1; i <= steps; i++) {
    const key = floorKey(level, Math.floor(last.x + dx * i / steps), Math.floor(last.y + dy * i / steps));
    if (validCells.has(key)) cells.add(key);
  }
  stroke.last = at;
}

/** Sample a platform raise/lower drag stroke inside the editable lounge zone. */
export function extendPlatformStroke(stroke: Stroke, at: ScreenPoint) {
  const { last, cells } = stroke;
  const dx = at.x - last.x;
  const dy = at.y - last.y;
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) * 2));
  for (let i = 1; i <= steps; i++) {
    const key = platformKey(Math.floor(last.x + dx * i / steps), Math.floor(last.y + dy * i / steps));
    if (parsePlatformKey(key)) cells.add(key);
  }
  stroke.last = at;
}

/** Owns the pointer only while a material or eraser is selected. */
export function PaintOverlay({ view, level, brush }: {
  view: RefObject<WorldView | null>; level: string; brush: SurfaceValue;
}) {
  const world = useRef<HTMLDivElement>(null);
  useCameraTransform(world, view);
  const stroke = useRef<(Stroke & { before: LayoutContents; validCells: ReadonlyMap<string, FloorCell> }) | null>(null);
  const [path, setPath] = useState('');
  const z = levelElevation(level);

  function cancel() {
    stroke.current = null;
    setPath('');
  }

  useEffect(() => {
    function otherPointer(event: globalThis.PointerEvent) {
      if (stroke.current && event.pointerId !== stroke.current.id) cancel();
    }
    window.addEventListener('pointerdown', otherPointer, true);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('pointerdown', otherPointer, true);
      window.removeEventListener('blur', cancel);
    };
  }, []);

  function sample(event: PointerEvent<HTMLDivElement>) {
    if (!view.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const at = screenToWorld({ x: event.clientX - rect.left, y: event.clientY - rect.top }, deriveCamera(view.current), z);
    if (event.type === 'pointerdown') {
      if (event.button !== 0 || !event.isPrimary) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      const before = useBuildStore.getState().layout;
      const validCells = floorCellsOf(arrangeLevel(layoutEdits(before)));
      stroke.current = { id: event.pointerId, cells: new Set(), last: at, before, validCells };
    }
    const current = stroke.current;
    if (!current || event.pointerId !== current.id) return;
    const size = current.cells.size;
    extendStroke(current, at, level, current.validCells);
    if (event.type === 'pointerup') {
      cancel();
      const { paint, layout, setNotice } = useBuildStore.getState();
      const keys = [...current.cells];
      // A realtime refresh can arrive between pointerdown and release.
      if (current.before.resetRevision !== layout.resetRevision ||
          keys.some(key => current.before.surfaces?.[key]?.value !== layout.surfaces?.[key]?.value)) {
        setNotice('The floor changed while you were painting. Try the stroke again.');
        return;
      }
      paint(keys, brush);
    } else if (current.cells.size !== size) {
      setPath([...current.cells].map(key => tilePath(current.validCells.get(key)!, z, 0.03)).join(''));
    }
  }

  return (
    <div
      className="pointer-events-auto absolute inset-0 cursor-crosshair touch-none"
      onPointerDown={sample} onPointerMove={sample} onPointerUp={sample}
      onPointerCancel={cancel} onLostPointerCapture={cancel} onContextMenu={event => event.preventDefault()}
    >
      <div ref={world} className="lp-world">
        <svg className="pointer-events-none absolute h-px w-px overflow-visible" aria-hidden="true">
          <path d={path} fill={brush ? '#8de8b0' : '#ffe3ad'} fillOpacity={0.65} stroke="white" />
        </svg>
      </div>
    </div>
  );
}

/** Owns the pointer while Raise lounge / Lower lounge is active. */
export function PlatformOverlay({ view, mode }: {
  view: RefObject<WorldView | null>; mode: 'platform-raise' | 'platform-lower';
}) {
  const world = useRef<HTMLDivElement>(null);
  useCameraTransform(world, view);
  const stroke = useRef<(Stroke & { before: LayoutContents }) | null>(null);
  const [path, setPath] = useState('');
  const raising = mode === 'platform-raise';
  const z = raising ? 0 : LOUNGE_ELEVATION;

  function cancel() {
    stroke.current = null;
    setPath('');
  }

  useEffect(() => {
    function otherPointer(event: globalThis.PointerEvent) {
      if (stroke.current && event.pointerId !== stroke.current.id) cancel();
    }
    window.addEventListener('pointerdown', otherPointer, true);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('pointerdown', otherPointer, true);
      window.removeEventListener('blur', cancel);
    };
  }, []);

  function sample(event: PointerEvent<HTMLDivElement>) {
    if (!view.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const at = screenToWorld({ x: event.clientX - rect.left, y: event.clientY - rect.top }, deriveCamera(view.current), z);
    if (event.type === 'pointerdown') {
      if (event.button !== 0 || !event.isPrimary) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      stroke.current = { id: event.pointerId, cells: new Set(), last: at, before: useBuildStore.getState().layout };
    }
    const current = stroke.current;
    if (!current || event.pointerId !== current.id) return;
    const size = current.cells.size;
    extendPlatformStroke(current, at);
    if (event.type === 'pointerup') {
      cancel();
      const { reshapePlatform, layout, setNotice } = useBuildStore.getState();
      const keys = [...current.cells];
      if (current.before.resetRevision !== layout.resetRevision ||
          keys.some(key => current.before.platforms?.[key]?.value !== layout.platforms?.[key]?.value)) {
        setNotice('The platform changed while you were editing it. Try again.');
        return;
      }
      reshapePlatform(keys, raising ? 'lounge' : 'ground');
    } else if (current.cells.size !== size) {
      const cellsNow = resolvedLoungeCells(current.before.platforms);
      setPath([...current.cells].flatMap((key) => {
        const pt = parsePlatformKey(key);
        if (!pt) return [];
        const cellZ = cellsNow.has(cellId(pt.x, pt.y)) ? LOUNGE_ELEVATION : 0;
        return [tilePath(pt, cellZ, 0.03)];
      }).join(''));
    }
  }

  return (
    <div
      data-platform-overlay={mode}
      className="pointer-events-auto absolute inset-0 cursor-crosshair touch-none"
      onPointerDown={sample} onPointerMove={sample} onPointerUp={sample}
      onPointerCancel={cancel} onLostPointerCapture={cancel} onContextMenu={event => event.preventDefault()}
    >
      <div ref={world} className="lp-world">
        <svg className="pointer-events-none absolute h-px w-px overflow-visible" aria-hidden="true">
          <path d={path} fill={raising ? '#8de8b0' : '#ffd28e'} fillOpacity={0.65} stroke="white" />
        </svg>
      </div>
    </div>
  );
}
