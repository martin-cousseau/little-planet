-- ============================================================================
-- 005_daily_checkin_shared_rewards.sql
-- Shared space Sunlit Coin rewards for daily check-ins.
--
--   Tier 1  Shared space   Every member of space_id shares one Sunlit Coin
--                          balance backed by public.space_currency_ledger.
--                          A player earns +25 Sunlit Coins on their first
--                          daily check-in of a calendar day, enforced by a
--                          unique (space_id, source_ref) index on
--                          'daily_checkin:<user_id>:<YYYY-MM-DD>'.
--
-- Safe to run more than once (IF NOT EXISTS / CREATE OR REPLACE / DROP POLICY
-- IF EXISTS).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Shared coin ledger (reuses public.space_currency_ledger from 004)
-- ----------------------------------------------------------------------------

create table if not exists public.space_currency_ledger (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  delta int not null,
  reason text not null check (char_length(reason) between 1 and 64),
  source_ref text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.space_currency_ledger
  add column if not exists source_ref text;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'space_currency_ledger_source_ref_len'
      and conrelid = 'public.space_currency_ledger'::regclass
  ) then
    alter table public.space_currency_ledger
      add constraint space_currency_ledger_source_ref_len
      check (source_ref is null or char_length(source_ref) between 1 and 160);
  end if;
end;
$$;

create index if not exists space_currency_ledger_space_idx
  on public.space_currency_ledger (space_id, created_at desc);

create index if not exists space_currency_ledger_user_idx
  on public.space_currency_ledger (user_id);

-- Prevents duplicate rewards per space and source reference, e.g.
-- 'daily_checkin:<user_id>:<YYYY-MM-DD>', while allowing NULL source_ref
-- for legacy or workout-ID-keyed rows.
create unique index if not exists space_currency_ledger_space_source_ref_idx
  on public.space_currency_ledger (space_id, source_ref)
  where source_ref is not null;

-- ----------------------------------------------------------------------------
-- Row-level security
-- ----------------------------------------------------------------------------

alter table public.space_currency_ledger enable row level security;

revoke all on public.space_currency_ledger from public, anon, authenticated;
grant select, insert, update, delete on public.space_currency_ledger to authenticated;
grant all on public.space_currency_ledger to service_role;

-- Any member of the space reads the shared ledger. Direct client writes are
-- limited to the caller's own rows without a source_ref (e.g. gym workouts);
-- source_ref-keyed rewards such as daily_checkin are minted only via
-- SECURITY DEFINER RPCs.
drop policy if exists space_currency_ledger_select on public.space_currency_ledger;
create policy space_currency_ledger_select on public.space_currency_ledger
  for select to authenticated
  using ((select auth.uid()) is not null and public.is_space_member(space_id));

drop policy if exists space_currency_ledger_insert on public.space_currency_ledger;
create policy space_currency_ledger_insert on public.space_currency_ledger
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and public.is_space_member(space_id)
    and source_ref is null
  );

drop policy if exists space_currency_ledger_update on public.space_currency_ledger;
create policy space_currency_ledger_update on public.space_currency_ledger
  for update to authenticated
  using (
    user_id = (select auth.uid())
    and public.is_space_member(space_id)
    and source_ref is null
  )
  with check (
    user_id = (select auth.uid())
    and public.is_space_member(space_id)
    and source_ref is null
  );

drop policy if exists space_currency_ledger_delete on public.space_currency_ledger;
create policy space_currency_ledger_delete on public.space_currency_ledger
  for delete to authenticated
  using (
    user_id = (select auth.uid())
    and public.is_space_member(space_id)
    and source_ref is null
  );

-- ----------------------------------------------------------------------------
-- Shared balance view
-- ----------------------------------------------------------------------------

create or replace view public.space_coin_balances
with (security_invoker = true) as
  select
    s.id as space_id,
    coalesce(sum(l.delta), 0)::int as balance
  from public.spaces s
  left join public.space_currency_ledger l on l.space_id = s.id
  where (select auth.uid()) is not null
    and public.is_space_member(s.id)
  group by s.id;

revoke all on public.space_coin_balances from public, anon, authenticated;
grant select on public.space_coin_balances to authenticated;
grant all on public.space_coin_balances to service_role;

-- ----------------------------------------------------------------------------
-- RPCs
-- ----------------------------------------------------------------------------

-- Reads the shared Sunlit Coin balance for a space the caller belongs to.
create or replace function public.get_space_coin_balance(p_space_id uuid)
returns int
language plpgsql stable security definer set search_path = public as $$
declare
  v_user uuid := (select auth.uid());
  v_balance int;
begin
  if v_user is null or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  if p_space_id is null or not public.is_space_member(p_space_id) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  select coalesce(sum(l.delta), 0)::int
  into v_balance
  from public.space_currency_ledger l
  where l.space_id = p_space_id;

  return coalesce(v_balance, 0);
end;
$$;

-- Awards +25 Sunlit Coins to the shared planet balance on the caller's first
-- daily check-in for p_checkin_date. Idempotent per (space_id, user_id, day):
-- subsequent calls for the same day return awarded = false and the unchanged
-- balance.
create or replace function public.award_daily_checkin(
  p_space_id uuid,
  p_checkin_date date default current_date
)
returns table (awarded boolean, balance int)
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := (select auth.uid());
  v_day date := coalesce(p_checkin_date, current_date);
  v_source_ref text;
  v_inserted_id uuid;
  v_balance int;
begin
  if v_user is null or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  if p_space_id is null or not public.is_space_member(p_space_id) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  -- Only reward a check-in the caller actually saved, and only for today or
  -- yesterday (timezone slack). Past-dated or future check-ins never mint coins.
  if v_day < current_date - 1 or v_day > current_date then
    select coalesce(sum(l.delta), 0)::int into v_balance
    from public.space_currency_ledger l where l.space_id = p_space_id;
    return query select false, coalesce(v_balance, 0);
    return;
  end if;

  if not exists (
    select 1 from public.daily_checkins c
    where c.space_id = p_space_id and c.user_id = v_user and c.checkin_date = v_day
  ) then
    select coalesce(sum(l.delta), 0)::int into v_balance
    from public.space_currency_ledger l where l.space_id = p_space_id;
    return query select false, coalesce(v_balance, 0);
    return;
  end if;

  -- Serialize awards per space so concurrent partner check-ins see an exact sum.
  perform pg_advisory_xact_lock(hashtextextended('space_coins:' || p_space_id::text, 0));

  v_source_ref := 'daily_checkin:' || v_user::text || ':' || to_char(v_day, 'YYYY-MM-DD');

  insert into public.space_currency_ledger (
    space_id, user_id, delta, reason, source_ref, metadata
  )
  values (
    p_space_id,
    v_user,
    25,
    'daily_checkin',
    v_source_ref,
    jsonb_build_object('checkin_date', to_char(v_day, 'YYYY-MM-DD'))
  )
  on conflict (space_id, source_ref) where source_ref is not null do nothing
  returning id into v_inserted_id;

  select coalesce(sum(l.delta), 0)::int
  into v_balance
  from public.space_currency_ledger l
  where l.space_id = p_space_id;

  return query select (v_inserted_id is not null), coalesce(v_balance, 0);
end;
$$;

revoke all on function public.get_space_coin_balance(uuid),
  public.award_daily_checkin(uuid, date)
  from public, anon, authenticated;
grant execute on function public.get_space_coin_balance(uuid),
  public.award_daily_checkin(uuid, date)
  to authenticated, service_role;
