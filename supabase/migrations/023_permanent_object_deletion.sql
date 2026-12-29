-- ============================================================================
-- 023_permanent_object_deletion.sql
-- LIT-161: Lets the members of a space delete an object of the default map
-- forever, now that there is an interface that asks them first.
--
--   Who      Every verified member of the space, the owner and the partner alike.
--            Outsiders, anonymous accounts and the service role stay locked out.
--   What     public.delete_layout_object_permanently, which 020 defined and
--            granted to nobody. Its signature stays the same. Compared to 020:
--              * Whatever has already taken the object's place goes with it, along
--                with its position and what stands on it. Otherwise a room could
--                be left with things on a table that nobody can see any more, and
--                every later edit to that room would be refused.
--              * Nothing is deleted if that would take a fixed object along, and
--                a fixed object that stood on it goes back to its own place
--                instead of to storage, where it must never be.
--              * Every world of the space hears about it, also one that nobody
--                has changed so far.
--              * The commit log is trimmed here too.
--   For good Tombstones stay append-only (020). Nothing here takes one back.
--
-- Needs 020. Safe to run more than once. There is no BEGIN/COMMIT, so that it also
-- runs within the transaction of a migration runner. The grant comes last: a run
-- that stops halfway leaves deletion closed. Running 020 again closes it as well,
-- until this file is run again.
-- ============================================================================

do $check$
begin
  if to_regclass('public.space_layout_tombstones') is null
    or to_regprocedure('public.lock_world_layout(uuid)') is null
    or to_regprocedure('public.delete_layout_object_permanently(uuid, text, bigint, text[], uuid)') is null
  then
    raise exception 'Apply 020_world_layouts.sql before 023_permanent_object_deletion.sql.';
  end if;
end;
$check$;

-- Deletes an object of the default map forever, for the whole space and in all
-- of its worlds. What stands on it goes to storage: neither objects of the map
-- nor furniture are ever lost along with their host.
--
-- p_expected_object_revision and p_expected_child_keys are what the player was
-- shown before confirming. If either has changed, LAYOUT_CONFLICT has the player
-- asked again. LAYOUT_REVISION_CHANGED only means that somebody is writing right
-- now, and that the same call can be made again. Any error leaves everything as
-- it was.
--
-- Lock order: see the top of 020_world_layouts.sql.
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
  c_keep_commits constant integer := 200;
  v_uid constant uuid := (select auth.uid());
  v_space_id uuid;
  v_layout_id text;
  -- The object, and whatever has taken its place since.
  v_forms text[];
  v_form_keys text[];
  v_world_id uuid;
  v_revision bigint;
  v_result_revision bigint;
  v_child_objects text[];
  v_child_furniture uuid[];
  v_child_keys text[];
begin
  -- Turns away everybody but verified members, and takes the lock of the layout.
  select l.space_id, l.layout_id into v_space_id, v_layout_id
  from public.lock_world_layout(p_world_id) l;
  if p_object_id is null or p_expected_object_revision is null or p_mutation_id is null
    or p_expected_child_keys is null
    or pg_catalog.array_position(p_expected_child_keys, null::text) is not null
  then
    raise exception 'INVALID_LAYOUT_INPUT' using errcode = 'P0001';
  end if;
  if not exists (
    select 1 from public.layout_objects o
    where o.layout_id = v_layout_id and o.object_id = p_object_id
  ) then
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

  with recursive form (object_id) as (
    select p_object_id
    union
    select o.object_id
    from form f
    join public.layout_objects o on o.layout_id = v_layout_id and o.replaces_id = f.object_id
  )
  select pg_catalog.array_agg(f.object_id), pg_catalog.array_agg('a:' || f.object_id)
  into v_forms, v_form_keys
  from form f;

  if exists (
    select 1 from public.layout_objects o
    where o.layout_id = v_layout_id and o.object_id = any (v_forms) and not o.deletable
  ) then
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
    select pg_catalog.max(o.revision) from public.world_object_overrides o
    where o.world_id = p_world_id and o.object_id = any (v_forms)
  ), 0) then
    raise exception 'LAYOUT_CONFLICT' using errcode = 'P0001';
  end if;

  -- A world without edits has no header yet, but somebody may be looking at it.
  insert into public.world_layouts (world_id, space_id, layout_id, base_version)
  select w.id, w.space_id, d.layout_id, d.base_version
  from public.worlds w
  join public.layout_definitions d on d.layout_id = v_layout_id
  where w.space_id = v_space_id and public.layout_id_for_world(w.id) = v_layout_id
  order by w.id
  on conflict on constraint world_layouts_pkey do nothing;
  perform 1
  from public.world_layouts l
  where l.space_id = v_space_id and l.layout_id = v_layout_id
  order by l.world_id
  for update;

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
        when 'placed' then o.host_key = any (v_form_keys)
        when 'default' then c.default_host_id = any (v_forms)
        else false
      end
      and c.object_id <> all (v_forms)
      and c.object_id not in (
        select g.object_id
        from public.deleted_layout_objects(v_space_id, v_layout_id) as g (object_id)
      );

    begin
      perform 1
      from public.world_placements p
      where p.world_id = v_world_id and p.host_key = any (v_form_keys)
      order by p.id
      for update nowait;
    exception when lock_not_available then
      raise exception 'LAYOUT_REVISION_CHANGED' using errcode = 'P0001';
    end;
    select coalesce(pg_catalog.array_agg(p.id), '{}') into v_child_furniture
    from public.world_placements p
    where p.world_id = v_world_id and p.host_key = any (v_form_keys);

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
    select v_world_id, v_space_id, v_layout_id, c.object_id,
      case when c.deletable then 'stored' else 'default' end, v_revision, v_uid
    from public.layout_objects c
    where c.layout_id = v_layout_id and c.object_id = any (v_child_objects)
    on conflict (world_id, object_id) do update
      set state = excluded.state, level_id = null, pos_x = null, pos_y = null, rotation = null,
        host_key = null, revision = excluded.revision, updated_by = excluded.updated_by;

    perform pg_catalog.set_config('little_planet.layout_writer', v_world_id::text, true);
    update public.world_placements p
    set stored = true, host_key = null, host_x = null, host_y = null, layout_revision = v_revision
    where p.id = any (v_child_furniture);
    perform pg_catalog.set_config('little_planet.layout_writer', '', true);

    delete from public.world_object_overrides o
    where o.world_id = v_world_id and o.object_id = any (v_forms);

    insert into public.world_layout_commits
      (world_id, mutation_id, space_id, revision, actor_id, ops)
    values (v_world_id, p_mutation_id, v_space_id, v_revision, v_uid,
      pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('op', 'object.delete', 'object_id', p_object_id)));
    delete from public.world_layout_commits c
    where c.world_id = v_world_id
      and c.revision <= (
        select k.revision from public.world_layout_commits k
        where k.world_id = v_world_id
        order by k.revision desc
        offset c_keep_commits limit 1
      );
  end loop;

  insert into public.space_layout_tombstones (space_id, layout_id, object_id, deleted_by)
  values (v_space_id, v_layout_id, p_object_id, v_uid);

  return public.world_layout_snapshot(p_world_id)
    || pg_catalog.jsonb_build_object('committed_revision', v_result_revision);
end;
$$;

revoke all on function
  public.delete_layout_object_permanently(uuid, text, bigint, text[], uuid)
  from public, anon, authenticated, service_role;
grant execute on function
  public.delete_layout_object_permanently(uuid, text, bigint, text[], uuid)
  to authenticated;
