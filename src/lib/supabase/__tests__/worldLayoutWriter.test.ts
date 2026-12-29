import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  layoutRequest, ME, mockLayoutBackend, placed, SERVICE_KEY, testId, UPSTREAM, WORLD, type FakeDatabase,
} from '@/features/build/__tests__/layoutBackend';

vi.mock('server-only', () => ({}));

const CHAIR = testId(1);
const SIBLING = testId(77);
let database: FakeDatabase;
let mutation = 300;

beforeEach(() => {
  ({ database } = mockLayoutBackend());
  database.furniture = [placed({ id: CHAIR, catalog_item_id: 'lp2_rattan_stool', level_id: 'ground', tile_x: 22, tile_y: 22 })];
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const ids = () => ({ worldId: WORLD, mutationId: testId(mutation++), baseVersion: 1 });
const commit = (...ops: object[]) => ({ action: 'commit', ...ids(), ops });
const reset = () => ({ action: 'reset', ...ids() });
const store = (objectId: string, baseRevision = 0) => ({ kind: 'object.store', objectId, baseRevision });
const lower = (key: string) => ({ kind: 'platform.set', key, value: 'ground', baseRevision: 0 });
const deletion = (objectId: string) => ({ ...ids(), objectId, expectedObjectRevision: 0, expectedChildKeys: [] });

async function send(body: object, method: 'POST' | 'DELETE' = 'POST') {
  const response = await layoutRequest(body, undefined, undefined, method);
  return { status: response.status, body: await response.json(), headers: response.headers };
}

interface Rpc { name: string; key: string; bearer: string; body: Record<string, unknown> }
/** Every call to a function from here on. `answer` may stand in for the database. */
function watch(answer: (rpc: Rpc, forward: () => Promise<Response>) => Promise<Response> | Response = (_, forward) => forward()) {
  const rpcs: Rpc[] = [];
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const name = /\/rpc\/(\w+)$/.exec(String(url))?.[1];
    if (!name) return real(url, init);
    const headers = init.headers as Record<string, string>;
    const rpc = { name, key: headers.apikey!, bearer: headers.Authorization!, body: JSON.parse(init.body as string) };
    rpcs.push(rpc);
    return answer(rpc, () => real(url, init));
  });
  return rpcs;
}

describe('the writer of 026_layout_structure.sql', () => {
  it('names the player that Supabase Auth has confirmed, and takes no other from a request', async () => {
    const rpcs = watch();
    expect((await send(commit(store('sofa')))).status).toBe(200);
    expect((await send(deletion('column_0'), 'DELETE')).status).toBe(200);
    expect((await send(reset())).status).toBe(200);
    const writes = rpcs.filter(({ name }) => name === 'write_world_layout');
    expect(writes).toHaveLength(6);
    expect(new Set(writes.map(({ body }) => body.p_actor))).toEqual(new Set([ME]));
    expect(writes.map(({ body }) => body.p_approved === null)).toEqual([true, false, true, false, true, false]);

    for (const extra of [{ actor: testId(9) }, { userId: testId(9) }, { p_actor: testId(9) }]) {
      expect((await send({ ...commit(store('armchair')), ...extra })).status).toBe(400);
    }
  });

  it('uses the service key for nothing else, and never lets it out', async () => {
    const rpcs = watch();
    const answers = [
      await send({ action: 'snapshot', worldId: WORLD }), await send(commit(store('sofa'))), await send(deletion('sofa'), 'DELETE'),
    ];
    for (const { name, key, bearer } of rpcs) {
      const isWriter = name === 'write_world_layout';
      expect(key === SERVICE_KEY, name).toBe(isWriter);
      expect(bearer === `Bearer ${SERVICE_KEY}`, name).toBe(isWriter);
    }
    expect(JSON.stringify(answers.map(({ body, headers }) => [body, [...headers]]))).not.toContain(SERVICE_KEY);
  });

  it('looks again if something changes between the preview and the write', async () => {
    let once = true;
    database.beforeSave = () => {
      if (once) database.recolor(CHAIR, 'clay');
      once = false;
    };
    expect(await send(commit(store('sofa')))).toMatchObject({ status: 200, body: { revision: 2 } });
    expect(database.furniture[0]!.variant).toBe('clay');

    once = true;
    expect((await send(deletion('armchair'), 'DELETE')).status).toBe(200);
    once = true;
    expect((await send(reset())).status).toBe(200);
    expect(database.deletedObjectIds).toEqual(['armchair']);
  });

  it('saves nothing if the room that would come out of it does not hold together', async () => {
    const rpcs = watch(async ({ name, body }, forward) => {
      if (name !== 'write_world_layout' || body.p_approved !== null) return forward();
      const [room] = await (await forward()).json();
      return Response.json([{ ...room, platforms: { 'p:7:25': { value: 'ground', revision: 1 } } }]);
    });
    expect(await send(commit(store('column_0')))).toMatchObject({
      status: 422, body: { error: { code: 'LAYOUT_REFUSED', details: { keys: ['a:column_0'], reason: 'occupied', snapshot: { revision: 0 } } } },
    });
    expect((await send(deletion('column_0'), 'DELETE')).status).toBe(422);
    expect((await send(reset())).status).toBe(422);
    expect(rpcs.filter(({ body }) => body.p_approved)).toEqual([]);
    expect(database.revision).toBe(0);
  });

  it('does not let another room that was out of order before hold up a deletion', async () => {
    const broken = { ...database.snapshot(null), world_id: SIBLING, platforms: { 'p:7:25': { value: 'ground', revision: 1 } } };
    let sibling: object = broken;
    watch(async ({ name, body }, forward) => {
      if (name === 'get_world_layout' && body.p_world_id === SIBLING) return Response.json(sibling);
      const answer = await forward();
      if (name !== 'write_world_layout' || !answer.ok || body.p_approved) return answer;
      return Response.json([...await answer.json(), broken]);
    });
    // The fake database knows a single world, so take the second one out of the approval again.
    const both = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      const body = init.body ? JSON.parse(init.body as string) : {};
      return both(url, body.p_approved ? { ...init, body: JSON.stringify({ ...body, p_approved: body.p_approved.slice(0, 1) }) } : init);
    });
    expect((await send(deletion('column_0'), 'DELETE')).status).toBe(200);
    sibling = { ...broken, platforms: {} };
    expect((await send(deletion('column_1'), 'DELETE')).status).toBe(422);
    expect(database.deletedObjectIds).toEqual(['column_0']);
  });
});

describe('a stored layout that does not hold together', () => {
  const stairs = {
    object_id: 'main_staircase', state: 'placed', revision: 1, level_id: 'ground', pos_x: 16, pos_y: 6, rotation: 1, host_key: null,
  } as const;
  const read = () => send({ action: 'snapshot', worldId: WORLD });

  it.each(['bar_frame', 'railing_south_0', 'mantel_clock'])('opens with %s back in its place, and takes the next edit', async (object_id) => {
    database.deleteObject('column_0');
    const clock = object_id === 'mantel_clock';
    if (clock) database.platforms = { 'p:8:22': { value: 'ground', revision: 1 } };
    database.objects = [{
      object_id, state: 'placed', revision: 1, level_id: clock ? 'lounge' : 'ground',
      pos_x: clock ? 8 : 20, pos_y: 22, rotation: 0, host_key: null,
    }];
    expect(await read()).toMatchObject({
      status: 200, body: { deletedObjectIds: ['column_0'], objects: [{ object_id, state: 'default' }] },
    });
    expect(database.objects[0]!.state).toBe('placed');
    expect((await send(commit(store('sofa')))).status).toBe(200);
    // The repair is saved in the same revision.
    expect(database.revision).toBe(2);
    expect(database.objects).toEqual([
      { object_id, state: 'default', revision: 2 }, { object_id: 'sofa', state: 'stored', revision: 2 },
    ]);
    expect(database.deletedObjectIds).toEqual(['column_0']);
    expect(database.furniture[0]!.stored).toBe(false);
  });

  it('sends a repair apart from the edit, which has to be the only one for paint', async () => {
    database.objects = [stairs];
    const rpcs = watch();
    expect((await send(commit({ kind: 'surface.set', key: 'f:ground:20:22', value: 'oak', baseRevision: 0 }))).status).toBe(200);
    expect((rpcs.at(-1)!.body.p_request as { p_ops: unknown }).p_ops).toEqual([
      { op: 'geometry.recover', changes: [{ op: 'object.default', object_id: 'main_staircase' }] },
      { op: 'surfaces.set', changes: { 'f:ground:20:22': 'oak' } },
    ]);
  });

  it('can still be deleted from, and be reset', async () => {
    database.objects = [stairs];
    expect(await send(deletion('column_0'), 'DELETE')).toMatchObject({
      status: 200, body: { deletedObjectIds: ['column_0'], objects: [{ object_id: 'main_staircase', state: 'default' }] },
    });
    expect((await send(reset())).status).toBe(200);
    expect(database.deletedObjectIds).toEqual(['column_0']);
  });
});

describe('a database without 026_layout_structure.sql', () => {
  beforeEach(() => { database.hasWriter = false; });

  it.each([['with', SERVICE_KEY], ['without', '']])('is written to as the player, %s a service key', async (_, key) => {
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', key);
    const rpcs = watch();
    expect((await send(commit(store('sofa')))).status).toBe(200);
    expect((await send(deletion('column_0'), 'DELETE')).status).toBe(200);
    expect((await send(reset())).status).toBe(200);
    const direct = rpcs.filter(({ name }) => name !== 'write_world_layout');
    expect(direct.map(({ name }) => name)).toEqual([
      'get_world_layout', 'apply_world_layout_ops', 'delete_layout_object_permanently', 'reset_world_layout',
    ]);
    expect(direct.every((rpc) => rpc.key === 'publishable-test-key' && !JSON.stringify(rpc).includes(SERVICE_KEY))).toBe(true);
    expect(rpcs).toHaveLength(key ? 7 : 4);
  });

  it('says so when the platform is reshaped, and saves nothing', async () => {
    expect(await send(commit(lower('p:8:22')))).toMatchObject({ status: 503, body: { error: { code: 'LAYOUT_NOT_MIGRATED' } } });
    expect(database.revision).toBe(0);
  });

  it('gets a repair in words that it knows, unless there is no room for it', async () => {
    const bad = { object_id: 'bar_frame', state: 'placed', revision: 1, level_id: 'ground', pos_x: 20, pos_y: 22, rotation: 0, host_key: null } as const;
    database.objects = [bad];
    expect((await send(commit(store('sofa')))).status).toBe(200);
    expect(database.commits.at(-1)!.p_ops).toEqual([
      { op: 'object.default', object_id: 'bar_frame' }, { op: 'object.store', object_id: 'sofa' },
    ]);
    database.objects = [bad];
    expect(await send(commit({ kind: 'surface.set', key: 'f:ground:20:22', value: 'oak', baseRevision: 0 })))
      .toMatchObject({ status: 200, body: { objects: [{ object_id: 'bar_frame', state: 'default' }] } });
    expect(database.commits.at(-1)!.p_ops).toEqual([{ op: 'surfaces.set', changes: { 'f:ground:20:22': 'oak' } }]);
  });
});

describe('a server that is not allowed to write', () => {
  /** `SUPABASE_NOT_CONFIGURED` would make the browser go on without a server, and lose every edit. */
  const refused = { status: 503, body: { error: { code: 'LAYOUT_NOT_MIGRATED' } } };

  it('says so without a service key, and still shows the room', async () => {
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    for (const body of [commit(store('sofa')), reset()]) expect(await send(body)).toMatchObject(refused);
    expect(await send(deletion('sofa'), 'DELETE')).toMatchObject(refused);
    expect((await send({ action: 'snapshot', worldId: WORLD })).status).toBe(200);
    expect(database.revision).toBe(0);
  });

  it.each([
    [401, { code: 'PGRST301', message: 'JWSError' }], [401, { message: 'Invalid API key' }],
    [403, { code: '42501', message: 'permission denied for function write_world_layout' }],
  ])('does not blame the player for a bad service key (%i %o)', async (status, error) => {
    const rpcs = watch(({ name }, forward) => (name === 'write_world_layout' ? Response.json(error, { status }) : forward()));
    const refreshes = vi.fn();
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      if (String(url).startsWith(`${UPSTREAM}/auth/v1/token`)) refreshes();
      return real(url, init);
    });
    const answer = await send(commit(store('sofa')));
    expect(answer).toMatchObject(refused);
    expect(answer.headers.get('set-cookie')).toBeNull();
    expect(refreshes).not.toHaveBeenCalled();
    // And there is no way around it either.
    expect(rpcs.map(({ name }) => name)).toEqual(['get_world_layout', 'write_world_layout']);
  });
});
