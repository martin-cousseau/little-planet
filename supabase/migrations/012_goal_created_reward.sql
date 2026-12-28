-- ============================================================================
-- 012_goal_created_reward.sql
-- Award +5 Sunlit Coins to the shared planet balance when a member adds a goal.
--
--   Idempotent per goal: source_ref 'goal_created:<goal_id>' is unique per space.
--   Only the goal's author can claim it, and only for a goal that exists in the
--   space. Editing, completing, or deleting a goal does not award again and does
--   not reverse a reward already written.
--
-- Safe to run more than once (CREATE OR REPLACE / explicit grants).
-- ============================================================================

create or replace function public.award_goal_created(
  p_space_id uuid,
  p_goal_id uuid
)
returns table (awarded boolean, balance int)
language plpgsql security definer set search_path = public as $$
declare
  v_user uuid := (select auth.uid());
  v_source_ref text;
  v_inserted_id uuid;
  v_balance int;
begin
  if v_user is null or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  if p_space_id is null or not public.is_space_member(p_space_id) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  -- Only reward a goal the caller actually saved in this space.
  if p_goal_id is null or not exists (
    select 1 from public.project_goals g
    where g.id = p_goal_id
      and g.space_id = p_space_id
      and g.user_id = v_user
  ) then
    select coalesce(sum(l.delta), 0)::int into v_balance
    from public.space_currency_ledger l where l.space_id = p_space_id;
    return query select false, coalesce(v_balance, 0);
    return;
  end if;

  -- Serialize awards per space so concurrent partner rewards see an exact sum.
  perform pg_advisory_xact_lock(hashtextextended('space_coins:' || p_space_id::text, 0));

  v_source_ref := 'goal_created:' || p_goal_id::text;

  insert into public.space_currency_ledger (
    space_id, user_id, delta, reason, source_ref, metadata
  )
  values (
    p_space_id,
    v_user,
    5,
    'goal_created',
    v_source_ref,
    jsonb_build_object('goal_id', p_goal_id::text)
  )
  on conflict (space_id, source_ref) where source_ref is not null do nothing
  returning id into v_inserted_id;

  select coalesce(sum(l.delta), 0)::int
  into v_balance
  from public.space_currency_ledger l
  where l.space_id = p_space_id;

  return query select (v_inserted_id is not null), coalesce(v_balance, 0);
end;
$$;

revoke all on function public.award_goal_created(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.award_goal_created(uuid, uuid)
  to authenticated, service_role;
