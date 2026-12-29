-- ============================================================================
-- supabase/tests/pet_neglect_pricing.sql
-- Rollback-only PostgreSQL verification suite for LIT-153 (migration 019).
--
-- Usage:
--   psql "$TEST_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f supabase/tests/pet_neglect_pricing.sql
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
  v_space_gf uuid := gen_random_uuid();
  v_world_1 uuid := gen_random_uuid();
  v_world_2 uuid := gen_random_uuid();
  v_world_gf uuid := gen_random_uuid();

  v_pet_gf uuid := gen_random_uuid();
  v_pet_1 uuid := gen_random_uuid();
  v_pet_2 uuid := gen_random_uuid();
  v_pet_3 uuid := gen_random_uuid();
  v_pet_4 uuid := gen_random_uuid();
  v_pet_5 uuid := gen_random_uuid();
  v_pet_6 uuid := gen_random_uuid();

  v_policy_started timestamptz;
  v_quote jsonb;
  v_res jsonb;
  v_death record;
  v_bal bigint;
  v_cnt integer;
  v_rev_before bigint;
  v_rev_after bigint;
  v_rem_before bigint;
  v_rem_after bigint;
  v_dying_at timestamptz;
  v_death_reason text;
  v_killed_by uuid;
  v_last_petted timestamptz;
  v_expected_skew timestamptz;
  v_ledger_delta integer;
  v_ledger_cost text;
  v_cols text[];
  v_sqlstate text;
  v_msg text;
begin
  -- --------------------------------------------------------------------------
  -- 0. Privilege, RLS & schema assertions (checked as owner)
  -- --------------------------------------------------------------------------

  if pg_catalog.has_table_privilege('authenticated', 'public.space_pet_neglect_deaths', 'SELECT')
    or pg_catalog.has_table_privilege('authenticated', 'public.space_pet_neglect_deaths', 'INSERT')
    or pg_catalog.has_table_privilege('authenticated', 'public.space_pet_neglect_deaths', 'UPDATE')
    or pg_catalog.has_table_privilege('authenticated', 'public.space_pet_neglect_deaths', 'DELETE')
  then
    raise exception 'FAIL: authenticated has direct privileges on space_pet_neglect_deaths';
  end if;

  if pg_catalog.has_table_privilege('authenticated', 'public.pet_neglect_policy', 'SELECT')
    or pg_catalog.has_table_privilege('authenticated', 'public.pet_neglect_policy', 'INSERT')
    or pg_catalog.has_table_privilege('authenticated', 'public.pet_neglect_policy', 'UPDATE')
    or pg_catalog.has_table_privilege('authenticated', 'public.pet_neglect_policy', 'DELETE')
  then
    raise exception 'FAIL: authenticated has direct privileges on pet_neglect_policy';
  end if;

  select pg_catalog.array_agg(column_name::text order by column_name)
  into v_cols
  from information_schema.column_privileges
  where grantee = 'authenticated'
    and table_schema = 'public'
    and table_name = 'pets'
    and privilege_type = 'UPDATE';

  if v_cols is distinct from array['energy', 'last_petted_at', 'mood', 'name', 'variant', 'x', 'y'] then
    raise exception 'FAIL: neglect_clock_floor leaked into authenticated UPDATE grants: %', v_cols;
  end if;

  if pg_catalog.has_function_privilege('authenticated', 'public.pet_adoption_death_surcharge()', 'EXECUTE')
    or pg_catalog.has_function_privilege('authenticated', 'public.pet_neglect_lifetime()', 'EXECUTE')
    or pg_catalog.has_function_privilege('authenticated', 'public.space_pet_adoption_price(uuid)', 'EXECUTE')
    or pg_catalog.has_function_privilege('authenticated', 'public.settle_neglected_pets(uuid)', 'EXECUTE')
    or pg_catalog.has_function_privilege('authenticated', 'public.pet_neglect_reference_time(timestamptz, timestamptz, timestamptz)', 'EXECUTE')
    or pg_catalog.has_function_privilege('anon', 'public.get_pet_adoption_quote(uuid)', 'EXECUTE')
  then
    raise exception 'FAIL: internal pricing/settlement functions or anon quote are over-privileged';
  end if;

  if not pg_catalog.has_function_privilege('authenticated', 'public.get_pet_adoption_quote(uuid)', 'EXECUTE') then
    raise exception 'FAIL: authenticated must be able to execute get_pet_adoption_quote(uuid)';
  end if;

  select started_at into v_policy_started from public.pet_neglect_policy where id = true;
  if v_policy_started is null then
    raise exception 'FAIL: pet_neglect_policy singleton row missing';
  end if;

  -- --------------------------------------------------------------------------
  -- 1. Seed fixture users, spaces, memberships, worlds, and balances
  -- --------------------------------------------------------------------------

  insert into auth.users (id) values (v_user_a), (v_user_b), (v_user_c), (v_user_d);
  insert into public.profiles (id, display_name, coins)
  values
    (v_user_a, 'Member A', 0),
    (v_user_b, 'Member B', 0),
    (v_user_c, 'Outsider C', 0),
    (v_user_d, 'Former D', 0);

  insert into public.spaces (id, name)
  values
    (v_space_1, 'Space One'),
    (v_space_2, 'Space Two'),
    (v_space_gf, 'Space Grandfather');

  insert into public.space_members (space_id, user_id, role)
  values
    (v_space_1, v_user_a, 'owner'),
    (v_space_1, v_user_b, 'member'),
    (v_space_1, v_user_d, 'member'),
    (v_space_2, v_user_c, 'owner'),
    (v_space_gf, v_user_a, 'owner');

  delete from public.space_members where space_id = v_space_1 and user_id = v_user_d;

  insert into public.worlds (id, space_id, slug, title, is_default)
  values
    (v_world_1, v_space_1, 'atrium-1', 'Atrium One', true),
    (v_world_2, v_space_2, 'atrium-2', 'Atrium Two', true),
    (v_world_gf, v_space_gf, 'atrium-gf', 'Atrium GF', true);

  insert into public.space_currency_ledger (space_id, user_id, delta, reason)
  values (v_space_1, v_user_a, 500, 'test_seed');

  -- --------------------------------------------------------------------------
  -- 2. Grandfathering: pre-migration pet with ancient last_petted_at survives
  --    immediately after migration and dies once 36h elapse after grandfather time
  -- --------------------------------------------------------------------------

  insert into public.pets (
    id, space_id, world_id, species_id, species, variant, name, x, y,
    created_by, created_at, last_petted_at, neglect_clock_floor
  )
  values (
    v_pet_gf, v_space_gf, v_world_gf, 'cat', 'cat', 'ginger-marmalade', 'Elder', 20, 20,
    v_user_a,
    v_policy_started - interval '10 days',
    v_policy_started - interval '5 days',
    v_policy_started
  );

  set local role authenticated;
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_a::text, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );

  -- Right after migration: grandfathered pet is NOT killed by quote or begin_pet_death.
  v_quote := public.get_pet_adoption_quote(v_space_gf);
  if (v_quote ->> 'price')::int <> 20
    or (v_quote ->> 'neglect_deaths')::int <> 0
    or (v_quote ->> 'settled_count')::int <> 0
  then
    raise exception 'FAIL: grandfathered pet was prematurely settled: %', v_quote;
  end if;

  select * into v_death from public.begin_pet_death(v_pet_gf, 'neglect', 20, 20);
  if v_death.status <> 'not_neglected' then
    raise exception 'FAIL: begin_pet_death should return not_neglected for grandfathered pet, got %', v_death.status;
  end if;

  -- Simulate 37h passing since grandfather time (move policy.started_at & floor back).
  reset role;
  update public.pet_neglect_policy set started_at = now() - interval '37 hours' where id = true;
  update public.pets set neglect_clock_floor = now() - interval '37 hours' where id = v_pet_gf;

  set local role authenticated;
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_a::text, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );

  v_quote := public.get_pet_adoption_quote(v_space_gf);
  if (v_quote ->> 'price')::int <> 30
    or (v_quote ->> 'neglect_deaths')::int <> 1
    or (v_quote ->> 'settled_count')::int <> 1
  then
    raise exception 'FAIL: grandfathered pet did not die 37h after grandfather time: %', v_quote;
  end if;

  select dying_at, death_reason, killed_by into v_dying_at, v_death_reason, v_killed_by
  from public.pets where id = v_pet_gf;
  if v_dying_at is null or v_death_reason <> 'neglect' or v_killed_by is not null then
    raise exception 'FAIL: grandfathered pet death state unexpected: %, %, %', v_dying_at, v_death_reason, v_killed_by;
  end if;

  -- Space 1 is completely isolated from v_space_gf and starts at base price 20.
  v_quote := public.get_pet_adoption_quote(v_space_1);
  if (v_quote ->> 'price')::int <> 20
    or (v_quote ->> 'base_cost')::int <> 20
    or (v_quote ->> 'surcharge')::int <> 10
    or (v_quote ->> 'neglect_deaths')::int <> 0
    or (v_quote ->> 'settled_count')::int <> 0
  then
    raise exception 'FAIL: Space 1 base quote mismatch: %', v_quote;
  end if;

  -- --------------------------------------------------------------------------
  -- 3. Pet 1 neglected >36h -> settled by quote RPC -> dying with neglect,
  --    one death row, price 30, pet_deaths revision bumped, no double count
  -- --------------------------------------------------------------------------

  v_res := public.adopt_pet(v_space_1, v_pet_1, v_world_1, 'cat', 'tuxedo-ink', 'Miso', 20, 20, 20);
  if (v_res ->> 'charged')::boolean is not true
    or (v_res ->> 'cost')::int <> 20
    or (v_res ->> 'adoption_price')::int <> 20
    or (v_res ->> 'balance')::bigint <> 480
    or (v_res -> 'pet' ->> 'neglect_clock_floor') is not null
  then
    raise exception 'FAIL: unexpected initial adoption result: %', v_res;
  end if;

  -- Age Pet 1 past 36h neglect threshold.
  reset role;
  update public.pets
  set last_petted_at = now() - interval '37 hours'
  where id = v_pet_1;

  set local role authenticated;
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_b::text, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );

  v_quote := public.get_pet_adoption_quote(v_space_1);
  if (v_quote ->> 'price')::int <> 30
    or (v_quote ->> 'neglect_deaths')::int <> 1
    or (v_quote ->> 'settled_count')::int <> 1
  then
    raise exception 'FAIL: quote RPC did not settle neglected Pet 1 cleanly: %', v_quote;
  end if;

  select dying_at, death_reason, killed_by into v_dying_at, v_death_reason, v_killed_by
  from public.pets where id = v_pet_1;
  if v_dying_at is null or v_death_reason <> 'neglect' or v_killed_by is not null then
    raise exception 'FAIL: Pet 1 not marked dying by neglect: %, %, %', v_dying_at, v_death_reason, v_killed_by;
  end if;

  select revision into v_rev_before
  from public.space_sync_versions
  where space_id = v_space_1 and stream = 'pet_deaths';
  if v_rev_before is null or v_rev_before <> 1 then
    raise exception 'FAIL: pet_deaths revision expected 1, got %', v_rev_before;
  end if;

  -- Second quote call does NOT double-count or bump revision.
  v_quote := public.get_pet_adoption_quote(v_space_1);
  if (v_quote ->> 'price')::int <> 30
    or (v_quote ->> 'neglect_deaths')::int <> 1
    or (v_quote ->> 'settled_count')::int <> 0
  then
    raise exception 'FAIL: second quote call double-counted Pet 1: %', v_quote;
  end if;

  select revision into v_rev_after
  from public.space_sync_versions
  where space_id = v_space_1 and stream = 'pet_deaths';
  if v_rev_after <> v_rev_before then
    raise exception 'FAIL: second quote bumped pet_deaths revision (% -> %)', v_rev_before, v_rev_after;
  end if;

  -- Client begin_pet_death('neglect') on same pet returns 'already_dying', still 1 death row.
  select * into v_death from public.begin_pet_death(v_pet_1, 'neglect', 20, 20);
  if v_death.status <> 'already_dying' or v_death.death_reason <> 'neglect' then
    raise exception 'FAIL: expected already_dying/neglect, got %/%', v_death.status, v_death.death_reason;
  end if;

  reset role;
  select count(*) into v_cnt from public.space_pet_neglect_deaths where space_id = v_space_1;
  if v_cnt <> 1 then
    raise exception 'FAIL: expected 1 neglect death row, got %', v_cnt;
  end if;

  -- Finalize deletes Pet 1, bumps pet_removals, death row survives and price stays 30.
  update public.pets set dying_at = now() - interval '6 seconds' where id = v_pet_1;
  select coalesce(revision, 0) into v_rem_before
  from public.space_sync_versions where space_id = v_space_1 and stream = 'pet_removals';
  v_rem_before := coalesce(v_rem_before, 0);

  set local role authenticated;
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_a::text, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );

  perform public.finalize_pet_death(v_pet_1);

  select count(*) into v_cnt from public.pets where id = v_pet_1;
  if v_cnt <> 0 then
    raise exception 'FAIL: Pet 1 was not deleted by finalize_pet_death';
  end if;

  select revision into v_rem_after
  from public.space_sync_versions where space_id = v_space_1 and stream = 'pet_removals';
  if v_rem_after is null or v_rem_after <= v_rem_before then
    raise exception 'FAIL: pet_removals revision did not bump on finalize';
  end if;

  v_quote := public.get_pet_adoption_quote(v_space_1);
  if (v_quote ->> 'price')::int <> 30 or (v_quote ->> 'neglect_deaths')::int <> 1 then
    raise exception 'FAIL: price did not remain 30 after Pet 1 deletion: %', v_quote;
  end if;

  -- --------------------------------------------------------------------------
  -- 4. Adoption at 30 coins, stale expected_cost -> PRICE_CHANGED,
  --    manual kill of healthy pet does NOT raise price
  -- --------------------------------------------------------------------------

  -- Stale expected cost 20 fails with PRICE_CHANGED and zero charge.
  begin
    perform public.adopt_pet(v_space_1, v_pet_2, v_world_1, 'dog', 'golden-honey', 'Biscuit', 20, 20, 20);
    raise exception 'FAIL: expected PRICE_CHANGED when passing stale cost 20 at price 30';
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_msg = message_text;
    if v_sqlstate <> 'P0001' or v_msg <> 'PRICE_CHANGED' then
      raise exception 'FAIL: unexpected error for stale price 20: % / %', v_sqlstate, v_msg;
    end if;
  end;

  select public.get_space_coin_balance(v_space_1) into v_bal;
  if v_bal <> 480 then
    raise exception 'FAIL: PRICE_CHANGED leaked coins (balance=%)', v_bal;
  end if;

  -- Adopting with matching expected cost 30 charges exactly 30 (ledger delta -30, metadata.cost = 30).
  v_res := public.adopt_pet(v_space_1, v_pet_2, v_world_1, 'dog', 'golden-honey', 'Biscuit', 20, 20, 30);
  if (v_res ->> 'charged')::boolean is not true
    or (v_res ->> 'cost')::int <> 30
    or (v_res ->> 'adoption_price')::int <> 30
    or (v_res ->> 'balance')::bigint <> 450
  then
    raise exception 'FAIL: adoption at price 30 returned unexpected result: %', v_res;
  end if;

  select delta, metadata ->> 'cost' into v_ledger_delta, v_ledger_cost
  from public.space_currency_ledger
  where space_id = v_space_1 and source_ref = 'pet_adopt:' || v_pet_2::text;
  if v_ledger_delta <> -30 or v_ledger_cost <> '30' then
    raise exception 'FAIL: ledger row mismatch for 30-coin adoption: delta=%, cost=%', v_ledger_delta, v_ledger_cost;
  end if;

  -- Null expected_cost (legacy cached client) also charges server price 30.
  v_res := public.adopt_pet(v_space_1, v_pet_3, v_world_1, 'fox', 'autumn-red', 'Maple', 22, 18, null);
  if (v_res ->> 'charged')::boolean is not true
    or (v_res ->> 'cost')::int <> 30
    or (v_res ->> 'balance')::bigint <> 420
  then
    raise exception 'FAIL: null expected_cost adoption failed: %', v_res;
  end if;

  -- Manual kill of healthy Pet 2 does NOT add a neglect death or change price.
  select revision into v_rev_before
  from public.space_sync_versions where space_id = v_space_1 and stream = 'pet_deaths';

  select * into v_death from public.begin_pet_death(v_pet_2, 'killed', 20, 20);
  if v_death.status <> 'claimed' or v_death.death_reason <> 'killed' or v_death.killed_by <> v_user_a then
    raise exception 'FAIL: manual kill of healthy pet unexpected: % / % / %',
      v_death.status, v_death.death_reason, v_death.killed_by;
  end if;

  v_quote := public.get_pet_adoption_quote(v_space_1);
  select revision into v_rev_after
  from public.space_sync_versions where space_id = v_space_1 and stream = 'pet_deaths';
  if (v_quote ->> 'price')::int <> 30
    or (v_quote ->> 'neglect_deaths')::int <> 1
    or v_rev_after <> v_rev_before
  then
    raise exception 'FAIL: manual kill altered neglect death count/price/revision: %', v_quote;
  end if;

  -- --------------------------------------------------------------------------
  -- 5. Killed request on already-neglected pet counts as 'neglect' -> price 40;
  --    receipt retry after price change returns charged = false
  -- --------------------------------------------------------------------------

  reset role;
  update public.pets
  set last_petted_at = now() - interval '37 hours'
  where id = v_pet_3;

  set local role authenticated;
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_a::text, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );

  select * into v_death from public.begin_pet_death(v_pet_3, 'killed', 22, 18);
  if v_death.status <> 'claimed'
    or v_death.death_reason <> 'neglect'
    or v_death.killed_by is not null
  then
    raise exception 'FAIL: killed request on already-neglected pet must record neglect: % / % / %',
      v_death.status, v_death.death_reason, v_death.killed_by;
  end if;

  select revision into v_rev_after
  from public.space_sync_versions where space_id = v_space_1 and stream = 'pet_deaths';
  if v_rev_after <= v_rev_before then
    raise exception 'FAIL: second neglect death did not bump pet_deaths revision';
  end if;

  v_quote := public.get_pet_adoption_quote(v_space_1);
  if (v_quote ->> 'price')::int <> 40 or (v_quote ->> 'neglect_deaths')::int <> 2 then
    raise exception 'FAIL: expected price 40 after second neglect death, got %', v_quote;
  end if;

  -- Receipt retry for Pet 3 (adopted when price was 30) after price rose to 40 returns charged=false!
  v_res := public.adopt_pet(v_space_1, v_pet_3, v_world_1, 'fox', 'autumn-red', 'Maple', 22, 18, 30);
  if (v_res ->> 'charged')::boolean is not false
    or (v_res ->> 'cost')::int <> 30
    or (v_res ->> 'adoption_price')::int <> 40
    or (v_res ->> 'balance')::bigint <> 420
  then
    raise exception 'FAIL: receipt retry after price change failed: %', v_res;
  end if;

  -- --------------------------------------------------------------------------
  -- 6. adopt_pet lazy settlement detects overdue pet before charging
  -- --------------------------------------------------------------------------

  v_res := public.adopt_pet(v_space_1, v_pet_4, v_world_1, 'owl', 'tawny-bark', 'Pip', 23, 18, 40);
  if (v_res ->> 'balance')::bigint <> 380 then
    raise exception 'FAIL: Pet 4 adoption at 40 coins failed: %', v_res;
  end if;

  reset role;
  update public.pets set last_petted_at = now() - interval '37 hours' where id = v_pet_4;

  set local role authenticated;
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_b::text, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );

  -- Client still thinks price is 40 -> adopt_pet settles Pet 4 (price 50) -> PRICE_CHANGED, no charge.
  begin
    perform public.adopt_pet(v_space_1, v_pet_5, v_world_1, 'shiba', 'red-sesame', 'Yuzu', 24, 18, 40);
    raise exception 'FAIL: adopt_pet should have detected unsettled neglect and raised PRICE_CHANGED';
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_msg = message_text;
    if v_sqlstate <> 'P0001' or v_msg <> 'PRICE_CHANGED' then
      raise exception 'FAIL: unexpected error during lazy settlement check: % / %', v_sqlstate, v_msg;
    end if;
  end;

  -- Client calls adopt_pet with null expected_cost (or refreshes quote -> 50) -> settles Pet 4 AND charges 50!
  v_res := public.adopt_pet(v_space_1, v_pet_5, v_world_1, 'shiba', 'red-sesame', 'Yuzu', 24, 18, 50);
  if (v_res ->> 'charged')::boolean is not true
    or (v_res ->> 'cost')::int <> 50
    or (v_res ->> 'balance')::bigint <> 330
  then
    raise exception 'FAIL: adopt_pet lazy settlement + 50-coin charge failed: %', v_res;
  end if;

  select dying_at, death_reason into v_dying_at, v_death_reason from public.pets where id = v_pet_4;
  if v_dying_at is null or v_death_reason <> 'neglect' then
    raise exception 'FAIL: Pet 4 should be dying from neglect after adopt_pet settlement';
  end if;

  -- --------------------------------------------------------------------------
  -- 7. Future last_petted_at clamping
  -- --------------------------------------------------------------------------

  update public.pets
  set last_petted_at = now() + interval '10 years'
  where id = v_pet_5;

  select last_petted_at into v_last_petted from public.pets where id = v_pet_5;
  if v_last_petted is null or v_last_petted > now() + interval '1 second' then
    raise exception 'FAIL: future last_petted_at was not clamped to now(): %', v_last_petted;
  end if;

  -- Small clock skew (<= 5 min) is preserved.
  v_expected_skew := now() + interval '2 minutes';
  update public.pets
  set last_petted_at = v_expected_skew
  where id = v_pet_5;

  select last_petted_at into v_last_petted from public.pets where id = v_pet_5;
  if v_last_petted <> v_expected_skew then
    raise exception 'FAIL: benign 2-minute skew should be preserved (expected %, got %)', v_expected_skew, v_last_petted;
  end if;

  -- --------------------------------------------------------------------------
  -- 8. Access denials: direct death table writes, floor tamper, outsider, former, anon
  -- --------------------------------------------------------------------------

  begin
    insert into public.space_pet_neglect_deaths (pet_id, space_id, died_at)
    values (v_pet_6, v_space_1, now());
    raise exception 'FAIL: direct insert into space_pet_neglect_deaths succeeded';
  exception when insufficient_privilege then
    null;
  end;

  begin
    delete from public.space_pet_neglect_deaths where space_id = v_space_1;
    raise exception 'FAIL: direct delete on space_pet_neglect_deaths succeeded';
  exception when insufficient_privilege then
    null;
  end;

  begin
    update public.pets set neglect_clock_floor = now() + interval '100 years' where id = v_pet_5;
    raise exception 'FAIL: direct update on pets.neglect_clock_floor succeeded';
  exception when insufficient_privilege then
    null;
  end;

  begin
    perform public.settle_neglected_pets(v_space_1);
    raise exception 'FAIL: direct call to settle_neglected_pets succeeded for authenticated';
  exception when insufficient_privilege then
    null;
  end;

  -- Outsider C forbidden on get_pet_adoption_quote.
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_c::text, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );
  begin
    perform public.get_pet_adoption_quote(v_space_1);
    raise exception 'FAIL: outsider C got quote for Space 1';
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_msg = message_text;
    if v_sqlstate <> 'P0001' or v_msg <> 'FORBIDDEN' then
      raise exception 'FAIL: unexpected outsider quote error: % / %', v_sqlstate, v_msg;
    end if;
  end;

  -- Former member D forbidden on get_pet_adoption_quote.
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_d::text, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );
  begin
    perform public.get_pet_adoption_quote(v_space_1);
    raise exception 'FAIL: former member D got quote for Space 1';
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_msg = message_text;
    if v_sqlstate <> 'P0001' or v_msg <> 'FORBIDDEN' then
      raise exception 'FAIL: unexpected former-member quote error: % / %', v_sqlstate, v_msg;
    end if;
  end;

  -- Anonymous JWT rejected with AUTH_REQUIRED.
  perform pg_catalog.set_config(
    'request.jwt.claims',
    pg_catalog.jsonb_build_object('sub', v_user_a::text, 'role', 'authenticated', 'is_anonymous', true)::text,
    true
  );
  begin
    perform public.get_pet_adoption_quote(v_space_1);
    raise exception 'FAIL: anonymous JWT got quote for Space 1';
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_msg = message_text;
    if v_sqlstate <> 'P0001' or v_msg <> 'AUTH_REQUIRED' then
      raise exception 'FAIL: unexpected anonymous JWT quote error: % / %', v_sqlstate, v_msg;
    end if;
  end;

  -- Role anon rejected with insufficient_privilege.
  set local role anon;
  begin
    perform public.get_pet_adoption_quote(v_space_1);
    raise exception 'FAIL: anon role executed get_pet_adoption_quote';
  exception when insufficient_privilege then
    null;
  end;

  raise notice 'ALL PET_NEGLECT_PRICING_SQL_ASSERTIONS_PASSED';
end;
$test$;

rollback;
