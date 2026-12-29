import 'server-only';

import { z } from 'zod';
import { SUNLIT_LAYOUT } from '@/engine/layout/definitions';
import { objectKey, rebaseOps } from '@/engine/layout/ops';
import { changedSince } from '@/features/build/arrange';
import { planLayoutOps, type LayoutSqlOp } from '@/features/build/layoutCommit';
import {
  layoutSnapshotSchema,
  type LayoutCommitRequest,
  type LayoutDeletionRequest,
  type LayoutErrorCode,
  type LayoutRejection,
  type LayoutResetRequest,
  type LayoutSnapshot,
} from '@/features/build/layoutContracts';
import { ApiError, supabase } from './server';

/** How often a commit looks again after somebody else was faster. */
const MAX_ATTEMPTS = 3;

/** An edit that was understood and turned down, along with the layout as it is now. */
export class LayoutRejectionError extends ApiError {
  constructor(status: 409 | 410 | 422, code: LayoutErrorCode, readonly details: LayoutRejection) {
    super(status, 'The layout edit was turned down', code);
    this.name = 'LayoutRejectionError';
  }
}

/** PostgreSQL speaks snake_case. A placement keeps the names of its columns. */
const rpcSnapshotSchema = z.object({
  world_id: z.unknown(),
  layout_id: z.unknown(),
  base_version: z.unknown(),
  revision: z.unknown(),
  reset_revision: z.unknown().optional(),
  furniture: z.unknown(),
  surfaces: z.unknown().optional(),
  objects: z.unknown(),
  deleted_object_ids: z.unknown(),
  committed_revision: z.unknown(),
}).transform((row) => ({
  worldId: row.world_id,
  layoutId: row.layout_id,
  baseVersion: row.base_version,
  revision: row.revision,
  ...(row.reset_revision !== undefined && { resetRevision: row.reset_revision }),
  furniture: row.furniture,
  ...(row.surfaces !== undefined && { surfaces: row.surfaces }),
  objects: row.objects,
  deletedObjectIds: row.deleted_object_ids,
  committedRevision: row.committed_revision,
})).pipe(layoutSnapshotSchema);

async function callLayout(
  token: string,
  name: 'get_world_layout' | 'apply_world_layout_ops' | 'delete_layout_object_permanently' | 'reset_world_layout',
  body: { p_world_id: string } & Record<string, unknown>,
): Promise<LayoutSnapshot> {
  const parsed = rpcSnapshotSchema.safeParse(await supabase(`/rest/v1/rpc/${name}`, { token, body }));
  if (!parsed.success || parsed.data.worldId !== body.p_world_id) {
    throw new ApiError(502, 'Unexpected layout response', 'LAYOUT_BAD_RESPONSE');
  }
  return parsed.data;
}

/** The layout of a world. With a mutation id, also whether that mutation has been applied. */
export function fetchWorldLayout(
  token: string,
  worldId: string,
  mutationId: string | null = null,
): Promise<LayoutSnapshot> {
  return callLayout(token, 'get_world_layout', { p_world_id: worldId, p_mutation_id: mutationId });
}

/** Whether one of the functions in PostgreSQL raised this. */
const isRaised = (error: unknown, ...names: string[]): error is ApiError =>
  error instanceof ApiError && error.code === 'P0001' && names.includes(error.message);

/** Whether PostgreSQL turned a commit down only because the layout has moved on. */
const isRetryable = (error: unknown): error is ApiError =>
  isRaised(error, 'LAYOUT_REVISION_CHANGED', 'LAYOUT_CONFLICT', 'LAYOUT_MUTATION_REUSED');

/**
 * Applies an edit once. It is carried over to the latest revision, checked against
 * the room as it stands now, and committed only if nothing has changed
 * in between. Otherwise all of that happens again.
 */
export async function commitWorldLayout(
  token: string,
  { worldId, mutationId, baseVersion, ops }: LayoutCommitRequest,
): Promise<LayoutSnapshot> {
  let last: ApiError | undefined;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const snapshot = await fetchWorldLayout(token, worldId, mutationId);
    // An earlier attempt got through, and only its answer was lost.
    if (snapshot.committedRevision !== null) return snapshot;
    // This server only knows the floor plan of one map.
    if (snapshot.layoutId !== SUNLIT_LAYOUT.layoutId) {
      throw new ApiError(404, 'Unknown layout', 'LAYOUT_NOT_AVAILABLE');
    }

    const rebased = rebaseOps(snapshot, ops);
    if (rebased.conflicts.length > 0) {
      throw new LayoutRejectionError(409, 'LAYOUT_CONFLICT', { snapshot, keys: rebased.conflicts });
    }
    if (rebased.deletedObjectIds.length > 0) {
      throw new LayoutRejectionError(410, 'LAYOUT_OBJECT_DELETED', { snapshot, keys: rebased.deletedObjectIds.map(objectKey) });
    }
    // Somebody else has removed it already, which is all that was asked for.
    if (rebased.ops.length === 0) return snapshot;
    const plan = planLayoutOps(snapshot, rebased.ops);
    if (!plan.ok) {
      throw new LayoutRejectionError(422, 'LAYOUT_REFUSED', { snapshot, keys: [plan.key], reason: plan.reason });
    }

    try {
      return await applyOps(token, { worldId, mutationId, baseVersion, revision: snapshot.revision, ops: plan.ops });
    } catch (error) {
      if (!isRetryable(error)) throw error;
      last = error;
    }
  }
  if (last?.message === 'LAYOUT_MUTATION_REUSED') throw last;
  throw new ApiError(503, 'The layout keeps changing', 'LAYOUT_BUSY');
}

function applyOps(
  token: string,
  { worldId, mutationId, baseVersion, revision, ops }:
    Omit<LayoutCommitRequest, 'action' | 'ops'> & { revision: number; ops: LayoutSqlOp[] },
): Promise<LayoutSnapshot> {
  return callLayout(token, 'apply_world_layout_ops', {
    p_world_id: worldId,
    p_expected_revision: revision,
    p_mutation_id: mutationId,
    p_base_version: baseVersion,
    p_ops: ops,
  });
}

/**
 * Deletes an object of the original map for good, if it is still as the player was told.
 * PostgreSQL decides who may do that and to what. Here nothing is carried over to a newer
 * layout: a change to the object, or to what stands on it, goes back to the player.
 */
export async function deleteWorldObject(
  token: string,
  { worldId, mutationId, baseVersion, objectId, expectedObjectRevision, expectedChildKeys }: LayoutDeletionRequest,
): Promise<LayoutSnapshot> {
  // What an older map calls by this name may be something else by now.
  if (baseVersion !== SUNLIT_LAYOUT.version) throw new ApiError(409, 'Another map', 'LAYOUT_CLIENT_OUTDATED');
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      const snapshot = await callLayout(token, 'delete_layout_object_permanently', {
        p_world_id: worldId,
        p_object_id: objectId,
        p_expected_object_revision: expectedObjectRevision,
        p_expected_child_keys: expectedChildKeys,
        p_mutation_id: mutationId,
      });
      if (!snapshot.deletedObjectIds.includes(objectId)) {
        throw new ApiError(502, 'Unexpected layout response', 'LAYOUT_BAD_RESPONSE');
      }
      return snapshot;
    } catch (error) {
      if (isRaised(error, 'LAYOUT_CONFLICT')) {
        const snapshot = await fetchWorldLayout(token, worldId);
        // The partner has deleted it in this very moment.
        if (snapshot.deletedObjectIds.includes(objectId)) return snapshot;
        const told = { revision: expectedObjectRevision, childKeys: expectedChildKeys };
        throw new LayoutRejectionError(409, 'LAYOUT_CONFLICT', { snapshot, keys: changedSince(snapshot, objectId, told) });
      }
      // Until 023_permanent_object_deletion.sql, nobody may call the function.
      if (error instanceof ApiError && error.code === '42501') {
        throw new ApiError(503, 'Deletion is not enabled', 'LAYOUT_NOT_MIGRATED');
      }
      // Somebody is writing to a row that this concerns. Nothing has been compared yet.
      if (!isRaised(error, 'LAYOUT_REVISION_CHANGED')) throw error;
    }
  }
  throw new ApiError(503, 'The layout keeps changing', 'LAYOUT_BUSY');
}

/**
 * Resets one world back to its default map for the space owner only. Placed catalog
 * furniture moves to Stored; permanently deleted tombstones are never touched.
 */
export async function resetWorldLayout(
  token: string,
  { worldId, mutationId, baseVersion }: LayoutResetRequest,
): Promise<LayoutSnapshot> {
  if (baseVersion !== SUNLIT_LAYOUT.version) throw new ApiError(409, 'Another map', 'LAYOUT_CLIENT_OUTDATED');
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      return await callLayout(token, 'reset_world_layout', {
        p_world_id: worldId,
        p_mutation_id: mutationId,
      });
    } catch (error) {
      if (error instanceof ApiError && error.code === '42501') {
        if (error.message === 'LAYOUT_OWNER_REQUIRED') {
          throw new ApiError(403, 'Only the owner of the planet can reset the room.', 'LAYOUT_OWNER_REQUIRED');
        }
        throw new ApiError(503, 'Reset is not enabled', 'LAYOUT_NOT_MIGRATED');
      }
      if (!isRaised(error, 'LAYOUT_REVISION_CHANGED')) throw error;
    }
  }
  throw new ApiError(503, 'The layout keeps changing', 'LAYOUT_BUSY');
}

export interface LayoutFailure {
  status: number;
  code: LayoutErrorCode;
  message: string;
  details?: LayoutRejection;
}

const FAILURES = {
  AUTH_REQUIRED: [401, 'Sign in required.'],
  SPACE_FORBIDDEN: [403, 'Space access denied.'],
  LAYOUT_OWNER_REQUIRED: [403, 'Only the owner of the planet can reset the room.'],
  LAYOUT_NOT_AVAILABLE: [404, 'This world has no shared layout.'],
  LAYOUT_CONFLICT: [409, 'Somebody else changed this first.'],
  LAYOUT_CLIENT_OUTDATED: [409, 'The map has been updated. Reload to go on.'],
  LAYOUT_MUTATION_REUSED: [409, 'This mutation id belongs to another edit.'],
  LAYOUT_OBJECT_LOCKED: [403, 'This belongs to the building and cannot be deleted.'],
  LAYOUT_OBJECT_UNKNOWN: [422, 'There is nothing by that name on the map.'],
  LAYOUT_OBJECT_DELETED: [410, 'This has been deleted forever.'],
  LAYOUT_REFUSED: [422, 'The edit does not fit the layout.'],
  LAYOUT_LIMIT_REACHED: [422, 'This world holds as much furniture as it can.'],
  INVALID_LAYOUT_INPUT: [400, 'Invalid layout request.'],
  LAYOUT_BAD_RESPONSE: [502, 'Unexpected layout response.'],
  LAYOUT_BUSY: [503, 'The layout keeps changing. Try again.'],
  LAYOUT_NOT_MIGRATED: [503, 'The layout tables are not migrated yet.'],
  LAYOUT_UNAVAILABLE: [503, 'The layout could not be reached.'],
} satisfies Partial<Record<LayoutErrorCode, [number, string]>>;
type FailureCode = keyof typeof FAILURES;

const isFailureCode = (code: string | undefined): code is FailureCode => code !== undefined && code in FAILURES;

/** A missing table or function, as PostgREST or PostgreSQL puts it. */
const NOT_MIGRATED = new Set(['PGRST202', 'PGRST205', '42P01', '42883']);

function failureCode(error: unknown): FailureCode {
  if (!(error instanceof ApiError)) return 'LAYOUT_UNAVAILABLE';
  // What the functions in 020, 023, and 024 raise.
  if (error.code === 'P0001') {
    if (error.message === 'FORBIDDEN') return 'SPACE_FORBIDDEN';
    return isFailureCode(error.message) ? error.message : 'INVALID_LAYOUT_INPUT';
  }
  if (error.code === '42501' && error.message === 'LAYOUT_OWNER_REQUIRED') return 'LAYOUT_OWNER_REQUIRED';
  if (isFailureCode(error.code)) return error.code;
  if (error.code && NOT_MIGRATED.has(error.code)) return 'LAYOUT_NOT_MIGRATED';
  if (error.status === 401) return 'AUTH_REQUIRED';
  if (error.status === 403 || error.code === '42501') return 'SPACE_FORBIDDEN';
  return error.status === 400 ? 'INVALID_LAYOUT_INPUT' : 'LAYOUT_UNAVAILABLE';
}

/** What the browser may know about a failure. Messages from PostgreSQL never leave the server. */
export function describeLayoutFailure(error: unknown): LayoutFailure {
  const code = failureCode(error);
  const [status, message] = FAILURES[code];
  return { status, code, message, ...(error instanceof LayoutRejectionError && { details: error.details }) };
}
