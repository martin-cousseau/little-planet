-- ============================================================================
-- 022_tile_world_starter_hub.sql
-- LIT-170: Describe the starter hub as the production tile world
-- (`sunlit-conservatory-coffee-loft`, 44 x 36 multi-level modular grid) for
-- both existing legacy starter-hub rows and newly bootstrapped spaces.
--
--   * Wrapped in a single DO block with no explicit BEGIN/COMMIT so it runs
--     atomically both standalone (Supabase SQL Editor / plain psql) and inside
--     an outer runner transaction (Supabase MCP apply_migration /
--     psql --single-transaction) without prematurely committing the runner.
--   * Keeps every existing world id and preserves customized slugs (including
--     renamed default starter hubs carrying the legacy shell asset), while
--     using `university-coffee-atrium` as the default slug for new spaces.
--   * Replaces stale `shell_hybrid`, `university_coffee_atrium_v1`, 24 x 20,
--     default spawn (10, 10, 0), default title, and empty floor/wall metadata
--     without clobbering customized fields, custom shell assets (including
--     those retaining hub metadata), unrelated worlds, world_placements, pets,
--     or migration 020 layout data.
--   * Does not alter table-wide defaults on public.worlds, avoiding ACCESS
--     EXCLUSIVE blocking and keeping unrelated small-grid inserts intact.
--   * Installs a narrow BEFORE INSERT trigger (`CREATE OR REPLACE TRIGGER`,
--     taking SHARE ROW EXCLUSIVE before backfilling) so any in-flight legacy
--     001 ensure_player_bootstrap call either commits before the backfill or
--     has its legacy insert upgraded transparently to the tile world without
--     deadlocking against ensure_player_bootstrap or migration 020 RPCs.
--   * Safe to run more than once (idempotent: rerunning updates zero rows) and
--     verifies every converted world ID against expected post-migration values
--     using null-safe checks before completing.
-- ============================================================================

do $migration$
declare
  v_spec record;
  v_spec_count integer;
  v_expected jsonb := '[]'::jsonb;
  v_expected_count integer := 0;
  v_updated_count integer := 0;
  v_matched_count integer := 0;
  v_mismatch_count integer := 0;
  v_invariant_fail_count integer := 0;
  v_stale_count integer := 0;
  v_boot_proc record;
  v_spec_proc record;
  v_guard_proc record;
  v_guard_trg record;
begin
  -- --------------------------------------------------------------------------
  -- 1. Single authored tile-world specification for the starter hub
  --    Matches src/data/sunlitHubLevel.json, src/engine/atriumWorld.ts,
  --    and public.layout_definitions (sunlit-conservatory-coffee-loft).
  -- --------------------------------------------------------------------------

  create or replace function public.starter_hub_world_spec()
  returns table (
    slug text,
    title text,
    render_mode text,
    shell_asset_id text,
    grid_width integer,
    grid_height integer,
    ambient_preset text,
    spawn_x numeric(5,2),
    spawn_y numeric(5,2),
    spawn_z numeric(4,2),
    floor_heightmap jsonb,
    wall_config jsonb
  )
  language sql
  immutable
  security invoker
  set search_path = ''
  as $spec$
    select
      'university-coffee-atrium'::text,
      'Sunlit Conservatory'::text,
      'modular_grid'::text,
      null::text,
      44,
      36,
      'cozy_day'::text,
      20.50::numeric(5,2),
      22.50::numeric(5,2),
      0.00::numeric(4,2),
      $floor_heightmap${
        "format": "modular_levels_v1",
        "hub_id": "sunlit-conservatory-coffee-loft",
        "level_version": 1,
        "multi_level": true,
        "levels": [
          {
            "id": "terrace",
            "name": "Garden terrace",
            "elevation_m": -0.15,
            "elevation_steps": -0.367,
            "floor_render_layer": "base"
          },
          {
            "id": "ground",
            "name": "Honey-oak atrium",
            "elevation_m": 0,
            "elevation_steps": 0,
            "floor_render_layer": "base"
          },
          {
            "id": "lounge",
            "name": "Reading lounge",
            "elevation_m": 0.28,
            "elevation_steps": 0.686,
            "floor_render_layer": "base"
          },
          {
            "id": "mezzanine",
            "name": "Study loft",
            "elevation_m": 2,
            "elevation_steps": 4.899,
            "floor_render_layer": "mezzanine"
          }
        ],
        "stairs": [
          {
            "id": "stairs_terrace_ground",
            "from_level": "terrace",
            "to_level": "ground",
            "axis": "y"
          },
          {
            "id": "stairs_ground_lounge",
            "from_level": "ground",
            "to_level": "lounge",
            "axis": "x"
          },
          {
            "id": "stairs_ground_mezzanine",
            "from_level": "ground",
            "to_level": "mezzanine",
            "axis": "y"
          }
        ]
      }$floor_heightmap$::jsonb,
      $wall_config${
        "format": "modular_tile_world_v1",
        "hub_id": "sunlit-conservatory-coffee-loft",
        "level_version": 1,
        "tile_width": 64,
        "tile_height": 32,
        "backdrop_color": "#56705a"
      }$wall_config$::jsonb;
  $spec$;

  revoke all on function public.starter_hub_world_spec()
    from public, anon, authenticated;

  -- Validate the spec before computing expected conversions or modifying rows.
  select pg_catalog.count(*) into v_spec_count
  from public.starter_hub_world_spec();

  if v_spec_count is distinct from 1 then
    raise exception '022_tile_world_starter_hub: starter_hub_world_spec() returned % rows', v_spec_count;
  end if;

  select * into v_spec from public.starter_hub_world_spec();

  if v_spec.slug is distinct from 'university-coffee-atrium'
    or v_spec.title is distinct from 'Sunlit Conservatory'
    or v_spec.render_mode is distinct from 'modular_grid'
    or v_spec.shell_asset_id is not null
    or v_spec.grid_width is distinct from 44
    or v_spec.grid_height is distinct from 36
    or v_spec.ambient_preset is distinct from 'cozy_day'
    or v_spec.spawn_x is distinct from 20.50::numeric(5,2)
    or v_spec.spawn_y is distinct from 22.50::numeric(5,2)
    or v_spec.spawn_z is distinct from 0.00::numeric(4,2)
    or (v_spec.floor_heightmap ->> 'format') is distinct from 'modular_levels_v1'
    or (v_spec.floor_heightmap ->> 'hub_id') is distinct from 'sunlit-conservatory-coffee-loft'
    or (v_spec.floor_heightmap -> 'level_version') is distinct from '1'::jsonb
    or (v_spec.floor_heightmap -> 'multi_level') is distinct from 'true'::jsonb
    or pg_catalog.jsonb_typeof(v_spec.floor_heightmap -> 'levels') is distinct from 'array'
    or (
      case when pg_catalog.jsonb_typeof(v_spec.floor_heightmap -> 'levels') = 'array'
        then pg_catalog.jsonb_array_length(v_spec.floor_heightmap -> 'levels')
      end
    ) is distinct from 4
    or pg_catalog.jsonb_typeof(v_spec.floor_heightmap -> 'stairs') is distinct from 'array'
    or (
      case when pg_catalog.jsonb_typeof(v_spec.floor_heightmap -> 'stairs') = 'array'
        then pg_catalog.jsonb_array_length(v_spec.floor_heightmap -> 'stairs')
      end
    ) is distinct from 3
    or (v_spec.wall_config ->> 'format') is distinct from 'modular_tile_world_v1'
    or (v_spec.wall_config ->> 'hub_id') is distinct from 'sunlit-conservatory-coffee-loft'
    or (v_spec.wall_config -> 'level_version') is distinct from '1'::jsonb
    or (v_spec.wall_config -> 'tile_width') is distinct from '64'::jsonb
    or (v_spec.wall_config -> 'tile_height') is distinct from '32'::jsonb
    or (v_spec.wall_config ->> 'backdrop_color') is distinct from '#56705a'
  then
    raise exception '022_tile_world_starter_hub: starter_hub_world_spec() does not match production tile world';
  end if;

  if not exists (
    select 1
    from public.layout_definitions d
    where d.for_default_world is true
      and d.layout_id is not distinct from (v_spec.floor_heightmap ->> 'hub_id')
      and d.layout_id is not distinct from (v_spec.wall_config ->> 'hub_id')
  ) then
    raise exception '022_tile_world_starter_hub: starter hub spec does not match public.layout_definitions';
  end if;

  -- --------------------------------------------------------------------------
  -- 2. In-flight legacy bootstrap insert guard
  --    Installed via CREATE OR REPLACE TRIGGER (SHARE ROW EXCLUSIVE on
  --    public.worlds) BEFORE reading/updating public.worlds:
  --      * Waits for any in-flight writer already holding ROW EXCLUSIVE on
  --        public.worlds to commit so its row is seen and migrated in Step 4.
  --      * Blocks new public.worlds writers only until this transaction
  --        commits; any in-flight old 001 ensure_player_bootstrap that runs
  --        its legacy INSERT afterward fires this trigger and lands on the
  --        production tile world automatically.
  --      * Does not block reads (ACCESS SHARE) or migration 020 layout
  --        FOR KEY SHARE (ROW SHARE) locks, and acquires no conflicting locks
  --        on any other table, preventing deadlocks.
  -- --------------------------------------------------------------------------

  create or replace function public.upgrade_legacy_starter_hub_insert()
  returns trigger
  language plpgsql
  volatile
  security definer
  set search_path = ''
  as $guard$
  declare
    v_spec record;
  begin
    select * into v_spec from public.starter_hub_world_spec();
    new.title := v_spec.title;
    new.render_mode := v_spec.render_mode;
    new.shell_asset_id := v_spec.shell_asset_id;
    new.grid_width := v_spec.grid_width;
    new.grid_height := v_spec.grid_height;
    new.ambient_preset := v_spec.ambient_preset;
    new.spawn_x := v_spec.spawn_x;
    new.spawn_y := v_spec.spawn_y;
    new.spawn_z := v_spec.spawn_z;
    new.floor_heightmap := v_spec.floor_heightmap;
    new.wall_config := v_spec.wall_config;
    return new;
  end;
  $guard$;

  revoke all on function public.upgrade_legacy_starter_hub_insert()
    from public, anon, authenticated;

  create or replace trigger worlds_upgrade_legacy_starter_hub_trg
    before insert on public.worlds
    for each row
    when (
      new.is_default
      and new.slug = 'university-coffee-atrium'
      and new.title = 'University Coffee Atrium'
      and new.render_mode = 'shell_hybrid'
      and new.shell_asset_id = 'university_coffee_atrium_v1'
      and new.grid_width = 24
      and new.grid_height = 20
      and new.ambient_preset = 'cozy_day'
      and new.spawn_x = 10
      and new.spawn_y = 10
      and new.spawn_z = 0
      and new.floor_heightmap = '{}'::jsonb
      and new.wall_config = '{}'::jsonb
    )
    execute function public.upgrade_legacy_starter_hub_insert();

  -- --------------------------------------------------------------------------
  -- 3. Update public.ensure_player_bootstrap to seed the tile-world starter hub
  --    Preserves every bootstrap invariant, lock, return shape, and permission.
  -- --------------------------------------------------------------------------

  create or replace function public.ensure_player_bootstrap(
    p_display_name text default null,
    p_invite_code text default null
  )
  returns jsonb
  language plpgsql
  volatile
  security definer
  set search_path = ''
  as $bootstrap$
  declare
    v_user uuid := (select auth.uid());
    v_code text := nullif(pg_catalog.upper(pg_catalog.btrim(p_invite_code)), '');
    v_added uuid;
    v_space uuid;
    v_world uuid;
  begin
    if v_user is null or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
      raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
    end if;

    -- Two tabs signing in at once must not create two spaces.
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_user::text, 0));

    insert into public.profiles (id, display_name)
    values (v_user, coalesce(nullif(pg_catalog.left(pg_catalog.btrim(p_display_name), 40), ''), 'Player'))
    on conflict (id) do nothing
    returning id into v_added;

    if v_added is not null then
      -- Mirrors the default balance so that the ledger always sums to coins.
      insert into public.coin_ledger (user_id, delta, reason, idempotency_key)
      select p.id, p.coins, 'starter_grant', 'starter_grant'
      from public.profiles p where p.id = v_user and p.coins > 0
      on conflict (user_id, idempotency_key) do nothing;
    end if;

    if v_code is not null then
      select s.id into v_space from public.spaces s where s.invite_code = v_code;
      if v_space is null then
        raise exception 'INVALID_INVITE_CODE' using errcode = 'P0001';
      end if;
      insert into public.space_members (space_id, user_id, role)
      values (v_space, v_user, 'member')
      on conflict (space_id, user_id) do nothing;
    else
      -- Stay in the active space, or fall back to the oldest membership.
      select m.space_id into v_space
      from public.space_members m
      left join public.wardrobe_state w on w.user_id = m.user_id and w.space_id = m.space_id
      where m.user_id = v_user
      order by (w.user_id is not null) desc, m.joined_at, m.space_id
      limit 1;

      if v_space is null then
        insert into public.spaces (invite_code)
        values (pg_catalog.upper(pg_catalog.left(pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 12)))
        returning id into v_space;
        insert into public.space_members (space_id, user_id, role)
        values (v_space, v_user, 'owner');
      end if;
    end if;

    insert into public.wardrobe_state (user_id, space_id, equipped, unlocked_items)
    values (
      v_user, v_space,
      '{"body": "body_studio64_neutral", "outfit": "outfit_atrium_knit"}'::jsonb,
      array['outfit_atrium_knit', 'outfit_campus_cardigan']
    )
    on conflict (user_id) do update set space_id = excluded.space_id
      where public.wardrobe_state.space_id is distinct from excluded.space_id;

    -- Serializes seeding when both players open the same space at once.
    perform 1 from public.spaces s where s.id = v_space for update;

    select w.id into v_world from public.worlds w
    where w.space_id = v_space and (w.is_default or w.slug = 'university-coffee-atrium')
    order by w.is_default desc
    limit 1;

    if v_world is null then
      insert into public.worlds (
        space_id, slug, title, render_mode, shell_asset_id,
        grid_width, grid_height, ambient_preset,
        spawn_x, spawn_y, spawn_z,
        floor_heightmap, wall_config, is_default
      )
      select
        v_space, spec.slug, spec.title, spec.render_mode, spec.shell_asset_id,
        spec.grid_width, spec.grid_height, spec.ambient_preset,
        spec.spawn_x, spec.spawn_y, spec.spawn_z,
        spec.floor_heightmap, spec.wall_config, true
      from public.starter_hub_world_spec() as spec
      returning id into v_world;
    end if;

    -- Item and station IDs match tools/art-pipeline/manifest.json. The mezzanine
    -- floor is at elevation 2.0, and stacked props add the surface height.
    if not exists (select 1 from public.world_placements p where p.world_id = v_world)
      and exists (
        select 1 from public.worlds w
        where w.id = v_world and w.slug = 'university-coffee-atrium'
      )
    then
      insert into public.world_placements
        (world_id, space_id, catalog_item_id, tile_x, tile_y, elevation, station_module, placed_by)
      select v_world, v_space, seed.item, seed.x, seed.y, seed.z, seed.station, v_user
      from (values
        ('espresso_counter_oak',     4, 14, 0.0, 'daily_checkin'),
        ('espresso_machine_mint',    5, 14, 1.1, 'daily_checkin'),
        ('pastry_display_case',      7, 14, 0.0, 'shopping_list'),
        ('bar_stool_oak',            4, 15, 0.0, null),
        ('bar_stool_oak',            6, 15, 0.0, null),
        ('study_table_oval',        15,  3, 2.0, 'goals_quests'),
        ('brass_desk_lamp',         15,  3, 2.9, null),
        ('ceramic_coffee_mug',      17,  4, 2.9, null),
        ('wall_corkboard',          15,  1, 2.0, 'sticky_notes'),
        ('slatted_booth_sofa',      19, 12, 0.0, 'private_journal'),
        ('leather_diary_table',     21, 12, 0.0, 'cycle_tracker'),
        ('pet_cushion_bed',         12,  9, 0.0, 'pet_care'),
        ('curved_bookshelf_oak',    11, 17, 0.0, 'trips_memories'),
        ('vintage_travel_suitcase', 14, 17, 0.0, 'trips_memories'),
        ('gym_locker_mat',           2,  9, 0.0, 'gym_tracker'),
        ('arched_brass_mirror',      3,  2, 2.0, 'wardrobe')
      ) as seed(item, x, y, z, station);
    end if;

    return pg_catalog.jsonb_build_object('user_id', v_user, 'space_id', v_space, 'world_id', v_world);
  end;
  $bootstrap$;

  revoke all on function public.ensure_player_bootstrap(text, text)
    from public, anon, authenticated;
  grant execute on function public.ensure_player_bootstrap(text, text)
    to authenticated;

  -- --------------------------------------------------------------------------
  -- 4. Snapshot eligible legacy starter-hub rows and expected post-migration
  --    values BEFORE updating, then migrate in place.
  --    Candidate set includes:
  --      * Default worlds (even with a renamed slug) and original starter-slug
  --        worlds carrying the retired legacy asset `university_coffee_atrium_v1`.
  --      * Original starter-slug worlds left in `shell_hybrid` with no custom
  --        shell asset (`shell_asset_id is null`).
  --      * Original starter-slug worlds matching the untouched 001 table-default
  --        starter row (`modular_grid`, null shell, legacy title/24x20/spawn/empty jsonb).
  --    Custom shell assets, renamed non-legacy defaults, and unrelated worlds
  --    are excluded consistently. Slugs and customized fields are preserved.
  -- --------------------------------------------------------------------------

  select
    pg_catalog.count(*),
    coalesce(
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'id', w.id,
          'slug', w.slug,
          'title', case
            when w.title = 'University Coffee Atrium' then v_spec.title
            else w.title
          end,
          'render_mode', case
            when w.render_mode = 'shell_hybrid' then v_spec.render_mode
            else w.render_mode
          end,
          'shell_asset_id', case
            when w.shell_asset_id = 'university_coffee_atrium_v1' then v_spec.shell_asset_id
            else w.shell_asset_id
          end,
          'grid_width', case
            when w.grid_width = 24 and w.grid_height = 20 then v_spec.grid_width
            else w.grid_width
          end,
          'grid_height', case
            when w.grid_width = 24 and w.grid_height = 20 then v_spec.grid_height
            else w.grid_height
          end,
          'ambient_preset', w.ambient_preset,
          'spawn_x', case
            when (
              (w.grid_width = 24 and w.grid_height = 20)
              or (w.grid_width = v_spec.grid_width and w.grid_height = v_spec.grid_height)
            )
              and w.spawn_x = 10 and w.spawn_y = 10 and w.spawn_z = 0
            then v_spec.spawn_x
            else w.spawn_x
          end,
          'spawn_y', case
            when (
              (w.grid_width = 24 and w.grid_height = 20)
              or (w.grid_width = v_spec.grid_width and w.grid_height = v_spec.grid_height)
            )
              and w.spawn_x = 10 and w.spawn_y = 10 and w.spawn_z = 0
            then v_spec.spawn_y
            else w.spawn_y
          end,
          'spawn_z', case
            when (
              (w.grid_width = 24 and w.grid_height = 20)
              or (w.grid_width = v_spec.grid_width and w.grid_height = v_spec.grid_height)
            )
              and w.spawn_x = 10 and w.spawn_y = 10 and w.spawn_z = 0
            then v_spec.spawn_z
            else w.spawn_z
          end,
          'floor_heightmap', case
            when w.floor_heightmap = '{}'::jsonb then v_spec.floor_heightmap
            else w.floor_heightmap
          end,
          'wall_config', case
            when w.wall_config = '{}'::jsonb then v_spec.wall_config
            else w.wall_config
          end,
          'is_default', w.is_default,
          'sort_order', w.sort_order
        )
        order by w.id
      ),
      '[]'::jsonb
    )
  into v_expected_count, v_expected
  from public.worlds w
  where (
    (w.is_default or w.slug = v_spec.slug)
    and w.shell_asset_id = 'university_coffee_atrium_v1'
  )
  or (
    w.slug = v_spec.slug
    and w.render_mode = 'shell_hybrid'
    and w.shell_asset_id is null
  )
  or (
    w.slug = v_spec.slug
    and w.render_mode = 'modular_grid'
    and w.shell_asset_id is null
    and w.title = 'University Coffee Atrium'
    and w.grid_width = 24
    and w.grid_height = 20
    and w.spawn_x = 10
    and w.spawn_y = 10
    and w.spawn_z = 0
    and w.floor_heightmap = '{}'::jsonb
    and w.wall_config = '{}'::jsonb
  );

  update public.worlds as w
  set
    title = case
      when w.title = 'University Coffee Atrium' then spec.title
      else w.title
    end,
    render_mode = case
      when w.render_mode = 'shell_hybrid' then spec.render_mode
      else w.render_mode
    end,
    shell_asset_id = case
      when w.shell_asset_id = 'university_coffee_atrium_v1' then spec.shell_asset_id
      else w.shell_asset_id
    end,
    grid_width = case
      when w.grid_width = 24 and w.grid_height = 20 then spec.grid_width
      else w.grid_width
    end,
    grid_height = case
      when w.grid_width = 24 and w.grid_height = 20 then spec.grid_height
      else w.grid_height
    end,
    spawn_x = case
      when (
        (w.grid_width = 24 and w.grid_height = 20)
        or (w.grid_width = spec.grid_width and w.grid_height = spec.grid_height)
      )
        and w.spawn_x = 10 and w.spawn_y = 10 and w.spawn_z = 0
      then spec.spawn_x
      else w.spawn_x
    end,
    spawn_y = case
      when (
        (w.grid_width = 24 and w.grid_height = 20)
        or (w.grid_width = spec.grid_width and w.grid_height = spec.grid_height)
      )
        and w.spawn_x = 10 and w.spawn_y = 10 and w.spawn_z = 0
      then spec.spawn_y
      else w.spawn_y
    end,
    spawn_z = case
      when (
        (w.grid_width = 24 and w.grid_height = 20)
        or (w.grid_width = spec.grid_width and w.grid_height = spec.grid_height)
      )
        and w.spawn_x = 10 and w.spawn_y = 10 and w.spawn_z = 0
      then spec.spawn_z
      else w.spawn_z
    end,
    floor_heightmap = case
      when w.floor_heightmap = '{}'::jsonb then spec.floor_heightmap
      else w.floor_heightmap
    end,
    wall_config = case
      when w.wall_config = '{}'::jsonb then spec.wall_config
      else w.wall_config
    end
  from public.starter_hub_world_spec() as spec
  where (
    (w.is_default or w.slug = spec.slug)
    and w.shell_asset_id = 'university_coffee_atrium_v1'
  )
  or (
    w.slug = spec.slug
    and w.render_mode = 'shell_hybrid'
    and w.shell_asset_id is null
  )
  or (
    w.slug = spec.slug
    and w.render_mode = 'modular_grid'
    and w.shell_asset_id is null
    and w.title = 'University Coffee Atrium'
    and w.grid_width = 24
    and w.grid_height = 20
    and w.spawn_x = 10
    and w.spawn_y = 10
    and w.spawn_z = 0
    and w.floor_heightmap = '{}'::jsonb
    and w.wall_config = '{}'::jsonb
  );

  get diagnostics v_updated_count = row_count;

  -- --------------------------------------------------------------------------
  -- 5. In-transaction verification: abort and roll back if anything drifted
  -- --------------------------------------------------------------------------

  if v_updated_count is distinct from v_expected_count then
    raise exception '022_tile_world_starter_hub: updated % row(s), expected %', v_updated_count, v_expected_count;
  end if;

  with expected as (
    select *
    from pg_catalog.jsonb_to_recordset(v_expected) as e (
      id uuid,
      slug text,
      title text,
      render_mode text,
      shell_asset_id text,
      grid_width integer,
      grid_height integer,
      ambient_preset text,
      spawn_x numeric(5,2),
      spawn_y numeric(5,2),
      spawn_z numeric(4,2),
      floor_heightmap jsonb,
      wall_config jsonb,
      is_default boolean,
      sort_order integer
    )
  )
  select
    pg_catalog.count(w.id),
    pg_catalog.count(*) filter (
      where w.id is null
        or w.slug is distinct from e.slug
        or w.title is distinct from e.title
        or w.render_mode is distinct from e.render_mode
        or w.shell_asset_id is distinct from e.shell_asset_id
        or w.grid_width is distinct from e.grid_width
        or w.grid_height is distinct from e.grid_height
        or w.ambient_preset is distinct from e.ambient_preset
        or w.spawn_x is distinct from e.spawn_x
        or w.spawn_y is distinct from e.spawn_y
        or w.spawn_z is distinct from e.spawn_z
        or w.floor_heightmap is distinct from e.floor_heightmap
        or w.wall_config is distinct from e.wall_config
        or w.is_default is distinct from e.is_default
        or w.sort_order is distinct from e.sort_order
    ),
    pg_catalog.count(*) filter (
      where w.id is null
        or w.render_mode is distinct from v_spec.render_mode
        or w.shell_asset_id is not null
        or w.title is not distinct from 'University Coffee Atrium'
        or (w.grid_width = 24 and w.grid_height = 20)
        or (
          w.grid_width = v_spec.grid_width
          and w.grid_height = v_spec.grid_height
          and w.spawn_x = 10
          and w.spawn_y = 10
          and w.spawn_z = 0
        )
        or w.floor_heightmap = '{}'::jsonb
        or w.wall_config = '{}'::jsonb
    )
  into v_matched_count, v_mismatch_count, v_invariant_fail_count
  from expected e
  left join public.worlds w on w.id = e.id;

  if v_matched_count is distinct from v_expected_count
    or v_mismatch_count is distinct from 0
    or v_invariant_fail_count is distinct from 0
  then
    raise exception '022_tile_world_starter_hub: converted world verification failed (expected %, matched %, mismatches %, invariant failures %)',
      v_expected_count, v_matched_count, v_mismatch_count, v_invariant_fail_count;
  end if;

  select pg_catalog.count(*) into v_stale_count
  from public.worlds w
  where (
    (w.is_default or w.slug = v_spec.slug)
    and w.shell_asset_id = 'university_coffee_atrium_v1'
  )
  or (
    w.slug = v_spec.slug
    and w.render_mode = 'shell_hybrid'
    and w.shell_asset_id is null
  )
  or (
    w.slug = v_spec.slug
    and w.render_mode = 'modular_grid'
    and w.shell_asset_id is null
    and w.title = 'University Coffee Atrium'
    and w.grid_width = 24
    and w.grid_height = 20
    and w.spawn_x = 10
    and w.spawn_y = 10
    and w.spawn_z = 0
    and w.floor_heightmap = '{}'::jsonb
    and w.wall_config = '{}'::jsonb
  );

  if v_stale_count is distinct from 0 then
    raise exception '022_tile_world_starter_hub: % stale starter hub row(s) remain in public.worlds', v_stale_count;
  end if;

  select p.oid, p.prosecdef, p.proconfig, p.prosrc
  into v_boot_proc
  from pg_catalog.pg_proc p
  where p.oid = 'public.ensure_player_bootstrap(text, text)'::pg_catalog.regprocedure;

  if v_boot_proc.oid is null
    or v_boot_proc.prosecdef is distinct from true
    or (coalesce(v_boot_proc.proconfig, '{}'::text[]) @> array['search_path=""']) is distinct from true
    or (coalesce(v_boot_proc.prosrc, '') like '%starter_hub_world_spec%') is distinct from true
    or (coalesce(v_boot_proc.prosrc, '') ilike '%shell_hybrid%') is distinct from false
    or (coalesce(v_boot_proc.prosrc, '') ilike '%university_coffee_atrium_v1%') is distinct from false
  then
    raise exception '022_tile_world_starter_hub: ensure_player_bootstrap definition check failed';
  end if;

  if pg_catalog.has_function_privilege('authenticated', v_boot_proc.oid, 'EXECUTE') is distinct from true
    or pg_catalog.has_function_privilege('anon', v_boot_proc.oid, 'EXECUTE') is distinct from false
    or pg_catalog.has_function_privilege('public', v_boot_proc.oid, 'EXECUTE') is distinct from false
  then
    raise exception '022_tile_world_starter_hub: ensure_player_bootstrap privilege check failed';
  end if;

  select p.oid, p.provolatile, p.prosecdef, p.proconfig
  into v_spec_proc
  from pg_catalog.pg_proc p
  where p.oid = 'public.starter_hub_world_spec()'::pg_catalog.regprocedure;

  if v_spec_proc.oid is null
    or v_spec_proc.provolatile is distinct from 'i'
    or v_spec_proc.prosecdef is distinct from false
    or (coalesce(v_spec_proc.proconfig, '{}'::text[]) @> array['search_path=""']) is distinct from true
    or pg_catalog.has_function_privilege('authenticated', v_spec_proc.oid, 'EXECUTE') is distinct from false
    or pg_catalog.has_function_privilege('anon', v_spec_proc.oid, 'EXECUTE') is distinct from false
    or pg_catalog.has_function_privilege('public', v_spec_proc.oid, 'EXECUTE') is distinct from false
  then
    raise exception '022_tile_world_starter_hub: starter_hub_world_spec privilege/definition check failed';
  end if;

  select p.oid, p.prosecdef, p.proconfig, p.prosrc
  into v_guard_proc
  from pg_catalog.pg_proc p
  where p.oid = 'public.upgrade_legacy_starter_hub_insert()'::pg_catalog.regprocedure;

  if v_guard_proc.oid is null
    or v_guard_proc.prosecdef is distinct from true
    or (coalesce(v_guard_proc.proconfig, '{}'::text[]) @> array['search_path=""']) is distinct from true
    or (coalesce(v_guard_proc.prosrc, '') like '%starter_hub_world_spec%') is distinct from true
    or pg_catalog.has_function_privilege('authenticated', v_guard_proc.oid, 'EXECUTE') is distinct from false
    or pg_catalog.has_function_privilege('anon', v_guard_proc.oid, 'EXECUTE') is distinct from false
    or pg_catalog.has_function_privilege('public', v_guard_proc.oid, 'EXECUTE') is distinct from false
  then
    raise exception '022_tile_world_starter_hub: upgrade_legacy_starter_hub_insert privilege/definition check failed';
  end if;

  select t.oid, t.tgfoid, t.tgenabled, t.tgtype
  into v_guard_trg
  from pg_catalog.pg_trigger t
  where t.tgrelid = 'public.worlds'::pg_catalog.regclass
    and t.tgname = 'worlds_upgrade_legacy_starter_hub_trg'
    and not t.tgisinternal;

  -- tgtype bitmask: ROW (1) | BEFORE (2) | INSERT (4) = 7
  if v_guard_trg.oid is null
    or v_guard_trg.tgfoid is distinct from v_guard_proc.oid
    or v_guard_trg.tgenabled is distinct from 'O'
    or v_guard_trg.tgtype is distinct from 7
  then
    raise exception '022_tile_world_starter_hub: worlds_upgrade_legacy_starter_hub_trg check failed';
  end if;
end;
$migration$;
