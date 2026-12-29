import { SUNLIT_LAYOUT } from '@/engine/layout/definitions';
import type { LayoutOp } from '@/engine/layout/ops';
import {
  layoutRejectionSchema,
  layoutSnapshotSchema,
  toRequestOps,
  type LayoutRejection,
  type LayoutSnapshot,
} from '@/features/build/layoutContracts';
import { postJson, RequestError } from './client';

async function call(body: { action: 'snapshot' | 'commit'; worldId: string } & Record<string, unknown>) {
  const parsed = layoutSnapshotSchema.safeParse(await postJson<unknown>('/api/world-layout', body));
  if (!parsed.success || parsed.data.worldId !== body.worldId) throw new Error('Malformed layout response.');
  return parsed.data;
}

export function fetchLayoutSnapshot(worldId: string): Promise<LayoutSnapshot> {
  return call({ action: 'snapshot', worldId });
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

/** Why the server turned an edit down, or null if it failed for another reason. */
export function layoutRejection(error: unknown): LayoutRejection | null {
  if (!(error instanceof RequestError)) return null;
  const parsed = layoutRejectionSchema.safeParse(error.details);
  return parsed.success ? parsed.data : null;
}
