import {
  applyOps, furnitureKey, type FurnitureGeometry, type LayoutOp, type LayoutState,
} from '@/engine/layout/ops';
import type { WalkGrid } from '@/engine/pathfinding';
import { findCatalogItem, type CatalogItem, type Rotation } from './catalog';
import type { LayoutPlacement, LayoutRequestOp, RefusalReason } from './layoutContracts';
import { levelIdAt } from './layoutWorld';
import { checkPlacement, isCarrying, PLACEMENT_REASONS, type Placed } from './placement';

/**
 * The rules for a change to the furniture. The browser uses them for its preview,
 * and the route applies them again to the layout that it is about to change.
 */

export const REFUSALS: Record<RefusalReason, string> = {
  ...PLACEMENT_REASONS,
  carrying: 'Something is standing on this. Move that first.',
  unknown: 'This can’t be changed here.',
};

export type Standing =
  | { ok: true; geometry: FurnitureGeometry }
  | { ok: false; reason: RefusalReason };

/** Whether an item fits with its back corner on (x, y), and everything that follows from standing there. */
export function standAt(
  grid: WalkGrid,
  placements: readonly Placed[],
  item: CatalogItem,
  x: number,
  y: number,
  rotation: Rotation,
  ignoreId?: string,
): Standing {
  const check = checkPlacement(grid, placements, item, x, y, rotation, ignoreId);
  if (!check.ok) return check;
  const { elevation, ground, host } = check;
  return {
    ok: true,
    geometry: {
      tile_x: x, tile_y: y, elevation, rotation, level_id: levelIdAt(ground),
      host_key: host && furnitureKey(host.id),
      host_x: host && (x - host.tile_x) * 2,
      host_y: host && (y - host.tile_y) * 2,
    },
  };
}

/** An operation in the words of `apply_world_layout_ops`. */
export type LayoutSqlOp =
  | ({ op: 'furniture.insert'; id: string; catalog_item_id: string; variant: string | null } & FurnitureGeometry)
  | ({ op: 'furniture.update'; id: string; variant?: string | null } & Partial<FurnitureGeometry>)
  | { op: 'furniture.delete'; id: string };

export type LayoutPlan =
  /** `geometry` says for each operation where the item ends up, if that changes. */
  | { ok: true; ops: LayoutSqlOp[]; geometry: (FurnitureGeometry | undefined)[] }
  | { ok: false; key: string; reason: RefusalReason };

/** The furniture that is on the map. Seeded props of the old atrium have no art here and are left alone. */
export function visibleFurniture(furniture: readonly LayoutPlacement[]): LayoutPlacement[] {
  return furniture.filter((row) => !row.stored && findCatalogItem(row.catalog_item_id));
}

/**
 * Checks operations one after another, each on top of the ones before, and works
 * out what to store. The base revisions have been compared already.
 */
export function planLayoutOps(
  grid: WalkGrid,
  furniture: readonly LayoutPlacement[],
  ops: readonly LayoutRequestOp[],
): LayoutPlan {
  let state: LayoutState<LayoutPlacement> = {
    revision: 0, furniture: visibleFurniture(furniture), objects: [], deletedObjectIds: [],
  };
  const planned: LayoutSqlOp[] = [];
  const geometries: (FurnitureGeometry | undefined)[] = [];

  for (const op of ops) {
    const id = op.kind === 'furniture.insert' ? op.item.id : op.id;
    const refuse = (reason: RefusalReason): LayoutPlan => ({ ok: false, key: furnitureKey(id), reason });
    const row = state.furniture.find((placed) => placed.id === id);
    const item = findCatalogItem(op.kind === 'furniture.insert' ? op.item.catalog_item_id : row?.catalog_item_id);
    if (!item || (op.kind !== 'furniture.insert' && !row)) return refuse('unknown');

    let next: LayoutOp<LayoutPlacement>;
    let geometry: FurnitureGeometry | undefined;
    if (op.kind === 'furniture.delete') {
      if (isCarrying(state.furniture, id)) return refuse('carrying');
      planned.push({ op: op.kind, id });
      next = op;
    } else {
      const wanted = op.kind === 'furniture.insert' ? op.item : op.patch;
      const { variant } = wanted;
      if (variant && !item.variants.some((option) => option.id === variant)) return refuse('unknown');

      const { tile_x = row?.tile_x, tile_y = row?.tile_y, rotation = row?.rotation } = wanted;
      // A new color leaves everything else alone, so it also works for an item
      // that could no longer be put where it stands.
      if (wanted.tile_x !== undefined || wanted.tile_y !== undefined || wanted.rotation !== undefined) {
        if (row && isCarrying(state.furniture, id)) return refuse('carrying');
        const standing = standAt(grid, state.furniture, item, tile_x!, tile_y!, rotation!, id);
        if (!standing.ok) return refuse(standing.reason);
        geometry = standing.geometry;
      }
      if (op.kind === 'furniture.insert') {
        const { catalog_item_id } = op.item;
        planned.push({ op: op.kind, id, catalog_item_id, variant: op.item.variant, ...geometry! });
        next = { kind: op.kind, item: draftPlacement({ id, catalog_item_id, variant: op.item.variant, ...geometry! }) };
      } else {
        const patch = { ...(variant !== undefined && { variant }), ...geometry };
        planned.push({ op: op.kind, id, ...patch });
        next = { ...op, patch };
      }
    }
    geometries.push(geometry);
    state = applyOps(state, [next]);
  }
  return { ok: true, ops: planned, geometry: geometries };
}

/** The same operations with the heights and hosts that were planned for them, for a faithful preview. */
export function withGeometry(
  ops: readonly LayoutOp<LayoutPlacement>[],
  geometry: readonly (FurnitureGeometry | undefined)[],
): LayoutOp<LayoutPlacement>[] {
  return ops.map((op, index) => {
    if (op.kind === 'furniture.insert') return { ...op, item: { ...op.item, ...geometry[index] } };
    if (op.kind === 'furniture.update') return { ...op, patch: { ...op.patch, ...geometry[index] } };
    return op;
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
