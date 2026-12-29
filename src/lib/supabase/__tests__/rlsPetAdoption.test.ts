import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PET_ADOPTION_COST, PET_ADOPTION_DEATH_SURCHARGE } from '@/lib/petAdoptionCost';

const read = (file: string) => readFileSync(path.resolve(process.cwd(), file), 'utf8');
const raw = read('supabase/migrations/018_pet_adoption_shared_coins.sql');
const sql = raw
  .replace(/--.*$/gm, '')
  .replace(/\s+/g, ' ')
  .toLowerCase();
const raw019 = read('supabase/migrations/019_pet_neglect_death_pricing.sql');
const sql019 = raw019
  .replace(/--.*$/gm, '')
  .replace(/\s+/g, ' ')
  .toLowerCase();
const route = read('app/api/supabase/route.ts');
const gymRoute = read('app/api/gym/route.ts');

const all = (pattern: RegExp, text = sql) => [...text.matchAll(pattern)];

const functions = all(
  /create or replace function public\.(\w+)\s*\(([\s\S]*?)\)\s*returns\s+([^\s]+)([\s\S]*?)\$\$([\s\S]*?)\$\$;/g,
).map((match) => ({
  name: match[1]!,
  args: match[2]!,
  returns: match[3]!,
  attrs: match[4]!,
  body: match[5]!,
}));

const functions019 = all(
  /create or replace function public\.(\w+)\s*\(([\s\S]*?)\)\s*returns\s+(table\s*\([\s\S]*?\)|[^\s]+)([\s\S]*?)\$\$([\s\S]*?)\$\$;/g,
  sql019,
).map((match) => ({
  name: match[1]!,
  args: match[2]!,
  returns: match[3]!,
  attrs: match[4]!,
  body: match[5]!,
}));

describe('018_pet_adoption_shared_coins price parity & migration hygiene', () => {
  it('keeps PET_ADOPTION_COST and PET_ADOPTION_DEATH_SURCHARGE generated in exact sync with SQL', () => {
    const checkOutput = execFileSync(
      process.execPath,
      [path.resolve(process.cwd(), 'scripts/generate-pet-price.mjs'), '--check'],
      { cwd: process.cwd(), encoding: 'utf8' },
    );
    expect(checkOutput).toContain('PET_ADOPTION_COST=20');
    expect(checkOutput).toContain('018_pet_adoption_shared_coins.sql');
    expect(checkOutput).toContain('PET_ADOPTION_DEATH_SURCHARGE=10');
    expect(checkOutput).toContain('019_pet_neglect_death_pricing.sql');
    expect(PET_ADOPTION_COST).toBe(20);
    expect(PET_ADOPTION_DEATH_SURCHARGE).toBe(10);
  });

  it('uses transactional, idempotent DDL without personal data or realtime.messages policies', () => {
    expect(sql.trim().startsWith('begin;')).toBe(true);
    expect(sql.trim().endsWith('commit;')).toBe(true);
    expect(all(/create table (?!if not exists)/g)).toEqual([]);
    expect(all(/create function/g)).toEqual([]);
    expect(sql).not.toMatch(/drop (table|column)/);
    // Constraint: do NOT alter realtime.messages policies or make pet broadcasts private.
    expect(sql).not.toContain('realtime.messages');
    expect(sql).not.toContain('realtime.topic');
    expect(raw).not.toMatch(
      /[\w.+-]+@[\w-]+\.\w+|\.supabase\.co|eyJ[A-Za-z0-9_-]{10}|sb_secret|sb_publishable/,
    );
  });

  it('wraps every auth.uid() and auth.jwt() call in a scalar subquery', () => {
    expect(sql.replaceAll('(select auth.uid())', '')).not.toContain('auth.uid()');
    expect(sql.replaceAll('(select auth.jwt())', '')).not.toContain('auth.jwt()');
  });
});

describe('018_pet_adoption_shared_coins RPC security & privileges', () => {
  it('defines pet_adoption_cost, adopt_pet, award_gym_workout, and bump_space_sync_version with locked empty search_path', () => {
    expect(functions.map((fn) => fn.name).sort()).toEqual([
      'adopt_pet',
      'award_gym_workout',
      'bump_space_sync_version',
      'pet_adoption_cost',
    ]);

    for (const fn of functions) {
      expect(fn.attrs).toContain("set search_path = ''");
    }

    const priceFn = functions.find((fn) => fn.name === 'pet_adoption_cost')!;
    expect(priceFn.attrs).toContain('immutable');
    expect(priceFn.attrs).toContain('security invoker');
    expect(priceFn.body.trim()).toBe('select 20;');

    const adoptFn = functions.find((fn) => fn.name === 'adopt_pet')!;
    expect(adoptFn.returns).toBe('jsonb');
    expect(adoptFn.attrs).toContain('security definer');
    expect(adoptFn.attrs).toContain('volatile');
    expect(adoptFn.body).toContain('public.pet_adoption_cost()');
    expect(adoptFn.body).toContain('public.is_space_member(p_space_id)');
    expect(adoptFn.body).toContain('from public.space_members m');
    expect(adoptFn.body).toContain('for key share');
    expect(adoptFn.body).toContain("pg_catalog.hashtextextended('space_coins:' || p_space_id::text, 0)");
    expect(adoptFn.body).toContain("v_ref := 'pet_adopt:' || p_pet_id::text");
    expect(adoptFn.body).toContain('when unique_violation then');
    expect(adoptFn.body).toContain("'insufficient_coins'");
    expect(adoptFn.body).toContain("'adoption_key_conflict'");
    expect(adoptFn.body).toContain("'price_changed'");
    expect(adoptFn.body).toContain("'invalid_world'");
    // Receipt check must precede price, world, and funds checks.
    expect(adoptFn.body.indexOf('and l.source_ref = v_ref')).toBeLessThan(
      adoptFn.body.indexOf("'price_changed'"),
    );
    expect(adoptFn.body.indexOf("'price_changed'")).toBeLessThan(
      adoptFn.body.indexOf("'insufficient_coins'"),
    );

    const gymFn = functions.find((fn) => fn.name === 'award_gym_workout')!;
    expect(gymFn.returns).toBe('boolean');
    expect(gymFn.attrs).toContain('security definer');
    expect(gymFn.body).toContain('public.is_space_member(p_space_id)');
    expect(gymFn.body).toContain('from public.gym_workout_logs w');
    expect(gymFn.body).toContain('for share');
    expect(gymFn.body).toContain('on conflict (id) do nothing');
    expect(gymFn.body).toContain("pg_catalog.hashtextextended('space_coins:' || p_space_id::text, 0)");

    const bumpFn = functions.find((fn) => fn.name === 'bump_space_sync_version')!;
    expect(bumpFn.returns).toBe('trigger');
    expect(bumpFn.attrs).toContain('security definer');
  });

  it('revokes public/anon/authenticated defaults and grants execute strictly', () => {
    expect(sql).toContain(
      'revoke all on function public.pet_adoption_cost() from public, anon, authenticated;',
    );
    expect(sql).not.toMatch(/grant execute on function public\.pet_adoption_cost/);

    expect(sql).toContain(
      'revoke all on function public.adopt_pet( uuid, uuid, uuid, text, text, text, numeric, numeric, integer ) from public, anon, authenticated;',
    );
    expect(sql).toContain(
      'grant execute on function public.adopt_pet( uuid, uuid, uuid, text, text, text, numeric, numeric, integer ) to authenticated;',
    );

    expect(sql).toContain(
      'revoke all on function public.award_gym_workout(uuid, uuid, integer) from public, anon, authenticated;',
    );
    expect(sql).toContain(
      'grant execute on function public.award_gym_workout(uuid, uuid, integer) to authenticated;',
    );

    expect(sql).toContain(
      'revoke all on function public.bump_space_sync_version() from public, anon, authenticated;',
    );
    expect(sql).not.toMatch(/grant execute on function public\.bump_space_sync_version/);
    expect(sql).not.toMatch(/grant execute[^;]*\banon\b/);
  });
});

describe('018_pet_adoption_shared_coins RLS, column grants, triggers & publication', () => {
  it('hardens public.pets and public.space_currency_ledger grants and policies', () => {
    expect(sql).toContain('revoke all on public.pets from public, anon, authenticated;');
    expect(sql).toContain('grant select on public.pets to authenticated;');
    expect(sql).toContain(
      'grant update (name, variant, x, y, mood, energy, last_petted_at) on public.pets to authenticated;',
    );
    expect(sql).toContain('drop policy if exists pets_insert on public.pets;');
    expect(sql).toContain('drop policy if exists pets_delete on public.pets;');
    expect(sql).toContain('create policy pets_identified_user on public.pets as restrictive for all to authenticated');
    expect(sql).not.toMatch(/grant\s+(insert|delete)[^;]*on public\.pets\b/);

    expect(sql).toContain(
      'revoke all on public.space_currency_ledger from public, anon, authenticated;',
    );
    expect(sql).toContain('grant select on public.space_currency_ledger to authenticated;');
    expect(sql).toContain(
      'drop policy if exists space_currency_ledger_insert on public.space_currency_ledger;',
    );
    expect(sql).toContain(
      'drop policy if exists space_currency_ledger_update on public.space_currency_ledger;',
    );
    expect(sql).toContain(
      'drop policy if exists space_currency_ledger_delete on public.space_currency_ledger;',
    );
    expect(sql).toContain(
      'create policy space_currency_ledger_identified_user on public.space_currency_ledger as restrictive for all to authenticated',
    );
    expect(sql).not.toMatch(/grant\s+(insert|update|delete)[^;]*on public\.space_currency_ledger\b/);
  });

  it('creates public.space_sync_versions with read-only member RLS, triggers, and guarded Realtime publication', () => {
    expect(sql).toContain("stream text not null check (stream in ('coins', 'pet_removals'))");
    expect(sql).toContain('revoke all on public.space_sync_versions from public, anon, authenticated;');
    expect(sql).toContain('grant select on public.space_sync_versions to authenticated;');
    expect(sql).not.toMatch(/grant\s+(insert|update|delete)[^;]*on public\.space_sync_versions\b/);
    expect(sql).toContain('alter table public.space_sync_versions replica identity full;');
    expect(sql).toContain('alter publication supabase_realtime add table public.space_sync_versions');
    expect(sql).toContain('alter publication supabase_realtime add table public.pets');
    expect(sql).not.toContain('add table public.space_currency_ledger');

    // Triggers skip metadata-only updates on space_currency_ledger.
    expect(sql).toContain(
      'after update of delta, space_id on public.space_currency_ledger for each row when (old.delta is distinct from new.delta or old.space_id is distinct from new.space_id)',
    );
    expect(sql).toContain(
      'create trigger pets_sync_delete_trg after delete on public.pets for each row execute function public.bump_space_sync_version()',
    );
  });

  it('wires proxy allowlists safely without direct pet insert/delete or ledger writes', () => {
    expect(route).toContain("pets: ['select', 'update']");
    expect(route).toContain("name: z.literal('adopt_pet')");
    expect(route).toContain("name: z.literal('get_pet_adoption_quote')");
    expect(route).not.toContain('p_expected_cost: PET_ADOPTION_COST');
    expect(route).toContain('p_expected_cost: input.args.p_expected_cost ?? null');
    expect(route).not.toContain('space_currency_ledger:');
    expect(gymRoute).toContain('/rest/v1/rpc/award_gym_workout');
    expect(gymRoute).toContain('/rest/v1/rpc/get_space_coin_balance');
  });
});

describe('019_pet_neglect_death_pricing migration hygiene & security', () => {
  it('is transactional, idempotent, free of personal data, and wraps auth calls in subqueries', () => {
    expect(sql019.trim().startsWith('begin;')).toBe(true);
    expect(sql019.trim().endsWith('commit;')).toBe(true);
    expect(all(/create table (?!if not exists)/g, sql019)).toEqual([]);
    expect(all(/create function/g, sql019)).toEqual([]);
    expect(sql019).not.toMatch(/drop (table|column)/);
    expect(sql019).not.toContain('realtime.messages');
    expect(raw019).not.toMatch(
      /[\w.+-]+@[\w-]+\.\w+|\.supabase\.co|eyJ[A-Za-z0-9_-]{10}|sb_secret|sb_publishable/,
    );
    expect(sql019.replaceAll('(select auth.uid())', '')).not.toContain('auth.uid()');
    expect(sql019.replaceAll('(select auth.jwt())', '')).not.toContain('auth.jwt()');
  });

  it('locks down every function with empty search_path and strict revokes/grants', () => {
    expect(functions019.map((fn) => fn.name).sort()).toEqual([
      'adopt_pet',
      'begin_pet_death',
      'bump_space_sync_version',
      'clamp_pet_last_petted_at',
      'get_pet_adoption_quote',
      'pet_adoption_death_surcharge',
      'pet_neglect_lifetime',
      'pet_neglect_reference_time',
      'record_pet_neglect_death',
      'settle_neglected_pets',
      'space_pet_adoption_price',
    ]);

    for (const fn of functions019) {
      expect(fn.attrs).toContain("set search_path = ''");
    }

    const surchargeFn = functions019.find((fn) => fn.name === 'pet_adoption_death_surcharge')!;
    expect(surchargeFn.attrs).toContain('immutable');
    expect(surchargeFn.body.trim()).toBe('select 10;');

    const lifetimeFn = functions019.find((fn) => fn.name === 'pet_neglect_lifetime')!;
    expect(lifetimeFn.attrs).toContain('immutable');
    expect(lifetimeFn.body.trim()).toBe("select interval '36 hours';");

    const quoteFn = functions019.find((fn) => fn.name === 'get_pet_adoption_quote')!;
    expect(quoteFn.attrs).toContain('security definer');
    expect(quoteFn.body).toContain('public.is_space_member(p_space_id)');
    expect(quoteFn.body).toContain('public.settle_neglected_pets(p_space_id)');

    const adoptFn = functions019.find((fn) => fn.name === 'adopt_pet')!;
    expect(adoptFn.body).toContain('public.settle_neglected_pets(p_space_id)');
    expect(adoptFn.body).toContain('public.space_pet_adoption_price(p_space_id)');
    expect(adoptFn.body.indexOf('and l.source_ref = v_ref')).toBeLessThan(
      adoptFn.body.indexOf("'price_changed'"),
    );

    expect(sql019).toContain(
      'revoke all on public.space_pet_neglect_deaths from public, anon, authenticated;',
    );
    expect(sql019).toContain(
      'revoke all on public.pet_neglect_policy from public, anon, authenticated;',
    );
    expect(sql019).toContain(
      'revoke all on function public.settle_neglected_pets(uuid) from public, anon, authenticated;',
    );
    expect(sql019).toContain(
      'grant execute on function public.get_pet_adoption_quote(uuid) to authenticated;',
    );
    expect(sql019).not.toMatch(/grant execute[^;]*\banon\b/);
    expect(sql019).not.toMatch(/grant\s+(insert|update|delete)[^;]*to\s+authenticated/);
    expect(sql019).toContain("check (stream in ('coins', 'pet_removals', 'pet_deaths'))");
  });
});
