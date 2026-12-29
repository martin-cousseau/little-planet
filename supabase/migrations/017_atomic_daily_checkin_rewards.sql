-- ============================================================================
-- 017_atomic_daily_checkin_rewards.sql
-- LIT-142: Atomic, timezone-safe, globally idempotent daily check-in rewards.
--
-- Fixes three gaps in 005_daily_checkin_shared_rewards.sql:
--   1. Atomicity: awards +25 Sunlit Coins directly from an AFTER INSERT OR
--      UPDATE trigger on public.daily_checkins so saving an eligible check-in
--      cannot lose its reward if a follow-up client RPC fails or drops.
--   2. Timezone safety: accepts the user's actual local calendar day in
--      positive and negative UTC offsets (instead of rejecting v_day > UTC
--      current_date) while still preventing past-date and future-date farming.
--   3. Cross-space uniqueness: enforces at most one daily_checkin reward per
--      user per local calendar day across ALL spaces via a partial unique
--      index on public.space_currency_ledger (user_id, source_ref).
--
-- Preserves the public.award_daily_checkin(uuid, date) RPC signature and
-- return contract (awarded boolean, balance int) so both existing deployed
-- clients and updated clients receive awarded = true exactly once for coin
-- toast and sound feedback without minting duplicate coins.
--
-- Does NOT backfill historical check-ins, preserves all existing RLS policies
-- and table grants, and is safe to run more than once.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Global per-user per-local-day uniqueness across spaces
-- ----------------------------------------------------------------------------

create unique index if not exists space_currency_ledger_daily_checkin_user_source_ref_idx
  on public.space_currency_ledger (user_id, source_ref)
  where reason = 'daily_checkin' and source_ref is not null;

-- ----------------------------------------------------------------------------
-- Internal date-eligibility helper (not exposed to clients)
-- ----------------------------------------------------------------------------

-- The check-in panel records the device's local calendar day, which can differ
-- from the saved profiles.timezone (for example while travelling). Accept any
-- date that is currently the local day somewhere on Earth (UTC-12:00..UTC+14:00).
-- This guarantees a reward for every check-in saved for the device's today,
-- without changing the profile timezone used by other features.
-- Uniqueness per user and date still limits each local day to one reward.
create or replace function public.is_eligible_daily_checkin_date(
  p_checkin_date date,
  p_at timestamptz default now()
)
returns boolean
language sql
immutable
set search_path = ''
as $function$
  select coalesce(
    p_checkin_date between
      ((p_at at time zone 'UTC') - interval '12 hours')::date
      and ((p_at at time zone 'UTC') + interval '14 hours')::date,
    false
  );
$function$;

-- ----------------------------------------------------------------------------
-- Atomic trigger on public.daily_checkins
-- ----------------------------------------------------------------------------

-- Awards +25 Sunlit Coins atomically when an eligible daily check-in is
-- inserted or updated (so a previously unrewarded check-in for today can still
-- receive its one-time reward on save/edit). Duplicate writes, edits, delete +
-- recreate, and cross-space attempts are no-ops via the unique index.
create or replace function public.trg_award_daily_checkin_on_save()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_source_ref text;
begin
  if new.space_id is null or new.user_id is null or new.checkin_date is null then
    return new;
  end if;

  -- Match the RPC: anonymous sessions do not earn daily check-in coins.
  if coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
    return new;
  end if;

  if not exists (
    select 1
    from public.space_members sm
    where sm.space_id = new.space_id
      and sm.user_id = new.user_id
  ) then
    return new;
  end if;

  if not public.is_eligible_daily_checkin_date(new.checkin_date, now()) then
    return new;
  end if;

  -- Serialize per space (matching award_* RPCs) and per user across spaces.
  perform pg_advisory_xact_lock(hashtextextended('space_coins:' || new.space_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('daily_checkin_user:' || new.user_id::text, 0));

  v_source_ref := 'daily_checkin:' || new.user_id::text || ':' || to_char(new.checkin_date, 'YYYY-MM-DD');

  insert into public.space_currency_ledger (
    space_id, user_id, delta, reason, source_ref, metadata
  )
  values (
    new.space_id,
    new.user_id,
    25,
    'daily_checkin',
    v_source_ref,
    jsonb_build_object(
      'checkin_date', to_char(new.checkin_date, 'YYYY-MM-DD'),
      'checkin_id', new.id::text,
      'awarded_by', 'trigger',
      'client_notified', false
    )
  )
  on conflict do nothing;

  return new;
end;
$function$;

drop trigger if exists daily_checkins_award_coins on public.daily_checkins;
create trigger daily_checkins_award_coins
  after insert or update on public.daily_checkins
  for each row
  execute function public.trg_award_daily_checkin_on_save();

-- ----------------------------------------------------------------------------
-- Updated RPC: preserves signature/contract & one-time client feedback
-- ----------------------------------------------------------------------------

-- Preserves the exact signature and return contract of 005's award_daily_checkin:
--   * If the check-in save trigger already minted today's +25 ledger row in
--     p_space_id, acknowledges it atomically once (client_notified: false -> true)
--     and returns awarded = true with the updated balance so both older and
--     updated clients show the coin toast and play the coin sound exactly once.
--   * If no ledger row exists yet for an eligible saved check-in (e.g. a
--     pre-017 check-in for today), mints +25 once and returns awarded = true.
--   * Subsequent calls, edits, delete + recreate, cross-space claims, or
--     ineligible past/future dates return awarded = false and never mint twice.
create or replace function public.award_daily_checkin(
  p_space_id uuid,
  p_checkin_date date default current_date
)
returns table (awarded boolean, balance int)
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_user uuid := (select auth.uid());
  v_day date;
  v_tz text;
  v_source_ref text;
  v_inserted_id uuid;
  v_acknowledged_id uuid;
  v_balance int;
begin
  if v_user is null or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  if p_space_id is null or not public.is_space_member(p_space_id) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  if p_checkin_date is not null then
    v_day := p_checkin_date;
  else
    select p.timezone
    into v_tz
    from public.profiles p
    where p.id = v_user;

    v_tz := nullif(btrim(v_tz), '');
    if v_tz is not null and exists (
      select 1
      from pg_catalog.pg_timezone_names tz
      where tz.name = v_tz
    ) then
      v_day := (now() at time zone v_tz)::date;
    else
      v_day := (now() at time zone 'UTC')::date;
    end if;
  end if;

  if not public.is_eligible_daily_checkin_date(v_day, now()) then
    select coalesce(sum(l.delta), 0)::int into v_balance
    from public.space_currency_ledger l
    where l.space_id = p_space_id;
    return query select false, coalesce(v_balance, 0);
    return;
  end if;

  if not exists (
    select 1
    from public.daily_checkins c
    where c.space_id = p_space_id
      and c.user_id = v_user
      and c.checkin_date = v_day
  ) then
    select coalesce(sum(l.delta), 0)::int into v_balance
    from public.space_currency_ledger l
    where l.space_id = p_space_id;
    return query select false, coalesce(v_balance, 0);
    return;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('space_coins:' || p_space_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('daily_checkin_user:' || v_user::text, 0));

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
    jsonb_build_object(
      'checkin_date', to_char(v_day, 'YYYY-MM-DD'),
      'awarded_by', 'rpc',
      'client_notified', true
    )
  )
  on conflict do nothing
  returning id into v_inserted_id;

  if v_inserted_id is null then
    update public.space_currency_ledger l
    set metadata = coalesce(l.metadata, '{}'::jsonb) || jsonb_build_object('client_notified', true)
    where l.space_id = p_space_id
      and l.user_id = v_user
      and l.reason = 'daily_checkin'
      and l.source_ref = v_source_ref
      and l.metadata ->> 'client_notified' = 'false'
    returning l.id into v_acknowledged_id;
  end if;

  select coalesce(sum(l.delta), 0)::int
  into v_balance
  from public.space_currency_ledger l
  where l.space_id = p_space_id;

  return query select (v_inserted_id is not null or v_acknowledged_id is not null), coalesce(v_balance, 0);
end;
$function$;

-- ----------------------------------------------------------------------------
-- Explicit function privileges
-- ----------------------------------------------------------------------------

revoke all on function public.is_eligible_daily_checkin_date(date, timestamptz),
  public.trg_award_daily_checkin_on_save()
  from public, anon, authenticated;
grant execute on function public.is_eligible_daily_checkin_date(date, timestamptz),
  public.trg_award_daily_checkin_on_save()
  to service_role;

revoke all on function public.award_daily_checkin(uuid, date)
  from public, anon, authenticated;
grant execute on function public.award_daily_checkin(uuid, date)
  to authenticated, service_role;
