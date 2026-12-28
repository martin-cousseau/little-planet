-- ============================================================================
-- 001_core_spaces_worlds.sql
-- Profiles, spaces, worlds, pets, chat and the coin ledger, with 3-tier RLS.
--
--   Tier 1  Shared space   Any member of the row's space.
--   Tier 2  Opt-in share   Owner writes, partner reads when shared. The life
--                          modules that need it arrive in a later migration.
--   Tier 3  Owner only     user_id = (select auth.uid()), partner gets 0 rows.
--
-- Conventions
--   * auth.uid() is always wrapped in a scalar subquery so that Postgres
--     evaluates it once per statement instead of once per row.
--   * RLS filters rows, not columns. Columns a player must not write (coins,
--     unlocked_items, is_default, ...) are withheld with column-level grants.
--   * An operation without both a grant and a policy is denied on purpose.
--     Those cases are called out next to each table.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Tables
-- ----------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'Player' check (char_length(display_name) between 1 and 40),
  avatar_config jsonb not null default '{}'::jsonb,
  timezone text not null default 'UTC' check (char_length(timezone) between 1 and 64),
  -- Two decimals (about 1 km) is plenty for weather and avoids storing a
  -- precise home location that the partner could read.
  weather_lat numeric(4,2) check (weather_lat between -90 and 90),
  weather_lon numeric(5,2) check (weather_lon between -180 and 180),
  coins int not null default 100 check (coins >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.spaces (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'Our Little Planet' check (char_length(name) between 1 and 60),
  invite_code text unique check (invite_code ~ '^[A-Z0-9]{12,32}$'),
  created_at timestamptz not null default now()
);

create table public.space_members (
  space_id uuid not null references public.spaces(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'member')),
  joined_at timestamptz not null default now(),
  -- What this member calls their partner. Null shows the default 'Partner'.
  partner_nickname text check (partner_nickname is null
    or char_length(btrim(partner_nickname)) between 1 and 40),
  primary key (space_id, user_id)
);
create index space_members_user_idx on public.space_members (user_id, joined_at);

-- space_id is the player's active space. It becomes null when they leave it, so
-- former partners lose access to it; the next bootstrap sets it again. The
-- composite key keeps every (space_id, user_id) pair a real membership.
create table public.wardrobe_state (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  space_id uuid references public.spaces(id) on delete set null,
  equipped jsonb not null default '{}'::jsonb,
  unlocked_items text[] not null default '{}',
  presets jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  foreign key (space_id, user_id)
    references public.space_members (space_id, user_id) on delete set null (space_id)
);
create index wardrobe_state_space_idx on public.wardrobe_state (space_id);

create table public.worlds (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces(id) on delete cascade,
  slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 64),
  title text not null check (char_length(title) between 1 and 80),
  render_mode text not null default 'modular_grid'
    check (render_mode in ('shell_hybrid', 'modular_grid')),
  shell_asset_id text,
  grid_width int not null default 24 check (grid_width between 8 and 64),
  grid_height int not null default 20 check (grid_height between 8 and 64),
  ambient_preset text not null default 'cozy_day',
  spawn_x numeric(5,2) not null default 10,
  spawn_y numeric(5,2) not null default 10,
  spawn_z numeric(4,2) not null default 0,
  floor_heightmap jsonb not null default '{}'::jsonb,
  wall_config jsonb not null default '{}'::jsonb,
  is_default boolean not null default false,
  sort_order int not null default 0,
  updated_at timestamptz not null default now(),
  unique (space_id, slug),
  -- Target of the composite keys below, which stop a row from pointing at a
  -- world that belongs to another space.
  unique (id, space_id)
);
create unique index worlds_one_default_idx on public.worlds (space_id) where is_default;

create table public.world_placements (
  id uuid primary key default gen_random_uuid(),
  world_id uuid not null,
  space_id uuid not null references public.spaces(id) on delete cascade,
  catalog_item_id text not null check (char_length(catalog_item_id) between 1 and 80),
  tile_x int not null check (tile_x between 0 and 63),
  tile_y int not null check (tile_y between 0 and 63),
  elevation numeric(4,2) not null default 0,
  rotation smallint not null default 0 check (rotation in (0, 1, 2, 3)),
  variant text,
  station_module text,
  portal_target_world_id uuid,
  portal_target_x int,
  portal_target_y int,
  placed_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  foreign key (world_id, space_id)
    references public.worlds (id, space_id) on delete cascade,
  foreign key (portal_target_world_id, space_id)
    references public.worlds (id, space_id) on delete set null (portal_target_world_id)
);
create index world_placements_world_idx on public.world_placements (world_id);
create index world_placements_space_idx on public.world_placements (space_id);

create table public.pets (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces(id) on delete cascade,
  species_id text not null check (char_length(species_id) between 1 and 80),
  name text not null check (char_length(name) between 1 and 40),
  appearance jsonb not null default '{}'::jsonb,
  home_world_id uuid,
  following_user_id uuid,
  affection int not null default 50 check (affection between 0 and 100),
  last_cared_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (home_world_id, space_id)
    references public.worlds (id, space_id) on delete set null (home_world_id),
  foreign key (space_id, following_user_id)
    references public.space_members (space_id, user_id) on delete set null (following_user_id)
);
create index pets_space_idx on public.pets (space_id);

create table public.room_messages (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces(id) on delete cascade,
  world_id uuid not null,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 280),
  emote_id text,
  created_at timestamptz not null default now(),
  foreign key (world_id, space_id)
    references public.worlds (id, space_id) on delete cascade
);
create index room_messages_world_idx on public.room_messages (world_id, created_at desc);
create index room_messages_space_idx on public.room_messages (space_id);

-- Append-only. A reward writes its row with a stable idempotency_key and
-- ON CONFLICT DO NOTHING, and changes profiles.coins only if a row was added.
create table public.coin_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  space_id uuid references public.spaces(id) on delete set null,
  delta int not null check (delta <> 0),
  reason text not null check (char_length(reason) between 1 and 80),
  idempotency_key text not null check (char_length(idempotency_key) between 1 and 160),
  created_at timestamptz not null default now(),
  unique (user_id, idempotency_key)
);
create index coin_ledger_user_idx on public.coin_ledger (user_id, created_at desc);

-- ----------------------------------------------------------------------------
-- RLS helpers
-- SECURITY DEFINER lets them read space_members without recursing into its own
-- policies. Every object is schema-qualified and search_path is locked.
-- ----------------------------------------------------------------------------

create or replace function public.is_space_member(p_space_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.space_members m
    where m.space_id = p_space_id and m.user_id = (select auth.uid())
  );
$$;

create or replace function public.is_space_owner(p_space_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.space_members m
    where m.space_id = p_space_id and m.user_id = (select auth.uid()) and m.role = 'owner'
  );
$$;

create or replace function public.shares_space_with(p_user_id uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.space_members mine
    join public.space_members theirs on theirs.space_id = mine.space_id
    where mine.user_id = (select auth.uid()) and theirs.user_id = p_user_id
  );
$$;

create or replace function public.touch_updated_at()
returns trigger
language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();
create trigger wardrobe_state_touch before update on public.wardrobe_state
  for each row execute function public.touch_updated_at();
create trigger worlds_touch before update on public.worlds
  for each row execute function public.touch_updated_at();
create trigger world_placements_touch before update on public.world_placements
  for each row execute function public.touch_updated_at();

-- ----------------------------------------------------------------------------
-- Row-level security
-- ----------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.spaces enable row level security;
alter table public.space_members enable row level security;
alter table public.wardrobe_state enable row level security;
alter table public.worlds enable row level security;
alter table public.world_placements enable row level security;
alter table public.pets enable row level security;
alter table public.room_messages enable row level security;
alter table public.coin_ledger enable row level security;

-- Supabase grants broad table privileges by default. Start from nothing.
revoke all on public.profiles, public.spaces, public.space_members, public.wardrobe_state,
  public.worlds, public.world_placements, public.pets, public.room_messages, public.coin_ledger
  from public, anon, authenticated;
grant all on public.profiles, public.spaces, public.space_members, public.wardrobe_state,
  public.worlds, public.world_placements, public.pets, public.room_messages, public.coin_ledger
  to service_role;

-- profiles: Tier 1 read, owner write. INSERT happens in ensure_player_bootstrap
-- and DELETE by removing the auth user. coins is not writable by players.
grant select on public.profiles to authenticated;
grant update (display_name, avatar_config, timezone, weather_lat, weather_lon)
  on public.profiles to authenticated;
create policy profiles_select on public.profiles for select to authenticated
  using (id = (select auth.uid()) or public.shares_space_with(id));
create policy profiles_update on public.profiles for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- spaces: members read, the owner renames or rotates the invite code. INSERT
-- happens in ensure_player_bootstrap. No client DELETE.
grant select on public.spaces to authenticated;
grant update (name, invite_code) on public.spaces to authenticated;
create policy spaces_select on public.spaces for select to authenticated
  using ((select auth.uid()) is not null and public.is_space_member(id));
create policy spaces_update on public.spaces for update to authenticated
  using ((select auth.uid()) is not null and public.is_space_owner(id))
  with check ((select auth.uid()) is not null and public.is_space_owner(id));

-- space_members: members read. A member can leave and the owner can remove a
-- member. No client INSERT, and UPDATE covers partner_nickname on the caller's
-- own row only, or a player could join any space or promote themselves.
grant select, delete on public.space_members to authenticated;
grant update (partner_nickname) on public.space_members to authenticated;
create policy space_members_select on public.space_members for select to authenticated
  using (user_id = (select auth.uid()) or public.is_space_member(space_id));
create policy space_members_update on public.space_members for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
create policy space_members_delete on public.space_members for delete to authenticated
  using (role = 'member'
    and (user_id = (select auth.uid()) or public.is_space_owner(space_id)));

-- wardrobe_state: Tier 1. Partners dress each other, so any member of the space
-- reads and writes every wardrobe in it. The composite key to space_members
-- stops a write from targeting someone outside the space. unlocked_items belongs
-- to the economy and is in no client grant.
grant select on public.wardrobe_state to authenticated;
grant insert (space_id, user_id, equipped, presets) on public.wardrobe_state to authenticated;
grant update (space_id, equipped, presets) on public.wardrobe_state to authenticated;
create policy wardrobe_state_select on public.wardrobe_state for select to authenticated
  using (user_id = (select auth.uid()) or public.is_space_member(space_id));
create policy wardrobe_state_insert on public.wardrobe_state for insert to authenticated
  with check ((select auth.uid()) is not null and public.is_space_member(space_id));
-- The owner clause in USING lets players reattach a wardrobe that has no space.
create policy wardrobe_state_update on public.wardrobe_state for update to authenticated
  using (user_id = (select auth.uid()) or public.is_space_member(space_id))
  with check ((select auth.uid()) is not null and public.is_space_member(space_id));

-- worlds: Tier 1. The default hub cannot be deleted, and only the bootstrap
-- can set is_default.
grant select, delete on public.worlds to authenticated;
grant insert (id, space_id, slug, title, render_mode, shell_asset_id, grid_width, grid_height,
    ambient_preset, spawn_x, spawn_y, spawn_z, floor_heightmap, wall_config, sort_order)
  on public.worlds to authenticated;
grant update (slug, title, render_mode, shell_asset_id, grid_width, grid_height,
    ambient_preset, spawn_x, spawn_y, spawn_z, floor_heightmap, wall_config, sort_order)
  on public.worlds to authenticated;
create policy worlds_select on public.worlds for select to authenticated
  using ((select auth.uid()) is not null and public.is_space_member(space_id));
create policy worlds_insert on public.worlds for insert to authenticated
  with check ((select auth.uid()) is not null and public.is_space_member(space_id));
create policy worlds_update on public.worlds for update to authenticated
  using ((select auth.uid()) is not null and public.is_space_member(space_id))
  with check ((select auth.uid()) is not null and public.is_space_member(space_id));
create policy worlds_delete on public.worlds for delete to authenticated
  using ((select auth.uid()) is not null and not is_default and public.is_space_member(space_id));

-- world_placements: Tier 1. Both players build, and placed_by cannot be forged.
grant select, delete on public.world_placements to authenticated;
grant insert (id, world_id, space_id, catalog_item_id, tile_x, tile_y, elevation, rotation,
    variant, station_module, portal_target_world_id, portal_target_x, portal_target_y, placed_by)
  on public.world_placements to authenticated;
grant update (tile_x, tile_y, elevation, rotation, variant, station_module,
    portal_target_world_id, portal_target_x, portal_target_y)
  on public.world_placements to authenticated;
create policy world_placements_select on public.world_placements for select to authenticated
  using ((select auth.uid()) is not null and public.is_space_member(space_id));
create policy world_placements_insert on public.world_placements for insert to authenticated
  with check (placed_by = (select auth.uid()) and public.is_space_member(space_id));
create policy world_placements_update on public.world_placements for update to authenticated
  using ((select auth.uid()) is not null and public.is_space_member(space_id))
  with check ((select auth.uid()) is not null and public.is_space_member(space_id));
create policy world_placements_delete on public.world_placements for delete to authenticated
  using ((select auth.uid()) is not null and public.is_space_member(space_id));

-- pets: Tier 1. Both players care for every pet in the space.
grant select, delete on public.pets to authenticated;
grant insert (id, space_id, species_id, name, appearance, home_world_id, following_user_id)
  on public.pets to authenticated;
grant update (name, appearance, home_world_id, following_user_id, affection, last_cared_at)
  on public.pets to authenticated;
create policy pets_select on public.pets for select to authenticated
  using ((select auth.uid()) is not null and public.is_space_member(space_id));
create policy pets_insert on public.pets for insert to authenticated
  with check ((select auth.uid()) is not null and public.is_space_member(space_id));
create policy pets_update on public.pets for update to authenticated
  using ((select auth.uid()) is not null and public.is_space_member(space_id))
  with check ((select auth.uid()) is not null and public.is_space_member(space_id));
create policy pets_delete on public.pets for delete to authenticated
  using ((select auth.uid()) is not null and public.is_space_member(space_id));

-- room_messages: Tier 1 read. Only the sender writes or deletes. No UPDATE.
grant select, delete on public.room_messages to authenticated;
grant insert (id, space_id, world_id, sender_id, body, emote_id)
  on public.room_messages to authenticated;
create policy room_messages_select on public.room_messages for select to authenticated
  using ((select auth.uid()) is not null and public.is_space_member(space_id));
create policy room_messages_insert on public.room_messages for insert to authenticated
  with check (sender_id = (select auth.uid()) and public.is_space_member(space_id));
create policy room_messages_delete on public.room_messages for delete to authenticated
  using (sender_id = (select auth.uid()));

-- coin_ledger: Tier 3, read only. Rewards are written by trusted functions.
grant select on public.coin_ledger to authenticated;
create policy coin_ledger_select on public.coin_ledger for select to authenticated
  using (user_id = (select auth.uid()));

-- ----------------------------------------------------------------------------
-- RPCs
-- ----------------------------------------------------------------------------

-- Idempotent. Creates the profile, joins a space by invite code or creates one,
-- initializes the wardrobe and seeds the University Coffee Atrium.
-- Returns {"user_id", "space_id", "world_id"} for the active space.
create or replace function public.ensure_player_bootstrap(
  p_display_name text default null,
  p_invite_code text default null
)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := (select auth.uid());
  v_code text := nullif(upper(btrim(p_invite_code)), '');
  v_added uuid;
  v_space uuid;
  v_world uuid;
begin
  if v_user is null or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  -- Two tabs signing in at once must not create two spaces.
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));

  insert into public.profiles (id, display_name)
  values (v_user, coalesce(nullif(left(btrim(p_display_name), 40), ''), 'Player'))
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
      values (upper(left(replace(gen_random_uuid()::text, '-', ''), 12)))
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
    insert into public.worlds (space_id, slug, title, render_mode, shell_asset_id,
      grid_width, grid_height, is_default)
    values (v_space, 'university-coffee-atrium', 'University Coffee Atrium', 'shell_hybrid',
      'university_coffee_atrium_v1', 24, 20, true)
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

  return jsonb_build_object('user_id', v_user, 'space_id', v_space, 'world_id', v_world);
end;
$$;

-- Heartbeat for the daily cron. Returns the database time and exposes no data.
create or replace function public.keep_alive()
returns timestamptz
language sql volatile security definer set search_path = public as $$
  select now();
$$;

-- Functions are executable by everyone by default. Grant only what is needed.
revoke all on function public.is_space_member(uuid), public.is_space_owner(uuid),
  public.shares_space_with(uuid), public.touch_updated_at(),
  public.ensure_player_bootstrap(text, text), public.keep_alive()
  from public, anon, authenticated;
grant execute on function public.is_space_member(uuid), public.is_space_owner(uuid),
  public.shares_space_with(uuid), public.ensure_player_bootstrap(text, text)
  to authenticated;
grant execute on function public.keep_alive() to anon, authenticated, service_role;
