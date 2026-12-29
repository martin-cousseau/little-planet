import type { ScreenPoint } from '@/engine/isoMath';
import { findAssembly } from '@/engine/layout/definitions';
import { furnitureKey, objectKey, type ObjectOverride } from '@/engine/layout/ops';
import { homePosition, outlineOf, tilesWithoutHeadroom, type SpotProblem } from '@/engine/layout/validate';
import { memoizeLast } from '../shared/memoizeLast';
import {
  carriedBy, isArrangeable, isObjectKey, moveFurniture, moveObject, positionOf, rowOf, type ArrangeOp,
} from './arrange';
import { centerTile, fitsNear } from './buildGrid';
import { distinctFacingsOf, mapItem, type BuildItem } from './buildItem';
import { findCatalogItem, type Rotation } from './catalog';
import { planLayoutOps, visibleFurniture, type LayoutContents } from './layoutCommit';
import { toRequestOps, type LayoutPlacement } from './layoutContracts';
import { isDeck, LAYOUT_LEVELS, layoutEdits, layoutRoom, levelElevation, levelOfRow, type BuildRoom } from './layoutWorld';
import { checkStanding, originForTile } from './placement';

/** Something on the map that stands in a blocked, uneven, stair, out-of-bounds or low-headroom spot. */
export interface Stuck {
  key: string;
  problem: SpotProblem;
}

/** A verified move that puts one stuck item on the nearest free spot, along with everything on it. */
export interface Rescue {
  ops: ArrangeOp[];
  origin: ScreenPoint;
  rotation: Rotation;
  level: string;
}

type PlacedObject = Extract<ObjectOverride, { state: 'placed' }>;

function objectHeadroomProblem(layout: LayoutContents, row: PlacedObject): SpotProblem | null {
  if (layout.deletedObjectIds.includes(row.object_id)) return null;
  const assembly = findAssembly(row.object_id);
  if (!assembly || !isArrangeable(assembly) || assembly.placement !== 'floor') return null;
  const outline = outlineOf(row.object_id, row.rotation);
  if (!outline || !outline.solid) return null;
  const home = homePosition(row.object_id);
  if (
    home &&
    home.level_id === row.level_id &&
    home.pos_x === row.pos_x &&
    home.pos_y === row.pos_y &&
    home.rotation === row.rotation &&
    home.host_key === row.host_key
  ) {
    return null;
  }
  const tiles = outline.tiles.map(({ x, y }) => ({ x: row.pos_x + x, y: row.pos_y + y }));
  return tilesWithoutHeadroom(tiles, levelElevation(row.level_id), outline.height).length > 0 ? 'headroom' : null;
}

/**
 * Unmemoized scan of stuck items, used when computing undo flags so the single-slot
 * memoization for build-mode selectors stays warm.
 */
export function findStuckThings(layout: LayoutContents, placements: readonly LayoutPlacement[]): readonly Stuck[] {
  const room = layoutRoom(layoutEdits(layout));
  const visible = placements.filter((row) => !row.stored && findCatalogItem(row.catalog_item_id));
  const found: { key: string; problem: SpotProblem; level: string; y: number; x: number }[] = [];

  for (const row of visible) {
    const item = findCatalogItem(row.catalog_item_id)!;
    const level = levelOfRow(row);
    const check = checkStanding(room, visible, item, row.tile_x, row.tile_y, row.rotation, level);
    if (!check.ok) {
      found.push({ key: furnitureKey(row.id), problem: check.reason, level, y: row.tile_y, x: row.tile_x });
    }
  }

  for (const row of layout.objects) {
    if (row.state !== 'placed') continue;
    const problem = objectHeadroomProblem(layout, row);
    if (problem) {
      found.push({ key: objectKey(row.object_id), problem, level: row.level_id, y: row.pos_y, x: row.pos_x });
    }
  }

  found.sort((a, b) =>
    levelElevation(a.level) - levelElevation(b.level) ||
    a.y - b.y ||
    a.x - b.x ||
    (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  return found.map(({ key, problem }) => ({ key, problem }));
}

/**
 * Everything on the map that stands in an invalid spot of its own (`outside`, `stairs`, `blocked`,
 * `uneven` or `headroom` for furniture; `headroom` for placed map objects). Ordered deterministically
 * by floor, y, x and key so both players see the same sequence.
 */
export const stuckThings = memoizeLast(findStuckThings);

interface SearchTarget {
  row: LayoutPlacement | undefined;
  objectId: string | null;
  item: BuildItem;
  corner: ScreenPoint;
  rotation: Rotation;
  fromLevel: string;
}

function searchPass(
  layout: LayoutContents,
  target: SearchTarget,
  room: BuildRoom,
  others: readonly LayoutPlacement[],
  rot: Rotation,
  around: ScreenPoint,
  levels: readonly string[],
  fromZ: number,
): Rescue | null {
  const { row, objectId, item } = target;
  const wanted = originForTile(item, rot, around);

  interface Stream {
    level: string;
    climb: number;
    gen: Generator<ScreenPoint> | null;
    next: { origin: ScreenPoint; score: number } | null;
  }

  const streams: Stream[] = levels
    .map((level) => ({ level, climb: Math.abs(levelElevation(level) - fromZ), gen: null, next: null }))
    .sort((a, b) => a.climb - b.climb);

  const advance = (stream: Stream) => {
    stream.gen ??= fitsNear(room, others, item, rot, around, stream.level);
    const step = stream.gen.next();
    stream.next = step.done
      ? null
      : { origin: step.value, score: Math.hypot(step.value.x - wanted.x, step.value.y - wanted.y) + stream.climb };
  };

  for (;;) {
    let best: Stream | null = null;
    for (const stream of streams) {
      if (stream.gen === null && (best === null || stream.climb < best.next!.score)) {
        advance(stream);
      }
      if (!stream.next) continue;
      if (
        !best ||
        stream.next.score < best.next!.score - 1e-9 ||
        (Math.abs(stream.next.score - best.next!.score) <= 1e-9 && (
          stream.climb < best.climb ||
          (stream.climb === best.climb && (
            stream.next.origin.y < best.next!.origin.y ||
            (stream.next.origin.y === best.next!.origin.y && stream.next.origin.x < best.next!.origin.x)
          ))
        ))
      ) {
        best = stream;
      }
    }
    if (!best?.next) return null;
    const { origin } = best.next;
    const { level } = best;
    advance(best);

    const ops = row
      ? moveFurniture(layout, row, { tile_x: origin.x, tile_y: origin.y, rotation: rot, level_id: level })
      : moveObject(layout, objectId!, { level_id: level, pos_x: origin.x, pos_y: origin.y, rotation: rot, host_key: null });
    if (planLayoutOps(layout, toRequestOps(ops)).ok) {
      return { ops, origin, rotation: rot, level };
    }
  }
}

/**
 * Finds the nearest valid spot for one stuck item, keeping carried items along and
 * validating the whole edit with `planLayoutOps`. Searches the same side of the loft
 * before the other side, and the current facing before turning.
 */
export function rescueOf(layout: LayoutContents, key: string): Rescue | null {
  const edits = layoutEdits(layout);
  const visible = visibleFurniture(layout.furniture);
  const fullRoom = layoutRoom(edits);

  let target: SearchTarget;
  if (isObjectKey(key)) {
    const objectId = key.slice(2);
    const override = layout.objects.find((entry): entry is PlacedObject => entry.object_id === objectId && entry.state === 'placed');
    if (!override || !objectHeadroomProblem(layout, override)) return null;
    const item = mapItem(objectId);
    const pos = positionOf(layout, objectId);
    if (!item || !pos || item.stackable || item.mounted || item.structureKind) return null;
    target = { row: undefined, objectId, item, corner: { x: pos.pos_x, y: pos.pos_y }, rotation: pos.rotation, fromLevel: pos.level_id };
  } else {
    const row = rowOf(layout, key);
    if (!row || row.stored) return null;
    const item = findCatalogItem(row.catalog_item_id);
    if (!item) return null;
    const fromLevel = levelOfRow(row);
    if (checkStanding(fullRoom, visible, item, row.tile_x, row.tile_y, row.rotation, fromLevel).ok) return null;
    target = { row, objectId: null, item, corner: { x: row.tile_x, y: row.tile_y }, rotation: row.rotation, fromLevel };
  }

  const along = new Set([key, ...carriedBy(layout, key).furniture.map(({ id }) => furnitureKey(id))]);
  const others = visible.filter(({ id }) => !along.has(furnitureKey(id)));
  const room = target.objectId && findAssembly(target.objectId)?.deletable
    ? layoutRoom({
      ...edits,
      objects: [
        ...edits.objects.filter(({ object_id }) => object_id !== target.objectId),
        { object_id: target.objectId, revision: 0, state: 'stored' as const },
      ],
    })
    : fullRoom;

  const fromZ = levelElevation(target.fromLevel);
  const sameSide = LAYOUT_LEVELS.filter(({ id }) => isDeck(id) === isDeck(target.fromLevel)).map(({ id }) => id);
  const otherSide = LAYOUT_LEVELS.filter(({ id }) => isDeck(id) !== isDeck(target.fromLevel)).map(({ id }) => id);
  const { width, depth } = target.item.footprint;
  const turned = width === depth ? undefined : distinctFacingsOf(target.item).find((f) => f % 2 !== target.rotation % 2);
  const rotations: Rotation[] = turned === undefined ? [target.rotation] : [target.rotation, turned];
  const around = centerTile(target.item, target.rotation, target.corner);

  for (const levels of [sameSide, otherSide]) {
    if (levels.length === 0) continue;
    for (const rot of rotations) {
      const found = searchPass(layout, target, room, others, rot, around, levels, fromZ);
      if (found) return found;
    }
  }
  return null;
}
