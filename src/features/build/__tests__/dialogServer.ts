import { vi } from 'vitest';
import { planLayoutOps } from '../layoutCommit';
import type { FakeDatabase } from './fakeDatabase';

export function stubDialogServer(database: FakeDatabase, waitForDeletion?: () => Promise<void> | null) {
  const toSnapshot = (row: Record<string, unknown>) => ({
    worldId: row.world_id, layoutId: row.layout_id, baseVersion: row.base_version, revision: row.revision,
    resetRevision: row.reset_revision,
    furniture: row.furniture, objects: row.objects, deletedObjectIds: row.deleted_object_ids, committedRevision: row.committed_revision,
  });
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    const body = JSON.parse(init.body as string);
    if (body.action === 'snapshot') return Response.json(toSnapshot(database.snapshot(body.mutationId)));
    if (body.action === 'commit') {
      const plan = planLayoutOps(database, body.ops);
      if (!plan.ok) throw new Error(plan.reason);
      return Response.json(toSnapshot(database.call('apply_world_layout_ops', {
        p_expected_revision: database.revision, p_mutation_id: body.mutationId, p_ops: plan.ops,
      })));
    }
    if (body.action === 'reset') {
      return Response.json(toSnapshot(database.call('reset_world_layout', {
        p_world_id: body.worldId, p_mutation_id: body.mutationId,
      })));
    }
    await waitForDeletion?.();
    try {
      return Response.json(toSnapshot(database.call('delete_layout_object_permanently', {
        p_world_id: body.worldId, p_object_id: body.objectId, p_expected_object_revision: body.expectedObjectRevision,
        p_expected_child_keys: body.expectedChildKeys, p_mutation_id: body.mutationId,
      })));
    } catch (error) {
      const code = (error as Error).message;
      return Response.json(
        { error: { code, message: code, details: { snapshot: toSnapshot(database.snapshot(null)), keys: [] } } }, { status: 409 });
    }
  });
}
