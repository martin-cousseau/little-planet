import { NextRequest } from 'next/server';
import { vi } from 'vitest';
import type { ObjectOverride } from '@/engine/layout/ops';
import { POST } from '../../../../app/api/world-layout/route';
import { draftPlacement, type LayoutSqlOp } from '../layoutCommit';
import type { LayoutPlacement } from '../layoutContracts';

/** Test files that use this need `vi.mock('server-only', () => ({}))`. */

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

type RpcBody = Record<string, unknown>;

/** The columns of an operation. */
function withoutKind<Op extends { op: string }>(op: Op): Omit<Op, 'op'> {
  const columns: Partial<Op> = { ...op };
  delete columns.op;
  return columns as Omit<Op, 'op'>;
}

/**
 * The part of 020_world_layouts.sql that the route relies on, in memory. What
 * PostgreSQL really does is covered by supabase/tests/world_layouts.sql.
 */
export class FakeDatabase {
  revision = 0;
  furniture: LayoutPlacement[] = [];
  /** Edits to the default map. */
  objects: ObjectOverride[] = [];
  deletedObjectIds: string[] = [];
  readonly receipts = new Map<string, { revision: number; ops: string }>();
  readonly calls: { name: string; body: RpcBody }[] = [];
  /** Runs before a call, to throw, or to let somebody else be faster. */
  before: (name: string, body: RpcBody) => void = () => undefined;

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

  recolor(id: string, variant: string): void {
    this.change((rows, layout_revision) =>
      rows.map((row) => (row.id === id ? { ...row, variant, layout_revision } : row)));
  }

  snapshot(mutationId: unknown): RpcBody {
    return structuredClone({
      world_id: WORLD, space_id: SPACE, layout_id: 'sunlit-conservatory-coffee-loft', base_version: 1,
      revision: this.revision, furniture: this.furniture,
      objects: this.objects, deleted_object_ids: this.deletedObjectIds,
      committed_revision: this.receipts.get(mutationId as string)?.revision ?? null,
    });
  }

  call(name: string, body: RpcBody): RpcBody {
    this.calls.push({ name, body: structuredClone(body) });
    this.before(name, body);
    if (name === 'get_world_layout') return this.snapshot(body.p_mutation_id);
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
        if (this.deletedObjectIds.includes(object_id)) throw new Error('LAYOUT_OBJECT_DELETED');
        const others = this.objects.filter((object) => object.object_id !== object_id);
        if (op.op === 'object.set') {
          this.objects = [...others, { ...withoutKind(op), revision, state: 'placed' }];
        } else this.objects = [...others, { object_id, revision, state: op.op === 'object.store' ? 'stored' : 'default' }];
        return rows;
      }
    }
  }

  get commits() {
    return this.calls.filter(({ name }) => name === 'apply_world_layout_ops').map(({ body }) => body);
  }
}

const SITE = 'https://planet.example.com';
export const UPSTREAM = 'https://project.example.test';
const TOKEN = `h.${Buffer.from(JSON.stringify({ sub: ME, exp: 4_102_444_800 })).toString('base64url')}.s`;

export function layoutRequest(body: unknown, headers: HeadersInit = {}, cookies = { 'lp-access': TOKEN }) {
  const request = new NextRequest(`${SITE}/api/world-layout`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: SITE, host: 'planet.example.com', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  for (const [name, value] of Object.entries(cookies)) request.cookies.set(name, value);
  return POST(request);
}

/**
 * Connects the browser code to the real route, and the route to a database in
 * memory. `intercept` stands between browser and route: it may answer by itself,
 * or lose the answer.
 */
export function mockLayoutBackend(database = new FakeDatabase()) {
  for (const name of ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'NEXT_PUBLIC_SUPABASE_ANON_KEY']) vi.stubEnv(name, '');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', UPSTREAM);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'publishable-test-key');
  const backend: {
    database: FakeDatabase;
    intercept: (route: () => Promise<Response>, body: RpcBody) => Promise<Response>;
  } = { database, intercept: (route) => route() };
  vi.stubGlobal('fetch', async (input: string, init: RequestInit) => {
    const path = String(input);
    if (path === '/api/world-layout') {
      return backend.intercept(() => layoutRequest(init.body), JSON.parse(init.body as string));
    }
    if (path === `${UPSTREAM}/auth/v1/user`) return Response.json({ id: ME });
    const rpc = /\/rest\/v1\/rpc\/(\w+)$/.exec(path)?.[1];
    if (!rpc) throw new Error(`Unexpected request to ${path}`);
    try {
      return Response.json(database.call(rpc, JSON.parse(init.body as string)));
    } catch (error) {
      return Response.json({ code: 'P0001', message: (error as Error).message }, { status: 400 });
    }
  });
  return backend;
}
