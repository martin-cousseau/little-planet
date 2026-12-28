-- ============================================================================
-- 006_shared_pets_realtime.sql
-- Shared planet pets live sync (Realtime publication + REPLICA IDENTITY FULL)
-- and server-authoritative synchronized Grim Reaper death protocol.
--
--   Tier 1  Shared space   All members of space_id share every pet row.
--                          Direct client writes cannot forge death columns or
--                          edit/hard-delete a pet once dying_at is set.
--
-- Safe to run more than once (IF NOT EXISTS / CREATE OR REPLACE / DROP IF EXISTS).
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Soft-death columns, updated_at, sequence & index on public.pets
-- ----------------------------------------------------------------------------

create sequence if not exists public.pet_death_seq;
revoke all on sequence public.pet_death_seq from public, anon, authenticated;

alter table public.pets
  add column if not exists updated_at timestamptz not null default now();
alter table public.pets
  add column if not exists dying_at timestamptz;
alter table public.pets
  add column if not exists death_reason text;
alter table public.pets
  add column if not exists killed_by uuid references public.profiles(id) on delete set null;
alter table public.pets
  add column if not exists death_x numeric(6,2);
alter table public.pets
  add column if not exists death_y numeric(6,2);
alter table public.pets
  add column if not exists death_seq bigint;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'pets_death_reason_check'
      and conrelid = 'public.pets'::regclass
  ) then
    alter table public.pets
      add constraint pets_death_reason_check
      check (death_reason is null or death_reason in ('killed', 'neglect'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'pets_dying_consistency_check'
      and conrelid = 'public.pets'::regclass
  ) then
    alter table public.pets
      add constraint pets_dying_consistency_check
      check (
        (dying_at is null and death_reason is null and killed_by is null
          and death_x is null and death_y is null and death_seq is null)
        or
        (dying_at is not null and death_reason is not null
          and death_x is not null and death_y is not null and death_seq is not null)
      );
  end if;
end;
$$;

create index if not exists pets_space_dying_idx
  on public.pets (space_id, dying_at)
  where dying_at is not null;

drop trigger if exists pets_touch on public.pets;
create trigger pets_touch before update on public.pets
  for each row execute function public.touch_updated_at();

-- ----------------------------------------------------------------------------
-- Realtime publication & replica identity
-- REPLICA IDENTITY FULL ensures DELETE/UPDATE WAL payloads include space_id
-- and prior column values for filtered postgres_changes subscriptions.
-- ----------------------------------------------------------------------------

alter table public.pets replica identity full;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'pets'
    )
  then
    alter publication supabase_realtime add table public.pets;
  end if;
end;
$$;

-- ----------------------------------------------------------------------------
-- Column grants & hardened space-member RLS
-- Death columns and updated_at are intentionally NOT granted for INSERT/UPDATE
-- to authenticated: only SECURITY DEFINER RPCs may mutate them.
-- ----------------------------------------------------------------------------

revoke update (created_by) on public.pets from authenticated;

drop policy if exists pets_select on public.pets;
create policy pets_select on public.pets for select to authenticated
  using ((select auth.uid()) is not null and public.is_space_member(space_id));

drop policy if exists pets_insert on public.pets;
create policy pets_insert on public.pets for insert to authenticated
  with check (
    (select auth.uid()) is not null
    and public.is_space_member(space_id)
    and dying_at is null
  );

-- Kill wins once dying_at is set: pats, renames, and coat edits are rejected.
drop policy if exists pets_update on public.pets;
create policy pets_update on public.pets for update to authenticated
  using (
    (select auth.uid()) is not null
    and public.is_space_member(space_id)
    and dying_at is null
  )
  with check (
    (select auth.uid()) is not null
    and public.is_space_member(space_id)
    and dying_at is null
  );

-- Direct client DELETE cannot remove a living pet or abort an active death sequence.
drop policy if exists pets_delete on public.pets;
create policy pets_delete on public.pets for delete to authenticated
  using (
    (select auth.uid()) is not null
    and public.is_space_member(space_id)
    and dying_at is not null
    and dying_at <= now() - interval '5 seconds'
  );

-- ----------------------------------------------------------------------------
-- Synchronized death RPCs (server-authoritative timestamps only)
-- ----------------------------------------------------------------------------

-- Atomically claims a pet's death (manual 'killed' or 'neglect').
-- Idempotent CAS: if dying_at is already set, returns status = 'already_dying'
-- with the winning death coordinates, timestamp, and sequence number.
-- For 'neglect', re-verifies the 36-hour threshold on the server so a stale
-- client cannot kill a freshly petted pet.
create or replace function public.begin_pet_death(
  p_pet_id uuid,
  p_reason text,
  p_x numeric default null,
  p_y numeric default null
)
returns table (
  status text,
  pet_id uuid,
  space_id uuid,
  world_id uuid,
  species text,
  name text,
  dying_at timestamptz,
  death_reason text,
  killed_by uuid,
  death_x numeric(6,2),
  death_y numeric(6,2),
  death_seq bigint,
  last_petted_at timestamptz,
  server_now timestamptz
)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_user uuid := (select auth.uid());
  v_now timestamptz := now();
  v_pet public.pets%rowtype;
  v_x numeric(6,2);
  v_y numeric(6,2);
  v_seq bigint;
begin
  if v_user is null or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  if p_reason is null or p_reason not in ('killed', 'neglect') then
    raise exception 'INVALID_DEATH_REASON' using errcode = 'P0001';
  end if;

  select p.* into v_pet
  from public.pets p
  where p.id = p_pet_id
  for update;

  if not found then
    raise exception 'PET_NOT_FOUND' using errcode = 'P0001';
  end if;

  if not public.is_space_member(v_pet.space_id) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  -- Already claimed by another member or tab: return the canonical state.
  if v_pet.dying_at is not null then
    return query select
      'already_dying'::text,
      v_pet.id, v_pet.space_id, v_pet.world_id, v_pet.species, v_pet.name,
      v_pet.dying_at, v_pet.death_reason, v_pet.killed_by,
      v_pet.death_x, v_pet.death_y, v_pet.death_seq,
      v_pet.last_petted_at, v_now;
    return;
  end if;

  -- Server-authoritative 36-hour neglect check.
  if p_reason = 'neglect'
    and coalesce(v_pet.last_petted_at, v_pet.created_at) > v_now - interval '36 hours'
  then
    return query select
      'not_neglected'::text,
      v_pet.id, v_pet.space_id, v_pet.world_id, v_pet.species, v_pet.name,
      null::timestamptz, null::text, null::uuid,
      null::numeric(6,2), null::numeric(6,2), null::bigint,
      v_pet.last_petted_at, v_now;
    return;
  end if;

  v_x := round(least(64, greatest(0, coalesce(p_x, v_pet.x)))::numeric, 2);
  v_y := round(least(64, greatest(0, coalesce(p_y, v_pet.y)))::numeric, 2);
  v_seq := nextval('public.pet_death_seq');

  update public.pets p
  set
    dying_at = v_now,
    death_reason = p_reason,
    killed_by = case when p_reason = 'killed' then v_user else null end,
    death_x = v_x,
    death_y = v_y,
    death_seq = v_seq
  where p.id = v_pet.id and p.dying_at is null
  returning p.* into v_pet;

  return query select
    'claimed'::text,
    v_pet.id, v_pet.space_id, v_pet.world_id, v_pet.species, v_pet.name,
    v_pet.dying_at, v_pet.death_reason, v_pet.killed_by,
    v_pet.death_x, v_pet.death_y, v_pet.death_seq,
    v_pet.last_petted_at, v_now;
end;
$$;

-- Deletes a dying pet row once the 5.5 s animation window (with 300 ms clock
-- tolerance -> 5.2 s) has elapsed on the server. Safe for every member to call.
create or replace function public.finalize_pet_death(p_pet_id uuid)
returns table (
  finalized boolean,
  already_gone boolean,
  remaining_ms int,
  server_now timestamptz
)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_user uuid := (select auth.uid());
  v_now timestamptz := now();
  v_pet public.pets%rowtype;
  v_elapsed_ms double precision;
  v_min_ms constant int := 5200;
begin
  if v_user is null or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  select p.* into v_pet
  from public.pets p
  where p.id = p_pet_id
  for update;

  if not found then
    return query select true, true, 0, v_now;
    return;
  end if;

  if not public.is_space_member(v_pet.space_id) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  if v_pet.dying_at is null then
    return query select false, false, null::int, v_now;
    return;
  end if;

  v_elapsed_ms := extract(epoch from (v_now - v_pet.dying_at)) * 1000.0;
  if v_elapsed_ms < v_min_ms then
    return query select false, false, ceil(v_min_ms - v_elapsed_ms)::int, v_now;
    return;
  end if;

  delete from public.pets p
  where p.id = v_pet.id and p.dying_at is not null;

  return query select true, false, 0, v_now;
end;
$$;

-- Sweeps abandoned dying pets (e.g. initiator closed tab mid-animation) older
-- than 12 seconds (5.5 s animation + 6.5 s grace) and returns server_now for
-- client clock calibration.
create or replace function public.sweep_stale_pet_deaths(p_space_id uuid)
returns table (
  deleted_ids uuid[],
  server_now timestamptz
)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_user uuid := (select auth.uid());
  v_now timestamptz := now();
  v_deleted uuid[];
begin
  if v_user is null or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  if p_space_id is null or not public.is_space_member(p_space_id) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  with gone as (
    delete from public.pets p
    where p.space_id = p_space_id
      and p.dying_at is not null
      and p.dying_at <= v_now - interval '12 seconds'
    returning p.id
  )
  select coalesce(array_agg(g.id), '{}'::uuid[]) into v_deleted from gone g;

  return query select v_deleted, v_now;
end;
$$;

revoke all on function
  public.begin_pet_death(uuid, text, numeric, numeric),
  public.finalize_pet_death(uuid),
  public.sweep_stale_pet_deaths(uuid)
  from public, anon, authenticated;

grant execute on function
  public.begin_pet_death(uuid, text, numeric, numeric),
  public.finalize_pet_death(uuid),
  public.sweep_stale_pet_deaths(uuid)
  to authenticated, service_role;
