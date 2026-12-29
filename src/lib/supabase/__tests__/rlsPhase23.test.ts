import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(path.resolve(process.cwd(), file), 'utf8');
const raw = read('supabase/migrations/003_pets_and_life_modules.sql');
const sql = raw
  .replace(/--.*$/gm, '')
  .replace(/\s+/g, ' ')
  .toLowerCase();
const route = read('app/api/supabase/route.ts');

const LIFE_TABLES = [
  'daily_checkins', 'gym_sessions', 'project_goals', 'trips', 'journal_entries', 'cycle_logs',
];
const MEMBER = 'public.is_space_member(space_id)';
const OWNER = '(select auth.uid()) = user_id';

const all = (pattern: RegExp) => [...sql.matchAll(pattern)];
const policies = all(/create policy (\w+) on public\.(\w+) for (\w+) to (\w+) ([^;]+);/g).map(
  ([, name, table, command, role, body]) => ({
    name: name!, table: table!, command: command!, role: role!, body: body!,
  }),
);
const policy = (table: string, command: string) =>
  policies.find((item) => item.table === table && item.command === command)!.body;
const tableBody = (table: string) =>
  sql.match(new RegExp(`create table if not exists public\\.${table} \\((.*?)\\);`))![1]!;
const grants = (table: string) =>
  all(/grant ([^;]+?) on public\.(\w+) to authenticated;/g)
    .filter((match) => match[2] === table)
    .map((match) => match[1]!);

describe('003 can be run again', () => {
  it('creates and alters only what is missing', () => {
    expect(all(/create table (?!if not exists)/g)).toEqual([]);
    expect(all(/create (?:unique )?index (?!if not exists)/g)).toEqual([]);
    expect(all(/add column (?!if not exists)/g)).toEqual([]);
    expect(all(/create function/g)).toEqual([]);
    expect(sql).not.toMatch(/drop (table|column)/);
  });

  it('drops every policy and trigger right before creating it', () => {
    expect(policies).toHaveLength(all(/create policy/g).length);
    for (const { name, table } of policies) {
      expect(sql).toContain(`drop policy if exists ${name} on public.${table}; create policy ${name} on`);
    }
    const triggers = all(/create trigger (\w+) before update on public\.(\w+)/g);
    expect(triggers.map((match) => match[2]).sort()).toEqual([...LIFE_TABLES].sort());
    for (const [, name, table] of triggers) {
      expect(sql).toContain(`drop trigger if exists ${name} on public.${table}; create trigger ${name}`);
    }
  });
});

describe('pets', () => {
  it.each([
    ['world_id', 'uuid references public.worlds(id) on delete set null'],
    ['species', "text not null default 'cat' check (species in ('cat', 'dog', 'bunny', 'fox', 'shiba', 'owl'))"],
    ['variant', "text not null default 'classic' check (char_length(variant) between 1 and 40)"],
    ['x', 'numeric(6,2) not null default 23.6'],
    ['y', 'numeric(6,2) not null default 17.8'],
    ['mood', "text not null default 'happy' check (mood in ('happy', 'playful', 'sleepy', 'curious', 'loved'))"],
    ['energy', 'int not null default 80 check (energy between 0 and 100)'],
    ['last_petted_at', 'timestamptz'],
    ['created_by', 'uuid references public.profiles(id) on delete set null'],
  ])('adds %s', (column, type) => {
    expect(sql).toContain(`alter table public.pets add column if not exists ${column} ${type};`);
    const [insert, update] = grants('pets');
    expect(insert).toMatch(new RegExp(`^insert \\(.*\\b${column}\\b.*\\)$`));
    expect(update).toMatch(new RegExp(`^update \\(.*\\b${column}\\b.*\\)$`));
  });

  it('lets species_id be left out, and leaves the policies of 001 alone', () => {
    expect(sql).toContain("alter table public.pets alter column species_id set default 'cat'");
    expect(sql).not.toMatch(/policy \w+ on public\.pets/);
    expect(sql).not.toContain('disable row level security');
  });
});

describe('life modules', () => {
  it('creates exactly the six tables', () => {
    expect(all(/create table if not exists public\.(\w+)/g).map((match) => match[1]).sort()).toEqual(
      [...LIFE_TABLES].sort());
  });

  it.each(LIFE_TABLES)('%s has RLS, no default grants and one policy per command', (table) => {
    expect(sql).toContain(`alter table public.${table} enable row level security;`);
    expect(sql.match(/revoke all on (public\.daily_checkins[^;]+) from public, anon, authenticated;/)![1])
      .toContain(`public.${table}`);
    expect(sql.match(/grant all on (public\.daily_checkins[^;]+) to service_role;/)![1])
      .toContain(`public.${table}`);
    const own = policies.filter((item) => item.table === table);
    expect(own.map((item) => item.command).sort()).toEqual(['delete', 'insert', 'select', 'update']);
    for (const { role, command, body } of own) {
      expect(role).toBe('authenticated');
      expect(body).toContain('(select auth.uid())');
      expect(body).not.toMatch(/(using|check) \(true\)/);
      if (command === 'insert' || command === 'update') expect(body).toContain('with check');
    }
  });

  it.each(LIFE_TABLES)('%s grants single columns, and none that say whose row it is', (table) => {
    const [read, insert, update, ...rest] = grants(table);
    expect(read).toBe('select, delete');
    expect(insert).toMatch(/^insert \([^)]+\)$/);
    expect(update).toMatch(/^update \([^)]+\)$/);
    expect(rest).toEqual([]);
    expect(insert).not.toMatch(/created_at|updated_at/);
    expect(update).not.toMatch(/\bid\b|user_id|created_by|created_at|updated_at/);
  });

  it('never calls auth.uid() outside a scalar subquery', () => {
    expect(sql.replaceAll('(select auth.uid())', '')).not.toContain('auth.uid()');
  });

  it('allows one check-in per person and day', () => {
    expect(tableBody('daily_checkins')).toContain('unique (space_id, user_id, checkin_date)');
  });

  it.each(['daily_checkins', 'project_goals'])('Tier 2: %s is read by the partner only when shared', (table) => {
    expect(tableBody(table)).toContain('shared_with_partner boolean not null default true');
    expect(policy(table, 'select')).toBe(
      `using (${MEMBER} and (${OWNER} or shared_with_partner = true))`);
  });

  it('gym sessions are read by both players', () => {
    expect(policy('gym_sessions', 'select')).toBe(`using ((select auth.uid()) is not null and ${MEMBER})`);
  });

  it.each(['daily_checkins', 'project_goals', 'gym_sessions'])('only the owner writes %s', (table) => {
    const rule = `(${OWNER} and ${MEMBER})`;
    expect(policy(table, 'insert')).toBe(`with check ${rule}`);
    expect(policy(table, 'update')).toBe(`using ${rule} with check ${rule}`);
    expect(policy(table, 'delete')).toBe(`using ${rule}`);
  });

  it('Tier 1: trips belong to the space, and authorship cannot be forged', () => {
    for (const { body } of policies.filter((item) => item.table === 'trips')) expect(body).toContain(MEMBER);
    expect(policy('trips', 'insert')).toContain('created_by = (select auth.uid())');
  });

  it.each(['journal_entries', 'cycle_logs'])('Tier 3: %s is strictly owner-only', (table) => {
    expect(policy(table, 'select')).toBe(`using (${OWNER})`);
    expect(policy(table, 'insert')).toBe(`with check (${OWNER})`);
    expect(policy(table, 'update')).toBe(`using (${OWNER}) with check (${OWNER})`);
    expect(policy(table, 'delete')).toBe(`using (${OWNER})`);
    for (const { body } of policies.filter((item) => item.table === table)) {
      expect(body).not.toMatch(/is_space_member|shares_space_with|space_id|share/);
    }
  });

  it('gives the journal no tie to a space, and cycle sharing starts off', () => {
    expect(tableBody('journal_entries')).not.toMatch(/space|share/);
    expect(tableBody('cycle_logs')).toContain('share_phase_summary boolean not null default false');
  });
});

describe('get_partner_cycle_phase_summary', () => {
  const [, header, body] = sql.match(
    /create or replace function public\.get_partner_cycle_phase_summary(.*?)\$\$(.*?)\$\$;/)!;

  it('returns two dates and nothing else', () => {
    expect(header).toContain('returns table (start_date date, end_date date)');
    expect(body).toMatch(/^ select latest\.start_date, latest\.end_date from/);
    expect(body).not.toMatch(/notes|symptoms|flow_level/);
  });

  it('answers members only, and lets the latest log decide', () => {
    expect(header).toContain('security definer set search_path = public');
    expect(body).toContain('public.is_space_member(p_space_id)');
    expect(body).toContain('c.user_id <> (select auth.uid())');
    // Filtering inside would bring up an older, shared log.
    expect(body).toMatch(/limit 1 \) latest where latest\.share_phase_summary = true/);
    expect(sql).toContain(
      'revoke all on function public.get_partner_cycle_phase_summary(uuid) from public, anon, authenticated;');
    expect(sql).toContain(
      'grant execute on function public.get_partner_cycle_phase_summary(uuid) to authenticated;');
  });
});

describe('proxy', () => {
  const WRITABLE_LIFE_TABLES = LIFE_TABLES.filter((table) => table !== 'gym_sessions');

  it.each([...WRITABLE_LIFE_TABLES, 'world_placements'])('lists %s with all four operations', (table) => {
    expect(route).toContain(`${table}: ['select', 'insert', 'update', 'delete'],`);
  });

  it('restricts pets in the generic proxy to select and update (adoptions and deaths use RPCs)', () => {
    expect(route).toContain("pets: ['select', 'update'],");
  });

  it('keeps gym_sessions read-only in the generic life proxy', () => {
    expect(route).toContain("gym_sessions: ['select'],");
  });

  it('forwards the cycle summary for one space only', () => {
    expect(route).toMatch(
      /z\.literal\('get_partner_cycle_phase_summary'\),\s+args: z\.strictObject\(\{ p_space_id: z\.uuid\(\) \}\)/);
  });
});

it('contains no personal data or project identifiers', () => {
  expect(raw).not.toMatch(/[\w.+-]+@[\w-]+\.\w+|\.supabase\.co|eyJ[A-Za-z0-9_-]{10}/);
});
