import type { Platforms } from '@/engine/layout/structure';
import type { Surfaces } from '@/engine/layout/surfaces';
import { SUNLIT_LAYOUT } from '@/engine/layout/definitions';
import type { ObjectOverride } from '@/engine/layout/ops';
import { draftPlacement, type LayoutSqlOp } from '../layoutCommit';
import type { LayoutPlacement } from '../layoutContracts';

export const SPACE = '10000000-0000-4000-8000-000000000001';
export const WORLD = '10000000-0000-4000-8000-000000000002';
export const ME = '10000000-0000-4000-8000-000000000003';
export const LIVE_SCOPE = { spaceId: SPACE, userId: ME, worldId: WORLD };
export const testId = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const placed = (patch: Partial<LayoutPlacement> & { id: string }): LayoutPlacement => ({
  ...draftPlacement({
    id: patch.id, catalog_item_id: 'lp2_linen_sofa', variant: 'oat', tile_x: 20, tile_y: 24, elevation: 0,
    rotation: 0, level_id: null, host_key: null, host_x: null, host_y: null,
  }, { world_id: WORLD, space_id: SPACE, updated_at: '2026-01-01T00:00:00Z' }),
  ...patch,
});

export type RpcBody = Record<string, unknown>;

/** The columns of an operation. */
function withoutKind<Op extends { op: string }>(op: Op): Omit<Op, 'op'> {
  const columns: Partial<Op> = { ...op };
  delete columns.op;
  return columns as Omit<Op, 'op'>;
}

/**
 * The part of 020_world_layouts.sql and 023_permanent_object_deletion.sql that the route
 * relies on, in memory. What PostgreSQL really does is covered by supabase/tests/world_layouts.sql.
 */
export class FakeDatabase {
  revision = 0;
  surfaces: Surfaces = {};
  platforms: Platforms = {};
  resetRevision = 0;
  /** Whether the simulated caller is the space owner (required for `reset_world_layout`). */
  isOwner = true;
  furniture: LayoutPlacement[] = [];
  /** Edits to the default map. */
  objects: ObjectOverride[] = [];
  deletedObjectIds: string[] = [];
  readonly receipts = new Map<string, { revision: number; ops: string }>();
  readonly calls: { name: string; body: RpcBody }[] = [];
  /** Runs before a call, to throw, or to let somebody else be faster. */
  before: (name: string, body: RpcBody) => void = () => undefined;
  /** Whether `026_layout_structure.sql` has been applied: only its writer may write from then on. */
  hasWriter = true;
  /** Runs after the server has seen the preview of a change, and before it asks to save it. */
  beforeSave: () => void = () => undefined;

  /** Tries a change on a copy, as the writer does before it saves anything. */
  preview(name: string, request: RpcBody): RpcBody {
    const contents = Object.entries(this).filter(([, value]) => typeof value !== 'function');
    const trial = Object.assign(new FakeDatabase(), structuredClone(Object.fromEntries(contents)));
    return trial.call(name, request, true);
  }

  /** An edit by somebody else. */
  change(edit: (furniture: LayoutPlacement[], revision: number) => LayoutPlacement[]): void {
    this.furniture = edit(this.furniture, ++this.revision);
  }

  /** Somebody else has moved an object of the default map. */
  moveObject(object_id: string, pos_x: number, pos_y: number): void {
    const others = this.objects.filter((object) => object.object_id !== object_id);
    this.change((rows, revision) => {
      this.objects = [...others, {
        object_id, revision, state: 'placed', pos_x, pos_y, level_id: 'ground', host_key: null, rotation: 0,
      }];
      return rows;
    });
  }

  /** Deletes an object for good, together with its place. What stands on it goes to storage. */
  deleteObject(object_id: string): void {
    const { objects, furniture } = this.childrenOf(object_id);
    this.change((rows, revision) => {
      this.objects = [
        ...this.objects.filter((object) => object.object_id !== object_id && !objects.includes(object.object_id)),
        ...objects.map((id): ObjectOverride => ({ object_id: id, revision, state: 'stored' })),
      ];
      this.deletedObjectIds = [...this.deletedObjectIds, object_id].sort();
      return rows.map((row) => (furniture.includes(row.id)
        ? { ...row, stored: true, host_key: null, host_x: null, host_y: null, layout_revision: revision } : row));
    });
  }

  private childrenOf(objectId: string) {
    const key = `a:${objectId}`;
    return {
      objects: SUNLIT_LAYOUT.assemblies.filter(({ id, host }) => {
        const edit = this.objects.find((object) => object.object_id === id);
        if (this.deletedObjectIds.includes(id) || edit?.state === 'stored') return false;
        return edit?.state === 'placed' ? edit.host_key === key : host === objectId;
      }).map(({ id }) => id),
      furniture: this.furniture.filter(({ host_key }) => host_key === key).map(({ id }) => id),
    };
  }

  private deleteForever(body: RpcBody): RpcBody {
    const objectId = body.p_object_id as string;
    const object = SUNLIT_LAYOUT.assemblies.find(({ id }) => id === objectId);
    if (!object) throw new Error('LAYOUT_OBJECT_UNKNOWN');
    if (this.deletedObjectIds.includes(objectId)) return this.snapshot(body.p_mutation_id);
    if (!object.deletable) throw new Error('LAYOUT_OBJECT_LOCKED');
    const { objects, furniture } = this.childrenOf(objectId);
    const keys = [...objects.map((id) => `a:${id}`), ...furniture.map((id) => `u:${id}`)].sort();
    const revision = this.objects.find(({ object_id }) => object_id === objectId)?.revision ?? 0;
    if (body.p_expected_object_revision !== revision ||
        [...(body.p_expected_child_keys as string[])].sort().join() !== keys.join()) throw new Error('LAYOUT_CONFLICT');
    this.deleteObject(objectId);
    this.receipts.set(body.p_mutation_id as string, { revision: this.revision, ops: 'object.delete' });
    return this.snapshot(body.p_mutation_id);
  }

  recolor(id: string, variant: string): void {
    this.change((rows, layout_revision) =>
      rows.map((row) => (row.id === id ? { ...row, variant, layout_revision } : row)));
  }

  snapshot(mutationId: unknown): RpcBody {
    return structuredClone({
      world_id: WORLD, space_id: SPACE, layout_id: 'sunlit-conservatory-coffee-loft', base_version: 1,
      revision: this.revision, reset_revision: this.resetRevision, furniture: this.furniture,
      surfaces: this.surfaces, platforms: this.platforms,
      objects: this.objects, deleted_object_ids: this.deletedObjectIds,
      committed_revision: this.receipts.get(mutationId as string)?.revision ?? null,
    });
  }

  private resetLayout(body: RpcBody): RpcBody {
    if (!this.isOwner) throw Object.assign(new Error('LAYOUT_OWNER_REQUIRED'), { code: '42501' });
    const mutationId = body.p_mutation_id as string;
    const receipt = this.receipts.get(mutationId);
    if (receipt) {
      if (receipt.ops !== 'layout.reset') throw new Error('LAYOUT_MUTATION_REUSED');
      return this.snapshot(mutationId);
    }
    this.change((rows, revision) => {
      this.resetRevision = revision;
      this.surfaces = {};
      this.platforms = {};
      this.objects = SUNLIT_LAYOUT.assemblies
        .filter(({ id, movable }) => movable && !this.deletedObjectIds.includes(id))
        .map(({ id, host }): ObjectOverride => ({
          object_id: id, revision, state: host && this.deletedObjectIds.includes(host) ? 'stored' : 'default',
        }));
      return rows.map((row) => (row.stored
        ? row
        : { ...row, stored: true, host_key: null, host_x: null, host_y: null, layout_revision: revision }));
    });
    this.receipts.set(mutationId, { revision: this.revision, ops: 'layout.reset' });
    return this.snapshot(mutationId);
  }

  call(name: string, body: RpcBody, approved = false): RpcBody {
    if (!approved) {
      this.calls.push({ name, body: structuredClone(body) });
      this.before(name, body);
    }
    if (name === 'get_world_layout') return this.snapshot(body.p_mutation_id);
    if (name === 'delete_layout_object_permanently') return this.deleteForever(body);
    if (name === 'reset_world_layout') return this.resetLayout(body);
    const receipt = this.receipts.get(body.p_mutation_id as string);
    if (receipt) {
      if (receipt.ops !== JSON.stringify(body.p_ops)) throw new Error('LAYOUT_MUTATION_REUSED');
      return this.snapshot(body.p_mutation_id);
    }
    if (body.p_expected_revision !== this.revision) throw new Error('LAYOUT_REVISION_CHANGED');
    this.change((furniture, revision) =>
      (body.p_ops as LayoutSqlOp[]).reduce((rows, op) => this.apply(rows, op, revision), furniture));
    this.receipts.set(body.p_mutation_id as string, {
      revision: this.revision, ops: JSON.stringify(body.p_ops),
    });
    return this.snapshot(body.p_mutation_id);
  }

  private apply(rows: LayoutPlacement[], op: LayoutSqlOp, revision: number): LayoutPlacement[] {
    switch (op.op) {
      case 'surfaces.set':
        for (const [key, value] of Object.entries(op.changes)) this.surfaces[key] = { value, revision };
        return rows;
      case 'platform.set':
        for (const [key, value] of Object.entries(op.changes)) this.platforms[key] = { value, revision };
        return rows;
      case 'furniture.insert': {
        return [...rows, placed({ ...withoutKind(op), layout_revision: revision })];
      }
      case 'furniture.update': {
        const { id, ...fields } = withoutKind(op);
        const away = fields.stored ? { host_key: null, host_x: null, host_y: null } : {};
        return rows.map((row) => (row.id === id ? { ...row, ...fields, ...away, layout_revision: revision } : row));
      }
      case 'furniture.delete': return rows.filter(({ id }) => id !== op.id);
      default: {
        const { object_id } = op;
        const def = SUNLIT_LAYOUT.assemblies.find(({ id }) => id === object_id);
        if (!def) throw new Error('LAYOUT_OBJECT_UNKNOWN');
        if ((op.op === 'object.set' && !def.movable) || (op.op === 'object.store' && !def.deletable)) {
          throw new Error('LAYOUT_OBJECT_LOCKED');
        }
        if (this.deletedObjectIds.includes(object_id)) throw new Error('LAYOUT_OBJECT_DELETED');
        const others = this.objects.filter((object) => object.object_id !== object_id);
        if (op.op === 'object.set') {
          this.objects = [...others, { ...withoutKind(op), revision, state: 'placed' }];
        } else this.objects = [...others, { object_id, revision, state: op.op === 'object.store' ? 'stored' : 'default' }];
        return rows;
      }
    }
  }

  get deletions() {
    return this.calls.filter(({ name }) => name === 'delete_layout_object_permanently').map(({ body }) => body);
  }

  get resets() {
    return this.calls.filter(({ name }) => name === 'reset_world_layout').map(({ body }) => body);
  }

  get commits() {
    return this.calls.filter(({ name }) => name === 'apply_world_layout_ops').map(({ body }) => body);
  }
}
