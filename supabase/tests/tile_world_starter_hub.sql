-- ============================================================================
-- supabase/tests/tile_world_starter_hub.sql
-- Rollback-only PostgreSQL verification suite for LIT-170 (migration 022).
--
-- Usage:
--   psql "$TEST_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f supabase/tests/tile_world_starter_hub.sql
--
-- Runs strictly inside a transaction that rolls back at the end and generates
-- all fixture UUIDs dynamically via gen_random_uuid(). Exercises:
--   * Spec parity, privileges, auth/role guards, and preserved table defaults
--   * Upgrade of legacy starter hubs (including renamed default hubs, custom
--     fields, small grids, custom shells retaining hub metadata, unrelated
--     worlds, and edited migration 020 layouts + pets) via \ir of migration 022
--   * Post-022 member edits (including setting a custom shell while retaining
--     hub metadata) followed by an idempotent rerun of migration 022 verified
--     with both a row-update counter trigger and heap ctid checks
--   * Fresh post-022 bootstrap, repeated bootstrap (ctid + update counter),
--     partner invite joins, and the BEFORE INSERT legacy-insert guard
--
-- Needs a role that may SET ROLE authenticated / anon. Use a disposable database.
-- ============================================================================

begin;

create function pg_temp.verify(p_ok boolean, p_label text) returns void
language plpgsql as $$
begin
  if p_ok is not true then
    raise exception 'FAIL: %', p_label;
  end if;
end;
$$;

create function pg_temp.act(
  p_uid uuid, p_sql text, p_role text default 'authenticated', p_anonymous boolean default false,
  out error text, out result text
)
language plpgsql as $$
begin
  perform set_config('request.jwt.claims', case when p_uid is null then '' else
    jsonb_build_object('sub', p_uid, 'role', p_role, 'is_anonymous', p_anonymous)::text end, true);
  begin
    execute format('set local role %I', p_role);
    execute p_sql into result;
    reset role;
  exception when others then
    error := sqlerrm;
  end;
  perform set_config('request.jwt.claims', '', true);
end;
$$;

-- Rollback-only update counter on public.worlds so tests detect rewrites even
-- within a single transaction where now() / updated_at does not advance.
create function public._lit170_test_count_worlds_update() returns trigger
language plpgsql as $$
declare
  v_count integer := coalesce(nullif(current_setting('lit170_test.world_updates', true), ''), '0')::integer;
begin
  perform set_config('lit170_test.world_updates', (v_count + 1)::text, true);
  return new;
end;
$$;

create trigger _lit170_test_count_worlds_update_trg
  before update on public.worlds
  for each row
  execute function public._lit170_test_count_worlds_update();

create temp table pg_temp.test_ids (
  label text primary key,
  id uuid not null
) on commit drop;

-- Players committed layouts by themselves until migration 026. The rooms seeded below
-- are from before that, and the grant is rolled back along with them.
grant execute on function public.apply_world_layout_ops(uuid, bigint, uuid, integer, jsonb) to authenticated;

-- ----------------------------------------------------------------------------
-- 1. Seed pre-022 upgrade fixtures (legacy, renamed, customized, custom shells,
--    unrelated worlds, edited 020 layouts, tombstones, and pets)
-- ----------------------------------------------------------------------------

do $seed$
declare
  v_spec record;
  v_u_a1 uuid := gen_random_uuid();
  v_u_a2 uuid := gen_random_uuid();
  v_u_ren1 uuid := gen_random_uuid();
  v_u_ren2 uuid := gen_random_uuid();
  v_u_c uuid := gen_random_uuid();
  v_u_d uuid := gen_random_uuid();
  v_u_d_meta uuid := gen_random_uuid();
  v_u_e uuid := gen_random_uuid();
  v_u_e_def uuid := gen_random_uuid();
  v_u_f uuid := gen_random_uuid();
  v_u_g uuid := gen_random_uuid();
  v_u_h uuid := gen_random_uuid();

  v_space_a uuid := gen_random_uuid();
  v_world_a uuid := gen_random_uuid();
  v_space_ren1 uuid := gen_random_uuid();
  v_world_ren1 uuid := gen_random_uuid();
  v_space_ren2 uuid := gen_random_uuid();
  v_world_ren2 uuid := gen_random_uuid();
  v_space_c uuid := gen_random_uuid();
  v_world_c uuid := gen_random_uuid();
  v_space_d uuid := gen_random_uuid();
  v_world_d uuid := gen_random_uuid();
  v_space_d_meta uuid := gen_random_uuid();
  v_world_d_meta uuid := gen_random_uuid();
  v_space_e uuid := gen_random_uuid();
  v_world_e_starter uuid := gen_random_uuid();
  v_world_e_loft uuid := gen_random_uuid();
  v_space_e_def uuid := gen_random_uuid();
  v_world_e_def uuid := gen_random_uuid();
  v_space_f uuid := gen_random_uuid();
  v_world_f uuid := gen_random_uuid();
  v_space_g uuid := gen_random_uuid();
  v_world_g uuid := gen_random_uuid();
  v_space_h uuid := gen_random_uuid();
  v_world_h uuid := gen_random_uuid();

  v_table_a uuid := gen_random_uuid();
  v_table_ren1 uuid := gen_random_uuid();
  v_pet_a uuid := gen_random_uuid();
  r record;
begin
  select * into v_spec from public.starter_hub_world_spec();

  insert into auth.users (id) values
    (v_u_a1), (v_u_a2), (v_u_ren1), (v_u_ren2), (v_u_c), (v_u_d), (v_u_d_meta),
    (v_u_e), (v_u_e_def), (v_u_f), (v_u_g), (v_u_h);
  insert into public.profiles (id) values
    (v_u_a1), (v_u_a2), (v_u_ren1), (v_u_ren2), (v_u_c), (v_u_d), (v_u_d_meta),
    (v_u_e), (v_u_e_def), (v_u_f), (v_u_g), (v_u_h);
  insert into public.spaces (id) values
    (v_space_a), (v_space_ren1), (v_space_ren2), (v_space_c), (v_space_d),
    (v_space_d_meta), (v_space_e), (v_space_e_def), (v_space_f), (v_space_g), (v_space_h);
  insert into public.space_members (space_id, user_id, role) values
    (v_space_a, v_u_a1, 'owner'), (v_space_a, v_u_a2, 'member'),
    (v_space_ren1, v_u_ren1, 'owner'),
    (v_space_ren2, v_u_ren2, 'owner'),
    (v_space_c, v_u_c, 'owner'),
    (v_space_d, v_u_d, 'owner'),
    (v_space_d_meta, v_u_d_meta, 'owner'),
    (v_space_e, v_u_e, 'owner'),
    (v_space_e_def, v_u_e_def, 'owner'),
    (v_space_f, v_u_f, 'owner'),
    (v_space_g, v_u_g, 'owner'),
    (v_space_h, v_u_h, 'owner');

  -- Insert rows as modular_grid first, then UPDATE to exact pre-022 legacy state
  -- (bypassing the BEFORE INSERT guard intentionally to build pre-022 upgrade fixtures).
  insert into public.worlds (id, space_id, slug, title, is_default) values
    (v_world_a, v_space_a, 'university-coffee-atrium', 'University Coffee Atrium', true),
    (v_world_ren1, v_space_ren1, 'our-renamed-atrium', 'University Coffee Atrium', true),
    (v_world_ren2, v_space_ren2, 'cozy-corner', 'Cozy Corner', true),
    (v_world_c, v_space_c, 'university-coffee-atrium', 'Our Cozy Cafe', true),
    (v_world_e_starter, v_space_e, 'university-coffee-atrium', 'University Coffee Atrium', true),
    (v_world_g, v_space_g, 'university-coffee-atrium', 'University Coffee Atrium', true),
    (v_world_h, v_space_h, 'university-coffee-atrium', 'University Coffee Atrium', true);

  update public.worlds
  set render_mode = 'shell_hybrid',
      shell_asset_id = 'university_coffee_atrium_v1',
      grid_width = 24, grid_height = 20,
      spawn_x = 10, spawn_y = 10, spawn_z = 0,
      floor_heightmap = '{}'::jsonb, wall_config = '{}'::jsonb
  where id in (v_world_a, v_world_ren1, v_world_ren2, v_world_e_starter);

  -- Space C: partially customized legacy starter hub
  update public.worlds
  set render_mode = 'shell_hybrid',
      shell_asset_id = 'university_coffee_atrium_v1',
      ambient_preset = 'golden_hour',
      grid_width = 24, grid_height = 20,
      spawn_x = 14.25, spawn_y = 11.75, spawn_z = 0.00,
      floor_heightmap = '{"custom_floor": true}'::jsonb,
      wall_config = '{}'::jsonb
  where id = v_world_c;

  -- Space H: legacy starter hub with custom smaller 12x12 grid and default spawn (10,10,0)
  update public.worlds
  set render_mode = 'shell_hybrid',
      shell_asset_id = 'university_coffee_atrium_v1',
      grid_width = 12, grid_height = 12,
      spawn_x = 10, spawn_y = 10, spawn_z = 0,
      floor_heightmap = '{}'::jsonb, wall_config = '{}'::jsonb
  where id = v_world_h;

  -- Space D: custom shell asset on starter slug (must be untouched)
  insert into public.worlds (id, space_id, slug, title, render_mode, shell_asset_id, grid_width, grid_height, is_default)
  values (v_world_d, v_space_d, 'university-coffee-atrium', 'Custom Shell', 'shell_hybrid', 'custom_shell_v9', 30, 28, true);

  -- Space D_meta: custom shell asset with preexisting tile-world hub metadata (must be untouched & not fail verification)
  insert into public.worlds (id, space_id, slug, title, render_mode, shell_asset_id, grid_width, grid_height,
    floor_heightmap, wall_config, is_default)
  values (v_world_d_meta, v_space_d_meta, 'university-coffee-atrium', 'Custom Shell With Metadata', 'shell_hybrid',
    'custom_shell_meta_v1', 44, 36, v_spec.floor_heightmap, v_spec.wall_config, true);

  -- Space E secondary world: unrelated loft (must be untouched)
  insert into public.worlds (id, space_id, slug, title, render_mode, shell_asset_id, grid_width, grid_height, is_default)
  values (v_world_e_loft, v_space_e, 'our-loft', 'Our Loft', 'shell_hybrid', 'loft_shell_v1', 24, 20, false);

  -- Space E_def: unrelated custom default world without legacy asset (must be untouched)
  insert into public.worlds (id, space_id, slug, title, render_mode, shell_asset_id, grid_width, grid_height, is_default)
  values (v_world_e_def, v_space_e_def, 'custom-planet', 'Custom Planet', 'modular_grid', null, 24, 20, true);

  -- Space F: already-customized modular_grid starter hub (must be untouched)
  insert into public.worlds (id, space_id, slug, title, render_mode, shell_asset_id, grid_width, grid_height,
    spawn_x, spawn_y, spawn_z, floor_heightmap, wall_config, is_default)
  values (v_world_f, v_space_f, 'university-coffee-atrium', 'Custom Tile Hub', 'modular_grid', null, 32, 32,
    16, 16, 0, '{"custom": 1}'::jsonb, '{"custom": 2}'::jsonb, true);

  -- Seed edited migration 020 layouts (furniture + object overrides + commits),
  -- tombstones, and pets on Space A and renamed Space Ren1.
  select * into r from pg_temp.act(v_u_a1, format(
    $q$select public.apply_world_layout_ops(%L, 0, %L, 1, %L)$q$,
    v_world_a,
    gen_random_uuid(),
    jsonb_build_array(
      jsonb_build_object(
        'op', 'furniture.insert', 'id', v_table_a, 'catalog_item_id', 'lp2_side_table',
        'variant', 'oak', 'tile_x', 20, 'tile_y', 24, 'elevation', 0, 'rotation', 0,
        'level_id', 'ground', 'host_key', null, 'host_x', null, 'host_y', null
      ),
      jsonb_build_object(
        'op', 'object.set', 'object_id', 'floor_lamp', 'level_id', 'lounge',
        'pos_x', 10, 'pos_y', 60, 'rotation', 1, 'host_key', null
      )
    )::text
  ));
  perform pg_temp.verify(r.error is null, 'Space A pre-022 layout commit succeeds: ' || coalesce(r.error, ''));

  select * into r from pg_temp.act(v_u_ren1, format(
    $q$select public.apply_world_layout_ops(%L, 0, %L, 1, %L)$q$,
    v_world_ren1,
    gen_random_uuid(),
    jsonb_build_array(
      jsonb_build_object(
        'op', 'furniture.insert', 'id', v_table_ren1, 'catalog_item_id', 'lp2_side_table',
        'variant', 'walnut', 'tile_x', 18, 'tile_y', 22, 'elevation', 0, 'rotation', 2,
        'level_id', 'ground', 'host_key', null, 'host_x', null, 'host_y', null
      )
    )::text
  ));
  perform pg_temp.verify(r.error is null, 'Renamed hub pre-022 layout commit succeeds: ' || coalesce(r.error, ''));

  insert into public.space_layout_tombstones (space_id, layout_id, object_id, deleted_by)
  values (v_space_a, 'sunlit-conservatory-coffee-loft', 'bistro_plant', v_u_a1);

  insert into public.pets (id, space_id, world_id, home_world_id, species_id, species, variant, name, x, y, created_by)
  values (v_pet_a, v_space_a, v_world_a, v_world_a, 'cat', 'cat', 'calico', 'Mochi', 21.5, 22.0, v_u_a1);

  insert into pg_temp.test_ids (label, id) values
    ('u_a1', v_u_a1), ('u_ren1', v_u_ren1),
    ('world_a', v_world_a), ('world_ren1', v_world_ren1), ('world_ren2', v_world_ren2),
    ('world_c', v_world_c), ('world_d', v_world_d), ('world_d_meta', v_world_d_meta),
    ('world_e_starter', v_world_e_starter), ('world_e_loft', v_world_e_loft),
    ('world_e_def', v_world_e_def), ('world_f', v_world_f), ('world_g', v_world_g),
    ('world_h', v_world_h), ('table_a', v_table_a), ('table_ren1', v_table_ren1),
    ('pet_a', v_pet_a);
end;
$seed$;

-- Snapshot pre-migration child/layout tables and untouched worlds (including ctid)
create temp table pg_temp.pre_placements on commit drop as select * from public.world_placements;
create temp table pg_temp.pre_layouts on commit drop as select * from public.world_layouts;
create temp table pg_temp.pre_overrides on commit drop as select * from public.world_object_overrides;
create temp table pg_temp.pre_tombstones on commit drop as select * from public.space_layout_tombstones;
create temp table pg_temp.pre_commits on commit drop as select * from public.world_layout_commits;
create temp table pg_temp.pre_pets on commit drop as select * from public.pets;
create temp table pg_temp.pre_untouched_worlds on commit drop as
  select ctid as row_ctid, w.*
  from public.worlds w
  where w.id in (
    select id from pg_temp.test_ids
    where label in ('world_d', 'world_d_meta', 'world_e_loft', 'world_e_def', 'world_f')
  );

do $$ begin perform set_config('lit170_test.world_updates', '0', true); end; $$;

-- ----------------------------------------------------------------------------
-- 2. Apply migration 022 inside this transaction (Run #1 — proves compatibility
--    with outer transactions AND exercises the actual migration backfill)
-- ----------------------------------------------------------------------------
\ir ../migrations/022_tile_world_starter_hub.sql

do $verify_run1$
declare
  v_spec record;
  v_row public.worlds%rowtype;
  v_id uuid;
  v_layout jsonb;
  r record;
begin
  select * into v_spec from public.starter_hub_world_spec();

  -- Exactly the 7 eligible legacy worlds were updated (A, ren1, ren2, C, E_starter, G, H)
  perform pg_temp.verify(
    current_setting('lit170_test.world_updates', true)::integer = 7,
    'Run #1 updated exactly the 7 eligible legacy worlds, got ' || coalesce(current_setting('lit170_test.world_updates', true), 'null'));

  -- Unmodified original-slug legacy hubs (A, E_starter, G)
  foreach v_id in array array[
    (select id from pg_temp.test_ids where label = 'world_a'),
    (select id from pg_temp.test_ids where label = 'world_e_starter'),
    (select id from pg_temp.test_ids where label = 'world_g')
  ] loop
    select * into v_row from public.worlds where id = v_id;
    perform pg_temp.verify(
      v_row.slug = 'university-coffee-atrium'
      and v_row.title = 'Sunlit Conservatory'
      and v_row.render_mode = 'modular_grid'
      and v_row.shell_asset_id is null
      and v_row.grid_width = 44 and v_row.grid_height = 36
      and v_row.spawn_x = 20.50 and v_row.spawn_y = 22.50 and v_row.spawn_z = 0.00
      and v_row.floor_heightmap = v_spec.floor_heightmap
      and v_row.wall_config = v_spec.wall_config
      and v_row.is_default is true,
      'legacy starter hub ' || v_id || ' upgraded to production tile world');
  end loop;

  -- Renamed starter hub (ren1): slug preserved, legacy fields upgraded
  select * into v_row from public.worlds where id = (select id from pg_temp.test_ids where label = 'world_ren1');
  perform pg_temp.verify(
    v_row.slug = 'our-renamed-atrium'
    and v_row.title = 'Sunlit Conservatory'
    and v_row.render_mode = 'modular_grid'
    and v_row.shell_asset_id is null
    and v_row.grid_width = 44 and v_row.grid_height = 36
    and v_row.spawn_x = 20.50 and v_row.spawn_y = 22.50 and v_row.spawn_z = 0.00
    and v_row.floor_heightmap = v_spec.floor_heightmap
    and v_row.wall_config = v_spec.wall_config
    and v_row.is_default is true,
    'renamed default starter hub upgraded while preserving its slug');

  -- Renamed starter hub with custom title (ren2): slug & custom title preserved
  select * into v_row from public.worlds where id = (select id from pg_temp.test_ids where label = 'world_ren2');
  perform pg_temp.verify(
    v_row.slug = 'cozy-corner'
    and v_row.title = 'Cozy Corner'
    and v_row.render_mode = 'modular_grid'
    and v_row.shell_asset_id is null
    and v_row.grid_width = 44 and v_row.grid_height = 36
    and v_row.floor_heightmap = v_spec.floor_heightmap
    and v_row.wall_config = v_spec.wall_config,
    'renamed starter hub with custom title preserves both slug and title');

  -- Partially customized starter hub (C)
  select * into v_row from public.worlds where id = (select id from pg_temp.test_ids where label = 'world_c');
  perform pg_temp.verify(
    v_row.title = 'Our Cozy Cafe'
    and v_row.ambient_preset = 'golden_hour'
    and v_row.render_mode = 'modular_grid'
    and v_row.shell_asset_id is null
    and v_row.grid_width = 44 and v_row.grid_height = 36
    and v_row.spawn_x = 14.25 and v_row.spawn_y = 11.75 and v_row.spawn_z = 0.00
    and v_row.floor_heightmap = '{"custom_floor": true}'::jsonb
    and v_row.wall_config = v_spec.wall_config,
    'partially customized starter hub preserves custom fields and upgrades stale fields');

  -- Custom small-grid legacy hub (H): preserves 12x12 and (10,10,0)
  select * into v_row from public.worlds where id = (select id from pg_temp.test_ids where label = 'world_h');
  perform pg_temp.verify(
    v_row.render_mode = 'modular_grid'
    and v_row.shell_asset_id is null
    and v_row.grid_width = 12 and v_row.grid_height = 12
    and v_row.spawn_x = 10 and v_row.spawn_y = 10 and v_row.spawn_z = 0
    and v_row.title = 'Sunlit Conservatory'
    and v_row.floor_heightmap = v_spec.floor_heightmap
    and v_row.wall_config = v_spec.wall_config,
    'small-grid legacy hub preserves 12x12 grid and in-bounds spawn');

  -- Untouched worlds (D, D_meta, E_loft, E_def, F): byte-for-byte identical INCLUDING ctid
  perform pg_temp.verify(
    not exists (
      (select ctid as row_ctid, w.* from public.worlds w
       where w.id in (select id from pg_temp.pre_untouched_worlds)
       except select * from pg_temp.pre_untouched_worlds)
      union all
      (select * from pg_temp.pre_untouched_worlds
       except select ctid as row_ctid, w.* from public.worlds w
       where w.id in (select id from pg_temp.pre_untouched_worlds))
    ),
    'untouched worlds (custom shells, unrelated loft, custom default, custom tile hub) have identical rows and ctid');

  -- Child tables & migration 020 layout data (including revisions) unchanged
  perform pg_temp.verify(
    not exists ((select * from public.world_placements except select * from pg_temp.pre_placements)
      union all (select * from pg_temp.pre_placements except select * from public.world_placements)),
    'world_placements unchanged by 022');
  perform pg_temp.verify(
    not exists ((select * from public.world_layouts except select * from pg_temp.pre_layouts)
      union all (select * from pg_temp.pre_layouts except select * from public.world_layouts)),
    'world_layouts and revisions unchanged by 022');
  perform pg_temp.verify(
    not exists ((select * from public.world_object_overrides except select * from pg_temp.pre_overrides)
      union all (select * from pg_temp.pre_overrides except select * from public.world_object_overrides)),
    'world_object_overrides unchanged by 022');
  perform pg_temp.verify(
    not exists ((select * from public.space_layout_tombstones except select * from pg_temp.pre_tombstones)
      union all (select * from pg_temp.pre_tombstones except select * from public.space_layout_tombstones)),
    'space_layout_tombstones unchanged by 022');
  perform pg_temp.verify(
    not exists ((select * from public.world_layout_commits except select * from pg_temp.pre_commits)
      union all (select * from pg_temp.pre_commits except select * from public.world_layout_commits)),
    'world_layout_commits unchanged by 022');
  perform pg_temp.verify(
    not exists ((select * from public.pets except select * from pg_temp.pre_pets)
      union all (select * from pg_temp.pre_pets except select * from public.pets)),
    'pets unchanged by 022');

  -- Migration 020 get_world_layout remains live on both original and renamed migrated hubs
  select * into r from pg_temp.act(
    (select id from pg_temp.test_ids where label = 'u_a1'),
    format('select public.get_world_layout(%L)', (select id from pg_temp.test_ids where label = 'world_a'))
  );
  perform pg_temp.verify(r.error is null, 'get_world_layout works on migrated Space A: ' || coalesce(r.error, ''));
  v_layout := r.result::jsonb;
  perform pg_temp.verify(
    v_layout ->> 'layout_id' = 'sunlit-conservatory-coffee-loft'
    and (v_layout ->> 'revision')::bigint = 1
    and exists (
      select 1 from jsonb_array_elements(v_layout -> 'furniture') f
      where (f ->> 'id')::uuid = (select id from pg_temp.test_ids where label = 'table_a')
    )
    and exists (
      select 1 from jsonb_array_elements(v_layout -> 'objects') o
      where o ->> 'object_id' = 'floor_lamp' and o ->> 'state' = 'placed'
    )
    and (v_layout -> 'deleted_object_ids') ? 'bistro_plant',
    'migrated Space A layout snapshot preserved all furniture, overrides, tombstones, and revision');

  select * into r from pg_temp.act(
    (select id from pg_temp.test_ids where label = 'u_ren1'),
    format('select public.get_world_layout(%L)', (select id from pg_temp.test_ids where label = 'world_ren1'))
  );
  perform pg_temp.verify(r.error is null, 'get_world_layout works on migrated renamed hub: ' || coalesce(r.error, ''));
  v_layout := r.result::jsonb;
  perform pg_temp.verify(
    v_layout ->> 'layout_id' = 'sunlit-conservatory-coffee-loft'
    and exists (
      select 1 from jsonb_array_elements(v_layout -> 'furniture') f
      where (f ->> 'id')::uuid = (select id from pg_temp.test_ids where label = 'table_ren1')
    ),
    'migrated renamed hub keeps its 020 layout binding and furniture');
end;
$verify_run1$;

-- ----------------------------------------------------------------------------
-- 3. Post-022 member edits (including setting a custom shell while retaining
--    generated hub metadata) + idempotent rerun check using ctid & update count
-- ----------------------------------------------------------------------------

do $post_edit$
declare
  v_small_world uuid := gen_random_uuid();
  v_small_row public.worlds%rowtype;
  r record;
begin
  -- Member customizes title on migrated World A
  select * into r from pg_temp.act(
    (select id from pg_temp.test_ids where label = 'u_a1'),
    format($q$update public.worlds set title = 'Sunny Loft' where id = %L returning id::text$q$,
      (select id from pg_temp.test_ids where label = 'world_a'))
  );
  perform pg_temp.verify(r.error is null, 'member can rename migrated starter hub title: ' || coalesce(r.error, ''));

  -- Member sets a custom shell asset while retaining generated hub metadata on World Ren1
  select * into r from pg_temp.act(
    (select id from pg_temp.test_ids where label = 'u_ren1'),
    format($q$update public.worlds set render_mode = 'shell_hybrid', shell_asset_id = 'member_custom_shell_v2' where id = %L returning id::text$q$,
      (select id from pg_temp.test_ids where label = 'world_ren1'))
  );
  perform pg_temp.verify(r.error is null, 'member can set custom shell while retaining hub metadata: ' || coalesce(r.error, ''));

  -- Member inserts a custom small 12x12 world omitting spawn -> defaults stay inside 12x12
  select * into r from pg_temp.act(
    (select id from pg_temp.test_ids where label = 'u_a1'),
    format($q$insert into public.worlds (id, space_id, slug, title, grid_width, grid_height)
            select %L, w.space_id, 'tiny-studio', 'Tiny Studio', 12, 12
            from public.worlds w where w.id = %L
            returning id::text$q$,
      v_small_world, (select id from pg_temp.test_ids where label = 'world_a'))
  );
  perform pg_temp.verify(r.error is null, 'member can insert small 12x12 world omitting spawn: ' || coalesce(r.error, ''));
  select * into v_small_row from public.worlds where id = v_small_world;
  perform pg_temp.verify(
    v_small_row.spawn_x = 10 and v_small_row.spawn_y = 10 and v_small_row.spawn_z = 0
    and v_small_row.spawn_x < v_small_row.grid_width and v_small_row.spawn_y < v_small_row.grid_height,
    'small custom world keeps default spawn (10,10,0) inside 12x12 grid');
end;
$post_edit$;

create temp table pg_temp.post_run1_worlds on commit drop as
  select ctid as row_ctid, w.* from public.worlds w;

do $$ begin perform set_config('lit170_test.world_updates', '0', true); end; $$;

-- Run #2 of migration 022 after valid member edits (must succeed with 0 row updates)
\ir ../migrations/022_tile_world_starter_hub.sql

do $verify_run2$
begin
  perform pg_temp.verify(
    current_setting('lit170_test.world_updates', true)::integer = 0,
    'Run #2 of migration 022 updated 0 rows in public.worlds, got ' || coalesce(current_setting('lit170_test.world_updates', true), 'null'));

  perform pg_temp.verify(
    not exists (
      (select ctid as row_ctid, w.* from public.worlds w except select * from pg_temp.post_run1_worlds)
      union all
      (select * from pg_temp.post_run1_worlds except select ctid as row_ctid, w.* from public.worlds w)
    ),
    'Run #2 left every public.worlds row and ctid byte-for-byte identical');

  perform pg_temp.verify(
    not exists ((select * from public.world_placements except select * from pg_temp.pre_placements)
      union all (select * from pg_temp.pre_placements except select * from public.world_placements))
    and not exists ((select * from public.world_layouts except select * from pg_temp.pre_layouts)
      union all (select * from pg_temp.pre_layouts except select * from public.world_layouts))
    and not exists ((select * from public.world_object_overrides except select * from pg_temp.pre_overrides)
      union all (select * from pg_temp.pre_overrides except select * from public.world_object_overrides))
    and not exists ((select * from public.space_layout_tombstones except select * from pg_temp.pre_tombstones)
      union all (select * from pg_temp.pre_tombstones except select * from public.space_layout_tombstones))
    and not exists ((select * from public.world_layout_commits except select * from pg_temp.pre_commits)
      union all (select * from pg_temp.pre_commits except select * from public.world_layout_commits))
    and not exists ((select * from public.pets except select * from pg_temp.pre_pets)
      union all (select * from pg_temp.pre_pets except select * from public.pets)),
    'Run #2 left all child, layout, and pet tables byte-for-byte identical');
end;
$verify_run2$;

-- ----------------------------------------------------------------------------
-- 4. Function security, privileges, post-022 bootstrap, repeated bootstrap
--    rewrite detection (ctid + counter), partner join, and legacy insert guard
-- ----------------------------------------------------------------------------

do $test$
declare
  v_owner uuid := gen_random_uuid();
  v_partner uuid := gen_random_uuid();
  v_guard_space uuid := gen_random_uuid();
  v_guard_world uuid;
  v_boot jsonb;
  v_boot_again jsonb;
  v_partner_boot jsonb;
  v_space uuid;
  v_world uuid;
  v_invite text;
  v_row public.worlds%rowtype;
  v_spec record;
  v_layout jsonb;
  v_ctid tid;
  r record;
begin
  select * into v_spec from public.starter_hub_world_spec();
  perform pg_temp.verify(v_spec.slug = 'university-coffee-atrium', 'spec keeps stable slug');
  perform pg_temp.verify(v_spec.title = 'Sunlit Conservatory', 'spec uses Sunlit Conservatory title');
  perform pg_temp.verify(v_spec.render_mode = 'modular_grid', 'spec uses modular_grid render_mode');
  perform pg_temp.verify(v_spec.shell_asset_id is null, 'spec clears shell_asset_id');
  perform pg_temp.verify(v_spec.grid_width = 44 and v_spec.grid_height = 36, 'spec uses 44x36 grid');
  perform pg_temp.verify(v_spec.spawn_x = 20.50 and v_spec.spawn_y = 22.50 and v_spec.spawn_z = 0.00,
    'spec uses honey-oak atrium spawn');
  perform pg_temp.verify(v_spec.floor_heightmap ->> 'hub_id' = 'sunlit-conservatory-coffee-loft'
    and v_spec.wall_config ->> 'hub_id' = 'sunlit-conservatory-coffee-loft',
    'spec describes sunlit-conservatory-coffee-loft');

  perform pg_temp.verify(
    not has_function_privilege('authenticated', 'public.starter_hub_world_spec()', 'EXECUTE')
    and not has_function_privilege('anon', 'public.starter_hub_world_spec()', 'EXECUTE')
    and not has_function_privilege('public', 'public.starter_hub_world_spec()', 'EXECUTE'),
    'starter_hub_world_spec() is internal only');

  perform pg_temp.verify(
    not has_function_privilege('authenticated', 'public.upgrade_legacy_starter_hub_insert()', 'EXECUTE')
    and not has_function_privilege('anon', 'public.upgrade_legacy_starter_hub_insert()', 'EXECUTE')
    and not has_function_privilege('public', 'public.upgrade_legacy_starter_hub_insert()', 'EXECUTE'),
    'upgrade_legacy_starter_hub_insert() is internal only');

  perform pg_temp.verify(
    has_function_privilege('authenticated', 'public.ensure_player_bootstrap(text, text)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.ensure_player_bootstrap(text, text)', 'EXECUTE')
    and not has_function_privilege('public', 'public.ensure_player_bootstrap(text, text)', 'EXECUTE'),
    'ensure_player_bootstrap grants match 001');

  -- Auth & role guards remain intact.
  perform pg_temp.verify((pg_temp.act(null, 'select public.ensure_player_bootstrap()')).error = 'AUTH_REQUIRED',
    'unauthenticated caller rejected');
  perform pg_temp.verify((pg_temp.act(v_owner, 'select public.ensure_player_bootstrap()', 'authenticated', true)).error = 'AUTH_REQUIRED',
    'anonymous caller rejected');
  perform pg_temp.verify((pg_temp.act(null, 'select public.ensure_player_bootstrap()', 'anon')).error like 'permission denied%',
    'anon role rejected');
  perform pg_temp.verify((pg_temp.act(v_owner, 'select * from public.starter_hub_world_spec()')).error like 'permission denied%',
    'authenticated cannot call starter_hub_world_spec directly');

  -- New space created by ensure_player_bootstrap gets the tile world.
  insert into auth.users (id) values (v_owner), (v_partner);

  select * into r from pg_temp.act(v_owner, 'select public.ensure_player_bootstrap(''Owner'')');
  perform pg_temp.verify(r.error is null, 'owner bootstrap succeeds: ' || coalesce(r.error, ''));
  v_boot := r.result::jsonb;
  v_space := (v_boot ->> 'space_id')::uuid;
  v_world := (v_boot ->> 'world_id')::uuid;

  select * into v_row from public.worlds where id = v_world;
  perform pg_temp.verify(v_row.id = v_world and v_row.space_id = v_space, 'world row exists for space');
  perform pg_temp.verify(v_row.slug = 'university-coffee-atrium', 'new world keeps stable slug');
  perform pg_temp.verify(v_row.title = 'Sunlit Conservatory', 'new world gets Sunlit Conservatory title');
  perform pg_temp.verify(v_row.render_mode = 'modular_grid', 'new world uses modular_grid');
  perform pg_temp.verify(v_row.shell_asset_id is null, 'new world has null shell_asset_id');
  perform pg_temp.verify(v_row.grid_width = 44 and v_row.grid_height = 36, 'new world has 44x36 grid');
  perform pg_temp.verify(v_row.ambient_preset = 'cozy_day', 'new world keeps cozy_day preset');
  perform pg_temp.verify(v_row.spawn_x = 20.50 and v_row.spawn_y = 22.50 and v_row.spawn_z = 0.00,
    'new world uses tile-world spawn');
  perform pg_temp.verify(v_row.floor_heightmap = v_spec.floor_heightmap, 'new world gets tile floor_heightmap');
  perform pg_temp.verify(v_row.wall_config = v_spec.wall_config, 'new world gets tile wall_config');
  perform pg_temp.verify(v_row.is_default is true, 'new world is default');
  perform pg_temp.verify((select count(*) from public.world_placements where world_id = v_world) = 16,
    'bootstrap keeps 16 seeded placements');

  -- Layout RPC (migration 020) works seamlessly on the new tile world.
  select * into r from pg_temp.act(v_owner, format('select public.get_world_layout(%L)', v_world));
  perform pg_temp.verify(r.error is null, 'get_world_layout works on new tile world: ' || coalesce(r.error, ''));
  v_layout := r.result::jsonb;
  perform pg_temp.verify(v_layout ->> 'layout_id' = 'sunlit-conservatory-coffee-loft',
    'world_layouts binds new tile world to sunlit-conservatory-coffee-loft');

  -- Re-running bootstrap is idempotent and performs zero rewrites (verified via ctid + update counter).
  select ctid into v_ctid from public.worlds where id = v_world;
  perform set_config('lit170_test.world_updates', '0', true);
  select * into r from pg_temp.act(v_owner, 'select public.ensure_player_bootstrap(''Owner'')');
  perform pg_temp.verify(r.error is null, 'second owner bootstrap succeeds');
  v_boot_again := r.result::jsonb;
  perform pg_temp.verify(v_boot_again = v_boot, 'repeated bootstrap returns identical ids');
  perform pg_temp.verify(
    (select ctid from public.worlds where id = v_world) = v_ctid
    and current_setting('lit170_test.world_updates', true)::integer = 0,
    'repeated bootstrap does not rewrite worlds row (ctid and update counter unchanged)');

  -- Partner joining via invite code shares the same tile world.
  select invite_code into v_invite from public.spaces where id = v_space;
  select * into r from pg_temp.act(v_partner,
    format('select public.ensure_player_bootstrap(''Partner'', %L)', v_invite));
  perform pg_temp.verify(r.error is null, 'partner invite bootstrap succeeds: ' || coalesce(r.error, ''));
  v_partner_boot := r.result::jsonb;
  perform pg_temp.verify((v_partner_boot ->> 'space_id')::uuid = v_space
    and (v_partner_boot ->> 'world_id')::uuid = v_world,
    'partner joins the same space and world');

  -- Invalid invite code still raises INVALID_INVITE_CODE.
  perform pg_temp.verify((pg_temp.act(v_partner,
    'select public.ensure_player_bootstrap(''Partner'', ''ZZZZZZZZZZZZ'')')).error = 'INVALID_INVITE_CODE',
    'invalid invite code rejected');

  -- BEFORE INSERT guard transparently upgrades an exact 001 legacy bootstrap insert.
  insert into public.spaces (id) values (v_guard_space);
  insert into public.worlds (space_id, slug, title, render_mode, shell_asset_id,
    grid_width, grid_height, is_default)
  values (v_guard_space, 'university-coffee-atrium', 'University Coffee Atrium', 'shell_hybrid',
    'university_coffee_atrium_v1', 24, 20, true)
  returning id into v_guard_world;

  select * into v_row from public.worlds where id = v_guard_world;
  perform pg_temp.verify(
    v_row.slug = 'university-coffee-atrium'
    and v_row.title = 'Sunlit Conservatory'
    and v_row.render_mode = 'modular_grid'
    and v_row.shell_asset_id is null
    and v_row.grid_width = 44 and v_row.grid_height = 36
    and v_row.spawn_x = 20.50 and v_row.spawn_y = 22.50 and v_row.spawn_z = 0.00
    and v_row.floor_heightmap = v_spec.floor_heightmap
    and v_row.wall_config = v_spec.wall_config
    and v_row.is_default is true,
    'BEFORE INSERT guard upgrades legacy 001 bootstrap insert to production tile world');
end;
$test$;

rollback;
