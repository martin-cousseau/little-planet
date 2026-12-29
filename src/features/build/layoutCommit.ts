import { findAssembly, SUNLIT_LAYOUT } from '@/engine/layout/definitions';
import { mountHostsOf } from '@/engine/layout/mounts';
import { tilesIn } from '@/engine/layout/occupancy';
import {
  applyOps, furnitureKey, objectKey, type FurnitureGeometry, type FurniturePatch, type LayoutOp, type LayoutState,
  type ObjectPosition,
} from '@/engine/layout/ops';
import type { LayoutEdits } from '@/engine/layout/resolve';
import {
  isPlatformValue, parsePlatformKey, structureKindOf, type PlatformValue,
} from '@/engine/layout/structure';
import { surfaceLevelIn, type SurfaceValue } from '@/engine/layout/surfaces';
import { checkObject, checkPlatformLayout, type Surroundings } from '@/engine/layout/validate';
import { arrangeLevel } from '@/engine/sunlitHubLevel';
import { findCatalogItem, type CatalogItem, type Rotation } from './catalog';
import type { LayoutPlacement, LayoutRequestOp, RefusalReason } from './layoutContracts';
import { layoutEdits, layoutRoom, levelElevation, levelIdAt, levelOfRow, type BuildRoom } from './layoutWorld';
import {
  checkPlacement, checkRestore, furnitureObstacles, furnitureThings, furnitureTops, rotatedSize, standingOn, type Placed,
} from './placement';

/**
 * The rules for a change to the shared layout. The browser uses them for its preview,
 * and the route applies them again to the layout that it is about to change.
 */

export const REFUSALS: Record<RefusalReason, string> = {
  outside: 'That’s outside of the room.',
  stairs: 'Nothing can stand on the stairs.',
  blocked: 'That spot isn’t open floor.',
  uneven: 'The floor isn’t level there.',
  occupied: 'Something is already there.',
  landing: 'The way to the stairs has to stay clear.',
  cutoff: 'Nobody could get past it there.',
  headroom: 'That’s too tall to stand below the loft.',
  surface: 'This needs room on a table.',
  mount: 'This has to hang on a wall or mount.',
  carrying: 'Something is standing on this. Move that first.',
  unknown: 'This can’t be changed here.',
};

/** Everything that a layout consists of, with or without its revision. */
export type LayoutContents = Pick<LayoutState<LayoutPlacement>, 'furniture' | 'objects' | 'deletedObjectIds' | 'surfaces' | 'platforms' | 'resetRevision'>;

export type Standing =
  | { ok: true; geometry: FurnitureGeometry }
  | { ok: false; reason: RefusalReason };

/** Whether an item fits with its back corner on (x, y), and everything that follows from standing there. */
export function standAt(
  room: BuildRoom,
  placements: readonly Placed[],
  item: CatalogItem,
  x: number,
  y: number,
  rotation: Rotation,
  levelId?: string,
): Standing {
  const check = checkPlacement(room, placements, item, x, y, rotation, levelId);
  if (!check.ok) return { ok: false, reason: check.reason };
  const { elevation, ground, host } = check;
  return {
    ok: true,
    geometry: {
      tile_x: x, tile_y: y, elevation, rotation, level_id: levelIdAt(ground),
      host_key: host && host.key,
      host_x: host && (x - host.corner.x) * 2,
      host_y: host && (y - host.corner.y) * 2,
    },
  };
}

function restoreAt(
  room: BuildRoom,
  placements: readonly Placed[],
  item: CatalogItem,
  x: number,
  y: number,
  rotation: Rotation,
  levelId: string | null,
): Standing {
  const check = checkRestore(room, placements, item, x, y, rotation, levelId);
  if (!check.ok) return { ok: false, reason: check.reason };
  const { elevation, host } = check;
  return {
    ok: true,
    geometry: {
      tile_x: x, tile_y: y, elevation, rotation, level_id: levelId,
      host_key: host && host.key,
      host_x: host && (x - host.corner.x) * 2,
      host_y: host && (y - host.corner.y) * 2,
    },
  };
}

/** An operation in the words of `apply_world_layout_ops`. */
export type LayoutSqlOp =
  | { op: 'surfaces.set'; changes: Record<string, SurfaceValue> }
  | { op: 'platform.set'; changes: Record<string, PlatformValue> }
  | ({ op: 'furniture.insert'; id: string; catalog_item_id: string; variant: string | null } & FurnitureGeometry)
  | ({ op: 'furniture.update'; id: string; variant?: string | null; stored?: boolean } & Partial<FurnitureGeometry>)
  | { op: 'furniture.delete'; id: string }
  | ({ op: 'object.set'; object_id: string } & ObjectPosition)
  | { op: 'object.store' | 'object.default'; object_id: string };

export type LayoutPlan =
  /** `geometry` says for each operation where the furniture ends up, if that changes. */
  | { ok: true; ops: LayoutSqlOp[]; geometry: (FurnitureGeometry | undefined)[] }
  | { ok: false; key: string; reason: RefusalReason };

/** The furniture that is on the map. Seeded props of the old atrium have no art here and are left alone. */
export function visibleFurniture(furniture: readonly LayoutPlacement[]): LayoutPlacement[] {
  return furniture.filter((row) => !row.stored && findCatalogItem(row.catalog_item_id));
}

/** The furniture, as the objects of the map meet it. */
export const surroundingsOf = (placements: readonly Placed[]): Surroundings => ({
  rugs: placements.flatMap(row => {
    const item = findCatalogItem(row.catalog_item_id);
    if (item?.layer !== 'floor') return [];
    return [{ x: row.tile_x, y: row.tile_y, ...rotatedSize(item, row.rotation),
      floor: levelElevation(levelOfRow(row)), solid: false }];
  }),
  obstacles: furnitureObstacles(placements), tops: furnitureTops(placements), things: furnitureThings(placements),
});

/** The tiles below the furniture that stands on a floor, and not on a table. */
export function furnitureFootprints(rows: readonly LayoutPlacement[]) {
  return rows.flatMap((row) => {
    const item = findCatalogItem(row.catalog_item_id);
    if (!item || row.host_key) return [];
    return [{
      levelId: levelOfRow(row),
      tiles: tilesIn({ x: row.tile_x, y: row.tile_y, ...rotatedSize(item, row.rotation) }),
    }];
  });
}

type Op = Exclude<LayoutOp<LayoutPlacement>, { kind: 'surface.set' | 'platform.set' }>;

const movesFurniture = (patch: FurniturePatch) =>
  patch.tile_x !== undefined || patch.tile_y !== undefined || patch.rotation !== undefined || patch.stored === false;

/** A request as an operation on the whole layout, before anybody has looked at the floor. Null if it makes no sense. */
function draftOp(layout: LayoutContents, op: Exclude<LayoutRequestOp, { kind: 'surface.set' | 'platform.set' }>): Op | null {
  switch (op.kind) {
    case 'furniture.insert': {
      const { level_id = null, ...item } = op.item;
      if (!isColor(findCatalogItem(item.catalog_item_id), item.variant)) return null;
      if (op.restore && item.stored) return null;
      const nowhere = { elevation: 0, host_key: null, host_x: null, host_y: null };
      return { kind: op.kind, item: draftPlacement({ ...item, level_id, ...nowhere }), ...(op.restore && { restore: true }) };
    }
    case 'furniture.update': {
      const row = layout.furniture.find(({ id }) => id === op.id);
      const item = findCatalogItem(row?.catalog_item_id);
      const { patch } = op;
      if (!row || !isColor(item, patch.variant)) return null;
      if (op.restore) {
        if (patch.stored || (row.stored && patch.stored === undefined)) return null;
        if (patch.tile_x === undefined || patch.tile_y === undefined || patch.rotation === undefined) return null;
        return { ...op, patch: { ...patch, level_id: patch.level_id ?? null } };
      }
      if (patch.stored) return movesFurniture(patch) ? null : { ...op, patch: { ...patch, host_key: null, host_x: null, host_y: null } };
      // What is in storage has to be put somewhere first.
      if (row.stored && movesFurniture(patch) && patch.stored === undefined) return null;
      if (!movesFurniture(patch)) return op;
      const { tile_x = row.tile_x, tile_y = row.tile_y } = patch;
      // Whoever does not say the floor stays on theirs, as long as there is one.
      const { grid } = layoutRoom(layoutEdits(layout));
      const under = grid.under?.[tile_y]?.[tile_x];
      const stays = !row.stored && row.level_id !== null && under !== undefined && levelIdAt(under.elevation) === row.level_id;
      return { ...op, patch: { ...patch, level_id: patch.level_id ?? (stays ? row.level_id : null) } };
    }
    case 'furniture.delete': {
      const row = layout.furniture.find(({ id }) => id === op.id);
      return row && findCatalogItem(row.catalog_item_id) ? op : null;
    }
    default: {
      const assembly = findAssembly(op.objectId);
      // The authored slots already fit the drop boundaries. Never allow an
      // arbitrary object.set to put a barrier in a walkway.
      if (assembly?.placement === 'edge') {
        return op.kind !== 'object.set' && !layout.deletedObjectIds.includes(op.objectId) ? op : null;
      }
      if (assembly?.placement === 'structure') {
        const kind = structureKindOf(op.objectId);
        if (kind === 'column') {
          return !layout.deletedObjectIds.includes(op.objectId) ? op : null;
        }
        // Main staircase and lounge steps keep levels reachable: movable/resettable, never storable or deletable.
        if (kind === 'main_staircase' || kind === 'lounge_steps') {
          return op.kind !== 'object.store' ? op : null;
        }
        return null;
      }
      const known = assembly?.movable && assembly.deletable && ['floor', 'surface', 'mounted'].includes(assembly.placement);
      return known && !layout.deletedObjectIds.includes(op.objectId) ? op : null;
    }
  }
}

const isColor = (item: CatalogItem | undefined, variant: string | null | undefined) =>
  item !== undefined && (!variant || item.variants.some(({ id }) => id === variant));

/** What an operation of a request changes. */
export const requestKey = (op: LayoutRequestOp) =>
  (op.kind === 'surface.set' || op.kind === 'platform.set'
    ? op.key
    : op.kind === 'furniture.insert' ? furnitureKey(op.item.id) : 'id' in op ? furnitureKey(op.id) : objectKey(op.objectId));

/** Whether something of the map stands or hangs where its host would have to be. */
function lostHost(edits: LayoutEdits, placements: readonly Placed[], objectId: string): boolean {
  const edit = edits.objects.find(({ object_id }) => object_id === objectId);
  if (edit?.state !== 'placed' || edit.host_key === null) return false;
  return ![
    ...(layoutRoom(edits).tops ?? []),
    ...mountHostsOf(edits),
    ...furnitureTops(placements),
  ].some(({ key }) => key === edit.host_key);
}

/**
 * Checks an edit as a whole, and works out what to store. What counts is the room that
 * comes out of it: a table and the lamp on it move in one edit, and in between the lamp
 * would stand on nothing. The base revisions have been compared already.
 */
export function planLayoutOps(layout: LayoutContents, ops: readonly LayoutRequestOp[]): LayoutPlan {
  if (!ops.every(op => op.kind !== 'surface.set')) {
    const resolvedLevel = arrangeLevel(layoutEdits(layout));
    const changes: Record<string, SurfaceValue> = {};
    let level: string | undefined;
    for (const op of ops) {
      const floor = op.kind === 'surface.set' && surfaceLevelIn(resolvedLevel, op.key, op.value);
      if (op.kind !== 'surface.set' || !floor || (level && floor !== level) || Object.hasOwn(changes, op.key)) {
        return { ok: false, key: requestKey(op), reason: 'unknown' };
      }
      level = floor;
      changes[op.key] = op.value;
    }
    return { ok: true, geometry: ops.map(() => undefined), ops: [{ op: 'surfaces.set', changes }] };
  }
  const beforeEdits = layoutEdits(layout);
  let state: LayoutState<LayoutPlacement> = { revision: 0, ...layout };
  const platformChanges: Record<string, PlatformValue> = {};
  let firstPlatformKey: string | null = null;
  const drafts: (Op | null)[] = [];
  for (const op of ops) {
    if (op.kind === 'platform.set') {
      if (!parsePlatformKey(op.key) || !isPlatformValue(op.value) || Object.hasOwn(platformChanges, op.key)) {
        return { ok: false, key: op.key, reason: 'unknown' };
      }
      firstPlatformKey ??= op.key;
      platformChanges[op.key] = op.value;
      drafts.push(null);
      state = applyOps(state, [op]);
      continue;
    }
    const draft = draftOp(state, op);
    if (!draft) return { ok: false, key: requestKey(op), reason: 'unknown' };
    drafts.push(draft);
    state = applyOps(state, [draft]);
  }
  const activeDrafts = drafts.filter((draft): draft is Op => draft !== null);

  const touched = new Set(ops.map(requestKey));
  const moved = new Set<string>();
  const restored = new Map<string, boolean>();
  for (const op of activeDrafts) {
    if (op.kind === 'furniture.insert') {
      moved.add(op.item.id);
      restored.set(op.item.id, Boolean(op.restore));
    } else if (op.kind === 'furniture.update' && movesFurniture(op.patch)) {
      moved.add(op.id);
      restored.set(op.id, Boolean(op.restore));
    }
  }

  // Tables first, because what stands on them follows from where they are.
  let rows = visibleFurniture(state.furniture);
  const geometry = new Map<string, FurnitureGeometry>();
  const isSmall = (row: LayoutPlacement) => Boolean(findCatalogItem(row.catalog_item_id)?.stackable);
  for (const row of [...rows.filter((one) => !isSmall(one)), ...rows.filter(isSmall)]) {
    if (!moved.has(row.id)) continue;
    const room = layoutRoom(layoutEdits({ ...state, furniture: rows }));
    const { tile_x, tile_y, rotation, level_id } = row;
    // Whatever moves along and has not been looked at yet is not in the way.
    const others = rows.filter(({ id }) => id !== row.id && (!moved.has(id) || geometry.has(id)));
    const item = findCatalogItem(row.catalog_item_id)!;
    const standing = restored.get(row.id)
      ? restoreAt(room, others, item, tile_x, tile_y, rotation, level_id)
      : standAt(room, others, item, tile_x, tile_y, rotation, level_id ?? undefined);
    if (!standing.ok) return { ok: false, key: furnitureKey(row.id), reason: standing.reason };
    geometry.set(row.id, standing.geometry);
    rows = rows.map((one) => (one.id === row.id ? { ...one, ...standing.geometry } : one));
  }

  const edits = layoutEdits({ ...state, furniture: rows });
  const around = { ...surroundingsOf(rows), previous: beforeEdits };

  // Validate platform edits (no floating objects or furniture, connected lounge, routes & levels reachable).
  if (firstPlatformKey !== null) {
    const wrong = checkPlatformLayout(beforeEdits, edits, around, furnitureFootprints(rows));
    if (wrong) return { ok: false, key: firstPlatformKey, reason: wrong.problem };
  }

  for (const op of activeDrafts) {
    if (op.kind !== 'object.set' && op.kind !== 'object.default') continue;
    if (findAssembly(op.objectId)?.placement === 'edge') continue;
    const wrong = checkObject(edits, op.objectId, around, op.kind === 'object.set' && op.restore ? { restore: true } : undefined);
    if (wrong) return { ok: false, key: objectKey(op.objectId), reason: wrong.problem };
  }

  // The resolver carries children without writing a separate op for them.
  // Check their final geometry, including a child reattached to a new host.
  for (const child of SUNLIT_LAYOUT.assemblies) {
    if (child.placement !== 'mounted' || edits.deletedObjectIds.includes(child.id)) continue;
    const edit = edits.objects.find((row) => row.object_id === child.id);
    const host = edit?.state === 'placed' ? edit.host_key : child.host && objectKey(child.host);
    if (!host || !touched.has(host) || edit?.state === 'stored') continue;
    const wrong = checkObject(edits, child.id, around);
    if (wrong) return { ok: false, key: objectKey(child.id), reason: wrong.problem };
  }

  // A new color moves nothing.
  const shifted = drafts.flatMap((op, i) =>
    (!op || (op.kind === 'furniture.update' && !movesFurniture(op.patch) && !op.patch.stored) ? [] : [requestKey(ops[i]!)]));
  const left = shifted.find((key) =>
    // Furniture that was not moved along has to stand on the same table as before.
    standingOn(visibleFurniture(layout.furniture), key).some((child) => {
      const now = rows.find(({ id }) => id === child.id);
      return now && !touched.has(furnitureKey(child.id)) && !standsOn(edits, rows, now, key);
    }) || edits.objects.some((object) =>
      object.state === 'placed' && object.host_key === key && lostHost(edits, rows, object.object_id)));
  if (left) return { ok: false, key: left, reason: 'carrying' };

  // Added and taken away again.
  const pointless = drafts.find((op) => op?.kind === 'furniture.insert' && !op.item.stored && !geometry.has(op.item.id));
  if (pointless) return { ok: false, key: requestKey(ops[drafts.indexOf(pointless)]!), reason: 'unknown' };

  const sqlOps: LayoutSqlOp[] = [
    ...(firstPlatformKey !== null ? [{ op: 'platform.set' as const, changes: platformChanges }] : []),
    ...activeDrafts.flatMap((op) => toSqlOps(op, edits, rows, geometry)),
  ];

  return {
    ok: true,
    geometry: drafts.map((op) => {
      if (!op) return undefined;
      if (op.kind === 'furniture.insert') return geometry.get(op.item.id);
      return op.kind === 'furniture.update' && movesFurniture(op.patch) ? geometry.get(op.id) : undefined;
    }),
    ops: sqlOps,
  };
}

function standsOn(edits: LayoutEdits, rows: readonly LayoutPlacement[], row: LayoutPlacement, key: string): boolean {
  const { tile_x, tile_y, rotation } = row;
  const others = rows.filter(({ id }) => id !== row.id);
  const item = findCatalogItem(row.catalog_item_id)!;
  const standing = standAt(layoutRoom(edits), others, item, tile_x, tile_y, rotation, levelOfRow(row));
  return standing.ok && standing.geometry.host_key === key;
}

function toSqlOps(
  op: Op, edits: LayoutEdits, rows: readonly LayoutPlacement[], geometry: ReadonlyMap<string, FurnitureGeometry>,
): LayoutSqlOp[] {
  switch (op.kind) {
    case 'furniture.insert': {
      const { id, catalog_item_id, variant, tile_x, tile_y, elevation, rotation, level_id, stored } = op.item;
      const nowhere = { tile_x, tile_y, elevation, rotation, level_id, host_key: null, host_x: null, host_y: null };
      const insert: LayoutSqlOp = { op: op.kind, id, catalog_item_id, variant, ...(geometry.get(id) ?? nowhere) };
      return stored ? [insert, { op: 'furniture.update', id, stored }] : [insert];
    }
    case 'furniture.update': {
      const { variant, stored } = op.patch;
      return [{
        op: op.kind, id: op.id, ...(variant !== undefined && { variant }), ...(stored !== undefined && { stored }),
        ...(movesFurniture(op.patch) && geometry.get(op.id)),
      }];
    }
    case 'furniture.delete': return [{ op: op.kind, id: op.id }];
    case 'object.set': {
      const { level_id, pos_x, pos_y, rotation, host_key } = op.position;
      // The floor of a host is that of whatever stands or hangs on it.
      const host = host_key && [
        ...(layoutRoom(edits).tops ?? []),
        ...mountHostsOf(edits),
        ...furnitureTops(rows),
      ].find(({ key }) => key === host_key);
      return [{
        op: op.kind, object_id: op.objectId, level_id: host ? host.levelId : level_id, pos_x, pos_y, rotation, host_key,
      }];
    }
    default: return [{ op: op.kind, object_id: op.objectId }];
  }
}

/** The same operations with the heights and hosts that were planned for them, for a faithful preview. */
export function withGeometry(
  ops: readonly LayoutOp<LayoutPlacement>[],
  geometry: readonly (FurnitureGeometry | undefined)[],
): LayoutOp<LayoutPlacement>[] {
  return ops.map((op, index) => {
    if (op.kind === 'furniture.insert') return { ...op, item: { ...op.item, ...geometry[index] } };
    if (op.kind !== 'furniture.update') return op;
    // What is put away stands on nothing.
    const away = op.patch.stored ? { host_key: null, host_x: null, host_y: null } : undefined;
    return { ...op, patch: { ...op.patch, ...geometry[index], ...away } };
  });
}

/** A new placement as it will look once it is saved. */
export function draftPlacement(
  placed: FurnitureGeometry & Pick<LayoutPlacement, 'id' | 'catalog_item_id' | 'variant'>,
  owner: Partial<Pick<LayoutPlacement, 'world_id' | 'space_id' | 'placed_by' | 'updated_at'>> = {},
): LayoutPlacement {
  return {
    world_id: '', space_id: '', placed_by: null, updated_at: '',
    station_module: null, portal_target_world_id: null, portal_target_x: null, portal_target_y: null,
    layout_revision: 0, stored: false,
    ...owner,
    ...placed,
  };
}
