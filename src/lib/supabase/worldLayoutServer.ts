import 'server-only';

import { z } from 'zod';
import { SUNLIT_LAYOUT } from '@/engine/layout/definitions';
import { objectKey, rebaseOps } from '@/engine/layout/ops';
import type { SpotProblem } from '@/engine/layout/validate';
import { changedSince } from '@/features/build/arrange';
import { planLayoutOps, requestKey, type LayoutSqlOp } from '@/features/build/layoutCommit';
import {
  layoutSnapshotSchema,
  MAX_LAYOUT_OPS,
  type LayoutCommitRequest,
  type LayoutDeletionRequest,
  type LayoutErrorCode,
  type LayoutRejection,
  type LayoutResetRequest,
  type LayoutSnapshot,
} from '@/features/build/layoutContracts';
import { findLayoutFault, recoverLayout } from '@/features/build/layoutRecovery';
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
  platforms: z.unknown().optional(),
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
  ...(row.platforms !== undefined && { platforms: row.platforms }),
  objects: row.objects,
  deletedObjectIds: row.deleted_object_ids,
  committedRevision: row.committed_revision,
})).pipe(layoutSnapshotSchema);

function parseRoom(raw: unknown, worldId?: string): LayoutSnapshot {
  const parsed = rpcSnapshotSchema.safeParse(raw);
  if (!parsed.success || (worldId && parsed.data.worldId !== worldId)) {
    throw new ApiError(502, 'Unexpected layout response', 'LAYOUT_BAD_RESPONSE');
  }
  return parsed.data;
}

const readRoom = async (token: string, worldId: string, mutationId: string | null = null) => parseRoom(
  await supabase('/rest/v1/rpc/get_world_layout', { token, body: { p_world_id: worldId, p_mutation_id: mutationId } }),
  worldId,
);

/**
 * The layout of a world. With a mutation id, also whether that mutation has been applied.
 * A stored layout that does not hold together is mended here, so that the room always
 * opens. The next edit saves that along with itself.
 */
export async function fetchWorldLayout(
  token: string,
  worldId: string,
  mutationId: string | null = null,
): Promise<LayoutSnapshot> {
  return recoverLayout(await readRoom(token, worldId, mutationId)).layout;
}

/** The player whose request this is. */
export interface LayoutActor {
  /** Their own access token, for everything that they may do by themselves. */
  token: string;
  /** Who that token belongs to, as Supabase Auth has just answered. Never taken from a request. */
  userId: string;
}

type LayoutWrite = 'apply_world_layout_ops' | 'delete_layout_object_permanently' | 'reset_world_layout';
type WriteBody = { p_world_id: string } & Record<string, unknown>;

/** What PostgREST answers for a function that does not exist, or that it has not heard of yet. */
const isUnknownFunction = (error: unknown) => error instanceof ApiError && error.code === 'PGRST202';
/** What PostgreSQL answers to somebody who may not call a function. */
const isForbiddenFunction = (error: unknown) =>
  error instanceof ApiError && error.code === '42501' && error.message !== 'LAYOUT_OWNER_REQUIRED';

/**
 * Asks the writer of `026_layout_structure.sql`. Without `approved` it only tries the
 * change and says what each room would look like. With it, the change is saved if the
 * rooms still come out exactly like that. This is the only use of the service key here,
 * and neither the key nor what is wrong with it leaves the server.
 */
async function callWriter(
  serviceKey: string, { userId }: LayoutActor, name: LayoutWrite, body: WriteBody, approved: unknown,
): Promise<unknown[]> {
  let rooms: unknown;
  try {
    rooms = await supabase('/rest/v1/rpc/write_world_layout', {
      apiKey: serviceKey, token: serviceKey,
      body: { p_actor: userId, p_action: name, p_request: body, p_approved: approved },
    });
  } catch (error) {
    // The player is signed in all right. It is the key that was turned down.
    if (error instanceof ApiError && error.code !== 'P0001' && (error.status === 401 || isForbiddenFunction(error))) {
      throw new ApiError(503, 'The service key was turned down', 'LAYOUT_NOT_MIGRATED');
    }
    throw error;
  }
  if (!Array.isArray(rooms) || rooms.length === 0) {
    throw new ApiError(502, 'Unexpected layout response', 'LAYOUT_BAD_RESPONSE');
  }
  return rooms;
}

/**
 * Makes a change to the layout, in the name of a player whom PostgreSQL checks again.
 *
 * Nobody but the server can write, because only the server knows the floor plan: it looks at
 * the rooms that would come out of the change before it lets them be saved. Until
 * `026_layout_structure.sql` has been applied there is no such writer, and the
 * player's own token still opens the functions from before. Afterwards it no longer
 * does, so this is no way around the check.
 */
async function writeLayout(actor: LayoutActor, name: LayoutWrite, body: WriteBody): Promise<LayoutSnapshot> {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (serviceKey) {
    try {
      const preview = await callWriter(serviceKey, actor, name, body, null);
      for (const [index, raw] of preview.entries()) {
        const room = parseRoom(raw, index === 0 ? body.p_world_id : undefined);
        const fault = findLayoutFault(room);
        if (!fault) continue;
        // Deleting something takes it out of every room of the space. One that was
        // not in order before gets no worse by that, and must not hold it up.
        const wasFaulty = name === 'delete_layout_object_permanently' &&
          findLayoutFault(await readRoom(actor.token, room.worldId)) !== null;
        if (!wasFaulty) throw new LayoutFaultError(fault.problem);
      }
      const [saved] = await callWriter(serviceKey, actor, name, body, preview);
      return recoverLayout(parseRoom(saved, body.p_world_id)).layout;
    } catch (error) {
      if (!isUnknownFunction(error)) throw error;
    }
  }
  const raw = await supabase(`/rest/v1/rpc/${name}`, { token: actor.token, body: legacyBody(body) });
  return recoverLayout(parseRoom(raw, body.p_world_id)).layout;
}

/** The rooms that would come out of a change do not hold together. */
class LayoutFaultError extends ApiError {
  constructor(readonly problem: SpotProblem) {
    super(422, 'The room would not hold together', 'LAYOUT_REFUSED');
    this.name = 'LayoutFaultError';
  }
}

/** The same request without what only `026_layout_structure.sql` understands. */
function legacyBody(body: WriteBody): WriteBody {
  if (!Array.isArray(body.p_ops)) return body;
  const [first, ...rest] = body.p_ops as WriterOp[];
  const ops = first?.op === 'geometry.recover' ? rest as LayoutSqlOp[] : body.p_ops as LayoutSqlOp[];
  if (ops.some(({ op }) => op === 'platform.set')) {
    throw new ApiError(503, 'The platform cannot be reshaped yet', 'LAYOUT_NOT_MIGRATED');
  }
  // Where a repair does not fit in, the room is mended again whenever it is read.
  const repaired = first?.op === 'geometry.recover' ? [...first.changes, ...ops] : ops;
  const fits = repaired.length <= MAX_LAYOUT_OPS && !ops.some(({ op }) => op === 'surfaces.set');
  return { ...body, p_ops: fits ? repaired : ops };
}

/** What the writer applies. A repair goes in front, and does not count as an edit of the player. */
type WriterOp = LayoutSqlOp | { op: 'geometry.recover'; changes: LayoutSqlOp[] };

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
  actor: LayoutActor,
  { worldId, mutationId, baseVersion, ops }: LayoutCommitRequest,
): Promise<LayoutSnapshot> {
  let last: ApiError | undefined;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const { layout: snapshot, repair } = recoverLayout(await readRoom(actor.token, worldId, mutationId));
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
      const sqlOps: WriterOp[] = repair.length > 0 ? [{ op: 'geometry.recover', changes: repair }, ...plan.ops] : plan.ops;
      return await writeLayout(actor, 'apply_world_layout_ops', {
        p_world_id: worldId,
        p_expected_revision: snapshot.revision,
        p_mutation_id: mutationId,
        p_base_version: baseVersion,
        p_ops: sqlOps,
      });
    } catch (error) {
      if (error instanceof LayoutFaultError) {
        throw new LayoutRejectionError(422, 'LAYOUT_REFUSED', { snapshot, keys: ops.map(requestKey), reason: error.problem });
      }
      // The old functions are closed, and there is no service key to use the writer with.
      if (isForbiddenFunction(error)) throw new ApiError(503, 'Layout writes are closed', 'LAYOUT_NOT_MIGRATED');
      if (!isRetryable(error)) throw error;
      last = error;
    }
  }
  if (last?.message === 'LAYOUT_MUTATION_REUSED') throw last;
  throw new ApiError(503, 'The layout keeps changing', 'LAYOUT_BUSY');
}

/**
 * Deletes an object of the original map for good, if it is still as the player was told.
 * PostgreSQL decides who may do that and to what. Here nothing is carried over to a newer
 * layout: a change to the object, or to what stands on it, goes back to the player.
 */
export async function deleteWorldObject(
  actor: LayoutActor,
  { worldId, mutationId, baseVersion, objectId, expectedObjectRevision, expectedChildKeys }: LayoutDeletionRequest,
): Promise<LayoutSnapshot> {
  // What an older map calls by this name may be something else by now.
  if (baseVersion !== SUNLIT_LAYOUT.version) throw new ApiError(409, 'Another map', 'LAYOUT_CLIENT_OUTDATED');
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      const snapshot = await writeLayout(actor, 'delete_layout_object_permanently', {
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
        const snapshot = await fetchWorldLayout(actor.token, worldId);
        // The partner has deleted it in this very moment.
        if (snapshot.deletedObjectIds.includes(objectId)) return snapshot;
        const told = { revision: expectedObjectRevision, childKeys: expectedChildKeys };
        throw new LayoutRejectionError(409, 'LAYOUT_CONFLICT', { snapshot, keys: changedSince(snapshot, objectId, told) });
      }
      // Until 023_permanent_object_deletion.sql, nobody may call the function.
      if (isForbiddenFunction(error)) {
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
  actor: LayoutActor,
  { worldId, mutationId, baseVersion }: LayoutResetRequest,
): Promise<LayoutSnapshot> {
  if (baseVersion !== SUNLIT_LAYOUT.version) throw new ApiError(409, 'Another map', 'LAYOUT_CLIENT_OUTDATED');
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      return await writeLayout(actor, 'reset_world_layout', {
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
  // What the functions in 020, 023, 024 and 026 raise.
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
