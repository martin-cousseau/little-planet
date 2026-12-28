-- ============================================================================
-- 014_goals_and_daily_tasks.sql
-- Goals & Daily Tasks v2 (LIT-114)
--
--   * Backward-compatible extensions on public.project_goals
--     (emoji, color_token, completed_at, completed_by) + column grants
--   * Unified public.daily_tasks table (standalone + goal-linked tasks,
--     goal_id FK with ON DELETE SET NULL)
--   * Deterministic goal auto-progression & shared-task inheritance triggers
--   * Space-scoped RLS policies for solo vs. shared couple tasks & goals
--   * Realtime publication (REPLICA IDENTITY FULL + supabase_realtime)
--   * Security-definer idempotent Sunlit Coin reward RPCs + atomic toggle RPC
--
-- Safe to run more than once (IF NOT EXISTS / CREATE OR REPLACE / DROP IF EXISTS).
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. Backward-compatible extensions to public.project_goals
-- ----------------------------------------------------------------------------

alter table public.project_goals
  add column if not exists emoji text not null default '🎯',
  add column if not exists color_token text not null default 'amber',
  add column if not exists completed_at timestamptz null,
  add column if not exists completed_by uuid null references auth.users(id) on delete set null;

do $migration$
begin
  if not exists (
    select 1
    from pg_catalog.pg_constraint
    where conname = 'project_goals_emoji_len'
      and conrelid = 'public.project_goals'::regclass
  ) then
    alter table public.project_goals
      add constraint project_goals_emoji_len
      check (char_length(emoji) between 1 and 8);
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_constraint
    where conname = 'project_goals_color_token_chk'
      and conrelid = 'public.project_goals'::regclass
  ) then
    alter table public.project_goals
      add constraint project_goals_color_token_chk
      check (color_token in ('amber', 'sage', 'sky', 'rose', 'lavender', 'terracotta', 'slate'));
  end if;
end;
$migration$;

-- Backfill completed_at for any legacy goals already marked 'done'.
update public.project_goals
set completed_at = coalesce(completed_at, updated_at)
where status = 'done' and completed_at is null;

-- Extend column-level grants from 003 so authenticated clients may write emoji
-- and color_token. completed_at and completed_by remain trigger-authoritative.
grant insert (emoji, color_token) on public.project_goals to authenticated;
grant update (emoji, color_token) on public.project_goals to authenticated;

-- ----------------------------------------------------------------------------
-- 2. Unified public.daily_tasks table
-- ----------------------------------------------------------------------------

create table if not exists public.daily_tasks (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  goal_id uuid null references public.project_goals(id) on delete set null,
  title text not null
    constraint daily_tasks_title_len check (char_length(btrim(title)) between 1 and 160),
  emoji text null
    constraint daily_tasks_emoji_len check (emoji is null or char_length(emoji) between 1 and 8),
  color_token text null
    constraint daily_tasks_color_token_chk check (
      color_token is null
      or color_token in ('amber', 'sage', 'sky', 'rose', 'lavender', 'terracotta', 'slate')
    ),
  scheduled_date date null,
  is_completed boolean not null default false,
  completed_at timestamptz null,
  completed_by uuid null references auth.users(id) on delete set null,
  shared_with_partner boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Standalone tasks must always have a scheduled_date so they never become invisible orphans.
  constraint daily_tasks_standalone_schedule_chk check (
    goal_id is not null or scheduled_date is not null
  )
);

-- ----------------------------------------------------------------------------
-- 3. Indexes (Supabase Free Tier optimized)
-- ----------------------------------------------------------------------------

create index if not exists idx_daily_tasks_space_schedule
  on public.daily_tasks (space_id, is_completed, scheduled_date, sort_order);

create index if not exists idx_daily_tasks_goal_id
  on public.daily_tasks (goal_id, is_completed, sort_order)
  where goal_id is not null;

create index if not exists idx_daily_tasks_space_completed_at
  on public.daily_tasks (space_id, completed_at desc)
  where is_completed = true;

-- ----------------------------------------------------------------------------
-- 4. BEFORE INSERT OR UPDATE trigger on public.daily_tasks
--    Enforces goal sharing inheritance, ownership invariants, detach schedule
--    preservation (including FK ON DELETE SET NULL), and server-side timestamps.
-- ----------------------------------------------------------------------------

create or replace function public.handle_daily_tasks_before_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := (select auth.uid());
  v_goal_space_id uuid;
  v_goal_owner_id uuid;
  v_goal_shared boolean;
begin
  new.title := btrim(new.title);
  new.updated_at := now();

  -- Protect creator immutability & standalone privacy flips from non-owners.
  if tg_op = 'UPDATE' then
    if new.user_id <> old.user_id and old.goal_id is null then
      raise exception 'FORBIDDEN' using errcode = 'P0001';
    end if;

    if old.goal_id is null
      and new.goal_id is null
      and new.shared_with_partner is distinct from old.shared_with_partner
      and v_actor is not null
      and v_actor <> old.user_id
    then
      raise exception 'FORBIDDEN' using errcode = 'P0001';
    end if;
  end if;

  -- Enforce goal-linked invariants: same space, permitted goal, inherited sharing.
  if new.goal_id is not null then
    select pg.space_id, pg.user_id, pg.shared_with_partner
      into v_goal_space_id, v_goal_owner_id, v_goal_shared
    from public.project_goals pg
    where pg.id = new.goal_id;

    if v_goal_space_id is null then
      raise exception 'GOAL_NOT_FOUND' using errcode = 'P0001';
    end if;

    if v_goal_space_id <> new.space_id then
      raise exception 'INVALID_GOAL_SPACE' using errcode = 'P0001';
    end if;

    if not v_goal_shared and (
      (v_actor is not null and v_actor <> v_goal_owner_id)
      or new.user_id <> v_goal_owner_id
    ) then
      raise exception 'FORBIDDEN' using errcode = 'P0001';
    end if;

    -- Linked tasks strictly inherit their parent goal's sharing state.
    new.shared_with_partner := v_goal_shared;
  elsif tg_op = 'UPDATE' and old.goal_id is not null and new.goal_id is null then
    -- When detaching (manually or via FK ON DELETE SET NULL), ensure a scheduled_date
    -- so the row satisfies daily_tasks_standalone_schedule_chk and stays visible in Today.
    new.scheduled_date := coalesce(new.scheduled_date, current_date);
  end if;

  -- Server-authoritative completion metadata (prevents client clock drift).
  if tg_op = 'INSERT' then
    if new.is_completed then
      new.completed_at := now();
      new.completed_by := coalesce(v_actor, new.completed_by, new.user_id);
    else
      new.completed_at := null;
      new.completed_by := null;
    end if;
  elsif tg_op = 'UPDATE' then
    if new.is_completed and not old.is_completed then
      new.completed_at := now();
      new.completed_by := coalesce(v_actor, new.user_id);
    elsif not new.is_completed and old.is_completed then
      new.completed_at := null;
      new.completed_by := null;
    elsif new.is_completed and old.is_completed then
      -- Preserve original attribution when editing title/emoji/schedule of a completed task.
      new.completed_at := old.completed_at;
      new.completed_by := old.completed_by;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_daily_tasks_before_write on public.daily_tasks;
create trigger trg_daily_tasks_before_write
  before insert or update on public.daily_tasks
  for each row
  execute function public.handle_daily_tasks_before_write();

-- ----------------------------------------------------------------------------
-- 5. Deterministic Goal Progression Recompute Helper & AFTER Trigger
-- ----------------------------------------------------------------------------

create or replace function public.recompute_goal_progress(p_goal_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_total integer;
  v_completed integer;
  v_pct integer;
  v_actor uuid := (select auth.uid());
begin
  if p_goal_id is null then
    return;
  end if;

  select
    count(*)::integer,
    count(*) filter (where is_completed)::integer
  into v_total, v_completed
  from public.daily_tasks
  where goal_id = p_goal_id;

  -- Fallback: when linked_task_count = 0, leave manual progress_pct & status untouched.
  if v_total = 0 then
    return;
  end if;

  v_pct := round((v_completed::numeric / v_total::numeric) * 100)::integer;

  update public.project_goals pg
  set
    progress_pct = v_pct,
    status = case
      when v_pct = 100 then 'done'
      when v_pct < 100 and pg.status = 'done' then 'active'
      else pg.status -- preserves 'active' or 'paused' when < 100%
    end,
    completed_at = case
      when v_pct = 100 then coalesce(pg.completed_at, now())
      else null
    end,
    completed_by = case
      when v_pct = 100 then coalesce(pg.completed_by, v_actor, pg.user_id)
      else null
    end,
    updated_at = now()
  where pg.id = p_goal_id;
end;
$$;

create or replace function public.handle_daily_tasks_goal_progress()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.goal_id is not null then
      perform public.recompute_goal_progress(new.goal_id);
    end if;
    return new;
  elsif tg_op = 'UPDATE' then
    if old.goal_id is not null and old.goal_id is distinct from new.goal_id then
      perform public.recompute_goal_progress(old.goal_id);
    end if;
    if new.goal_id is not null and (
      old.goal_id is distinct from new.goal_id or old.is_completed is distinct from new.is_completed
    ) then
      perform public.recompute_goal_progress(new.goal_id);
    end if;
    return new;
  elsif tg_op = 'DELETE' then
    if old.goal_id is not null then
      perform public.recompute_goal_progress(old.goal_id);
    end if;
    return old;
  end if;
  return null;
end;
$$;

drop trigger if exists trg_daily_tasks_goal_progress on public.daily_tasks;
create trigger trg_daily_tasks_goal_progress
  after insert or update of goal_id, is_completed or delete on public.daily_tasks
  for each row
  execute function public.handle_daily_tasks_goal_progress();

-- ----------------------------------------------------------------------------
-- 6. Goal Guard & Sharing Cascade Triggers on public.project_goals
-- ----------------------------------------------------------------------------

create or replace function public.handle_project_goals_before_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor uuid := (select auth.uid());
  v_linked_count integer;
  v_linked_done integer;
begin
  new.updated_at := now();

  -- Only the goal creator may alter ownership or shared_with_partner visibility.
  if v_actor is not null and v_actor <> old.user_id then
    if new.user_id <> old.user_id or new.shared_with_partner is distinct from old.shared_with_partner then
      raise exception 'FORBIDDEN' using errcode = 'P0001';
    end if;
  end if;

  select
    count(*)::integer,
    count(*) filter (where is_completed)::integer
  into v_linked_count, v_linked_done
  from public.daily_tasks
  where goal_id = new.id;

  if v_linked_count > 0 then
    -- When tasks are attached, progress_pct is strictly derived from tasks (never manual drift).
    new.progress_pct := round((v_linked_done::numeric / v_linked_count::numeric) * 100)::integer;
    if new.progress_pct = 100 then
      new.status := 'done';
      new.completed_at := coalesce(old.completed_at, now());
      new.completed_by := coalesce(old.completed_by, v_actor, old.user_id);
    elsif new.progress_pct < 100 and (old.status = 'done' or new.status = 'done') then
      new.status := case when old.status = 'paused' then 'paused' else 'active' end;
      new.completed_at := null;
      new.completed_by := null;
    end if;
  else
    -- Manual mode (0 linked tasks): sync progress_pct <-> status cleanly.
    if (new.status = 'done' and old.status <> 'done') or (new.progress_pct = 100 and old.progress_pct < 100) then
      new.status := 'done';
      new.progress_pct := 100;
      new.completed_at := coalesce(old.completed_at, now());
      new.completed_by := coalesce(v_actor, old.user_id);
    elsif new.status <> 'done' and old.status = 'done' then
      if new.progress_pct = 100 then
        new.progress_pct := 75;
      end if;
      new.completed_at := null;
      new.completed_by := null;
    elsif new.progress_pct < 100 and old.progress_pct = 100 then
      if new.status = 'done' then
        new.status := 'active';
      end if;
      new.completed_at := null;
      new.completed_by := null;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_project_goals_before_update on public.project_goals;
create trigger trg_project_goals_before_update
  before update on public.project_goals
  for each row
  execute function public.handle_project_goals_before_update();

create or replace function public.handle_project_goals_sync_sharing()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.shared_with_partner is distinct from old.shared_with_partner then
    if new.shared_with_partner = false then
      -- Consolidate task ownership to goal owner when privatizing so partner loses hidden rows cleanly.
      update public.daily_tasks
      set shared_with_partner = false,
          user_id = new.user_id,
          updated_at = now()
      where goal_id = new.id;
    else
      update public.daily_tasks
      set shared_with_partner = true,
          updated_at = now()
      where goal_id = new.id;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_project_goals_sync_sharing on public.project_goals;
create trigger trg_project_goals_sync_sharing
  after update of shared_with_partner on public.project_goals
  for each row
  execute function public.handle_project_goals_sync_sharing();

-- ----------------------------------------------------------------------------
-- 7. Table Privileges & Row-Level Security (RLS)
-- ----------------------------------------------------------------------------

alter table public.daily_tasks enable row level security;

revoke all on public.daily_tasks from public, anon, authenticated;
grant all on public.daily_tasks to service_role;

grant select, delete on public.daily_tasks to authenticated;
grant insert (
  id,
  space_id,
  user_id,
  goal_id,
  title,
  emoji,
  color_token,
  scheduled_date,
  is_completed,
  shared_with_partner,
  sort_order
) on public.daily_tasks to authenticated;
grant update (
  goal_id,
  title,
  emoji,
  color_token,
  scheduled_date,
  is_completed,
  shared_with_partner,
  sort_order
) on public.daily_tasks to authenticated;

drop policy if exists daily_tasks_identified_user on public.daily_tasks;
create policy daily_tasks_identified_user
  on public.daily_tasks
  as restrictive
  for all
  to authenticated
  using (
    (select auth.uid()) is not null
    and coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') <> 'true'
  )
  with check (
    (select auth.uid()) is not null
    and coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') <> 'true'
  );

drop policy if exists daily_tasks_select_member on public.daily_tasks;
create policy daily_tasks_select_member
  on public.daily_tasks
  for select
  to authenticated
  using (
    public.is_space_member(space_id)
    and (
      user_id = (select auth.uid())
      or shared_with_partner = true
    )
  );

drop policy if exists daily_tasks_insert_member on public.daily_tasks;
create policy daily_tasks_insert_member
  on public.daily_tasks
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and public.is_space_member(space_id)
    and (
      goal_id is null
      or exists (
        select 1
        from public.project_goals pg
        where pg.id = daily_tasks.goal_id
          and pg.space_id = daily_tasks.space_id
          and (pg.user_id = (select auth.uid()) or pg.shared_with_partner = true)
      )
    )
  );

drop policy if exists daily_tasks_update_member on public.daily_tasks;
create policy daily_tasks_update_member
  on public.daily_tasks
  for update
  to authenticated
  using (
    public.is_space_member(space_id)
    and (
      user_id = (select auth.uid())
      or shared_with_partner = true
    )
  )
  with check (
    public.is_space_member(space_id)
    and (
      user_id = (select auth.uid())
      or shared_with_partner = true
    )
  );

drop policy if exists daily_tasks_delete_member on public.daily_tasks;
create policy daily_tasks_delete_member
  on public.daily_tasks
  for delete
  to authenticated
  using (
    public.is_space_member(space_id)
    and (
      user_id = (select auth.uid())
      or (
        goal_id is not null
        and exists (
          select 1
          from public.project_goals pg
          where pg.id = daily_tasks.goal_id
            and pg.space_id = daily_tasks.space_id
            and (pg.user_id = (select auth.uid()) or pg.shared_with_partner = true)
        )
      )
    )
  );

-- Allow both partners to update shared project_goals (while trg_project_goals_before_update
-- locks ownership/sharing flips strictly to the creator, and DELETE remains creator-only in 003).
drop policy if exists project_goals_update on public.project_goals;
drop policy if exists project_goals_update_member on public.project_goals;
create policy project_goals_update_member
  on public.project_goals
  for update
  to authenticated
  using (
    public.is_space_member(space_id)
    and (
      user_id = (select auth.uid())
      or shared_with_partner = true
    )
  )
  with check (
    public.is_space_member(space_id)
    and (
      user_id = (select auth.uid())
      or shared_with_partner = true
    )
  );

-- ----------------------------------------------------------------------------
-- 8. Realtime Publication & Replica Identity
--    REPLICA IDENTITY FULL ensures filtered space_id=eq.<uuid> subscriptions
--    receive DELETE payloads with full prior column values.
-- ----------------------------------------------------------------------------

alter table public.daily_tasks replica identity full;
alter table public.project_goals replica identity full;

do $migration$
begin
  if exists (select 1 from pg_catalog.pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1
      from pg_catalog.pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'daily_tasks'
    ) then
      alter publication supabase_realtime add table public.daily_tasks;
    end if;

    if not exists (
      select 1
      from pg_catalog.pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'project_goals'
    ) then
      alter publication supabase_realtime add table public.project_goals;
    end if;
  end if;
end;
$migration$;

-- ----------------------------------------------------------------------------
-- 9. Security-Definer Idempotent Sunlit Coin Reward RPCs & Atomic Toggle RPC
-- ----------------------------------------------------------------------------

-- 9.1 award_task_completed: +3 Sunlit Coins (idempotent per task_id, capped at 10/UTC-day/user)
create or replace function public.award_task_completed(p_task_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_task public.daily_tasks%rowtype;
  v_daily_count integer;
  v_utc_day_start timestamptz := (date_trunc('day', now() at time zone 'UTC') at time zone 'UTC');
  v_inserted_id uuid;
  v_balance integer;
begin
  if v_uid is null or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  select * into v_task
  from public.daily_tasks
  where id = p_task_id;

  if v_task.id is null then
    raise exception 'TASK_NOT_FOUND' using errcode = 'P0001';
  end if;

  if not public.is_space_member(v_task.space_id)
    or (v_task.user_id <> v_uid and not v_task.shared_with_partner)
  then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  if not v_task.is_completed then
    select coalesce(sum(delta), 0)::integer into v_balance
    from public.space_currency_ledger where space_id = v_task.space_id;
    return jsonb_build_object(
      'awarded', false,
      'delta', 0,
      'cap_reached', false,
      'new_balance', v_balance,
      'reason', 'task_not_completed'
    );
  end if;

  -- Serialize awards per space so concurrent completions never bypass caps or read stale balances.
  perform pg_advisory_xact_lock(hashtextextended('space_coins:' || v_task.space_id::text, 0));

  -- Enforce 10 rewarded task completions/user/UTC day against immutable ledger.
  select count(*)::integer into v_daily_count
  from public.space_currency_ledger
  where space_id = v_task.space_id
    and user_id = v_uid
    and reason = 'task_completed'
    and created_at >= v_utc_day_start;

  if v_daily_count >= 10 then
    select coalesce(sum(delta), 0)::integer into v_balance
    from public.space_currency_ledger where space_id = v_task.space_id;
    return jsonb_build_object(
      'awarded', false,
      'delta', 0,
      'cap_reached', true,
      'new_balance', v_balance,
      'reason', 'daily_cap_reached'
    );
  end if;

  insert into public.space_currency_ledger (
    space_id, user_id, delta, reason, source_ref, metadata
  )
  values (
    v_task.space_id,
    v_uid,
    3,
    'task_completed',
    'task_completed:' || v_task.id::text,
    jsonb_build_object(
      'task_id', v_task.id,
      'goal_id', v_task.goal_id,
      'title', left(v_task.title, 60)
    )
  )
  on conflict (space_id, source_ref) where source_ref is not null do nothing
  returning id into v_inserted_id;

  select coalesce(sum(delta), 0)::integer into v_balance
  from public.space_currency_ledger where space_id = v_task.space_id;

  return jsonb_build_object(
    'awarded', v_inserted_id is not null,
    'delta', case when v_inserted_id is not null then 3 else 0 end,
    'cap_reached', false,
    'new_balance', v_balance,
    'reason', case when v_inserted_id is not null then 'awarded' else 'already_claimed' end
  );
end;
$$;

-- 9.2 award_goal_completed: +20 Sunlit Coins (idempotent per goal_id + work-proof gate, max 3/space/UTC day)
create or replace function public.award_goal_completed(p_goal_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_goal public.project_goals%rowtype;
  v_completed_tasks integer;
  v_daily_goal_awards integer;
  v_utc_day_start timestamptz := (date_trunc('day', now() at time zone 'UTC') at time zone 'UTC');
  v_eligible boolean;
  v_inserted_id uuid;
  v_balance integer;
begin
  if v_uid is null or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  select * into v_goal
  from public.project_goals
  where id = p_goal_id;

  if v_goal.id is null then
    raise exception 'GOAL_NOT_FOUND' using errcode = 'P0001';
  end if;

  if not public.is_space_member(v_goal.space_id)
    or (v_goal.user_id <> v_uid and not v_goal.shared_with_partner)
  then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('space_coins:' || v_goal.space_id::text, 0));

  select count(*)::integer into v_completed_tasks
  from public.daily_tasks
  where goal_id = v_goal.id and is_completed = true;

  select count(*)::integer into v_daily_goal_awards
  from public.space_currency_ledger
  where space_id = v_goal.space_id
    and reason = 'goal_completed'
    and created_at >= v_utc_day_start;

  v_eligible := (
    v_goal.status = 'done'
    and v_goal.progress_pct = 100
    and v_daily_goal_awards < 3
    and (v_completed_tasks >= 3 or (now() - v_goal.created_at) >= interval '24 hours')
  );

  if v_eligible then
    insert into public.space_currency_ledger (
      space_id, user_id, delta, reason, source_ref, metadata
    )
    values (
      v_goal.space_id,
      v_uid,
      20,
      'goal_completed',
      'goal_completed:' || v_goal.id::text,
      jsonb_build_object(
        'goal_id', v_goal.id,
        'title', left(v_goal.title, 60),
        'tasks_done', v_completed_tasks
      )
    )
    on conflict (space_id, source_ref) where source_ref is not null do nothing
    returning id into v_inserted_id;
  end if;

  select coalesce(sum(delta), 0)::integer into v_balance
  from public.space_currency_ledger where space_id = v_goal.space_id;

  return jsonb_build_object(
    'awarded', v_inserted_id is not null,
    'delta', case when v_inserted_id is not null then 20 else 0 end,
    'eligible', v_eligible,
    'new_balance', v_balance,
    'reason', case
      when v_inserted_id is not null then 'awarded'
      when not v_eligible then 'ineligible'
      else 'already_claimed'
    end
  );
end;
$$;

-- 9.3 award_daily_tasks_clear: +10 Sunlit Coins (once/user/date when >=3 completed & 0 incomplete remaining)
create or replace function public.award_daily_tasks_clear(
  p_space_id uuid,
  p_local_date date default current_date
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_day date := coalesce(p_local_date, current_date);
  v_remaining integer;
  v_completed_today integer;
  v_inserted_id uuid;
  v_balance integer;
begin
  if v_uid is null or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  if p_space_id is null or not public.is_space_member(p_space_id) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  -- Guard against spoofed calendar dates outside valid timezone window (±1 day of UTC CURRENT_DATE).
  if v_day < (current_date - 1) or v_day > (current_date + 1) then
    raise exception 'INVALID_LOCAL_DATE' using errcode = 'P0001';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('space_coins:' || p_space_id::text, 0));

  select count(*)::integer into v_remaining
  from public.daily_tasks dt
  where dt.space_id = p_space_id
    and (dt.user_id = v_uid or dt.shared_with_partner = true)
    and dt.is_completed = false
    and dt.scheduled_date is not null
    and dt.scheduled_date <= v_day;

  select count(*)::integer into v_completed_today
  from public.daily_tasks dt
  where dt.space_id = p_space_id
    and dt.is_completed = true
    and dt.completed_by = v_uid
    and dt.completed_at >= (now() - interval '24 hours');

  if v_remaining = 0 and v_completed_today >= 3 then
    insert into public.space_currency_ledger (
      space_id, user_id, delta, reason, source_ref, metadata
    )
    values (
      p_space_id,
      v_uid,
      10,
      'daily_tasks_clear',
      'daily_tasks_clear:' || v_uid::text || ':' || to_char(v_day, 'YYYY-MM-DD'),
      jsonb_build_object(
        'local_date', to_char(v_day, 'YYYY-MM-DD'),
        'completed_count', v_completed_today
      )
    )
    on conflict (space_id, source_ref) where source_ref is not null do nothing
    returning id into v_inserted_id;
  end if;

  select coalesce(sum(delta), 0)::integer into v_balance
  from public.space_currency_ledger where space_id = p_space_id;

  return jsonb_build_object(
    'awarded', v_inserted_id is not null,
    'delta', case when v_inserted_id is not null then 10 else 0 end,
    'new_balance', v_balance,
    'reason', case
      when v_inserted_id is not null then 'awarded'
      when v_remaining > 0 or v_completed_today < 3 then 'criteria_not_met'
      else 'already_claimed'
    end
  );
end;
$$;

-- 9.4 toggle_daily_task: Single-roundtrip atomic toggle + goal sync + coin rewards
create or replace function public.toggle_daily_task(
  p_task_id uuid,
  p_completed boolean,
  p_local_date date default current_date
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := (select auth.uid());
  v_before_goal_status text;
  v_task public.daily_tasks%rowtype;
  v_goal public.project_goals%rowtype;
  v_has_goal boolean := false;
  v_goal_just_completed boolean := false;
  v_task_reward jsonb := '{"awarded":false,"delta":0,"cap_reached":false}'::jsonb;
  v_goal_reward jsonb := '{"awarded":false,"delta":0}'::jsonb;
  v_clear_reward jsonb := '{"awarded":false,"delta":0}'::jsonb;
  v_balance integer;
  v_safe_date date := least(greatest(coalesce(p_local_date, current_date), current_date - 1), current_date + 1);
begin
  if v_uid is null or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  if p_completed is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001';
  end if;

  select * into v_task
  from public.daily_tasks
  where id = p_task_id
  for update;

  if v_task.id is null then
    raise exception 'TASK_NOT_FOUND' using errcode = 'P0001';
  end if;

  if not public.is_space_member(v_task.space_id)
    or (v_task.user_id <> v_uid and not v_task.shared_with_partner)
  then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  if v_task.goal_id is not null then
    select status into v_before_goal_status
    from public.project_goals
    where id = v_task.goal_id;
  end if;

  update public.daily_tasks
  set is_completed = p_completed
  where id = p_task_id
  returning * into v_task;

  if v_task.goal_id is not null then
    select * into v_goal
    from public.project_goals
    where id = v_task.goal_id;
    v_has_goal := v_goal.id is not null;
    v_goal_just_completed := (
      v_has_goal
      and v_goal.status = 'done'
      and coalesce(v_before_goal_status, '') <> 'done'
    );
  end if;

  if p_completed then
    v_task_reward := public.award_task_completed(v_task.id);
    if v_goal_just_completed then
      v_goal_reward := public.award_goal_completed(v_goal.id);
    end if;
    v_clear_reward := public.award_daily_tasks_clear(v_task.space_id, v_safe_date);
  end if;

  select coalesce(sum(delta), 0)::integer into v_balance
  from public.space_currency_ledger
  where space_id = v_task.space_id;

  return jsonb_build_object(
    'task', jsonb_build_object(
      'id', v_task.id,
      'is_completed', v_task.is_completed,
      'completed_at', v_task.completed_at,
      'completed_by', v_task.completed_by,
      'updated_at', v_task.updated_at
    ),
    'goal', case
      when v_has_goal then jsonb_build_object(
        'id', v_goal.id,
        'progress_pct', v_goal.progress_pct,
        'status', v_goal.status,
        'completed_at', v_goal.completed_at,
        'completed_by', v_goal.completed_by,
        'just_completed', v_goal_just_completed
      )
      else null
    end,
    'rewards', jsonb_build_object(
      'total_delta',
        coalesce((v_task_reward->>'delta')::integer, 0) +
        coalesce((v_goal_reward->>'delta')::integer, 0) +
        coalesce((v_clear_reward->>'delta')::integer, 0),
      'task_coins', coalesce((v_task_reward->>'delta')::integer, 0),
      'goal_coins', coalesce((v_goal_reward->>'delta')::integer, 0),
      'all_clear_coins', coalesce((v_clear_reward->>'delta')::integer, 0),
      'cap_reached', coalesce((v_task_reward->>'cap_reached')::boolean, false),
      'new_balance', v_balance
    )
  );
end;
$$;

-- ----------------------------------------------------------------------------
-- 10. Function Privileges
-- ----------------------------------------------------------------------------

revoke all on function
  public.handle_daily_tasks_before_write(),
  public.recompute_goal_progress(uuid),
  public.handle_daily_tasks_goal_progress(),
  public.handle_project_goals_before_update(),
  public.handle_project_goals_sync_sharing()
  from public, anon, authenticated;

revoke all on function
  public.award_task_completed(uuid),
  public.award_goal_completed(uuid),
  public.award_daily_tasks_clear(uuid, date),
  public.toggle_daily_task(uuid, boolean, date)
  from public, anon, authenticated;

grant execute on function
  public.award_task_completed(uuid),
  public.award_goal_completed(uuid),
  public.award_daily_tasks_clear(uuid, date),
  public.toggle_daily_task(uuid, boolean, date)
  to authenticated, service_role;

commit;
