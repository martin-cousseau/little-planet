import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '../../../../app/api/supabase/route';
import { getSpaceMembersLastSeen, touchLastSeen } from '../client';

vi.mock('server-only', () => ({}));

const read = (file: string) => readFileSync(path.resolve(process.cwd(), file), 'utf8');
const rawMigration = read('supabase/migrations/013_member_last_seen.sql');
const sql = rawMigration
  .replace(/--.*$/gm, '')
  .replace(/\s+/g, ' ')
  .toLowerCase();

const site = 'https://planet.example.com';
const upstream = 'https://project.example.test';
const userId = '11111111-1111-4111-8111-111111111111';
const partnerId = '22222222-2222-4222-8222-222222222222';
const spaceId = '33333333-3333-4333-8333-333333333333';
const network = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

function jwt(secondsLeft: number): string {
  const claims = { sub: userId, exp: Math.floor(Date.now() / 1000) + secondsLeft };
  return `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
}

function post(body: unknown, cookies: Record<string, string> = {}) {
  const request = new NextRequest(`${site}/api/supabase`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: site, host: 'planet.example.com' },
    body: JSON.stringify(body),
  });
  for (const [name, value] of Object.entries(cookies)) request.cookies.set(name, value);
  return POST(request);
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
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'publishable');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  network.mockReset();
});

describe('013_member_last_seen migration security & idempotency', () => {
  it('idempotently adds nullable last_seen_at and grants column SELECT only (never UPDATE)', () => {
    expect(sql).toContain(
      'alter table public.space_members add column if not exists last_seen_at timestamptz;',
    );
    expect(sql).toContain('grant select (last_seen_at) on public.space_members to authenticated;');
    expect(sql).not.toMatch(/grant\s+(insert|update|delete)[^;]*last_seen_at/);
  });

  it('defines touch_last_seen as SECURITY DEFINER with locked search_path, auth/membership checks, and self-only update', () => {
    expect(sql).toContain('create or replace function public.touch_last_seen( p_space_id uuid )');
    expect(sql).toContain('returns timestamptz');
    expect(sql).toContain('security definer');
    expect(sql).toContain("set search_path = ''");
    expect(sql.replaceAll('(select auth.uid())', '')).not.toContain('auth.uid()');
    expect(sql.replaceAll('(select auth.jwt())', '')).not.toContain('auth.jwt()');
    expect(sql).toContain("'is_anonymous'");
    expect(sql).toContain('public.is_space_member(p_space_id)');
    expect(sql).toContain('where m.space_id = p_space_id and m.user_id = v_user');
  });

  it('revokes from public/anon/authenticated and grants execute to authenticated only', () => {
    expect(sql).toContain(
      'revoke all on function public.touch_last_seen(uuid) from public, anon, authenticated;',
    );
    expect(sql).toContain(
      'grant execute on function public.touch_last_seen(uuid) to authenticated;',
    );
    expect(sql).not.toMatch(/grant execute[^;]*\bto\b[^;]*\banon\b/);
    expect(sql).not.toMatch(/grant execute[^;]*\bto\b[^;]*\bpublic\b/);
    expect(sql).not.toMatch(/grant execute[^;]*\bto\b[^;]*\bservice_role\b/);
  });

  it('contains no personal identifiers, emails, or project URLs', () => {
    expect(rawMigration).not.toMatch(
      /[\w.+-]+@[\w-]+\.\w+|\.supabase\.co|eyJ[A-Za-z0-9_-]{10}|sb_secret|sb_publishable/,
    );
  });
});

describe('touch_last_seen proxy validation & client helpers', () => {
  const cookies = { 'lp-access': jwt(3600) };

  it('forwards valid touch_last_seen RPC calls with player JWT and supports keepalive', async () => {
    const stamped = '2026-12-28T18:00:00+00:00';
    const seenInits: RequestInit[] = [];
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      if (url === '/api/supabase') {
        seenInits.push(init);
        return post(JSON.parse(init.body as string), cookies);
      }
      return network(url, init);
    });
    network
      .mockResolvedValueOnce(Response.json(stamped))
      .mockResolvedValueOnce(Response.json(stamped));

    expect(await touchLastSeen(spaceId)).toBe(stamped);
    expect(seenInits[0]?.keepalive).toBeUndefined();

    expect(await touchLastSeen(spaceId, { keepalive: true })).toBe(stamped);
    expect(seenInits[1]?.keepalive).toBe(true);

    const [upstreamUrl, upstreamInit] = network.mock.calls[0]!;
    expect(upstreamUrl).toBe(`${upstream}/rest/v1/rpc/touch_last_seen`);
    expect(upstreamInit.method).toBe('POST');
    expect(JSON.parse(String(upstreamInit.body))).toEqual({ p_space_id: spaceId });
    expect((upstreamInit.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${cookies['lp-access']}`,
    );
  });

  it.each([
    ['missing p_space_id', {}],
    ['malformed UUID', { p_space_id: 'not-a-uuid' }],
    ['unexpected p_user_id argument', { p_space_id: spaceId, p_user_id: partnerId }],
    ['unexpected p_last_seen_at argument', { p_space_id: spaceId, p_last_seen_at: '2026-01-01T00:00:00Z' }],
  ])('rejects touch_last_seen with %s before calling Supabase', async (_label, args) => {
    const response = await post({ action: 'rpc', name: 'touch_last_seen', args }, cookies);
    expect(response.status).toBe(400);
    expect(network).not.toHaveBeenCalled();
  });

  it('requires authentication for touch_last_seen and blocks direct REST updates to space_members', async () => {
    const unauth = await post({
      action: 'rpc',
      name: 'touch_last_seen',
      args: { p_space_id: spaceId },
    });
    expect(unauth.status).toBe(401);

    const directUpdate = await post(
      {
        action: 'rest',
        method: 'update',
        table: 'space_members',
        values: { last_seen_at: '2026-12-28T18:00:00Z' },
        filters: [{ column: 'user_id', op: 'eq', value: partnerId }],
      },
      cookies,
    );
    expect(directUpdate.status).toBe(400);
    expect(network).not.toHaveBeenCalled();
  });

  it('reads explicit user_id and last_seen_at columns via getSpaceMembersLastSeen', async () => {
    vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
      url === '/api/supabase'
        ? post(JSON.parse(init.body as string), cookies)
        : network(url, init),
    );
    const rows = [{ user_id: partnerId, last_seen_at: '2026-12-28T15:00:00Z' }];
    network.mockResolvedValueOnce(Response.json(rows));

    expect(await getSpaceMembersLastSeen(spaceId)).toEqual(rows);
    const [upstreamUrl, upstreamInit] = network.mock.calls[0]!;
    expect(upstreamInit.method).toBe('GET');
    expect(decodeURIComponent(upstreamUrl)).toBe(
      `${upstream}/rest/v1/space_members?select=user_id,last_seen_at&limit=1000&space_id=eq.${spaceId}`,
    );
  });
});
