-- ============================================================================
-- 007_partner_wardrobe_sync.sql
-- Atomic cross-member wardrobe persistence RPC + Realtime publication for
-- public.wardrobe_state. Safe to run more than once.
-- ============================================================================

create or replace function public.update_member_outfit(
  p_space_id uuid,
  p_target_user_id uuid,
  p_outfit jsonb
)
returns table (
  user_id uuid,
  space_id uuid,
  equipped jsonb,
  presets jsonb,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller uuid := (select auth.uid());
  v_patch jsonb := '{}'::jsonb;
  v_key text;
  v_val jsonb;
  v_pres text;
begin
  if v_caller is null or coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') = 'true' then
    raise exception 'AUTH_REQUIRED' using errcode = 'P0001';
  end if;

  if p_space_id is null or p_target_user_id is null then
    raise exception 'INVALID_ARGUMENT' using errcode = 'P0001';
  end if;

  if p_outfit is null or jsonb_typeof(p_outfit) <> 'object' then
    raise exception 'INVALID_OUTFIT' using errcode = 'P0001';
  end if;

  -- Both caller and target must belong to p_space_id.
  if not exists (
    select 1 from public.space_members m
    where m.space_id = p_space_id and m.user_id = v_caller
  ) or not exists (
    select 1 from public.space_members m
    where m.space_id = p_space_id and m.user_id = p_target_user_id
  ) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  -- Copy only allowlisted outfit slots so callers cannot inject arbitrary keys.
  for v_key in
    select unnest(array[
      'skinTone', 'hairStyle', 'hairColor', 'top', 'bottom', 'accessory', 'presentation'
    ])
  loop
    if p_outfit ? v_key then
      v_val := p_outfit -> v_key;
      if jsonb_typeof(v_val) = 'string' then
        if v_key = 'presentation' then
          v_pres := v_val #>> '{}';
          if v_pres in ('male', 'female') then
            v_patch := v_patch || jsonb_build_object(v_key, v_val);
          end if;
        elsif char_length(v_val #>> '{}') between 1 and 64 then
          v_patch := v_patch || jsonb_build_object(v_key, v_val);
        end if;
      end if;
    end if;
  end loop;

  if v_patch = '{}'::jsonb then
    raise exception 'INVALID_OUTFIT' using errcode = 'P0001';
  end if;

  -- Keep profiles.avatar_config.presentation in sync without dropping other keys.
  if v_pres in ('male', 'female') then
    update public.profiles p
    set avatar_config = coalesce(p.avatar_config, '{}'::jsonb)
      || jsonb_build_object('presentation', v_pres)
    where p.id = p_target_user_id;
  end if;

  -- Atomic upsert into wardrobe_state; handles missing rows and space_id IS NULL.
  return query
  insert into public.wardrobe_state as ws (user_id, space_id, equipped)
  values (p_target_user_id, p_space_id, v_patch)
  on conflict (user_id) do update
    set space_id = excluded.space_id,
        equipped = coalesce(ws.equipped, '{}'::jsonb) || excluded.equipped,
        updated_at = now()
  returning ws.user_id, ws.space_id, ws.equipped, ws.presets, ws.updated_at;
end;
$$;

revoke all on function public.update_member_outfit(uuid, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.update_member_outfit(uuid, uuid, jsonb)
  to authenticated, service_role;

-- Durable Realtime publication for wardrobe_state.
alter table public.wardrobe_state replica identity full;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'wardrobe_state'
    )
  then
    execute 'alter publication supabase_realtime add table public.wardrobe_state';
  end if;
end;
$$;
