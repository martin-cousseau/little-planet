-- ============================================================================
-- 024_layout_reset.sql
-- LIT-162: Lets the owner of a space put one world back to the default map.
--
--   Who      The owner of the space only. Everybody else gets
--            LAYOUT_OWNER_REQUIRED (42501): the partner, outsiders, anonymous
--            accounts and callers without an account alike. An unknown world
--            gives the same answer as somebody else's, so nobody learns more
--            than get_world_layout already tells them. The anon and service
--            roles cannot call it at all.
--   What     public.reset_world_layout, for one world:
--              * Every moved, stored or put-back object of the map goes back to
--                its default place. An object whose default host has been
--                deleted forever stays in storage instead, just as the deletion
--                left it, so nothing ends up standing on a host that is gone.
--              * All catalog furniture goes to storage, where it keeps its id,
--                color and position, and can be placed again. Furniture that is
--                already in storage is left as it is, layout_revision included:
--                it never stands on a host, so there is nothing to change.
--              * One commit, 'layout.reset', advances the revision once. The
--                other worlds of the space are not touched.
--   For good Tombstones are never touched. Whatever was deleted forever stays
--            deleted, and the trigger of 020 still refuses to bring it back.
--
-- Needs 020. Safe to run more than once. There is no BEGIN/COMMIT, so that it also
-- runs within the transaction of a migration runner. The grant comes last: a run
-- that stops halfway leaves reset closed.
-- ============================================================================

do $check$
begin
  if to_regclass('public.space_layout_tombstones') is null
    or to_regprocedure('public.lock_world_layout(uuid)') is null
    or to_regprocedure('public.world_layout_snapshot(uuid)') is null
    or to_regprocedure('public.deleted_layout_objects(uuid, text)') is null
  then
    raise exception 'Apply 020_world_layouts.sql before 024_layout_reset.sql.';
  end if;
end;
$check$;

alter table public.world_layouts add column if not exists reset_revision bigint not null default 0
  check (reset_revision between 0 and revision);

-- Keep the private snapshot function and its existing grants from 020.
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

-- Puts a world back to the default map, apart from what was deleted forever.
-- Returns the same snapshot as get_world_layout, with committed_revision.
--
-- There is no expected revision: the owner asks for the default map, whatever
-- has happened since. A repeated p_mutation_id gets the earlier result and
-- changes nothing. LAYOUT_REVISION_CHANGED only means that an old tab is writing
-- furniture of this world right now, and that the same call can be made again.
-- Any error leaves everything as it was.
--
-- Lock order: see the top of 020_world_layouts.sql.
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
  -- Before any lock, and one answer for everybody who is not the owner. The role
  -- of a member cannot be changed by any client, and lock_world_layout keeps the
  -- owner's membership from going away until the transaction ends.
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

  -- A repeated mutation gets its earlier result, whatever has happened since.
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

  -- See the lock order at the top of 020. All of them, so that the update below
  -- never waits for a row that an old tab is writing.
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

  -- Stamp even untouched originals. Both the route's per-object rebase and
  -- 020's permanent deletion compare these revisions (missing rows mean 0).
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

  -- All furniture to storage. A stored row never has a host (020), so the rows
  -- that are stored already are left as they are.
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

revoke all on function public.reset_world_layout(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.reset_world_layout(uuid, uuid)
  to authenticated;
