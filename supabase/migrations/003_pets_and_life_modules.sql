-- ============================================================================
-- 003_pets_and_life_modules.sql
-- Multi-species pets and the six digital-twin life modules.
--
--   Tier 1  Shared space   pets, trips. gym_sessions: partner reads, owner writes.
--   Tier 2  Opt-in share   daily_checkins, project_goals. The partner reads a
--                          row only while shared_with_partner is true.
--   Tier 3  Owner only     journal_entries, cycle_logs. The partner gets 0 rows.
--
-- Safe to run more than once. Same conventions as 001: auth.uid() sits in a
-- scalar subquery, and column grants list what a player may write.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Pets
-- ----------------------------------------------------------------------------

alter table public.pets add column if not exists world_id uuid
  references public.worlds(id) on delete set null;
alter table public.pets add column if not exists species text not null default 'cat'
  check (species in ('cat', 'dog', 'bunny', 'fox', 'shiba', 'owl'));
alter table public.pets add column if not exists variant text not null default 'classic'
  check (char_length(variant) between 1 and 40);
alter table public.pets add column if not exists x numeric(6,2) not null default 23.6;
alter table public.pets add column if not exists y numeric(6,2) not null default 17.8;
alter table public.pets add column if not exists mood text not null default 'happy'
  check (mood in ('happy', 'playful', 'sleepy', 'curious', 'loved'));
alter table public.pets add column if not exists energy int not null default 80
  check (energy between 0 and 100);
alter table public.pets add column if not exists last_petted_at timestamptz;
alter table public.pets add column if not exists created_by uuid
  references public.profiles(id) on delete set null;

-- species replaces species_id. Clients write both, and either one may be left out.
alter table public.pets alter column species_id set default 'cat';
update public.pets set species = species_id
  where species = 'cat' and species_id in ('dog', 'bunny', 'fox', 'shiba', 'owl');

create index if not exists pets_world_idx on public.pets (world_id);

-- The policies from 001 stay as they are: every member of the space cares for
-- every pet in it.
grant insert (world_id, species, variant, x, y, mood, energy, last_petted_at, created_by)
  on public.pets to authenticated;
grant update (world_id, species, variant, x, y, mood, energy, last_petted_at, created_by)
  on public.pets to authenticated;

-- ----------------------------------------------------------------------------
-- Life modules
-- ----------------------------------------------------------------------------

create table if not exists public.daily_checkins (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  checkin_date date not null,
  mood text not null check (char_length(mood) between 1 and 40),
  energy int not null check (energy between 1 and 5),
  sleep_hours numeric(4,2) check (sleep_hours between 0 and 24),
  note text check (char_length(note) <= 2000),
  shared_with_partner boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (space_id, user_id, checkin_date)
);

create table if not exists public.gym_sessions (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  session_date date not null,
  title text not null check (char_length(title) between 1 and 120),
  exercises jsonb not null default '[]'::jsonb check (jsonb_typeof(exercises) = 'array'),
  duration_min int check (duration_min between 1 and 600),
  notes text check (char_length(notes) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.project_goals (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 120),
  category text not null default 'general' check (char_length(category) between 1 and 40),
  status text not null default 'active' check (status in ('active', 'paused', 'done')),
  progress_pct int not null default 0 check (progress_pct between 0 and 100),
  target_date date,
  shared_with_partner boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.trips (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces(id) on delete cascade,
  created_by uuid references public.profiles(id) on delete set null,
  title text not null check (char_length(title) between 1 and 120),
  destination text not null check (char_length(destination) between 1 and 120),
  start_date date,
  end_date date,
  status text not null default 'idea' check (status in ('idea', 'planned', 'booked', 'done')),
  notes text check (char_length(notes) <= 4000),
  checklist jsonb not null default '[]'::jsonb check (jsonb_typeof(checklist) = 'array'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- No space_id on purpose: there is nothing here that a partner could match on.
create table if not exists public.journal_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  entry_date date not null default current_date,
  title text not null default '' check (char_length(title) <= 160),
  body text not null check (char_length(body) between 1 and 20000),
  tags jsonb not null default '[]'::jsonb check (jsonb_typeof(tags) = 'array'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- space_id only tells get_partner_cycle_phase_summary where a shared summary may
-- be read. It opens no row to anybody.
create table if not exists public.cycle_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  space_id uuid references public.spaces(id) on delete set null,
  start_date date not null,
  end_date date,
  flow_level text not null default 'medium'
    check (flow_level in ('spotting', 'light', 'medium', 'heavy')),
  symptoms jsonb not null default '[]'::jsonb check (jsonb_typeof(symptoms) = 'array'),
  notes text check (char_length(notes) <= 2000),
  share_phase_summary boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists daily_checkins_space_idx
  on public.daily_checkins (space_id, checkin_date desc);
create index if not exists daily_checkins_user_idx on public.daily_checkins (user_id);
create index if not exists gym_sessions_space_idx
  on public.gym_sessions (space_id, session_date desc);
create index if not exists gym_sessions_user_idx on public.gym_sessions (user_id);
create index if not exists project_goals_space_idx on public.project_goals (space_id);
create index if not exists project_goals_user_idx on public.project_goals (user_id);
create index if not exists trips_space_idx on public.trips (space_id);
create index if not exists journal_entries_user_idx
  on public.journal_entries (user_id, entry_date desc);
create index if not exists cycle_logs_user_idx on public.cycle_logs (user_id, start_date desc);
create index if not exists cycle_logs_space_idx on public.cycle_logs (space_id);

drop trigger if exists daily_checkins_touch on public.daily_checkins;
create trigger daily_checkins_touch before update on public.daily_checkins
  for each row execute function public.touch_updated_at();
drop trigger if exists gym_sessions_touch on public.gym_sessions;
create trigger gym_sessions_touch before update on public.gym_sessions
  for each row execute function public.touch_updated_at();
drop trigger if exists project_goals_touch on public.project_goals;
create trigger project_goals_touch before update on public.project_goals
  for each row execute function public.touch_updated_at();
drop trigger if exists trips_touch on public.trips;
create trigger trips_touch before update on public.trips
  for each row execute function public.touch_updated_at();
drop trigger if exists journal_entries_touch on public.journal_entries;
create trigger journal_entries_touch before update on public.journal_entries
  for each row execute function public.touch_updated_at();
drop trigger if exists cycle_logs_touch on public.cycle_logs;
create trigger cycle_logs_touch before update on public.cycle_logs
  for each row execute function public.touch_updated_at();

-- ----------------------------------------------------------------------------
-- Row-level security
-- ----------------------------------------------------------------------------

alter table public.daily_checkins enable row level security;
alter table public.gym_sessions enable row level security;
alter table public.project_goals enable row level security;
alter table public.trips enable row level security;
alter table public.journal_entries enable row level security;
alter table public.cycle_logs enable row level security;

revoke all on public.daily_checkins, public.gym_sessions, public.project_goals, public.trips,
  public.journal_entries, public.cycle_logs
  from public, anon, authenticated;
grant all on public.daily_checkins, public.gym_sessions, public.project_goals, public.trips,
  public.journal_entries, public.cycle_logs
  to service_role;

-- daily_checkins: Tier 2. The owner decides, one check-in at a time.
grant select, delete on public.daily_checkins to authenticated;
grant insert (id, space_id, user_id, checkin_date, mood, energy, sleep_hours, note,
    shared_with_partner)
  on public.daily_checkins to authenticated;
grant update (checkin_date, mood, energy, sleep_hours, note, shared_with_partner)
  on public.daily_checkins to authenticated;
drop policy if exists daily_checkins_select on public.daily_checkins;
create policy daily_checkins_select on public.daily_checkins for select to authenticated
  using (public.is_space_member(space_id)
    and ((select auth.uid()) = user_id or shared_with_partner = true));
drop policy if exists daily_checkins_insert on public.daily_checkins;
create policy daily_checkins_insert on public.daily_checkins for insert to authenticated
  with check ((select auth.uid()) = user_id and public.is_space_member(space_id));
drop policy if exists daily_checkins_update on public.daily_checkins;
create policy daily_checkins_update on public.daily_checkins for update to authenticated
  using ((select auth.uid()) = user_id and public.is_space_member(space_id))
  with check ((select auth.uid()) = user_id and public.is_space_member(space_id));
drop policy if exists daily_checkins_delete on public.daily_checkins;
create policy daily_checkins_delete on public.daily_checkins for delete to authenticated
  using ((select auth.uid()) = user_id and public.is_space_member(space_id));

-- gym_sessions: both players read, only the owner writes.
grant select, delete on public.gym_sessions to authenticated;
grant insert (id, space_id, user_id, session_date, title, exercises, duration_min, notes)
  on public.gym_sessions to authenticated;
grant update (session_date, title, exercises, duration_min, notes)
  on public.gym_sessions to authenticated;
drop policy if exists gym_sessions_select on public.gym_sessions;
create policy gym_sessions_select on public.gym_sessions for select to authenticated
  using ((select auth.uid()) is not null and public.is_space_member(space_id));
drop policy if exists gym_sessions_insert on public.gym_sessions;
create policy gym_sessions_insert on public.gym_sessions for insert to authenticated
  with check ((select auth.uid()) = user_id and public.is_space_member(space_id));
drop policy if exists gym_sessions_update on public.gym_sessions;
create policy gym_sessions_update on public.gym_sessions for update to authenticated
  using ((select auth.uid()) = user_id and public.is_space_member(space_id))
  with check ((select auth.uid()) = user_id and public.is_space_member(space_id));
drop policy if exists gym_sessions_delete on public.gym_sessions;
create policy gym_sessions_delete on public.gym_sessions for delete to authenticated
  using ((select auth.uid()) = user_id and public.is_space_member(space_id));

-- project_goals: Tier 2.
grant select, delete on public.project_goals to authenticated;
grant insert (id, space_id, user_id, title, category, status, progress_pct, target_date,
    shared_with_partner)
  on public.project_goals to authenticated;
grant update (title, category, status, progress_pct, target_date, shared_with_partner)
  on public.project_goals to authenticated;
drop policy if exists project_goals_select on public.project_goals;
create policy project_goals_select on public.project_goals for select to authenticated
  using (public.is_space_member(space_id)
    and ((select auth.uid()) = user_id or shared_with_partner = true));
drop policy if exists project_goals_insert on public.project_goals;
create policy project_goals_insert on public.project_goals for insert to authenticated
  with check ((select auth.uid()) = user_id and public.is_space_member(space_id));
drop policy if exists project_goals_update on public.project_goals;
create policy project_goals_update on public.project_goals for update to authenticated
  using ((select auth.uid()) = user_id and public.is_space_member(space_id))
  with check ((select auth.uid()) = user_id and public.is_space_member(space_id));
drop policy if exists project_goals_delete on public.project_goals;
create policy project_goals_delete on public.project_goals for delete to authenticated
  using ((select auth.uid()) = user_id and public.is_space_member(space_id));

-- trips: Tier 1. Both players plan every trip, and created_by cannot be forged.
grant select, delete on public.trips to authenticated;
grant insert (id, space_id, created_by, title, destination, start_date, end_date, status, notes,
    checklist)
  on public.trips to authenticated;
grant update (title, destination, start_date, end_date, status, notes, checklist)
  on public.trips to authenticated;
drop policy if exists trips_select on public.trips;
create policy trips_select on public.trips for select to authenticated
  using ((select auth.uid()) is not null and public.is_space_member(space_id));
drop policy if exists trips_insert on public.trips;
create policy trips_insert on public.trips for insert to authenticated
  with check ((created_by is null or created_by = (select auth.uid()))
    and public.is_space_member(space_id));
drop policy if exists trips_update on public.trips;
create policy trips_update on public.trips for update to authenticated
  using ((select auth.uid()) is not null and public.is_space_member(space_id))
  with check ((select auth.uid()) is not null and public.is_space_member(space_id));
drop policy if exists trips_delete on public.trips;
create policy trips_delete on public.trips for delete to authenticated
  using ((select auth.uid()) is not null and public.is_space_member(space_id));

-- journal_entries: Tier 3. Nobody but the author, in any way.
grant select, delete on public.journal_entries to authenticated;
grant insert (id, user_id, entry_date, title, body, tags)
  on public.journal_entries to authenticated;
grant update (entry_date, title, body, tags) on public.journal_entries to authenticated;
drop policy if exists journal_entries_select on public.journal_entries;
create policy journal_entries_select on public.journal_entries for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists journal_entries_insert on public.journal_entries;
create policy journal_entries_insert on public.journal_entries for insert to authenticated
  with check ((select auth.uid()) = user_id);
drop policy if exists journal_entries_update on public.journal_entries;
create policy journal_entries_update on public.journal_entries for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
drop policy if exists journal_entries_delete on public.journal_entries;
create policy journal_entries_delete on public.journal_entries for delete to authenticated
  using ((select auth.uid()) = user_id);

-- cycle_logs: Tier 3. The partner reads no row, whatever share_phase_summary says.
grant select, delete on public.cycle_logs to authenticated;
grant insert (id, user_id, space_id, start_date, end_date, flow_level, symptoms, notes,
    share_phase_summary)
  on public.cycle_logs to authenticated;
grant update (space_id, start_date, end_date, flow_level, symptoms, notes, share_phase_summary)
  on public.cycle_logs to authenticated;
drop policy if exists cycle_logs_select on public.cycle_logs;
create policy cycle_logs_select on public.cycle_logs for select to authenticated
  using ((select auth.uid()) = user_id);
drop policy if exists cycle_logs_insert on public.cycle_logs;
create policy cycle_logs_insert on public.cycle_logs for insert to authenticated
  with check ((select auth.uid()) = user_id);
drop policy if exists cycle_logs_update on public.cycle_logs;
create policy cycle_logs_update on public.cycle_logs for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
drop policy if exists cycle_logs_delete on public.cycle_logs;
create policy cycle_logs_delete on public.cycle_logs for delete to authenticated
  using ((select auth.uid()) = user_id);

-- ----------------------------------------------------------------------------
-- RPC
-- ----------------------------------------------------------------------------

-- The dates of the partner's latest period, and nothing else. The latest log
-- decides: if it is not shared, an older shared one does not take its place.
create or replace function public.get_partner_cycle_phase_summary(p_space_id uuid)
returns table (start_date date, end_date date)
language sql stable security definer set search_path = public as $$
  select latest.start_date, latest.end_date
  from (
    select c.start_date, c.end_date, c.share_phase_summary
    from public.cycle_logs c
    join public.space_members m on m.space_id = c.space_id and m.user_id = c.user_id
    where c.space_id = p_space_id
      and c.user_id <> (select auth.uid())
      and public.is_space_member(p_space_id)
    order by c.start_date desc, c.created_at desc
    limit 1
  ) latest
  where latest.share_phase_summary = true;
$$;

revoke all on function public.get_partner_cycle_phase_summary(uuid)
  from public, anon, authenticated;
grant execute on function public.get_partner_cycle_phase_summary(uuid) to authenticated;
