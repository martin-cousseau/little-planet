-- ============================================================================
-- 026_layout_structure.sql
-- LIT-164: Lets players reshape the stairs, the lounge steps, the platform below
-- them and the columns, and leaves every write to the server.
--
--   Stairs, steps  Use the operations that objects have had since 020. The registry
--   and columns    keeps the stairs and steps out of storage and from being deleted.
--   Platform       public.world_platform_overrides, one row for each raised or lowered
--                  tile. `platform.set` changes them, alone or along with the steps.
--   Writes         Go through public.write_world_layout, which only the service role
--                  may call. PostgreSQL does not know the floor plan, so a member who
--                  called the functions directly could leave a room without a way
--                  upstairs. The server previews each change, looks at the rooms that
--                  come out of it, and has exactly those saved. Who may change what is
--                  still decided here, by the functions from 020, 023 and 024.
--   Old tabs       Direct writes to world_placements keep working (see 020).
--
-- Deploy the application first: it works with and without this file. An older one
-- cannot write any more once this has been applied, but can still read.
--
-- Needs 020, 023, 024 and 025. Running any of those again opens the functions for
-- members again, until this file is run after it. Safe to run more than once. There
-- is no BEGIN/COMMIT, so that it also runs within the transaction of a migration runner.
-- ============================================================================

do $check$
begin
  if to_regprocedure('public.delete_layout_object_permanently(uuid, text, bigint, text[], uuid)') is null
    or to_regprocedure('public.reset_world_layout(uuid, uuid)') is null
    or to_regclass('public.world_surface_overrides') is null
  then
    raise exception 'Apply 020, 023, 024 and 025 before 026_layout_structure.sql.';
  end if;
end;
$check$;

-- Null means that a tile was put back. The row stays, so that its revision
-- still tells of a conflict with an older edit.
create table if not exists public.world_platform_overrides (
  world_id uuid not null references public.world_layouts(world_id) on delete cascade,
  key text not null,
  value text,
  revision bigint not null check (revision > 0),
  primary key (world_id, key),
  check (
    key ~ '^p:([1-9]|1[0-9]):(1[7-9]|2[0-9]|3[0-3])$'
      and (value is null or value in ('lounge', 'ground'))
  )
);
alter table public.world_platform_overrides enable row level security;
revoke all on public.world_platform_overrides from public, anon, authenticated, service_role;

-- Preserve the private snapshot and the existing locking protocol.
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
    'reset_revision', coalesce(l.reset_revision, 0),
    'surfaces', coalesce((
      select pg_catalog.jsonb_object_agg(s.key,
        pg_catalog.jsonb_build_object('value', s.value, 'revision', s.revision))
      from public.world_surface_overrides s where s.world_id = w.id
    ), '{}'::jsonb),
    'platforms', coalesce((
      select pg_catalog.jsonb_object_agg(p.key,
        pg_catalog.jsonb_build_object('value', p.value, 'revision', p.revision))
      from public.world_platform_overrides p where p.world_id = w.id
    ), '{}'::jsonb),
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
  v_work_ops jsonb := p_ops;
  v_client_count integer;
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
  -- Keep the original request for idempotent retries. Include repairs
  -- in the same placement lock set, but count only the player's edits
  -- for the operation limit and the single-stroke paint rule.
  v_client_count := pg_catalog.jsonb_array_length(p_ops);
  if p_ops->0->>'op' = 'geometry.recover' then
    if pg_catalog.jsonb_typeof(p_ops->0->'changes') is distinct from 'array' then
      raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
    end if;
    v_work_ops := (p_ops->0->'changes') || (p_ops - 0);
    v_client_count := v_client_count - 1;
  end if;
  if v_client_count not between 1 and c_max_ops then
    raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
  end if;

  -- See the lock order at the top of 020. Whoever holds one of these rows is about to
  -- change the revision, so the caller has to look again anyway.
  begin
    perform 1
    from public.world_placements p
    where p.world_id = p_world_id
      and p.id::text in (
        select o.value ->> 'id' from pg_catalog.jsonb_array_elements(v_work_ops) as o (value)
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
    from pg_catalog.jsonb_array_elements(v_work_ops) with ordinality as o (value, position)
    order by o.position
  loop
    if pg_catalog.jsonb_typeof(v_op) <> 'object' then
      raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
    end if;
    v_kind := v_op ->> 'op';
    v_allowed := case v_kind
      when 'surfaces.set' then array['op', 'changes']
      when 'platform.set' then array['op', 'changes']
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

    -- A floor-paint stroke is one operation regardless of its area.
    if v_kind = 'surfaces.set' then
      if v_client_count <> 1
        or pg_catalog.jsonb_typeof(v_op -> 'changes') is distinct from 'object' then
        raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
      end if;
      if (select pg_catalog.count(*) from pg_catalog.jsonb_each(v_op -> 'changes')) not between 1 and 2048
        or (select pg_catalog.count(distinct pg_catalog.split_part(k, ':', 2))
            from pg_catalog.jsonb_object_keys(v_op -> 'changes') as keys(k)) <> 1 then
        raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
      end if;
      begin
        insert into public.world_surface_overrides (world_id, key, value, revision)
        select p_world_id, c.key, c.value, v_revision
        from pg_catalog.jsonb_each_text(v_op -> 'changes') c
        on conflict (world_id, key) do update
          set value = excluded.value, revision = excluded.revision;
      exception when check_violation then
        raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
      end;
      continue;
    end if;

    -- Platform cell overrides can travel alone or atomically with lounge_steps.
    if v_kind = 'platform.set' then
      if pg_catalog.jsonb_typeof(v_op -> 'changes') is distinct from 'object' then
        raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
      end if;
      if (select pg_catalog.count(*) from pg_catalog.jsonb_each(v_op -> 'changes')) not between 1 and 323
        or exists (
          select 1 from pg_catalog.jsonb_each(v_op -> 'changes') c
          where pg_catalog.jsonb_typeof(c.value) not in ('null', 'string')
        ) then
        raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
      end if;
      begin
        insert into public.world_platform_overrides (world_id, key, value, revision)
        select p_world_id, c.key, c.value, v_revision
        from pg_catalog.jsonb_each_text(v_op -> 'changes') c
        on conflict (world_id, key) do update
          set value = excluded.value, revision = excluded.revision;
      exception when check_violation then
        raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
      end;
      continue;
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

create or replace function public.reset_world_layout(
  p_world_id uuid,
  p_mutation_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c_keep_commits constant integer := 200;
  c_ops constant jsonb := '[{"op": "layout.reset"}]';
  v_uid constant uuid := (select auth.uid());
  v_space_id uuid;
  v_layout_id text;
  v_header public.world_layouts%rowtype;
  v_commit public.world_layout_commits%rowtype;
  v_revision bigint;
begin
  if v_uid is null
    or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true'
    or not exists (
      select 1
      from public.worlds w
      join public.space_members m
        on m.space_id = w.space_id and m.user_id = v_uid and m.role = 'owner'
      where w.id = p_world_id
    )
  then
    raise exception 'LAYOUT_OWNER_REQUIRED' using errcode = '42501';
  end if;

  select l.space_id, l.layout_id into v_space_id, v_layout_id
  from public.lock_world_layout(p_world_id) l;
  if p_mutation_id is null then
    raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
  end if;

  select * into strict v_header
  from public.world_layouts l
  where l.world_id = p_world_id
  for update;

  select * into v_commit
  from public.world_layout_commits c
  where c.world_id = p_world_id and c.mutation_id = p_mutation_id;
  if found then
    if v_commit.actor_id is distinct from v_uid or v_commit.ops is distinct from c_ops then
      raise exception 'LAYOUT_MUTATION_REUSED' using errcode = 'P0001';
    end if;
    return public.world_layout_snapshot(p_world_id)
      || pg_catalog.jsonb_build_object('committed_revision', v_commit.revision);
  end if;

  begin
    perform 1
    from public.world_placements p
    where p.world_id = p_world_id
    order by p.id
    for update nowait;
  exception when lock_not_available then
    raise exception 'LAYOUT_REVISION_CHANGED' using errcode = 'P0001';
  end;

  v_revision := v_header.revision + 1;

  with gone as (
    select object_id from public.deleted_layout_objects(v_space_id, v_layout_id) as g(object_id)
  )
  insert into public.world_object_overrides
    (world_id, space_id, layout_id, object_id, state, revision, updated_by)
  select p_world_id, v_space_id, v_layout_id, c.object_id,
    case when c.default_host_id in (select object_id from gone) then 'stored' else 'default' end,
    v_revision, v_uid
  from public.layout_objects c
  where c.layout_id = v_layout_id and c.movable
    and c.object_id not in (select object_id from gone)
  on conflict (world_id, object_id) do update
    set state = excluded.state, level_id = null, pos_x = null, pos_y = null, rotation = null,
      host_key = null, revision = excluded.revision, updated_by = excluded.updated_by;

  -- Missing surface and platform cells now inherit reset_revision.
  delete from public.world_surface_overrides where world_id = p_world_id;
  delete from public.world_platform_overrides where world_id = p_world_id;

  perform pg_catalog.set_config('little_planet.layout_writer', p_world_id::text, true);
  update public.world_placements p
  set stored = true, host_key = null, host_x = null, host_y = null, layout_revision = v_revision
  where p.world_id = p_world_id and not p.stored;
  perform pg_catalog.set_config('little_planet.layout_writer', '', true);

  perform public.assert_world_layout_hosts(p_world_id, v_space_id, v_layout_id);

  update public.world_layouts l
  set revision = v_revision, reset_revision = v_revision, updated_at = pg_catalog.now()
  where l.world_id = p_world_id;

  insert into public.world_layout_commits (world_id, mutation_id, space_id, revision, actor_id, ops)
  values (p_world_id, p_mutation_id, v_space_id, v_revision, v_uid, c_ops);
  delete from public.world_layout_commits c
  where c.world_id = p_world_id
    and c.revision <= (
      select k.revision from public.world_layout_commits k
      where k.world_id = p_world_id
      order by k.revision desc
      offset c_keep_commits limit 1
    );

  return public.world_layout_snapshot(p_world_id)
    || pg_catalog.jsonb_build_object('committed_revision', v_revision);
end;
$$;

-- Nobody calls these directly any more, not even the service role.
revoke all on function
  public.apply_world_layout_ops(uuid, bigint, uuid, integer, jsonb),
  public.delete_layout_object_permanently(uuid, text, bigint, text[], uuid),
  public.reset_world_layout(uuid, uuid)
  from public, anon, authenticated, service_role;

-- What has to be the same in a preview and in the result that is saved, which is
-- everything but the time. That includes revisions, tombstones and the other rooms.
create or replace function public.layout_comparison(p_rooms jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_agg(
    pg_catalog.jsonb_set(r.room, '{furniture}', coalesce((
      select pg_catalog.jsonb_agg(f.item - 'updated_at' order by f.item ->> 'id')
      from pg_catalog.jsonb_array_elements(r.room -> 'furniture') as f (item)
    ), '[]'::jsonb))
    order by r.room ->> 'world_id')
  from pg_catalog.jsonb_array_elements(p_rooms) as r (room)
$$;
revoke all on function public.layout_comparison(jsonb)
  from public, anon, authenticated, service_role;

-- Runs one of the three functions above in the name of p_actor, and returns the
-- snapshots of all rooms that it changes, that of p_world_id first.
--
-- Without p_approved, nothing is saved: everything is rolled back, including receipts
-- and tombstones, and no lock is held while the server looks at the result. With it, the
-- change is made again and has to give exactly the approved rooms. Otherwise somebody
-- was faster, and LAYOUT_REVISION_CHANGED has the server start over.
--
-- p_actor has to come from Supabase Auth, which the server asks who the access token
-- belongs to. Membership and ownership are checked for that player as always.
create or replace function public.write_world_layout(
  p_actor uuid,
  p_action text,
  p_request jsonb,
  p_approved jsonb default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_world_id constant uuid := (p_request ->> 'p_world_id')::uuid;
  v_mutation_id constant uuid := (p_request ->> 'p_mutation_id')::uuid;
  v_sub constant text := pg_catalog.current_setting('request.jwt.claim.sub', true);
  v_claims constant text := pg_catalog.current_setting('request.jwt.claims', true);
  v_result jsonb;
  v_rooms jsonb;
begin
  -- For auth.uid() in the functions below. The caller gets its own claims back at the end.
  perform pg_catalog.set_config('request.jwt.claim.sub', coalesce(p_actor::text, ''), true);
  perform pg_catalog.set_config('request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', p_actor, 'role', 'authenticated')::text, true);

  begin
    case p_action
      when 'apply_world_layout_ops' then
        v_result := public.apply_world_layout_ops(
          v_world_id,
          (p_request ->> 'p_expected_revision')::bigint,
          v_mutation_id,
          (p_request ->> 'p_base_version')::integer,
          p_request -> 'p_ops');
      when 'reset_world_layout' then
        v_result := public.reset_world_layout(v_world_id, v_mutation_id);
      when 'delete_layout_object_permanently' then
        v_result := public.delete_layout_object_permanently(
          v_world_id,
          p_request ->> 'p_object_id',
          (p_request ->> 'p_expected_object_revision')::bigint,
          array(select pg_catalog.jsonb_array_elements_text(p_request -> 'p_expected_child_keys')),
          v_mutation_id);
      else
        raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
    end case;

    v_rooms := pg_catalog.jsonb_build_array(v_result);
    -- Only a deletion reaches beyond its own world.
    if p_action = 'delete_layout_object_permanently' then
      select v_rooms || coalesce(pg_catalog.jsonb_agg(
        public.world_layout_snapshot(l.world_id) || '{"committed_revision": null}'::jsonb
        order by l.world_id), '[]'::jsonb)
      into v_rooms
      from public.world_layouts l
      where l.space_id = (v_result ->> 'space_id')::uuid
        and l.layout_id = v_result ->> 'layout_id'
        and l.world_id <> v_world_id;
    end if;

    if p_approved is null or pg_catalog.jsonb_typeof(p_approved) = 'null' then
      raise sqlstate 'LP026';
    end if;
    if public.layout_comparison(v_rooms) is distinct from public.layout_comparison(p_approved) then
      raise exception 'LAYOUT_REVISION_CHANGED' using errcode = 'P0001';
    end if;
  exception when sqlstate 'LP026' then
    -- The end of a preview. Variables keep their values when the rest is rolled back.
    null;
  end;

  perform pg_catalog.set_config('request.jwt.claim.sub', coalesce(v_sub, ''), true);
  perform pg_catalog.set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  return v_rooms;
end;
$$;

revoke all on function public.write_world_layout(uuid, text, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.write_world_layout(uuid, text, jsonb, jsonb)
  to service_role;
