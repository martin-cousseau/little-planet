import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { layoutRequest, mockLayoutBackend, placed, testId, UPSTREAM, WORLD, type FakeDatabase } from './layoutBackend';

vi.mock('server-only', () => ({}));

describe('POST /api/world-layout action: reset', () => {
  let database: FakeDatabase;
  let mut = 500;
  const resetBody = (extra: object = {}) => ({
    action: 'reset', worldId: WORLD, mutationId: testId(mut++), baseVersion: 1, ...extra,
  });
  async function send(body: unknown, headers?: HeadersInit, cookies?: { 'lp-access': string }) {
    const response = await layoutRequest(body, headers, cookies, 'POST');
    return { status: response.status, body: await response.json(), headers: response.headers };
  }

  beforeEach(() => {
    ({ database } = mockLayoutBackend());
    database.furniture = [placed({ id: testId(1), tile_x: 20, tile_y: 24 })];
    database.moveObject('sofa', 24, 26);
    database.deleteObject('floor_lamp');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('resets as the space owner with the player JWT (never service key), preserving tombstones', async () => {
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-test-key');
    const spy = vi.spyOn(globalThis, 'fetch');
    const body = resetBody();
    const answer = await send(body);
    expect(answer).toMatchObject({
      status: 200,
      body: {
        worldId: WORLD,
        resetRevision: answer.body.revision,
        deletedObjectIds: ['floor_lamp'],
        committedRevision: answer.body.revision,
      },
    });
    expect(answer.body.objects).toContainEqual({ object_id: 'sofa', state: 'default', revision: answer.body.revision });
    expect(answer.body.furniture).toMatchObject([{ id: testId(1), stored: true, host_key: null }]);
    expect(answer.headers.get('cache-control')).toBe('private, no-store');
    const [url, init] = spy.mock.calls.at(-1)!;
    expect(url).toBe(`${UPSTREAM}/rest/v1/rpc/reset_world_layout`);
    expect(init!.headers).toMatchObject({ apikey: 'publishable-test-key', Authorization: expect.stringMatching(/^Bearer h\./) });
    expect(JSON.stringify(spy.mock.calls)).not.toContain('service-test-key');

    // Idempotent retry with same mutationId returns same committedRevision without bumping revision.
    const retry = await send(body);
    expect(retry.status).toBe(200);
    expect(retry.body.revision).toBe(answer.body.revision);
    expect(retry.body.committedRevision).toBe(answer.body.committedRevision);
  });

  it('refuses non-owner members with 403 LAYOUT_OWNER_REQUIRED', async () => {
    database.isOwner = false;
    const beforeRev = database.revision;
    const answer = await send(resetBody());
    expect(answer).toMatchObject({ status: 403, body: { error: { code: 'LAYOUT_OWNER_REQUIRED' } } });
    expect(database.revision).toBe(beforeRev);
    expect(database.objects).toHaveLength(1);
    expect(database.furniture[0]!.stored).toBe(false);
  });

  it('validates auth, origin, input, configuration, and migration status', async () => {
    expect((await send(resetBody(), { origin: 'https://evil.example' })).status).toBe(403);
    expect(await send(resetBody(), {}, { 'lp-access': '' }))
      .toMatchObject({ status: 401, body: { error: { code: 'AUTH_REQUIRED' } } });
    expect(await send({ action: 'reset', worldId: WORLD }))
      .toMatchObject({ status: 400, body: { error: { code: 'INVALID_LAYOUT_INPUT' } } });
    expect(await send(resetBody({ baseVersion: 9 })))
      .toMatchObject({ status: 409, body: { error: { code: 'LAYOUT_CLIENT_OUTDATED' } } });

    // Unconfigured Supabase -> 503.
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    expect(await send(resetBody()))
      .toMatchObject({ status: 503, body: { error: { code: 'SUPABASE_NOT_CONFIGURED' } } });
  });

  it('distinguishes missing migration 42501 permission denied (503) from non-owner (403)', async () => {
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) =>
      String(url).includes('/rpc/reset_world_layout')
        ? Response.json({ code: '42501', message: 'permission denied for function reset_world_layout' }, { status: 403 })
        : real(url, init));
    expect(await send(resetBody())).toMatchObject({ status: 503, body: { error: { code: 'LAYOUT_NOT_MIGRATED' } } });
  });

  it('rejects a partner edit based on revision zero if reset wins the apply race', async () => {
    const reset = testId(mut++);
    database.before = (rpc) => {
      if (rpc === 'apply_world_layout_ops') {
        database.before = () => undefined;
        database.call('reset_world_layout', { p_mutation_id: reset });
      }
    };
    const result = await send({
      action: 'commit', worldId: WORLD, mutationId: testId(mut++), baseVersion: 1,
      ops: [{ kind: 'object.store', objectId: 'armchair', baseRevision: 0 }],
    });
    expect(result).toMatchObject({ status: 409, body: { error: { code: 'LAYOUT_CONFLICT' } } });
    expect(database.objects.find((row) => row.object_id === 'armchair')).toMatchObject({ state: 'default' });
  });
});
