import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SYNTHETIC_ALT_SPACE_ID,
  SYNTHETIC_JOURNEY_REF,
  SYNTHETIC_OTHER_USER_ID,
  SYNTHETIC_SPACE_ID,
  SYNTHETIC_TIME_ZONE,
  SYNTHETIC_TRIP_ID,
  SYNTHETIC_TRIP_ID_2,
  SYNTHETIC_USER_ID,
  makeTravelScope,
  makeTravelTrip,
  makeTravelTripInput,
  makeTravelTripSummary,
} from '@/features/travel/__tests__/fixtures';
import { POST } from '../../../../app/api/travel/route';
import { TRAVEL_DETAIL_COLUMNS, TRAVEL_SUMMARY_COLUMNS } from '../travelServer';

vi.mock('server-only', () => ({}));

const site = 'https://planet.example.com';
const upstream = 'https://project.example.test';
const network = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

function makeJwt(userId: string, secondsLeft = 3600): string {
  const claims = { sub: userId, exp: Math.floor(Date.now() / 1000) + secondsLeft };
  return `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
}

function post(
  body: unknown,
  cookies: Record<string, string> = {},
  headers: HeadersInit = {},
) {
  const request = new NextRequest(`${site}/api/travel`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: site,
      host: 'planet.example.com',
      ...headers,
    },
    body: JSON.stringify(body),
  });
  for (const [name, value] of Object.entries(cookies)) request.cookies.set(name, value);
  return POST(request);
}

function answer(...values: { status?: number; body: unknown }[]) {
  for (const { status = 200, body } of values) {
    network.mockResolvedValueOnce(Response.json(body, { status }));
  }
}

function sent(index: number) {
  const [url, init] = network.mock.calls[index]!;
  return {
    url: decodeURIComponent(url),
    method: init.method,
    headers: init.headers as Record<string, string>,
    body: init.body ? JSON.parse(init.body as string) : undefined,
  };
}

function answerVerifiedScope(
  userId = SYNTHETIC_USER_ID,
  spaceId = SYNTHETIC_SPACE_ID,
  memberships: string[] = [spaceId],
  wardrobeSpaceId: string | null = spaceId,
) {
  answer(
    { body: { id: userId } },
    { body: memberships.map((id) => ({ space_id: id })) },
    { body: wardrobeSpaceId ? [{ space_id: wardrobeSpaceId }] : [] },
  );
}

beforeEach(() => {
  vi.stubGlobal('fetch', network);
  for (const name of [
    'SUPABASE_URL',
    'SUPABASE_ANON_KEY',
    'NEXT_PUBLIC_SUPABASE_ANON_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
  ]) {
    vi.stubEnv(name, '');
  }
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', upstream);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'publishable-test-key');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  network.mockReset();
});

describe('POST /api/travel — security, projections, compare-and-swap & cookies', () => {
  it('rejects non-JSON and cross-origin requests with private, no-store before touching Supabase', async () => {
    const cookies = { 'lp-access': makeJwt(SYNTHETIC_USER_ID) };
    const body = { action: 'scope' };

    const nonJson = await post(body, cookies, { 'content-type': 'text/plain' });
    expect(nonJson.status).toBe(415);
    expect(nonJson.headers.get('cache-control')).toBe('private, no-store');

    const crossOrigin = await post(body, cookies, { origin: 'https://evil.example' });
    expect(crossOrigin.status).toBe(403);
    expect(crossOrigin.headers.get('cache-control')).toBe('private, no-store');

    const crossSite = await post(body, cookies, { 'sec-fetch-site': 'cross-site' });
    expect(crossSite.status).toBe(403);
    expect(crossSite.headers.get('cache-control')).toBe('private, no-store');

    expect(network).not.toHaveBeenCalled();
  });

  it('rejects invalid actions, unknown keys, and user-supplied provenance fields before touching Supabase', async () => {
    const scope = makeTravelScope();
    const cookies = { 'lp-access': makeJwt(SYNTHETIC_USER_ID) };
    const baseInput = makeTravelTripInput();

    const invalidPayloads = [
      { action: 'unknown' },
      { action: 'scope', extra: true },
      { action: 'page', scope: { userId: 'bad', spaceId: scope.spaceId } },
      { action: 'page', scope, afterId: 'not-a-uuid' },
      {
        action: 'create',
        scope,
        id: SYNTHETIC_TRIP_ID,
        timeZone: SYNTHETIC_TIME_ZONE,
        input: { ...baseInput, source: 'nomads_import' },
      },
      {
        action: 'create',
        scope,
        id: SYNTHETIC_TRIP_ID,
        timeZone: SYNTHETIC_TIME_ZONE,
        input: { ...baseInput, external_ref: SYNTHETIC_JOURNEY_REF },
      },
      {
        action: 'create',
        scope,
        id: SYNTHETIC_TRIP_ID,
        timeZone: SYNTHETIC_TIME_ZONE,
        input: { ...baseInput, source_fields: { original: true } },
      },
      {
        action: 'create',
        scope,
        id: SYNTHETIC_TRIP_ID,
        timeZone: SYNTHETIC_TIME_ZONE,
        input: { ...baseInput, owner_id: SYNTHETIC_OTHER_USER_ID },
      },
      {
        action: 'create',
        scope,
        id: SYNTHETIC_TRIP_ID,
        timeZone: 'Invalid/Timezone',
        input: baseInput,
      },
      {
        action: 'archiveCompleted',
        scope,
        targets: [
          { id: SYNTHETIC_TRIP_ID, revision: 1 },
          { id: SYNTHETIC_TRIP_ID, revision: 1 },
        ],
      },
    ];

    for (const payload of invalidPayloads) {
      const response = await post(payload, cookies);
      expect(response.status).toBe(400);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
      expect((await response.json()).error.code).toBe('INVALID_TRAVEL_INPUT');
    }
    expect(network).not.toHaveBeenCalled();
  });

  it('rejects unauthenticated and anonymous sessions with 401 AUTH_REQUIRED', async () => {
    const scope = makeTravelScope();
    const token = makeJwt(SYNTHETIC_USER_ID);

    // No cookies at all
    const unauth = await post({ action: 'page', scope });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get('cache-control')).toBe('private, no-store');
    expect((await unauth.json()).error.code).toBe('AUTH_REQUIRED');
    expect(network).not.toHaveBeenCalled();

    // Anonymous Supabase Auth user
    answer({ body: { id: SYNTHETIC_USER_ID, is_anonymous: true } });
    const anon = await post({ action: 'page', scope }, { 'lp-access': token });
    expect(anon.status).toBe(401);
    expect((await anon.json()).error.code).toBe('AUTH_REQUIRED');
    expect(network).toHaveBeenCalledTimes(1);
  });

  it('rejects wrong user assertion, wrong space assertion, and removed membership with 403 SPACE_FORBIDDEN', async () => {
    const token = makeJwt(SYNTHETIC_USER_ID);
    const cookies = { 'lp-access': token };

    // 1. Wrong user assertion — fails immediately after requireUser without touching travel_trips
    answer({ body: { id: SYNTHETIC_USER_ID } });
    const wrongUser = await post(
      {
        action: 'page',
        scope: { userId: SYNTHETIC_OTHER_USER_ID, spaceId: SYNTHETIC_SPACE_ID },
      },
      cookies,
    );
    expect(wrongUser.status).toBe(403);
    expect((await wrongUser.json()).error.code).toBe('SPACE_FORBIDDEN');
    expect(network).toHaveBeenCalledTimes(1);

    // 2. Wrong space assertion — active space is SYNTHETIC_SPACE_ID, caller asserted SYNTHETIC_ALT_SPACE_ID
    network.mockReset();
    answerVerifiedScope(SYNTHETIC_USER_ID, SYNTHETIC_SPACE_ID);
    const wrongSpace = await post(
      {
        action: 'page',
        scope: { userId: SYNTHETIC_USER_ID, spaceId: SYNTHETIC_ALT_SPACE_ID },
      },
      cookies,
    );
    expect(wrongSpace.status).toBe(403);
    expect((await wrongSpace.json()).error.code).toBe('SPACE_FORBIDDEN');
    expect(network).toHaveBeenCalledTimes(3); // /auth/v1/user + space_members + wardrobe_state only

    // 3. Removed membership — space_members returns empty array
    network.mockReset();
    answer(
      { body: { id: SYNTHETIC_USER_ID } },
      { body: [] },
      { body: [{ space_id: SYNTHETIC_SPACE_ID }] },
    );
    const removed = await post({ action: 'page', scope: makeTravelScope() }, cookies);
    expect(removed.status).toBe(403);
    expect((await removed.json()).error.code).toBe('SPACE_FORBIDDEN');
    expect(network).toHaveBeenCalledTimes(3);
  });

  it('resolves active travel scope from wardrobe_state when valid, falls back to oldest membership, or returns null', async () => {
    const cookies = { 'lp-access': makeJwt(SYNTHETIC_USER_ID) };

    // Prefers active wardrobe_state.space_id when membership is valid
    answerVerifiedScope(
      SYNTHETIC_USER_ID,
      SYNTHETIC_ALT_SPACE_ID,
      [SYNTHETIC_SPACE_ID, SYNTHETIC_ALT_SPACE_ID],
      SYNTHETIC_ALT_SPACE_ID,
    );
    const preferred = await post({ action: 'scope' }, cookies);
    expect(preferred.status).toBe(200);
    expect(preferred.headers.get('cache-control')).toBe('private, no-store');
    expect(await preferred.json()).toEqual({
      scope: { userId: SYNTHETIC_USER_ID, spaceId: SYNTHETIC_ALT_SPACE_ID },
    });

    // Falls back to oldest membership when wardrobe_state points to a non-member space
    network.mockReset();
    answer(
      { body: { id: SYNTHETIC_USER_ID } },
      { body: [{ space_id: SYNTHETIC_SPACE_ID }] },
      { body: [{ space_id: SYNTHETIC_ALT_SPACE_ID }] },
    );
    const fallback = await post({ action: 'scope' }, cookies);
    expect(fallback.status).toBe(200);
    expect(await fallback.json()).toEqual({
      scope: { userId: SYNTHETIC_USER_ID, spaceId: SYNTHETIC_SPACE_ID },
    });

    // Returns null scope when user has no space memberships
    network.mockReset();
    answer({ body: { id: SYNTHETIC_USER_ID } }, { body: [] }, { body: [] });
    const noSpace = await post({ action: 'scope' }, cookies);
    expect(noSpace.status).toBe(200);
    expect(await noSpace.json()).toEqual({ scope: null });
  });

  it('uses fixed projections excluding source_fields & external_ref and derives owner from verified session', async () => {
    expect(TRAVEL_SUMMARY_COLUMNS).not.toContain('source_fields');
    expect(TRAVEL_SUMMARY_COLUMNS).not.toContain('external_ref');
    expect(TRAVEL_SUMMARY_COLUMNS).not.toContain('notes');
    expect(TRAVEL_DETAIL_COLUMNS).not.toContain('source_fields');
    expect(TRAVEL_DETAIL_COLUMNS).not.toContain('external_ref');
    expect(TRAVEL_DETAIL_COLUMNS).toContain('notes');

    const scope = makeTravelScope();
    const token = makeJwt(SYNTHETIC_USER_ID);
    const cookies = { 'lp-access': token };
    const summary = makeTravelTripSummary();
    const detail = makeTravelTrip();

    // 1. Page read
    answerVerifiedScope();
    answer({ body: [summary] });
    const pageRes = await post({ action: 'page', scope }, cookies);
    expect(pageRes.status).toBe(200);
    expect(pageRes.headers.get('cache-control')).toBe('private, no-store');
    expect(await pageRes.json()).toEqual({
      viewerId: SYNTHETIC_USER_ID,
      spaceId: SYNTHETIC_SPACE_ID,
      rows: [summary],
      nextAfterId: summary.id,
    });
    const pageCall = sent(3);
    expect(pageCall.method).toBe('GET');
    expect(pageCall.headers.Authorization).toBe(`Bearer ${token}`);
    expect(pageCall.url).toContain(`select=${TRAVEL_SUMMARY_COLUMNS}`);
    expect(pageCall.url).toContain(`owner_id=eq.${SYNTHETIC_USER_ID}`);
    expect(pageCall.url).toContain(`space_id=eq.${SYNTHETIC_SPACE_ID}`);
    expect(pageCall.url).not.toContain('select=*');
    expect(pageCall.url).not.toContain('source_fields');
    expect(pageCall.url).not.toContain('external_ref');

    // 2. Detail read (includes notes, still excludes source_fields/external_ref)
    network.mockReset();
    answerVerifiedScope();
    answer({ body: [detail] });
    const detailRes = await post({ action: 'detail', scope, id: detail.id }, cookies);
    expect(detailRes.status).toBe(200);
    expect(await detailRes.json()).toEqual({
      viewerId: SYNTHETIC_USER_ID,
      spaceId: SYNTHETIC_SPACE_ID,
      trip: detail,
    });
    expect(sent(3).url).toContain(`select=${TRAVEL_DETAIL_COLUMNS}`);
    expect(sent(3).url).not.toContain('source_fields');
    expect(sent(3).url).not.toContain('external_ref');

    // 3. Create derives owner_id, space_id, and canonical country_name server-side
    network.mockReset();
    answerVerifiedScope();
    answer({ body: [detail] });
    const createRes = await post(
      {
        action: 'create',
        scope,
        id: detail.id,
        input: makeTravelTripInput({ country_code: 'is' }),
        timeZone: SYNTHETIC_TIME_ZONE,
      },
      cookies,
    );
    expect(createRes.status).toBe(200);
    const createCall = sent(3);
    expect(createCall.method).toBe('POST');
    expect(createCall.body).toMatchObject({
      id: detail.id,
      owner_id: SYNTHETIC_USER_ID,
      space_id: SYNTHETIC_SPACE_ID,
      country_code: 'IS',
      country_name: 'Iceland',
    });
    expect(createCall.body).not.toHaveProperty('source');
    expect(createCall.body).not.toHaveProperty('external_ref');
    expect(createCall.body).not.toHaveProperty('source_fields');
  });

  it('rejects upstream responses with mismatched scope or leaked restricted columns with 502', async () => {
    const scope = makeTravelScope();
    const cookies = { 'lp-access': makeJwt(SYNTHETIC_USER_ID) };

    // Mismatched owner_id from upstream
    answerVerifiedScope();
    answer({
      body: [makeTravelTripSummary({ owner_id: SYNTHETIC_OTHER_USER_ID })],
    });
    const badOwner = await post({ action: 'page', scope }, cookies);
    expect(badOwner.status).toBe(502);
    expect((await badOwner.json()).error.code).toBe('TRAVEL_BAD_RESPONSE');

    // Mismatched space_id from upstream
    network.mockReset();
    answerVerifiedScope();
    answer({
      body: [makeTravelTripSummary({ space_id: SYNTHETIC_ALT_SPACE_ID })],
    });
    const badSpace = await post({ action: 'page', scope }, cookies);
    expect(badSpace.status).toBe(502);

    // Leaked source_fields from upstream
    network.mockReset();
    answerVerifiedScope();
    answer({
      body: [{ ...makeTravelTripSummary(), source_fields: { secret: 'nope' } }],
    });
    const leakedSource = await post({ action: 'page', scope }, cookies);
    expect(leakedSource.status).toBe(502);

    // Leaked external_ref from upstream
    network.mockReset();
    answerVerifiedScope();
    answer({
      body: [{ ...makeTravelTrip(), external_ref: SYNTHETIC_JOURNEY_REF }],
    });
    const leakedRef = await post({ action: 'detail', scope, id: SYNTHETIC_TRIP_ID }, cookies);
    expect(leakedRef.status).toBe(502);
  });

  it('includes revision in update, delete, and unarchive conditions and returns 409 on failed compare-and-swap', async () => {
    const scope = makeTravelScope();
    const cookies = { 'lp-access': makeJwt(SYNTHETIC_USER_ID) };
    const updatedTrip = makeTravelTrip({ revision: 3 });

    // 1. Update includes revision=eq.2 and archived_at=is.null
    answerVerifiedScope();
    answer({ body: [updatedTrip] });
    const updateOk = await post(
      {
        action: 'update',
        scope,
        target: { id: SYNTHETIC_TRIP_ID, revision: 2 },
        input: makeTravelTripInput(),
        timeZone: SYNTHETIC_TIME_ZONE,
      },
      cookies,
    );
    expect(updateOk.status).toBe(200);
    expect(sent(3).method).toBe('PATCH');
    expect(sent(3).url).toContain(`id=eq.${SYNTHETIC_TRIP_ID}`);
    expect(sent(3).url).toContain('revision=eq.2');
    expect(sent(3).url).toContain('archived_at=is.null');

    // 2. Failed update compare-and-swap (0 rows returned) -> 409 TRAVEL_CONFLICT
    network.mockReset();
    answerVerifiedScope();
    answer({ body: [] });
    const updateConflict = await post(
      {
        action: 'update',
        scope,
        target: { id: SYNTHETIC_TRIP_ID, revision: 2 },
        input: makeTravelTripInput(),
        timeZone: SYNTHETIC_TIME_ZONE,
      },
      cookies,
    );
    expect(updateConflict.status).toBe(409);
    expect((await updateConflict.json()).error.code).toBe('TRAVEL_CONFLICT');

    // 3. Delete includes revision=eq.3 and returns 409 when 0 rows matched
    network.mockReset();
    answerVerifiedScope();
    answer({ body: [] });
    const deleteConflict = await post(
      {
        action: 'delete',
        scope,
        target: { id: SYNTHETIC_TRIP_ID, revision: 3 },
      },
      cookies,
    );
    expect(deleteConflict.status).toBe(409);
    expect((await deleteConflict.json()).error.code).toBe('TRAVEL_CONFLICT');
    expect(sent(3).method).toBe('DELETE');
    expect(sent(3).url).toContain('revision=eq.3');

    // 4. Unarchive includes revision=eq.4 and archived_at=not.is.null and returns 409 on conflict
    network.mockReset();
    answerVerifiedScope();
    answer({ body: [] });
    const unarchiveConflict = await post(
      {
        action: 'unarchive',
        scope,
        target: { id: SYNTHETIC_TRIP_ID, revision: 4 },
      },
      cookies,
    );
    expect(unarchiveConflict.status).toBe(409);
    expect((await unarchiveConflict.json()).error.code).toBe('TRAVEL_CONFLICT');
    expect(sent(3).method).toBe('PATCH');
    expect(sent(3).url).toContain('revision=eq.4');
    expect(sent(3).url).toContain('archived_at=not.is.null');
    expect(sent(3).body).toEqual({ archived_at: null });

    // 5. Atomic archiveCompleted RPC maps P0001 TRAVEL_ARCHIVE_CONFLICT -> 409 TRAVEL_ARCHIVE_CONFLICT
    network.mockReset();
    answerVerifiedScope();
    answer({
      status: 400,
      body: { code: 'P0001', message: 'TRAVEL_ARCHIVE_CONFLICT' },
    });
    const archiveConflict = await post(
      {
        action: 'archiveCompleted',
        scope,
        targets: [
          { id: SYNTHETIC_TRIP_ID, revision: 1 },
          { id: SYNTHETIC_TRIP_ID_2, revision: 1 },
        ],
      },
      cookies,
    );
    expect(archiveConflict.status).toBe(409);
    expect((await archiveConflict.json()).error.code).toBe('TRAVEL_ARCHIVE_CONFLICT');
    expect(sent(3).url).toBe(`${upstream}/rest/v1/rpc/archive_completed_travel_trips`);
  });

  it('refreshes expiring session cookies through withAuth and persists rotated Set-Cookie headers', async () => {
    const expiredAccess = makeJwt(SYNTHETIC_USER_ID, -60);
    const freshAccess = makeJwt(SYNTHETIC_USER_ID, 3600);
    const scope = makeTravelScope();

    // 1. Refresh token call -> rotated tokens
    // 2. requireUser -> verified user
    // 3. space_members + wardrobe_state
    // 4. travel_sync_versions
    answer(
      {
        body: {
          access_token: freshAccess,
          refresh_token: 'rotated-refresh-token',
          expires_in: 3600,
        },
      },
      { body: { id: SYNTHETIC_USER_ID } },
      { body: [{ space_id: SYNTHETIC_SPACE_ID }] },
      { body: [{ space_id: SYNTHETIC_SPACE_ID }] },
      {
        body: [
          {
            space_id: SYNTHETIC_SPACE_ID,
            owner_id: SYNTHETIC_USER_ID,
            revision: 7,
          },
        ],
      },
    );

    const response = await post(
      { action: 'version', scope },
      { 'lp-access': expiredAccess, 'lp-refresh': 'initial-refresh-token' },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({
      viewerId: SYNTHETIC_USER_ID,
      spaceId: SYNTHETIC_SPACE_ID,
      revision: 7,
    });
    expect(sent(0).url).toBe(`${upstream}/auth/v1/token?grant_type=refresh_token`);
    expect(sent(1).headers.Authorization).toBe(`Bearer ${freshAccess}`);

    const setCookies = response.headers.getSetCookie();
    expect(setCookies.some((c) => c.startsWith(`lp-access=${freshAccess}`))).toBe(true);
    expect(setCookies.some((c) => c.startsWith('lp-refresh=rotated-refresh-token'))).toBe(true);
  });

  it('sanitizes database error messages so raw trip details never leak and maps unmigrated tables to 503', async () => {
    const scope = makeTravelScope();
    const cookies = { 'lp-access': makeJwt(SYNTHETIC_USER_ID) };
    const secretSentinel = 'PRIVATE_TRIP_NOTE_DETAIL_NEVER_LEAK_44123';

    // Raw Postgres 500 error containing sensitive row details
    answerVerifiedScope();
    answer({
      status: 500,
      body: { code: 'XX000', message: `duplicate key details: ${secretSentinel}` },
    });
    const serverFail = await post({ action: 'page', scope }, cookies);
    expect(serverFail.status).toBe(503);
    expect(serverFail.headers.get('cache-control')).toBe('private, no-store');
    const serverText = await serverFail.text();
    expect(serverText).not.toContain(secretSentinel);
    expect(JSON.parse(serverText).error.code).toBe('TRAVEL_UNAVAILABLE');

    // Raw Postgres check constraint error containing row value
    network.mockReset();
    answerVerifiedScope();
    answer({
      status: 400,
      body: { code: '23514', message: `Failing row contains (${secretSentinel})` },
    });
    const checkFail = await post(
      {
        action: 'create',
        scope,
        id: SYNTHETIC_TRIP_ID,
        input: makeTravelTripInput(),
        timeZone: SYNTHETIC_TIME_ZONE,
      },
      cookies,
    );
    expect(checkFail.status).toBe(400);
    const checkText = await checkFail.text();
    expect(checkText).not.toContain(secretSentinel);
    expect(JSON.parse(checkText).error.code).toBe('INVALID_TRAVEL_INPUT');

    // Unmigrated table error -> 503 TRAVEL_NOT_MIGRATED
    network.mockReset();
    answerVerifiedScope();
    answer({
      status: 404,
      body: { code: 'PGRST205', message: "Could not find the table 'public.travel_trips'" },
    });
    const notMigrated = await post({ action: 'page', scope }, cookies);
    expect(notMigrated.status).toBe(503);
    expect((await notMigrated.json()).error.code).toBe('TRAVEL_NOT_MIGRATED');
  });

  it('enforces date-aware server validation on create and update using the caller timeZone', async () => {
    const scope = makeTravelScope();
    const cookies = { 'lp-access': makeJwt(SYNTHETIC_USER_ID) };

    // Active stay far in the future -> 400 INVALID_TRAVEL_INPUT before touching travel_trips
    answerVerifiedScope();
    const futureActive = await post(
      {
        action: 'create',
        scope,
        id: SYNTHETIC_TRIP_ID,
        input: makeTravelTripInput({
          status: 'active',
          start_date: '2099-01-01',
          end_date: null,
        }),
        timeZone: SYNTHETIC_TIME_ZONE,
      },
      cookies,
    );
    expect(futureActive.status).toBe(400);
    expect((await futureActive.json()).error.code).toBe('INVALID_TRAVEL_INPUT');
    expect(network).toHaveBeenCalledTimes(3); // Never sent POST /rest/v1/travel_trips

    // Completed stay ending far in the future -> 400 INVALID_TRAVEL_INPUT
    network.mockReset();
    answerVerifiedScope();
    const futureCompleted = await post(
      {
        action: 'update',
        scope,
        target: { id: SYNTHETIC_TRIP_ID, revision: 1 },
        input: makeTravelTripInput({
          status: 'completed',
          start_date: '2026-01-01',
          end_date: '2099-01-01',
        }),
        timeZone: SYNTHETIC_TIME_ZONE,
      },
      cookies,
    );
    expect(futureCompleted.status).toBe(400);
    expect((await futureCompleted.json()).error.code).toBe('INVALID_TRAVEL_INPUT');
    expect(network).toHaveBeenCalledTimes(3);
  });
});
