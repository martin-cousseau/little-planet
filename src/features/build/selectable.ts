import { projectAABBToScreenBounds, worldToScreen, type ScreenPoint, type WorldPoint } from '@/engine/isoMath';
import type { Assembly } from '@/engine/layout/definitions';
import { furnitureKey, objectKey } from '@/engine/layout/ops';
import { structureKindOf } from '@/engine/layout/structure';
import { outlineOf } from '@/engine/layout/validate';
import { drawObjects } from '@/engine/sunlitHubLevel';
import type { AABB3D, MapObjectPlacement, ScreenBounds } from '@/engine/types';
import { memoizeLast } from '../shared/memoizeLast';
import { levelOf, objectsOnMap, positionOf } from './arrange';
import { findCatalogItem, type CatalogItem } from './catalog';
import { boxPath, footprintPath, WORLD_PIXELS } from './furnitureArt';
import type { LayoutContents } from './layoutCommit';
import type { LayoutPlacement } from './layoutContracts';
import { isDeck, layoutEdits, levelElevation, levelOfRow } from './layoutWorld';
import { furnitureHitPath, furnitureSpriteLayout } from './nb3Furniture';
import { depthOrder, rotatedSize } from './placement';

/** Something on the map that can be selected, in world pixels. */
export interface Selectable {
  key: string;
  label: string;
  /** Where its back corner is seen. Everything else is seen from there. */
  origin: ScreenPoint;
  /** Around the area that takes a tap. */
  bounds: ScreenBounds;
  hit: string;
  /** The outline of its footprint. */
  ring: string;
  zIndex: number;
  /** For a finger that lands next to it. */
  middle: WorldPoint;
  /** Stands on a table, which would otherwise take the tap. */
  small: boolean;
  /** On a loft that is looked through. A tap means what is below it, but the keyboard still gets there. */
  throughDeck: boolean;
}

const middleOf = ({ xMin, xMax, yMin, yMax, zMin, zMax }: AABB3D): WorldPoint =>
  ({ x: (xMin + xMax) / 2, y: (yMin + yMax) / 2, z: (zMin + zMax) / 2 });

const RING_INSET = 0.04;

function ofFurniture(row: LayoutPlacement, item: CatalogItem, zIndex: number, throughDeck: boolean): Selectable {
  const { tile_x: x, tile_y: y, elevation: z, rotation } = row;
  const { width, depth } = rotatedSize(item, rotation);
  const { left, top, ...size } = furnitureSpriteLayout(item, rotation);
  return {
    key: furnitureKey(row.id), label: item.label, zIndex, small: item.stackable === true, throughDeck,
    origin: worldToScreen({ x, y, z }, WORLD_PIXELS),
    bounds: { left, top, right: left + size.width, bottom: top + size.height },
    hit: furnitureHitPath(item, rotation), ring: footprintPath(width, depth, RING_INSET),
    middle: { x: x + width / 2, y: y + depth / 2, z: z + item.footprint.height / 2 },
  };
}

function ofObject(
  layout: LayoutContents, { id, label, placement, host }: Assembly, parts: readonly MapObjectPlacement[], zIndex: number,
  throughDeck: boolean,
): Selectable {
  const box = parts.map(({ aabb }) => aabb).reduce((a, b) => ({
    xMin: Math.min(a.xMin, b.xMin), xMax: Math.max(a.xMax, b.xMax),
    yMin: Math.min(a.yMin, b.yMin), yMax: Math.max(a.yMax, b.yMax),
    zMin: Math.min(a.zMin, b.zMin), zMax: Math.max(a.zMax, b.zMax),
  }));
  const small = placement === 'surface' || (placement === 'mounted' && host !== undefined);
  const tileAligned = placement === 'floor' || structureKindOf(id) === 'column';
  const position = tileAligned ? positionOf(layout, id) : null;
  const outline = position && outlineOf(id, position.rotation);
  // On the floor it takes whole tiles, and is drawn somewhere in the middle of them.
  // Surface and mounted fixtures place their ring directly around their elevated box.
  const foot = position && outline
    ? { x: position.pos_x, y: position.pos_y, z: levelElevation(position.level_id), width: outline.width, depth: outline.depth }
    : { x: box.xMin, y: box.yMin, z: box.zMin, width: box.xMax - box.xMin, depth: box.yMax - box.yMin };
  const fromCorner = ({ xMin, xMax, yMin, yMax, zMin, zMax }: AABB3D): AABB3D => ({
    xMin: xMin - foot.x, xMax: xMax - foot.x, yMin: yMin - foot.y, yMax: yMax - foot.y,
    zMin: zMin - foot.z, zMax: zMax - foot.z,
  });
  return {
    key: objectKey(id), label, zIndex, small, throughDeck, origin: worldToScreen(foot, WORLD_PIXELS),
    bounds: projectAABBToScreenBounds(fromCorner(box), WORLD_PIXELS),
    hit: parts.map(({ aabb }) => boxPath(fromCorner(aabb))).join(''),
    ring: footprintPath(foot.width, foot.depth, Math.min(RING_INSET, foot.width / 4, foot.depth / 4)), middle: middleOf(box),
  };
}

/** Everything on the map that can be arranged. `homeLevel` is the floor that is being arranged. */
export const selectables = memoizeLast((
  layout: LayoutContents, placements: readonly LayoutPlacement[], homeLevel: string,
): Selectable[] => {
  const assemblies = objectsOnMap(layout);
  const objects = drawObjects(layoutEdits(layout), new Set(assemblies.flatMap(({ members }) => members)));
  const depth = depthOrder(placements, objects);
  const drawn = new Map(objects.map((object) => [object.id, object]));
  const throughDeck = (level: string | null) => !isDeck(homeLevel) && level !== null && isDeck(level);
  return [
    ...placements.flatMap((row) => {
      const item = findCatalogItem(row.catalog_item_id);
      return item ? [ofFurniture(row, item, depth.of(row.id), throughDeck(levelOfRow(row)))] : [];
    }),
    ...assemblies.flatMap((assembly) => {
      const parts = assembly.members.flatMap((member) => drawn.get(member) ?? []);
      if (parts.length === 0) return [];
      const zIndex = Math.max(...parts.map(({ id }) => depth.of(id)));
      return [ofObject(layout, assembly, parts, zIndex, throughDeck(levelOf(layout, objectKey(assembly.id))))];
    }),
  ];
});
