import { findAssembly, SUNLIT_LAYOUT, type Assembly } from '@/engine/layout/definitions';
import { mountHostsOf, offsetOnMountHost } from '@/engine/layout/mounts';
import {
  furnitureKey, objectKey, opKey, type FurniturePatch, type LayoutOp, type LayoutRotation, type ObjectOverride,
  type ObjectPosition,
} from '@/engine/layout/ops';
import { isDraggableStructure } from '@/engine/layout/structure';
import { offsetOn } from '@/engine/layout/tabletops';
import { homePosition, turnedBack } from '@/engine/layout/validate';
import { arrangeLevel } from '@/engine/sunlitHubLevel';
import { visibleFurniture, type LayoutContents } from './layoutCommit';
import type { LayoutPlacement } from './layoutContracts';
import { layoutEdits, layoutRoom, levelOfRow } from './layoutWorld';
import { standingOn } from './placement';

/**
 * Edits to one thing along with everything on it. A thing is named by its key:
 * `u:<placement id>` for furniture, `a:<assembly id>` for an object of the map.
 */

export type ArrangeOp = LayoutOp<LayoutPlacement>;

const idOf = (key: string) => key.slice(2);
export const isObjectKey = (key: string) => key.startsWith('a:');

export const rowOf = (layout: LayoutContents, key: string): LayoutPlacement | undefined =>
  (isObjectKey(key) ? undefined : layout.furniture.find(({ id }) => id === idOf(key)));

const overrideOf = (layout: LayoutContents, objectId: string): ObjectOverride | undefined =>
  layout.objects.find(({ object_id }) => object_id === objectId);

/** Whether players can select and move an object around the room (floor, tabletop, mounted, and movable structure). */
export const isArrangeable = ({ id, movable, deletable, placement }: Assembly) =>
  movable && (
    (deletable && (placement === 'floor' || placement === 'surface' || placement === 'mounted')) ||
    isDraggableStructure(id)
  );

/** The objects of the map that can be arranged and are there, wherever they stand. */
export function objectsOnMap(layout: LayoutContents): Assembly[] {
  const { segments, props } = arrangeLevel(layoutEdits(layout));
  const there = new Set([...segments, ...props].map(({ id }) => id));
  return SUNLIT_LAYOUT.assemblies.filter((assembly) =>
    isArrangeable(assembly) && assembly.members.some((member) => there.has(member)));
}

/** The key of what an object stands on, or null on the floor. */
export function hostOf(layout: LayoutContents, objectId: string): string | null {
  const edit = overrideOf(layout, objectId);
  if (edit?.state === 'placed') return edit.host_key;
  const host = findAssembly(objectId)?.host;
  return host === undefined ? null : objectKey(host);
}

export interface Carried {
  furniture: LayoutPlacement[];
  /** Ids of the objects of the map. What hangs on a wall comes along too. */
  objects: string[];
}

/** Everything that stands on something, and goes where it goes. */
export function carriedBy(layout: LayoutContents, key: string): Carried {
  const { segments, props } = arrangeLevel(layoutEdits(layout));
  const there = new Set([...segments, ...props].map(({ id }) => id));
  return {
    furniture: standingOn(visibleFurniture(layout.furniture), key),
    objects: SUNLIT_LAYOUT.assemblies.filter(({ id, members }) =>
      there.has(members[0]!) && hostOf(layout, id) === key).map(({ id }) => id),
  };
}

/** Where offsets on something count from. */
interface Frame {
  x: number;
  y: number;
  turned: boolean;
}

function frameOf(layout: LayoutContents, key: string): Frame | null {
  const row = rowOf(layout, key);
  if (row) return { x: row.tile_x, y: row.tile_y, turned: row.rotation % 2 === 1 };
  const edits = layoutEdits(layout);
  const top = layoutRoom(edits).tops?.find((one) => one.key === key);
  if (top) return { ...top.corner, turned: top.turned };
  const host = mountHostsOf(edits).find((one) => one.key === key);
  return host ? { ...host.corner, turned: host.turned } : null;
}

const update = ({ id, layout_revision }: LayoutPlacement, patch: FurniturePatch): ArrangeOp =>
  ({ kind: 'furniture.update', id, baseRevision: layout_revision, patch });

/**
 * Furniture keeps its own tiles, so it has to be told that its table has moved. Objects of
 * the map only know their place on the table, and need nothing.
 */
function carryAlong(layout: LayoutContents, key: string, to: Frame, levelId: string): ArrangeOp[] {
  const from = frameOf(layout, key);
  if (!from) return [];
  const turned = from.turned !== to.turned;
  return carriedBy(layout, key).furniture.map((row) => {
    const [dx, dy] = [row.tile_x - from.x, row.tile_y - from.y];
    return update(row, {
      tile_x: to.x + (turned ? dy : dx), tile_y: to.y + (turned ? dx : dy),
      rotation: turned ? turnedBack(row.rotation) : row.rotation, level_id: levelId,
    });
  });
}

/** Where a piece of furniture goes, in tiles. */
export interface FurnitureSpot {
  tile_x: number;
  tile_y: number;
  rotation: LayoutRotation;
  level_id: string;
}

/** Moves or turns furniture, or takes it out of storage. */
export function moveFurniture(layout: LayoutContents, row: LayoutPlacement, spot: FurnitureSpot): ArrangeOp[] {
  if (row.stored) return [update(row, { ...spot, stored: false })];
  const { tile_x: x, tile_y: y, rotation } = spot;
  return [
    update(row, { ...spot }),
    ...carryAlong(layout, furnitureKey(row.id), { x, y, turned: rotation % 2 === 1 }, spot.level_id),
  ];
}

const revisionIn = (layout: LayoutContents, objectId: string) => overrideOf(layout, objectId)?.revision ?? 0;

/** Moves or turns an object of the map, or takes it out of storage. */
export function moveObject(layout: LayoutContents, objectId: string, position: ObjectPosition): ArrangeOp[] {
  const { pos_x: x, pos_y: y, rotation, level_id } = position;
  return [
    { kind: 'object.set', objectId, baseRevision: revisionIn(layout, objectId), position },
    ...carryAlong(layout, objectKey(objectId), { x, y, turned: rotation % 2 === 1 }, level_id),
  ];
}

/**
 * Puts away whatever stands or hangs on something. Mounted children (pendants on the bar frame,
 * art on the fireplace) always move to Stored atomically so they can be hung elsewhere; tabletop
 * items that came with a table on the default map leave and return with it.
 */
function unload(layout: LayoutContents, key: string): ArrangeOp[] {
  const { furniture, objects } = carriedBy(layout, key);
  return [
    ...furniture.map((row) => update(row, { stored: true })),
    ...objects
      .filter((id) => overrideOf(layout, id)?.state === 'placed' || findAssembly(id)?.placement === 'mounted')
      .map((objectId): ArrangeOp => ({ kind: 'object.store', objectId, baseRevision: revisionIn(layout, objectId) })),
  ];
}

/** Puts something away, to be placed again from storage. */
export function store(layout: LayoutContents, key: string): ArrangeOp[] {
  const row = rowOf(layout, key);
  const objectId = idOf(key);
  return [
    ...unload(layout, key),
    row ? update(row, { stored: true }) : { kind: 'object.store', objectId, baseRevision: revisionIn(layout, objectId) },
  ];
}

/** Takes furniture off the map. It is in the catalog, so only what stands on it is kept. */
export function removeFurniture(layout: LayoutContents, row: LayoutPlacement): ArrangeOp[] {
  return [
    ...unload(layout, furnitureKey(row.id)),
    { kind: 'furniture.delete', id: row.id, baseRevision: row.layout_revision },
  ];
}

/**
 * Where something is right now, for turning it in place or picking it up. What came on a
 * table stands between two half tiles at first, and gets the closest one.
 */
export function positionOf(layout: LayoutContents, objectId: string): ObjectPosition | null {
  const edit = overrideOf(layout, objectId);
  if (edit?.state === 'stored') return null;
  if (edit?.state === 'placed') {
    const { level_id, pos_x, pos_y, rotation, host_key } = edit;
    return { level_id, pos_x, pos_y, rotation, host_key };
  }
  const host = hostOf(layout, objectId);
  if (host === null) return homePosition(objectId);
  const edits = layoutEdits(layout);
  if (findAssembly(objectId)?.placement === 'mounted') {
    const mountHost = mountHostsOf(edits).find(({ key }) => key === host);
    const { segments, props } = arrangeLevel(edits);
    const member = findAssembly(objectId)?.members[0];
    const part = [...segments, ...props].find(({ id }) => id === member);
    return mountHost && part
      ? { level_id: mountHost.levelId, ...offsetOnMountHost(mountHost, { x: part.tileX, y: part.tileY }), rotation: 0, host_key: host }
      : null;
  }
  const { tops = [], things = [] } = layoutRoom(edits);
  const top = tops.find(({ key }) => key === host);
  const box = things.find(({ key }) => key === objectKey(objectId));
  return top && box
    ? { level_id: top.levelId, ...offsetOn(top, { x: box.tileX, y: box.tileY }), rotation: 0, host_key: host } : null;
}

/** The floor that something stands on, directly or on a table. Null if it is not on the map. */
export function levelOf(layout: LayoutContents, key: string): string | null {
  const row = rowOf(layout, key);
  if (row) return row.stored ? null : levelOfRow(row);
  const { segments, props } = arrangeLevel(layoutEdits(layout));
  const members = findAssembly(idOf(key))?.members ?? [];
  return [...segments, ...props].find(({ id }) => members.includes(id))?.levelId ?? null;
}

/** What waits in storage, furniture first. */
export function storedThings(layout: LayoutContents): string[] {
  const isGone = (id: string) => layout.deletedObjectIds.includes(id);
  // In a new world of the space, nobody has put away what came with something that was deleted.
  const isLeftBehind = ({ id, host, movable, deletable }: Assembly) =>
    movable && deletable && host !== undefined && isGone(host) && (overrideOf(layout, id)?.state ?? 'default') === 'default';
  return [
    ...layout.furniture.filter((row) => row.stored).map(({ id }) => furnitureKey(id)),
    ...[
      ...layout.objects.filter(({ state }) => state === 'stored').map(({ object_id }) => object_id),
      ...SUNLIT_LAYOUT.assemblies.filter(isLeftBehind).map(({ id }) => id),
    ].filter((id) => !isGone(id)).map(objectKey),
  ];
}

/** What deleting an object for good does to everything around it. */
export interface Deletion {
  /** Of the object, as the server compares it. */
  revision: number;
  /** What goes to storage, because it stands on the object or belongs there. In the order of the alphabet. */
  childKeys: string[];
}

/**
 * What a player has to know before they delete something, and what the database compares
 * to be sure that they did. It counts everything that belongs to the object, also while
 * the object is in storage. Null if it is gone already.
 */
export function deletionOf(layout: LayoutContents, objectId: string): Deletion | null {
  if (layout.deletedObjectIds.includes(objectId)) return null;
  const key = objectKey(objectId);
  const objects = SUNLIT_LAYOUT.assemblies.filter(({ id }) =>
    id !== objectId && overrideOf(layout, id)?.state !== 'stored' && !layout.deletedObjectIds.includes(id) &&
    hostOf(layout, id) === key);
  return {
    revision: revisionIn(layout, objectId),
    childKeys: [
      ...objects.map(({ id }) => objectKey(id)),
      ...layout.furniture.filter(({ host_key }) => host_key === key).map(({ id }) => furnitureKey(id)),
    ].sort(),
  };
}

/** What has changed about an object since a player was told what deleting it means. */
export function changedSince(layout: LayoutContents, objectId: string, told: Deletion): string[] {
  const now = deletionOf(layout, objectId);
  if (!now) return [objectKey(objectId)];
  return [
    ...(now.revision === told.revision ? [] : [objectKey(objectId)]),
    ...now.childKeys.filter((key) => !told.childKeys.includes(key)),
    ...told.childKeys.filter((key) => !now.childKeys.includes(key)),
  ];
}

/** Whether an edit is about something that is gone for good, or would put something back on it. */
export function needsDeleted(op: ArrangeOp, deletedObjectIds: readonly string[]): boolean {
  const isGone = (key: string | null | undefined) =>
    key != null && isObjectKey(key) && deletedObjectIds.includes(idOf(key));
  if (isGone(opKey(op))) return true;
  switch (op.kind) {
    case 'furniture.insert': return isGone(op.item.host_key);
    case 'furniture.update': return isGone(op.patch.host_key);
    case 'object.set': return isGone(op.position.host_key);
    case 'object.default': {
      const host = findAssembly(op.objectId)?.host;
      return host !== undefined && deletedObjectIds.includes(host);
    }
    default: return false;
  }
}
