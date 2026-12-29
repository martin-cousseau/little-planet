import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  layoutRequest, mockLayoutBackend, placed, testId, UPSTREAM, WORLD, type FakeDatabase,
} from '@/features/build/__tests__/layoutBackend';

vi.mock('server-only', () => ({}));

const SOFA = testId(1);
const OTHER = testId(2);
const recolor = (id: string, baseRevision: number, variant = 'sage') =>
  ({ kind: 'furniture.update', id, baseRevision, patch: { variant } });
const move = (id: string, baseRevision: number, tile_x: number, tile_y: number) =>
  ({ kind: 'furniture.update', id, baseRevision, patch: { tile_x, tile_y } });
let mutation = 100;
const commitBody = (...ops: unknown[]) =>
  ({ action: 'commit', worldId: WORLD, mutationId: testId(mutation++), baseVersion: 1, ops });

async function send(body: unknown, headers?: HeadersInit, cookies?: { 'lp-access': string }) {
  const response = await layoutRequest(body, headers, cookies);
  return { status: response.status, body: await response.json(), headers: response.headers };
}

let database: FakeDatabase;
beforeEach(() => {
  ({ database } = mockLayoutBackend());
  database.furniture = [placed({ id: SOFA }), placed({ id: OTHER, tile_x: 26, tile_y: 24 })];
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('POST /api/world-layout', () => {
  it('turns down anything but JSON from this site, before it asks Supabase', async () => {
    const body = { action: 'snapshot', worldId: WORLD };
    expect((await send(body, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await send(body, { origin: 'https://evil.example' })).status).toBe(403);
    for (const bad of ['{', {}, { action: 'delete', worldId: WORLD }, { ...body, worldId: 'x' }, { ...body, extra: 1 }]) {
      expect(await send(bad)).toMatchObject({ status: 400, body: { error: { code: 'INVALID_LAYOUT_INPUT' } } });
    }
    expect(database.calls).toEqual([]);
  });

  it('needs a player who is signed in', async () => {
    const answer = await send({ action: 'snapshot', worldId: WORLD }, {}, { 'lp-access': '' });
    expect(answer).toMatchObject({ status: 401, body: { error: { code: 'AUTH_REQUIRED' } } });
    expect(database.calls).toEqual([]);
  });

  it('says when there is no Supabase', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    expect(await send({ action: 'snapshot', worldId: WORLD }))
      .toMatchObject({ status: 503, body: { error: { code: 'SUPABASE_NOT_CONFIGURED' } } });
  });

  it('reads as the player, never with a service key, and lets nobody cache it', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const answer = await send({ action: 'snapshot', worldId: WORLD });
    expect(answer).toMatchObject({ status: 200, body: { worldId: WORLD, revision: 0, committedRevision: null } });
    expect(answer.body.furniture).toHaveLength(2);
    expect(answer.headers.get('cache-control')).toBe('private, no-store');
    const [url, init] = spy.mock.calls.at(-1)!;
    expect(url).toBe(`${UPSTREAM}/rest/v1/rpc/get_world_layout`);
    expect(init!.headers).toMatchObject({ apikey: 'publishable-test-key', Authorization: expect.stringMatching(/^Bearer h\./) });
  });

  it('commits against the revision that it has checked', async () => {
    const answer = await send(commitBody(move(SOFA, 0, 20, 27)));
    expect(answer).toMatchObject({ status: 200, body: { revision: 1, committedRevision: 1 } });
    expect(database.commits).toEqual([expect.objectContaining({
      p_expected_revision: 0, p_base_version: 1,
      p_ops: [{
        op: 'furniture.update', id: SOFA, tile_x: 20, tile_y: 27, rotation: 0, elevation: 0,
        level_id: 'ground', host_key: null, host_x: null, host_y: null,
      }],
    })]);
  });

  it('carries an edit over when somebody else changes another item in between', async () => {
    let once = true;
    database.before = (name) => {
      if (name !== 'apply_world_layout_ops' || !once) return;
      once = false;
      database.recolor(OTHER, 'clay');
    };
    expect(await send(commitBody(recolor(SOFA, 0)))).toMatchObject({ status: 200, body: { revision: 2 } });
    expect(database.commits.map((body) => body.p_expected_revision)).toEqual([0, 1]);
    expect(database.furniture.map(({ variant }) => variant)).toEqual(['sage', 'clay']);
  });

  it('lets the first of two edits to one item win, and shows the loser how it is now', async () => {
    database.recolor(SOFA, 'clay');
    const answer = await send(commitBody(recolor(SOFA, 0)));
    expect(answer).toMatchObject({
      status: 409,
      body: { error: { code: 'LAYOUT_CONFLICT', details: { keys: [`u:${SOFA}`], snapshot: { revision: 1 } } } },
    });
    expect(database.commits).toEqual([]);
    expect(database.furniture[0]!.variant).toBe('clay');
  });

  it('judges a move by what stands there now, and says what is in the way', async () => {
    database.change((rows, layout_revision) =>
      rows.map((row) => (row.id === OTHER ? { ...row, tile_y: 28, layout_revision } : row)));
    expect(await send(commitBody(move(SOFA, 0, 26, 28)))).toMatchObject({
      status: 422, body: { error: { code: 'LAYOUT_REFUSED', details: { reason: 'occupied', keys: [`u:${SOFA}`] } } },
    });
    expect(database.commits).toEqual([]);
  });

  it('applies a repeated mutation once, whatever has happened since', async () => {
    const body = commitBody(recolor(SOFA, 0));
    await send(body);
    database.recolor(SOFA, 'clay');
    expect(await send(body)).toMatchObject({ status: 200, body: { committedRevision: 1, revision: 2 } });
    expect(database.commits).toHaveLength(1);
    expect(database.furniture[0]!.variant).toBe('clay');
  });

  it('counts removing something that is already gone as done', async () => {
    const answer = await send(commitBody({ kind: 'furniture.delete', id: testId(9), baseRevision: 0 }));
    expect(answer).toMatchObject({ status: 200, body: { committedRevision: null, revision: 0 } });
    expect(database.commits).toEqual([]);
  });

  describe('for the original objects of the map', () => {
    const set = (objectId: string, pos_x: number, pos_y: number, more: object = {}, baseRevision = 0) => ({
      kind: 'object.set', objectId, baseRevision,
      position: { level_id: 'ground', pos_x, pos_y, rotation: 0, host_key: null, ...more },
    });

    it('commits a move, a store and a return in the words of the database', async () => {
      database.furniture = [];
      const answer = await send(commitBody(
        set('sofa', 20, 24), { kind: 'object.store', objectId: 'armchair', baseRevision: 0 }));
      expect(answer).toMatchObject({ status: 200, body: { revision: 1 } });
      expect(database.commits[0]!.p_ops).toEqual([
        { op: 'object.set', object_id: 'sofa', level_id: 'ground', pos_x: 20, pos_y: 24, rotation: 0, host_key: null },
        { op: 'object.store', object_id: 'armchair' },
      ]);
      expect((await send(commitBody({ kind: 'object.default', objectId: 'sofa', baseRevision: 1 }))).status).toBe(200);
      expect(answer.body.objects).toHaveLength(2);
    });

    it('works out the floor of a small thing from its table', async () => {
      const table = placed({ id: SOFA, catalog_item_id: 'lp2_round_coffee_table', variant: null, level_id: 'ground' });
      database.furniture = [table];
      const answer = await send(commitBody(set('desk_lamp', 0, 0, { level_id: 'mezzanine', host_key: `u:${SOFA}` })));
      expect(answer.status).toBe(200);
      expect(database.objects).toMatchObject([{ object_id: 'desk_lamp', level_id: 'ground', host_key: `u:${SOFA}` }]);
    });

    it('refuses what the rules forbid, with the reason', async () => {
      for (const [op, reason] of [
        [set('sofa', 20, 24), 'occupied'], [set('sofa', 11, 18), 'stairs'], [set('desk_lamp', 30, 28), 'surface'],
        [set('main_staircase', 20, 28), 'unknown'],
      ] as const) {
        expect(await send(commitBody(op))).toMatchObject({
          status: 422, body: { error: { code: 'LAYOUT_REFUSED', details: { reason, keys: [`a:${op.objectId}`] } } },
        });
      }
      expect(database.commits).toEqual([]);
    });

    it('lets the first of two moves win', async () => {
      database.moveObject('sofa', 24, 28);
      expect(await send(commitBody(set('sofa', 30, 28)))).toMatchObject({
        status: 409, body: { error: { code: 'LAYOUT_CONFLICT', details: { keys: ['a:sofa'] } } },
      });
      expect(database.objects).toMatchObject([{ pos_x: 24 }]);
    });

    it('never touches what was deleted for good, and says so with the room as it is', async () => {
      database.deletedObjectIds = ['sofa'];
      for (const op of [set('sofa', 30, 28), { kind: 'object.store', objectId: 'sofa', baseRevision: 0 }]) {
        expect(await send(commitBody(op, recolor(SOFA, 0)))).toMatchObject({
          status: 410,
          body: { error: { code: 'LAYOUT_OBJECT_DELETED', details: { keys: ['a:sofa'], snapshot: { deletedObjectIds: ['sofa'] } } } },
        });
      }
      // Nothing of the edit is kept.
      expect(database.commits).toEqual([]);
      expect(database.furniture[0]!.variant).toBe('oat');
    });
  });

  it('gives up after three tries, in a way that can be repeated', async () => {
    database.before = (name) => {
      if (name === 'apply_world_layout_ops') database.recolor(OTHER, 'clay');
    };
    expect(await send(commitBody(recolor(SOFA, 0)))).toMatchObject({ status: 503, body: { error: { code: 'LAYOUT_BUSY' } } });
    expect(database.commits).toHaveLength(3);
  });

  it.each([
    ['AUTH_REQUIRED', 401, 'AUTH_REQUIRED'],
    ['FORBIDDEN', 403, 'SPACE_FORBIDDEN'],
    ['LAYOUT_NOT_AVAILABLE', 404, 'LAYOUT_NOT_AVAILABLE'],
    ['LAYOUT_CLIENT_OUTDATED', 409, 'LAYOUT_CLIENT_OUTDATED'],
    ['LAYOUT_OBJECT_DELETED', 410, 'LAYOUT_OBJECT_DELETED'],
    ['LAYOUT_LIMIT_REACHED', 422, 'LAYOUT_LIMIT_REACHED'],
    ['duplicate key value violates "secret_index"', 400, 'INVALID_LAYOUT_INPUT'],
  ])('translates %s', async (raised, status, code) => {
    database.before = (name) => {
      if (name === 'apply_world_layout_ops') throw new Error(raised);
    };
    const answer = await send(commitBody(recolor(SOFA, 0)));
    expect(answer).toMatchObject({ status, body: { error: { code } } });
    expect(JSON.stringify(answer.body)).not.toContain('secret_index');
    expect(database.revision).toBe(0);
  });

  it('knows a database without the migration from one that cannot be reached', async () => {
    const real = globalThis.fetch;
    const upstream = (response: () => Response) => vi.stubGlobal('fetch', async (url: string, init: RequestInit) =>
      String(url).includes('/rpc/') ? response() : real(url, init));
    upstream(() => Response.json({ code: 'PGRST202', message: 'no function' }, { status: 404 }));
    expect((await send({ action: 'snapshot', worldId: WORLD })).body.error.code).toBe('LAYOUT_NOT_MIGRATED');
    upstream(() => { throw new TypeError('fetch failed'); });
    expect(await send({ action: 'snapshot', worldId: WORLD }))
      .toMatchObject({ status: 503, body: { error: { code: 'LAYOUT_UNAVAILABLE' } } });
    upstream(() => Response.json({ world_id: WORLD, furniture: 'none' }));
    expect(await send({ action: 'snapshot', worldId: WORLD }))
      .toMatchObject({ status: 502, body: { error: { code: 'LAYOUT_BAD_RESPONSE' } } });
  });
});
