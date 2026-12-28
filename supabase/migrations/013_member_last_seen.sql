-- ============================================================================
-- 013_member_last_seen.sql
-- Persisted last-connected timestamp on public.space_members.
--
--   * Adds nullable last_seen_at timestamptz to public.space_members.
--   * Grants explicit column-level SELECT on last_seen_at to authenticated
--     (row visibility remains governed by space_members_select RLS).
--   * Direct client UPDATE on last_seen_at is NOT granted; writes go solely
--     through the touch_last_seen(uuid) SECURITY DEFINER RPC, which stamps
--     now() only on the authenticated caller's own membership row.
--
-- Safe to run more than once (IF NOT EXISTS / CREATE OR REPLACE / grants).
-- ============================================================================

begin;

alter table public.space_members
  add column if not exists last_seen_at timestamptz;

grant select (last_seen_at) on public.space_members to authenticated;

create or replace function public.touch_last_seen(
  p_space_id uuid
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user uuid := (select auth.uid());
  v_now timestamptz := now();
  v_updated timestamptz;
begin
  if v_user is null or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  if p_space_id is null or not public.is_space_member(p_space_id) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  update public.space_members as m
     set last_seen_at = greatest(coalesce(m.last_seen_at, v_now), v_now)
   where m.space_id = p_space_id
     and m.user_id = v_user
  returning m.last_seen_at into v_updated;

  if v_updated is null then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  return v_updated;
end;
$function$;

revoke all on function public.touch_last_seen(uuid)
  from public, anon, authenticated;
grant execute on function public.touch_last_seen(uuid)
  to authenticated;

commit;
