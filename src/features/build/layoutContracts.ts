import { z } from 'zod';
import type { LayoutOp } from '@/engine/layout/ops';

/** What the browser and /api/world-layout say to each other. */

/** Mirrors the limit in `020_world_layouts.sql`. */
export const MAX_LAYOUT_OPS = 64;

const uuid = z.uuid().toLowerCase();
const revision = z.int().nonnegative();
const rotation = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);
const tile = z.int().min(0).max(63);
const variant = z.string().regex(/^[a-z0-9_-]{1,40}$/).nullable();

/**
 * Where something stands is said in tiles. Its height, its floor and what it
 * stands on follow from that, and are never taken from a request.
 */
const requestOpSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('furniture.insert'),
    item: z.strictObject({
      id: uuid, catalog_item_id: z.string().regex(/^[a-z0-9_]{1,80}$/), variant, tile_x: tile, tile_y: tile, rotation,
    }),
  }),
  z.strictObject({
    kind: z.literal('furniture.update'),
    id: uuid,
    baseRevision: revision,
    patch: z.strictObject({ variant, tile_x: tile, tile_y: tile, rotation }).partial()
      .refine((patch) => Object.keys(patch).length > 0, 'Nothing to change'),
  }),
  z.strictObject({ kind: z.literal('furniture.delete'), id: uuid, baseRevision: revision }),
]);
export type LayoutRequestOp = z.infer<typeof requestOpSchema>;

export const layoutRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('snapshot'), worldId: uuid }),
  z.strictObject({
    action: z.literal('commit'),
    worldId: uuid,
    /** The same for every attempt at one change, so that it is applied once. */
    mutationId: uuid,
    baseVersion: z.int().positive(),
    ops: z.array(requestOpSchema).min(1).max(MAX_LAYOUT_OPS),
  }),
]);
export type LayoutCommitRequest = Extract<z.infer<typeof layoutRequestSchema>, { action: 'commit' }>;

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
  furniture: z.array(layoutPlacementSchema),
  objects: z.array(objectSchema),
  deletedObjectIds: z.array(z.string()),
  /** The revision that the mutation of this request became. Null if it changed nothing, or for a plain read. */
  committedRevision: revision.nullable(),
});
export type LayoutSnapshot = z.infer<typeof layoutSnapshotSchema>;

export const REFUSAL_REASONS = ['blocked', 'uneven', 'occupied', 'landing', 'cutoff', 'carrying', 'unknown'] as const;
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
  | 'SUPABASE_NOT_CONFIGURED'
  | 'INVALID_LAYOUT_INPUT'
  | 'LAYOUT_NOT_AVAILABLE'
  | 'LAYOUT_NOT_MIGRATED'
  | 'LAYOUT_CLIENT_OUTDATED'
  | 'LAYOUT_CONFLICT'
  | 'LAYOUT_MUTATION_REUSED'
  | 'LAYOUT_OBJECT_DELETED'
  | 'LAYOUT_LIMIT_REACHED'
  | 'LAYOUT_REFUSED'
  | 'LAYOUT_BUSY'
  | 'LAYOUT_BAD_RESPONSE'
  | 'LAYOUT_UNAVAILABLE';

/** Leaves out what the server works out by itself. */
export function toRequestOps(ops: readonly LayoutOp[]): LayoutRequestOp[] {
  return ops.map((op) => {
    switch (op.kind) {
      case 'furniture.insert': {
        const { id, catalog_item_id, variant, tile_x, tile_y, rotation } = op.item;
        return { kind: op.kind, item: { id, catalog_item_id, variant, tile_x, tile_y, rotation } };
      }
      case 'furniture.update': {
        const { variant, tile_x, tile_y, rotation } = op.patch;
        return {
          kind: op.kind, id: op.id, baseRevision: op.baseRevision,
          patch: {
            ...(variant !== undefined && { variant }),
            ...(tile_x !== undefined && { tile_x }),
            ...(tile_y !== undefined && { tile_y }),
            ...(rotation !== undefined && { rotation }),
          },
        };
      }
      case 'furniture.delete':
        return { kind: op.kind, id: op.id, baseRevision: op.baseRevision };
      default:
        // Objects of the default map become editable once the engine draws them from the layout.
        throw new Error(`${op.kind} cannot be sent yet`);
    }
  });
}
