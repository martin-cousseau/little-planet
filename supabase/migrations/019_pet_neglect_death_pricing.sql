-- ============================================================================
-- 019_pet_neglect_death_pricing.sql
-- LIT-153: Each pet neglect death permanently raises the planet's pet adoption
-- price by 10 Sunlit Coins (base 20 + 10 * neglect_deaths), synced to all
-- members via public.space_sync_versions ('pet_deaths').
--
--   Tier 1  Shared space   All verified members of a space share one durable
--                          neglect-death ledger (public.space_pet_neglect_deaths)
--                          and pay the server-computed price in public.adopt_pet.
--                          Existing pets at migration time are grandfathered
--                          with a fresh 36-hour clock via public.pet_neglect_policy
--                          and public.pets.neglect_clock_floor.
--   Realtime               Extends public.space_sync_versions.stream to include
--                          'pet_deaths' (already in supabase_realtime with
--                          REPLICA IDENTITY FULL). No new client write paths.
--
-- Safe to run more than once (IF NOT EXISTS / CREATE OR REPLACE / DROP IF EXISTS
-- / ON CONFLICT DO NOTHING).
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. Single authored neglect surcharge & neglect lifetime constants
-- ----------------------------------------------------------------------------

create or replace function public.pet_adoption_death_surcharge()
returns integer
language sql
immutable
security invoker
set search_path = ''
as $$
  select 10;
$$;

revoke all on function public.pet_adoption_death_surcharge()
  from public, anon, authenticated;

create or replace function public.pet_neglect_lifetime()
returns interval
language sql
immutable
security invoker
set search_path = ''
as $$
  select interval '36 hours';
$$;

revoke all on function public.pet_neglect_lifetime()
  from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. Grandfathering policy & public.pets.neglect_clock_floor
-- ----------------------------------------------------------------------------

create table if not exists public.pet_neglect_policy (
  id boolean primary key default true check (id),
  started_at timestamptz not null default now()
);

alter table public.pet_neglect_policy enable row level security;

revoke all on public.pet_neglect_policy from public, anon, authenticated;
grant all on public.pet_neglect_policy to service_role;

insert into public.pet_neglect_policy (id, started_at)
values (true, now())
on conflict (id) do nothing;

-- Table-level SELECT granted in 018 covers this column automatically;
-- column-level UPDATE grants in 018 intentionally exclude it.
alter table public.pets
  add column if not exists neglect_clock_floor timestamptz;

update public.pets p
set neglect_clock_floor = pol.started_at
from public.pet_neglect_policy pol
where pol.id = true
  and p.neglect_clock_floor is null
  and p.created_at <= pol.started_at;

create or replace function public.pet_neglect_reference_time(
  p_last_petted_at timestamptz,
  p_created_at timestamptz,
  p_neglect_clock_floor timestamptz
)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $$
  select greatest(
    coalesce(p_last_petted_at, p_created_at),
    coalesce(
      (
        select case
          when p_neglect_clock_floor is not null and pol.started_at is not null
            then least(p_neglect_clock_floor, pol.started_at)
          when p_neglect_clock_floor is not null
            then p_neglect_clock_floor
          when pol.started_at is not null and p_created_at <= pol.started_at
            then pol.started_at
          else '-infinity'::timestamptz
        end
        from public.pet_neglect_policy pol
        where pol.id = true
      ),
      coalesce(p_neglect_clock_floor, '-infinity'::timestamptz)
    )
  );
$$;

revoke all on function public.pet_neglect_reference_time(timestamptz, timestamptz, timestamptz)
  from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3. Clamp future last_petted_at timestamps to prevent immortal pets
-- ----------------------------------------------------------------------------

create or replace function public.clamp_pet_last_petted_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_now timestamptz := pg_catalog.now();
begin
  if new.last_petted_at is not null
    and new.last_petted_at > v_now + interval '5 minutes'
  then
    new.last_petted_at := v_now;
  end if;
  return new;
end;
$$;

revoke all on function public.clamp_pet_last_petted_at()
  from public, anon, authenticated;

drop trigger if exists pets_clamp_last_petted_at_trg on public.pets;
create trigger pets_clamp_last_petted_at_trg
  before insert or update of last_petted_at on public.pets
  for each row
  execute function public.clamp_pet_last_petted_at();

-- ----------------------------------------------------------------------------
-- 4. Durable per-space neglect death ledger & trigger
-- ----------------------------------------------------------------------------

create table if not exists public.space_pet_neglect_deaths (
  pet_id uuid primary key,
  space_id uuid not null references public.spaces(id) on delete cascade,
  died_at timestamptz not null
);

create index if not exists space_pet_neglect_deaths_space_idx
  on public.space_pet_neglect_deaths (space_id);

alter table public.space_pet_neglect_deaths enable row level security;

revoke all on public.space_pet_neglect_deaths from public, anon, authenticated;
grant all on public.space_pet_neglect_deaths to service_role;

create or replace function public.record_pet_neglect_death()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.dying_at is not null
    and new.death_reason = 'neglect'
    and (tg_op = 'INSERT' or old.dying_at is null)
  then
    insert into public.space_pet_neglect_deaths (pet_id, space_id, died_at)
    values (new.id, new.space_id, new.dying_at)
    on conflict (pet_id) do nothing;
  end if;
  return null;
end;
$$;

revoke all on function public.record_pet_neglect_death()
  from public, anon, authenticated;

drop trigger if exists pets_record_neglect_death_insert_trg on public.pets;
create trigger pets_record_neglect_death_insert_trg
  after insert on public.pets
  for each row
  when (new.dying_at is not null and new.death_reason = 'neglect')
  execute function public.record_pet_neglect_death();

drop trigger if exists pets_record_neglect_death_update_trg on public.pets;
create trigger pets_record_neglect_death_update_trg
  after update of dying_at on public.pets
  for each row
  when (old.dying_at is null and new.dying_at is not null and new.death_reason = 'neglect')
  execute function public.record_pet_neglect_death();

-- ----------------------------------------------------------------------------
-- 5. Extend public.space_sync_versions with 'pet_deaths' stream & trigger
-- ----------------------------------------------------------------------------

do $migration$
declare
  v_conname text;
begin
  for v_conname in
    select c.conname
    from pg_catalog.pg_constraint c
    where c.conrelid = 'public.space_sync_versions'::regclass
      and c.contype = 'c'
      and pg_catalog.pg_get_constraintdef(c.oid) like '%stream%'
  loop
    execute pg_catalog.format(
      'alter table public.space_sync_versions drop constraint %I',
      v_conname
    );
  end loop;

  alter table public.space_sync_versions
    add constraint space_sync_versions_stream_check
    check (stream in ('coins', 'pet_removals', 'pet_deaths'));
end;
$migration$;

create or replace function public.bump_space_sync_version()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_first uuid;
  v_second uuid;
begin
  if tg_table_schema = 'public' and tg_table_name = 'space_currency_ledger' then
    if tg_op = 'INSERT' then
      insert into public.space_sync_versions as v (space_id, stream, revision)
      select s.id, 'coins', 1
      from public.spaces s
      where s.id = new.space_id
      on conflict (space_id, stream)
      do update set revision = v.revision + 1;
    elsif tg_op = 'DELETE' then
      insert into public.space_sync_versions as v (space_id, stream, revision)
      select s.id, 'coins', 1
      from public.spaces s
      where s.id = old.space_id
      on conflict (space_id, stream)
      do update set revision = v.revision + 1;
    elsif tg_op = 'UPDATE' then
      if new.space_id is distinct from old.space_id then
        if old.space_id::text < new.space_id::text then
          v_first := old.space_id;
          v_second := new.space_id;
        else
          v_first := new.space_id;
          v_second := old.space_id;
        end if;

        insert into public.space_sync_versions as v (space_id, stream, revision)
        select s.id, 'coins', 1
        from public.spaces s
        where s.id = v_first
        on conflict (space_id, stream)
        do update set revision = v.revision + 1;

        insert into public.space_sync_versions as v (space_id, stream, revision)
        select s.id, 'coins', 1
        from public.spaces s
        where s.id = v_second
        on conflict (space_id, stream)
        do update set revision = v.revision + 1;
      elsif new.delta is distinct from old.delta then
        insert into public.space_sync_versions as v (space_id, stream, revision)
        select s.id, 'coins', 1
        from public.spaces s
        where s.id = new.space_id
        on conflict (space_id, stream)
        do update set revision = v.revision + 1;
      end if;
    end if;
  elsif tg_table_schema = 'public' and tg_table_name = 'pets' and tg_op = 'DELETE' then
    insert into public.space_sync_versions as v (space_id, stream, revision)
    select s.id, 'pet_removals', 1
    from public.spaces s
    where s.id = old.space_id
    on conflict (space_id, stream)
    do update set revision = v.revision + 1;
  elsif tg_table_schema = 'public'
    and tg_table_name = 'space_pet_neglect_deaths'
    and tg_op = 'INSERT'
  then
    insert into public.space_sync_versions as v (space_id, stream, revision)
    select s.id, 'pet_deaths', 1
    from public.spaces s
    where s.id = new.space_id
    on conflict (space_id, stream)
    do update set revision = v.revision + 1;
  end if;

  return null;
end;
$$;

revoke all on function public.bump_space_sync_version()
  from public, anon, authenticated;

drop trigger if exists space_pet_neglect_deaths_sync_insert_trg on public.space_pet_neglect_deaths;
create trigger space_pet_neglect_deaths_sync_insert_trg
  after insert on public.space_pet_neglect_deaths
  for each row
  execute function public.bump_space_sync_version();

-- ----------------------------------------------------------------------------
-- 6. Dynamic price computation, lazy neglect settlement & quote RPC
-- ----------------------------------------------------------------------------

create or replace function public.space_pet_adoption_price(p_space_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select
    public.pet_adoption_cost()
    + public.pet_adoption_death_surcharge() * (
      select pg_catalog.count(*)::integer
      from public.space_pet_neglect_deaths d
      where d.space_id = p_space_id
    );
$$;

revoke all on function public.space_pet_adoption_price(uuid)
  from public, anon, authenticated;

create or replace function public.settle_neglected_pets(p_space_id uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := pg_catalog.now();
  v_cutoff timestamptz := v_now - public.pet_neglect_lifetime();
  v_pet public.pets%rowtype;
  v_ref timestamptz;
  v_x numeric(6,2);
  v_y numeric(6,2);
  v_settled integer := 0;
begin
  if p_space_id is null then
    return 0;
  end if;

  -- Lock living pets in deterministic id order to avoid deadlocks with adopt_pet
  -- and race-free coordination with concurrent begin_pet_death calls.
  for v_pet in
    select p.*
    from public.pets p
    where p.space_id = p_space_id
      and p.dying_at is null
    order by p.id asc
    for update
  loop
    v_ref := public.pet_neglect_reference_time(
      v_pet.last_petted_at,
      v_pet.created_at,
      v_pet.neglect_clock_floor
    );

    if v_ref <= v_cutoff then
      v_x := pg_catalog.round(least(64, greatest(0, coalesce(v_pet.x, 23.6)))::numeric, 2);
      v_y := pg_catalog.round(least(64, greatest(0, coalesce(v_pet.y, 17.8)))::numeric, 2);

      update public.pets p
      set
        dying_at = v_now,
        death_reason = 'neglect',
        killed_by = null,
        death_x = v_x,
        death_y = v_y,
        death_seq = pg_catalog.nextval('public.pet_death_seq')
      where p.id = v_pet.id
        and p.dying_at is null;

      if found then
        v_settled := v_settled + 1;
      end if;
    end if;
  end loop;

  return v_settled;
end;
$$;

revoke all on function public.settle_neglected_pets(uuid)
  from public, anon, authenticated;

create or replace function public.get_pet_adoption_quote(p_space_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_now timestamptz := pg_catalog.now();
  v_settled integer := 0;
  v_deaths integer := 0;
  v_base integer := public.pet_adoption_cost();
  v_surcharge integer := public.pet_adoption_death_surcharge();
  v_price integer;
begin
  if v_uid is null
    or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true'
  then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  if p_space_id is null or not public.is_space_member(p_space_id) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  perform 1
  from public.space_members m
  where m.space_id = p_space_id
    and m.user_id = v_uid
  for key share;

  if not found then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  v_settled := public.settle_neglected_pets(p_space_id);

  select pg_catalog.count(*)::integer
  into v_deaths
  from public.space_pet_neglect_deaths d
  where d.space_id = p_space_id;

  v_price := v_base + (v_surcharge * v_deaths);

  return pg_catalog.jsonb_build_object(
    'price', v_price,
    'base_cost', v_base,
    'surcharge', v_surcharge,
    'neglect_deaths', v_deaths,
    'settled_count', v_settled,
    'server_now', v_now
  );
end;
$$;

revoke all on function public.get_pet_adoption_quote(uuid)
  from public, anon, authenticated;

grant execute on function public.get_pet_adoption_quote(uuid)
  to authenticated;

-- ----------------------------------------------------------------------------
-- 7. Updated begin_pet_death (grandfathered clock + neglect precedence)
-- ----------------------------------------------------------------------------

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
language plpgsql
volatile
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_user uuid := (select auth.uid());
  v_now timestamptz := pg_catalog.now();
  v_pet public.pets%rowtype;
  v_ref timestamptz;
  v_is_neglected boolean;
  v_effective_reason text;
  v_x numeric(6,2);
  v_y numeric(6,2);
  v_seq bigint;
begin
  if v_user is null
    or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true'
  then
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

  -- Already claimed by another member, tab, or lazy settlement: return canonical state.
  if v_pet.dying_at is not null then
    return query select
      'already_dying'::text,
      v_pet.id, v_pet.space_id, v_pet.world_id, v_pet.species, v_pet.name,
      v_pet.dying_at, v_pet.death_reason, v_pet.killed_by,
      v_pet.death_x, v_pet.death_y, v_pet.death_seq,
      v_pet.last_petted_at, v_now;
    return;
  end if;

  v_ref := public.pet_neglect_reference_time(
    v_pet.last_petted_at,
    v_pet.created_at,
    v_pet.neglect_clock_floor
  );
  v_is_neglected := v_ref <= (v_now - public.pet_neglect_lifetime());

  if p_reason = 'neglect' and not v_is_neglected then
    return query select
      'not_neglected'::text,
      v_pet.id, v_pet.space_id, v_pet.world_id, v_pet.species, v_pet.name,
      null::timestamptz, null::text, null::uuid,
      null::numeric(6,2), null::numeric(6,2), null::bigint,
      v_pet.last_petted_at, v_now;
    return;
  end if;

  -- If the pet is already past the neglect threshold, always record 'neglect'
  -- even when the caller asked for 'killed' so the surcharge cannot be dodged.
  v_effective_reason := case when v_is_neglected then 'neglect' else p_reason end;

  v_x := pg_catalog.round(least(64, greatest(0, coalesce(p_x, v_pet.x)))::numeric, 2);
  v_y := pg_catalog.round(least(64, greatest(0, coalesce(p_y, v_pet.y)))::numeric, 2);
  v_seq := pg_catalog.nextval('public.pet_death_seq');

  update public.pets p
  set
    dying_at = v_now,
    death_reason = v_effective_reason,
    killed_by = case when v_effective_reason = 'killed' then v_user else null end,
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

revoke all on function public.begin_pet_death(uuid, text, numeric, numeric)
  from public, anon, authenticated;

grant execute on function public.begin_pet_death(uuid, text, numeric, numeric)
  to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 8. Updated adopt_pet (lazy settlement + dynamic server-computed price)
-- ----------------------------------------------------------------------------

create or replace function public.adopt_pet(
  p_space_id uuid,
  p_pet_id uuid,
  p_world_id uuid,
  p_species text,
  p_variant text,
  p_name text,
  p_x numeric,
  p_y numeric,
  p_expected_cost integer default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_species text;
  v_variant text;
  v_name text;
  v_x numeric(6,2);
  v_y numeric(6,2);
  v_ref text;
  v_fingerprint text;
  v_receipt public.space_currency_ledger%rowtype;
  v_pet public.pets%rowtype;
  v_pet_found boolean := false;
  v_balance bigint;
  v_cost integer;
  v_receipt_cost integer;
begin
  if v_uid is null
    or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true'
  then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  if p_space_id is null or not public.is_space_member(p_space_id) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  -- Lock the caller's membership row for the transaction so a concurrent leave
  -- cannot race with receipt lookup, settlement, balance read, and pet creation.
  perform 1
  from public.space_members m
  where m.space_id = p_space_id
    and m.user_id = v_uid
  for key share;

  if not found then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  if p_pet_id is null then
    raise exception 'INVALID_PET' using errcode = 'P0001';
  end if;

  v_species := pg_catalog.lower(pg_catalog.btrim(coalesce(p_species, '')));
  if v_species not in ('cat', 'dog', 'bunny', 'fox', 'shiba', 'owl') then
    raise exception 'INVALID_PET' using errcode = 'P0001';
  end if;

  v_variant := pg_catalog.lower(pg_catalog.btrim(coalesce(p_variant, '')));
  if pg_catalog.char_length(v_variant) not between 1 and 40
    or v_variant !~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
  then
    raise exception 'INVALID_PET' using errcode = 'P0001';
  end if;

  v_name := pg_catalog.btrim(
    pg_catalog.regexp_replace(coalesce(p_name, ''), '[[:space:]]+', ' ', 'g')
  );
  if pg_catalog.char_length(v_name) not between 1 and 24 then
    raise exception 'INVALID_PET' using errcode = 'P0001';
  end if;

  if p_x is null
    or p_y is null
    or p_x = 'NaN'::numeric
    or p_y = 'NaN'::numeric
    or p_x < 0
    or p_x > 64
    or p_y < 0
    or p_y > 64
  then
    raise exception 'INVALID_PET' using errcode = 'P0001';
  end if;

  v_x := pg_catalog.round(p_x, 2);
  v_y := pg_catalog.round(p_y, 2);

  v_fingerprint := pg_catalog.encode(
    pg_catalog.sha256(
      pg_catalog.convert_to(
        pg_catalog.jsonb_build_array(
          p_world_id,
          v_species,
          v_variant,
          v_name,
          pg_catalog.to_char(v_x, 'FM90.00'),
          pg_catalog.to_char(v_y, 'FM90.00')
        )::text,
        'UTF8'
      )
    ),
    'hex'
  );

  -- Serialize all balance reads and ledger mutations for this space.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('space_coins:' || p_space_id::text, 0)
  );

  v_ref := 'pet_adopt:' || p_pet_id::text;

  -- Check for an existing receipt BEFORE settlement, price, world-existence,
  -- and funds checks so an exact retry after a dropped reply always resolves
  -- idempotently even if the adoption price increased in the meantime.
  select l.*
  into v_receipt
  from public.space_currency_ledger l
  where l.space_id = p_space_id
    and l.source_ref = v_ref
  limit 1;

  if found then
    if v_receipt.user_id is distinct from v_uid
      or v_receipt.reason is distinct from 'pet_adopt'
      or v_receipt.metadata ->> 'pet_id' is distinct from p_pet_id::text
      or v_receipt.metadata ->> 'fingerprint' is distinct from v_fingerprint
    then
      raise exception 'ADOPTION_KEY_CONFLICT' using errcode = 'P0001';
    end if;

    select p.*
    into v_pet
    from public.pets p
    where p.id = p_pet_id
      and p.space_id = p_space_id;
    v_pet_found := found;

    select coalesce(pg_catalog.sum(l.delta), 0)::bigint
    into v_balance
    from public.space_currency_ledger l
    where l.space_id = p_space_id;

    v_receipt_cost := coalesce(
      case
        when (v_receipt.metadata ->> 'cost') ~ '^\d+$'
          then (v_receipt.metadata ->> 'cost')::integer
        else null
      end,
      pg_catalog.abs(v_receipt.delta)::integer
    );

    return pg_catalog.jsonb_build_object(
      'charged', false,
      'pet', case when v_pet_found then pg_catalog.to_jsonb(v_pet) else null end,
      'balance', v_balance,
      'cost', v_receipt_cost,
      'adoption_price', public.space_pet_adoption_price(p_space_id)
    );
  end if;

  -- Settle any overdue neglect deaths before computing the authoritative price.
  perform public.settle_neglected_pets(p_space_id);
  v_cost := public.space_pet_adoption_price(p_space_id);

  -- p_expected_cost is an optional quote displayed to the caller, never the
  -- price to charge. Null (e.g. older cached client) accepts server price.
  if p_expected_cost is not null and p_expected_cost <> v_cost then
    raise exception 'PRICE_CHANGED' using errcode = 'P0001';
  end if;

  if p_world_id is not null then
    perform 1
    from public.worlds w
    where w.id = p_world_id
      and w.space_id = p_space_id
    for key share;

    if not found then
      raise exception 'INVALID_WORLD' using errcode = 'P0001';
    end if;
  end if;

  select coalesce(pg_catalog.sum(l.delta), 0)::bigint
  into v_balance
  from public.space_currency_ledger l
  where l.space_id = p_space_id;

  if v_balance < v_cost then
    raise exception 'INSUFFICIENT_COINS' using errcode = 'P0001';
  end if;

  insert into public.space_currency_ledger (
    space_id,
    user_id,
    delta,
    reason,
    source_ref,
    metadata
  )
  values (
    p_space_id,
    v_uid,
    -v_cost,
    'pet_adopt',
    v_ref,
    pg_catalog.jsonb_build_object(
      'pet_id', p_pet_id::text,
      'fingerprint', v_fingerprint,
      'cost', v_cost
    )
  );

  begin
    insert into public.pets (
      id,
      space_id,
      world_id,
      species_id,
      species,
      variant,
      name,
      x,
      y,
      created_by
    )
    values (
      p_pet_id,
      p_space_id,
      p_world_id,
      v_species,
      v_species,
      v_variant,
      v_name,
      v_x,
      v_y,
      v_uid
    )
    returning *
    into v_pet;
  exception
    when unique_violation then
      raise exception 'ADOPTION_KEY_CONFLICT' using errcode = 'P0001';
  end;

  select coalesce(pg_catalog.sum(l.delta), 0)::bigint
  into v_balance
  from public.space_currency_ledger l
  where l.space_id = p_space_id;

  return pg_catalog.jsonb_build_object(
    'charged', true,
    'pet', pg_catalog.to_jsonb(v_pet),
    'balance', v_balance,
    'cost', v_cost,
    'adoption_price', v_cost
  );
end;
$$;

revoke all on function public.adopt_pet(
  uuid, uuid, uuid, text, text, text, numeric, numeric, integer
) from public, anon, authenticated;

grant execute on function public.adopt_pet(
  uuid, uuid, uuid, text, text, text, numeric, numeric, integer
) to authenticated;

commit;
