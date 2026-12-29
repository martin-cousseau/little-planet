-- ============================================================================
-- 018_pet_adoption_shared_coins.sql
-- LIT-145: Paid atomic pet adoption (20 Sunlit Coins), hardened shared coin
-- ledger permissions, Gym workout coin RPC, and committed-change revision sync
-- via public.space_sync_versions.
--
--   Tier 1  Shared space   All verified members of a space share one Sunlit
--                          Coin balance (public.space_currency_ledger) and
--                          one pet roster (public.pets). Direct client inserts
--                          and deletes on pets and all direct client writes on
--                          space_currency_ledger are revoked; paid adoptions
--                          go through public.adopt_pet and Gym workout credits
--                          go through public.award_gym_workout.
--   Realtime               Publishes public.space_sync_versions (opaque
--                          per-space revision counters for 'coins' and
--                          'pet_removals') alongside public.pets. Never
--                          publishes space_currency_ledger or private tables.
--
-- Safe to run more than once (IF NOT EXISTS / CREATE OR REPLACE / DROP IF EXISTS).
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. Single authored pet adoption price
-- ----------------------------------------------------------------------------

create or replace function public.pet_adoption_cost()
returns integer
language sql
immutable
security invoker
set search_path = ''
as $$
  select 20;
$$;

revoke all on function public.pet_adoption_cost()
  from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. Atomic paid pet adoption RPC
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
  p_expected_cost integer
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_cost constant integer := public.pet_adoption_cost();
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
  -- cannot race with receipt lookup, balance read, and pet creation.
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

  -- Check for an existing receipt BEFORE price, world-existence, and funds checks
  -- so an exact retry after a dropped reply always resolves idempotently.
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

    return pg_catalog.jsonb_build_object(
      'charged', false,
      'pet', case when v_pet_found then pg_catalog.to_jsonb(v_pet) else null end,
      'balance', v_balance
    );
  end if;

  if p_expected_cost is distinct from v_cost then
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
      'fingerprint', v_fingerprint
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
    'balance', v_balance
  );
end;
$$;

revoke all on function public.adopt_pet(
  uuid, uuid, uuid, text, text, text, numeric, numeric, integer
) from public, anon, authenticated;

grant execute on function public.adopt_pet(
  uuid, uuid, uuid, text, text, text, numeric, numeric, integer
) to authenticated;

-- ----------------------------------------------------------------------------
-- 3. Gym workout reward RPC (replaces direct client ledger insert)
-- ----------------------------------------------------------------------------

create or replace function public.award_gym_workout(
  p_space_id uuid,
  p_workout_id uuid,
  p_record_count integer
)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_workout public.gym_workout_logs%rowtype;
  v_completed_sets integer := 0;
  v_distinct_exercises integer := 0;
  v_records integer := 0;
  v_max_coins integer := 0;
  v_coins integer := 0;
  v_inserted_id uuid;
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

  if p_workout_id is null
    or p_record_count is null
    or p_record_count not between 0 and 100
  then
    raise exception 'INVALID_WORKOUT' using errcode = 'P0001';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('space_coins:' || p_space_id::text, 0)
  );

  select w.*
  into v_workout
  from public.gym_workout_logs w
  where w.id = p_workout_id
    and w.user_id = v_uid
    and w.space_id = p_space_id
  for share;

  if not found then
    raise exception 'WORKOUT_NOT_FOUND' using errcode = 'P0001';
  end if;

  select
    least(pg_catalog.count(*)::integer, 1000),
    pg_catalog.count(distinct s.exercise_name)::integer
  into v_completed_sets, v_distinct_exercises
  from public.gym_set_logs s
  where s.workout_log_id = p_workout_id
    and s.user_id = v_uid
    and s.completed = true;

  v_records := least(p_record_count, coalesce(v_distinct_exercises, 0));
  v_max_coins := 50 + (5 * coalesce(v_completed_sets, 0)) + (15 * v_records);
  v_coins := least(coalesce(v_workout.coins_awarded, 0), v_max_coins);

  if v_coins <= 0 then
    return false;
  end if;

  -- ON CONFLICT (id) preserves idempotence for both pre-018 null-source_ref
  -- gym rows and post-018 keyed rows.
  insert into public.space_currency_ledger (
    id,
    space_id,
    user_id,
    delta,
    reason,
    source_ref,
    metadata
  )
  values (
    p_workout_id,
    p_space_id,
    v_uid,
    v_coins,
    'gym_workout',
    'gym_workout:' || p_workout_id::text,
    pg_catalog.jsonb_build_object(
      'workout_id', p_workout_id::text,
      'sets', coalesce(v_completed_sets, 0),
      'personal_records', v_records
    )
  )
  on conflict (id) do nothing
  returning id into v_inserted_id;

  return v_inserted_id is not null;
end;
$$;

revoke all on function public.award_gym_workout(uuid, uuid, integer)
  from public, anon, authenticated;

grant execute on function public.award_gym_workout(uuid, uuid, integer)
  to authenticated;

-- ----------------------------------------------------------------------------
-- 4. Hardened RLS & column privileges on public.pets and space_currency_ledger
-- ----------------------------------------------------------------------------

alter table public.pets enable row level security;

revoke all on public.pets from public, anon, authenticated;
grant select on public.pets to authenticated;
grant update (name, variant, x, y, mood, energy, last_petted_at)
  on public.pets to authenticated;
grant all on public.pets to service_role;

drop policy if exists pets_identified_user on public.pets;
create policy pets_identified_user
  on public.pets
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

drop policy if exists pets_insert on public.pets;
drop policy if exists pets_delete on public.pets;

drop policy if exists pets_select on public.pets;
create policy pets_select
  on public.pets
  for select
  to authenticated
  using (
    (select auth.uid()) is not null
    and public.is_space_member(space_id)
  );

drop policy if exists pets_update on public.pets;
create policy pets_update
  on public.pets
  for update
  to authenticated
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

alter table public.space_currency_ledger enable row level security;

revoke all on public.space_currency_ledger from public, anon, authenticated;
grant select on public.space_currency_ledger to authenticated;
grant all on public.space_currency_ledger to service_role;

drop policy if exists space_currency_ledger_identified_user on public.space_currency_ledger;
create policy space_currency_ledger_identified_user
  on public.space_currency_ledger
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

drop policy if exists space_currency_ledger_insert on public.space_currency_ledger;
drop policy if exists space_currency_ledger_update on public.space_currency_ledger;
drop policy if exists space_currency_ledger_delete on public.space_currency_ledger;

drop policy if exists space_currency_ledger_select on public.space_currency_ledger;
create policy space_currency_ledger_select
  on public.space_currency_ledger
  for select
  to authenticated
  using (
    (select auth.uid()) is not null
    and public.is_space_member(space_id)
  );

-- ----------------------------------------------------------------------------
-- 5. Committed-change sync revision table, triggers, and Realtime publication
-- ----------------------------------------------------------------------------

create table if not exists public.space_sync_versions (
  space_id uuid not null references public.spaces(id) on delete cascade,
  stream text not null check (stream in ('coins', 'pet_removals')),
  revision bigint not null default 1 check (revision > 0),
  primary key (space_id, stream)
);

alter table public.space_sync_versions enable row level security;

revoke all on public.space_sync_versions from public, anon, authenticated;
grant select on public.space_sync_versions to authenticated;
grant all on public.space_sync_versions to service_role;

drop policy if exists space_sync_versions_identified_user on public.space_sync_versions;
create policy space_sync_versions_identified_user
  on public.space_sync_versions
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

drop policy if exists space_sync_versions_select on public.space_sync_versions;
create policy space_sync_versions_select
  on public.space_sync_versions
  for select
  to authenticated
  using (
    (select auth.uid()) is not null
    and public.is_space_member(space_id)
  );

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
        -- Lock/upsert both spaces in consistent UUID order to prevent deadlocks.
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
  end if;

  return null;
end;
$$;

revoke all on function public.bump_space_sync_version()
  from public, anon, authenticated;

drop trigger if exists space_currency_ledger_sync_insert_trg on public.space_currency_ledger;
create trigger space_currency_ledger_sync_insert_trg
  after insert on public.space_currency_ledger
  for each row
  execute function public.bump_space_sync_version();

drop trigger if exists space_currency_ledger_sync_update_trg on public.space_currency_ledger;
create trigger space_currency_ledger_sync_update_trg
  after update of delta, space_id on public.space_currency_ledger
  for each row
  when (old.delta is distinct from new.delta or old.space_id is distinct from new.space_id)
  execute function public.bump_space_sync_version();

drop trigger if exists space_currency_ledger_sync_delete_trg on public.space_currency_ledger;
create trigger space_currency_ledger_sync_delete_trg
  after delete on public.space_currency_ledger
  for each row
  execute function public.bump_space_sync_version();

drop trigger if exists pets_sync_delete_trg on public.pets;
create trigger pets_sync_delete_trg
  after delete on public.pets
  for each row
  execute function public.bump_space_sync_version();

alter table public.space_sync_versions replica identity full;
alter table public.pets replica identity full;

do $migration$
begin
  if exists (
    select 1
    from pg_catalog.pg_publication
    where pubname = 'supabase_realtime'
  ) then
    if not exists (
      select 1
      from pg_catalog.pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'space_sync_versions'
    ) then
      execute 'alter publication supabase_realtime add table public.space_sync_versions';
    end if;

    if not exists (
      select 1
      from pg_catalog.pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'pets'
    ) then
      execute 'alter publication supabase_realtime add table public.pets';
    end if;
  end if;
end;
$migration$;

commit;
