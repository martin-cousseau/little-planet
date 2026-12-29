import { readFileSync } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '../../../../app/api/supabase/route';
import { awardPinCreated } from '../client';

vi.mock('server-only', () => ({}));

const read = (file: string) => readFileSync(path.resolve(process.cwd(), 'supabase/migrations', file), 'utf8');
const statementsOf = (file: string) => file.replace(/--.*$/gm, '').replace(/\s+/g, ' ').toLowerCase();
const raw = read('015_map_pinned_notes.sql');
const sql = statementsOf(raw);

const site = 'https://planet.example.com';
const upstream = 'https://project.example.test';
const userId = '11111111-1111-4111-8111-111111111111';
const spaceId = '33333333-3333-4333-8333-333333333333';
const pinId = '66666666-6666-4666-8666-666666666666';
const network = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

function jwt(secondsLeft = 3600): string {
  const claims = { sub: userId, exp: Math.floor(Date.now() / 1000) + secondsLeft };
  return `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
}

function post(body: unknown, cookies: Record<string, string> = { 'lp-access': jwt() }) {
  const request = new NextRequest(`${site}/api/supabase`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: site, host: 'planet.example.com' },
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
    body: init.body ? JSON.parse(init.body as string) : undefined,
  };
}

function connectClient(cookies: Record<string, string> = { 'lp-access': jwt() }) {
  vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
    url === '/api/supabase' ? post(JSON.parse(init.body as string), cookies) : network(url, init),
  );
}

beforeEach(() => {
  vi.stubGlobal('fetch', network);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', upstream);
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'publishable');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  network.mockReset();
});

// ---------------------------------------------------------------------------
// 1. Migration 015 Static Verification
// ---------------------------------------------------------------------------

describe('015_map_pinned_notes.sql', () => {
  it('is idempotent and never calls auth.uid() outside a scalar subquery', () => {
    expect([...sql.matchAll(/create table (?!if not exists)/g)]).toEqual([]);
    expect([...sql.matchAll(/create (?:unique )?index (?!if not exists)/g)]).toEqual([]);
    expect([...sql.matchAll(/create function/g)]).toEqual([]);
    expect(sql.replaceAll('(select auth.uid())', '')).not.toContain('auth.uid()');
  });

  it('creates public.map_pinned_notes with 240-char text check, 24h TTL default, and index', () => {
    expect(sql).toContain('create table if not exists public.map_pinned_notes');
    expect(sql).toContain('space_id uuid not null references public.spaces(id) on delete cascade');
    expect(sql).toContain('user_id uuid not null references public.profiles(id) on delete cascade');
    expect(sql).toContain('world_x double precision not null');
    expect(sql).toContain('world_y double precision not null');
    expect(sql).toContain('text text not null check (char_length(btrim(text)) between 1 and 240)');
    expect(sql).toContain("expires_at timestamptz not null default (now() + interval '24 hours')");
    expect(sql).toContain('on public.map_pinned_notes (space_id, expires_at)');
  });

  it('enforces server-side 24h TTL on insert, immutability on update, and touch_updated_at trigger', () => {
    expect(sql).toContain('create or replace function public.map_pinned_notes_before_insert()');
    expect(sql).toContain("new.expires_at := v_now + interval '24 hours'");
    expect(sql).toContain('create or replace function public.map_pinned_notes_before_update()');
    expect(sql).toContain('new.space_id := old.space_id');
    expect(sql).toContain('new.user_id := old.user_id');
    expect(sql).toContain('new.created_at := old.created_at');
    expect(sql).toContain('new.expires_at := old.expires_at');
    expect(sql).toContain('execute function public.touch_updated_at()');
  });

  it('enables space-scoped RLS, minimal grants, REPLICA IDENTITY FULL, and Realtime publication', () => {
    expect(sql).toContain('alter table public.map_pinned_notes enable row level security;');
    expect(sql).toContain('revoke all on public.map_pinned_notes from public, anon, authenticated;');
    expect(sql).toContain('grant all on public.map_pinned_notes to service_role;');
    for (const policy of [
      'map_pinned_notes_identified_user',
      'map_pinned_notes_select',
      'map_pinned_notes_insert',
      'map_pinned_notes_update',
      'map_pinned_notes_delete',
    ]) {
      expect(sql).toContain(`create policy ${policy}`);
    }
    expect(sql).toContain('public.is_space_member(space_id)');
    expect(sql).toContain('expires_at > now()');
    expect(sql).toContain('alter table public.map_pinned_notes replica identity full;');
    expect(sql).toContain("alter publication supabase_realtime add table public.map_pinned_notes");
  });

  it('defines SECURITY DEFINER award_pin_created RPC for +1 coin with ownership & idempotency', () => {
    const match = raw.match(
      /create or replace function public\.award_pin_created(.*?)\$\$(.*?)\$\$;/s,
    );
    expect(match).not.toBeNull();
    const [, header, body] = match!;
    expect(header).toContain('returns table (awarded boolean, balance int)');
    expect(header).toContain('security definer set search_path = public');
    expect(body).toContain('(select auth.uid())');
    expect(body).toContain('public.is_space_member(p_space_id)');
    expect(body).toContain('n.user_id = v_user');
    expect(body).toContain("pg_advisory_xact_lock(hashtextextended('space_coins:'");
    expect(body).toContain("'map_pin_created'");
    expect(body).toContain("'map_pin_created:' || p_pin_id::text");
    expect(body).toContain('on conflict (space_id, source_ref) where source_ref is not null do nothing');
    expect(sql).toContain(
      'revoke all on function public.award_pin_created(uuid, uuid) from public, anon, authenticated;',
    );
    expect(sql).toContain(
      'grant execute on function public.award_pin_created(uuid, uuid) to authenticated, service_role;',
    );
  });

  it('contains no personal data, emails, or project secrets', () => {
    expect(raw).not.toMatch(/[\w.+-]+@[\w-]+\.\w+|\.supabase\.co|eyJ[A-Za-z0-9_-]{10}/);
  });
});

describe('027_map_pin_height.sql', () => {
  const rawHeight = read('027_map_pin_height.sql');
  const height = statementsOf(rawHeight);

  it('adds one nullable column with the bounds of the others, and can be run again', () => {
    expect(height).toContain(
      'alter table public.map_pinned_notes add column if not exists world_z double precision;');
    expect(height).toContain('check (world_z between -1000 and 1000)');
    // The check has no "if not exists" of its own.
    expect(height).toMatch(/if not exists \( select 1 from pg_catalog\.pg_constraint .*?add constraint/);
    expect(height).not.toMatch(/\b(drop|update public|delete from|truncate|begin;|commit;|not null)\b/);
  });

  it('grants that column to signed-in players, and changes no other access', () => {
    expect(height.match(/\b(grant|revoke)\b[^;]*;/g)).toEqual([
      'grant insert (world_z), update (world_z) on public.map_pinned_notes to authenticated;',
    ]);
    expect(height).not.toMatch(/\b(policy|trigger|function|security|publication|replica)\b/);
  });

  it('contains no personal data, emails, or project secrets', () => {
    expect(rawHeight).not.toMatch(
      /[\w.+-]+@[\w-]+\.\w+|\.supabase\.co|eyJ[A-Za-z0-9_-]{10}|[0-9a-f]{8}-[0-9a-f]{4}-/i);
  });
});

// ---------------------------------------------------------------------------
// 2. Proxy Allowlist & Strict Zod Validation
// ---------------------------------------------------------------------------

describe('Supabase proxy — map_pinned_notes & award_pin_created', () => {
  it('allows select, insert, update, delete on map_pinned_notes', async () => {
    answer(
      { body: [] },
      { body: [{ id: pinId }] },
      { body: [{ id: pinId }] },
      { body: [{ id: pinId }] },
    );

    expect(
      (
        await post({
          action: 'rest',
          method: 'select',
          table: 'map_pinned_notes',
          filters: [{ column: 'space_id', op: 'eq', value: spaceId }],
        })
      ).status,
    ).toBe(200);
    expect(sent(0).url).toBe(
      `${upstream}/rest/v1/map_pinned_notes?select=*&limit=1000&space_id=eq.${spaceId}`,
    );

    expect(
      (
        await post({
          action: 'rest',
          method: 'insert',
          table: 'map_pinned_notes',
          values: {
            id: pinId,
            space_id: spaceId,
            user_id: userId,
            world_x: 12.5,
            world_y: 14.25,
            world_z: 4.899,
            text: 'Pinning a note here!',
          },
        })
      ).status,
    ).toBe(200);
    expect(sent(1).body).toMatchObject({ world_x: 12.5, world_y: 14.25, world_z: 4.899 });

    expect(
      (
        await post({
          action: 'rest',
          method: 'update',
          table: 'map_pinned_notes',
          values: { text: 'Updated pinned note' },
          filters: [{ column: 'id', op: 'eq', value: pinId }],
        })
      ).status,
    ).toBe(200);
    expect(sent(2).body).toEqual({ text: 'Updated pinned note' });

    expect(
      (
        await post({
          action: 'rest',
          method: 'delete',
          table: 'map_pinned_notes',
          filters: [{ column: 'id', op: 'eq', value: pinId }],
        })
      ).status,
    ).toBe(200);
  });

  it('forwards valid award_pin_created RPC through the browser client wrapper', async () => {
    connectClient();
    answer(
      { body: [{ awarded: true, balance: 11 }] },
      { body: [{ awarded: false, balance: 11 }] },
    );

    const first = await awardPinCreated(spaceId, pinId);
    expect(first).toEqual({ awarded: true, balance: 11 });
    expect(sent(0)).toMatchObject({
      method: 'POST',
      url: `${upstream}/rest/v1/rpc/award_pin_created`,
      body: { p_space_id: spaceId, p_pin_id: pinId },
    });

    const second = await awardPinCreated(spaceId, pinId);
    expect(second).toEqual({ awarded: false, balance: 11 });
  });

  it.each([
    ['non-UUID p_space_id', { name: 'award_pin_created', args: { p_space_id: 'bad', p_pin_id: pinId } }],
    ['non-UUID p_pin_id', { name: 'award_pin_created', args: { p_space_id: spaceId, p_pin_id: '123' } }],
    ['missing p_pin_id', { name: 'award_pin_created', args: { p_space_id: spaceId } }],
    ['extra unknown arg', { name: 'award_pin_created', args: { p_space_id: spaceId, p_pin_id: pinId, p_delta: 99 } }],
  ])('rejects award_pin_created with %s before touching Supabase', async (_label, payload) => {
    const response = await post({ action: 'rpc', ...payload });
    expect(response.status).toBe(400);
    expect(network).not.toHaveBeenCalled();
  });
});
