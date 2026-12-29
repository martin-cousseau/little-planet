-- ============================================================================
-- 020_world_layouts.sql
-- LIT-157: One shared, revisioned layout per world. Furniture edits become
-- atomic and conflict-safe, and reach the partner live.
--
--   Tier 1  Shared space   Every verified member of a space reads and edits its
--                          layouts. The owner has no extra rights here.
--   Writes                 Go through public.apply_world_layout_ops, which
--                          applies all of a commit or nothing. Direct writes to
--                          world_placements keep working for clients that have
--                          not been reloaded yet, and advance the revision too.
--   Deleted forever        public.space_layout_tombstones is append-only and
--                          belongs to the space, not to a world. No function
--                          removes a tombstone. The function that adds one is
--                          defined here but granted to nobody: a later migration
--                          enables it together with its interface.
--   Realtime               Publishes public.world_layouts only, which holds a
--                          revision counter and no content.
--
-- Additive: every row of world_placements keeps its id, position and timestamps.
-- Safe to run more than once (IF NOT EXISTS / CREATE OR REPLACE / DROP IF EXISTS).
--
-- Lock order, for everything that writes a layout through a function:
--   1. space_members (caller) and the worlds of the space, FOR KEY SHARE
--   2. the advisory lock of the space and layout
--   3. world_layouts, in world_id order
--   4. world_placements, NOWAIT
-- A direct write has its placement locked before it gets to any of the others.
-- That is why step 4 never waits: it gives up and lets the caller try again.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- 1. Registry of the objects that the default maps are made of
--    Map definitions only, never anything about a player.
-- ----------------------------------------------------------------------------

create table if not exists public.layout_definitions (
  layout_id text primary key check (layout_id ~ '^[a-z0-9-]{1,80}$'),
  -- The newest version of the default map that has shipped.
  base_version integer not null check (base_version > 0),
  for_default_world boolean not null default false
);
create unique index if not exists layout_definitions_default_idx
  on public.layout_definitions (for_default_world) where for_default_world;

create table if not exists public.layout_objects (
  layout_id text not null references public.layout_definitions (layout_id),
  object_id text not null check (object_id ~ '^[a-z0-9_]{1,80}$'),
  default_host_id text,
  -- The retired object whose place this one takes. Whoever deleted that one
  -- forever never gets to see this one.
  replaces_id text check (replaces_id <> object_id),
  movable boolean not null,
  -- Whether it may leave the map, to storage or forever.
  deletable boolean not null,
  primary key (layout_id, object_id),
  foreign key (layout_id, default_host_id)
    references public.layout_objects (layout_id, object_id),
  foreign key (layout_id, replaces_id)
    references public.layout_objects (layout_id, object_id),
  check (movable or not deletable)
);

-- BEGIN GENERATED LAYOUT REGISTRY (scripts/generate-layout-registry.mjs)
insert into public.layout_definitions (layout_id, base_version, for_default_world) values
  ('sunlit-conservatory-coffee-loft', 1, true)
on conflict (layout_id) do update
  set base_version = excluded.base_version, for_default_world = excluded.for_default_world;
insert into public.layout_objects
  (layout_id, object_id, default_host_id, replaces_id, movable, deletable) values
  ('sunlit-conservatory-coffee-loft', 'lounge_rug', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'bookshelf_right', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'fireplace', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'mantel_clock', 'fireplace', null, true, true),
  ('sunlit-conservatory-coffee-loft', 'mantel_candles', 'fireplace', null, true, true),
  ('sunlit-conservatory-coffee-loft', 'mantel_art', 'fireplace', null, true, true),
  ('sunlit-conservatory-coffee-loft', 'bookshelf_left', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'book_stack', 'bookshelf_left', null, true, true),
  ('sunlit-conservatory-coffee-loft', 'floor_lamp', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'sofa', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'coffee_table', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'coffee_table_tea', 'coffee_table', null, true, true),
  ('sunlit-conservatory-coffee-loft', 'armchair', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'lounge_plant', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'lounge_corner_plant', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'mezz_bookshelf_0', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'mezz_bookshelf_1', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'study_desk', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'desk_lamp', 'study_desk', null, true, true),
  ('sunlit-conservatory-coffee-loft', 'desk_papers', 'study_desk', null, true, true),
  ('sunlit-conservatory-coffee-loft', 'desk_chair', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'side_table', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'side_chair', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'mezz_plant_right', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'mezz_plant_left', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'ivy_east_0', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'ivy_east_1', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'ivy_east_2', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'ivy_south_0', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'ivy_south_1', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'atrium_planter', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'window_trough', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'blue_planter', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'gallery_plant', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'espresso_counter', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'pastry_case', 'espresso_counter', null, true, true),
  ('sunlit-conservatory-coffee-loft', 'teapot_set', 'espresso_counter', null, true, true),
  ('sunlit-conservatory-coffee-loft', 'coffee_grinder_0', 'espresso_counter', null, true, true),
  ('sunlit-conservatory-coffee-loft', 'coffee_grinder_1', 'espresso_counter', null, true, true),
  ('sunlit-conservatory-coffee-loft', 'espresso_machine', 'espresso_counter', null, true, true),
  ('sunlit-conservatory-coffee-loft', 'backbar_sideboard', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'sideboard_canisters', 'backbar_sideboard', null, true, true),
  ('sunlit-conservatory-coffee-loft', 'bar_stool_0', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'bar_stool_1', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'bar_stool_2', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'bar_stool_3', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'bar_frame', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'pendant_0', 'bar_frame', null, true, true),
  ('sunlit-conservatory-coffee-loft', 'pendant_1', 'bar_frame', null, true, true),
  ('sunlit-conservatory-coffee-loft', 'pendant_2', 'bar_frame', null, true, true),
  ('sunlit-conservatory-coffee-loft', 'bar_plant', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'round_table', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'round_table_tea', 'round_table', null, true, true),
  ('sunlit-conservatory-coffee-loft', 'round_chair_a', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'round_chair_b', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'square_table', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'square_chair_a', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'square_chair_b', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'bistro_plant', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'terrace_bed_left', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'terrace_bed_front', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'terrace_pot_left', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'terrace_pot_right', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'window_mezz_0', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'window_mezz_1', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'window_gallery', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'window_coffee', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'cornice_left_upper_0', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'cornice_left_upper_1', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'cornice_left_upper_2', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'cornice_back_upper_0', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'cornice_back_upper_1', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'cornice_back_upper_2', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'cornice_left_lounge_0', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'cornice_left_lounge_1', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'cornice_left_lounge_2', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'cornice_back_0', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'cornice_back_1', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'cornice_back_2', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'cornice_back_3', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'post_lounge_back', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'post_lounge_front', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'post_mezz_corner', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'post_mezz_left', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'post_mezz_right', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'post_gallery', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'post_coffee', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'post_right_end', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'post_left_corner', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'railing_east_0', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'railing_east_1', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'railing_east_2', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'railing_south_0', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'railing_south_1', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'railing_south_2', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'wall_front_left_0', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'wall_front_left_1', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'wall_front_left_2', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'wall_front_mid_0', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'wall_front_mid_1', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'wall_front_right_0', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'wall_front_right_1', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'wall_front_right_2', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'wall_front_right_3', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'main_staircase', null, null, true, false),
  ('sunlit-conservatory-coffee-loft', 'lounge_steps', null, null, true, false),
  ('sunlit-conservatory-coffee-loft', 'lounge_platform', null, null, true, false),
  ('sunlit-conservatory-coffee-loft', 'column_0', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'column_1', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'column_2', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'column_3', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'column_4', null, null, true, true),
  ('sunlit-conservatory-coffee-loft', 'entrance_arch', null, null, false, false),
  ('sunlit-conservatory-coffee-loft', 'shell_walls', null, null, false, false),
  ('sunlit-conservatory-coffee-loft', 'loft_fascia', null, null, false, false),
  ('sunlit-conservatory-coffee-loft', 'floor_edges', null, null, false, false)
on conflict (layout_id, object_id) do update
  set default_host_id = excluded.default_host_id, replaces_id = excluded.replaces_id,
    movable = excluded.movable, deletable = excluded.deletable;
-- END GENERATED LAYOUT REGISTRY

-- ----------------------------------------------------------------------------
-- 2. Layouts, moved objects, commits and tombstones
-- ----------------------------------------------------------------------------

create table if not exists public.world_layouts (
  world_id uuid primary key,
  space_id uuid not null,
  layout_id text not null references public.layout_definitions (layout_id),
  base_version integer not null check (base_version > 0),
  revision bigint not null default 0 check (revision >= 0),
  updated_at timestamptz not null default now(),
  unique (world_id, space_id, layout_id),
  foreign key (world_id, space_id)
    references public.worlds (id, space_id) on delete cascade
);
create index if not exists world_layouts_space_idx
  on public.world_layouts (space_id, layout_id);

-- Only what differs from the default map. 'default' marks an object that was put
-- back, so that an older edit to it is still noticed. It is not a tombstone.
create table if not exists public.world_object_overrides (
  world_id uuid not null,
  space_id uuid not null,
  layout_id text not null,
  object_id text not null,
  state text not null check (state in ('placed', 'stored', 'default')),
  level_id text check (level_id ~ '^[a-z0-9_]{1,40}$'),
  pos_x smallint check (pos_x between 0 and 127),
  pos_y smallint check (pos_y between 0 and 127),
  rotation smallint check (rotation between 0 and 3),
  host_key text check (char_length(host_key) <= 90),
  revision bigint not null check (revision > 0),
  updated_by uuid references public.profiles (id) on delete set null,
  primary key (world_id, object_id),
  foreign key (world_id, space_id, layout_id)
    references public.world_layouts (world_id, space_id, layout_id) on delete cascade,
  foreign key (layout_id, object_id)
    references public.layout_objects (layout_id, object_id),
  check (
    case when state = 'placed'
      then level_id is not null and pos_x is not null and pos_y is not null
        and rotation is not null
      else level_id is null and pos_x is null and pos_y is null
        and rotation is null and host_key is null
    end
  )
);

create table if not exists public.space_layout_tombstones (
  space_id uuid not null references public.spaces (id) on delete cascade,
  layout_id text not null,
  object_id text not null,
  deleted_by uuid references public.profiles (id) on delete set null,
  deleted_at timestamptz not null default now(),
  primary key (space_id, layout_id, object_id),
  foreign key (layout_id, object_id)
    references public.layout_objects (layout_id, object_id)
);

-- Makes a retry after a lost answer safe. Keeps the newest 200 of every world.
create table if not exists public.world_layout_commits (
  world_id uuid not null,
  mutation_id uuid not null,
  space_id uuid not null,
  revision bigint not null check (revision > 0),
  actor_id uuid references public.profiles (id) on delete set null,
  ops jsonb not null,
  created_at timestamptz not null default now(),
  primary key (world_id, mutation_id),
  foreign key (world_id, space_id)
    references public.worlds (id, space_id) on delete cascade
);
create index if not exists world_layout_commits_space_idx
  on public.world_layout_commits (space_id, mutation_id);
create index if not exists world_layout_commits_revision_idx
  on public.world_layout_commits (world_id, revision desc);

-- ----------------------------------------------------------------------------
-- 3. Furniture joins the layout. Existing rows are not rewritten: a null level
--    or host is worked out by the client until the item is next moved.
-- ----------------------------------------------------------------------------

alter table public.world_placements
  add column if not exists level_id text,
  add column if not exists host_key text,
  -- From the back corner of the host, in half tiles.
  add column if not exists host_x smallint,
  add column if not exists host_y smallint,
  add column if not exists layout_revision bigint not null default 0,
  -- Put away. Nothing sets this yet for clients that would still draw the item.
  add column if not exists stored boolean not null default false;

alter table public.world_placements
  drop constraint if exists world_placements_level_check,
  drop constraint if exists world_placements_host_check,
  drop constraint if exists world_placements_layout_revision_check;
alter table public.world_placements
  add constraint world_placements_level_check
    check (level_id ~ '^[a-z0-9_]{1,40}$'),
  add constraint world_placements_host_check
    check (
      case when host_key is null
        then host_x is null and host_y is null
        else host_key ~ '^(a:[a-z0-9_]{1,80}|u:[0-9a-f-]{36})$'
          and host_x is not null and host_x between 0 and 127
          and host_y is not null and host_y between 0 and 127
          and not stored
      end
    ),
  add constraint world_placements_layout_revision_check
    check (layout_revision >= 0);

create index if not exists world_placements_host_idx
  on public.world_placements (world_id, host_key) where host_key is not null;

-- ----------------------------------------------------------------------------
-- 4. Internal helpers. None of them is granted to anybody.
-- ----------------------------------------------------------------------------

-- The database chooses the layout, so that no client can pick another one to get
-- around a tombstone. The slug is that of the world that the bootstrap creates.
create or replace function public.layout_id_for_world(p_world_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select l.layout_id from public.world_layouts l where l.world_id = w.id),
    (
      select d.layout_id
      from public.layout_definitions d
      where d.for_default_world
        and (w.is_default or w.slug = 'university-coffee-atrium')
    )
  )
  from public.worlds w
  where w.id = p_world_id;
$$;

create or replace function public.lock_space_layout(
  p_space_id uuid,
  p_layout_id text,
  p_exclusive boolean
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_key constant bigint := pg_catalog.hashtextextended(
    'world_layout:' || p_space_id::text || ':' || p_layout_id, 0);
begin
  if p_exclusive then
    perform pg_catalog.pg_advisory_xact_lock(v_key);
  else
    perform pg_catalog.pg_advisory_xact_lock_shared(v_key);
  end if;
end;
$$;

-- Every object that is gone for good: the deleted ones, and through any number of
-- redesigns whatever has taken their place since.
create or replace function public.deleted_layout_objects(p_space_id uuid, p_layout_id text)
returns setof text
language sql
stable
security definer
set search_path = ''
as $$
  with recursive gone (object_id) as (
    select t.object_id
    from public.space_layout_tombstones t
    where t.space_id = p_space_id and t.layout_id = p_layout_id
    union
    select o.object_id
    from gone g
    join public.layout_objects o
      on o.layout_id = p_layout_id and o.replaces_id = g.object_id
  )
  select g.object_id from gone g;
$$;

-- Advances the revision of a world once. Returns null for a world without a
-- layout, and for one that is just being deleted.
create or replace function public.bump_world_layout(p_world_id uuid)
returns bigint
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_revision bigint;
begin
  perform 1 from public.worlds w where w.id = p_world_id for key share;
  if not found then
    return null;
  end if;

  insert into public.world_layouts as l (world_id, space_id, layout_id, base_version, revision)
  select w.id, w.space_id, d.layout_id, d.base_version, 1
  from public.worlds w
  join public.layout_definitions d on d.layout_id = public.layout_id_for_world(w.id)
  where w.id = p_world_id
  on conflict (world_id) do update
    set revision = l.revision + 1, updated_at = pg_catalog.now()
  returning l.revision into v_revision;

  return v_revision;
end;
$$;

-- What a client needs to draw a layout, from a single statement and therefore
-- from a single moment.
create or replace function public.world_layout_snapshot(p_world_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'world_id', w.id,
    'space_id', w.space_id,
    'layout_id', d.layout_id,
    'base_version', coalesce(l.base_version, d.base_version),
    'revision', coalesce(l.revision, 0),
    'furniture', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(p) order by p.updated_at, p.id)
      from public.world_placements p
      where p.world_id = w.id
    ), '[]'::jsonb),
    'objects', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'object_id', o.object_id,
          'state', o.state,
          'level_id', o.level_id,
          'pos_x', o.pos_x,
          'pos_y', o.pos_y,
          'rotation', o.rotation,
          'host_key', o.host_key,
          'revision', o.revision
        ) order by o.object_id)
      from public.world_object_overrides o
      where o.world_id = w.id
    ), '[]'::jsonb),
    'deleted_object_ids', coalesce((
      select pg_catalog.jsonb_agg(g.object_id order by g.object_id)
      from public.deleted_layout_objects(w.space_id, d.layout_id) as g (object_id)
    ), '[]'::jsonb)
  )
  from public.worlds w
  join public.layout_definitions d on d.layout_id = public.layout_id_for_world(w.id)
  left join public.world_layouts l on l.world_id = w.id
  where w.id = p_world_id;
$$;

-- Throws unless the caller is a verified, non-anonymous member of the space that
-- the world belongs to. An unknown world gives the same answer as somebody else's.
create or replace function public.authorize_world_layout(p_world_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_uid constant uuid := (select auth.uid());
  v_space_id uuid;
begin
  if v_uid is null
    or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true'
  then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  select m.space_id into v_space_id
  from public.worlds w
  join public.space_members m on m.space_id = w.space_id and m.user_id = v_uid
  where w.id = p_world_id;

  if v_space_id is null then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  return v_space_id;
end;
$$;

-- The same for a write: takes the first two locks, so that neither the caller's
-- membership nor a world of the space can go away before the transaction ends.
create or replace function public.lock_world_layout(p_world_id uuid, out space_id uuid, out layout_id text)
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  space_id := public.authorize_world_layout(p_world_id);

  perform 1
  from public.space_members m
  where m.space_id = lock_world_layout.space_id and m.user_id = (select auth.uid())
  for key share;
  if not found then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  perform 1
  from public.worlds w
  where w.space_id = lock_world_layout.space_id
  order by w.id
  for key share;

  layout_id := public.layout_id_for_world(p_world_id);
  if layout_id is null then
    raise exception 'LAYOUT_NOT_AVAILABLE' using errcode = 'P0001';
  end if;
  perform public.lock_space_layout(space_id, layout_id, true);

  insert into public.world_layouts as l (world_id, space_id, layout_id, base_version)
  select p_world_id, lock_world_layout.space_id, d.layout_id, d.base_version
  from public.layout_definitions d
  where d.layout_id = lock_world_layout.layout_id
  on conflict on constraint world_layouts_pkey do nothing;
end;
$$;

-- Whether everything that names a host still has one. A host stands on its own,
-- so nothing can end up on top of itself.
create or replace function public.assert_world_layout_hosts(
  p_world_id uuid,
  p_space_id uuid,
  p_layout_id text
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1
    from (
      select p.host_key from public.world_placements p
      where p.world_id = p_world_id and p.host_key is not null
      union
      select o.host_key from public.world_object_overrides o
      where o.world_id = p_world_id and o.host_key is not null
    ) child
    where not case when child.host_key like 'u:%' then
      exists (
        select 1 from public.world_placements h
        where h.world_id = p_world_id
          and h.id::text = pg_catalog.substr(child.host_key, 3)
          and not h.stored
          and h.host_key is null
      )
    else
      exists (
        select 1
        from public.layout_objects h
        left join public.world_object_overrides o
          on o.world_id = p_world_id and o.object_id = h.object_id
        where h.layout_id = p_layout_id
          and h.object_id = pg_catalog.substr(child.host_key, 3)
          and o.state is distinct from 'stored'
          and case when o.state = 'placed' then o.host_key is null
            else h.default_host_id is null end
          and h.object_id not in (
            select g.object_id
            from public.deleted_layout_objects(p_space_id, p_layout_id) as g (object_id)
          )
      )
    end
  ) then
    raise exception 'LAYOUT_HOST_UNAVAILABLE' using errcode = 'P0001';
  end if;
end;
$$;

-- Readers for one operation. Anything unexpected is INVALID_LAYOUT_INPUT.
create or replace function public.layout_op_number(
  p_op jsonb,
  p_key text,
  p_min numeric,
  p_max numeric,
  p_scale integer default 0
)
returns numeric
language plpgsql
immutable
security invoker
set search_path = ''
as $$
declare
  v_value numeric;
begin
  if pg_catalog.jsonb_typeof(p_op -> p_key) is distinct from 'number' then
    raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
  end if;
  v_value := (p_op ->> p_key)::numeric;
  if v_value < p_min or v_value > p_max or v_value <> pg_catalog.round(v_value, p_scale) then
    raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
  end if;
  return v_value;
end;
$$;

create or replace function public.layout_op_text(
  p_op jsonb,
  p_key text,
  p_pattern text,
  p_nullable boolean default false
)
returns text
language plpgsql
immutable
security invoker
set search_path = ''
as $$
begin
  if p_nullable and pg_catalog.jsonb_typeof(p_op -> p_key) = 'null' then
    return null;
  end if;
  if pg_catalog.jsonb_typeof(p_op -> p_key) is distinct from 'string'
    or (p_op ->> p_key) !~ p_pattern
  then
    raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
  end if;
  return p_op ->> p_key;
end;
$$;

-- ----------------------------------------------------------------------------
-- 5. Triggers
-- ----------------------------------------------------------------------------

-- Tombstones are append-only. Two things may still touch one: the whole space
-- going away, and the profile of whoever deleted the object going away.
create or replace function public.protect_layout_tombstone()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- Waits for edits that are under way, and holds back new ones. Without this
    -- an edit that has not committed yet could survive the deletion.
    perform public.lock_space_layout(new.space_id, new.layout_id, true);
    return new;
  end if;

  if tg_op = 'DELETE'
    and not exists (select 1 from public.spaces s where s.id = old.space_id)
  then
    return old;
  end if;

  if tg_op = 'UPDATE'
    and old.deleted_by is not null
    and new.deleted_by is null
    and new.space_id = old.space_id
    and new.layout_id = old.layout_id
    and new.object_id = old.object_id
    and new.deleted_at = old.deleted_at
    and not exists (select 1 from public.profiles p where p.id = old.deleted_by)
  then
    return new;
  end if;

  raise exception 'LAYOUT_TOMBSTONE_IMMUTABLE' using errcode = 'P0001';
end;
$$;

drop trigger if exists space_layout_tombstones_protect_trg on public.space_layout_tombstones;
create trigger space_layout_tombstones_protect_trg
  before insert or update or delete on public.space_layout_tombstones
  for each row
  execute function public.protect_layout_tombstone();

drop trigger if exists space_layout_tombstones_truncate_trg on public.space_layout_tombstones;
create trigger space_layout_tombstones_truncate_trg
  before truncate on public.space_layout_tombstones
  for each statement
  execute function public.protect_layout_tombstone();

-- Covers every way to write an override, now and in future functions.
create or replace function public.reject_deleted_layout_object()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  perform public.lock_space_layout(new.space_id, new.layout_id, false);
  if new.object_id in (
    select g.object_id
    from public.deleted_layout_objects(new.space_id, new.layout_id) as g (object_id)
  ) then
    raise exception 'LAYOUT_OBJECT_DELETED' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists world_object_overrides_deleted_trg on public.world_object_overrides;
create trigger world_object_overrides_deleted_trg
  before insert or update on public.world_object_overrides
  for each row
  execute function public.reject_deleted_layout_object();

-- Furniture may not pose as an object of the default map.
create or replace function public.reject_reserved_catalog_item()
returns trigger
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.layout_objects o
    where new.catalog_item_id in (o.object_id, 'a:' || o.object_id)
  ) then
    raise exception 'LAYOUT_RESERVED_ITEM' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists world_placements_reserved_trg on public.world_placements;
create trigger world_placements_reserved_trg
  before insert or update of catalog_item_id on public.world_placements
  for each row
  execute function public.reject_reserved_catalog_item();

-- A write that does not come from one of the functions below: a client from
-- before this migration, the bootstrap, or an administrator. It has to advance
-- the revision, or nobody would hear about it and conflicts would go unnoticed.
--
-- The functions announce themselves with a transaction-local setting that names
-- the world. Clients cannot run set_config through PostgREST, and all that it
-- would get them is an edit that their partner sees later.
create or replace function public.track_direct_world_placement()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_world_id uuid := case when tg_op = 'DELETE' then old.world_id else new.world_id end;
  v_layout_id text;
  v_revision bigint;
begin
  if pg_catalog.current_setting('little_planet.layout_writer', true) = v_world_id::text then
    return new;
  end if;

  if tg_op = 'DELETE' then
    -- Null while the world itself is being deleted.
    v_layout_id := public.layout_id_for_world(old.world_id);
    if v_layout_id is null then
      return null;
    end if;
    perform public.lock_space_layout(old.space_id, v_layout_id, false);
    v_revision := public.bump_world_layout(old.world_id);

    -- Whatever stood on it stays: furniture where it is, and objects of the
    -- default map in storage, from where they can be put back.
    update public.world_placements
    set host_key = null, host_x = null, host_y = null
    where world_id = old.world_id and host_key = 'u:' || old.id::text;
    update public.world_object_overrides
    set state = 'stored', level_id = null, pos_x = null, pos_y = null, rotation = null,
      host_key = null, revision = v_revision
    where world_id = old.world_id and host_key = 'u:' || old.id::text;
    return null;
  end if;

  -- The old client knows no levels or hosts, so what is stored about them no
  -- longer holds once it has moved something.
  if tg_op = 'UPDATE'
    and (new.tile_x, new.tile_y, new.elevation)
      is distinct from (old.tile_x, old.tile_y, old.elevation)
    and (new.level_id, new.host_key, new.host_x, new.host_y)
      is not distinct from (old.level_id, old.host_key, old.host_x, old.host_y)
  then
    new.level_id := null;
    new.host_key := null;
    new.host_x := null;
    new.host_y := null;
  end if;

  new.layout_revision := coalesce(public.bump_world_layout(v_world_id), new.layout_revision);
  return new;
end;
$$;

-- placed_by and updated_at are left out: a profile that goes away is no edit.
drop trigger if exists world_placements_direct_write_trg on public.world_placements;
create trigger world_placements_direct_write_trg
  before insert or update of world_id, catalog_item_id, tile_x, tile_y, elevation, rotation,
    variant, station_module, portal_target_world_id, portal_target_x, portal_target_y,
    level_id, host_key, host_x, host_y, stored
  on public.world_placements
  for each row
  execute function public.track_direct_world_placement();

drop trigger if exists world_placements_direct_delete_trg on public.world_placements;
create trigger world_placements_direct_delete_trg
  after delete on public.world_placements
  for each row
  execute function public.track_direct_world_placement();

-- ----------------------------------------------------------------------------
-- 6. RPCs
-- ----------------------------------------------------------------------------

-- The whole layout. With p_mutation_id, committed_revision says whether that
-- commit of the caller has already gone through.
create or replace function public.get_world_layout(
  p_world_id uuid,
  p_mutation_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_snapshot jsonb;
begin
  perform public.authorize_world_layout(p_world_id);

  -- One statement, so that the receipt and the layout belong together.
  select public.world_layout_snapshot(p_world_id) || pg_catalog.jsonb_build_object(
    'committed_revision', (
      select c.revision
      from public.world_layout_commits c
      where c.world_id = p_world_id
        and c.mutation_id = p_mutation_id
        and c.actor_id = (select auth.uid())
    )
  ) into v_snapshot;

  if v_snapshot is null then
    raise exception 'LAYOUT_NOT_AVAILABLE' using errcode = 'P0001';
  end if;
  return v_snapshot;
end;
$$;

-- Applies up to 64 reversible operations in one transaction, against exactly the
-- revision that the caller has validated them on. Everything or nothing.
--
-- This checks who is asking, shapes, ranges, revisions, known objects, hosts and
-- tombstones. It does not know the outlines of sprites or the floor plan: the
-- route in app/api/world-layout validates those before it calls. A member who
-- goes around the route can misplace things in their own space, nothing else.
create or replace function public.apply_world_layout_ops(
  p_world_id uuid,
  p_expected_revision bigint,
  p_mutation_id uuid,
  p_base_version integer,
  p_ops jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_max_ops constant integer := 64;
  c_max_furniture constant integer := 400;
  c_keep_commits constant integer := 200;
  c_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_host constant text := '^(a:[a-z0-9_]{1,80}|u:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$';
  c_level constant text := '^[a-z0-9_]{1,40}$';
  c_geometry constant text[] := array[
    'tile_x', 'tile_y', 'elevation', 'rotation', 'level_id', 'host_key', 'host_x', 'host_y'];
  v_uid constant uuid := (select auth.uid());
  v_space_id uuid;
  v_layout_id text;
  v_header public.world_layouts%rowtype;
  v_commit public.world_layout_commits%rowtype;
  v_object public.layout_objects%rowtype;
  v_row public.world_placements%rowtype;
  v_op jsonb;
  v_kind text;
  v_allowed text[];
  v_revision bigint;
  v_object_id text;
  v_inserted boolean := false;
begin
  select l.space_id, l.layout_id into v_space_id, v_layout_id
  from public.lock_world_layout(p_world_id) l;
  if p_expected_revision is null or p_mutation_id is null or p_base_version is null then
    raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
  end if;

  select * into strict v_header
  from public.world_layouts l
  where l.world_id = p_world_id
  for update;

  -- A repeated mutation gets its earlier result, whatever has happened since.
  select * into v_commit
  from public.world_layout_commits c
  where c.world_id = p_world_id and c.mutation_id = p_mutation_id;
  if found then
    if v_commit.actor_id is distinct from v_uid or v_commit.ops is distinct from p_ops then
      raise exception 'LAYOUT_MUTATION_REUSED' using errcode = 'P0001';
    end if;
    return public.world_layout_snapshot(p_world_id)
      || pg_catalog.jsonb_build_object('committed_revision', v_commit.revision);
  end if;

  if p_base_version < v_header.base_version then
    raise exception 'LAYOUT_CLIENT_OUTDATED' using errcode = 'P0001';
  end if;
  if p_base_version > (
    select d.base_version from public.layout_definitions d where d.layout_id = v_layout_id
  ) then
    raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
  end if;
  if p_expected_revision <> v_header.revision then
    raise exception 'LAYOUT_REVISION_CHANGED' using errcode = 'P0001';
  end if;

  if pg_catalog.jsonb_typeof(p_ops) is distinct from 'array' then
    raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
  end if;
  if pg_catalog.jsonb_array_length(p_ops) not between 1 and c_max_ops then
    raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
  end if;

  -- See the lock order at the top. Whoever holds one of these rows is about to
  -- change the revision, so the caller has to look again anyway.
  begin
    perform 1
    from public.world_placements p
    where p.world_id = p_world_id
      and p.id::text in (
        select o.value ->> 'id' from pg_catalog.jsonb_array_elements(p_ops) as o (value)
        where pg_catalog.jsonb_typeof(o.value) = 'object'
      )
    order by p.id
    for update nowait;
  exception when lock_not_available then
    raise exception 'LAYOUT_REVISION_CHANGED' using errcode = 'P0001';
  end;

  v_revision := v_header.revision + 1;
  perform pg_catalog.set_config('little_planet.layout_writer', p_world_id::text, true);

  for v_op in
    select o.value
    from pg_catalog.jsonb_array_elements(p_ops) with ordinality as o (value, position)
    order by o.position
  loop
    if pg_catalog.jsonb_typeof(v_op) <> 'object' then
      raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
    end if;
    v_kind := v_op ->> 'op';
    v_allowed := case v_kind
      when 'furniture.insert' then array['op', 'id', 'catalog_item_id', 'variant'] || c_geometry
      when 'furniture.update' then array['op', 'id', 'variant', 'stored'] || c_geometry
      when 'furniture.delete' then array['op', 'id']
      when 'object.set' then
        array['op', 'object_id', 'level_id', 'pos_x', 'pos_y', 'rotation', 'host_key']
      when 'object.store' then array['op', 'object_id']
      when 'object.default' then array['op', 'object_id']
    end;
    if v_allowed is null or (v_op - v_allowed) <> '{}'::jsonb then
      raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
    end if;

    if v_kind like 'furniture.%' then
      v_row := null;
      v_row.id := public.layout_op_text(v_op, 'id', c_uuid)::uuid;

      if v_kind <> 'furniture.insert' then
        select * into v_row
        from public.world_placements p
        where p.id = (v_op ->> 'id')::uuid and p.world_id = p_world_id;
        if not found then
          raise exception 'LAYOUT_CONFLICT' using errcode = 'P0001';
        end if;
      end if;

      if v_kind = 'furniture.delete' then
        delete from public.world_placements p where p.id = v_row.id;
        continue;
      end if;

      if v_kind = 'furniture.insert' or v_op ? 'variant' then
        v_row.variant := public.layout_op_text(v_op, 'variant', '^[a-z0-9_-]{1,40}$', true);
      end if;
      if v_op ? 'stored' then
        if pg_catalog.jsonb_typeof(v_op -> 'stored') <> 'boolean' then
          raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
        end if;
        v_row.stored := (v_op ->> 'stored')::boolean;
        if v_row.stored then
          v_row.host_key := null;
          v_row.host_x := null;
          v_row.host_y := null;
        end if;
      end if;
      -- Where something stands is written as a whole, or a host could be left
      -- behind that it no longer stands on.
      if v_kind = 'furniture.insert' or v_op ?| c_geometry then
        if not v_op ?& c_geometry then
          raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
        end if;
        v_row.tile_x := public.layout_op_number(v_op, 'tile_x', 0, 63);
        v_row.tile_y := public.layout_op_number(v_op, 'tile_y', 0, 63);
        v_row.elevation := public.layout_op_number(v_op, 'elevation', -10, 30, 2);
        v_row.rotation := public.layout_op_number(v_op, 'rotation', 0, 3);
        v_row.level_id := public.layout_op_text(v_op, 'level_id', c_level, true);
        v_row.host_key := public.layout_op_text(v_op, 'host_key', c_host, true);
        if v_row.host_key is null then
          if v_op -> 'host_x' <> 'null'::jsonb or v_op -> 'host_y' <> 'null'::jsonb then
            raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
          end if;
          v_row.host_x := null;
          v_row.host_y := null;
        else
          if v_row.stored then
            raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
          end if;
          v_row.host_x := public.layout_op_number(v_op, 'host_x', 0, 127);
          v_row.host_y := public.layout_op_number(v_op, 'host_y', 0, 127);
        end if;
      end if;

      if v_kind = 'furniture.insert' then
        v_inserted := true;
        begin
          insert into public.world_placements (id, world_id, space_id, catalog_item_id, variant,
            tile_x, tile_y, elevation, rotation, level_id, host_key, host_x, host_y,
            placed_by, layout_revision)
          values (v_row.id, p_world_id, v_space_id,
            public.layout_op_text(v_op, 'catalog_item_id', '^[a-z0-9_]{1,80}$'), v_row.variant,
            v_row.tile_x, v_row.tile_y, v_row.elevation, v_row.rotation, v_row.level_id,
            v_row.host_key, v_row.host_x, v_row.host_y, v_uid, v_revision);
        exception when unique_violation then
          raise exception 'LAYOUT_CONFLICT' using errcode = 'P0001';
        end;
      else
        update public.world_placements p
        set variant = v_row.variant, stored = v_row.stored,
          tile_x = v_row.tile_x, tile_y = v_row.tile_y, elevation = v_row.elevation,
          rotation = v_row.rotation, level_id = v_row.level_id, host_key = v_row.host_key,
          host_x = v_row.host_x, host_y = v_row.host_y, layout_revision = v_revision
        where p.id = v_row.id;
      end if;
      continue;
    end if;

    v_object_id := public.layout_op_text(v_op, 'object_id', '^[a-z0-9_]{1,80}$');
    select * into v_object
    from public.layout_objects o
    where o.layout_id = v_layout_id and o.object_id = v_object_id;
    if not found then
      raise exception 'LAYOUT_OBJECT_UNKNOWN' using errcode = 'P0001';
    end if;
    if (v_kind = 'object.set' and not v_object.movable)
      or (v_kind = 'object.store' and not v_object.deletable)
    then
      raise exception 'LAYOUT_OBJECT_LOCKED' using errcode = 'P0001';
    end if;

    -- The trigger on this table turns down whatever was deleted forever.
    insert into public.world_object_overrides as o
      (world_id, space_id, layout_id, object_id, state, level_id, pos_x, pos_y, rotation,
        host_key, revision, updated_by)
    values (p_world_id, v_space_id, v_layout_id, v_object_id,
      case v_kind when 'object.set' then 'placed' when 'object.store' then 'stored'
        else 'default' end,
      case when v_kind = 'object.set' then public.layout_op_text(v_op, 'level_id', c_level) end,
      case when v_kind = 'object.set' then public.layout_op_number(v_op, 'pos_x', 0, 127) end,
      case when v_kind = 'object.set' then public.layout_op_number(v_op, 'pos_y', 0, 127) end,
      case when v_kind = 'object.set' then public.layout_op_number(v_op, 'rotation', 0, 3) end,
      case when v_kind = 'object.set' then
        public.layout_op_text(v_op, 'host_key', c_host, true) end,
      v_revision, v_uid)
    on conflict (world_id, object_id) do update
      set state = excluded.state, level_id = excluded.level_id, pos_x = excluded.pos_x,
        pos_y = excluded.pos_y, rotation = excluded.rotation, host_key = excluded.host_key,
        revision = excluded.revision, updated_by = excluded.updated_by;
  end loop;

  -- Rooms that already hold more than this can still be rearranged and cleared.
  if v_inserted and (
    select pg_catalog.count(*) from public.world_placements p where p.world_id = p_world_id
  ) > c_max_furniture then
    raise exception 'LAYOUT_LIMIT_REACHED' using errcode = 'P0001';
  end if;
  perform public.assert_world_layout_hosts(p_world_id, v_space_id, v_layout_id);

  update public.world_layouts l
  set revision = v_revision, base_version = p_base_version, updated_at = pg_catalog.now()
  where l.world_id = p_world_id;

  insert into public.world_layout_commits (world_id, mutation_id, space_id, revision, actor_id, ops)
  values (p_world_id, p_mutation_id, v_space_id, v_revision, v_uid, p_ops);
  delete from public.world_layout_commits c
  where c.world_id = p_world_id
    and c.revision <= (
      select k.revision from public.world_layout_commits k
      where k.world_id = p_world_id
      order by k.revision desc
      offset c_keep_commits limit 1
    );

  perform pg_catalog.set_config('little_planet.layout_writer', '', true);
  return public.world_layout_snapshot(p_world_id)
    || pg_catalog.jsonb_build_object('committed_revision', v_revision);
end;
$$;

-- Deletes an object of the default map forever, for the whole space and in all
-- of its worlds. What stands on it goes to storage: neither objects of the map
-- nor furniture are ever lost along with their host.
--
-- p_expected_object_revision and p_expected_child_keys are what the player was
-- shown before confirming. If either has changed, the player is asked again.
create or replace function public.delete_layout_object_permanently(
  p_world_id uuid,
  p_object_id text,
  p_expected_object_revision bigint,
  p_expected_child_keys text[],
  p_mutation_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_uid constant uuid := (select auth.uid());
  v_space_id uuid;
  v_layout_id text;
  v_deletable boolean;
  v_world_id uuid;
  v_revision bigint;
  v_result_revision bigint;
  v_child_objects text[];
  v_child_furniture uuid[];
  v_child_keys text[];
begin
  select l.space_id, l.layout_id into v_space_id, v_layout_id
  from public.lock_world_layout(p_world_id) l;
  if p_object_id is null or p_expected_object_revision is null
    or p_expected_child_keys is null or p_mutation_id is null
  then
    raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
  end if;
  perform 1
  from public.world_layouts l
  where l.space_id = v_space_id and l.layout_id = v_layout_id
  order by l.world_id
  for update;

  select o.deletable into v_deletable
  from public.layout_objects o
  where o.layout_id = v_layout_id and o.object_id = p_object_id;
  if not found then
    raise exception 'LAYOUT_OBJECT_UNKNOWN' using errcode = 'P0001';
  end if;

  -- The partner was faster, or this is a retry. Either way it is gone.
  if p_object_id in (
    select g.object_id
    from public.deleted_layout_objects(v_space_id, v_layout_id) as g (object_id)
  ) then
    return public.world_layout_snapshot(p_world_id)
      || pg_catalog.jsonb_build_object('committed_revision', (
        select c.revision from public.world_layout_commits c
        where c.world_id = p_world_id and c.mutation_id = p_mutation_id and c.actor_id = v_uid
      ));
  end if;

  if not v_deletable then
    raise exception 'LAYOUT_OBJECT_LOCKED' using errcode = 'P0001';
  end if;
  if exists (
    select 1
    from public.world_layout_commits c
    where c.space_id = v_space_id and c.mutation_id = p_mutation_id
  ) then
    raise exception 'LAYOUT_MUTATION_REUSED' using errcode = 'P0001';
  end if;
  if p_expected_object_revision <> coalesce((
    select o.revision from public.world_object_overrides o
    where o.world_id = p_world_id and o.object_id = p_object_id
  ), 0) then
    raise exception 'LAYOUT_CONFLICT' using errcode = 'P0001';
  end if;

  for v_world_id in
    select l.world_id
    from public.world_layouts l
    where l.space_id = v_space_id and l.layout_id = v_layout_id
    order by l.world_id
  loop
    select coalesce(pg_catalog.array_agg(c.object_id), '{}') into v_child_objects
    from public.layout_objects c
    left join public.world_object_overrides o
      on o.world_id = v_world_id and o.object_id = c.object_id
    where c.layout_id = v_layout_id
      and case coalesce(o.state, 'default')
        when 'placed' then o.host_key = 'a:' || p_object_id
        when 'default' then c.default_host_id = p_object_id
        else false
      end
      and c.object_id not in (
        select g.object_id
        from public.deleted_layout_objects(v_space_id, v_layout_id) as g (object_id)
      );

    begin
      perform 1
      from public.world_placements p
      where p.world_id = v_world_id and p.host_key = 'a:' || p_object_id
      order by p.id
      for update nowait;
    exception when lock_not_available then
      raise exception 'LAYOUT_REVISION_CHANGED' using errcode = 'P0001';
    end;
    select coalesce(pg_catalog.array_agg(p.id), '{}') into v_child_furniture
    from public.world_placements p
    where p.world_id = v_world_id and p.host_key = 'a:' || p_object_id;

    if v_world_id = p_world_id then
      select coalesce(pg_catalog.array_agg(k.key order by k.key), '{}') into v_child_keys
      from (
        select 'a:' || o.id as key from pg_catalog.unnest(v_child_objects) as o (id)
        union all
        select 'u:' || f.id::text from pg_catalog.unnest(v_child_furniture) as f (id)
      ) k;
      if v_child_keys <> coalesce((
        select pg_catalog.array_agg(distinct e.key order by e.key)
        from pg_catalog.unnest(p_expected_child_keys) as e (key)
      ), '{}') then
        raise exception 'LAYOUT_CONFLICT' using errcode = 'P0001';
      end if;
    end if;

    update public.world_layouts l
    set revision = l.revision + 1, updated_at = pg_catalog.now()
    where l.world_id = v_world_id
    returning l.revision into v_revision;
    if v_world_id = p_world_id then
      v_result_revision := v_revision;
    end if;

    insert into public.world_object_overrides as o
      (world_id, space_id, layout_id, object_id, state, revision, updated_by)
    select v_world_id, v_space_id, v_layout_id, c.id, 'stored', v_revision, v_uid
    from pg_catalog.unnest(v_child_objects) as c (id)
    on conflict (world_id, object_id) do update
      set state = 'stored', level_id = null, pos_x = null, pos_y = null, rotation = null,
        host_key = null, revision = excluded.revision, updated_by = excluded.updated_by;

    perform pg_catalog.set_config('little_planet.layout_writer', v_world_id::text, true);
    update public.world_placements p
    set stored = true, host_key = null, host_x = null, host_y = null, layout_revision = v_revision
    where p.id = any (v_child_furniture);
    perform pg_catalog.set_config('little_planet.layout_writer', '', true);

    delete from public.world_object_overrides o
    where o.world_id = v_world_id and o.object_id = p_object_id;

    insert into public.world_layout_commits
      (world_id, mutation_id, space_id, revision, actor_id, ops)
    values (v_world_id, p_mutation_id, v_space_id, v_revision, v_uid,
      pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('op', 'object.delete', 'object_id', p_object_id)));
  end loop;

  insert into public.space_layout_tombstones (space_id, layout_id, object_id, deleted_by)
  values (v_space_id, v_layout_id, p_object_id, v_uid);

  return public.world_layout_snapshot(p_world_id)
    || pg_catalog.jsonb_build_object('committed_revision', v_result_revision);
end;
$$;

-- ----------------------------------------------------------------------------
-- 7. Row-level security and grants
-- ----------------------------------------------------------------------------

alter table public.layout_definitions enable row level security;
alter table public.layout_objects enable row level security;
alter table public.world_layouts enable row level security;
alter table public.world_object_overrides enable row level security;
alter table public.space_layout_tombstones enable row level security;
alter table public.world_layout_commits enable row level security;

revoke all on public.layout_definitions, public.layout_objects, public.world_layouts,
  public.world_object_overrides, public.space_layout_tombstones, public.world_layout_commits
  from public, anon, authenticated;
grant all on public.layout_definitions, public.layout_objects, public.world_layouts,
  public.world_object_overrides, public.space_layout_tombstones, public.world_layout_commits
  to service_role;

-- The registry and the commit log are for the functions above only. The header
-- has to be readable for Realtime to deliver it.
grant select on public.world_layouts, public.world_object_overrides,
  public.space_layout_tombstones to authenticated;

drop policy if exists world_layouts_identified_user on public.world_layouts;
create policy world_layouts_identified_user
  on public.world_layouts
  as restrictive
  for all
  to authenticated
  using (
    (select auth.uid()) is not null
    and coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') <> 'true'
  );
drop policy if exists world_layouts_select on public.world_layouts;
create policy world_layouts_select
  on public.world_layouts
  for select
  to authenticated
  using ((select auth.uid()) is not null and public.is_space_member(space_id));

drop policy if exists world_object_overrides_identified_user on public.world_object_overrides;
create policy world_object_overrides_identified_user
  on public.world_object_overrides
  as restrictive
  for all
  to authenticated
  using (
    (select auth.uid()) is not null
    and coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') <> 'true'
  );
drop policy if exists world_object_overrides_select on public.world_object_overrides;
create policy world_object_overrides_select
  on public.world_object_overrides
  for select
  to authenticated
  using ((select auth.uid()) is not null and public.is_space_member(space_id));

drop policy if exists space_layout_tombstones_identified_user on public.space_layout_tombstones;
create policy space_layout_tombstones_identified_user
  on public.space_layout_tombstones
  as restrictive
  for all
  to authenticated
  using (
    (select auth.uid()) is not null
    and coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') <> 'true'
  );
drop policy if exists space_layout_tombstones_select on public.space_layout_tombstones;
create policy space_layout_tombstones_select
  on public.space_layout_tombstones
  for select
  to authenticated
  using ((select auth.uid()) is not null and public.is_space_member(space_id));

-- Furniture itself now asks for a verified account as well.
drop policy if exists world_placements_identified_user on public.world_placements;
create policy world_placements_identified_user
  on public.world_placements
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

revoke all on function
  public.layout_id_for_world(uuid),
  public.lock_space_layout(uuid, text, boolean),
  public.deleted_layout_objects(uuid, text),
  public.bump_world_layout(uuid),
  public.world_layout_snapshot(uuid),
  public.authorize_world_layout(uuid),
  public.lock_world_layout(uuid),
  public.assert_world_layout_hosts(uuid, uuid, text),
  public.layout_op_number(jsonb, text, numeric, numeric, integer),
  public.layout_op_text(jsonb, text, text, boolean),
  public.protect_layout_tombstone(),
  public.reject_deleted_layout_object(),
  public.reject_reserved_catalog_item(),
  public.track_direct_world_placement(),
  public.get_world_layout(uuid, uuid),
  public.apply_world_layout_ops(uuid, bigint, uuid, integer, jsonb)
  from public, anon, authenticated;

-- Not even the service role: nothing deletes forever until the migration that
-- ships the confirmation dialog grants this.
revoke all on function
  public.delete_layout_object_permanently(uuid, text, bigint, text[], uuid)
  from public, anon, authenticated, service_role;

grant execute on function
  public.get_world_layout(uuid, uuid),
  public.apply_world_layout_ops(uuid, bigint, uuid, integer, jsonb)
  to authenticated;

-- ----------------------------------------------------------------------------
-- 8. A header for every layout that exists, and Realtime
-- ----------------------------------------------------------------------------

insert into public.world_layouts (world_id, space_id, layout_id, base_version)
select w.id, w.space_id, d.layout_id, d.base_version
from public.worlds w
join public.layout_definitions d on d.layout_id = public.layout_id_for_world(w.id)
on conflict (world_id) do nothing;

alter table public.world_layouts replica identity full;

do $migration$
begin
  if exists (
    select 1 from pg_catalog.pg_publication where pubname = 'supabase_realtime'
  ) and not exists (
    select 1
    from pg_catalog.pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'world_layouts'
  ) then
    execute 'alter publication supabase_realtime add table public.world_layouts';
  end if;
end;
$migration$;

commit;
