import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const load = (name: string) =>
  readFileSync(path.resolve(process.cwd(), 'supabase/migrations', name), 'utf8');
const raw = load('001_core_spaces_worlds.sql') + load('002_passkeys_auth.sql');
const sql = raw
  .replace(/--.*$/gm, '')
  .replace(/\s+/g, ' ')
  .toLowerCase();

const all = (pattern: RegExp) => [...sql.matchAll(pattern)];
const tables = all(/create table public\.(\w+)/g).map((match) => match[1]!);
const policies = all(/create policy (\w+) on public\.(\w+) for (\w+) to (\w+) ([^;]+);/g).map(
  ([, name, table, command, role, body]) => ({
    name: name!,
    table: table!,
    command: command!,
    role: role!,
    body: body!,
  }),
);
const functions = all(/create or replace function public\.(\w+)\s?\(.*?\$\$.*?\$\$;/g).map((match) => ({
  name: match[1]!,
  header: match[0].split('$$')[0]!,
  body: match[0].split('$$')[1]!,
}));

const commands = (table: string) =>
  policies
    .filter((policy) => policy.table === table)
    .map((policy) => policy.command)
    .sort();
const policy = (table: string, command: string) =>
  policies.find((item) => item.table === table && item.command === command)!.body;
/** Everything granted to `authenticated` on one table, e.g. "update (name)". */
const grants = (table: string) =>
  all(/grant ([^;]+?) on public\.(\w+) to authenticated;/g)
    .filter((match) => match[2] === table)
    .map((match) => match[1]!)
    .join('; ');

describe('row-level security baseline', () => {
  it('creates exactly the expected tables', () => {
    expect([...tables].sort()).toEqual(
      [
        'coin_ledger',
        'passkey_credentials',
        'pets',
        'profiles',
        'room_messages',
        'space_members',
        'spaces',
        'wardrobe_state',
        'webauthn_challenges',
        'world_placements',
        'worlds',
      ].sort(),
    );
  });

  it.each(tables)('enables RLS on %s and revokes the default grants', (table) => {
    expect(sql).toContain(`alter table public.${table} enable row level security;`);
    const revoked = all(/revoke all on (public\.[^;]+?) from public, anon, authenticated;/g)
      .map((match) => match[1])
      .join(', ');
    expect(revoked).toMatch(new RegExp(`public\\.${table}\\b`));
  });

  it('parses every policy, each one scoped to authenticated players', () => {
    expect(policies).toHaveLength(all(/create policy/g).length);
    for (const { role, command } of policies) {
      expect(role).toBe('authenticated');
      expect(command).not.toBe('all');
    }
  });

  it.each(policies.map((item) => [item.name, item.body]))(
    'policy %s checks (select auth.uid())',
    (_name, body) => {
      expect(body).toContain('(select auth.uid())');
      expect(body).not.toMatch(/(using|check) \(true\)/);
    },
  );

  it('never calls auth.uid() outside a scalar subquery', () => {
    expect(sql.replaceAll('(select auth.uid())', '')).not.toContain('auth.uid()');
  });

  it('checks the new row in every INSERT and UPDATE policy', () => {
    for (const { command, body } of policies) {
      if (command === 'insert' || command === 'update') expect(body).toContain('with check');
    }
  });
});

describe('functions', () => {
  it('locks search_path everywhere, and every RPC is SECURITY DEFINER', () => {
    expect(functions).toHaveLength(all(/create (or replace )?function/g).length);
    for (const { name, header } of functions) {
      expect(header).toContain('set search_path = public');
      if (name !== 'touch_updated_at') expect(header).toContain('security definer');
    }
  });

  it('schema-qualifies every table that a function touches', () => {
    for (const { body } of functions) {
      for (const [, target] of body.matchAll(/(?<!distinct )\b(?:from|join|into|update) ([a-z_.]+)/g)) {
        if (target === 'set' || target!.startsWith('v_')) continue;
        expect(target).toMatch(/^public\./);
      }
    }
  });

  it('revokes default execution and lets anon call only keep_alive', () => {
    const revoked = all(/revoke all on function ([^;]+) from public, anon, authenticated;/g)
      .map((match) => match[1])
      .join(' ');
    for (const { name } of functions) expect(revoked).toContain(`public.${name}(`);
    const anon = all(/grant ([^;]+?) to ([^;]+);/g).filter((match) => /\banon\b/.test(match[2]!));
    expect(anon.map((match) => match[1])).toEqual(['execute on function public.keep_alive()']);
  });

  it('seeds the default atrium idempotently', () => {
    const { body } = functions.find((item) => item.name === 'ensure_player_bootstrap')!;
    for (const text of ['university-coffee-atrium', 'shell_hybrid', 'university_coffee_atrium_v1', '24, 20']) {
      expect(body).toContain(text);
    }
    expect(body).toContain('pg_advisory_xact_lock');
    expect(body).toContain('if not exists (select 1 from public.world_placements');
  });

  it('seeds only items and stations from the art manifest', () => {
    const manifest = JSON.parse(
      readFileSync(path.resolve(process.cwd(), 'tools/art-pipeline/manifest.json'), 'utf8'),
    ) as { furniture: { id: string; stationModule?: string; footprint: { w: number; d: number } }[] };
    const seeds = all(/\('(\w+)', (\d+), (\d+), [\d.]+, (?:'(\w+)'|null)\)/g);
    expect(seeds.length).toBeGreaterThan(0);
    for (const [, item, x, y, station] of seeds) {
      const entry = manifest.furniture.find((candidate) => candidate.id === item);
      expect(entry, item).toBeDefined();
      expect(station).toBe(entry!.stationModule);
      expect(Number(x) + entry!.footprint.w).toBeLessThanOrEqual(24);
      expect(Number(y) + entry!.footprint.d).toBeLessThanOrEqual(20);
    }
  });
});

describe('tier boundaries', () => {
  it.each(['worlds', 'world_placements', 'pets', 'room_messages'])(
    'Tier 1: %s is limited to space members',
    (table) => {
      expect(policy(table, 'select')).toContain('public.is_space_member(space_id)');
      expect(policy(table, 'insert')).toContain('public.is_space_member(space_id)');
    },
  );

  it('Tier 1: any space member reads, creates and updates every wardrobe in the space', () => {
    const member = 'public.is_space_member(space_id)';
    expect(commands('wardrobe_state')).toEqual(['insert', 'select', 'update']);
    expect(policy('wardrobe_state', 'select')).toContain(member);
    expect(policy('wardrobe_state', 'insert')).toBe(
      `with check ((select auth.uid()) is not null and ${member})`,
    );
    const [using, check] = policy('wardrobe_state', 'update').split(' with check ');
    expect(using).toBe(`using (user_id = (select auth.uid()) or ${member})`);
    expect(check).toBe(`((select auth.uid()) is not null and ${member})`);
    expect(grants('wardrobe_state')).toBe(
      'select; insert (space_id, user_id, equipped, presets); update (space_id, equipped, presets)',
    );
  });

  it('keeps every wardrobe tied to a real membership of its space', () => {
    expect(sql).toMatch(
      /create table public\.wardrobe_state \([^;]*foreign key \(space_id, user_id\) references public\.space_members \(space_id, user_id\)/,
    );
  });

  it('lets each member update only the nickname on their own membership', () => {
    expect(sql).toMatch(
      /create table public\.space_members \([^;]*partner_nickname text check \(partner_nickname is null or char_length\(btrim\(partner_nickname\)\) between 1 and 40\)/,
    );
    expect(grants('space_members')).toBe('select, delete; update (partner_nickname)');
    expect(policy('space_members', 'update')).toBe(
      'using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))',
    );
  });

  it('Tier 1: authorship cannot be forged', () => {
    expect(policy('room_messages', 'insert')).toContain('sender_id = (select auth.uid())');
    expect(policy('world_placements', 'insert')).toContain('placed_by = (select auth.uid())');
  });

  it.each(['coin_ledger', 'passkey_credentials'])('Tier 3: %s is strictly owner-only', (table) => {
    for (const { body } of policies.filter((item) => item.table === table)) {
      expect(body).toBe('using (user_id = (select auth.uid()))');
    }
  });

  it('keeps privileged writes away from clients', () => {
    expect(commands('coin_ledger')).toEqual(['select']);
    expect(commands('passkey_credentials')).toEqual(['delete', 'select']);
    expect(commands('space_members')).toEqual(['delete', 'select', 'update']);
    expect(commands('webauthn_challenges')).toEqual([]);
    expect(grants('webauthn_challenges')).toBe('');
    expect(grants('passkey_credentials')).toBe('select, delete');
    expect(grants('coin_ledger')).toBe('select');
    expect(grants('profiles')).not.toContain('coins');
    expect(grants('wardrobe_state')).not.toContain('unlocked_items');
    expect(grants('worlds')).not.toContain('is_default');
  });

  it('ties child rows to a world in the same space', () => {
    expect(all(/foreign key \(world_id, space_id\) references public\.worlds \(id, space_id\)/g)).toHaveLength(2);
    expect(sql).toContain('foreign key (portal_target_world_id, space_id)');
    expect(sql).toContain('foreign key (home_world_id, space_id)');
  });
});

describe('public repository hygiene', () => {
  it('contains no v1 roles, personal data or project identifiers', () => {
    expect(raw).not.toMatch(/app_role|app_metadata|require_player|'admin'|\bhq-|christmas|warsaw/i);
    expect(raw).not.toMatch(/[\w.+-]+@[\w-]+\.\w+/);
    expect(raw).not.toMatch(/\.supabase\.co|eyJ[A-Za-z0-9_-]{10}|sb_secret|sb_publishable/);
  });
});
