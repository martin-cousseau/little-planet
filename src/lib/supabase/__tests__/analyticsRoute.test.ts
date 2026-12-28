import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '../../../../app/api/analytics/route';
import { countJournalWords } from '../analyticsServer';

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
  const request = new NextRequest(`${site}/api/analytics`, {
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
  };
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

describe('POST /api/analytics route security & projections', () => {
  it('rejects non-JSON and cross-origin requests before touching Supabase', async () => {
    const spaceId = crypto.randomUUID();
    const cookies = { 'lp-access': makeJwt(crypto.randomUUID()) };
    const body = { action: 'page', feed: 'checkins', spaceId };

    expect((await post(body, cookies, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await post(body, cookies, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(body, cookies, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect(network).not.toHaveBeenCalled();
  });

  it('rejects unknown actions, feeds, caller identity overrides, malformed UUIDs, and oversized word batches', async () => {
    const spaceId = crypto.randomUUID();
    const cookies = { 'lp-access': makeJwt(crypto.randomUUID()) };
    const tooManyIds = Array.from({ length: 51 }, () => crypto.randomUUID());
    const dupId = crypto.randomUUID();

    for (const payload of [
      { action: 'unknown', spaceId },
      { action: 'page', feed: 'cycle_logs', spaceId },
      { action: 'page', feed: 'checkins', spaceId, userId: crypto.randomUUID() },
      { action: 'page', feed: 'checkins', spaceId, partnerId: crypto.randomUUID() },
      { action: 'page', feed: 'checkins', spaceId, select: '*' },
      { action: 'page', feed: 'checkins', spaceId: 'not-a-uuid' },
      { action: 'page', feed: 'checkins', spaceId, afterId: 'bad-cursor' },
      { action: 'journalWords', spaceId, entryIds: [] },
      { action: 'journalWords', spaceId, entryIds: tooManyIds },
      { action: 'journalWords', spaceId, entryIds: [dupId, dupId] },
    ]) {
      const response = await post(payload, cookies);
      expect(response.status).toBe(400);
      expect(response.headers.get('cache-control')).toBe('private, no-store');
    }
    expect(network).not.toHaveBeenCalled();
  });

  it('rejects unauthenticated, anonymous, and non-member callers without querying data tables', async () => {
    const userId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const token = makeJwt(userId);
    const body = { action: 'page', feed: 'checkins', spaceId };

    // Unauthenticated
    expect((await post(body)).status).toBe(401);
    expect(network).not.toHaveBeenCalled();

    // Anonymous Auth session
    answer({ body: { id: userId, is_anonymous: true } });
    expect((await post(body, { 'lp-access': token })).status).toBe(401);
    expect(network).toHaveBeenCalledTimes(1);

    // Non-member
    answer({ body: { id: userId } }, { body: [] });
    const nonMember = await post(body, { 'lp-access': token });
    expect(nonMember.status).toBe(403);
    // Checked /auth/v1/user and space_members only
    expect(network).toHaveBeenCalledTimes(3);
  });

  it('filters every personal feed by verified owner, uses player token, omits journal title/body, and never writes', async () => {
    const userId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const token = makeJwt(userId);
    const cookies = { 'lp-access': token };

    const checkinId = crypto.randomUUID();
    const journalId = crypto.randomUUID();
    const workoutId = crypto.randomUUID();
    const setId = crypto.randomUUID();

    // 1. Checkins
    answer(
      { body: { id: userId } },
      { body: [{ user_id: userId, space_id: spaceId }] },
      {
        body: [
          {
            id: checkinId,
            user_id: userId,
            space_id: spaceId,
            checkin_date: '2026-12-28',
            mood: 'good',
            energy: 4,
            sleep_hours: '7.50',
          },
        ],
      },
    );
    const checkinsRes = await post({ action: 'page', feed: 'checkins', spaceId }, cookies);
    expect(checkinsRes.status).toBe(200);
    expect(checkinsRes.headers.get('cache-control')).toBe('private, no-store');
    expect(await checkinsRes.json()).toEqual({
      viewerId: userId,
      spaceId,
      rows: [{ id: checkinId, day: '2026-12-28', mood: 'good', energy: 4, sleepHours: 7.5 }],
      nextAfterId: checkinId,
    });
    expect(sent(2).method).toBe('GET');
    expect(sent(2).headers.Authorization).toBe(`Bearer ${token}`);
    expect(sent(2).headers.apikey).toBe('publishable-test-key');
    expect(sent(2).url).toContain(`user_id=eq.${userId}`);
    expect(sent(2).url).toContain(`space_id=eq.${spaceId}`);
    expect(sent(2).url).not.toContain('select=*');
    expect(sent(2).url).not.toContain('note');

    // 2. Journal metadata (must NOT select title or body!)
    answer(
      { body: { id: userId } },
      { body: [{ user_id: userId, space_id: spaceId }] },
      {
        body: [
          {
            id: journalId,
            user_id: userId,
            entry_date: '2026-12-28',
            is_shared: false,
            tags: ['calm'],
            updated_at: '2026-12-28T20:00:00Z',
          },
        ],
      },
    );
    const journalRes = await post({ action: 'page', feed: 'journal', spaceId }, cookies);
    expect(journalRes.status).toBe(200);
    const journalQueryUrl = sent(5).url;
    expect(journalQueryUrl).toContain(`user_id=eq.${userId}`);
    expect(journalQueryUrl).not.toContain('title');
    expect(journalQueryUrl).not.toContain('body');
    expect(journalQueryUrl).not.toContain('get_member_journal_overview');

    // 3. Workouts & completed sets
    answer(
      { body: { id: userId } },
      { body: [{ user_id: userId, space_id: spaceId }] },
      {
        body: [
          {
            id: workoutId,
            user_id: userId,
            program_id: null,
            session_id: null,
            session_name: 'Upper 1',
            finished_at: '2026-12-28T17:00:00Z',
            duration_seconds: 2700,
            total_volume_kg: '4520.50',
          },
        ],
      },
    );
    const workoutsRes = await post({ action: 'page', feed: 'workouts', spaceId }, cookies);
    expect(workoutsRes.status).toBe(200);
    expect(sent(8).url).toContain(`user_id=eq.${userId}`);

    answer(
      { body: { id: userId } },
      { body: [{ user_id: userId, space_id: spaceId }] },
      {
        body: [
          {
            id: setId,
            user_id: userId,
            workout_log_id: workoutId,
            exercise_name: 'Bench Press',
            set_index: 0,
            weight_kg: '80.5',
            reps: 8,
            completed: true,
          },
        ],
      },
    );
    const setsRes = await post({ action: 'page', feed: 'sets', spaceId }, cookies);
    expect(setsRes.status).toBe(200);
    expect(sent(11).url).toContain(`user_id=eq.${userId}`);
    expect(sent(11).url).toContain('completed=eq.true');

    // Verify all upstream calls were read-only GETs
    for (let i = 0; i < network.mock.calls.length; i++) {
      expect(sent(i).method).toBe('GET');
    }
  });

  it('computes server-side word counts and never returns body text in responses', async () => {
    expect(countJournalWords('')).toBe(0);
    expect(countJournalWords('   \n\t  ')).toBe(0);
    expect(countJournalWords('Hello   world\nsecond line — café 日本語')).toBe(7);

    const userId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const entryId = crypto.randomUUID();
    const secretSentinel = 'PRIVATE_BODY_SENTINEL_NEVER_EXPOSE_98765';
    const cookies = { 'lp-access': makeJwt(userId) };

    answer(
      { body: { id: userId } },
      { body: [{ user_id: userId, space_id: spaceId }] },
      {
        body: [
          {
            id: entryId,
            user_id: userId,
            body: `${secretSentinel} two three four`,
            updated_at: '2026-12-28T20:00:00Z',
          },
        ],
      },
    );

    const response = await post(
      { action: 'journalWords', spaceId, entryIds: [entryId] },
      cookies,
    );
    expect(response.status).toBe(200);
    const rawText = await response.text();
    expect(rawText).not.toContain(secretSentinel);
    expect(JSON.parse(rawText)).toEqual({
      viewerId: userId,
      spaceId,
      counts: [{ id: entryId, updatedAt: '2026-12-28T20:00:00Z', words: 4 }],
    });
  });

  it('filters shared feeds strictly by authorized space and redacts database error details', async () => {
    const userId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const creditId = crypto.randomUUID();
    const cookies = { 'lp-access': makeJwt(userId) };

    answer(
      { body: { id: userId } },
      { body: [{ user_id: userId, space_id: spaceId }] },
      {
        body: [
          {
            id: creditId,
            space_id: spaceId,
            created_at: '2026-12-28T10:00:00Z',
            delta: 50,
            reason: 'gym_workout',
          },
        ],
      },
    );

    const creditsRes = await post({ action: 'page', feed: 'roomCredits', spaceId }, cookies);
    expect(creditsRes.status).toBe(200);
    expect(sent(2).url).toContain(`space_id=eq.${spaceId}`);
    expect(sent(2).url).toContain('delta=gt.0');
    expect(sent(2).url).not.toContain('metadata');
    expect(sent(2).url).not.toContain('source_ref');
    expect(sent(2).url).not.toContain('user_id');

    // Database error redaction
    answer(
      { body: { id: userId } },
      { body: [{ user_id: userId, space_id: spaceId }] },
      {
        status: 500,
        body: { code: 'XX000', message: 'SENSITIVE_DB_ROW_DETAIL_LEAK' },
      },
    );
    const failed = await post({ action: 'page', feed: 'roomGifts', spaceId }, cookies);
    expect(failed.status).toBe(500);
    const text = await failed.text();
    expect(text).not.toContain('SENSITIVE_DB_ROW_DETAIL_LEAK');
  });

  it('serves fixed-projection read-only tasks, goals, roomTasks, and roomGoals feeds without titles and blocks private leaks', async () => {
    const userId = crypto.randomUUID();
    const partnerId = crypto.randomUUID();
    const spaceId = crypto.randomUUID();
    const taskId = crypto.randomUUID();
    const goalId = crypto.randomUUID();
    const token = makeJwt(userId);
    const cookies = { 'lp-access': token };

    // 1. Personal/RLS tasks feed
    answer(
      { body: { id: userId } },
      { body: [{ user_id: userId, space_id: spaceId }] },
      {
        body: [
          {
            id: taskId,
            user_id: partnerId,
            space_id: spaceId,
            goal_id: goalId,
            scheduled_date: '2026-12-28',
            is_completed: true,
            completed_at: '2026-12-28T11:30:00Z',
            completed_by: userId,
            shared_with_partner: true,
            created_at: '2026-12-28T08:00:00Z',
          },
        ],
      },
    );
    const tasksRes = await post({ action: 'page', feed: 'tasks', spaceId }, cookies);
    expect(tasksRes.status).toBe(200);
    expect(sent(2).method).toBe('GET');
    expect(sent(2).headers.Authorization).toBe(`Bearer ${token}`);
    expect(sent(2).url).toContain(`space_id=eq.${spaceId}`);
    expect(sent(2).url).not.toContain('title');
    expect(sent(2).url).not.toContain('select=*');
    expect(await tasksRes.json()).toEqual({
      viewerId: userId,
      spaceId,
      rows: [
        {
          id: taskId,
          userId: partnerId,
          spaceId,
          goalId,
          scheduledDate: '2026-12-28',
          isCompleted: true,
          completedAt: '2026-12-28T11:30:00Z',
          completedBy: userId,
          sharedWithPartner: true,
          createdAt: '2026-12-28T08:00:00Z',
        },
      ],
      nextAfterId: taskId,
    });

    // 2. Personal/RLS goals feed
    answer(
      { body: { id: userId } },
      { body: [{ user_id: userId, space_id: spaceId }] },
      {
        body: [
          {
            id: goalId,
            user_id: userId,
            space_id: spaceId,
            status: 'active',
            progress_pct: 60,
            shared_with_partner: true,
            completed_at: null,
            created_at: '2026-12-01T08:00:00Z',
          },
        ],
      },
    );
    const goalsRes = await post({ action: 'page', feed: 'goals', spaceId }, cookies);
    expect(goalsRes.status).toBe(200);
    expect(sent(5).url).toContain(`space_id=eq.${spaceId}`);
    expect(sent(5).url).not.toContain('title');

    // 3. Shared-only roomTasks & roomGoals feeds filter shared_with_partner=eq.true and omit user_id/completed_by/title
    answer(
      { body: { id: userId } },
      { body: [{ user_id: userId, space_id: spaceId }] },
      {
        body: [
          {
            id: taskId,
            space_id: spaceId,
            goal_id: goalId,
            scheduled_date: '2026-12-28',
            is_completed: true,
            completed_at: '2026-12-28T11:30:00Z',
            shared_with_partner: true,
            created_at: '2026-12-28T08:00:00Z',
          },
        ],
      },
    );
    const roomTasksRes = await post({ action: 'page', feed: 'roomTasks', spaceId }, cookies);
    expect(roomTasksRes.status).toBe(200);
    expect(sent(8).url).toContain(`space_id=eq.${spaceId}`);
    expect(sent(8).url).toContain('shared_with_partner=eq.true');
    expect(sent(8).url).not.toContain('title');
    expect(sent(8).url).not.toContain('user_id');
    expect(sent(8).url).not.toContain('completed_by');

    answer(
      { body: { id: userId } },
      { body: [{ user_id: userId, space_id: spaceId }] },
      {
        body: [
          {
            id: goalId,
            space_id: spaceId,
            status: 'done',
            progress_pct: 100,
            shared_with_partner: true,
            completed_at: '2026-12-28T12:00:00Z',
            created_at: '2026-12-01T08:00:00Z',
          },
        ],
      },
    );
    const roomGoalsRes = await post({ action: 'page', feed: 'roomGoals', spaceId }, cookies);
    expect(roomGoalsRes.status).toBe(200);
    expect(sent(11).url).toContain(`space_id=eq.${spaceId}`);
    expect(sent(11).url).toContain('shared_with_partner=eq.true');
    expect(sent(11).url).not.toContain('title');
    expect(sent(11).url).not.toContain('user_id');

    // 4. Rejects upstream leak of partner-owned private task on `tasks` with 502
    answer(
      { body: { id: userId } },
      { body: [{ user_id: userId, space_id: spaceId }] },
      {
        body: [
          {
            id: taskId,
            user_id: partnerId,
            space_id: spaceId,
            goal_id: null,
            scheduled_date: '2026-12-28',
            is_completed: true,
            completed_at: '2026-12-28T11:30:00Z',
            completed_by: partnerId,
            shared_with_partner: false,
            created_at: '2026-12-28T08:00:00Z',
          },
        ],
      },
    );
    const leakedPersonal = await post({ action: 'page', feed: 'tasks', spaceId }, cookies);
    expect(leakedPersonal.status).toBe(502);

    // 5. Rejects upstream leak of private row on `roomTasks` with 502
    answer(
      { body: { id: userId } },
      { body: [{ user_id: userId, space_id: spaceId }] },
      {
        body: [
          {
            id: taskId,
            space_id: spaceId,
            goal_id: null,
            scheduled_date: '2026-12-28',
            is_completed: true,
            completed_at: '2026-12-28T11:30:00Z',
            shared_with_partner: false,
            created_at: '2026-12-28T08:00:00Z',
          },
        ],
      },
    );
    const leakedRoom = await post({ action: 'page', feed: 'roomTasks', spaceId }, cookies);
    expect(leakedRoom.status).toBe(502);
  });
});
