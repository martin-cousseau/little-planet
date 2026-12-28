-- ============================================================================
-- 010_ephemeral_moods.sql
-- LIT-101: Daily ephemeral Sims-style floating mood emoji, kiss-streak ladder,
-- 3-pet cozy lift, lazy expiry/lock & local-day reset, and Realtime sync.
--
--   Tier 1  Shared space   All verified members of space_id read every member's
--                          ephemeral mood. Direct client writes are revoked;
--                          every mutation goes through SECURITY DEFINER RPCs.
--
-- Safe to run more than once (IF NOT EXISTS / CREATE OR REPLACE / DROP IF EXISTS).
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- Tables
-- ----------------------------------------------------------------------------

create table if not exists public.ephemeral_moods (
  space_id uuid not null,
  user_id uuid not null,
  mood_date date not null,
  emoji text,
  source text not null default 'manual'
    check (source in ('manual', 'kiss_streak', 'kiss_locked', 'pet_lift')),
  kiss_streak int not null default 0 check (kiss_streak between 0 and 999),
  last_kiss_at timestamptz,
  streak_expires_at timestamptz,
  locked_at timestamptz,
  pet_count int not null default 0 check (pet_count between 0 and 99),
  last_pet_at timestamptz,
  pet_window_expires_at timestamptz,
  manual_set_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint ephemeral_moods_pkey primary key (space_id, user_id),
  constraint ephemeral_moods_membership_fkey
    foreign key (space_id, user_id)
    references public.space_members (space_id, user_id)
    on delete cascade,
  constraint ephemeral_moods_emoji_check
    check (
      emoji is null
      or (
        char_length(emoji) between 1 and 32
        and octet_length(emoji) between 1 and 64
        and emoji !~ '[\s\x00-\x1F\x7F]'
        and emoji !~ '^[\x00-\x7F]+$'
      )
    )
);

create index if not exists ephemeral_moods_space_updated_idx
  on public.ephemeral_moods (space_id, updated_at desc);

-- Internal idempotency & debounce log (no client grants).
create table if not exists public.ephemeral_mood_events (
  space_id uuid not null references public.spaces(id) on delete cascade,
  event_kind text not null check (event_kind in ('kiss', 'pet')),
  event_id text not null check (char_length(event_id) between 1 and 128),
  actor_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint ephemeral_mood_events_pkey primary key (space_id, event_kind, event_id)
);

create index if not exists ephemeral_mood_events_created_idx
  on public.ephemeral_mood_events (created_at);

drop trigger if exists ephemeral_moods_touch on public.ephemeral_moods;
create trigger ephemeral_moods_touch before update on public.ephemeral_moods
  for each row execute function public.touch_updated_at();

-- ----------------------------------------------------------------------------
-- Realtime publication & replica identity
-- ----------------------------------------------------------------------------

alter table public.ephemeral_moods replica identity full;

do $migration$
begin
  if exists (select 1 from pg_catalog.pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1
      from pg_catalog.pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'ephemeral_moods'
    )
  then
    execute 'alter publication supabase_realtime add table public.ephemeral_moods';
  end if;
end;
$migration$;

-- ----------------------------------------------------------------------------
-- Row-level security & minimal grants
-- ----------------------------------------------------------------------------

alter table public.ephemeral_moods enable row level security;
alter table public.ephemeral_mood_events enable row level security;

revoke all on table public.ephemeral_moods, public.ephemeral_mood_events
  from public, anon, authenticated;

-- Clients read via RPC or Realtime; direct client INSERT/UPDATE/DELETE is denied.
grant select on public.ephemeral_moods to authenticated;
grant all on table public.ephemeral_moods, public.ephemeral_mood_events
  to service_role;

drop policy if exists ephemeral_moods_identified_user on public.ephemeral_moods;
create policy ephemeral_moods_identified_user
  on public.ephemeral_moods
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

drop policy if exists ephemeral_moods_select on public.ephemeral_moods;
create policy ephemeral_moods_select
  on public.ephemeral_moods
  for select
  to authenticated
  using (public.is_space_member(ephemeral_moods.space_id));

-- ----------------------------------------------------------------------------
-- Internal pure helpers (not exposed to clients)
-- ----------------------------------------------------------------------------

create or replace function public.safe_local_timezone(p_tz text)
returns text
language plpgsql
stable
set search_path = ''
as $function$
declare
  v_tz text := coalesce(nullif(btrim(p_tz), ''), 'UTC');
begin
  if not exists (
    select 1 from pg_catalog.pg_timezone_names as tz where tz.name = v_tz
  ) then
    return 'UTC';
  end if;
  return v_tz;
end;
$function$;

create or replace function public.safe_local_date(p_tz text, p_at timestamptz default now())
returns date
language plpgsql
stable
set search_path = ''
as $function$
declare
  v_tz text := public.safe_local_timezone(p_tz);
begin
  return (p_at at time zone v_tz)::date;
end;
$function$;

-- Approved kiss-streak ladder:
--   1-2: 😚, 3-4: 🥰, 5-6: 😘, 7-9: 💓, 10: 🔞,
--   11+: cycles ['🌶️', '🍑', '🍆', '🔥', '💦'][(n - 11) % 5]
create or replace function public.kiss_streak_emoji(p_streak int)
returns text
language plpgsql
immutable
set search_path = ''
as $function$
declare
  v_spicy constant text[] := array['🌶️', '🍑', '🍆', '🔥', '💦'];
begin
  if p_streak is null or p_streak <= 0 then
    return null;
  elsif p_streak < 3 then
    return '😚';
  elsif p_streak < 5 then
    return '🥰';
  elsif p_streak < 7 then
    return '😘';
  elsif p_streak < 10 then
    return '💓';
  elsif p_streak = 10 then
    return '🔞';
  else
    return v_spicy[((p_streak - 11) % array_length(v_spicy, 1)) + 1];
  end if;
end;
$function$;

-- ----------------------------------------------------------------------------
-- Client RPCs (SECURITY DEFINER, search_path = '', out_* return columns)
-- ----------------------------------------------------------------------------

-- 1. Read all members' ephemeral moods in a space with lazy daily-reset & expiry lock.
create or replace function public.get_space_ephemeral_moods(p_space_id uuid)
returns table (
  out_space_id uuid,
  out_user_id uuid,
  out_mood_date date,
  out_owner_today date,
  out_owner_timezone text,
  out_emoji text,
  out_source text,
  out_kiss_streak int,
  out_last_kiss_at timestamptz,
  out_streak_expires_at timestamptz,
  out_locked_at timestamptz,
  out_pet_count int,
  out_pet_window_expires_at timestamptz,
  out_updated_at timestamptz,
  out_server_now timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_caller uuid := (select auth.uid());
  v_now timestamptz := now();
begin
  if v_caller is null or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  if p_space_id is null or not public.is_space_member(p_space_id) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  return query
  with scoped as (
    select
      m.space_id,
      m.user_id,
      public.safe_local_timezone(p.timezone) as owner_timezone,
      public.safe_local_date(p.timezone, v_now) as owner_today,
      em.mood_date,
      em.emoji,
      em.source,
      em.kiss_streak,
      em.last_kiss_at,
      em.streak_expires_at,
      em.locked_at,
      em.pet_count,
      em.pet_window_expires_at,
      em.updated_at
    from public.space_members as m
    join public.profiles as p on p.id = m.user_id
    left join public.ephemeral_moods as em
      on em.space_id = m.space_id and em.user_id = m.user_id
    where m.space_id = p_space_id
  )
  select
    s.space_id,
    s.user_id,
    case
      when s.mood_date is null or s.mood_date < s.owner_today then s.owner_today
      else s.mood_date
    end,
    s.owner_today,
    s.owner_timezone,
    case
      when s.mood_date is null or s.mood_date < s.owner_today then null::text
      else s.emoji
    end,
    case
      when s.mood_date is null or s.mood_date < s.owner_today then 'manual'::text
      when s.source = 'kiss_streak' and s.streak_expires_at is not null and s.streak_expires_at <= v_now
        then 'kiss_locked'::text
      else s.source
    end,
    case
      when s.mood_date is null or s.mood_date < s.owner_today then 0
      when s.streak_expires_at is not null and s.streak_expires_at <= v_now then 0
      else coalesce(s.kiss_streak, 0)
    end,
    case
      when s.mood_date is null or s.mood_date < s.owner_today then null::timestamptz
      else s.last_kiss_at
    end,
    case
      when s.mood_date is null or s.mood_date < s.owner_today then null::timestamptz
      when s.streak_expires_at is not null and s.streak_expires_at <= v_now then null::timestamptz
      else s.streak_expires_at
    end,
    case
      when s.mood_date is null or s.mood_date < s.owner_today then null::timestamptz
      when s.source = 'kiss_streak' and s.streak_expires_at is not null and s.streak_expires_at <= v_now
        then s.streak_expires_at
      else s.locked_at
    end,
    case
      when s.mood_date is null or s.mood_date < s.owner_today then 0
      when s.pet_window_expires_at is null or s.pet_window_expires_at <= v_now then 0
      else coalesce(s.pet_count, 0)
    end,
    case
      when s.mood_date is null or s.mood_date < s.owner_today then null::timestamptz
      when s.pet_window_expires_at is null or s.pet_window_expires_at <= v_now then null::timestamptz
      else s.pet_window_expires_at
    end,
    coalesce(s.updated_at, v_now),
    v_now
  from scoped as s;
end;
$function$;

-- 2. Manually set or clear caller's own ephemeral mood (always wins & resets active streaks).
create or replace function public.set_ephemeral_mood(
  p_space_id uuid,
  p_emoji text default null
)
returns table (
  out_space_id uuid,
  out_user_id uuid,
  out_mood_date date,
  out_emoji text,
  out_source text,
  out_kiss_streak int,
  out_streak_expires_at timestamptz,
  out_locked_at timestamptz,
  out_updated_at timestamptz,
  out_server_now timestamptz
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller uuid := (select auth.uid());
  v_now timestamptz := now();
  v_tz text;
  v_today date;
  v_clean text := nullif(btrim(p_emoji), '');
  v_row public.ephemeral_moods%rowtype;
begin
  if v_caller is null or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  if p_space_id is null or not public.is_space_member(p_space_id) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  if v_clean is not null then
    if char_length(v_clean) > 32
      or octet_length(v_clean) > 64
      or v_clean ~ '[\s\x00-\x1F\x7F]'
      or v_clean ~ '^[\x00-\x7F]+$'
    then
      raise exception 'INVALID_EMOJI' using errcode = 'P0001';
    end if;
  end if;

  select p.timezone into v_tz from public.profiles as p where p.id = v_caller;
  v_today := public.safe_local_date(v_tz, v_now);

  insert into public.ephemeral_moods as em (
    space_id, user_id, mood_date, emoji, source,
    kiss_streak, last_kiss_at, streak_expires_at, locked_at,
    pet_count, last_pet_at, pet_window_expires_at, manual_set_at, updated_at
  )
  values (
    p_space_id, v_caller, v_today, v_clean, 'manual',
    0, null, null, null,
    0, null, null, case when v_clean is not null then v_now else null end, v_now
  )
  on conflict on constraint ephemeral_moods_pkey do update
    set mood_date = excluded.mood_date,
        emoji = excluded.emoji,
        source = 'manual',
        kiss_streak = 0,
        last_kiss_at = null,
        streak_expires_at = null,
        locked_at = null,
        pet_count = 0,
        last_pet_at = null,
        pet_window_expires_at = null,
        manual_set_at = excluded.manual_set_at,
        updated_at = v_now
  returning em.* into v_row;

  return query select
    v_row.space_id, v_row.user_id, v_row.mood_date, v_row.emoji, v_row.source,
    v_row.kiss_streak, v_row.streak_expires_at, v_row.locked_at, v_row.updated_at, v_now;
end;
$function$;

-- 3. Server-authoritative kiss-streak increment (idempotent per event_id, 3s rate limit, 3m window).
-- Note: An event_id rejected by the 3s rate limit is already inserted in ephemeral_mood_events,
-- so retrying the same event_id returns out_deduplicated = true without incrementing.
create or replace function public.record_kiss_ephemeral_mood(
  p_space_id uuid,
  p_target_user_id uuid,
  p_event_id text
)
returns table (
  out_space_id uuid,
  out_user_id uuid,
  out_mood_date date,
  out_emoji text,
  out_source text,
  out_kiss_streak int,
  out_streak_expires_at timestamptz,
  out_locked_at timestamptz,
  out_updated_at timestamptz,
  out_deduplicated boolean,
  out_rate_limited boolean,
  out_server_now timestamptz
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller uuid := (select auth.uid());
  v_now timestamptz := now();
  v_window constant interval := interval '3 minutes';
  v_min_gap constant interval := interval '3 seconds';
  v_event text := nullif(btrim(p_event_id), '');
  v_inserted text;
  v_last_pair_kiss timestamptz;
  v_uid uuid;
  v_tz text;
  v_today date;
  v_cur public.ephemeral_moods%rowtype;
  v_has_cur boolean;
  v_next_streak int;
  v_manual_pinned boolean;
  v_next_emoji text;
  v_next_source text;
  v_next_locked timestamptz;
begin
  if v_caller is null or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  if p_space_id is null or p_target_user_id is null or p_target_user_id = v_caller
    or v_event is null or char_length(v_event) > 128
  then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001';
  end if;

  if not exists (
    select 1 from public.space_members as m where m.space_id = p_space_id and m.user_id = v_caller
  ) or not exists (
    select 1 from public.space_members as m where m.space_id = p_space_id and m.user_id = p_target_user_id
  ) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  -- Serialize concurrent initiator + recipient calls for the same space.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('ephemeral_mood:' || p_space_id::text, 0)
  );

  -- Lazy cleanup of old idempotency keys (> 1 hour).
  delete from public.ephemeral_mood_events as e
  where e.space_id = p_space_id and e.created_at < v_now - interval '1 hour';

  insert into public.ephemeral_mood_events as eme (
    space_id, event_kind, event_id, actor_id, created_at
  )
  values (p_space_id, 'kiss', v_event, v_caller, v_now)
  on conflict on constraint ephemeral_mood_events_pkey do nothing
  returning eme.event_id into v_inserted;

  if v_inserted is null then
    return query
    select
      g.out_space_id, g.out_user_id, g.out_mood_date, g.out_emoji, g.out_source,
      g.out_kiss_streak, g.out_streak_expires_at, g.out_locked_at, g.out_updated_at,
      true, false, v_now
    from public.get_space_ephemeral_moods(p_space_id) as g
    where g.out_user_id in (v_caller, p_target_user_id);
    return;
  end if;

  -- Server-side anti-spam guard: matches 3.7s kiss animation + cooldown cadence.
  select max(em.last_kiss_at) into v_last_pair_kiss
  from public.ephemeral_moods as em
  where em.space_id = p_space_id and em.user_id in (v_caller, p_target_user_id);

  if v_last_pair_kiss is not null and (v_now - v_last_pair_kiss) < v_min_gap then
    return query
    select
      g.out_space_id, g.out_user_id, g.out_mood_date, g.out_emoji, g.out_source,
      g.out_kiss_streak, g.out_streak_expires_at, g.out_locked_at, g.out_updated_at,
      false, true, v_now
    from public.get_space_ephemeral_moods(p_space_id) as g
    where g.out_user_id in (v_caller, p_target_user_id);
    return;
  end if;

  -- Advance both partners' rows independently respecting each user's timezone & manual pin.
  foreach v_uid in array array[v_caller, p_target_user_id]
  loop
    select p.timezone into v_tz from public.profiles as p where p.id = v_uid;
    v_today := public.safe_local_date(v_tz, v_now);

    select em.* into v_cur
    from public.ephemeral_moods as em
    where em.space_id = p_space_id and em.user_id = v_uid
    for update;
    v_has_cur := found;

    if not v_has_cur or v_cur.mood_date < v_today then
      v_next_streak := 1;
      v_manual_pinned := false;
      v_next_emoji := public.kiss_streak_emoji(v_next_streak);
      v_next_source := 'kiss_streak';
      v_next_locked := null;
    else
      v_manual_pinned := (v_cur.source = 'manual' and v_cur.emoji is not null);
      if v_cur.streak_expires_at is not null and v_cur.streak_expires_at > v_now then
        v_next_streak := least(999, v_cur.kiss_streak + 1);
      else
        v_next_streak := 1;
      end if;

      -- Manual choice holds through kisses #1-#2; intentional streak (#3+) breaks through.
      if v_manual_pinned and v_next_streak < 3 then
        v_next_emoji := v_cur.emoji;
        v_next_source := 'manual';
        v_next_locked := null;
      else
        v_next_emoji := public.kiss_streak_emoji(v_next_streak);
        v_next_source := 'kiss_streak';
        v_next_locked := null;
      end if;
    end if;

    insert into public.ephemeral_moods as em (
      space_id, user_id, mood_date, emoji, source,
      kiss_streak, last_kiss_at, streak_expires_at, locked_at, updated_at
    )
    values (
      p_space_id, v_uid, v_today, v_next_emoji, v_next_source,
      v_next_streak, v_now, v_now + v_window, v_next_locked, v_now
    )
    on conflict on constraint ephemeral_moods_pkey do update
      set mood_date = excluded.mood_date,
          emoji = excluded.emoji,
          source = excluded.source,
          kiss_streak = excluded.kiss_streak,
          last_kiss_at = excluded.last_kiss_at,
          streak_expires_at = excluded.streak_expires_at,
          locked_at = excluded.locked_at,
          pet_count = case when em.mood_date < excluded.mood_date then 0 else em.pet_count end,
          last_pet_at = case when em.mood_date < excluded.mood_date then null else em.last_pet_at end,
          pet_window_expires_at = case
            when em.mood_date < excluded.mood_date then null
            else em.pet_window_expires_at
          end,
          manual_set_at = case
            when em.mood_date < excluded.mood_date then null
            when excluded.source = 'manual' then em.manual_set_at
            else null
          end,
          updated_at = v_now;
  end loop;

  return query
  select
    em.space_id, em.user_id, em.mood_date, em.emoji, em.source,
    em.kiss_streak, em.streak_expires_at, em.locked_at, em.updated_at,
    false, false, v_now
  from public.ephemeral_moods as em
  where em.space_id = p_space_id and em.user_id in (v_caller, p_target_user_id);
end;
$function$;

-- 4. Server-authoritative 3-pet mood lift (strict 3-minute window from pet #1;
-- resets stale-day mood before counting; never overrides manual, active kiss, or locked kiss).
create or replace function public.record_pet_ephemeral_mood(
  p_space_id uuid,
  p_pet_id uuid,
  p_event_id text
)
returns table (
  out_space_id uuid,
  out_user_id uuid,
  out_mood_date date,
  out_emoji text,
  out_source text,
  out_pet_count int,
  out_pet_window_expires_at timestamptz,
  out_lifted boolean,
  out_updated_at timestamptz,
  out_server_now timestamptz
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller uuid := (select auth.uid());
  v_now timestamptz := now();
  v_window constant interval := interval '3 minutes';
  v_min_gap constant interval := interval '800 milliseconds';
  v_event text := nullif(btrim(p_event_id), '');
  v_inserted text;
  v_tz text;
  v_today date;
  v_cur public.ephemeral_moods%rowtype;
  v_has_cur boolean;
  v_base_emoji text;
  v_base_source text;
  v_base_kiss_streak int;
  v_base_last_kiss_at timestamptz;
  v_base_streak_expires_at timestamptz;
  v_base_locked_at timestamptz;
  v_base_manual_set_at timestamptz;
  v_base_pet_count int;
  v_base_pet_window_expires_at timestamptz;
  v_next_count int;
  v_next_pet_window_expires_at timestamptz;
  v_can_lift boolean;
  v_lifted boolean := false;
  v_next_emoji text;
  v_next_source text;
  v_row public.ephemeral_moods%rowtype;
begin
  if v_caller is null or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  if p_space_id is null or p_pet_id is null or v_event is null or char_length(v_event) > 128 then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001';
  end if;

  if not public.is_space_member(p_space_id) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  if not exists (
    select 1 from public.pets as pet
    where pet.id = p_pet_id and pet.space_id = p_space_id and pet.dying_at is null
  ) then
    raise exception 'PET_NOT_FOUND' using errcode = 'P0001';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('ephemeral_mood_pet:' || p_space_id::text || ':' || v_caller::text, 0)
  );

  delete from public.ephemeral_mood_events as e
  where e.space_id = p_space_id and e.created_at < v_now - interval '1 hour';

  insert into public.ephemeral_mood_events as eme (
    space_id, event_kind, event_id, actor_id, created_at
  )
  values (p_space_id, 'pet', v_event, v_caller, v_now)
  on conflict on constraint ephemeral_mood_events_pkey do nothing
  returning eme.event_id into v_inserted;

  select p.timezone into v_tz from public.profiles as p where p.id = v_caller;
  v_today := public.safe_local_date(v_tz, v_now);

  select em.* into v_cur
  from public.ephemeral_moods as em
  where em.space_id = p_space_id and em.user_id = v_caller
  for update;
  v_has_cur := found;

  if v_inserted is null
    or (v_has_cur and v_cur.last_pet_at is not null and (v_now - v_cur.last_pet_at) < v_min_gap)
  then
    return query
    select
      g.out_space_id, g.out_user_id, g.out_mood_date, g.out_emoji, g.out_source,
      g.out_pet_count, g.out_pet_window_expires_at, false, g.out_updated_at, v_now
    from public.get_space_ephemeral_moods(p_space_id) as g
    where g.out_user_id = v_caller;
    return;
  end if;

  -- Stale-day reset BEFORE counting the pet so yesterday's emoji/kiss state never carries into today.
  if not v_has_cur or v_cur.mood_date < v_today then
    v_base_emoji := null;
    v_base_source := 'manual';
    v_base_kiss_streak := 0;
    v_base_last_kiss_at := null;
    v_base_streak_expires_at := null;
    v_base_locked_at := null;
    v_base_manual_set_at := null;
    v_base_pet_count := 0;
    v_base_pet_window_expires_at := null;
  else
    v_base_emoji := v_cur.emoji;
    v_base_last_kiss_at := v_cur.last_kiss_at;
    v_base_manual_set_at := v_cur.manual_set_at;
    v_base_pet_count := v_cur.pet_count;
    v_base_pet_window_expires_at := v_cur.pet_window_expires_at;

    if v_cur.source = 'kiss_streak'
      and v_cur.streak_expires_at is not null
      and v_cur.streak_expires_at <= v_now
    then
      v_base_source := 'kiss_locked';
      v_base_kiss_streak := 0;
      v_base_streak_expires_at := null;
      v_base_locked_at := v_cur.streak_expires_at;
    elsif v_cur.streak_expires_at is not null and v_cur.streak_expires_at <= v_now then
      v_base_source := v_cur.source;
      v_base_kiss_streak := 0;
      v_base_streak_expires_at := null;
      v_base_locked_at := v_cur.locked_at;
    else
      v_base_source := v_cur.source;
      v_base_kiss_streak := v_cur.kiss_streak;
      v_base_streak_expires_at := v_cur.streak_expires_at;
      v_base_locked_at := v_cur.locked_at;
    end if;
  end if;

  -- Strict 3-minute window from pet #1 (never extended on subsequent pets).
  if v_base_pet_count > 0
    and v_base_pet_window_expires_at is not null
    and v_base_pet_window_expires_at > v_now
  then
    v_next_count := least(99, v_base_pet_count + 1);
    v_next_pet_window_expires_at := v_base_pet_window_expires_at;
  else
    v_next_count := 1;
    v_next_pet_window_expires_at := v_now + v_window;
  end if;

  -- Pet lift only applies when empty or already pet_lift; never overrides manual, active kiss, or locked kiss.
  v_can_lift := (v_base_emoji is null or v_base_source = 'pet_lift');
  if v_can_lift and v_next_count >= 3 then
    v_lifted := true;
    v_next_count := 0;
    v_next_pet_window_expires_at := null;
    v_next_emoji := case when v_base_emoji = '🐾' then '🥹' else '🐾' end;
    v_next_source := 'pet_lift';
  else
    v_next_emoji := v_base_emoji;
    v_next_source := v_base_source;
  end if;

  insert into public.ephemeral_moods as em (
    space_id, user_id, mood_date, emoji, source,
    kiss_streak, last_kiss_at, streak_expires_at, locked_at,
    pet_count, last_pet_at, pet_window_expires_at, manual_set_at, updated_at
  )
  values (
    p_space_id, v_caller, v_today, v_next_emoji, v_next_source,
    v_base_kiss_streak, v_base_last_kiss_at, v_base_streak_expires_at, v_base_locked_at,
    v_next_count, v_now, v_next_pet_window_expires_at, v_base_manual_set_at, v_now
  )
  on conflict on constraint ephemeral_moods_pkey do update
    set mood_date = excluded.mood_date,
        emoji = excluded.emoji,
        source = excluded.source,
        kiss_streak = excluded.kiss_streak,
        last_kiss_at = excluded.last_kiss_at,
        streak_expires_at = excluded.streak_expires_at,
        locked_at = excluded.locked_at,
        pet_count = excluded.pet_count,
        last_pet_at = excluded.last_pet_at,
        pet_window_expires_at = excluded.pet_window_expires_at,
        manual_set_at = excluded.manual_set_at,
        updated_at = v_now
  returning em.* into v_row;

  return query select
    v_row.space_id, v_row.user_id, v_row.mood_date, v_row.emoji, v_row.source,
    v_row.pet_count, v_row.pet_window_expires_at, v_lifted, v_row.updated_at, v_now;
end;
$function$;

-- ----------------------------------------------------------------------------
-- Function grants
-- ----------------------------------------------------------------------------

revoke all on function
  public.safe_local_timezone(text),
  public.safe_local_date(text, timestamptz),
  public.kiss_streak_emoji(int),
  public.get_space_ephemeral_moods(uuid),
  public.set_ephemeral_mood(uuid, text),
  public.record_kiss_ephemeral_mood(uuid, uuid, text),
  public.record_pet_ephemeral_mood(uuid, uuid, text)
  from public, anon, authenticated;

grant execute on function
  public.get_space_ephemeral_moods(uuid),
  public.set_ephemeral_mood(uuid, text),
  public.record_kiss_ephemeral_mood(uuid, uuid, text),
  public.record_pet_ephemeral_mood(uuid, uuid, text)
  to authenticated, service_role;

commit;
