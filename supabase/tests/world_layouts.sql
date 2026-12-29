-- ============================================================================
-- supabase/tests/world_layouts.sql
-- Rollback-only PostgreSQL verification suite for LIT-157, LIT-161 and LIT-162 (migrations
-- 020, 023 and 024).
--
-- Usage:
--   psql "$TEST_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f supabase/tests/world_layouts.sql
--
-- Runs strictly inside a transaction that rolls back at the end and generates
-- all fixture UUIDs dynamically via gen_random_uuid(). Needs a role that may
-- SET ROLE authenticated. Use a disposable database.
-- ============================================================================

begin;

-- ----------------------------------------------------------------------------
-- Helpers. Each call acts as one player, for one statement.
-- ----------------------------------------------------------------------------

create function pg_temp.verify(p_ok boolean, p_label text) returns void
language plpgsql as $$
begin
  if p_ok is not true then
    raise exception 'FAIL: %', p_label;
  end if;
end;
$$;

-- 'ok' with the first column of the first row, or the message of the error.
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

create function pg_temp.commit_sql(
  p_world uuid, p_revision bigint, p_ops jsonb, p_mutation uuid default gen_random_uuid(),
  p_base integer default 1
) returns text
language sql as $$
  select format('select public.apply_world_layout_ops(%L, %s, %L, %s, %L)',
    p_world, p_revision, p_mutation, p_base, p_ops);
$$;

create function pg_temp.delete_sql(
  p_world uuid, p_object text, p_revision bigint, p_children text[],
  p_mutation uuid default gen_random_uuid()
) returns text
language sql as $$
  select format('select public.delete_layout_object_permanently(%L, %L, %s, %L, %L)',
    p_world, p_object, p_revision, p_children, p_mutation);
$$;

create function pg_temp.geometry(p_x integer, p_y integer, p_host text default null) returns jsonb
language sql as $$
  select jsonb_build_object('tile_x', p_x, 'tile_y', p_y, 'elevation', 0.95, 'rotation', 0,
    'level_id', 'ground', 'host_key', p_host,
    'host_x', case when p_host is not null then 0 end,
    'host_y', case when p_host is not null then 0 end);
$$;

create function pg_temp.insert_op(p_id uuid, p_x integer, p_y integer, p_host text default null)
returns jsonb
language sql as $$
  select jsonb_build_object('op', 'furniture.insert', 'id', p_id,
    'catalog_item_id', 'lp2_side_table', 'variant', 'oak') || pg_temp.geometry(p_x, p_y, p_host);
$$;

create function pg_temp.revision(p_world uuid) returns bigint
language sql as $$
  select revision from public.world_layouts where world_id = p_world;
$$;

do $test$
declare
  v_owner uuid := gen_random_uuid();
  v_member uuid := gen_random_uuid();
  v_outsider uuid := gen_random_uuid();
  v_space uuid := gen_random_uuid();
  v_other_space uuid := gen_random_uuid();
  v_world uuid := gen_random_uuid();
  v_world_b uuid := gen_random_uuid();
  v_plain_world uuid := gen_random_uuid();
  v_other_world uuid := gen_random_uuid();
  c_layout constant text := 'sunlit-conservatory-coffee-loft';
  v_table uuid := gen_random_uuid();
  v_lamp uuid := gen_random_uuid();
  v_chair uuid := gen_random_uuid();
  v_vase uuid := gen_random_uuid();
  v_mutation uuid := gen_random_uuid();
  v_request jsonb;
  v_boot uuid := gen_random_uuid();
  v_boot_world uuid;
  v_seen_at timestamptz;
  v_rev bigint;
  v_n bigint;
  v_json jsonb;
  v_name text;
  v_statement text;
  r record;
begin
  -- --------------------------------------------------------------------------
  -- 0. Grants, policies, publication
  -- --------------------------------------------------------------------------
  foreach v_name in array array['layout_definitions', 'layout_objects', 'world_layouts',
    'world_object_overrides', 'space_layout_tombstones', 'world_layout_commits']
  loop
    perform pg_temp.verify(
      (select relrowsecurity from pg_class where oid = ('public.' || v_name)::regclass),
      v_name || ' has row-level security');
    perform pg_temp.verify(
      not has_any_column_privilege('authenticated', 'public.' || v_name, 'INSERT, UPDATE, REFERENCES')
        and not has_table_privilege('authenticated', 'public.' || v_name, 'DELETE, TRUNCATE, TRIGGER')
        and not has_any_column_privilege('anon', 'public.' || v_name, 'SELECT, INSERT, UPDATE')
        and not has_table_privilege('anon', 'public.' || v_name, 'DELETE, TRUNCATE'),
      v_name || ' takes no direct client writes');
  end loop;
  perform pg_temp.verify(not has_any_column_privilege('authenticated', 'public.world_layout_commits', 'SELECT')
    and not has_any_column_privilege('authenticated', 'public.layout_objects', 'SELECT'),
    'the commit log and the registry are internal');
  perform pg_temp.verify(not has_column_privilege('authenticated', 'public.world_placements', c.name, 'INSERT')
      and not has_column_privilege('authenticated', 'public.world_placements', c.name, 'UPDATE'),
    'clients cannot write world_placements.' || c.name)
  from unnest(array['layout_revision', 'level_id', 'host_key', 'host_x', 'host_y', 'stored']) as c (name);

  -- Players may read, and only the server may write (026).
  for r in
    select p.oid, p.proname, p.prosecdef, p.proconfig
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname = any (array['layout_id_for_world', 'lock_space_layout', 'deleted_layout_objects',
        'bump_world_layout', 'world_layout_snapshot', 'authorize_world_layout', 'lock_world_layout',
        'assert_world_layout_hosts', 'layout_op_number', 'layout_op_text', 'protect_layout_tombstone',
        'reject_deleted_layout_object', 'reject_reserved_catalog_item', 'track_direct_world_placement',
        'get_world_layout', 'apply_world_layout_ops', 'delete_layout_object_permanently', 'reset_world_layout',
        'write_world_layout', 'layout_comparison'])
  loop
    v_n := coalesce(v_n, 0) + 1;
    perform pg_temp.verify(r.proconfig @> array['search_path=""'], r.proname || ' locks its search_path');
    perform pg_temp.verify(not has_function_privilege('anon', r.oid, 'EXECUTE'), r.proname || ' is closed to anon');
    perform pg_temp.verify(
      has_function_privilege('authenticated', r.oid, 'EXECUTE')
        = (r.proname = 'get_world_layout'),
      r.proname || ' has the expected grant');
  end loop;
  perform pg_temp.verify(v_n = 20, 'every function was looked at');
  perform pg_temp.verify(has_function_privilege('service_role', f.signature, 'EXECUTE') = f.is_open,
    f.signature || ' has the expected grant for the server')
  from (values
    ('public.write_world_layout(uuid, text, jsonb, jsonb)', true),
    ('public.layout_comparison(jsonb)', false),
    ('public.apply_world_layout_ops(uuid, bigint, uuid, integer, jsonb)', false),
    ('public.reset_world_layout(uuid, uuid)', false)) as f (signature, is_open);
  perform pg_temp.verify(not has_function_privilege('service_role',
    'public.delete_layout_object_permanently(uuid, text, bigint, text[], uuid)', 'EXECUTE'),
    'not even the service role can delete forever');

  perform pg_temp.verify((select array_agg(tablename::text) from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename in ('world_layouts', 'world_placements',
      'world_object_overrides', 'space_layout_tombstones', 'world_layout_commits', 'layout_objects'))
    = array['world_layouts'], 'only the header is published');

  -- --------------------------------------------------------------------------
  -- 1. Fixtures. The bootstrap still seeds a world, and the seeds are legal.
  -- --------------------------------------------------------------------------
  insert into auth.users (id) values (v_owner), (v_member), (v_outsider), (v_boot);
  insert into public.profiles (id) values (v_owner), (v_member), (v_outsider);
  insert into public.spaces (id) values (v_space), (v_other_space);
  insert into public.space_members (space_id, user_id, role)
  values (v_space, v_owner, 'owner'), (v_space, v_member, 'member'), (v_other_space, v_outsider, 'owner');
  insert into public.worlds (id, space_id, slug, title, is_default) values
    (v_world, v_space, 'home', 'Home', true),
    (v_plain_world, v_space, 'annex', 'Annex', false),
    (v_world_b, v_space, 'university-coffee-atrium', 'Atrium', false),
    (v_other_world, v_other_space, 'home', 'Home', true);

  -- Exercise the production grants before opening private routines for
  -- the rollback-only unit tests below.
  v_request := jsonb_build_object('p_world_id', v_world, 'p_mutation_id', gen_random_uuid(),
    'p_expected_revision', 0, 'p_base_version', 1,
    'p_ops', '[{"op":"platform.set","changes":{"p:7:25":"ground"}}]'::jsonb);
  perform pg_temp.verify((pg_temp.act(v_member, pg_temp.commit_sql(v_world, 0, v_request->'p_ops'))).error
    like 'permission denied%', 'members cannot lower the sofa through the RPC');
  v_statement := format('select public.write_world_layout(%L,%L,%L,null)', v_member, 'apply_world_layout_ops', v_request);
  perform pg_temp.verify((pg_temp.act(v_member, v_statement)).error like 'permission denied%',
    'members cannot impersonate the validating server');
  select * into r from pg_temp.act(null, v_statement, 'service_role');
  perform pg_temp.verify(r.result::jsonb #>> '{0,platforms,p:7:25,value}' = 'ground'
    and not exists (select from public.world_platform_overrides where world_id = v_world),
    'preview returns geometry without persisting it: ' || r.error);
  v_json := r.result::jsonb;
  v_request := jsonb_set(v_request, '{p_ops,0,changes}', '{"p:8:22":"ground"}');
  v_statement := format('select public.write_world_layout(%L,%L,%L,%L)', v_member, 'apply_world_layout_ops', v_request, v_json);
  perform pg_temp.verify((pg_temp.act(null, v_statement, 'service_role')).error = 'LAYOUT_REVISION_CHANGED',
    'different geometry cannot commit under an earlier approval');
  -- The server says for whom it writes, and what that player may do is checked here.
  for v_name, v_statement in values
    ('AUTH_REQUIRED', format('select public.write_world_layout(null, %L, %L)', 'apply_world_layout_ops', v_request)),
    ('FORBIDDEN', format('select public.write_world_layout(%L, %L, %L)', v_outsider, 'apply_world_layout_ops', v_request)),
    ('LAYOUT_OWNER_REQUIRED', format('select public.write_world_layout(%L, %L, %L)', v_member, 'reset_world_layout', v_request)),
    ('INVALID_LAYOUT_INPUT', format('select public.write_world_layout(%L, %L, %L)', v_owner, 'pg_sleep', v_request)),
    ('INVALID_LAYOUT_INPUT', format('select public.write_world_layout(%L, %L, %L)', v_member, 'apply_world_layout_ops',
      jsonb_set(v_request, '{p_ops}', '[{"op":"geometry.recover","changes":{}},{"op":"object.store","object_id":"sofa"}]')))
  loop
    select * into r from pg_temp.act(null, v_statement, 'service_role');
    perform pg_temp.verify(r.error = v_name, 'the writer answers ' || v_name || ': ' || coalesce(r.error, '<ok>'));
  end loop;
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);
  perform public.write_world_layout(v_member, 'apply_world_layout_ops', v_request, null);
  perform pg_temp.verify(auth.uid() is null and auth.jwt() = '{"role":"service_role"}', 'the writer gives the claims back');
  perform set_config('request.jwt.claims', '', true);

  -- JSON null is no approval either.
  select * into r from pg_temp.act(null, format('select public.write_world_layout(%L, %L, %L, %L)',
    v_member, 'apply_world_layout_ops', v_request, 'null'), 'service_role');
  perform pg_temp.verify(r.error is null and coalesce(pg_temp.revision(v_world), 0) = 0, 'an empty approval saves nothing');

  begin
    v_json := public.write_world_layout(v_member, 'apply_world_layout_ops', v_request, null);
    v_statement := format('select public.write_world_layout(%L,%L,%L,%L)', v_member, 'apply_world_layout_ops', v_request, v_json);
    select * into r from pg_temp.act(null, v_statement, 'service_role');
    perform pg_temp.verify(pg_temp.revision(v_world) = 1, 'approved geometry commits once: ' || r.error);

    v_request := jsonb_build_object('p_world_id', v_world, 'p_mutation_id', gen_random_uuid(),
      'p_expected_revision', 1, 'p_base_version', 1, 'p_ops',
      '[{"op":"geometry.recover","changes":[{"op":"platform.set","changes":{"p:8:22":null}}]},
        {"op":"surfaces.set","changes":{"f:ground:20:22":"oak"}}]'::jsonb);
    v_json := public.write_world_layout(v_member, 'apply_world_layout_ops', v_request, null);
    perform public.write_world_layout(v_member, 'apply_world_layout_ops', v_request, v_json);
    perform public.write_world_layout(v_member, 'apply_world_layout_ops', v_request, v_json);
    perform pg_temp.verify(pg_temp.revision(v_world) = 2 and
      v_json #> '{0,platforms,p:8:22,value}' = 'null'::jsonb and
      v_json #>> '{0,surfaces,f:ground:20:22,value}' = 'oak',
      'repair plus paint is one idempotent revision');

    v_request := jsonb_build_object('p_world_id', v_world, 'p_mutation_id', gen_random_uuid(),
      'p_object_id', 'column_0', 'p_expected_object_revision', 0, 'p_expected_child_keys', '[]'::jsonb);
    v_json := public.write_world_layout(v_member, 'delete_layout_object_permanently', v_request, null);
    perform pg_temp.verify(jsonb_array_length(v_json) >= 2 and
      not exists (select from public.space_layout_tombstones where space_id = v_space),
      'deletion previews sibling worlds and rolls back tombstones');
    perform public.write_world_layout(v_member, 'delete_layout_object_permanently', v_request, v_json);
    v_request := jsonb_build_object('p_world_id', v_world, 'p_mutation_id', gen_random_uuid());
    v_json := public.write_world_layout(v_owner, 'reset_world_layout', v_request, null);
    perform public.write_world_layout(v_owner, 'reset_world_layout', v_request, v_json);
    perform pg_temp.verify(public.world_layout_snapshot(v_world) @> '{"deleted_object_ids":["column_0"]}',
      'approved owner reset preserves permanent deletion');
    raise sqlstate 'LP026';
  exception when sqlstate 'LP026' then null;
  end;

  grant execute on function public.apply_world_layout_ops(uuid,bigint,uuid,integer,jsonb),
    public.delete_layout_object_permanently(uuid,text,bigint,text[],uuid),
    public.reset_world_layout(uuid,uuid) to authenticated;

  select * into r from pg_temp.act(v_boot, 'select public.ensure_player_bootstrap()');
  perform pg_temp.verify(r.error is null, 'bootstrap works: ' || coalesce(r.error, ''));
  v_boot_world := (r.result::jsonb ->> 'world_id')::uuid;
  perform pg_temp.verify((select count(*) from public.world_placements where world_id = v_boot_world) = 16,
    'the bootstrap seeds its 16 props');
  perform pg_temp.verify(pg_temp.revision(v_boot_world) > 0, 'the seeds advance the revision');

  -- --------------------------------------------------------------------------
  -- 2. Reading: members only, and a layout without edits starts at 0
  -- --------------------------------------------------------------------------
  select * into r from pg_temp.act(v_member, format('select public.get_world_layout(%L)', v_world));
  v_json := r.result::jsonb;
  perform pg_temp.verify(v_json @> jsonb_build_object('world_id', v_world, 'space_id', v_space,
    'layout_id', c_layout, 'base_version', 1, 'revision', 0, 'furniture', '[]'::jsonb,
    'objects', '[]'::jsonb, 'deleted_object_ids', '[]'::jsonb, 'committed_revision', null),
    'an untouched layout: ' || coalesce(r.error, v_json::text));

  foreach v_statement in array array[
    format('select public.get_world_layout(%L)', v_world),
    pg_temp.commit_sql(v_world, 0, jsonb_build_array(pg_temp.insert_op(v_table, 20, 24)))]
  loop
    perform pg_temp.verify((pg_temp.act(v_outsider, v_statement)).error = 'FORBIDDEN', 'outsiders are turned away');
    perform pg_temp.verify((pg_temp.act(null, v_statement)).error = 'AUTH_REQUIRED', 'nobody is turned away');
    perform pg_temp.verify((pg_temp.act(v_member, v_statement, 'authenticated', true)).error = 'AUTH_REQUIRED',
      'anonymous accounts are turned away');
    perform pg_temp.verify((pg_temp.act(null, v_statement, 'anon')).error like 'permission denied%',
      'the anon role is turned away');
  end loop;
  perform pg_temp.verify((pg_temp.act(v_member,
    format('select public.get_world_layout(%L)', gen_random_uuid()))).error = 'FORBIDDEN',
    'an unknown world looks like somebody else''s');
  perform pg_temp.verify((pg_temp.act(v_member,
    format('select public.get_world_layout(%L)', v_plain_world))).error = 'LAYOUT_NOT_AVAILABLE',
    'a world without a map has no layout');
  perform pg_temp.verify(pg_temp.revision(v_world) is null, 'refused and read-only calls leave nothing behind');

  -- --------------------------------------------------------------------------
  -- 3. Committing: atomic, revisioned, idempotent
  -- --------------------------------------------------------------------------
  v_statement := pg_temp.commit_sql(v_world, 0, jsonb_build_array(
    pg_temp.insert_op(v_table, 20, 24),
    pg_temp.insert_op(v_lamp, 20, 24, 'u:' || v_table)), v_mutation);
  select * into r from pg_temp.act(v_owner, v_statement);
  v_json := r.result::jsonb;
  perform pg_temp.verify(r.error is null and (v_json ->> 'revision')::int = 1
    and (v_json ->> 'committed_revision')::int = 1 and jsonb_array_length(v_json -> 'furniture') = 2,
    'the owner places a table with a lamp: ' || coalesce(r.error, v_json::text));
  perform pg_temp.verify((select count(*) from public.world_placements p
    where p.world_id = v_world and p.space_id = v_space and p.placed_by = v_owner
      and p.layout_revision = 1 and p.level_id = 'ground' and p.elevation = 0.95 and not p.stored) = 2,
    'both rows are stamped');

  select * into r from pg_temp.act(v_owner, v_statement);
  perform pg_temp.verify(r.error is null and (r.result::jsonb ->> 'committed_revision')::int = 1
    and pg_temp.revision(v_world) = 1, 'a repeated mutation applies once');
  perform pg_temp.verify((pg_temp.act(v_member, v_statement)).error = 'LAYOUT_MUTATION_REUSED',
    'a mutation belongs to whoever made it');
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, 1,
    jsonb_build_array(pg_temp.insert_op(v_chair, 5, 5)), v_mutation))).error = 'LAYOUT_MUTATION_REUSED',
    'a mutation cannot change its mind');
  perform pg_temp.verify(((pg_temp.act(v_owner, format('select public.get_world_layout(%L, %L)', v_world, v_mutation)))
    .result::jsonb ->> 'committed_revision')::int = 1, 'the receipt can be read back');
  perform pg_temp.verify(((pg_temp.act(v_member, format('select public.get_world_layout(%L, %L)', v_world, v_mutation)))
    .result::jsonb -> 'committed_revision') = 'null'::jsonb, 'but not by the partner');

  perform pg_temp.verify((pg_temp.act(v_member, pg_temp.commit_sql(v_world, 0,
    jsonb_build_array(pg_temp.insert_op(v_chair, 5, 5))))).error = 'LAYOUT_REVISION_CHANGED',
    'an old revision is refused');
  perform pg_temp.verify((pg_temp.act(v_member, pg_temp.commit_sql(v_world, 1,
    jsonb_build_array(pg_temp.insert_op(v_chair, 5, 5)), gen_random_uuid(), 2))).error = 'INVALID_LAYOUT_INPUT',
    'nobody can claim a map version that has not shipped');

  -- The first operation is fine, the second is not.
  perform pg_temp.verify((pg_temp.act(v_member, pg_temp.commit_sql(v_world, 1, jsonb_build_array(
    pg_temp.insert_op(v_chair, 5, 5),
    jsonb_build_object('op', 'furniture.delete', 'id', gen_random_uuid()))))).error = 'LAYOUT_CONFLICT',
    'furniture that is gone cannot be edited');
  perform pg_temp.verify(pg_temp.revision(v_world) = 1
    and not exists (select 1 from public.world_placements where id = v_chair)
    and (select count(*) from public.world_layout_commits where world_id = v_world) = 1,
    'a failed commit changes nothing');

  select * into r from pg_temp.act(v_member, pg_temp.commit_sql(v_world, 1, jsonb_build_array(
    pg_temp.insert_op(v_chair, 5, 5),
    jsonb_build_object('op', 'furniture.update', 'id', v_lamp, 'variant', 'walnut'))));
  perform pg_temp.verify(r.error is null and pg_temp.revision(v_world) = 2
    and (select (variant, tile_x, host_key, layout_revision, placed_by)
      = ('walnut', 20, 'u:' || v_table, 2::bigint, v_owner) from public.world_placements where id = v_lamp)
    and (select layout_revision = 1 from public.world_placements where id = v_table),
    'the member edits what the owner placed, and only that is stamped: ' || coalesce(r.error, ''));

  -- --------------------------------------------------------------------------
  -- 4. Hosts: nothing is left floating, nothing stands on itself
  -- --------------------------------------------------------------------------
  foreach v_json in array array[
    jsonb_build_array(jsonb_build_object('op', 'furniture.delete', 'id', v_table)),
    jsonb_build_array(jsonb_build_object('op', 'furniture.update', 'id', v_table, 'stored', true)),
    jsonb_build_array(jsonb_build_object('op', 'furniture.update', 'id', v_table)
      || pg_temp.geometry(20, 24, 'u:' || v_chair)),
    jsonb_build_array(jsonb_build_object('op', 'furniture.update', 'id', v_chair)
      || pg_temp.geometry(5, 5, 'u:' || v_chair)),
    jsonb_build_array(jsonb_build_object('op', 'furniture.update', 'id', v_chair)
      || pg_temp.geometry(5, 5, 'u:' || gen_random_uuid())),
    jsonb_build_array(jsonb_build_object('op', 'furniture.update', 'id', v_chair)
      || pg_temp.geometry(5, 5, 'a:no_such_object')),
    jsonb_build_array(jsonb_build_object('op', 'furniture.update', 'id', v_chair)
      || pg_temp.geometry(5, 5, 'a:desk_lamp'))]
  loop
    perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, 2, v_json))).error
      = 'LAYOUT_HOST_UNAVAILABLE', 'refuses a missing or hosted host: ' || v_json::text);
  end loop;
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, 2, jsonb_build_array(
    jsonb_build_object('op', 'furniture.delete', 'id', v_table),
    jsonb_build_object('op', 'furniture.update', 'id', v_lamp) || pg_temp.geometry(20, 24)))))
    .error is null, 'a host may go in the same commit that moves its guest');
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, 3, jsonb_build_array(
    pg_temp.insert_op(v_table, 20, 24),
    jsonb_build_object('op', 'furniture.update', 'id', v_lamp) || pg_temp.geometry(20, 24, 'u:' || v_table)))))
    .error is null, 'a removed item can come back under its own id');

  -- --------------------------------------------------------------------------
  -- 5. Input
  -- --------------------------------------------------------------------------
  foreach v_json in array array[
    'null'::jsonb, '{}'::jsonb, '[]'::jsonb, '[1]'::jsonb, '[{}]'::jsonb,
    '[{"op": "object.delete", "object_id": "sofa"}]'::jsonb,
    '[{"op": "furniture.delete", "id": "nope"}]'::jsonb,
    '[{"op": "object.set", "object_id": "sofa"}]'::jsonb,
    '[{"op": "object.set", "object_id": "sofa", "level_id": "lounge", "pos_x": 128, "pos_y": 1, "rotation": 0, "host_key": null}]'::jsonb,
    '[{"op": "object.store", "object_id": "sofa", "pos_x": 1}]'::jsonb,
    jsonb_build_array(pg_temp.insert_op(gen_random_uuid(), 64, 1)),
    jsonb_build_array(pg_temp.insert_op(gen_random_uuid(), 1, 1) || '{"tile_x": 1.5}'),
    jsonb_build_array(pg_temp.insert_op(gen_random_uuid(), 1, 1) || '{"tile_x": "1"}'),
    jsonb_build_array(pg_temp.insert_op(gen_random_uuid(), 1, 1) || '{"rotation": 4}'),
    jsonb_build_array(pg_temp.insert_op(gen_random_uuid(), 1, 1) || '{"elevation": 1000}'),
    jsonb_build_array(pg_temp.insert_op(gen_random_uuid(), 1, 1) || '{"host_x": 1}'),
    jsonb_build_array(pg_temp.insert_op(gen_random_uuid(), 1, 1) || '{"variant": "Not a variant"}'),
    jsonb_build_array(pg_temp.insert_op(gen_random_uuid(), 1, 1) || '{"catalog_item_id": "a:sofa"}'),
    jsonb_build_array(pg_temp.insert_op(gen_random_uuid(), 1, 1) || jsonb_build_object('placed_by', v_owner)),
    jsonb_build_array(pg_temp.insert_op(gen_random_uuid(), 1, 1) - 'level_id'),
    jsonb_build_array(jsonb_build_object('op', 'furniture.update', 'id', v_chair, 'tile_x', 3)),
    jsonb_build_array(jsonb_build_object('op', 'furniture.update', 'id', v_chair, 'stored', 'yes')),
    (select jsonb_agg(pg_temp.insert_op(gen_random_uuid(), 1, 1)) from generate_series(1, 65))]
  loop
    perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, 4, v_json))).error
      = 'INVALID_LAYOUT_INPUT', 'refuses ' || left(v_json::text, 200));
  end loop;
  perform pg_temp.verify((pg_temp.act(v_owner, format(
    'select public.apply_world_layout_ops(%L, null, null, null, null)', v_world))).error = 'INVALID_LAYOUT_INPUT',
    'refuses missing arguments');
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, 4, jsonb_build_array(
    pg_temp.insert_op(gen_random_uuid(), 1, 1) || '{"catalog_item_id": "study_desk"}')))).error
    = 'LAYOUT_RESERVED_ITEM', 'furniture cannot pose as an object of the map');
  perform pg_temp.verify((pg_temp.act(v_outsider, pg_temp.commit_sql(v_other_world, 0, jsonb_build_array(
    pg_temp.insert_op(v_table, 1, 1))))).error = 'LAYOUT_CONFLICT', 'an id that is taken elsewhere is a conflict');
  perform pg_temp.verify((pg_temp.act(v_outsider, pg_temp.commit_sql(v_other_world, 0, jsonb_build_array(
    jsonb_build_object('op', 'furniture.delete', 'id', v_table))))).error = 'LAYOUT_CONFLICT',
    'nobody reaches into another space through their own world');
  perform pg_temp.verify(pg_temp.revision(v_world) = 4 and pg_temp.revision(v_other_world) is null,
    'none of that left a trace');

  -- --------------------------------------------------------------------------
  -- 6. Caps: 400 pieces, 200 receipts. A fuller room can still be cleared.
  -- --------------------------------------------------------------------------
  insert into public.world_placements (world_id, space_id, catalog_item_id, tile_x, tile_y)
  select v_other_world, v_other_space, 'lp2_side_table', 1, 1 from generate_series(1, 401);
  v_rev := pg_temp.revision(v_other_world);
  perform pg_temp.verify((pg_temp.act(v_outsider, pg_temp.commit_sql(v_other_world, v_rev,
    jsonb_build_array(pg_temp.insert_op(gen_random_uuid(), 1, 1))))).error = 'LAYOUT_LIMIT_REACHED',
    'a full room takes no more');
  for v_n in 1..205 loop
    select * into r from pg_temp.act(v_outsider, pg_temp.commit_sql(v_other_world, v_rev, jsonb_build_array(
      jsonb_build_object('op', 'furniture.delete', 'id',
        (select id from public.world_placements where world_id = v_other_world limit 1)))));
    perform pg_temp.verify(r.error is null, 'a full room can be cleared: ' || coalesce(r.error, ''));
    v_rev := v_rev + 1;
  end loop;
  perform pg_temp.verify((select (count(*), max(revision)) = (200, v_rev)
    from public.world_layout_commits where world_id = v_other_world), 'the newest 200 receipts are kept');

  -- --------------------------------------------------------------------------
  -- 7. Direct writes from clients that have not been reloaded
  -- --------------------------------------------------------------------------
  v_rev := pg_temp.revision(v_world);
  v_statement := 'insert into public.world_placements (id, world_id, space_id, catalog_item_id, '
    || 'tile_x, tile_y, placed_by) values (%L, %L, %L, %L, 9, 9, %L) returning id';
  select * into r from pg_temp.act(v_member,
    format(v_statement, gen_random_uuid(), v_world, v_space, 'lp2_side_table', v_member));
  perform pg_temp.verify(r.error is null and pg_temp.revision(v_world) = v_rev + 1
    and (select layout_revision = v_rev + 1 from public.world_placements where id = r.result::uuid),
    'a direct insert advances the revision: ' || coalesce(r.error, ''));
  perform pg_temp.verify((pg_temp.act(v_member,
    format(v_statement, gen_random_uuid(), v_world, v_space, 'study_desk', v_member))).error
    = 'LAYOUT_RESERVED_ITEM', 'a direct insert cannot pose as an object of the map');
  perform pg_temp.verify((pg_temp.act(v_member,
    format(v_statement, gen_random_uuid(), v_world, v_space, 'a:study_desk', v_member))).error
    = 'LAYOUT_RESERVED_ITEM', 'nor under its key');
  perform pg_temp.verify((pg_temp.act(v_outsider,
    format(v_statement, gen_random_uuid(), v_world, v_space, 'lp2_side_table', v_outsider))).error
    like '%row-level security%', 'outsiders cannot insert directly');
  perform pg_temp.verify((pg_temp.act(v_member,
    format(v_statement, gen_random_uuid(), v_world, v_space, 'lp2_side_table', v_member),
    'authenticated', true)).error like '%row-level security%', 'nor can anonymous accounts');
  v_statement := format('update public.world_placements set layout_revision = 99 where id = %L returning id', v_lamp);
  perform pg_temp.verify((pg_temp.act(v_member, v_statement)).error like 'permission denied%',
    'the stamp cannot be forged');

  select * into r from pg_temp.act(v_member, format(
    'update public.world_placements set variant = %L where id = %L returning host_key', 'white', v_lamp));
  perform pg_temp.verify(r.result = 'u:' || v_table and pg_temp.revision(v_world) = v_rev + 2,
    'recoloring keeps the host');
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, v_rev + 1, jsonb_build_array(
    jsonb_build_object('op', 'furniture.delete', 'id', v_chair))))).error = 'LAYOUT_REVISION_CHANGED',
    'direct writes are noticed by commits');
  perform pg_temp.act(v_member, format('delete from public.world_placements where id = %L returning id', v_table));
  perform pg_temp.verify((select host_key is null and host_x is null and (tile_x, tile_y) = (20, 24)
      and layout_revision > v_rev + 2 from public.world_placements where id = v_lamp)
    and pg_temp.revision(v_world) > v_rev + 2, 'a direct delete leaves the guest behind, without a host');
  perform pg_temp.act(v_owner, pg_temp.commit_sql(v_world, pg_temp.revision(v_world), jsonb_build_array(
    pg_temp.insert_op(v_table, 20, 24),
    jsonb_build_object('op', 'furniture.update', 'id', v_lamp) || pg_temp.geometry(20, 24, 'u:' || v_table),
    '{"op": "object.set", "object_id": "desk_lamp", "level_id": "ground", "pos_x": 21, "pos_y": 24, "rotation": 0}'::jsonb
      || jsonb_build_object('host_key', 'u:' || v_table))));
  perform pg_temp.act(v_member, format('update public.world_placements set tile_x = 22 where id = %L returning id', v_lamp));
  perform pg_temp.verify((select (tile_x, host_key, level_id) is not distinct from (22, null::text, null::text)
    from public.world_placements where id = v_lamp), 'a direct move drops what no longer holds');
  perform pg_temp.act(v_member, format('delete from public.world_placements where id = %L returning id', v_table));
  perform pg_temp.verify((select state = 'stored' and host_key is null and revision = pg_temp.revision(v_world)
    from public.world_object_overrides where world_id = v_world and object_id = 'desk_lamp'),
    'an object of the map goes to storage instead of losing its host');
  perform pg_temp.verify((pg_temp.act(v_outsider, format(
    'with gone as (delete from public.world_placements where id = %L returning 1) select count(*) from gone', v_lamp)))
    .result = '0', 'outsiders delete nothing');

  -- --------------------------------------------------------------------------
  -- 8. Objects of the default map: move, store, put back
  -- --------------------------------------------------------------------------
  v_rev := pg_temp.revision(v_world);
  select * into r from pg_temp.act(v_member, pg_temp.commit_sql(v_world, v_rev, '[
    {"op": "object.set", "object_id": "sofa", "level_id": "ground", "pos_x": 24, "pos_y": 25, "rotation": 1, "host_key": null},
    {"op": "object.store", "object_id": "armchair"},
    {"op": "object.default", "object_id": "desk_lamp"}]'));
  perform pg_temp.verify(r.error is null, 'the member rearranges the map: ' || coalesce(r.error, ''));
  perform pg_temp.verify((r.result::jsonb -> 'objects') @> jsonb_build_array(
    jsonb_build_object('object_id', 'sofa', 'state', 'placed', 'pos_x', 24, 'rotation', 1, 'revision', v_rev + 1),
    jsonb_build_object('object_id', 'armchair', 'state', 'stored', 'pos_x', null),
    jsonb_build_object('object_id', 'desk_lamp', 'state', 'default', 'revision', v_rev + 1)),
    'overrides are in the snapshot');

  -- A table, with everything that is on it, is one edit.
  v_rev := pg_temp.revision(v_world);
  select * into r from pg_temp.act(v_owner, pg_temp.commit_sql(v_world, v_rev, jsonb_build_array(
    '{"op": "object.set", "object_id": "study_desk", "level_id": "ground", "pos_x": 9, "pos_y": 20, "rotation": 0, "host_key": null}'::jsonb,
    '{"op": "object.set", "object_id": "mantel_clock", "level_id": "ground", "pos_x": 2, "pos_y": 1, "rotation": 0, "host_key": "a:study_desk"}'::jsonb,
    jsonb_build_object('op', 'furniture.update', 'id', v_lamp) || pg_temp.geometry(9, 20, 'a:study_desk'))));
  perform pg_temp.verify(r.error is null and pg_temp.revision(v_world) = v_rev + 1
    and (select count(*) = 2 from public.world_object_overrides where world_id = v_world and revision = v_rev + 1)
    and (select layout_revision = v_rev + 1 from public.world_placements where id = v_lamp),
    'a table and what is on it move together: ' || coalesce(r.error, ''));
  select * into r from pg_temp.act(v_owner, pg_temp.commit_sql(v_world, v_rev + 1, jsonb_build_array(
    jsonb_build_object('op', 'furniture.update', 'id', v_lamp, 'stored', true),
    '{"op": "object.store", "object_id": "mantel_clock"}'::jsonb,
    '{"op": "object.store", "object_id": "study_desk"}'::jsonb)));
  perform pg_temp.verify(r.error is null
    and (select bool_and(state = 'stored' and host_key is null and pos_x is null) and count(*) = 2
      from public.world_object_overrides where world_id = v_world and object_id in ('study_desk', 'mantel_clock'))
    and (select stored and host_key is null from public.world_placements where id = v_lamp),
    'and are put away together: ' || coalesce(r.error, ''));
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, v_rev + 2, '[{"op": "object.set",
    "object_id": "mantel_clock", "level_id": "ground", "pos_x": 2, "pos_y": 1, "rotation": 0, "host_key": "a:study_desk"}]'))).error
    = 'LAYOUT_HOST_UNAVAILABLE', 'nothing is put on a table that is in storage');
  -- Taking back that something was removed from storage.
  select * into r from pg_temp.act(v_owner, pg_temp.commit_sql(v_world, v_rev + 2, jsonb_build_array(
    pg_temp.insert_op(v_vase, 1, 1), jsonb_build_object('op', 'furniture.update', 'id', v_vase, 'stored', true),
    jsonb_build_object('op', 'furniture.update', 'id', v_lamp, 'stored', false) || pg_temp.geometry(9, 9),
    '{"op": "object.default", "object_id": "study_desk"}'::jsonb,
    '{"op": "object.default", "object_id": "mantel_clock"}'::jsonb)));
  perform pg_temp.verify(r.error is null and (select stored from public.world_placements where id = v_vase)
    and (select not stored from public.world_placements where id = v_lamp),
    'furniture can go straight into storage: ' || coalesce(r.error, ''));
  v_rev := v_rev + 2;
  foreach v_json in array array[
    '[{"op": "object.set", "object_id": "entrance_arch", "level_id": "ground", "pos_x": 1, "pos_y": 1, "rotation": 0, "host_key": null}]'::jsonb,
    '[{"op": "object.store", "object_id": "main_staircase"}]'::jsonb,
    '[{"op": "object.store", "object_id": "shell_walls"}]'::jsonb]
  loop
    perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, v_rev + 1, v_json))).error
      = 'LAYOUT_OBJECT_LOCKED', 'fixed: ' || v_json::text);
  end loop;
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, v_rev + 1,
    '[{"op": "object.store", "object_id": "spaceship"}]'))).error = 'LAYOUT_OBJECT_UNKNOWN', 'unknown objects');

  -- --------------------------------------------------------------------------
  -- 9. Deleting forever
  -- --------------------------------------------------------------------------
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.delete_sql(v_world, 'study_desk', 0, '{}'), p.role)).error
    like 'permission denied for function%', 'only players can delete forever, not ' || p.role)
  from unnest(array['anon', 'service_role']) as p (role);

  perform pg_temp.act(v_owner, pg_temp.commit_sql(v_world, pg_temp.revision(v_world), jsonb_build_array(
    jsonb_build_object('op', 'furniture.update', 'id', v_chair) || pg_temp.geometry(9, 6, 'a:study_desk'),
    '{"op": "object.set", "object_id": "study_desk", "level_id": "mezzanine", "pos_x": 9, "pos_y": 6, "rotation": 0, "host_key": null}'::jsonb)));
  perform pg_temp.act(v_owner, pg_temp.commit_sql(v_world_b, 0,
    '[{"op": "object.set", "object_id": "study_desk", "level_id": "mezzanine", "pos_x": 3, "pos_y": 3, "rotation": 0, "host_key": null}]'));
  v_rev := pg_temp.revision(v_world);
  v_n := pg_temp.revision(v_world_b);
  perform pg_temp.verify((pg_temp.act(v_outsider, pg_temp.delete_sql(v_world, 'study_desk', v_rev, '{}'))).error
    = 'FORBIDDEN', 'outsiders cannot delete');
  perform pg_temp.verify((pg_temp.act(v_member, pg_temp.delete_sql(v_world, 'study_desk', v_rev, '{}'),
    'authenticated', true)).error = 'AUTH_REQUIRED', 'anonymous accounts cannot delete');
  perform pg_temp.verify((pg_temp.act(v_member, pg_temp.delete_sql(v_world, o.id, 0, '{}'))).error
    = 'LAYOUT_OBJECT_LOCKED', 'fixed objects cannot be deleted: ' || o.id)
  from unnest(array['entrance_arch', 'shell_walls', 'main_staircase', 'lounge_steps', 'lounge_platform']) as o (id);
  perform pg_temp.verify((pg_temp.act(v_member, pg_temp.delete_sql(v_world, 'study_desk', v_rev - 1,
    array['a:desk_lamp', 'a:desk_papers', 'u:' || v_chair]))).error = 'LAYOUT_CONFLICT',
    'asks again if the object was moved meanwhile');
  perform pg_temp.verify((pg_temp.act(v_member, pg_temp.delete_sql(v_world, 'study_desk', v_rev,
    array['a:desk_lamp', 'a:desk_papers']))).error = 'LAYOUT_CONFLICT',
    'asks again if something was put on it meanwhile');
  perform pg_temp.verify(not exists (select 1 from public.space_layout_tombstones), 'nothing is deleted so far');

  v_mutation := gen_random_uuid();
  v_statement := pg_temp.delete_sql(v_world, 'study_desk', v_rev,
    array['u:' || v_chair, 'a:desk_papers', 'a:desk_lamp'], v_mutation);
  select * into r from pg_temp.act(v_member, v_statement);
  v_json := r.result::jsonb;
  perform pg_temp.verify(r.error is null and v_json -> 'deleted_object_ids' = '["study_desk"]'
    and (v_json ->> 'committed_revision')::bigint = v_rev + 1, 'a member deletes the desk: ' || coalesce(r.error, ''));
  perform pg_temp.verify((select deleted_by = v_member and space_id = v_space from public.space_layout_tombstones),
    'one tombstone, for the space');
  perform pg_temp.verify((select stored and host_key is null and layout_revision = v_rev + 1
    from public.world_placements where id = v_chair), 'furniture on it goes to storage');
  perform pg_temp.verify((select count(*) = 4 from public.world_object_overrides
    where object_id in ('desk_lamp', 'desk_papers') and state = 'stored' and space_id = v_space),
    'its lamp and papers go to storage in both worlds');
  perform pg_temp.verify(not exists (select 1 from public.world_object_overrides where object_id = 'study_desk')
    and pg_temp.revision(v_world_b) = v_n + 1, 'its position is forgotten everywhere, and both worlds hear about it');

  select * into r from pg_temp.act(v_member, v_statement);
  perform pg_temp.verify(r.error is null and (r.result::jsonb ->> 'committed_revision')::bigint = v_rev + 1,
    'a retry succeeds');
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.delete_sql(v_world, 'study_desk', 0, '{}'))).error is null
    and (select count(*) = 1 from public.space_layout_tombstones) and pg_temp.revision(v_world) = v_rev + 1,
    'the partner deleting the same thing succeeds without a second tombstone');
  perform pg_temp.verify((pg_temp.act(v_member, pg_temp.delete_sql(v_world, 'fireplace', 0,
    array['a:mantel_art', 'a:mantel_candles', 'a:mantel_clock'], v_mutation))).error = 'LAYOUT_MUTATION_REUSED',
    'a deletion cannot be redirected by reusing its id');

  -- --------------------------------------------------------------------------
  -- 10. Nothing brings it back
  -- --------------------------------------------------------------------------
  foreach v_json in array array[
    '[{"op": "object.set", "object_id": "study_desk", "level_id": "ground", "pos_x": 9, "pos_y": 6, "rotation": 0, "host_key": null}]'::jsonb,
    '[{"op": "object.store", "object_id": "study_desk"}]'::jsonb,
    '[{"op": "object.default", "object_id": "study_desk"}]'::jsonb]
  loop
    perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(w.id, pg_temp.revision(w.id), v_json))).error
      = 'LAYOUT_OBJECT_DELETED', 'stays deleted: ' || v_json::text)
    from unnest(array[v_world, v_world_b]) as w (id);
  end loop;
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, v_rev + 1, jsonb_build_array(
    jsonb_build_object('op', 'furniture.update', 'id', v_lamp) || pg_temp.geometry(9, 6, 'a:study_desk')))))
    .error = 'LAYOUT_HOST_UNAVAILABLE', 'nothing can stand on it any more');

  -- The roles that go around row-level security, and the owner of the table.
  foreach v_name in array array['service_role', 'postgres'] loop
    foreach v_statement in array array[
      'delete from public.space_layout_tombstones returning 1',
      'update public.space_layout_tombstones set object_id = ''sofa'' returning 1',
      'update public.space_layout_tombstones set deleted_by = null returning 1',
      'update public.space_layout_tombstones set deleted_at = now() - interval ''1 day'' returning 1',
      'truncate public.space_layout_tombstones']
    loop
      perform pg_temp.verify((pg_temp.act(null, v_statement, v_name)).error = 'LAYOUT_TOMBSTONE_IMMUTABLE',
        v_name || ' cannot ' || v_statement);
    end loop;
    perform pg_temp.verify((pg_temp.act(null, format('insert into public.world_object_overrides '
      || '(world_id, space_id, layout_id, object_id, state, revision) values (%L, %L, %L, ''study_desk'', '
      || '''default'', 1) returning 1', v_world, v_space, c_layout), v_name)).error = 'LAYOUT_OBJECT_DELETED',
      v_name || ' cannot write an override for it');
    perform pg_temp.verify((pg_temp.act(null, 'delete from public.layout_objects where object_id = ''study_desk'' '
      || 'returning 1', v_name)).error like '%violates foreign key constraint%', v_name || ' cannot forget the object');
  end loop;
  perform pg_temp.verify((pg_temp.act(v_owner, s.statement)).error like 'permission denied%',
    'clients cannot ' || s.statement)
  from unnest(array['delete from public.space_layout_tombstones',
    'update public.space_layout_tombstones set deleted_by = null',
    'insert into public.space_layout_tombstones (space_id, layout_id, object_id) values (null, null, null)',
    'delete from public.world_object_overrides', 'delete from public.world_layouts',
    'update public.world_layouts set revision = 0', 'select * from public.world_layout_commits']) as s (statement);

  -- A redesign, twice over. Whatever takes its place is gone as well.
  insert into public.layout_objects (layout_id, object_id, replaces_id, movable, deletable) values
    (c_layout, 'test_desk_v2', 'study_desk', true, true), (c_layout, 'test_desk_v3', 'test_desk_v2', true, true),
    (c_layout, 'test_globe', null, true, true);
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, v_rev + 1,
    '[{"op": "object.default", "object_id": "test_desk_v3"}]'))).error = 'LAYOUT_OBJECT_DELETED',
    'a redesign does not bring it back');
  perform pg_temp.verify(((pg_temp.act(v_owner, format('select public.get_world_layout(%L)', v_world))).result::jsonb
    -> 'deleted_object_ids') = '["study_desk", "test_desk_v2", "test_desk_v3"]', 'clients are told about every form of it');
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, v_rev + 1,
    '[{"op": "object.default", "object_id": "test_globe"}]'))).error is null, 'something new may appear');

  -- Older clients: an update of the map locks them out of saving, not of reading.
  update public.layout_definitions set base_version = 2 where layout_id = c_layout;
  v_rev := pg_temp.revision(v_world);
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, v_rev,
    '[{"op": "object.store", "object_id": "sofa"}]', gen_random_uuid(), 1))).error is null,
    'the old version works until somebody has the new one');
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, v_rev + 1,
    '[{"op": "object.default", "object_id": "sofa"}]', gen_random_uuid(), 2))).error is null, 'the new version saves');
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, v_rev + 2,
    '[{"op": "object.store", "object_id": "sofa"}]', gen_random_uuid(), 1))).error = 'LAYOUT_CLIENT_OUTDATED',
    'after which the old one no longer does');

  -- --------------------------------------------------------------------------
  -- 11. What members and others see of the tables
  -- --------------------------------------------------------------------------
  foreach v_name in array array['world_layouts', 'world_object_overrides', 'space_layout_tombstones', 'world_placements']
  loop
    v_statement := format('select count(*) from public.%I where space_id = %L', v_name, v_space);
    perform pg_temp.verify((pg_temp.act(v_owner, v_statement)).result::int > 0, 'the owner reads ' || v_name);
    perform pg_temp.verify((pg_temp.act(v_member, v_statement)).result::int > 0, 'the member reads ' || v_name);
    perform pg_temp.verify((pg_temp.act(v_outsider, v_statement)).result = '0', 'outsiders see nothing of ' || v_name);
    perform pg_temp.verify((pg_temp.act(v_member, v_statement, 'authenticated', true)).result = '0',
      'anonymous accounts see nothing of ' || v_name);
    perform pg_temp.verify((pg_temp.act(null, v_statement, 'anon')).error like 'permission denied%',
      'the anon role cannot read ' || v_name);
  end loop;

  -- --------------------------------------------------------------------------
  -- 12. People, worlds and spaces that go away
  -- --------------------------------------------------------------------------
  v_rev := pg_temp.revision(v_world);
  delete from public.space_members where user_id = v_member;
  perform pg_temp.verify((pg_temp.act(v_member, format('select public.get_world_layout(%L)', v_world))).error
    = 'FORBIDDEN', 'a former member is an outsider');
  delete from auth.users where id = v_member;
  perform pg_temp.verify((select deleted_by is null from public.space_layout_tombstones)
    and pg_temp.revision(v_world) = v_rev, 'a tombstone outlives whoever made it, and that is no edit');
  delete from public.worlds where id = v_world_b;
  perform pg_temp.verify(not exists (select 1 from public.world_layouts where world_id = v_world_b)
    and exists (select 1 from public.space_layout_tombstones), 'a tombstone outlives a world');
  delete from public.worlds where id = v_world;
  insert into public.worlds (id, space_id, slug, title, is_default) values (v_world, v_space, 'again', 'Again', true);
  perform pg_temp.verify(((pg_temp.act(v_owner, format('select public.get_world_layout(%L)', v_world))).result::jsonb
    -> 'deleted_object_ids') ? 'study_desk', 'a new world of the space starts without it');
  perform pg_temp.act(v_owner, pg_temp.commit_sql(v_world, 0, jsonb_build_array(pg_temp.insert_op(v_table, 1, 1))));
  delete from public.spaces where id in (v_space, v_other_space);
  perform pg_temp.verify(not exists (select 1 from public.space_layout_tombstones)
    and not exists (select 1 from public.world_placements where space_id in (v_space, v_other_space))
    and not exists (select 1 from public.world_layouts where space_id in (v_space, v_other_space)),
    'a space takes everything with it');

end;
$test$;

-- ----------------------------------------------------------------------------
-- 13. Deleting forever, in the cases that are easy to forget (023)
-- ----------------------------------------------------------------------------
do $test$
declare
  v_owner uuid := gen_random_uuid();
  v_member uuid := gen_random_uuid();
  v_outsider uuid := gen_random_uuid();
  v_space uuid := gen_random_uuid();
  v_other_space uuid := gen_random_uuid();
  v_world uuid := gen_random_uuid();
  v_quiet_world uuid := gen_random_uuid();
  v_reset uuid := gen_random_uuid();
  v_pin uuid := gen_random_uuid();
  v_item uuid := gen_random_uuid();
  v_sql text;
  v_before jsonb;
  v_plain_world uuid := gen_random_uuid();
  c_layout constant text := 'sunlit-conservatory-coffee-loft';
  v_tea uuid := gen_random_uuid();
  v_vase uuid := gen_random_uuid();
  v_rev bigint;
  v_json jsonb;
  r record;
begin
  insert into auth.users (id) values (v_owner), (v_member), (v_outsider);
  insert into public.profiles (id) values (v_owner), (v_member), (v_outsider);
  insert into public.spaces (id) values (v_space), (v_other_space);
  insert into public.space_members (space_id, user_id, role)
  values (v_space, v_owner, 'owner'), (v_space, v_member, 'member'), (v_other_space, v_outsider, 'owner');
  insert into public.worlds (id, space_id, slug, title, is_default) values
    (v_world, v_space, 'home', 'Home', true), (v_plain_world, v_space, 'annex', 'Annex', false),
    (v_quiet_world, v_space, 'university-coffee-atrium', 'Atrium', false);
  -- Back to the version that has shipped.
  update public.layout_definitions set base_version = 1 where layout_id = c_layout;

  -- Who may not, and what makes no sense.
  perform pg_temp.verify((pg_temp.act(a.uid, pg_temp.delete_sql(a.world, a.object, 0, '{}'), 'authenticated', a.anonymous))
    .error = a.expected, 'refuses with ' || a.expected || ': ' || a.object)
  from (values
    (v_outsider, v_world, 'floor_lamp', false, 'FORBIDDEN'),
    (v_owner, v_world, 'floor_lamp', true, 'AUTH_REQUIRED'),
    (null::uuid, v_world, 'floor_lamp', false, 'AUTH_REQUIRED'),
    (v_owner, gen_random_uuid(), 'floor_lamp', false, 'FORBIDDEN'),
    (v_owner, v_plain_world, 'floor_lamp', false, 'LAYOUT_NOT_AVAILABLE'),
    (v_owner, v_world, 'spaceship', false, 'LAYOUT_OBJECT_UNKNOWN'),
    (v_owner, v_world, 'loft_fascia', false, 'LAYOUT_OBJECT_LOCKED'),
    (v_owner, v_world, 'floor_edges', false, 'LAYOUT_OBJECT_LOCKED')
  ) as a (uid, world, object, anonymous, expected);
  perform pg_temp.verify((pg_temp.act(v_owner, format('select public.delete_layout_object_permanently(%s)', a.args))).error
    = 'INVALID_LAYOUT_INPUT', 'refuses missing arguments: ' || a.args)
  from (values
    (format('%L, null, 0, ''{}'', %L', v_world, gen_random_uuid())),
    (format('%L, ''floor_lamp'', null, ''{}'', %L', v_world, gen_random_uuid())),
    (format('%L, ''floor_lamp'', 0, null, %L', v_world, gen_random_uuid())),
    (format('%L, ''floor_lamp'', 0, ''{null}'', %L', v_world, gen_random_uuid())),
    (format('%L, ''floor_lamp'', 0, ''{}'', null', v_world))) as a (args);
  perform pg_temp.verify(not exists (select 1 from public.space_layout_tombstones where space_id = v_space)
    and not exists (select 1 from public.world_layouts where space_id = v_space), 'none of that left a trace');

  -- The owner may, and somebody who is looking at an untouched world hears about it.
  select * into r from pg_temp.act(v_owner, pg_temp.delete_sql(v_world, 'floor_lamp', 0, '{}'));
  perform pg_temp.verify(r.error is null and r.result::jsonb -> 'deleted_object_ids' = '["floor_lamp"]'
    and pg_temp.revision(v_world) = 1, 'the owner deletes a lamp: ' || coalesce(r.error, ''));
  perform pg_temp.verify(pg_temp.revision(v_quiet_world) = 1 and pg_temp.revision(v_plain_world) is null,
    'a world without edits has a revision to announce, a world without a map has none');

  -- From storage, where the member has put it first.
  perform pg_temp.act(v_owner, pg_temp.commit_sql(v_world, 1, '[{"op": "object.store", "object_id": "armchair"}]'));
  perform pg_temp.verify((pg_temp.act(v_member, pg_temp.delete_sql(v_world, 'armchair', 0, '{}'))).error
    = 'LAYOUT_CONFLICT', 'storing something is a change to it');
  select * into r from pg_temp.act(v_member, pg_temp.delete_sql(v_world, 'armchair', 2, '{}'));
  perform pg_temp.verify(r.error is null
    and not exists (select 1 from public.world_object_overrides where world_id = v_world and object_id = 'armchair'),
    'the member deletes something out of storage: ' || coalesce(r.error, ''));

  -- Whatever is not allowed into storage does not get there on the back of a table.
  select * into r from pg_temp.act(v_member, pg_temp.commit_sql(v_world, 3, jsonb_build_array(
    '{"op": "object.set", "object_id": "lounge_steps", "level_id": "ground", "pos_x": 0, "pos_y": 0, "rotation": 0, "host_key": "a:coffee_table"}'::jsonb,
    pg_temp.insert_op(v_tea, 6, 6, 'a:coffee_table'))));
  perform pg_temp.verify(r.error is null, 'the steps end up on a table: ' || coalesce(r.error, ''));
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.delete_sql(v_world, 'coffee_table', 0,
    array['a:coffee_table_tea', 'a:lounge_steps', 'u:' || v_tea]))).error is null, 'the table goes');
  perform pg_temp.verify((select jsonb_object_agg(object_id, state) from public.world_object_overrides where world_id = v_world)
    = '{"coffee_table_tea": "stored", "lounge_steps": "default"}', 'the steps are back in their own place');
  perform pg_temp.verify((select stored and host_key is null and (tile_x, tile_y) = (6, 6) and variant = 'oak'
    from public.world_placements where id = v_tea), 'furniture is kept with all that it was');

  -- An older client deletes what a newer one already shows as something else.
  insert into public.layout_objects (layout_id, object_id, replaces_id, movable, deletable) values
    (c_layout, 'test_round_v2', 'round_table', true, true), (c_layout, 'test_wall', 'blue_planter', true, false);
  v_rev := pg_temp.revision(v_world);
  select * into r from pg_temp.act(v_member, pg_temp.commit_sql(v_world, v_rev, jsonb_build_array(
    '{"op": "object.set", "object_id": "test_round_v2", "level_id": "ground", "pos_x": 9, "pos_y": 20, "rotation": 0, "host_key": null}'::jsonb,
    '{"op": "object.set", "object_id": "mantel_clock", "level_id": "ground", "pos_x": 0, "pos_y": 0, "rotation": 0, "host_key": "a:test_round_v2"}'::jsonb,
    pg_temp.insert_op(v_vase, 9, 20, 'a:test_round_v2'))));
  perform pg_temp.verify(r.error is null, 'the new table is in use: ' || coalesce(r.error, ''));
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.delete_sql(v_world, 'round_table', 0,
    array['a:round_table_tea']))).error = 'LAYOUT_CONFLICT', 'moving the new form is a change to the old one');
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.delete_sql(v_world, 'round_table', v_rev + 1,
    array['a:round_table_tea']))).error = 'LAYOUT_CONFLICT', 'and so is using it');
  select * into r from pg_temp.act(v_owner, pg_temp.delete_sql(v_world, 'round_table', v_rev + 1,
    array['a:mantel_clock', 'a:round_table_tea', 'u:' || v_vase]));
  perform pg_temp.verify(r.error is null and r.result::jsonb -> 'deleted_object_ids'
    = '["armchair", "coffee_table", "floor_lamp", "round_table", "test_round_v2"]',
    'both forms are gone: ' || coalesce(r.error, r.result));
  perform pg_temp.verify(not exists (select 1 from public.world_object_overrides
      where space_id = v_space and object_id in ('round_table', 'test_round_v2'))
    and not exists (select 1 from public.world_object_overrides where space_id = v_space and host_key is not null)
    and not exists (select 1 from public.world_placements where space_id = v_space and host_key is not null)
    and (select stored from public.world_placements where id = v_vase), 'and nothing is left standing on either');
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, v_rev + 2,
    '[{"op": "object.store", "object_id": "sofa"}]'))).error is null, 'the room can still be edited');
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.delete_sql(v_world, 'blue_planter', 0, '{}'))).error
    = 'LAYOUT_OBJECT_LOCKED', 'nothing is deleted that has become part of the building');

  -- Receipts do not pile up here either.
  update public.world_layouts set revision = 1000 where world_id = v_world;
  insert into public.world_layout_commits (world_id, mutation_id, space_id, revision, actor_id, ops)
  select v_world, gen_random_uuid(), v_space, 700 + n, v_owner, '[]' from generate_series(1, 250) n;
  select * into r from pg_temp.act(v_owner, pg_temp.delete_sql(v_world, 'side_table', 0, '{}'));
  perform pg_temp.verify(r.error is null
    and (select (count(*), max(revision)) = (200, 1001::bigint) from public.world_layout_commits where world_id = v_world),
    'the newest 200 receipts are kept');

  -- Reset is owner-only, even for an authenticated anonymous account.
  perform pg_temp.verify(not has_function_privilege('service_role',
    'public.reset_world_layout(uuid, uuid)', 'EXECUTE'), 'service role cannot reset');
  v_sql := format('select public.reset_world_layout(%L, %L)', v_world, v_reset);
  perform pg_temp.verify((pg_temp.act(v_member, v_sql)).error = 'LAYOUT_OWNER_REQUIRED'
    and (pg_temp.act(v_outsider, v_sql)).error = 'LAYOUT_OWNER_REQUIRED'
    and (pg_temp.act(v_owner, v_sql, 'authenticated', true)).error = 'LAYOUT_OWNER_REQUIRED'
    and (pg_temp.act(null, v_sql, 'anon')).error like 'permission denied%', 'reset access');
  perform pg_temp.verify((pg_temp.act(v_owner, format('select public.reset_world_layout(%L, null)', v_world))).error
    = 'INVALID_LAYOUT_INPUT', 'reset requires a mutation id');

  -- A member can see the pin but cannot move it. Its author still can.
  select * into r from pg_temp.act(v_owner, format(
    'insert into public.map_pinned_notes(id, space_id, user_id, world_x, world_y, text) values (%L,%L,%L,1,2,%L) returning id',
    v_pin, v_space, v_owner, 'test'));
  perform pg_temp.verify(r.error is null, 'create pin: ' || r.error);
  perform pg_temp.verify((pg_temp.act(v_member, format(
    'select count(*) from public.map_pinned_notes where id = %L', v_pin))).result = '1', 'partner sees pin');
  select * into r from pg_temp.act(v_member, format(
    'update public.map_pinned_notes set world_x=3, world_y=4 where id=%L returning id', v_pin));
  perform pg_temp.verify(r.error is null and r.result is null and exists (
    select 1 from public.map_pinned_notes where id=v_pin and world_x=1 and world_y=2), 'partner cannot move pin');
  perform pg_temp.verify((pg_temp.act(v_owner, format(
    'update public.map_pinned_notes set world_x=3, world_y=4 where id=%L returning id', v_pin))).result = v_pin::text,
    'author can move pin');

  v_before := public.world_layout_snapshot(v_quiet_world);
  select * into r from pg_temp.act(v_member, pg_temp.commit_sql(v_world, 1001,
    jsonb_build_array(pg_temp.insert_op(v_item, 12, 20))));
  perform pg_temp.verify(r.error is null, 'place before reset: ' || r.error);
  select layout_revision into v_rev from public.world_placements where id = v_vase;
  select * into r from pg_temp.act(v_owner, v_sql);
  perform pg_temp.verify(r.error is null, 'reset: ' || r.error);
  v_json := r.result::jsonb;
  perform pg_temp.verify(v_json @> '{"revision":1003,"reset_revision":1003,"committed_revision":1003}'
    and public.world_layout_snapshot(v_quiet_world) = v_before, 'only one world advances');
  perform pg_temp.verify(v_json -> 'deleted_object_ids' @> '["floor_lamp","coffee_table","round_table","test_round_v2"]'
    and not exists (select 1 from public.world_object_overrides where world_id=v_world
      and object_id in ('coffee_table','test_round_v2','floor_lamp')), 'tombstones survive reset');
  perform pg_temp.verify(v_json -> 'objects' @> '[{"object_id":"coffee_table_tea","state":"stored"},
    {"object_id":"sofa","state":"default","revision":1003},{"object_id":"square_chair_b","revision":1003}]',
    'restore originals, keep orphans stored and stamp previously untouched objects');
  perform pg_temp.verify((select stored and layout_revision=1003 and host_key is null
      from public.world_placements where id=v_item)
    and (select stored and layout_revision=v_rev from public.world_placements where id=v_vase),
    'newly stored furniture advances and already stored furniture stays unchanged');
  perform pg_temp.verify((pg_temp.act(v_member, pg_temp.delete_sql(v_world, 'square_chair_b', 0, '{}'))).error
    = 'LAYOUT_CONFLICT', 'pre-reset confirmation cannot delete untouched object');
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, 1003,
    '[{"op":"object.store","object_id":"sofa"}]', v_reset))).error = 'LAYOUT_MUTATION_REUSED', 'cannot reuse reset receipt');
  perform pg_temp.verify((pg_temp.act(v_member, pg_temp.commit_sql(v_world, 1003,
    '[{"op":"object.store","object_id":"sofa"}]'))).error is null, 'partner edits after reset');
  select * into r from pg_temp.act(v_owner, v_sql);
  perform pg_temp.verify(r.result::jsonb @> '{"revision":1004,"committed_revision":1003,"reset_revision":1003,
    "objects":[{"object_id":"sofa","state":"stored"}]}', 'retry preserves subsequent edits');

  -- A large stroke has one receipt, and cannot be partially applied.
  select jsonb_build_array(jsonb_build_object('op','surfaces.set','changes',
    jsonb_object_agg(format('f:ground:%s:%s', 1+n%20, 1+n/20), 'oak')))
    into v_json from generate_series(0,199) n;
  select * into r from pg_temp.act(v_member, pg_temp.commit_sql(v_world, 1004, v_json));
  perform pg_temp.verify(r.error is null and r.result::jsonb @> '{"revision":1005,
    "surfaces":{"f:ground:20:10":{"value":"oak","revision":1005}},"deleted_object_ids":["floor_lamp"]}'
    and (select count(*)=200 from public.world_surface_overrides where world_id=v_world),
    'one stroke, one revision: ' || r.error);
  perform pg_temp.verify((pg_temp.act(v_member, pg_temp.commit_sql(v_world, 1005,
    '[{"op":"surfaces.set","changes":{"f:ground:1:1":null,"f:ground:2:1":"hidden"}}]'))).error
    = 'INVALID_LAYOUT_INPUT', 'reject entire invalid stroke');
  select * into r from pg_temp.act(v_owner, pg_temp.commit_sql(v_world, 1005,
    '[{"op":"object.store","object_id":"railing_east_0"}]'));
  perform pg_temp.verify(r.result::jsonb @> '{"objects":[{"object_id":"railing_east_0","state":"stored","revision":1006}],
    "surfaces":{"f:ground:1:1":{"value":"oak"}}}', 'edge and floor share snapshot');
  select * into r from pg_temp.act(v_owner, format('select public.reset_world_layout(%L, gen_random_uuid())', v_world));
  perform pg_temp.verify(r.result::jsonb -> 'surfaces' = '{}'::jsonb and r.result::jsonb @>
    '{"reset_revision":1007,"deleted_object_ids":["floor_lamp"]}', 'reset clears surfaces only');

  -- LIT-164 (026_layout_structure.sql): platform overrides, movable stairs/steps, support columns, and reset.
  perform pg_temp.verify(
    not has_any_column_privilege('authenticated', 'public.world_platform_overrides', 'SELECT, INSERT, UPDATE, REFERENCES')
      and not has_any_column_privilege('anon', 'public.world_platform_overrides', 'SELECT, INSERT, UPDATE'),
    'clients have no direct access to world_platform_overrides');

  -- Atomic commit combining platform.set with moving lounge_steps and main_staircase.
  select * into r from pg_temp.act(v_member, pg_temp.commit_sql(v_world, 1007,
    ('[{"op":"platform.set","changes":{"p:16:25":"lounge","p:16:26":"lounge","p:16:27":"lounge",' ||
     '"p:16:28":"lounge","p:16:29":"lounge","p:16:30":"lounge",' ||
     '"p:16:31":"lounge","p:16:32":"lounge","p:16:33":"lounge","p:8:22":"ground"}},' ||
     '{"op":"object.set","object_id":"lounge_steps","level_id":"lounge","pos_x":17,"pos_y":25,"rotation":0,"host_key":null},' ||
     '{"op":"object.set","object_id":"main_staircase","level_id":"ground","pos_x":16,"pos_y":4,"rotation":1,"host_key":null}]')::jsonb));
  perform pg_temp.verify(r.error is null and r.result::jsonb @>
    ('{"revision":1008,"platforms":{"p:16:25":{"value":"lounge","revision":1008},"p:8:22":{"value":"ground","revision":1008}},' ||
     '"objects":[{"object_id":"lounge_steps","state":"placed","pos_x":17,"pos_y":25,"rotation":0},' ||
     '{"object_id":"main_staircase","state":"placed","pos_x":16,"pos_y":4,"rotation":1}]}')::jsonb,
    'atomic platform + stairs + steps commit: ' || coalesce(r.error, '<ok>'));

  -- Invalid platform keys/values are rejected atomically.
  perform pg_temp.verify((pg_temp.act(v_member, pg_temp.commit_sql(v_world, 1008,
    '[{"op":"platform.set","changes":{"p:20:25":"lounge"}}]'))) .error = 'INVALID_LAYOUT_INPUT',
    'reject out-of-bounds platform x');
  perform pg_temp.verify((pg_temp.act(v_member, pg_temp.commit_sql(v_world, 1008,
    '[{"op":"platform.set","changes":{"p:10:16":"lounge"}}]'))) .error = 'INVALID_LAYOUT_INPUT',
    'reject out-of-bounds platform y');
  perform pg_temp.verify((pg_temp.act(v_member, pg_temp.commit_sql(v_world, 1008,
    '[{"op":"platform.set","changes":{"p:16:25":"mezzanine"}}]'))) .error = 'INVALID_LAYOUT_INPUT',
    'reject invalid platform value');
  perform pg_temp.verify((pg_temp.act(v_member, pg_temp.commit_sql(v_world, 1008,
    '[{"op":"platform.set","changes":{"p:16:25":123}}]'))) .error = 'INVALID_LAYOUT_INPUT',
    'reject non-string platform value');
  perform pg_temp.verify((pg_temp.act(v_member, pg_temp.commit_sql(v_world, 1008,
    '[{"op":"platform.set","changes":{}}]'))) .error = 'INVALID_LAYOUT_INPUT',
    'reject empty platform changes');

  -- Last routes cannot be stored or deleted; support columns can be moved, stored, and permanently deleted.
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, 1008,
    '[{"op":"object.store","object_id":"lounge_steps"}]'))).error = 'LAYOUT_OBJECT_LOCKED',
    'lounge_steps cannot be stored');
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, 1008,
    '[{"op":"object.set","object_id":"column_0","level_id":"ground","pos_x":10,"pos_y":10,"rotation":0,"host_key":null}]'))).error is null,
    'column_0 can move');
  select * into r from pg_temp.act(v_member, pg_temp.delete_sql(v_world, 'column_0', 1009, '{}'));
  perform pg_temp.verify(r.error is null and r.result::jsonb -> 'deleted_object_ids' @> '["column_0"]',
    'column_0 can be permanently deleted: ' || r.error);
  perform pg_temp.verify((pg_temp.act(v_owner, pg_temp.commit_sql(v_world, 1010,
    '[{"op":"object.set","object_id":"column_0","level_id":"ground","pos_x":10,"pos_y":10,"rotation":0,"host_key":null}]'))).error
    = 'LAYOUT_OBJECT_DELETED', 'deleted column_0 cannot be revived');

  -- Owner reset clears platform overrides and restores stairs/steps, while preserving deleted column_0.
  select * into r from pg_temp.act(v_owner, format('select public.reset_world_layout(%L, gen_random_uuid())', v_world));
  perform pg_temp.verify(r.error is null
    and r.result::jsonb -> 'platforms' = '{}'::jsonb
    and r.result::jsonb @> '{"reset_revision":1011,"deleted_object_ids":["column_0","floor_lamp"]}'
    and r.result::jsonb -> 'objects' @> '[{"object_id":"main_staircase","state":"default","revision":1011},{"object_id":"lounge_steps","state":"default","revision":1011}]'
    and not exists (select 1 from public.world_platform_overrides where world_id = v_world)
    and not exists (select 1 from public.world_object_overrides where world_id = v_world and object_id = 'column_0'),
    'reset clears platforms and structure moves while keeping tombstones: ' || r.error);

  raise notice 'ALL WORLD_LAYOUTS_SQL_ASSERTIONS_PASSED';
end;
$test$;

rollback;
