import { SUNLIT_LAYOUT } from '@/engine/layout/definitions';
import type { LayoutOp } from '@/engine/layout/ops';
import type { Deletion } from '@/features/build/arrange';
import {
  layoutRejectionSchema,
  layoutSnapshotSchema,
  toRequestOps,
  type LayoutRejection,
  type LayoutSnapshot,
} from '@/features/build/layoutContracts';
import { postJson, RequestError } from './client';

async function call(body: { worldId: string } & Record<string, unknown>, method: 'POST' | 'DELETE' = 'POST') {
  const parsed = layoutSnapshotSchema.safeParse(await postJson<unknown>('/api/world-layout', body, { method }));
  if (!parsed.success || parsed.data.worldId !== body.worldId) throw new Error('Malformed layout response.');
  return parsed.data;
}

export function fetchLayoutSnapshot(worldId: string, mutationId?: string): Promise<LayoutSnapshot> {
  return call({ action: 'snapshot', worldId, mutationId });
}

/** Safe to repeat with the same mutation id: it is applied at most once. */
export function commitLayoutOps(
  worldId: string,
  mutationId: string,
  ops: readonly LayoutOp[],
): Promise<LayoutSnapshot> {
  return call({
    action: 'commit', worldId, mutationId, baseVersion: SUNLIT_LAYOUT.version, ops: toRequestOps(ops),
  });
}

/**
 * Deletes an object of the original map forever, if it is still what the player was told.
 * Deleting something that is gone already succeeds.
 */
export function deleteLayoutObject(
  worldId: string, mutationId: string, objectId: string, { revision, childKeys }: Deletion,
): Promise<LayoutSnapshot> {
  return call({
    worldId, mutationId, baseVersion: SUNLIT_LAYOUT.version, objectId,
    expectedObjectRevision: revision, expectedChildKeys: childKeys,
  }, 'DELETE');
}

/**
 * Resets one world back to its default map (space owner only). Catalog furniture moves
 * to Stored; permanently deleted objects stay deleted forever.
 */
export function resetLayout(worldId: string, mutationId: string): Promise<LayoutSnapshot> {
  return call({ action: 'reset', worldId, mutationId, baseVersion: SUNLIT_LAYOUT.version });
}

/** Why the server turned an edit down, or null if it failed for another reason. */
export function layoutRejection(error: unknown): LayoutRejection | null {
  if (!(error instanceof RequestError)) return null;
  const parsed = layoutRejectionSchema.safeParse(error.details);
  return parsed.success ? parsed.data : null;
}
