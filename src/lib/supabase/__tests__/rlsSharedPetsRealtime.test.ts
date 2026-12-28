import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(path.resolve(process.cwd(), file), 'utf8');
const raw = read('supabase/migrations/006_shared_pets_realtime.sql');
const sql = raw
  .replace(/--.*$/gm, '')
  .replace(/\s+/g, ' ')
  .toLowerCase();
const route = read('app/api/supabase/route.ts');

const all = (pattern: RegExp) => [...sql.matchAll(pattern)];

const policies = all(/create policy (\w+) on public\.(\w+) for (\w+) to (\w+) ([^;]+);/g).map(
  ([, name, table, command, role, body]) => ({
    name: name!,
    table: table!,
    command: command!,
    role: role!,
    body: body!,
  }),
);
const policy = (command: string) =>
  policies.find((item) => item.table === 'pets' && item.command === command)!;

const functions = all(
  /create or replace function public\.(\w+)\s?\([\s\S]*?\$\$([\s\S]*?)\$\$;/g,
).map((match) => ({
  name: match[1]!,
  header: match[0].split('$$')[0]!,
  body: match[2]!,
}));

describe('006_shared_pets_realtime migration idempotency & schema', () => {
  it('uses idempotent DDL statements throughout', () => {
    expect(all(/create sequence (?!if not exists)/g)).toEqual([]);
    expect(all(/create (?:unique )?index (?!if not exists)/g)).toEqual([]);
    expect(all(/add column (?!if not exists)/g)).toEqual([]);
    expect(all(/create function/g)).toEqual([]);
    expect(sql).not.toMatch(/drop (table|column)/);
    expect(sql).toContain('create sequence if not exists public.pet_death_seq;');
  });

  it('adds all soft-death and updated_at columns to public.pets', () => {
    for (const column of [
      'updated_at',
      'dying_at',
      'death_reason',
      'killed_by',
      'death_x',
      'death_y',
      'death_seq',
    ]) {
      expect(sql).toMatch(new RegExp(`add column if not exists ${column}\\b`));
    }
    expect(sql).toContain("conname = 'pets_death_reason_check'");
    expect(sql).toContain("conname = 'pets_dying_consistency_check'");
    expect(sql).toContain(
      'drop trigger if exists pets_touch on public.pets; create trigger pets_touch before update on public.pets',
    );
  });

  it('enables REPLICA IDENTITY FULL and guards supabase_realtime publication membership', () => {
    expect(sql).toContain('alter table public.pets replica identity full;');
    expect(sql).toContain("select 1 from pg_publication where pubname = 'supabase_realtime'");
    expect(sql).toContain(
      "from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'pets'",
    );
    expect(sql).toContain('alter publication supabase_realtime add table public.pets;');
  });

  it('never grants sequence usage or death-column write privileges to clients', () => {
    expect(sql).toContain('revoke all on sequence public.pet_death_seq from public, anon, authenticated;');
    expect(sql).not.toMatch(/grant\s+[^;]*sequence[^;]*pet_death_seq/);
    expect(sql).not.toMatch(/grant\s+(insert|update)[^;]*(dying_at|death_reason|killed_by|death_x|death_y|death_seq|updated_at)/);
    expect(sql).toContain('revoke update (created_by) on public.pets from authenticated;');
  });
});

describe('006_shared_pets_realtime RLS & RPC security', () => {
  it('replaces all 4 pets policies idempotently for authenticated space members', () => {
    expect(policies.map((p) => p.command).sort()).toEqual(['delete', 'insert', 'select', 'update']);
    for (const { name, role, body } of policies) {
      expect(role).toBe('authenticated');
      expect(sql).toContain(`drop policy if exists ${name} on public.pets; create policy ${name} on`);
      expect(body).toContain('(select auth.uid()) is not null');
      expect(body).toContain('public.is_space_member(space_id)');
      expect(body).not.toMatch(/(using|check) \(true\)/);
    }
  });

  it('hardens INSERT/UPDATE to living rows and DELETE to dying rows >= 5s old', () => {
    expect(policy('insert').body).toContain('dying_at is null');
    const [updateUsing, updateCheck] = policy('update').body.split(' with check ');
    expect(updateUsing).toContain('dying_at is null');
    expect(updateCheck).toContain('dying_at is null');
    expect(policy('delete').body).toContain('dying_at is not null');
    expect(policy('delete').body).toContain("dying_at <= now() - interval '5 seconds'");
  });

  it('wraps every auth.uid() and auth.jwt() call in a scalar subquery', () => {
    expect(sql.replaceAll('(select auth.uid())', '')).not.toContain('auth.uid()');
    expect(sql.replaceAll('(select auth.jwt())', '')).not.toContain('auth.jwt()');
  });

  it('defines all three SECURITY DEFINER RPCs with locked search_path, #variable_conflict use_column, and table-qualified column refs', () => {
    expect(functions.map((f) => f.name).sort()).toEqual([
      'begin_pet_death',
      'finalize_pet_death',
      'sweep_stale_pet_deaths',
    ]);

    for (const fn of functions) {
      expect(fn.header).toContain('security definer');
      expect(fn.header).toContain('set search_path = public');
      expect(fn.body.trim()).toMatch(/^#variable_conflict use_column\b/);
      expect(fn.body).toContain('public.is_space_member(');
      expect(fn.body).toContain('public.pets p');
      expect(fn.body).toContain('(select auth.uid())');
      expect(fn.body).toContain('(select auth.jwt())');
    }

    const begin = functions.find((f) => f.name === 'begin_pet_death')!;
    expect(begin.body).toContain("interval '36 hours'");
    expect(begin.body).toContain('where p.id = v_pet.id and p.dying_at is null');
    expect(begin.body).toContain("nextval('public.pet_death_seq')");
    expect(begin.body).toContain("'not_neglected'");
    expect(begin.body).toContain("'already_dying'");
    expect(begin.body).toContain("'claimed'");

    const finalize = functions.find((f) => f.name === 'finalize_pet_death')!;
    expect(finalize.body).toContain('v_min_ms constant int := 5200');
    expect(finalize.body).toContain('delete from public.pets p where p.id = v_pet.id and p.dying_at is not null');

    const sweep = functions.find((f) => f.name === 'sweep_stale_pet_deaths')!;
    expect(sweep.body).toContain("p.dying_at <= v_now - interval '12 seconds'");
  });

  it('revokes public/anon/authenticated defaults and grants execute only to authenticated and service_role', () => {
    expect(sql).toContain(
      'revoke all on function public.begin_pet_death(uuid, text, numeric, numeric), public.finalize_pet_death(uuid), public.sweep_stale_pet_deaths(uuid) from public, anon, authenticated;',
    );
    expect(sql).toContain(
      'grant execute on function public.begin_pet_death(uuid, text, numeric, numeric), public.finalize_pet_death(uuid), public.sweep_stale_pet_deaths(uuid) to authenticated, service_role;',
    );
    expect(sql).not.toMatch(/grant execute[^;]*\banon\b/);
  });
});

describe('API proxy allowlist for pet death RPCs', () => {
  it('allowlists begin_pet_death, finalize_pet_death, and sweep_stale_pet_deaths with strict zod schemas', () => {
    expect(route).toMatch(
      /name: z\.literal\('begin_pet_death'\),\s+args: z\.strictObject\(\{[\s\S]*p_pet_id: z\.uuid\(\),[\s\S]*p_reason: z\.enum\(\['killed', 'neglect'\]\),[\s\S]*p_x: z\.number\(\)\.finite\(\)\.min\(0\)\.max\(64\)\.optional\(\),[\s\S]*p_y: z\.number\(\)\.finite\(\)\.min\(0\)\.max\(64\)\.optional\(\),/,
    );
    expect(route).toMatch(
      /name: z\.literal\('finalize_pet_death'\),\s+args: z\.strictObject\(\{ p_pet_id: z\.uuid\(\) \}\)/,
    );
    expect(route).toMatch(
      /name: z\.literal\('sweep_stale_pet_deaths'\),\s+args: z\.strictObject\(\{ p_space_id: z\.uuid\(\) \}\)/,
    );
  });

  it('contains no personal identifiers, emails, or project URLs in migration 006', () => {
    expect(raw).not.toMatch(/[\w.+-]+@[\w-]+\.\w+|\.supabase\.co|eyJ[A-Za-z0-9_-]{10}|sb_secret|sb_publishable/);
  });
});
