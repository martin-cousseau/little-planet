import { z } from 'zod';
import type { LayoutOp } from '@/engine/layout/ops';
import { MATERIALS } from '@/engine/layout/surfaces';

/** What the browser and /api/world-layout say to each other. */

/** Mirrors the limit in `020_world_layouts.sql`. */
export const MAX_LAYOUT_OPS = 64;
/** Per-cell revisions travel together as one bounded SQL operation. */
const MAX_STROKE_CELLS = 2048;
/** Maximum platform cells in the editable lounge region (19 * 17). */
const MAX_PLATFORM_CELLS = 323;

const uuid = z.uuid().toLowerCase();
const revision = z.int().nonnegative();
const surfaceValue = z.enum(Object.keys(MATERIALS) as (keyof typeof MATERIALS)[]).nullable();
const surfaceKey = z.string().regex(/^f:[a-z_]{1,40}:\d{1,2}:\d{1,2}$/);
const platformValue = z.enum(['lounge', 'ground']).nullable();
const platformKey = z.string().regex(/^p:([1-9]|1[0-9]):(1[7-9]|2[0-9]|3[0-3])$/);
const rotation = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);
const tile = z.int().min(0).max(63);
const variant = z.string().regex(/^[a-z0-9_-]{1,40}$/).nullable();

const levelId = z.string().regex(/^[a-z0-9_]{1,40}$/);
const objectId = z.string().regex(/^[a-z0-9_]{1,80}$/);
const hostKey = z.templateLiteral(['a:', objectId]).or(z.templateLiteral(['u:', uuid]));
/** Tiles on the floor, half tiles on a table. Mirrors `020_world_layouts.sql`. */
const offset = z.int().min(0).max(127);

/**
 * Where something stands is said in tiles. Its height and what furniture stands on
 * follow from that, and are never taken from a request. The floor is only said because
 * there can be two of them on one tile. Without it, the highest one is meant.
 */
const requestOpSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('surface.set'), key: surfaceKey, value: surfaceValue, baseRevision: revision }),
  z.strictObject({ kind: z.literal('platform.set'), key: platformKey, value: platformValue, baseRevision: revision }),
  z.strictObject({
    kind: z.literal('furniture.insert'),
    item: z.strictObject({
      id: uuid, catalog_item_id: objectId, variant, tile_x: tile, tile_y: tile, rotation, level_id: levelId.optional(),
      /** Straight into storage, for taking back that something was removed from there. */
      stored: z.literal(true).optional(),
    }),
    /** Puts back something that was stuck before, so an undo can return it where it stood. */
    restore: z.literal(true).optional(),
  }),
  z.strictObject({
    kind: z.literal('furniture.update'),
    id: uuid,
    baseRevision: revision,
    patch: z.strictObject({ variant, tile_x: tile, tile_y: tile, rotation, level_id: levelId, stored: z.boolean() }).partial()
      .refine((patch) => Object.keys(patch).length > 0, 'Nothing to change'),
    restore: z.literal(true).optional(),
  }),
  z.strictObject({ kind: z.literal('furniture.delete'), id: uuid, baseRevision: revision }),
  z.strictObject({
    kind: z.literal('object.set'), objectId, baseRevision: revision,
    position: z.strictObject({
      level_id: levelId, pos_x: offset, pos_y: offset, rotation, host_key: hostKey.nullable(),
    }),
    restore: z.literal(true).optional(),
  }),
  z.strictObject({ kind: z.literal('object.store'), objectId, baseRevision: revision }),
  z.strictObject({ kind: z.literal('object.default'), objectId, baseRevision: revision }),
]);
export type LayoutRequestOp = z.infer<typeof requestOpSchema>;

export const layoutRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('snapshot'), worldId: uuid, mutationId: uuid.optional() }),
  z.strictObject({
    action: z.literal('commit'),
    worldId: uuid,
    /** The same for every attempt at one change, so that it is applied once. */
    mutationId: uuid,
    baseVersion: z.int().positive(),
    ops: z.array(requestOpSchema).min(1).max(MAX_STROKE_CELLS).refine((ops) => {
      if (ops.every(op => op.kind === 'surface.set')) return true;
      if (ops.some(op => op.kind === 'surface.set')) return false;
      let platformCount = 0;
      let otherCount = 0;
      for (const op of ops) {
        if (op.kind === 'platform.set') platformCount++;
        else otherCount++;
      }
      return platformCount <= MAX_PLATFORM_CELLS && (otherCount + (platformCount > 0 ? 1 : 0)) <= MAX_LAYOUT_OPS;
    }),
  }),
  z.strictObject({
    action: z.literal('reset'),
    worldId: uuid,
    mutationId: uuid,
    baseVersion: z.int().positive(),
  }),
]);
export type LayoutCommitRequest = Extract<z.infer<typeof layoutRequestSchema>, { action: 'commit' }>;
export type LayoutResetRequest = Extract<z.infer<typeof layoutRequestSchema>, { action: 'reset' }>;

/** All the furniture that a world holds, and more objects than the map has. */
const MAX_CHILD_KEYS = 1000;

/**
 * Deletes an object of the original map for good, for everybody in the space. This is a request
 * of its own and not an operation, so that nothing can undo it, repeat it or send it along.
 */
export const layoutDeletionSchema = z.strictObject({
  worldId: uuid,
  mutationId: uuid,
  baseVersion: z.int().positive(),
  objectId,
  /** What the player was shown when they confirmed. If that has changed, they are asked again. */
  expectedObjectRevision: revision,
  expectedChildKeys: z.array(hostKey).max(MAX_CHILD_KEYS),
});
export type LayoutDeletionRequest = z.infer<typeof layoutDeletionSchema>;

export const layoutPlacementSchema = z.object({
  id: z.string(),
  world_id: z.string(),
  space_id: z.string(),
  catalog_item_id: z.string(),
  tile_x: z.number(),
  tile_y: z.number(),
  elevation: z.number(),
  rotation,
  variant: z.string().nullable(),
  station_module: z.string().nullable(),
  portal_target_world_id: z.string().nullable(),
  portal_target_x: z.number().nullable(),
  portal_target_y: z.number().nullable(),
  placed_by: z.string().nullable(),
  updated_at: z.string(),
  level_id: z.string().nullable(),
  host_key: z.string().nullable(),
  host_x: z.number().nullable(),
  host_y: z.number().nullable(),
  layout_revision: revision,
  stored: z.boolean(),
});
/** A stored placement, with what the shared layout knows about it. */
export type LayoutPlacement = z.infer<typeof layoutPlacementSchema>;

const objectSchema = z.discriminatedUnion('state', [
  z.object({
    object_id: z.string(), revision, state: z.literal('placed'),
    level_id: z.string(), pos_x: z.number(), pos_y: z.number(), rotation, host_key: z.string().nullable(),
  }),
  z.object({ object_id: z.string(), revision, state: z.enum(['stored', 'default']) }),
]);

export const layoutSnapshotSchema = z.object({
  worldId: z.string(),
  layoutId: z.string(),
  baseVersion: z.int().positive(),
  revision,
  surfaces: z.record(surfaceKey, z.object({ value: surfaceValue, revision })).optional(),
  platforms: z.record(platformKey, z.object({ value: platformValue, revision })).optional(),
  resetRevision: revision.default(0),
  furniture: z.array(layoutPlacementSchema),
  objects: z.array(objectSchema),
  deletedObjectIds: z.array(z.string()),
  /** The revision that the mutation of this request became. Null if it changed nothing, or for a plain read. */
  committedRevision: revision.nullable(),
});
export type LayoutSnapshot = z.infer<typeof layoutSnapshotSchema>;

export const REFUSAL_REASONS = [
  'outside', 'stairs', 'blocked', 'uneven', 'occupied', 'landing', 'cutoff', 'headroom', 'surface', 'mount', 'carrying', 'unknown',
] as const;
export type RefusalReason = (typeof REFUSAL_REASONS)[number];

/** Comes with a 409, 410 or 422, next to the code. */
export const layoutRejectionSchema = z.object({
  /** The layout as it is now, so that the browser need not ask again. */
  snapshot: layoutSnapshotSchema,
  /** What the edit failed on. */
  keys: z.array(z.string()),
  reason: z.enum(REFUSAL_REASONS).optional(),
});
export type LayoutRejection = z.infer<typeof layoutRejectionSchema>;

export type LayoutErrorCode =
  | 'AUTH_REQUIRED'
  | 'SPACE_FORBIDDEN'
  | 'LAYOUT_OWNER_REQUIRED'
  | 'SUPABASE_NOT_CONFIGURED'
  | 'INVALID_LAYOUT_INPUT'
  | 'LAYOUT_NOT_AVAILABLE'
  | 'LAYOUT_NOT_MIGRATED'
  | 'LAYOUT_CLIENT_OUTDATED'
  | 'LAYOUT_CONFLICT'
  | 'LAYOUT_MUTATION_REUSED'
  | 'LAYOUT_OBJECT_DELETED'
  | 'LAYOUT_OBJECT_LOCKED'
  | 'LAYOUT_OBJECT_UNKNOWN'
  | 'LAYOUT_LIMIT_REACHED'
  | 'LAYOUT_REFUSED'
  | 'LAYOUT_BUSY'
  | 'LAYOUT_BAD_RESPONSE'
  | 'LAYOUT_UNAVAILABLE';

/** Leaves out what the server works out by itself. */
export function toRequestOps(ops: readonly LayoutOp[]): LayoutRequestOp[] {
  return ops.map((op): LayoutRequestOp => {
    switch (op.kind) {
      case 'surface.set':
      case 'platform.set': return op;
      case 'furniture.insert': {
        const { id, catalog_item_id, variant, tile_x, tile_y, rotation, level_id, stored } = op.item;
        return {
          kind: op.kind,
          item: { id, catalog_item_id, variant, tile_x, tile_y, rotation, ...(level_id !== null && { level_id }), ...(stored && { stored }) },
          ...(op.restore && { restore: true }),
        };
      }
      case 'furniture.update': {
        const { variant, tile_x, tile_y, rotation, level_id, stored } = op.patch;
        return {
          kind: op.kind, id: op.id, baseRevision: op.baseRevision,
          patch: {
            ...(variant !== undefined && { variant }),
            ...(tile_x !== undefined && { tile_x }),
            ...(tile_y !== undefined && { tile_y }),
            ...(rotation !== undefined && { rotation }),
            ...(level_id != null && { level_id }),
            ...(stored !== undefined && { stored }),
          },
          ...(op.restore && { restore: true }),
        };
      }
      case 'furniture.delete':
        return { kind: op.kind, id: op.id, baseRevision: op.baseRevision };
      case 'object.set': {
        const { level_id, pos_x, pos_y, rotation, host_key } = op.position;
        return {
          kind: op.kind, objectId: op.objectId, baseRevision: op.baseRevision,
          position: { level_id, pos_x, pos_y, rotation, host_key: host_key as `a:${string}` | null },
          ...(op.restore && { restore: true }),
        };
      }
      default:
        return { kind: op.kind, objectId: op.objectId, baseRevision: op.baseRevision };
    }
  });
}
