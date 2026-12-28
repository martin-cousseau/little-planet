-- ============================================================================
-- 009_journal_sharing_and_calendar.sql
-- LIT-97
--
-- Journal entries are private by default.
-- Shared content is scoped to one current space membership.
-- Legacy entries remain unbound and owner-only.
-- The overview exposes calendar metadata and permitted totals only.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- Schema
-- ---------------------------------------------------------------------------

alter table public.journal_entries
  add column if not exists is_shared boolean not null default false;

alter table public.journal_entries
  add column if not exists space_id uuid;

-- Use the same membership-key pattern as wardrobe_state in migration 001.
-- Leaving a space preserves the author's journal.
do $migration$
begin
  if not exists (
    select 1
    from pg_catalog.pg_constraint as c
    where c.conrelid = 'public.journal_entries'::regclass
      and c.conname = 'journal_entries_membership_fkey'
  ) then
    alter table public.journal_entries
      add constraint journal_entries_membership_fkey
      foreign key (space_id, user_id)
      references public.space_members (space_id, user_id)
      on delete set null (space_id);
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_constraint as c
    where c.conrelid = 'public.journal_entries'::regclass
      and c.conname = 'journal_entries_shared_requires_space'
  ) then
    alter table public.journal_entries
      add constraint journal_entries_shared_requires_space
      check (not is_shared or space_id is not null);
  end if;

  if pg_catalog.to_regtype('public.journal_day_status') is null then
    create type public.journal_day_status as enum (
      'private',
      'shared'
    );
  end if;
end;
$migration$;

revoke all on type public.journal_day_status
  from public, anon;

grant usage on type public.journal_day_status
  to authenticated;

-- The existing journal_entries_user_idx supports owner/date lookups.
-- Add indexes for space-scoped membership cleanup and shared history reads.
create index if not exists journal_entries_space_user_date_idx
  on public.journal_entries (
    space_id,
    user_id,
    entry_date desc,
    created_at desc,
    id desc
  )
  where space_id is not null;

create index if not exists journal_entries_shared_history_idx
  on public.journal_entries (
    space_id,
    user_id,
    entry_date desc,
    created_at desc,
    id desc
  )
  where is_shared = true;

-- Foreign-key cleanup must also clear the sharing flag before
-- journal_entries_shared_requires_space is checked.
create or replace function public.clear_detached_journal_sharing()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $function$
begin
  new.is_shared := false;
  return new;
end;
$function$;

revoke all on function public.clear_detached_journal_sharing()
  from public, anon, authenticated, service_role;

drop trigger if exists journal_entries_clear_detached_sharing
  on public.journal_entries;

create trigger journal_entries_clear_detached_sharing
  before update of space_id on public.journal_entries
  for each row
  when (old.space_id is not null and new.space_id is null)
  execute function public.clear_detached_journal_sharing();

-- ---------------------------------------------------------------------------
-- Table privileges and RLS
-- ---------------------------------------------------------------------------

alter table public.journal_entries enable row level security;

-- A previously deployed, unexpected permissive policy could widen access.
-- Stop deployment if the live schema has policies outside the audited set.
do $migration$
begin
  if exists (
    select 1
    from pg_catalog.pg_policies as p
    where p.schemaname = 'public'
      and p.tablename = 'journal_entries'
      and p.policyname not in (
        'journal_entries_select',
        'journal_entries_insert',
        'journal_entries_update',
        'journal_entries_delete',
        'journal_entries_identified_user'
      )
  ) then
    raise exception 'UNEXPECTED_JOURNAL_POLICY'
      using errcode = 'P0001';
  end if;
end;
$migration$;

revoke all on table public.journal_entries
  from public, anon, authenticated;

grant select, delete on public.journal_entries
  to authenticated;

grant insert (
  id,
  user_id,
  space_id,
  entry_date,
  title,
  body,
  tags,
  is_shared
) on public.journal_entries to authenticated;

grant update (
  entry_date,
  title,
  body,
  tags,
  is_shared
) on public.journal_entries to authenticated;

-- Preserve the existing trusted administrative table access from 003.
-- No service-role key is used by the Journal application path.

-- Reject anonymous Auth sessions as well as missing identities.
drop policy if exists journal_entries_identified_user
  on public.journal_entries;

create policy journal_entries_identified_user
  on public.journal_entries
  as restrictive
  for all
  to authenticated
  using (
    (select auth.uid()) is not null
    and coalesce(
      (select auth.jwt()) ->> 'is_anonymous',
      'false'
    ) <> 'true'
  )
  with check (
    (select auth.uid()) is not null
    and coalesce(
      (select auth.jwt()) ->> 'is_anonymous',
      'false'
    ) <> 'true'
  );

-- Authors can read all their own entries.
-- Other members can read shared entries in that entry's space only.
-- The composite foreign key guarantees the author's current membership.
drop policy if exists journal_entries_select
  on public.journal_entries;

create policy journal_entries_select
  on public.journal_entries
  for select
  to authenticated
  using (
    (select auth.uid()) = journal_entries.user_id
    or (
      journal_entries.is_shared = true
      and journal_entries.space_id is not null
      and public.is_space_member(journal_entries.space_id)
    )
  );

-- Keep older clients able to create unbound private entries during rollout.
-- The new application always stamps the active space.
drop policy if exists journal_entries_insert
  on public.journal_entries;

create policy journal_entries_insert
  on public.journal_entries
  for insert
  to authenticated
  with check (
    (select auth.uid()) = journal_entries.user_id
    and (
      (
        journal_entries.space_id is null
        and journal_entries.is_shared = false
      )
      or (
        journal_entries.space_id is not null
        and public.is_space_member(journal_entries.space_id)
      )
    )
  );

-- The author may change sharing on an already-bound entry.
-- No UPDATE grant exists on user_id or space_id.
drop policy if exists journal_entries_update
  on public.journal_entries;

create policy journal_entries_update
  on public.journal_entries
  for update
  to authenticated
  using (
    (select auth.uid()) = journal_entries.user_id
  )
  with check (
    (select auth.uid()) = journal_entries.user_id
    and (
      (
        journal_entries.space_id is null
        and journal_entries.is_shared = false
      )
      or (
        journal_entries.space_id is not null
        and public.is_space_member(journal_entries.space_id)
      )
    )
  );

drop policy if exists journal_entries_delete
  on public.journal_entries;

create policy journal_entries_delete
  on public.journal_entries
  for delete
  to authenticated
  using (
    (select auth.uid()) = journal_entries.user_id
  );

-- ---------------------------------------------------------------------------
-- Safe Journal calendar overview
-- ---------------------------------------------------------------------------

create or replace function public.get_member_journal_overview(
  p_space_id uuid,
  p_target_user_id uuid
)
returns table (
  out_entry_date date,
  out_status public.journal_day_status,
  out_total_entries bigint,
  out_shared_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_caller uuid := (select auth.uid());
  v_self boolean;
begin
  if v_caller is null
    or coalesce(
      (select auth.jwt()) ->> 'is_anonymous',
      'false'
    ) = 'true'
  then
    raise exception 'AUTH_REQUIRED'
      using errcode = '42501';
  end if;

  if p_space_id is null or p_target_user_id is null then
    raise exception 'INVALID_ARGUMENT'
      using errcode = '22023';
  end if;

  -- Verify both identities against exactly the requested space.
  if not exists (
    select 1
    from public.space_members as caller_member
    where caller_member.space_id = p_space_id
      and caller_member.user_id = v_caller
  ) or not exists (
    select 1
    from public.space_members as target_member
    where target_member.space_id = p_space_id
      and target_member.user_id = p_target_user_id
  ) then
    raise exception 'FORBIDDEN'
      using errcode = '42501';
  end if;

  v_self := v_caller = p_target_user_id;

  return query
  with day_counts as (
    select
      j.entry_date as journal_day,
      count(*) as entry_count,
      count(*) filter (
        where j.is_shared = true
      ) as shared_count
    from public.journal_entries as j
    where j.user_id = p_target_user_id
      and (
        v_self
        or j.space_id = p_space_id
      )
    group by j.entry_date
  )
  select
    d.journal_day,
    case
      when d.shared_count > 0
        then 'shared'::public.journal_day_status
      else 'private'::public.journal_day_status
    end,
    case
      when v_self
        then (sum(d.entry_count) over ())::bigint
      else null::bigint
    end,
    (sum(d.shared_count) over ())::bigint
  from day_counts as d
  order by d.journal_day desc;
end;
$function$;

revoke all on function public.get_member_journal_overview(uuid, uuid)
  from public, anon, authenticated, service_role;

grant execute on function public.get_member_journal_overview(uuid, uuid)
  to authenticated;

comment on function public.get_member_journal_overview(uuid, uuid)
  is 'Journal day status and permitted totals for verified space members.';

commit;
