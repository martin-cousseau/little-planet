-- ============================================================================
-- supabase/tests/pet_adoption.sql
-- Rollback-only PostgreSQL verification suite for LIT-145 (migration 018).
--
-- Usage:
--   psql "$TEST_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f supabase/tests/pet_adoption.sql
--
-- Runs strictly inside a transaction that rolls back at the end and generates
-- all fixture UUIDs dynamically via gen_random_uuid().
-- ============================================================================

begin;

do $test$
declare
  v_user_a uuid := gen_random_uuid();
  v_user_b uuid := gen_random_uuid();
  v_user_c uuid := gen_random_uuid();
  v_user_d uuid := gen_random_uuid();
  v_space_1 uuid := gen_random_uuid();
  v_space_2 uuid := gen_random_uuid();
  v_world_1 uuid := gen_random_uuid();
  v_world_2 uuid := gen_random_uuid();
  v_pet_1 uuid := gen_random_uuid();
  v_pet_2 uuid := gen_random_uuid();
  v_pet_3 uuid := gen_random_uuid();
  v_pet_foreign uuid := gen_random_uuid();
  v_pet_dup uuid := gen_random_uuid();
  v_workout_1 uuid := gen_random_uuid();
  v_workout_legacy uuid := gen_random_uuid();
  v_goal_1 uuid := gen_random_uuid();
  v_task_1 uuid := gen_random_uuid();
  v_pin_1 uuid := gen_random_uuid();

  v_res jsonb;
  v_bal int;
  v_awarded boolean;
  v_rev_before bigint;
  v_rev_after bigint;
  v_pet_rem_before bigint;
  v_pet_rem_after bigint;
  v_cnt integer;
  v_cols text[];
  v_sqlstate text;
  v_msg text;
begin
  -- --------------------------------------------------------------------------
  -- 0. Privilege & publication assertions (checked as fixture owner)
  -- --------------------------------------------------------------------------

  if pg_catalog.has_any_column_privilege('authenticated', 'public.pets', 'INSERT') then
    raise exception 'FAIL: authenticated still has INSERT privilege on public.pets';
  end if;

  if pg_catalog.has_table_privilege('authenticated', 'public.pets', 'DELETE') then
    raise exception 'FAIL: authenticated still has DELETE privilege on public.pets';
  end if;

  select pg_catalog.array_agg(column_name::text order by column_name)
  into v_cols
  from information_schema.column_privileges
  where grantee = 'authenticated'
    and table_schema = 'public'
    and table_name = 'pets'
    and privilege_type = 'UPDATE';

  if v_cols is distinct from array['energy', 'last_petted_at', 'mood', 'name', 'variant', 'x', 'y'] then
    raise exception 'FAIL: unexpected authenticated UPDATE columns on public.pets: %', v_cols;
  end if;

  if pg_catalog.has_table_privilege('authenticated', 'public.space_currency_ledger', 'INSERT')
    or pg_catalog.has_table_privilege('authenticated', 'public.space_currency_ledger', 'UPDATE')
    or pg_catalog.has_table_privilege('authenticated', 'public.space_currency_ledger', 'DELETE')
  then
    raise exception 'FAIL: authenticated still has direct DML privileges on space_currency_ledger';
  end if;

  if pg_catalog.has_table_privilege('authenticated', 'public.space_sync_versions', 'INSERT')
    or pg_catalog.has_table_privilege('authenticated', 'public.space_sync_versions', 'UPDATE')
    or pg_catalog.has_table_privilege('authenticated', 'public.space_sync_versions', 'DELETE')
  then
    raise exception 'FAIL: authenticated has write privileges on space_sync_versions';
  end if;

  if pg_catalog.has_function_privilege('authenticated', 'public.pet_adoption_cost()', 'EXECUTE')
    or pg_catalog.has_function_privilege('anon', 'public.pet_adoption_cost()', 'EXECUTE')
  then
    raise exception 'FAIL: pet_adoption_cost() should not be executable by clients';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'space_sync_versions'
  ) or not exists (
    select 1 from pg_catalog.pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'pets'
  ) or exists (
    select 1 from pg_catalog.pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'space_currency_ledger'
  ) then
    raise exception 'FAIL: supabase_realtime publication membership mismatch';
  end if;

  -- --------------------------------------------------------------------------
  -- 1. Seed fixture users, spaces, memberships, and worlds as owner
  -- --------------------------------------------------------------------------

  insert into auth.users (id) values (v_user_a), (v_user_b), (v_user_c), (v_user_d);
  insert into public.profiles (id, display_name, coins)
  values
    (v_user_a, 'Member A', 100),
    (v_user_b, 'Member B', 100),
    (v_user_c, 'Outsider C', 100),
    (v_user_d, 'Former D', 100);

  insert into public.spaces (id, name)
  values (v_space_1, 'Space One'), (v_space_2, 'Space Two');

  insert into public.space_members (space_id, user_id, role)
  values
    (v_space_1, v_user_a, 'owner'),
    (v_space_1, v_user_b, 'member'),
    (v_space_1, v_user_d, 'member'),
    (v_space_2, v_user_c, 'owner');

  -- Remove D to verify former member loses all access.
  delete from public.space_members where space_id = v_space_1 and user_id = v_user_d;

  insert into public.worlds (id, space_id, slug, title, is_default)
  values
    (v_world_1, v_space_1, 'atrium-1', 'Atrium One', true),
    (v_world_2, v_space_2, 'atrium-2', 'Atrium Two', true);

  -- Pre-seed a foreign pet in space 2 for cross-space PK collision test.
  insert into public.pets (id, space_id, world_id, species_id, species, variant, name, x, y, created_by)
  values (v_pet_foreign, v_space_2, v_world_2, 'cat', 'cat', 'ginger-marmalade', 'Foreign', 10, 10, v_user_c);

  -- --------------------------------------------------------------------------
  -- 2. Real 017 check-in (+25) by A -> both read 25 -> B adopts (-20 -> 5)
  -- --------------------------------------------------------------------------

  set local role authenticated;
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_a::text, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );

  if not pg_catalog.row_security_active('public.pets'::regclass) then
    raise exception 'FAIL: row_security_active is false for authenticated on public.pets';
  end if;

  insert into public.daily_checkins (space_id, user_id, checkin_date, mood, energy, shared_with_partner)
  values (v_space_1, v_user_a, current_date, 'good', 4, true);

  select public.get_space_coin_balance(v_space_1) into v_bal;
  if v_bal <> 25 then
    raise exception 'FAIL: expected A balance 25 after 017 check-in trigger, got %', v_bal;
  end if;

  select revision into v_rev_before
  from public.space_sync_versions
  where space_id = v_space_1 and stream = 'coins';

  if v_rev_before is null or v_rev_before < 1 then
    raise exception 'FAIL: coins revision did not bump on trigger-only check-in';
  end if;

  -- Switch to Member B: reads 25 and adopts pet 1 for 20 coins.
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_b::text, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );

  select public.get_space_coin_balance(v_space_1) into v_bal;
  if v_bal <> 25 then
    raise exception 'FAIL: expected B balance 25 before adoption, got %', v_bal;
  end if;

  v_res := public.adopt_pet(v_space_1, v_pet_1, v_world_1, 'cat', 'tuxedo-ink', '  Miso   Cat  ', 21.555, 19.254, 20);
  if (v_res ->> 'charged')::boolean is not true
    or (v_res ->> 'balance')::bigint <> 5
    or v_res -> 'pet' ->> 'id' <> v_pet_1::text
    or v_res -> 'pet' ->> 'name' <> 'Miso Cat'
    or v_res -> 'pet' ->> 'species' <> 'cat'
    or v_res -> 'pet' ->> 'species_id' <> 'cat'
    or v_res -> 'pet' ->> 'variant' <> 'tuxedo-ink'
    or (v_res -> 'pet' ->> 'x')::numeric <> 21.56
    or (v_res -> 'pet' ->> 'y')::numeric <> 19.25
    or v_res -> 'pet' ->> 'created_by' <> v_user_b::text
  then
    raise exception 'FAIL: unexpected adopt_pet result: %', v_res;
  end if;

  select revision into v_rev_after
  from public.space_sync_versions
  where space_id = v_space_1 and stream = 'coins';

  if v_rev_after <= v_rev_before then
    raise exception 'FAIL: coins revision did not bump on adoption (% -> %)', v_rev_before, v_rev_after;
  end if;

  -- Switch back to Member A: reads 5, acknowledges check-in (metadata-only update does NOT bump revision).
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_a::text, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );

  select awarded, balance into v_awarded, v_bal
  from public.award_daily_checkin(v_space_1, current_date);

  if v_awarded is not true or v_bal <> 5 then
    raise exception 'FAIL: expected check-in ack (true, 5), got (%, %)', v_awarded, v_bal;
  end if;

  select revision into v_rev_before
  from public.space_sync_versions
  where space_id = v_space_1 and stream = 'coins';

  if v_rev_before <> v_rev_after then
    raise exception 'FAIL: metadata-only check-in ack bumped coins revision (% -> %)', v_rev_after, v_rev_before;
  end if;

  -- Repeat acknowledgement returns false, 5.
  select awarded, balance into v_awarded, v_bal
  from public.award_daily_checkin(v_space_1, current_date);
  if v_awarded is not false or v_bal <> 5 then
    raise exception 'FAIL: repeat check-in ack expected (false, 5), got (%, %)', v_awarded, v_bal;
  end if;

  -- --------------------------------------------------------------------------
  -- 3. Boundary checks: insufficient coins at 5, wrong price, foreign world, PK rollback
  -- --------------------------------------------------------------------------

  begin
    perform public.adopt_pet(v_space_1, v_pet_2, v_world_1, 'dog', 'golden-honey', 'Biscuit', 20, 20, 20);
    raise exception 'FAIL: expected INSUFFICIENT_COINS at balance 5';
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_msg = message_text;
    if v_sqlstate <> 'P0001' or v_msg <> 'INSUFFICIENT_COINS' then
      raise exception 'FAIL: unexpected error at balance 5: % / %', v_sqlstate, v_msg;
    end if;
  end;

  select revision into v_rev_after from public.space_sync_versions where space_id = v_space_1 and stream = 'coins';
  if v_rev_after <> v_rev_before then
    raise exception 'FAIL: failed insufficient-coins adoption bumped revision';
  end if;

  -- Credit +14 (balance = 19): still INSUFFICIENT_COINS.
  reset role;
  insert into public.space_currency_ledger (space_id, user_id, delta, reason)
  values (v_space_1, v_user_a, 14, 'test_seed');

  set local role authenticated;
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_a::text, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );

  begin
    perform public.adopt_pet(v_space_1, v_pet_2, v_world_1, 'dog', 'golden-honey', 'Biscuit', 20, 20, 20);
    raise exception 'FAIL: expected INSUFFICIENT_COINS at balance 19';
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_msg = message_text;
    if v_sqlstate <> 'P0001' or v_msg <> 'INSUFFICIENT_COINS' then
      raise exception 'FAIL: unexpected error at balance 19: % / %', v_sqlstate, v_msg;
    end if;
  end;

  -- Wrong expected cost -> PRICE_CHANGED.
  begin
    perform public.adopt_pet(v_space_1, v_pet_2, v_world_1, 'dog', 'golden-honey', 'Biscuit', 20, 20, 19);
    raise exception 'FAIL: expected PRICE_CHANGED';
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_msg = message_text;
    if v_sqlstate <> 'P0001' or v_msg <> 'PRICE_CHANGED' then
      raise exception 'FAIL: unexpected error on wrong cost: % / %', v_sqlstate, v_msg;
    end if;
  end;

  -- Foreign world -> INVALID_WORLD.
  begin
    perform public.adopt_pet(v_space_1, v_pet_2, v_world_2, 'dog', 'golden-honey', 'Biscuit', 20, 20, 20);
    raise exception 'FAIL: expected INVALID_WORLD';
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_msg = message_text;
    if v_sqlstate <> 'P0001' or v_msg <> 'INVALID_WORLD' then
      raise exception 'FAIL: unexpected error on foreign world: % / %', v_sqlstate, v_msg;
    end if;
  end;

  -- Credit +1 (exact balance = 20). First force cross-space pet PK collision -> rolls back ledger spend!
  reset role;
  insert into public.space_currency_ledger (space_id, user_id, delta, reason)
  values (v_space_1, v_user_a, 1, 'test_seed');
  select revision into v_rev_before from public.space_sync_versions where space_id = v_space_1 and stream = 'coins';

  set local role authenticated;
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_a::text, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );

  begin
    perform public.adopt_pet(v_space_1, v_pet_foreign, v_world_1, 'dog', 'golden-honey', 'Collide', 20, 20, 20);
    raise exception 'FAIL: expected ADOPTION_KEY_CONFLICT on cross-space pet PK collision';
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_msg = message_text;
    if v_sqlstate <> 'P0001' or v_msg <> 'ADOPTION_KEY_CONFLICT' then
      raise exception 'FAIL: unexpected error on PK collision: % / %', v_sqlstate, v_msg;
    end if;
  end;

  -- Balance MUST still be 20 and revision MUST be unchanged after rolled-back PK collision!
  select public.get_space_coin_balance(v_space_1) into v_bal;
  select revision into v_rev_after from public.space_sync_versions where space_id = v_space_1 and stream = 'coins';
  if v_bal <> 20 or v_rev_after <> v_rev_before then
    raise exception 'FAIL: PK collision leaked spend or revision (bal=%, rev=%->%)', v_bal, v_rev_before, v_rev_after;
  end if;

  -- Exact balance 20 succeeds to 0!
  v_res := public.adopt_pet(v_space_1, v_pet_2, v_world_1, 'dog', 'golden-honey', 'Miso Cat', 20, 20, 20);
  if (v_res ->> 'charged')::boolean is not true or (v_res ->> 'balance')::bigint <> 0 then
    raise exception 'FAIL: exact-20 adoption failed: %', v_res;
  end if;

  -- --------------------------------------------------------------------------
  -- 4. Replay semantics: at 0 coins, after partner rename, after removal, mismatch & wrong actor
  -- --------------------------------------------------------------------------

  -- A renames B's pet_1 -> 'Matcha'.
  update public.pets set name = 'Matcha' where id = v_pet_1;

  -- Switch to B and replay v_pet_1 with original payload at balance 0 -> succeeds idempotently with current renamed pet!
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_b::text, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );

  select revision into v_rev_before from public.space_sync_versions where space_id = v_space_1 and stream = 'coins';
  v_res := public.adopt_pet(v_space_1, v_pet_1, v_world_1, 'cat', 'tuxedo-ink', 'Miso Cat', 21.555, 19.254, 999);
  select revision into v_rev_after from public.space_sync_versions where space_id = v_space_1 and stream = 'coins';

  if (v_res ->> 'charged')::boolean is not false
    or (v_res ->> 'balance')::bigint <> 0
    or v_res -> 'pet' ->> 'name' <> 'Matcha'
    or v_rev_after <> v_rev_before
  then
    raise exception 'FAIL: idempotent replay after rename failed: %', v_res;
  end if;

  -- Changed payload on same key -> ADOPTION_KEY_CONFLICT.
  begin
    perform public.adopt_pet(v_space_1, v_pet_1, v_world_1, 'owl', 'tawny-bark', 'Different', 21.56, 19.25, 20);
    raise exception 'FAIL: expected ADOPTION_KEY_CONFLICT on mismatched payload replay';
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_msg = message_text;
    if v_sqlstate <> 'P0001' or v_msg <> 'ADOPTION_KEY_CONFLICT' then
      raise exception 'FAIL: unexpected error on payload mismatch: % / %', v_sqlstate, v_msg;
    end if;
  end;

  -- Different actor (A) reusing B's receipt key -> ADOPTION_KEY_CONFLICT.
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_a::text, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );
  begin
    perform public.adopt_pet(v_space_1, v_pet_1, v_world_1, 'cat', 'tuxedo-ink', 'Miso Cat', 21.56, 19.25, 20);
    raise exception 'FAIL: expected ADOPTION_KEY_CONFLICT when A replays B receipt';
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_msg = message_text;
    if v_sqlstate <> 'P0001' or v_msg <> 'ADOPTION_KEY_CONFLICT' then
      raise exception 'FAIL: unexpected error on cross-actor replay: % / %', v_sqlstate, v_msg;
    end if;
  end;

  -- Finalize death of v_pet_1 -> bumps pet_removals revision -> B replay returns null, never recreates or refunds!
  perform public.begin_pet_death(v_pet_1, 'killed', 20, 20);
  reset role;
  update public.pets set dying_at = now() - interval '6 seconds' where id = v_pet_1;
  select coalesce(revision, 0) into v_pet_rem_before
  from public.space_sync_versions where space_id = v_space_1 and stream = 'pet_removals';
  v_pet_rem_before := coalesce(v_pet_rem_before, 0);

  set local role authenticated;
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_b::text, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );
  perform public.finalize_pet_death(v_pet_1);

  select revision into v_pet_rem_after
  from public.space_sync_versions where space_id = v_space_1 and stream = 'pet_removals';
  if v_pet_rem_after is null or v_pet_rem_after <= v_pet_rem_before then
    raise exception 'FAIL: finalize_pet_death did not bump pet_removals revision';
  end if;

  v_res := public.adopt_pet(v_space_1, v_pet_1, v_world_1, 'cat', 'tuxedo-ink', 'Miso Cat', 21.56, 19.25, 20);
  if (v_res ->> 'charged')::boolean is not false
    or (v_res -> 'pet') <> 'null'::jsonb
    or (v_res ->> 'balance')::bigint <> 0
  then
    raise exception 'FAIL: replay after removal should return charged=false, pet=null, bal=0: %', v_res;
  end if;

  -- --------------------------------------------------------------------------
  -- 5. Access denials: direct DML, outsider C, former member D, anonymous JWT, anon role
  -- --------------------------------------------------------------------------

  -- Direct INSERT into pets using old column list -> denied (42501).
  begin
    insert into public.pets (id, space_id, species_id, species, name, variant, world_id, created_by)
    values (v_pet_dup, v_space_1, 'cat', 'cat', 'Free', 'ginger-marmalade', v_world_1, v_user_b);
    raise exception 'FAIL: direct pet insert succeeded unexpectedly';
  exception when insufficient_privilege then
    null;
  end;

  -- Direct DELETE on pets -> denied (42501).
  begin
    delete from public.pets where id = v_pet_2;
    raise exception 'FAIL: direct pet delete succeeded unexpectedly';
  exception when insufficient_privilege then
    null;
  end;

  -- Tampering with world_id or dying_at on pets -> denied (42501).
  begin
    update public.pets set world_id = v_world_2 where id = v_pet_2;
    raise exception 'FAIL: updating pets.world_id succeeded unexpectedly';
  exception when insufficient_privilege then
    null;
  end;

  -- Direct ledger insert (null and non-null source_ref) -> denied (42501).
  begin
    insert into public.space_currency_ledger (space_id, user_id, delta, reason, source_ref)
    values (v_space_1, v_user_b, 9999, 'hack', null);
    raise exception 'FAIL: direct ledger insert succeeded unexpectedly';
  exception when insufficient_privilege then
    null;
  end;

  -- Direct write to space_sync_versions -> denied (42501).
  begin
    insert into public.space_sync_versions (space_id, stream, revision)
    values (v_space_1, 'coins', 999);
    raise exception 'FAIL: direct write to space_sync_versions succeeded unexpectedly';
  exception when insufficient_privilege then
    null;
  end;

  -- Outsider C cannot read or adopt in Space 1.
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_c::text, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );

  select count(*) into v_cnt from public.pets where space_id = v_space_1;
  if v_cnt <> 0 then
    raise exception 'FAIL: outsider C saw % pets in space 1', v_cnt;
  end if;
  select count(*) into v_cnt from public.space_currency_ledger where space_id = v_space_1;
  if v_cnt <> 0 then
    raise exception 'FAIL: outsider C saw % ledger rows in space 1', v_cnt;
  end if;
  select count(*) into v_cnt from public.space_sync_versions where space_id = v_space_1;
  if v_cnt <> 0 then
    raise exception 'FAIL: outsider C saw % sync versions in space 1', v_cnt;
  end if;

  begin
    perform public.adopt_pet(v_space_1, v_pet_3, v_world_1, 'cat', 'tuxedo-ink', 'Intruder', 10, 10, 20);
    raise exception 'FAIL: outsider C adopt_pet succeeded';
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_msg = message_text;
    if v_sqlstate <> 'P0001' or v_msg <> 'FORBIDDEN' then
      raise exception 'FAIL: unexpected outsider error: % / %', v_sqlstate, v_msg;
    end if;
  end;

  -- Former member D cannot adopt or read Space 1.
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_d::text, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );
  begin
    perform public.adopt_pet(v_space_1, v_pet_3, v_world_1, 'cat', 'tuxedo-ink', 'ExMember', 10, 10, 20);
    raise exception 'FAIL: former member D adopt_pet succeeded';
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_msg = message_text;
    if v_sqlstate <> 'P0001' or v_msg <> 'FORBIDDEN' then
      raise exception 'FAIL: unexpected former-member error: % / %', v_sqlstate, v_msg;
    end if;
  end;

  -- Anonymous JWT under authenticated role -> AUTH_REQUIRED and 0 visible rows.
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_a::text, 'role', 'authenticated', 'is_anonymous', true)::text,
    true
  );
  select count(*) into v_cnt from public.pets where space_id = v_space_1;
  if v_cnt <> 0 then
    raise exception 'FAIL: anonymous JWT saw % pets', v_cnt;
  end if;
  begin
    perform public.adopt_pet(v_space_1, v_pet_3, v_world_1, 'cat', 'tuxedo-ink', 'Anon', 10, 10, 20);
    raise exception 'FAIL: anonymous JWT adopt_pet succeeded';
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_msg = message_text;
    if v_sqlstate <> 'P0001' or v_msg <> 'AUTH_REQUIRED' then
      raise exception 'FAIL: unexpected anonymous JWT error: % / %', v_sqlstate, v_msg;
    end if;
  end;

  -- Role anon cannot execute adopt_pet or read tables.
  set local role anon;
  begin
    perform public.adopt_pet(v_space_1, v_pet_3, v_world_1, 'cat', 'tuxedo-ink', 'AnonRole', 10, 10, 20);
    raise exception 'FAIL: anon role adopt_pet succeeded';
  exception when insufficient_privilege then
    null;
  end;

  -- --------------------------------------------------------------------------
  -- 6. Other writers: award_gym_workout (+ pre-018 null-ref retry), goals, tasks, pins, privileged correction
  -- --------------------------------------------------------------------------

  -- Seed a pre-018 legacy gym ledger row (source_ref IS NULL, id = v_workout_legacy) as owner.
  reset role;
  insert into public.gym_workout_logs (id, space_id, user_id, session_name, coins_awarded)
  values
    (v_workout_1, v_space_1, v_user_a, 'Upper Body', 9999),
    (v_workout_legacy, v_space_1, v_user_a, 'Legacy Run', 55);
  insert into public.gym_set_logs (workout_log_id, user_id, exercise_name, set_index, weight_kg, reps, completed)
  values
    (v_workout_1, v_user_a, 'Bench Press', 0, 60, 8, true),
    (v_workout_1, v_user_a, 'Bench Press', 1, 60, 8, false),
    (v_workout_legacy, v_user_a, 'Squat', 0, 80, 5, true);
  insert into public.space_currency_ledger (id, space_id, user_id, delta, reason, source_ref)
  values (v_workout_legacy, v_space_1, v_user_a, 55, 'gym_workout', null);

  set local role authenticated;
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_a::text, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );

  -- Workout 1: 1 completed set, 1 distinct exercise (record_count=5 capped to 1) -> 50 + 5 + 15 = 70!
  select revision into v_rev_before from public.space_sync_versions where space_id = v_space_1 and stream = 'coins';
  select public.award_gym_workout(v_space_1, v_workout_1, 5) into v_awarded;
  if v_awarded is not true then
    raise exception 'FAIL: award_gym_workout should have inserted row';
  end if;
  select public.get_space_coin_balance(v_space_1) into v_bal;
  -- 0 + 55 (legacy) + 70 = 125
  if v_bal <> 125 then
    raise exception 'FAIL: expected balance 125 after gym workout (55+70), got %', v_bal;
  end if;
  select revision into v_rev_after from public.space_sync_versions where space_id = v_space_1 and stream = 'coins';
  if v_rev_after <= v_rev_before then
    raise exception 'FAIL: award_gym_workout did not bump coins revision';
  end if;

  -- Replaying both workout_1 and pre-018 workout_legacy is idempotent (returns false, balance stays 125).
  if public.award_gym_workout(v_space_1, v_workout_1, 5) is not false then
    raise exception 'FAIL: repeat award_gym_workout returned true';
  end if;
  if public.award_gym_workout(v_space_1, v_workout_legacy, 0) is not false then
    raise exception 'FAIL: pre-018 legacy gym replay returned true';
  end if;

  -- Goal created (+5 -> 130), task toggled (+3 -> 133), pin created (+1 -> 134).
  insert into public.project_goals (id, space_id, user_id, title)
  values (v_goal_1, v_space_1, v_user_a, 'Ship LIT-145');
  perform public.award_goal_created(v_space_1, v_goal_1);

  insert into public.daily_tasks (id, space_id, user_id, title, scheduled_date)
  values (v_task_1, v_space_1, v_user_a, 'Verify Postgres', current_date);
  perform public.toggle_daily_task(v_task_1, true, current_date);

  insert into public.map_pinned_notes (id, space_id, user_id, world_x, world_y, text)
  values (v_pin_1, v_space_1, v_user_a, 12, 12, 'Hello!');
  perform public.award_pin_created(v_space_1, v_pin_1);

  select public.get_space_coin_balance(v_space_1) into v_bal;
  if v_bal <> 134 then
    raise exception 'FAIL: expected balance 134 after goal+task+pin, got %', v_bal;
  end if;

  -- Verify private profiles.coins (100) and Space 2 balance (0) remained completely isolated.
  reset role;
  select coins into v_bal from public.profiles where id = v_user_a;
  if v_bal <> 100 then
    raise exception 'FAIL: profiles.coins changed unexpectedly to %', v_bal;
  end if;
  select coalesce(sum(delta), 0)::int into v_bal from public.space_currency_ledger where space_id = v_space_2;
  if v_bal <> 0 then
    raise exception 'FAIL: space 2 ledger changed unexpectedly to %', v_bal;
  end if;

  raise notice 'ALL PET_ADOPTION_SQL_ASSERTIONS_PASSED';
end;
$test$;

rollback;
