-- ============================================================================
-- 016_travel_trips.sql
-- LIT-123 (Travel Planet / LIT-111): Owner-private travel history, revision
-- sync notifications, and atomic archive RPC.
--
--   Tier 3  Owner-private  Only the authenticated, non-anonymous owner who is
--                          also a current member of space_id may read or write
--                          their own travel_trips rows. Existing shared
--                          public.trips planner remains untouched.
--   Column grants          source_fields and external_ref are administrative
--                          import columns and are excluded from all
--                          authenticated role grants. Zero grants to public
--                          or anon.
--   Triggers               BEFORE INSERT/UPDATE enforces server-controlled
--                          created_at, updated_at, archived_at, monotonic
--                          revision, and immutability of id, space_id,
--                          owner_id, created_at, source, external_ref, and
--                          journey_ref.
--   Realtime               Only public.travel_sync_versions is published to
--                          supabase_realtime (never public.travel_trips).
--   Archive RPC            public.archive_completed_travel_trips atomically
--                          archives confirmed completed trips with revision
--                          checks and fixed search_path = ''.
--
-- Safe to run more than once (IF NOT EXISTS / CREATE OR REPLACE / DROP IF EXISTS).
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. Owner-private public.travel_trips table & indexes
-- ----------------------------------------------------------------------------

create table if not exists public.travel_trips (
  id uuid primary key default gen_random_uuid(),

  space_id uuid not null
    references public.spaces(id) on delete cascade,

  owner_id uuid not null
    references public.profiles(id) on delete cascade,

  country_code text not null,
  country_name text not null,

  city text,
  lat double precision,
  lng double precision,

  start_date date not null,
  end_date date,

  status text not null default 'planned',
  archived_at timestamptz,

  notes text,

  source text not null default 'manual',
  external_ref text,
  journey_ref text,

  -- Original trip-only fields preserved by the private importer.
  -- Excluded from all authenticated application grants and projections.
  source_fields jsonb not null default '{}'::jsonb,

  schengen_override text not null default 'auto',

  revision integer not null default 1,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint travel_trips_country_code_ck check (
    country_code ~ '^[A-Z]{2}$'
    and country_code = any (
      string_to_array(
        'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ ' ||
        'BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' ||
        'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ ' ||
        'DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' ||
        'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY ' ||
        'HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' ||
        'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY ' ||
        'MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ ' ||
        'NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY ' ||
        'QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ ' ||
        'TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ ' ||
        'VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW',
        ' '
      )
    )
  ),

  constraint travel_trips_country_name_ck check (
    char_length(btrim(country_name)) between 1 and 120
  ),

  constraint travel_trips_city_ck check (
    city is null or char_length(btrim(city)) between 1 and 200
  ),

  constraint travel_trips_coordinates_ck check (
    (lat is null and lng is null)
    or (
      lat is not null and lng is not null
      and lat between -90 and 90
      and lng between -180 and 180
    )
  ),

  constraint travel_trips_dates_ck check (
    isfinite(start_date)
    and (end_date is null or isfinite(end_date))
    and (end_date is null or end_date >= start_date)
  ),

  constraint travel_trips_status_ck check (
    status in ('planned', 'active', 'completed')
  ),

  constraint travel_trips_completed_ck check (
    status <> 'completed' or end_date is not null
  ),

  constraint travel_trips_archive_ck check (
    archived_at is null
    or (status = 'completed' and end_date is not null)
  ),

  constraint travel_trips_notes_ck check (
    notes is null or char_length(notes) <= 16000
  ),

  constraint travel_trips_source_ck check (
    source in ('manual', 'nomads_import')
  ),

  constraint travel_trips_external_ref_ck check (
    (
      source = 'manual'
      and external_ref is null
      and journey_ref is null
    )
    or (
      source = 'nomads_import'
      and external_ref is not null
      and external_ref ~ '^[a-f0-9]{64}$'
    )
  ),

  constraint travel_trips_journey_ref_ck check (
    journey_ref is null or journey_ref ~ '^[a-f0-9]{64}$'
  ),

  constraint travel_trips_source_fields_ck check (
    jsonb_typeof(source_fields) = 'object'
    and (source <> 'manual' or source_fields = '{}'::jsonb)
  ),

  constraint travel_trips_schengen_override_ck check (
    schengen_override in ('auto', 'include', 'exclude')
  ),

  constraint travel_trips_revision_ck check (
    revision > 0
  ),

  constraint travel_trips_import_key
    unique (space_id, source, external_ref)
);

create index if not exists travel_trips_owner_page_idx
  on public.travel_trips (space_id, owner_id, id);

create index if not exists travel_trips_owner_dates_idx
  on public.travel_trips (space_id, owner_id, start_date desc, id);

create index if not exists travel_trips_country_dates_idx
  on public.travel_trips (space_id, owner_id, country_code, start_date);

create index if not exists travel_trips_open_idx
  on public.travel_trips (space_id, owner_id, status, start_date desc)
  where archived_at is null;

create index if not exists travel_trips_archive_idx
  on public.travel_trips (space_id, owner_id, archived_at desc)
  where archived_at is not null;

-- ----------------------------------------------------------------------------
-- 2. Server-authoritative identity, timestamp & revision triggers
-- ----------------------------------------------------------------------------

create or replace function public.travel_trips_before_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.updated_at := new.created_at;
    new.revision := 1;

    if new.archived_at is not null then
      new.archived_at := now();
    end if;
  else
    if row(
      new.id,
      new.space_id,
      new.owner_id,
      new.created_at,
      new.source,
      new.external_ref,
      new.journey_ref
    ) is distinct from row(
      old.id,
      old.space_id,
      old.owner_id,
      old.created_at,
      old.source,
      old.external_ref,
      old.journey_ref
    ) then
      raise exception 'TRAVEL_IDENTITY_IMMUTABLE'
        using errcode = 'P0001';
    end if;

    new.revision := old.revision + 1;
    new.updated_at := now();

    if new.archived_at is not null then
      new.archived_at := coalesce(old.archived_at, now());
    end if;
  end if;

  new.country_code := upper(btrim(new.country_code));
  new.country_name := btrim(new.country_name);
  new.city := nullif(btrim(new.city), '');

  return new;
end;
$$;

drop trigger if exists travel_trips_before_write_trg
  on public.travel_trips;

create trigger travel_trips_before_write_trg
  before insert or update on public.travel_trips
  for each row
  execute function public.travel_trips_before_write();

drop trigger if exists travel_trips_touch
  on public.travel_trips;

create trigger travel_trips_touch
  before update on public.travel_trips
  for each row
  execute function public.touch_updated_at();

revoke all on function public.travel_trips_before_write()
  from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3. Column-level grants & Tier 3 owner-private RLS on public.travel_trips
-- ----------------------------------------------------------------------------

alter table public.travel_trips enable row level security;

revoke all on public.travel_trips
  from public, anon, authenticated;

grant all on public.travel_trips to service_role;

-- source_fields and external_ref are deliberately excluded from authenticated.
grant select (
  id,
  space_id,
  owner_id,
  country_code,
  country_name,
  city,
  lat,
  lng,
  start_date,
  end_date,
  status,
  archived_at,
  notes,
  source,
  journey_ref,
  schengen_override,
  revision,
  created_at,
  updated_at
) on public.travel_trips to authenticated;

grant insert (
  id,
  space_id,
  owner_id,
  country_code,
  country_name,
  city,
  lat,
  lng,
  start_date,
  end_date,
  status,
  notes,
  schengen_override
) on public.travel_trips to authenticated;

grant update (
  country_code,
  country_name,
  city,
  lat,
  lng,
  start_date,
  end_date,
  status,
  archived_at,
  notes,
  schengen_override
) on public.travel_trips to authenticated;

grant delete on public.travel_trips to authenticated;

drop policy if exists travel_trips_identified_user
  on public.travel_trips;

create policy travel_trips_identified_user
  on public.travel_trips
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

drop policy if exists travel_trips_select
  on public.travel_trips;

create policy travel_trips_select
  on public.travel_trips
  for select
  to authenticated
  using (
    owner_id = (select auth.uid())
    and public.is_space_member(space_id)
  );

drop policy if exists travel_trips_insert
  on public.travel_trips;

create policy travel_trips_insert
  on public.travel_trips
  for insert
  to authenticated
  with check (
    owner_id = (select auth.uid())
    and public.is_space_member(space_id)
    and source = 'manual'
    and archived_at is null
  );

drop policy if exists travel_trips_update
  on public.travel_trips;

create policy travel_trips_update
  on public.travel_trips
  for update
  to authenticated
  using (
    owner_id = (select auth.uid())
    and public.is_space_member(space_id)
  )
  with check (
    owner_id = (select auth.uid())
    and public.is_space_member(space_id)
  );

drop policy if exists travel_trips_delete
  on public.travel_trips;

create policy travel_trips_delete
  on public.travel_trips
  for delete
  to authenticated
  using (
    owner_id = (select auth.uid())
    and public.is_space_member(space_id)
  );

-- ----------------------------------------------------------------------------
-- 4. Owner-scoped Realtime sync versions (never publish travel_trips itself)
-- ----------------------------------------------------------------------------

create table if not exists public.travel_sync_versions (
  id uuid primary key default gen_random_uuid(),

  space_id uuid not null
    references public.spaces(id) on delete cascade,

  owner_id uuid not null
    references public.profiles(id) on delete cascade,

  revision integer not null default 1
    check (revision > 0),

  updated_at timestamptz not null default now(),

  unique (space_id, owner_id)
);

alter table public.travel_sync_versions
  enable row level security;

revoke all on public.travel_sync_versions
  from public, anon, authenticated;

grant all on public.travel_sync_versions to service_role;
grant select on public.travel_sync_versions to authenticated;

drop policy if exists travel_sync_versions_identified_user
  on public.travel_sync_versions;

create policy travel_sync_versions_identified_user
  on public.travel_sync_versions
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

drop policy if exists travel_sync_versions_select
  on public.travel_sync_versions;

create policy travel_sync_versions_select
  on public.travel_sync_versions
  for select
  to authenticated
  using (
    owner_id = (select auth.uid())
    and public.is_space_member(space_id)
    and coalesce(
      (select auth.jwt()) ->> 'is_anonymous',
      'false'
    ) <> 'true'
  );

create or replace function public.bump_travel_sync_versions()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.travel_sync_versions as v (
    space_id,
    owner_id,
    revision,
    updated_at
  )
  select distinct
    c.space_id,
    c.owner_id,
    1,
    now()
  from changed_trips c
  join public.spaces s on s.id = c.space_id
  join public.profiles p on p.id = c.owner_id
  order by c.space_id, c.owner_id
  on conflict (space_id, owner_id)
  do update set
    revision = v.revision + 1,
    updated_at = now();

  return null;
end;
$$;

drop trigger if exists travel_sync_insert_trg
  on public.travel_trips;

create trigger travel_sync_insert_trg
  after insert on public.travel_trips
  referencing new table as changed_trips
  for each statement
  execute function public.bump_travel_sync_versions();

drop trigger if exists travel_sync_update_trg
  on public.travel_trips;

create trigger travel_sync_update_trg
  after update on public.travel_trips
  referencing new table as changed_trips
  for each statement
  execute function public.bump_travel_sync_versions();

drop trigger if exists travel_sync_delete_trg
  on public.travel_trips;

create trigger travel_sync_delete_trg
  after delete on public.travel_trips
  referencing old table as changed_trips
  for each statement
  execute function public.bump_travel_sync_versions();

revoke all on function public.bump_travel_sync_versions()
  from public, anon, authenticated;

alter table public.travel_sync_versions
  replica identity full;

do $migration$
begin
  if exists (
    select 1
    from pg_catalog.pg_publication
    where pubname = 'supabase_realtime'
  ) and not exists (
    select 1
    from pg_catalog.pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'travel_sync_versions'
  ) then
    execute
      'alter publication supabase_realtime add table public.travel_sync_versions';
  end if;
end;
$migration$;

-- ----------------------------------------------------------------------------
-- 5. Atomic archive RPC with revision checks and fixed search_path = ''
-- ----------------------------------------------------------------------------

create or replace function public.archive_completed_travel_trips(
  p_space_id uuid,
  p_targets jsonb
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_expected integer;
  v_distinct integer;
  v_updated integer;
begin
  if v_user is null
    or coalesce(
      (select auth.jwt()) ->> 'is_anonymous',
      'false'
    ) = 'true'
  then
    raise exception 'AUTH_REQUIRED'
      using errcode = 'P0001';
  end if;

  if p_space_id is null
    or not public.is_space_member(p_space_id)
  then
    raise exception 'FORBIDDEN'
      using errcode = 'P0001';
  end if;

  if p_targets is null
    or jsonb_typeof(p_targets) <> 'array'
  then
    raise exception 'INVALID_TRAVEL_TARGETS'
      using errcode = 'P0001';
  end if;

  v_expected := jsonb_array_length(p_targets);

  if v_expected < 1 or v_expected > 10000 then
    raise exception 'INVALID_TRAVEL_TARGETS'
      using errcode = 'P0001';
  end if;

  select count(distinct target.id)::integer
    into v_distinct
  from jsonb_to_recordset(p_targets)
    as target(id uuid, revision integer)
  where target.id is not null
    and target.revision is not null
    and target.revision > 0;

  if v_distinct <> v_expected then
    raise exception 'INVALID_TRAVEL_TARGETS'
      using errcode = 'P0001';
  end if;

  update public.travel_trips t
  set archived_at = now()
  from jsonb_to_recordset(p_targets)
    as target(id uuid, revision integer)
  where t.id = target.id
    and t.revision = target.revision
    and t.space_id = p_space_id
    and t.owner_id = v_user
    and t.status = 'completed'
    and t.archived_at is null;

  get diagnostics v_updated = row_count;

  if v_updated <> v_expected then
    raise exception 'TRAVEL_ARCHIVE_CONFLICT'
      using errcode = 'P0001';
  end if;

  return v_updated;
end;
$$;

revoke all on function
  public.archive_completed_travel_trips(uuid, jsonb)
  from public, anon, authenticated;

grant execute on function
  public.archive_completed_travel_trips(uuid, jsonb)
  to authenticated;

commit;
