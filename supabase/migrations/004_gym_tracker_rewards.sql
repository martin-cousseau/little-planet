-- ============================================================================
-- 004_gym_tracker_rewards.sql
-- Gym programs, workout logs, and the coins and room gifts that workouts earn.
--
--   Tier 3  Owner only     Programs, sessions, exercises, workout and set logs.
--   Tier 1  Shared space   The currency ledger and gifts: members of the space
--                          read them, and each player writes only their own rows.
--
-- Safe to run more than once. Row IDs come from the client, so a workout that
-- was logged offline can be sent again without being stored or rewarded twice.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Tables
-- ----------------------------------------------------------------------------

create table if not exists public.gym_programs (
  id uuid primary key default gen_random_uuid(),
  space_id uuid references public.spaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  description text not null default '' check (char_length(description) <= 400),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.gym_program_sessions (
  id uuid primary key default gen_random_uuid(),
  program_id uuid not null references public.gym_programs(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.gym_session_exercises (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.gym_program_sessions(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 100),
  target_sets int not null default 3 check (target_sets between 1 and 30),
  -- Text, because "8-12", "AMRAP" and "30 s" are all targets.
  target_reps text not null default '8-12' check (char_length(target_reps) between 1 and 32),
  rest_seconds int not null default 90 check (rest_seconds between 0 and 900),
  sort_order int not null default 0,
  notes text not null default '' check (char_length(notes) <= 400)
);

-- A log keeps its own session_name, so history survives a deleted program.
create table if not exists public.gym_workout_logs (
  id uuid primary key default gen_random_uuid(),
  space_id uuid references public.spaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  program_id uuid references public.gym_programs(id) on delete set null,
  session_id uuid references public.gym_program_sessions(id) on delete set null,
  session_name text not null check (char_length(session_name) between 1 and 80),
  started_at timestamptz not null default now(),
  finished_at timestamptz not null default now(),
  duration_seconds int not null default 0 check (duration_seconds >= 0),
  total_volume_kg numeric(10,2) not null default 0 check (total_volume_kg >= 0),
  coins_awarded int not null default 0 check (coins_awarded >= 0),
  gift_unlocked text,
  notes text not null default '' check (char_length(notes) <= 1000)
);

create table if not exists public.gym_set_logs (
  id uuid primary key default gen_random_uuid(),
  workout_log_id uuid not null references public.gym_workout_logs(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  exercise_name text not null check (char_length(exercise_name) between 1 and 100),
  set_index int not null check (set_index >= 0),
  weight_kg numeric(7,2) not null default 0 check (weight_kg >= 0),
  reps int not null default 0 check (reps >= 0),
  completed boolean not null default false,
  created_at timestamptz not null default now()
);

-- The balance is the sum of delta. A workout reward reuses the workout's ID as
-- its row ID, which makes it idempotent and keeps it after the log is deleted.
create table if not exists public.space_currency_ledger (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  delta int not null,
  reason text not null check (char_length(reason) between 1 and 64),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.space_gifts (
  id uuid primary key default gen_random_uuid(),
  space_id uuid not null references public.spaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  gift_key text not null check (char_length(gift_key) between 1 and 64),
  gift_label text not null check (char_length(gift_label) between 1 and 100),
  source text not null default 'gym_milestone' check (char_length(source) between 1 and 64),
  unlocked_at timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- Indexes
-- ----------------------------------------------------------------------------

create index if not exists gym_programs_user_idx
  on public.gym_programs (user_id, created_at);
create index if not exists gym_programs_space_idx
  on public.gym_programs (space_id);
create index if not exists gym_program_sessions_program_idx
  on public.gym_program_sessions (program_id, sort_order);
create index if not exists gym_program_sessions_user_idx
  on public.gym_program_sessions (user_id);
create index if not exists gym_session_exercises_session_idx
  on public.gym_session_exercises (session_id, sort_order);
create index if not exists gym_session_exercises_user_idx
  on public.gym_session_exercises (user_id);
create index if not exists gym_workout_logs_user_idx
  on public.gym_workout_logs (user_id, finished_at desc);
create index if not exists gym_workout_logs_space_idx
  on public.gym_workout_logs (space_id);
create index if not exists gym_workout_logs_program_idx
  on public.gym_workout_logs (program_id);
create index if not exists gym_workout_logs_session_idx
  on public.gym_workout_logs (session_id);
create index if not exists gym_set_logs_workout_idx
  on public.gym_set_logs (workout_log_id, set_index);
create index if not exists gym_set_logs_user_idx
  on public.gym_set_logs (user_id);
create index if not exists space_currency_ledger_space_idx
  on public.space_currency_ledger (space_id, created_at desc);
create index if not exists space_currency_ledger_user_idx
  on public.space_currency_ledger (user_id);
create index if not exists space_gifts_user_idx
  on public.space_gifts (user_id);
-- A gift unlocks once per player and space. Also serves lookups by space_id.
create unique index if not exists space_gifts_once_idx
  on public.space_gifts (space_id, user_id, gift_key);

-- ----------------------------------------------------------------------------
-- Row-level security
-- ----------------------------------------------------------------------------

alter table public.gym_programs enable row level security;
alter table public.gym_program_sessions enable row level security;
alter table public.gym_session_exercises enable row level security;
alter table public.gym_workout_logs enable row level security;
alter table public.gym_set_logs enable row level security;
alter table public.space_currency_ledger enable row level security;
alter table public.space_gifts enable row level security;

-- Supabase grants broad table privileges by default. Start from nothing.
revoke all on public.gym_programs, public.gym_program_sessions, public.gym_session_exercises,
  public.gym_workout_logs, public.gym_set_logs, public.space_currency_ledger, public.space_gifts
  from public, anon, authenticated;
grant select, insert, update, delete on public.gym_programs, public.gym_program_sessions, public.gym_session_exercises,
  public.gym_workout_logs, public.gym_set_logs, public.space_currency_ledger, public.space_gifts
  to authenticated;
grant all on public.gym_programs, public.gym_program_sessions, public.gym_session_exercises,
  public.gym_workout_logs, public.gym_set_logs, public.space_currency_ledger, public.space_gifts
  to service_role;

-- Tier 3: training data is private, also from the partner.

-- gym_programs
drop policy if exists gym_programs_select on public.gym_programs;
create policy gym_programs_select on public.gym_programs for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists gym_programs_insert on public.gym_programs;
create policy gym_programs_insert on public.gym_programs for insert to authenticated
  with check (user_id = (select auth.uid()));
drop policy if exists gym_programs_update on public.gym_programs;
create policy gym_programs_update on public.gym_programs for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
drop policy if exists gym_programs_delete on public.gym_programs;
create policy gym_programs_delete on public.gym_programs for delete to authenticated
  using (user_id = (select auth.uid()));

-- gym_program_sessions
drop policy if exists gym_program_sessions_select on public.gym_program_sessions;
create policy gym_program_sessions_select on public.gym_program_sessions for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists gym_program_sessions_insert on public.gym_program_sessions;
create policy gym_program_sessions_insert on public.gym_program_sessions for insert to authenticated
  with check (user_id = (select auth.uid()));
drop policy if exists gym_program_sessions_update on public.gym_program_sessions;
create policy gym_program_sessions_update on public.gym_program_sessions for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
drop policy if exists gym_program_sessions_delete on public.gym_program_sessions;
create policy gym_program_sessions_delete on public.gym_program_sessions for delete to authenticated
  using (user_id = (select auth.uid()));

-- gym_session_exercises
drop policy if exists gym_session_exercises_select on public.gym_session_exercises;
create policy gym_session_exercises_select on public.gym_session_exercises for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists gym_session_exercises_insert on public.gym_session_exercises;
create policy gym_session_exercises_insert on public.gym_session_exercises for insert to authenticated
  with check (user_id = (select auth.uid()));
drop policy if exists gym_session_exercises_update on public.gym_session_exercises;
create policy gym_session_exercises_update on public.gym_session_exercises for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
drop policy if exists gym_session_exercises_delete on public.gym_session_exercises;
create policy gym_session_exercises_delete on public.gym_session_exercises for delete to authenticated
  using (user_id = (select auth.uid()));

-- gym_workout_logs
drop policy if exists gym_workout_logs_select on public.gym_workout_logs;
create policy gym_workout_logs_select on public.gym_workout_logs for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists gym_workout_logs_insert on public.gym_workout_logs;
create policy gym_workout_logs_insert on public.gym_workout_logs for insert to authenticated
  with check (user_id = (select auth.uid()));
drop policy if exists gym_workout_logs_update on public.gym_workout_logs;
create policy gym_workout_logs_update on public.gym_workout_logs for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
drop policy if exists gym_workout_logs_delete on public.gym_workout_logs;
create policy gym_workout_logs_delete on public.gym_workout_logs for delete to authenticated
  using (user_id = (select auth.uid()));

-- gym_set_logs
drop policy if exists gym_set_logs_select on public.gym_set_logs;
create policy gym_set_logs_select on public.gym_set_logs for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists gym_set_logs_insert on public.gym_set_logs;
create policy gym_set_logs_insert on public.gym_set_logs for insert to authenticated
  with check (user_id = (select auth.uid()));
drop policy if exists gym_set_logs_update on public.gym_set_logs;
create policy gym_set_logs_update on public.gym_set_logs for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
drop policy if exists gym_set_logs_delete on public.gym_set_logs;
create policy gym_set_logs_delete on public.gym_set_logs for delete to authenticated
  using (user_id = (select auth.uid()));

-- Tier 1 read: both players see the coins and gifts of their space. Writes stay
-- limited to the player's own rows in a space they belong to.

-- space_currency_ledger
drop policy if exists space_currency_ledger_select on public.space_currency_ledger;
create policy space_currency_ledger_select on public.space_currency_ledger for select to authenticated
  using (user_id = (select auth.uid()) or public.is_space_member(space_id));
drop policy if exists space_currency_ledger_insert on public.space_currency_ledger;
create policy space_currency_ledger_insert on public.space_currency_ledger for insert to authenticated
  with check (user_id = (select auth.uid()) and public.is_space_member(space_id));
drop policy if exists space_currency_ledger_update on public.space_currency_ledger;
create policy space_currency_ledger_update on public.space_currency_ledger for update to authenticated
  using (user_id = (select auth.uid()) and public.is_space_member(space_id))
  with check (user_id = (select auth.uid()) and public.is_space_member(space_id));
drop policy if exists space_currency_ledger_delete on public.space_currency_ledger;
create policy space_currency_ledger_delete on public.space_currency_ledger for delete to authenticated
  using (user_id = (select auth.uid()) and public.is_space_member(space_id));

-- space_gifts
drop policy if exists space_gifts_select on public.space_gifts;
create policy space_gifts_select on public.space_gifts for select to authenticated
  using (user_id = (select auth.uid()) or public.is_space_member(space_id));
drop policy if exists space_gifts_insert on public.space_gifts;
create policy space_gifts_insert on public.space_gifts for insert to authenticated
  with check (user_id = (select auth.uid()) and public.is_space_member(space_id));
drop policy if exists space_gifts_update on public.space_gifts;
create policy space_gifts_update on public.space_gifts for update to authenticated
  using (user_id = (select auth.uid()) and public.is_space_member(space_id))
  with check (user_id = (select auth.uid()) and public.is_space_member(space_id));
drop policy if exists space_gifts_delete on public.space_gifts;
create policy space_gifts_delete on public.space_gifts for delete to authenticated
  using (user_id = (select auth.uid()) and public.is_space_member(space_id));
