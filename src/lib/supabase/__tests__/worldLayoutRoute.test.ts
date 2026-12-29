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

async function send(
  body: unknown, headers?: HeadersInit, cookies?: { 'lp-access': string }, method?: 'POST' | 'DELETE',
) {
  const response = await layoutRequest(body, headers, cookies, method);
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

describe('DELETE /api/world-layout', () => {
  const DESK = ['a:desk_lamp', 'a:desk_papers'];
  const deletion = (objectId: string, expectedChildKeys: string[] = [], expectedObjectRevision = 0) => ({
    worldId: WORLD, mutationId: testId(mutation++), baseVersion: 1, objectId, expectedObjectRevision, expectedChildKeys,
  });
  const erase = (body: unknown, headers?: HeadersInit, cookies?: { 'lp-access': string }) =>
    send(body, headers, cookies, 'DELETE');
  /** Answers in the place of PostgREST. */
  const upstream = (response: () => Response) => {
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) =>
      (/\/rpc\/(write|delete)_/.test(String(url)) ? response() : real(url, init)));
  };

  it('turns down anything that is not exactly one confirmed deletion, before it asks Supabase', async () => {
    const body = deletion('sofa');
    expect((await erase(body, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await erase(body, { origin: 'https://evil.example' })).status).toBe(403);
    const { expectedChildKeys, expectedObjectRevision, mutationId, ...rest } = body;
    for (const bad of [
      '{', {}, rest, { ...rest, mutationId }, { ...rest, mutationId, expectedChildKeys }, { ...rest, mutationId, expectedObjectRevision },
      { ...body, objectId: 'a:sofa' }, { ...body, objectId: ['sofa', 'armchair'] }, { ...body, expectedChildKeys: ['sofa'] },
      { ...body, expectedChildKeys: [null] }, { ...body, expectedObjectRevision: -1 }, { ...body, force: true },
      { ...body, spaceId: WORLD },
    ]) {
      expect(await erase(bad)).toMatchObject({ status: 400, body: { error: { code: 'INVALID_LAYOUT_INPUT' } } });
    }
    expect(database.calls).toEqual([]);
  });

  it('cannot be reached through a commit', async () => {
    for (const bad of [
      { ...commitBody(), ops: [{ kind: 'object.delete', objectId: 'sofa', baseRevision: 0 }] }, { action: 'delete', ...deletion('sofa') },
      deletion('sofa'),
    ]) expect((await send(bad)).status).toBe(400);
    expect(database.calls).toEqual([]);
  });

  it('needs a player who is signed in, and says when there is no Supabase', async () => {
    expect(await erase(deletion('sofa'), {}, { 'lp-access': '' }))
      .toMatchObject({ status: 401, body: { error: { code: 'AUTH_REQUIRED' } } });
    expect(database.calls).toEqual([]);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    expect(await erase(deletion('sofa'))).toMatchObject({ status: 503, body: { error: { code: 'SUPABASE_NOT_CONFIGURED' } } });
  });

  it('deletes through the validated writer and answers with the room as it is now', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const body = deletion('study_desk', DESK);
    const answer = await erase(body);
    expect(answer).toMatchObject({ status: 200, body: { revision: 1, committedRevision: 1, deletedObjectIds: ['study_desk'] } });
    expect(answer.headers.get('cache-control')).toBe('private, no-store');
    expect(answer.body.objects).toEqual(
      ['desk_lamp', 'desk_papers'].map((object_id) => ({ object_id, revision: 1, state: 'stored' })));
    const [url, init] = spy.mock.calls.at(-1)!;
    expect(url).toBe(`${UPSTREAM}/rest/v1/rpc/write_world_layout`);
    expect(init!.headers).toMatchObject({ apikey: 'service-test-key', Authorization: 'Bearer service-test-key' });
    expect(JSON.parse(init!.body as string).p_approved).toHaveLength(1);
    expect(JSON.stringify(answer.body)).not.toContain('service-test-key');
    expect(database.deletions).toEqual([{
      p_world_id: WORLD, p_object_id: 'study_desk', p_expected_object_revision: 0, p_expected_child_keys: DESK,
      p_mutation_id: body.mutationId,
    }]);
  });

  it('succeeds again for a retry, and for a partner who has deleted the same thing', async () => {
    const body = deletion('sofa');
    await erase(body);
    expect(await erase(body)).toMatchObject({ status: 200, body: { revision: 1, committedRevision: 1 } });
    expect(await erase(deletion('sofa', [], 7)))
      .toMatchObject({ status: 200, body: { revision: 1, committedRevision: null, deletedObjectIds: ['sofa'] } });
  });

  it('asks again if the object has been moved, or something was put on it, and shows how it is now', async () => {
    database.moveObject('study_desk', 20, 27);
    expect(await erase(deletion('study_desk', DESK))).toMatchObject({
      status: 409, body: { error: { code: 'LAYOUT_CONFLICT', details: { keys: ['a:study_desk'], snapshot: { revision: 1 } } } },
    });
    database.change((rows) => rows.map((row) => (row.id === SOFA ? { ...row, host_key: 'a:study_desk', host_x: 0, host_y: 0 } : row)));
    expect(await erase(deletion('study_desk', ['a:desk_lamp', 'a:mantel_clock'], 1))).toMatchObject({
      status: 409, body: { error: { details: { keys: ['a:desk_papers', `u:${SOFA}`, 'a:mantel_clock'] } } },
    });
    expect(database.deletedObjectIds).toEqual([]);
    expect(database.deletions).toHaveLength(2);
    expect((await erase(deletion('study_desk', [...DESK, `u:${SOFA}`], 1))).status).toBe(200);
    expect(database.furniture[0]).toMatchObject({ id: SOFA, stored: true, host_key: null });
  });

  it('counts it as done if the partner was faster by a moment', async () => {
    database.before = (name) => {
      if (name !== 'delete_layout_object_permanently') return;
      database.deleteObject('sofa');
      throw new Error('LAYOUT_CONFLICT');
    };
    expect(await erase(deletion('sofa'))).toMatchObject({ status: 200, body: { deletedObjectIds: ['sofa'] } });
  });

  it('tries again while an old tab is writing, with the same request, and gives up after three times', async () => {
    let busy = 2;
    database.before = (name) => {
      if (name === 'delete_layout_object_permanently' && busy-- > 0) throw new Error('LAYOUT_REVISION_CHANGED');
    };
    expect((await erase(deletion('sofa'))).status).toBe(200);
    expect(database.deletions).toHaveLength(3);
    expect(new Set(database.deletions.map((body) => JSON.stringify(body))).size).toBe(1);
    busy = Infinity;
    expect(await erase(deletion('armchair'))).toMatchObject({ status: 503, body: { error: { code: 'LAYOUT_BUSY' } } });
    expect(database.deletedObjectIds).toEqual(['sofa']);
  });

  it('leaves the building alone, and does not know what is not there', async () => {
    for (const id of ['entrance_arch', 'shell_walls', 'loft_fascia', 'floor_edges', 'main_staircase', 'lounge_steps', 'lounge_platform']) {
      expect(await erase(deletion(id))).toMatchObject({ status: 403, body: { error: { code: 'LAYOUT_OBJECT_LOCKED' } } });
    }
    expect(await erase(deletion('spaceship'))).toMatchObject({ status: 422, body: { error: { code: 'LAYOUT_OBJECT_UNKNOWN' } } });
    expect(database.revision).toBe(0);
  });

  it('does not delete from a map that this player does not see', async () => {
    expect(await erase({ ...deletion('sofa'), baseVersion: 2 })).toMatchObject({ status: 409, body: { error: { code: 'LAYOUT_CLIENT_OUTDATED' } } });
    expect(database.calls).toEqual([]);
  });

  it.each([
    ['AUTH_REQUIRED', 401, 'AUTH_REQUIRED'],
    ['FORBIDDEN', 403, 'SPACE_FORBIDDEN'],
    ['LAYOUT_NOT_AVAILABLE', 404, 'LAYOUT_NOT_AVAILABLE'],
    ['LAYOUT_MUTATION_REUSED', 409, 'LAYOUT_MUTATION_REUSED'],
    ['relation "secret_table" is broken', 400, 'INVALID_LAYOUT_INPUT'],
  ])('translates %s', async (raised, status, code) => {
    database.before = () => { throw new Error(raised); };
    const answer = await erase(deletion('sofa'));
    expect(answer).toMatchObject({ status, body: { error: { code } } });
    expect(JSON.stringify(answer.body)).not.toContain('secret_table');
    expect(database.calls).toHaveLength(1);
  });

  it.each([
    ['the function is missing', { code: 'PGRST202', message: 'no function' }, 404],
    ['it is not granted yet', { code: '42501', message: 'permission denied for function delete_layout_object_permanently' }, 403],
  ])('says that it is not set up if %s', async (_, error, status) => {
    upstream(() => Response.json(error, { status }));
    const answer = await erase(deletion('sofa'));
    expect(answer).toMatchObject({ status: 503, body: { error: { code: 'LAYOUT_NOT_MIGRATED' } } });
    expect(JSON.stringify(answer.body)).not.toContain('permission denied');
  });

  it('never calls it a success unless the object is gone', async () => {
    upstream(() => Response.json(database.snapshot(null)));
    expect(await erase(deletion('sofa'))).toMatchObject({ status: 502, body: { error: { code: 'LAYOUT_BAD_RESPONSE' } } });
    upstream(() => { throw new TypeError('fetch failed'); });
    expect(await erase(deletion('sofa'))).toMatchObject({ status: 503, body: { error: { code: 'LAYOUT_UNAVAILABLE' } } });
  });
});

describe('restore flag (LIT-169)', () => {
  it('never lets restore reach database operations while keeping null level_id and computing elevation', async () => {
    // Restore via furniture.update back into a wall with omitted level_id (null).
    const update = await send(commitBody({
      kind: 'furniture.update', id: SOFA, baseRevision: 0,
      patch: { tile_x: 20, tile_y: 0, rotation: 0 }, restore: true,
    }));
    expect(update).toMatchObject({ status: 200, body: { revision: 1 } });
    expect(database.commits[0]!.p_ops).toEqual([{
      op: 'furniture.update', id: SOFA, tile_x: 20, tile_y: 0, rotation: 0, elevation: 0,
      level_id: null, host_key: null, host_x: null, host_y: null,
    }]);
    expect(JSON.stringify(database.commits)).not.toContain('restore');

    // Restore via furniture.insert into a wall.
    const third = testId(3);
    const inserted = await send(commitBody({
      kind: 'furniture.insert',
      item: { id: third, catalog_item_id: 'lp2_rattan_stool', variant: 'oat', tile_x: 0, tile_y: 0, rotation: 0 },
      restore: true,
    }));
    expect(inserted.status).toBe(200);
    expect(database.furniture.find(({ id }) => id === third)).toMatchObject({ tile_x: 0, tile_y: 0, level_id: null, elevation: 0 });
    expect(JSON.stringify(database.commits)).not.toContain('restore');

    // Restore via object.set for a tall map object below the loft (headroom tolerated).
    const obj = await send(commitBody({
      kind: 'object.set', objectId: 'bookshelf_left', baseRevision: 0,
      position: { level_id: 'ground', pos_x: 5, pos_y: 5, rotation: 0, host_key: null },
      restore: true,
    }));
    expect(obj.status).toBe(200);
    expect(JSON.stringify(database.commits)).not.toContain('restore');
  });

  it('still refuses occupied spots, missing floor tiles, incomplete positions and normal moves into a wall', async () => {
    // Occupied by OTHER at (26, 24)
    expect(await send(commitBody({
      kind: 'furniture.update', id: SOFA, baseRevision: 0,
      patch: { tile_x: 26, tile_y: 24, rotation: 0, level_id: 'ground' }, restore: true,
    }))).toMatchObject({
      status: 422, body: { error: { code: 'LAYOUT_REFUSED', details: { reason: 'occupied', keys: [`u:${SOFA}`] } } },
    });

    // Map object restore onto occupied furniture is still refused.
    expect(await send(commitBody({
      kind: 'object.set', objectId: 'bookshelf_left', baseRevision: 0,
      position: { level_id: 'ground', pos_x: 20, pos_y: 24, rotation: 0, host_key: null },
      restore: true,
    }))).toMatchObject({
      status: 422, body: { error: { code: 'LAYOUT_REFUSED', details: { reason: 'occupied', keys: ['a:bookshelf_left'] } } },
    });

    // Missing floor tile completely outside the room grid.
    expect(await send(commitBody({
      kind: 'furniture.update', id: SOFA, baseRevision: 0,
      patch: { tile_x: 50, tile_y: 50, rotation: 0, level_id: 'ground' }, restore: true,
    }))).toMatchObject({
      status: 422, body: { error: { code: 'LAYOUT_REFUSED', details: { reason: 'outside', keys: [`u:${SOFA}`] } } },
    });

    // Unknown level_id refused.
    expect(await send(commitBody({
      kind: 'furniture.update', id: SOFA, baseRevision: 0,
      patch: { tile_x: 20, tile_y: 0, rotation: 0, level_id: 'attic' }, restore: true,
    }))).toMatchObject({
      status: 422, body: { error: { code: 'LAYOUT_REFUSED', details: { reason: 'outside', keys: [`u:${SOFA}`] } } },
    });

    // Incomplete positions on furniture.update with restore are refused.
    for (const patch of [
      { tile_x: 20, tile_y: 0 },
      { tile_x: 20, rotation: 0 },
      { tile_y: 0, rotation: 0 },
      { stored: true },
    ]) {
      expect(await send(commitBody({
        kind: 'furniture.update', id: SOFA, baseRevision: 0, patch, restore: true,
      }))).toMatchObject({
        status: 422, body: { error: { code: 'LAYOUT_REFUSED', details: { reason: 'unknown', keys: [`u:${SOFA}`] } } },
      });
    }

    // Normal move into a wall without restore is still refused.
    expect(await send(commitBody(move(SOFA, 0, 20, 0)))).toMatchObject({
      status: 422, body: { error: { code: 'LAYOUT_REFUSED', details: { reason: 'blocked', keys: [`u:${SOFA}`] } } },
    });

    // Schema rejects restore: false or restore on ops that do not support it.
    expect(await send(commitBody({
      kind: 'furniture.update', id: SOFA, baseRevision: 0,
      patch: { tile_x: 20, tile_y: 0, rotation: 0 }, restore: false,
    }))).toMatchObject({ status: 400, body: { error: { code: 'INVALID_LAYOUT_INPUT' } } });
    expect(await send(commitBody({ kind: 'furniture.delete', id: SOFA, baseRevision: 0, restore: true })))
      .toMatchObject({ status: 400, body: { error: { code: 'INVALID_LAYOUT_INPUT' } } });

    expect(database.commits).toEqual([]);
  });

  it('cannot bypass stairs rules, platform rules or revive a deleted object', async () => {
    // Stairs rules unchanged.
    expect(await send(commitBody({
      kind: 'object.set', objectId: 'main_staircase', baseRevision: 0,
      position: { level_id: 'ground', pos_x: 20, pos_y: 28, rotation: 0, host_key: null },
      restore: true,
    }))).toMatchObject({
      status: 422, body: { error: { code: 'LAYOUT_REFUSED', details: { keys: ['a:main_staircase'] } } },
    });

    // Platform rules unchanged: cannot lower a lounge cell under placed furniture.
    database.furniture = [placed({ id: SOFA, tile_x: 10, tile_y: 30, elevation: 0.69, level_id: 'lounge' })];
    expect(await send(commitBody(
      { kind: 'platform.set', key: 'p:10:30', value: 'ground', baseRevision: 0 },
      { kind: 'furniture.update', id: SOFA, baseRevision: 0, patch: { tile_x: 10, tile_y: 30, rotation: 0, level_id: 'lounge' }, restore: true },
    ))).toMatchObject({
      status: 422, body: { error: { code: 'LAYOUT_REFUSED', details: { reason: 'occupied', keys: ['p:10:30'] } } },
    });

    // Deleted objects cannot be revived.
    database.deletedObjectIds = ['bookshelf_left'];
    expect(await send(commitBody({
      kind: 'object.set', objectId: 'bookshelf_left', baseRevision: 0,
      position: { level_id: 'ground', pos_x: 12, pos_y: 13, rotation: 0, host_key: null },
      restore: true,
    }))).toMatchObject({
      status: 410, body: { error: { code: 'LAYOUT_OBJECT_DELETED', details: { keys: ['a:bookshelf_left'] } } },
    });

    expect(database.commits).toEqual([]);
  });
});
