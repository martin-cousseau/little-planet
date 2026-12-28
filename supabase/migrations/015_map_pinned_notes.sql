-- ============================================================================
-- 015_map_pinned_notes.sql
-- LIT-118: 24h Pinned Map Notes with Proximity Unwrap SFX & +1 Coin Reward.
--
--   Tier 1  Shared space   All verified members of space_id read active
--                          (non-expired) pins in their space. Only the author
--                          may insert, update, or delete their own pins.
--   Triggers               BEFORE INSERT enforces server-authoritative
--                          created_at = now(), updated_at = now(), and
--                          expires_at = now() + interval '24 hours'.
--                          BEFORE UPDATE keeps space_id, user_id, created_at,
--                          and expires_at immutable, and updates updated_at.
--   Rewards                SECURITY DEFINER RPC award_pin_created mints +1
--                          Sunlit Coin once per pin into
--                          public.space_currency_ledger (idempotent via
--                          source_ref 'map_pin_created:<pin_id>').
--
-- Safe to run more than once (IF NOT EXISTS / CREATE OR REPLACE / DROP IF EXISTS).
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- Table & Index
-- ----------------------------------------------------------------------------

create table if not exists public.map_pinned_notes (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  world_x double precision not null check (world_x between -1000 and 1000),
  world_y double precision not null check (world_y between -1000 and 1000),
  text text not null check (char_length(btrim(text)) between 1 and 240),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours')
);

create index if not exists map_pinned_notes_space_expires_idx
  on public.map_pinned_notes (space_id, expires_at);

-- ----------------------------------------------------------------------------
-- Triggers (server-authoritative 24h TTL & field immutability)
-- ----------------------------------------------------------------------------

create or replace function public.map_pinned_notes_before_insert()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_now timestamptz := now();
begin
  new.text := btrim(new.text);
  new.created_at := v_now;
  new.updated_at := v_now;
  new.expires_at := v_now + interval '24 hours';
  return new;
end;
$$;

create or replace function public.map_pinned_notes_before_update()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.space_id := old.space_id;
  new.user_id := old.user_id;
  new.created_at := old.created_at;
  new.expires_at := old.expires_at;
  new.text := btrim(new.text);
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists map_pinned_notes_before_insert_trg on public.map_pinned_notes;
create trigger map_pinned_notes_before_insert_trg
  before insert on public.map_pinned_notes
  for each row execute function public.map_pinned_notes_before_insert();

drop trigger if exists map_pinned_notes_before_update_trg on public.map_pinned_notes;
create trigger map_pinned_notes_before_update_trg
  before update on public.map_pinned_notes
  for each row execute function public.map_pinned_notes_before_update();

drop trigger if exists map_pinned_notes_touch on public.map_pinned_notes;
create trigger map_pinned_notes_touch
  before update on public.map_pinned_notes
  for each row execute function public.touch_updated_at();

revoke all on function
  public.map_pinned_notes_before_insert(),
  public.map_pinned_notes_before_update()
  from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Realtime publication & replica identity
-- ----------------------------------------------------------------------------

alter table public.map_pinned_notes replica identity full;

do $migration$
begin
  if exists (select 1 from pg_catalog.pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1
      from pg_catalog.pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'map_pinned_notes'
    )
  then
    execute 'alter publication supabase_realtime add table public.map_pinned_notes';
  end if;
end;
$migration$;

-- ----------------------------------------------------------------------------
-- Row-level security & minimal grants
-- ----------------------------------------------------------------------------

alter table public.map_pinned_notes enable row level security;

revoke all on public.map_pinned_notes from public, anon, authenticated;
grant all on public.map_pinned_notes to service_role;

grant select, delete on public.map_pinned_notes to authenticated;
grant insert (id, space_id, user_id, world_x, world_y, text)
  on public.map_pinned_notes to authenticated;
grant update (text, world_x, world_y)
  on public.map_pinned_notes to authenticated;

drop policy if exists map_pinned_notes_identified_user on public.map_pinned_notes;
create policy map_pinned_notes_identified_user
  on public.map_pinned_notes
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

drop policy if exists map_pinned_notes_select on public.map_pinned_notes;
create policy map_pinned_notes_select
  on public.map_pinned_notes
  for select
  to authenticated
  using (
    public.is_space_member(space_id)
    and expires_at > now()
  );

drop policy if exists map_pinned_notes_insert on public.map_pinned_notes;
create policy map_pinned_notes_insert
  on public.map_pinned_notes
  for insert
  to authenticated
  with check (
    user_id = (select auth.uid())
    and public.is_space_member(space_id)
  );

drop policy if exists map_pinned_notes_update on public.map_pinned_notes;
create policy map_pinned_notes_update
  on public.map_pinned_notes
  for update
  to authenticated
  using (
    user_id = (select auth.uid())
    and public.is_space_member(space_id)
    and expires_at > now()
  )
  with check (
    user_id = (select auth.uid())
    and public.is_space_member(space_id)
  );

drop policy if exists map_pinned_notes_delete on public.map_pinned_notes;
create policy map_pinned_notes_delete
  on public.map_pinned_notes
  for delete
  to authenticated
  using (
    user_id = (select auth.uid())
    and public.is_space_member(space_id)
  );

-- ----------------------------------------------------------------------------
-- SECURITY DEFINER Reward RPC: +1 Sunlit Coin once per newly created pin
-- ----------------------------------------------------------------------------

create or replace function public.award_pin_created(
  p_space_id uuid,
  p_pin_id uuid
)
returns table (awarded boolean, balance int)
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := (select auth.uid());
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

  -- Only reward a pin the caller actually created in this space.
  if p_pin_id is null or not exists (
    select 1 from public.map_pinned_notes n
    where n.id = p_pin_id
      and n.space_id = p_space_id
      and n.user_id = v_user
  ) then
    select coalesce(sum(l.delta), 0)::int into v_balance
    from public.space_currency_ledger l where l.space_id = p_space_id;
    return query select false, coalesce(v_balance, 0);
    return;
  end if;

  -- Serialize awards per space so concurrent partner rewards see an exact sum.
  perform pg_advisory_xact_lock(hashtextextended('space_coins:' || p_space_id::text, 0));

  v_source_ref := 'map_pin_created:' || p_pin_id::text;

  insert into public.space_currency_ledger (
    space_id, user_id, delta, reason, source_ref, metadata
  )
  values (
    p_space_id,
    v_user,
    1,
    'map_pin_created',
    v_source_ref,
    jsonb_build_object('pin_id', p_pin_id::text)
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

revoke all on function public.award_pin_created(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.award_pin_created(uuid, uuid)
  to authenticated, service_role;

commit;
