import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (file: string) => readFileSync(path.resolve(process.cwd(), file), 'utf8');
const raw = read('supabase/migrations/009_journal_sharing_and_calendar.sql');
const sql = raw
  .replace(/--.*$/gm, '')
  .replace(/\s+/g, ' ')
  .toLowerCase();
const route = read('app/api/supabase/route.ts');

const all = (pattern: RegExp) => [...sql.matchAll(pattern)];

const rpcMatch = sql.match(
  /create or replace function public\.get_member_journal_overview\s*\(([\s\S]*?)\)\s*returns table\s*\(([\s\S]*?)\)([\s\S]*?)as \$function\$([\s\S]*?)\$function\$;/,
);

const rpcArgs = rpcMatch?.[1] ?? '';
const rpcReturns = rpcMatch?.[2] ?? '';
const rpcHeader = rpcMatch?.[3] ?? '';
const rpcBody = rpcMatch?.[4] ?? '';

const policyBody = (name: string) => {
  const match = sql.match(
    new RegExp(`create policy ${name} on public\\.journal_entries([^;]+);`),
  );
  return match?.[1] ?? '';
};

describe('009_journal_sharing_and_calendar schema and idempotency', () => {
  it('uses idempotent DDL statements and never backfills historical entries as shared', () => {
    expect(all(/create (?:unique )?index (?!if not exists)/g)).toEqual([]);
    expect(all(/add column (?!if not exists)/g)).toEqual([]);
    expect(all(/create function/g)).toEqual([]);
    expect(sql).not.toMatch(/drop (table|column)/);
    expect(sql).not.toMatch(/update public\.journal_entries\s+set\s+[^;]*is_shared\s*=\s*true/);
  });

  it('adds private-by-default is_shared, nullable space_id, composite membership FK, and detachment trigger', () => {
    expect(sql).toContain('add column if not exists is_shared boolean not null default false;');
    expect(sql).toContain('add column if not exists space_id uuid;');
    expect(sql).toContain("conname = 'journal_entries_membership_fkey'");
    expect(sql).toContain(
      'foreign key (space_id, user_id) references public.space_members (space_id, user_id) on delete set null (space_id)',
    );
    expect(sql).toContain("conname = 'journal_entries_shared_requires_space'");
    expect(sql).toContain('check (not is_shared or space_id is not null)');
    expect(sql).toContain('create trigger journal_entries_clear_detached_sharing');
    expect(sql).toContain('before update of space_id on public.journal_entries');
    expect(sql).toContain('new.is_shared := false;');
  });

  it('defines journal_day_status enum and scoped indexes without adding journal_entries to Realtime', () => {
    expect(sql).toContain("create type public.journal_day_status as enum ( 'private', 'shared' )");
    expect(sql).toContain('revoke all on type public.journal_day_status from public, anon;');
    expect(sql).toContain('grant usage on type public.journal_day_status to authenticated;');
    expect(sql).toContain('create index if not exists journal_entries_space_user_date_idx');
    expect(sql).toContain('create index if not exists journal_entries_shared_history_idx');
    expect(sql).not.toContain('supabase_realtime');
    expect(sql).not.toContain('alter publication');
  });
});

describe('009_journal_sharing_and_calendar privileges and RLS', () => {
  it('enables RLS, guards against unexpected policies, and restricts column grants', () => {
    expect(sql).toContain('alter table public.journal_entries enable row level security;');
    expect(sql).toContain("raise exception 'unexpected_journal_policy'");
    expect(sql).toContain('revoke all on table public.journal_entries from public, anon, authenticated;');
    expect(sql).toContain('grant select, delete on public.journal_entries to authenticated;');

    const insertGrant = sql.match(/grant insert \(([^)]+)\) on public\.journal_entries to authenticated;/)?.[1] ?? '';
    expect(insertGrant).toContain('is_shared');
    expect(insertGrant).toContain('space_id');
    expect(insertGrant).not.toMatch(/created_at|updated_at/);

    const updateGrant = sql.match(/grant update \(([^)]+)\) on public\.journal_entries to authenticated;/)?.[1] ?? '';
    expect(updateGrant).toContain('is_shared');
    expect(updateGrant).not.toMatch(/\bid\b|user_id|space_id|created_at|updated_at/);
  });

  it('drops and recreates all audited policies and rejects anonymous auth sessions', () => {
    for (const name of [
      'journal_entries_identified_user',
      'journal_entries_select',
      'journal_entries_insert',
      'journal_entries_update',
      'journal_entries_delete',
    ]) {
      expect(sql).toContain(`drop policy if exists ${name} on public.journal_entries; create policy ${name} on`);
    }

    const identified = policyBody('journal_entries_identified_user');
    expect(identified).toContain('as restrictive for all to authenticated');
    expect(identified).toContain("'is_anonymous'");

    const selectPolicy = policyBody('journal_entries_select');
    expect(selectPolicy).toContain('(select auth.uid()) = journal_entries.user_id');
    expect(selectPolicy).toContain('journal_entries.is_shared = true');
    expect(selectPolicy).toContain('journal_entries.space_id is not null');
    expect(selectPolicy).toContain('public.is_space_member(journal_entries.space_id)');
    expect(selectPolicy).not.toContain('shares_space_with');

    const insertPolicy = policyBody('journal_entries_insert');
    expect(insertPolicy).toContain('(select auth.uid()) = journal_entries.user_id');
    expect(insertPolicy).toContain('journal_entries.space_id is null and journal_entries.is_shared = false');
    expect(insertPolicy).toContain('public.is_space_member(journal_entries.space_id)');

    const updatePolicy = policyBody('journal_entries_update');
    const [updateUsing, updateCheck] = updatePolicy.split(' with check ');
    expect(updateUsing).toContain('(select auth.uid()) = journal_entries.user_id');
    expect(updateCheck).toContain('(select auth.uid()) = journal_entries.user_id');
    expect(updateCheck).toContain('public.is_space_member(journal_entries.space_id)');

    const deletePolicy = policyBody('journal_entries_delete');
    expect(deletePolicy).toContain('(select auth.uid()) = journal_entries.user_id');
  });

  it('wraps every auth.uid() and auth.jwt() call in a scalar subquery', () => {
    expect(sql.replaceAll('(select auth.uid())', '')).not.toContain('auth.uid()');
    expect(sql.replaceAll('(select auth.jwt())', '')).not.toContain('auth.jwt()');
  });
});

describe('009_journal_sharing_and_calendar overview RPC safety', () => {
  it('declares SECURITY DEFINER, STABLE, locked search_path, and out_-prefixed return columns', () => {
    expect(rpcMatch).not.toBeNull();
    expect(rpcArgs).toContain('p_space_id uuid');
    expect(rpcArgs).toContain('p_target_user_id uuid');
    expect(rpcReturns).toContain('out_entry_date date');
    expect(rpcReturns).toContain('out_status public.journal_day_status');
    expect(rpcReturns).toContain('out_total_entries bigint');
    expect(rpcReturns).toContain('out_shared_count bigint');
    expect(rpcHeader).toContain('stable');
    expect(rpcHeader).toContain('security definer');
    expect(rpcHeader).toContain("set search_path = ''");
  });

  it('verifies caller auth, both space memberships, space isolation, and hides partner private totals', () => {
    expect(rpcBody).toContain('v_caller uuid := (select auth.uid());');
    expect(rpcBody).toContain("'is_anonymous'");
    expect(rpcBody).toContain('from public.space_members as caller_member');
    expect(rpcBody).toContain('caller_member.space_id = p_space_id and caller_member.user_id = v_caller');
    expect(rpcBody).toContain('from public.space_members as target_member');
    expect(rpcBody).toContain('target_member.space_id = p_space_id and target_member.user_id = p_target_user_id');
    expect(rpcBody).toContain('v_self := v_caller = p_target_user_id;');
    expect(rpcBody).toContain('from public.journal_entries as j');
    expect(rpcBody).toContain('where j.user_id = p_target_user_id and ( v_self or j.space_id = p_space_id )');
    expect(rpcBody).toContain('group by j.entry_date');
    expect(rpcBody).toContain('else null::bigint');
  });

  it('never references sensitive content columns inside the RPC body', () => {
    expect(rpcBody).not.toMatch(/\b(title|body|tags|mood|content)\b/);
  });

  it('grants execute exclusively to authenticated and allowlists the RPC in the API proxy', () => {
    expect(sql).toContain(
      'revoke all on function public.get_member_journal_overview(uuid, uuid) from public, anon, authenticated, service_role;',
    );
    expect(sql).toContain(
      'grant execute on function public.get_member_journal_overview(uuid, uuid) to authenticated;',
    );
    expect(sql).not.toMatch(/grant execute[^;]*\banon\b/);

    expect(route).toMatch(
      /name: z\.literal\('get_member_journal_overview'\),\s+args: z\.strictObject\(\{\s+p_space_id: z\.uuid\(\),\s+p_target_user_id: z\.uuid\(\),\s+\}\),\s+beforeDate: z\.iso\.date\(\)\.optional\(\),/,
    );
  });

  it('contains no personal identifiers, emails, tokens, or project URLs', () => {
    expect(raw).not.toMatch(
      /[\w.+-]+@[\w-]+\.\w+|\.supabase\.co|eyJ[A-Za-z0-9_-]{10}|sb_secret|sb_publishable/,
    );
  });
});
