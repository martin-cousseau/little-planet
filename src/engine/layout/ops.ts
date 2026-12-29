/**
 * Edits to a shared layout, as plain data.
 *
 * The browser applies operations to what it last heard from the server, so that
 * a change shows at once. The server rebases the same operations onto the latest
 * revision before it commits them. Nothing in here knows about React, Supabase
 * or the shape of the room.
 */

import type { PlatformOp, Platforms } from './structure';
import type { SurfaceOp, Surfaces } from './surfaces';

export type LayoutRotation = 0 | 1 | 2 | 3;

/** Where a piece of catalog furniture stands. Always written as a whole. */
export interface FurnitureGeometry {
  /** The back corner of the footprint. */
  tile_x: number;
  tile_y: number;
  /** Derived from the floor or from the host, and never taken from a player. */
  elevation: number;
  rotation: LayoutRotation;
  /** Null on rows from before layouts were shared. It is inferred until the next move. */
  level_id: string | null;
  /** What it stands on: `u:<placement id>` or `a:<assembly id>`. Null on the floor. */
  host_key: string | null;
  /** From the back corner of the host, in half tiles. */
  host_x: number | null;
  host_y: number | null;
}

export interface FurnitureItem extends FurnitureGeometry {
  id: string;
  catalog_item_id: string;
  variant: string | null;
  /** Put away, and not on the map. */
  stored: boolean;
  /** The layout revision that last changed this item. */
  layout_revision: number;
}

/** Where an object of the default map was moved to. */
export interface ObjectPosition {
  level_id: string;
  /**
   * On the floor, the tile that the back corner of its footprint is on. On a host, half
   * tiles from the back corner of the host as it stands by default, so that the object
   * follows when the host is moved or turned.
   */
  pos_x: number;
  pos_y: number;
  rotation: LayoutRotation;
  host_key: string | null;
}

export type ObjectState = 'placed' | 'stored' | 'default';

export type ObjectOverride = {
  object_id: string;
  /** The layout revision that last changed this object. */
  revision: number;
} & (
  | ({ state: 'placed' } & ObjectPosition)
  /** `default` marks an object that was put back, so that older edits to it are still noticed. */
  | { state: 'stored' | 'default' }
);

export interface LayoutState<F extends FurnitureItem = FurnitureItem> {
  surfaces?: Surfaces;
  platforms?: Platforms;
  resetRevision?: number;
  revision: number;
  furniture: readonly F[];
  objects: readonly ObjectOverride[];
  /** Assemblies that are gone for good. */
  deletedObjectIds: readonly string[];
}

export type FurniturePatch = Partial<FurnitureGeometry & Pick<FurnitureItem, 'variant' | 'stored'>>;

/**
 * `baseRevision` is the revision of the item that the player was looking at, or
 * 0 for an object that has never been edited. Permanent deletion is deliberately
 * not an operation: it can neither be undone nor replayed.
 */
export type LayoutOp<F extends FurnitureItem = FurnitureItem> =
  | SurfaceOp
  | PlatformOp
  | { kind: 'furniture.insert'; item: F; restore?: true }
  | { kind: 'furniture.update'; id: string; baseRevision: number; patch: FurniturePatch; restore?: true }
  | { kind: 'furniture.delete'; id: string; baseRevision: number }
  | { kind: 'object.set'; objectId: string; baseRevision: number; position: ObjectPosition; restore?: true }
  | { kind: 'object.store'; objectId: string; baseRevision: number }
  | { kind: 'object.default'; objectId: string; baseRevision: number };

export const furnitureKey = (id: string) => `u:${id}`;
export const objectKey = (id: string) => `a:${id}`;

/** What an operation changes. Two operations conflict only if their keys are the same. */
export function opKey(op: LayoutOp): string {
  switch (op.kind) {
    case 'surface.set':
    case 'platform.set': return op.key;
    case 'furniture.insert': return furnitureKey(op.item.id);
    case 'furniture.update':
    case 'furniture.delete': return furnitureKey(op.id);
    default: return objectKey(op.objectId);
  }
}

/** The revision that last touched a key: 0 for a default object, null for furniture that is not there. */
export function revisionOf(state: LayoutState, key: string): number | null {
  if (key.startsWith('f:')) return state.surfaces?.[key]?.revision ?? state.resetRevision ?? 0;
  if (key.startsWith('p:')) return state.platforms?.[key]?.revision ?? state.resetRevision ?? 0;
  const id = key.slice(2);
  if (key.startsWith('u:')) return state.furniture.find((item) => item.id === id)?.layout_revision ?? null;
  return state.objects.find((object) => object.object_id === id)?.revision ?? 0;
}

/** The objects that somebody has deleted for good between two confirmed layouts. */
export const newlyDeleted = (before: LayoutState, after: LayoutState): string[] =>
  after.deletedObjectIds.filter((id) => !before.deletedObjectIds.includes(id));

/** Everything that was added, removed or changed between two confirmed layouts. */
export function changedKeys(before: LayoutState, after: LayoutState): Set<string> {
  const revisions = ({ furniture, objects, surfaces = {}, platforms = {} }: LayoutState) => new Map([
    ...Object.entries(surfaces).map(([key, row]) => [key, row.revision] as const),
    ...Object.entries(platforms).map(([key, row]) => [key, row.revision] as const),
    ...furniture.map((item) => [furnitureKey(item.id), item.layout_revision] as const),
    ...objects.map((object) => [objectKey(object.object_id), object.revision] as const),
  ]);
  const old = revisions(before);
  const current = revisions(after);
  return new Set([
    ...[...old.keys(), ...current.keys()].filter((key) => old.get(key) !== current.get(key)),
    // One that was never edited has no revision that could tell.
    ...newlyDeleted(before, after).map(objectKey),
  ]);
}

function applyOp<F extends FurnitureItem>(state: LayoutState<F>, op: LayoutOp<F>): LayoutState<F> {
  switch (op.kind) {
    case 'surface.set': {
      const row = { value: op.value, revision: revisionOf(state, op.key) ?? 0 };
      return { ...state, surfaces: { ...state.surfaces, [op.key]: row } };
    }
    case 'platform.set': {
      const row = { value: op.value, revision: revisionOf(state, op.key) ?? 0 };
      return { ...state, platforms: { ...state.platforms, [op.key]: row } };
    }
    case 'furniture.insert':
      // Already there once the server has answered on another path.
      if (state.furniture.some(({ id }) => id === op.item.id)) return state;
      return { ...state, furniture: [...state.furniture, op.item] };
    case 'furniture.update':
      return {
        ...state,
        furniture: state.furniture.map((item) => (item.id === op.id ? { ...item, ...op.patch } : item)),
      };
    case 'furniture.delete':
      return { ...state, furniture: state.furniture.filter(({ id }) => id !== op.id) };
    default: {
      if (state.deletedObjectIds.includes(op.objectId)) return state;
      const revision = revisionOf(state, objectKey(op.objectId)) ?? 0;
      const next: ObjectOverride = op.kind === 'object.set'
        ? { object_id: op.objectId, revision, state: 'placed', ...op.position }
        : { object_id: op.objectId, revision, state: op.kind === 'object.store' ? 'stored' : 'default' };
      return {
        ...state,
        objects: [...state.objects.filter(({ object_id }) => object_id !== op.objectId), next],
      };
    }
  }
}

/**
 * The layout with the operations on top. An operation whose target is gone does
 * nothing, so a preview never brings back what the partner has removed.
 */
export function applyOps<F extends FurnitureItem>(
  state: LayoutState<F>,
  ops: readonly LayoutOp<F>[],
): LayoutState<F> {
  // A pending queue may include furniture, platform edits and several large strokes.
  // Copy the surface/platform maps once across the whole queue.
  let surfaces: Surfaces | undefined;
  let platforms: Platforms | undefined;
  for (const op of ops) {
    if (op.kind === 'surface.set') {
      surfaces ??= { ...state.surfaces };
      surfaces[op.key] = { value: op.value, revision: revisionOf(state, op.key) ?? 0 };
    } else if (op.kind === 'platform.set') {
      platforms ??= { ...state.platforms };
      platforms[op.key] = { value: op.value, revision: revisionOf(state, op.key) ?? 0 };
    } else {
      state = applyOp(state, op);
    }
  }
  if (!surfaces && !platforms) return state;
  return { ...state, ...(surfaces && { surfaces }), ...(platforms && { platforms }) };
}

const GEOMETRY = [
  'tile_x', 'tile_y', 'elevation', 'rotation', 'level_id', 'host_key', 'host_x', 'host_y',
] as const satisfies readonly (keyof FurnitureGeometry)[];

function invertOp<F extends FurnitureItem>(before: LayoutState<F>, op: LayoutOp<F>): LayoutOp<F> | null {
  switch (op.kind) {
    case 'surface.set': return { ...op, value: before.surfaces?.[op.key]?.value ?? null };
    case 'platform.set': return { ...op, value: before.platforms?.[op.key]?.value ?? null };
    case 'furniture.insert':
      if (before.furniture.some(({ id }) => id === op.item.id)) return null;
      return { kind: 'furniture.delete', id: op.item.id, baseRevision: op.item.layout_revision };
    case 'furniture.update':
    case 'furniture.delete': {
      const item = before.furniture.find(({ id }) => id === op.id);
      if (!item) return null;
      if (op.kind === 'furniture.delete') return { kind: 'furniture.insert', item };
      const fields = new Set(Object.keys(op.patch) as (keyof FurniturePatch)[]);
      if (fields.has('stored')) {
        // In storage it has no place. To get back onto the map it needs all of the old one.
        for (const field of GEOMETRY) {
          if (item.stored) fields.delete(field);
          else fields.add(field);
        }
      }
      const patch = Object.fromEntries([...fields].map((field) => [field, item[field]])) as FurniturePatch;
      return { kind: 'furniture.update', id: op.id, baseRevision: item.layout_revision, patch };
    }
    default: {
      const { objectId } = op;
      if (before.deletedObjectIds.includes(objectId)) return null;
      const old = before.objects.find(({ object_id }) => object_id === objectId);
      const baseRevision = old?.revision ?? 0;
      if (old?.state === 'placed') {
        const { level_id, pos_x, pos_y, rotation, host_key } = old;
        return { kind: 'object.set', objectId, baseRevision, position: { level_id, pos_x, pos_y, rotation, host_key } };
      }
      return { kind: old?.state === 'stored' ? 'object.store' : 'object.default', objectId, baseRevision };
    }
  }
}

/** The operations that lead back to `before`, newest first. */
export function invertOps<F extends FurnitureItem>(
  before: LayoutState<F>,
  ops: readonly LayoutOp<F>[],
): LayoutOp<F>[] {
  // A stroke visits each key once. Read the original cells without copying the map per tile.
  if (ops.every(op => op.kind === 'surface.set')) {
    return ops.map(op => ({ ...op, value: before.surfaces?.[op.key]?.value ?? null })).reverse();
  }
  const inverse: LayoutOp<F>[] = [];
  let state = before;
  for (const op of ops) {
    const undo = invertOp(state, op);
    if (undo) inverse.unshift(undo);
    state = applyOp(state, op);
  }
  return inverse;
}

/** Marks operations as made against the given revision, wherever they touch one of the keys. */
export function withBaseRevision<F extends FurnitureItem>(
  ops: readonly LayoutOp<F>[],
  baseRevisionOf: (key: string) => number | null,
): LayoutOp<F>[] {
  return ops.map((op) => {
    if (op.kind === 'furniture.insert') return op;
    const baseRevision = baseRevisionOf(opKey(op));
    return baseRevision === null || baseRevision === op.baseRevision ? op : { ...op, baseRevision };
  });
}

export interface RebaseResult<Op> {
  /** What is left to do. Removing something that is already gone is done. */
  ops: Op[];
  /** Keys that somebody else changed first. */
  conflicts: string[];
  /** Objects that were deleted forever, which nothing may bring back. */
  deletedObjectIds: string[];
}

/** The part of an operation that rebasing looks at, so that requests can be rebased as they come in. */
export type RebasableOp =
  | SurfaceOp
  | PlatformOp
  | { kind: 'furniture.insert'; item: { id: string } }
  | { kind: 'furniture.update'; id: string; baseRevision: number }
  | { kind: 'furniture.delete'; id: string; baseRevision: number }
  | { kind: 'object.set'; objectId: string; baseRevision: number }
  | { kind: 'object.store'; objectId: string; baseRevision: number }
  | { kind: 'object.default'; objectId: string; baseRevision: number };

/**
 * Carries operations over to a newer revision. Edits to different things all
 * survive. Of two edits to the same thing, the one that was committed first does.
 */
export function rebaseOps<Op extends RebasableOp>(state: LayoutState, ops: readonly Op[]): RebaseResult<Op> {
  const conflicts = new Set<string>();
  const deleted = new Set<string>();
  /** Added by an earlier operation of the same batch, so there is nothing to compare with. */
  const added = new Set<string>();
  const kept: Op[] = [];
  for (const op of ops) {
    const rebasable: RebasableOp = op;
    if (rebasable.kind === 'surface.set' || rebasable.kind === 'platform.set') {
      if (revisionOf(state, rebasable.key) !== rebasable.baseRevision) conflicts.add(rebasable.key);
    } else if (rebasable.kind === 'furniture.insert') {
      const key = furnitureKey(rebasable.item.id);
      if (added.has(key) || revisionOf(state, key) !== null) conflicts.add(key);
      added.add(key);
    } else if (rebasable.kind === 'furniture.update' || rebasable.kind === 'furniture.delete') {
      const key = furnitureKey(rebasable.id);
      if (!added.has(key)) {
        const current = revisionOf(state, key);
        if (current === null && rebasable.kind === 'furniture.delete') continue;
        if (current !== rebasable.baseRevision) conflicts.add(key);
      }
    } else if (state.deletedObjectIds.includes(rebasable.objectId)) {
      deleted.add(rebasable.objectId);
    } else if (revisionOf(state, objectKey(rebasable.objectId)) !== rebasable.baseRevision) {
      conflicts.add(objectKey(rebasable.objectId));
    }
    kept.push(op);
  }
  return { ops: kept, conflicts: [...conflicts], deletedObjectIds: [...deleted] };
}
