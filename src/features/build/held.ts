import type { FurnitureHost, LayoutEdits } from '@/engine/layout/resolve';
import { findAssembly } from '@/engine/layout/definitions';
import { applyOps, furnitureKey, type ObjectPosition } from '@/engine/layout/ops';
import { drawObjects, drawStructureAtOrigin } from '@/engine/sunlitHubLevel';
import type { FurniturePlacement, HeldItem, MapObjectPlacement, ScreenBounds } from '@/engine/types';
import { memoizeLast } from '../shared/memoizeLast';
import { carriedBy, isObjectKey, levelOf, moveFurniture, moveObject, rowOf } from './arrange';
import { DEFAULT_LEVEL } from './buildGrid';
import { isMapItem, type BuildItem } from './buildItem';
import { handOf, previewOf, type BuildStore } from './buildStore';
import type { Rotation } from './catalog';
import type { LayoutContents } from './layoutCommit';
import { layoutEdits, levelElevation } from './layoutWorld';
import { furnitureSpriteBounds, toEngineFurniture } from './nb3Furniture';
import { rotatedSize } from './placement';

/** What the item in hand looks like, for the canvas that shows it above the map. */

/** World pixels above the floor, for an item that waits there and for one that is being dragged. */
const LIFT_PX = 10;
const DRAG_LIFT_PX = 18;

export interface HeldSprites {
  objects: readonly MapObjectPlacement[];
  furniture: readonly FurniturePlacement[];
}

const membersOf = (objectIds: readonly string[]) =>
  new Set(objectIds.flatMap((id) => findAssembly(id)?.members ?? []));

/** A table as low as the floor, to draw a small thing by itself. */
const TRAY: FurnitureHost = {
  id: 'tray', levelId: DEFAULT_LEVEL, x: 0, y: 0, width: 1, depth: 1, turned: false, surface: 0,
};

function onTray(objectId: string, rotation: Rotation): LayoutEdits {
  return {
    objects: [{
      object_id: objectId, revision: 0, state: 'placed', level_id: TRAY.levelId, pos_x: 0, pos_y: 0, rotation,
      host_key: furnitureKey(TRAY.id),
    }],
    deletedObjectIds: [], hosts: [TRAY],
  };
}

/** The sprites of an item and of everything on it, with its back corner on tile (0, 0) of the ground floor. */
function drawAtOrigin(
  layout: LayoutContents, item: BuildItem, variant: string | null, rotation: Rotation, key: string | undefined,
  hostedMount = false, span?: number,
): HeldSprites {
  if (isMapItem(item) && (item.structureKind === 'main_staircase' || item.structureKind === 'lounge_steps')) {
    return {
      objects: drawStructureAtOrigin(item.structureKind, rotation % 2 === 1 ? 1 : 0, span),
      furniture: [],
    };
  }
  if (isMapItem(item) && (item.stackable || hostedMount)) {
    return { objects: drawObjects(onTray(item.objectId, rotation), membersOf([item.objectId])), furniture: [] };
  }
  const own = isMapItem(item) ? [] : [{
    id: key?.slice(2) ?? 'new', catalog_item_id: item.id, tile_x: 0, tile_y: 0, elevation: 0, rotation, variant,
  }];
  if (!key) return { objects: [], furniture: toEngineFurniture(own) };

  // Moved there for real, so that everything on it comes along by the same rules as when it is put down.
  const row = rowOf(layout, key);
  const position: ObjectPosition = { level_id: DEFAULT_LEVEL, pos_x: 0, pos_y: 0, rotation, host_key: null };
  const ops = row
    ? moveFurniture(layout, row, { tile_x: 0, tile_y: 0, rotation, level_id: DEFAULT_LEVEL })
    : moveObject(layout, key.slice(2), position);
  const moved = applyOps({ revision: 0, ...layout }, ops);
  const { furniture, objects } = carriedBy(moved, key);
  const floor = levelElevation(levelOf(layout, key) ?? DEFAULT_LEVEL);
  return {
    objects: drawObjects(layoutEdits(moved), membersOf(isObjectKey(key) ? [key.slice(2), ...objects] : objects)),
    furniture: toEngineFurniture([...own, ...furniture.map((one) => ({ ...one, elevation: one.elevation - floor }))]),
  };
}

export const heldSprites = memoizeLast(drawAtOrigin);

/** Around all of an item in hand, in world pixels from its back corner. */
export function boundsOf({ objects, furniture }: HeldSprites): ScreenBounds {
  const all = [...objects.map(({ screenBounds }) => screenBounds), ...furniture.map(furnitureSpriteBounds)];
  return {
    left: Math.min(...all.map(({ left }) => left)), right: Math.max(...all.map(({ right }) => right)),
    top: Math.min(...all.map(({ top }) => top)), bottom: Math.max(...all.map(({ bottom }) => bottom)),
  };
}

const putTogether = memoizeLast((
  { objects, furniture }: HeldSprites, { ok, cells, elevation }: NonNullable<ReturnType<typeof previewOf>>,
  item: BuildItem, rotation: Rotation, x: number, y: number, dragging: boolean,
): HeldItem => ({
  at: { x, y, z: elevation }, ok, cells, footprint: rotatedSize(item, rotation), objects, furniture,
  lift: dragging ? DRAG_LIFT_PX : LIFT_PX,
}));

/** What the canvas above the map shows, or null as long as nothing is held over it. */
export function heldOf(state: BuildStore): HeldItem | null {
  const hand = handOf(state);
  const preview = previewOf(state);
  if (!hand || !preview || !state.aim) return null;
  const { item, variant, rotation, key } = hand;
  const { x, y } = state.aim;
  const hostedMount = isMapItem(item) && item.mounted && Boolean(preview.position?.host_key);
  const span = isMapItem(item) && item.structureKind === 'lounge_steps' ? preview.cells.length : undefined;
  return putTogether(
    heldSprites(state.layout, item, variant, rotation, key, hostedMount, span),
    preview, item, rotation, x, y, state.dragging,
  );
}

/** What is not in its old place as long as it is in hand. */
export interface Lifted {
  /** Sprites of the map. */
  sprites: ReadonlySet<string>;
  /** Keys of furniture. */
  furniture: ReadonlySet<string>;
}

export const liftedWith = memoizeLast((layout: LayoutContents, key: string): Lifted => {
  const { furniture, objects } = carriedBy(layout, key);
  return {
    sprites: membersOf([...(isObjectKey(key) ? [key.slice(2)] : []), ...objects]),
    furniture: new Set([...furniture.map(({ id }) => furnitureKey(id)), ...(isObjectKey(key) ? [] : [key])]),
  };
});
