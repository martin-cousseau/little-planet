-- ============================================================================
-- supabase/tests/map_pin_height.sql
-- Rollback-only PostgreSQL verification suite for LIT-168 (migration 027, on top of 015).
--
-- Usage:
--   psql "$TEST_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f supabase/tests/map_pin_height.sql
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

create function pg_temp.pin_sql(p_id uuid, p_space uuid, p_user uuid, p_z text) returns text
language sql as $$
  select format('insert into public.map_pinned_notes (id, space_id, user_id, world_x, world_y, world_z, text)
    values (%L, %L, %L, 4.5, 6.5, %s, %L) returning id', p_id, p_space, p_user, p_z, 'A note');
$$;

do $test$
declare
  v_author uuid := gen_random_uuid();
  v_partner uuid := gen_random_uuid();
  v_outsider uuid := gen_random_uuid();
  v_space uuid := gen_random_uuid();
  v_old_pin uuid := gen_random_uuid();
  v_pin uuid := gen_random_uuid();
  v_loft_pin uuid := gen_random_uuid();
  v_value text;
  r record;
begin
  -- --------------------------------------------------------------------------
  -- 0. The column and its grants
  -- --------------------------------------------------------------------------
  perform pg_temp.verify((select data_type = 'double precision' and is_nullable = 'YES' and column_default is null
    from information_schema.columns
    where table_schema = 'public' and table_name = 'map_pinned_notes' and column_name = 'world_z'),
    'world_z is nullable, without a default');
  perform pg_temp.verify((select relrowsecurity from pg_class where oid = 'public.map_pinned_notes'::regclass),
    'row-level security is on');
  perform pg_temp.verify((select count(*) = 5 and count(*) filter (where not polpermissive) = 1
    from pg_policy where polrelid = 'public.map_pinned_notes'::regclass), 'the policies are those of 015');
  perform pg_temp.verify((select array_agg(column_name::text order by column_name::text)
    from information_schema.column_privileges
    where table_schema = 'public' and table_name = 'map_pinned_notes' and grantee = 'authenticated'
      and privilege_type = 'INSERT') = array['id', 'space_id', 'text', 'user_id', 'world_x', 'world_y', 'world_z'],
    'the columns that a client may insert');
  perform pg_temp.verify((select array_agg(column_name::text order by column_name::text)
    from information_schema.column_privileges
    where table_schema = 'public' and table_name = 'map_pinned_notes' and grantee = 'authenticated'
      and privilege_type = 'UPDATE') = array['text', 'world_x', 'world_y', 'world_z'],
    'the columns that a client may update');
  perform pg_temp.verify(not has_any_column_privilege('anon', 'public.map_pinned_notes', 'SELECT, INSERT, UPDATE'),
    'the table is closed to anon');
  perform pg_temp.verify((select 'world_z' = any (attnames) from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'map_pinned_notes'),
    'the height is published along with the pin');

  -- --------------------------------------------------------------------------
  -- Fixtures
  -- --------------------------------------------------------------------------
  insert into auth.users (id) values (v_author), (v_partner), (v_outsider);
  insert into public.profiles (id, display_name)
  values (v_author, 'Author'), (v_partner, 'Partner'), (v_outsider, 'Outsider')
  on conflict (id) do nothing;
  insert into public.spaces (id, name) values (v_space, 'Pin space');
  insert into public.space_members (space_id, user_id, role)
  values (v_space, v_author, 'owner'), (v_space, v_partner, 'member');

  -- --------------------------------------------------------------------------
  -- 1. Writing a height, or none
  -- --------------------------------------------------------------------------
  select * into r from pg_temp.act(v_author, format(
    'insert into public.map_pinned_notes (id, space_id, user_id, world_x, world_y, text)
      values (%L, %L, %L, 4.5, 6.5, %L) returning id', v_old_pin, v_space, v_author, 'From an old tab'));
  perform pg_temp.verify(r.error is null, 'an old tab can still pin: ' || r.error);
  perform pg_temp.verify((select world_z is null from public.map_pinned_notes where id = v_old_pin),
    'without a height it is null');

  select * into r from pg_temp.act(v_author, pg_temp.pin_sql(v_pin, v_space, v_author, '0'));
  perform pg_temp.verify(r.error is null, 'pin on the ground: ' || r.error);
  select * into r from pg_temp.act(v_author, pg_temp.pin_sql(v_loft_pin, v_space, v_author, '4.899'));
  perform pg_temp.verify(r.error is null, 'pin on the loft: ' || r.error);
  select * into r from pg_temp.act(v_author, pg_temp.pin_sql(gen_random_uuid(), v_space, v_author, 'null'));
  perform pg_temp.verify(r.error is null, 'an explicit null: ' || r.error);
  perform pg_temp.verify((select array_agg(world_z order by world_z) = array[0, 4.899]::double precision[]
    from public.map_pinned_notes where id in (v_pin, v_loft_pin)), 'two floors at the same spot');

  foreach v_value in array array['1000.5', '-1001', 'NaN', 'Infinity', '-Infinity']
  loop
    perform pg_temp.verify((pg_temp.act(v_author, pg_temp.pin_sql(gen_random_uuid(), v_space, v_author,
      quote_literal(v_value)))).error like '%map_pinned_notes_world_z_check%', v_value || ' is refused');
  end loop;

  -- --------------------------------------------------------------------------
  -- 2. Who may do what is still decided by the policies of 015
  -- --------------------------------------------------------------------------
  perform pg_temp.verify((pg_temp.act(v_partner, format(
    'select world_z from public.map_pinned_notes where id = %L', v_loft_pin))).result = '4.899',
    'the partner sees the height');
  select * into r from pg_temp.act(v_partner, format(
    'update public.map_pinned_notes set world_z = 0 where id = %L returning id', v_loft_pin));
  perform pg_temp.verify(r.error is null and r.result is null
    and (select world_z = 4.899 from public.map_pinned_notes where id = v_loft_pin), 'the partner cannot move it');
  perform pg_temp.verify((pg_temp.act(v_partner, pg_temp.pin_sql(gen_random_uuid(), v_space, v_author, '0'))).error
    like '%row-level security%', 'nobody pins in the name of somebody else');
  perform pg_temp.verify((pg_temp.act(v_outsider, 'select count(*) from public.map_pinned_notes')).result = '0',
    'an outsider sees nothing');
  perform pg_temp.verify((pg_temp.act(v_outsider, pg_temp.pin_sql(gen_random_uuid(), v_space, v_outsider, '0'))).error
    like '%row-level security%', 'an outsider cannot pin here');
  perform pg_temp.verify((pg_temp.act(v_author, pg_temp.pin_sql(gen_random_uuid(), v_space, v_author, '0'),
    'authenticated', true)).error like '%row-level security%', 'an anonymous account cannot pin');
  perform pg_temp.verify((pg_temp.act(null, 'select world_z from public.map_pinned_notes', 'anon')).error
    like 'permission denied%', 'anon cannot read');

  select * into r from pg_temp.act(v_author, format(
    'update public.map_pinned_notes set world_z = 0 where id = %L returning id', v_loft_pin));
  perform pg_temp.verify(r.error is null and r.result = v_loft_pin::text, 'the author can move it: ' || r.error);
  select * into r from pg_temp.act(v_author, format(
    'update public.map_pinned_notes set text = %L where id = %L returning world_z', 'Another note', v_pin));
  perform pg_temp.verify(r.error is null and r.result = '0', 'a new text leaves the height alone: ' || r.error);
  perform pg_temp.verify((pg_temp.act(v_author, format(
    'update public.map_pinned_notes set expires_at = now() + interval ''1 year'' where id = %L', v_pin))).error
    like 'permission denied%', 'the 24 hours stay with the server');

  raise notice 'ALL MAP_PIN_HEIGHT_SQL_ASSERTIONS_PASSED';
end;
$test$;

rollback;
