import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(path.resolve(process.cwd(), file), 'utf8');
const raw = read('supabase/migrations/010_ephemeral_moods.sql');
const sql = raw
  .replace(/--.*$/gm, '')
  .replace(/\s+/g, ' ')
  .toLowerCase();
const route = read('app/api/supabase/route.ts');

const all = (pattern: RegExp) => [...sql.matchAll(pattern)];

const functions = all(
  /create or replace function public\.(\w+)\s*\(([\s\S]*?)\)\s*returns([\s\S]*?)as \$function\$([\s\S]*?)\$function\$;/g,
).map((match) => ({
  name: match[1]!,
  args: match[2]!,
  header: match[3]!,
  body: match[4]!,
}));

const fn = (name: string) => functions.find((item) => item.name === name)!;

describe('010_ephemeral_moods schema, idempotency & Realtime setup', () => {
  it('uses idempotent DDL statements throughout with explicit constraint names', () => {
    expect(all(/create table (?!if not exists)/g)).toEqual([]);
    expect(all(/create (?:unique )?index (?!if not exists)/g)).toEqual([]);
    expect(all(/create function/g)).toEqual([]);
    expect(sql).not.toMatch(/drop (table|column)/);
    expect(sql).toContain('constraint ephemeral_moods_pkey primary key (space_id, user_id)');
    expect(sql).toContain('constraint ephemeral_moods_membership_fkey');
    expect(sql).toContain('constraint ephemeral_mood_events_pkey primary key (space_id, event_kind, event_id)');
    expect(sql).toContain('drop trigger if exists ephemeral_moods_touch on public.ephemeral_moods;');
  });

  it('enables REPLICA IDENTITY FULL and guards supabase_realtime publication membership', () => {
    expect(sql).toContain('alter table public.ephemeral_moods replica identity full;');
    expect(sql).toContain("from pg_catalog.pg_publication where pubname = 'supabase_realtime'");
    expect(sql).toContain(
      "from pg_catalog.pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'ephemeral_moods'",
    );
    expect(sql).toContain('alter publication supabase_realtime add table public.ephemeral_moods');
  });

  it('never uses column-list ON CONFLICT (...) anywhere in the migration', () => {
    // Prevents PL/pgSQL output-column ambiguity regressions (LIT-93 / 008).
    expect(all(/on conflict\s*\(/g)).toEqual([]);
    expect(all(/on conflict on constraint (ephemeral_moods_pkey|ephemeral_mood_events_pkey)/g).length).toBeGreaterThanOrEqual(5);
  });
});

describe('010_ephemeral_moods RLS, grants & SECURITY DEFINER safety', () => {
  it('enables RLS on both tables, revokes direct write grants, and enforces non-anonymous membership SELECT', () => {
    expect(sql).toContain('alter table public.ephemeral_moods enable row level security;');
    expect(sql).toContain('alter table public.ephemeral_mood_events enable row level security;');
    expect(sql).toContain(
      'revoke all on table public.ephemeral_moods, public.ephemeral_mood_events from public, anon, authenticated;',
    );
    expect(sql).toContain('grant select on public.ephemeral_moods to authenticated;');
    expect(sql).not.toMatch(/grant\s+(insert|update|delete)[^;]*ephemeral_moods[^;]*authenticated/);
    expect(sql).not.toMatch(/grant[^;]*ephemeral_mood_events[^;]*authenticated/);

    expect(sql).toContain(
      'drop policy if exists ephemeral_moods_identified_user on public.ephemeral_moods; create policy ephemeral_moods_identified_user on public.ephemeral_moods as restrictive for all to authenticated',
    );
    expect(sql).toContain(
      'drop policy if exists ephemeral_moods_select on public.ephemeral_moods; create policy ephemeral_moods_select on public.ephemeral_moods for select to authenticated using (public.is_space_member(ephemeral_moods.space_id));',
    );
  });

  it('wraps every auth.uid() and auth.jwt() call in a scalar subquery', () => {
    expect(sql.replaceAll('(select auth.uid())', '')).not.toContain('auth.uid()');
    expect(sql.replaceAll('(select auth.jwt())', '')).not.toContain('auth.jwt()');
  });

  it('defines all 4 client RPCs as SECURITY DEFINER with empty search_path and out_-prefixed RETURNS TABLE columns', () => {
    const rpcNames = [
      'get_space_ephemeral_moods',
      'set_ephemeral_mood',
      'record_kiss_ephemeral_mood',
      'record_pet_ephemeral_mood',
    ];

    for (const name of rpcNames) {
      const target = fn(name);
      expect(target, `missing RPC ${name}`).toBeDefined();
      expect(target.header).toContain('security definer');
      expect(target.header).toContain("set search_path = ''");
      expect(target.body).toContain('(select auth.uid())');
      expect(target.body).toContain('(select auth.jwt())');
      expect(target.body).toContain("'is_anonymous'");

      const tableCols = target.header.match(/table\s*\(([\s\S]*?)\)/)?.[1] ?? '';
      const colNames = tableCols
        .split(',')
        .map((part) => part.trim().split(/\s+/)[0])
        .filter(Boolean);
      expect(colNames.length).toBeGreaterThan(0);
      for (const col of colNames) {
        expect(col, `${name} return column ${col} must be out_-prefixed`).toMatch(/^out_/);
      }
    }
  });

  it('validates profiles.timezone against pg_timezone_names with UTC fallback', () => {
    const tzFn = fn('safe_local_timezone');
    expect(tzFn).toBeDefined();
    expect(tzFn.header).toContain("set search_path = ''");
    expect(tzFn.body).toContain('pg_catalog.pg_timezone_names');
    expect(tzFn.body).toContain("'utc'");

    const dateFn = fn('safe_local_date');
    expect(dateFn).toBeDefined();
    expect(dateFn.header).toContain("set search_path = ''");
    expect(dateFn.body).toContain('public.safe_local_timezone');
  });

  it('mirrors the approved kiss ladder (💓 at 7-9, 🔞 at 10, spicy cycle at 11+) in SQL', () => {
    const ladderFn = fn('kiss_streak_emoji');
    expect(ladderFn).toBeDefined();
    expect(ladderFn.header).toContain("set search_path = ''");
    expect(raw).toContain("return '😚';");
    expect(raw).toContain("return '🥰';");
    expect(raw).toContain("return '😘';");
    expect(raw).toContain("return '💓';");
    expect(raw).toContain("return '🔞';");
    expect(raw).toContain("array['🌶️', '🍑', '🍆', '🔥', '💦']");
    expect(raw).not.toContain('🥵');
  });

  it('applies Section 9 pet RPC fixes: stale-day reset before counting and strict 3-min window', () => {
    const petRpc = fn('record_pet_ephemeral_mood');
    expect(petRpc.body).toContain('v_cur.mood_date < v_today');
    expect(petRpc.body).toContain('v_base_emoji := null;');
    expect(petRpc.body).toContain("v_base_source := 'manual';");
    expect(petRpc.body).toContain('v_base_kiss_streak := 0;');
    expect(petRpc.body).toContain('v_base_locked_at := null;');
    // Strict 3-minute window: keeps v_base_pet_window_expires_at when incrementing inside window.
    expect(petRpc.body).toContain('v_next_pet_window_expires_at := v_base_pet_window_expires_at;');
    expect(petRpc.body).toContain('v_next_pet_window_expires_at := v_now + v_window;');
    // Advisory lock + event deduplication + living pet check.
    expect(petRpc.body).toContain('pg_catalog.pg_advisory_xact_lock');
    expect(petRpc.body).toContain('pet.dying_at is null');
    expect(petRpc.body).toContain('on conflict on constraint ephemeral_mood_events_pkey do nothing');
  });

  it('grants execute only on the 4 client RPCs to authenticated and service_role (never anon or helpers)', () => {
    expect(sql).toContain('revoke all on function public.safe_local_timezone(text)');
    expect(sql).toContain('grant execute on function public.get_space_ephemeral_moods(uuid), public.set_ephemeral_mood(uuid, text), public.record_kiss_ephemeral_mood(uuid, uuid, text), public.record_pet_ephemeral_mood(uuid, uuid, text) to authenticated, service_role;');
    expect(sql).not.toMatch(/grant execute[^;]*\banon\b/);
    expect(sql).not.toMatch(/grant execute[^;]*(safe_local_date|safe_local_timezone|kiss_streak_emoji)/);
  });
});

describe('API proxy allowlist & hygiene for ephemeral moods', () => {
  it('allowlists all 4 RPCs with strict Zod schemas and withholds direct table writes', () => {
    expect(route).toMatch(
      /name: z\.literal\('get_space_ephemeral_moods'\),\s+args: z\.strictObject\(\{\s+p_space_id: z\.uuid\(\),\s+\}\)/,
    );
    expect(route).toMatch(
      /name: z\.literal\('set_ephemeral_mood'\),\s+args: z\.strictObject\(\{\s+p_space_id: z\.uuid\(\),\s+p_emoji: z\.string\(\)\.max\(32\)\.nullable\(\)\.optional\(\),\s+\}\)/,
    );
    expect(route).toMatch(
      /name: z\.literal\('record_kiss_ephemeral_mood'\),\s+args: z\.strictObject\(\{\s+p_space_id: z\.uuid\(\),\s+p_target_user_id: z\.uuid\(\),\s+p_event_id: z\.string\(\)\.trim\(\)\.min\(1\)\.max\(128\),\s+\}\)/,
    );
    expect(route).toMatch(
      /name: z\.literal\('record_pet_ephemeral_mood'\),\s+args: z\.strictObject\(\{\s+p_space_id: z\.uuid\(\),\s+p_pet_id: z\.uuid\(\),\s+p_event_id: z\.string\(\)\.trim\(\)\.min\(1\)\.max\(128\),\s+\}\)/,
    );
    expect(route).not.toMatch(/ephemeral_moods:\s*\[/);
    expect(route).not.toMatch(/ephemeral_mood_events:\s*\[/);
  });

  it('contains no personal identifiers, emails, or project URLs in migration 010', () => {
    expect(raw).not.toMatch(
      /[\w.+-]+@[\w-]+\.\w+|\.supabase\.co|eyJ[A-Za-z0-9_-]{10}|sb_secret|sb_publishable/,
    );
  });
});
