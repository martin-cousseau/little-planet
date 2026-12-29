-- ============================================================================
-- 027_map_pin_height.sql
-- LIT-168: Remembers on which floor a map pin was put, so that a note below the
-- loft no longer shows up on top of it.
--
--   world_z   The height of that floor in elevation steps, like the z of a player.
--             It only says which floor is meant: a pin follows its floor when that
--             is raised or lowered. Null means the highest floor there. This is what
--             every pin meant before, so rows and tabs from then keep working.
--   Access    Whoever may write world_x and world_y may write world_z. The policies,
--             the triggers and every other grant stay as 015 has left them.
--
-- Apply this before you deploy the application: a new one cannot save pins without
-- the column. An application from before does not notice it.
--
-- Needs 015. Running 015 again takes the new grants away, until this file is run after
-- it. Safe to run more than once. There is no BEGIN/COMMIT, so that it also runs within
-- the transaction of a migration runner.
-- ============================================================================

do $check$
begin
  if to_regclass('public.map_pinned_notes') is null then
    raise exception 'Apply 015 before 027_map_pin_height.sql.';
  end if;
end;
$check$;

alter table public.map_pinned_notes add column if not exists world_z double precision;

do $migration$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conrelid = 'public.map_pinned_notes'::regclass
      and conname = 'map_pinned_notes_world_z_check'
  ) then
    alter table public.map_pinned_notes
      add constraint map_pinned_notes_world_z_check check (world_z between -1000 and 1000);
  end if;
end;
$migration$;

comment on column public.map_pinned_notes.world_z is
  'Height of the floor that the pin was put on, in elevation steps. Null means the highest floor there.';

grant insert (world_z), update (world_z) on public.map_pinned_notes to authenticated;
