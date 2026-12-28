-- ============================================================================
-- 002_passkeys_auth.sql
-- WebAuthn (Face ID) credentials and single-use ceremony challenges.
-- ============================================================================

-- Tier 3. public_key is a base64url DER SPKI P-256 key.
create table public.passkey_credentials (
  credential_id text primary key
    check (length(credential_id) <= 1364 and credential_id ~ '^[A-Za-z0-9_-]+$'),
  user_id uuid not null references auth.users(id) on delete cascade,
  public_key text not null check (length(public_key) <= 256 and public_key ~ '^[A-Za-z0-9_-]+$'),
  sign_count bigint not null check (sign_count between 0 and 4294967295),
  created_at timestamptz not null default now()
);
create index passkey_credentials_user_idx on public.passkey_credentials (user_id, created_at);

-- A discoverable sign-in has no known owner until its signature is verified, so
-- only 'authenticate' challenges may have a null user_id.
create table public.webauthn_challenges (
  challenge uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade,
  purpose text not null check (purpose in ('register', 'authenticate', 'unlock')),
  expires_at timestamptz not null default now() + interval '3 minutes',
  check (user_id is not null or purpose = 'authenticate')
);
create index webauthn_challenges_expires_idx on public.webauthn_challenges (expires_at);

alter table public.passkey_credentials enable row level security;
alter table public.webauthn_challenges enable row level security;
revoke all on public.passkey_credentials, public.webauthn_challenges
  from public, anon, authenticated;

-- Players list and remove their own passkeys. INSERT and sign_count UPDATE are
-- service_role only: the server writes them after it verifies a ceremony, so a
-- leaked access token cannot plant a credential or rewind a counter.
grant select, delete on public.passkey_credentials to authenticated;
grant select, insert, update, delete on public.passkey_credentials to service_role;
create policy passkey_credentials_select on public.passkey_credentials
  for select to authenticated using (user_id = (select auth.uid()));
create policy passkey_credentials_delete on public.passkey_credentials
  for delete to authenticated using (user_id = (select auth.uid()));

-- No client grants or policies: challenges are reachable only through the RPCs
-- below or by service_role.
grant select, insert, delete on public.webauthn_challenges to service_role;

-- auth.uid() is null for service_role, which is how signed-out sign-in
-- challenges are issued. anon cannot call either function.
create or replace function public.issue_webauthn_challenge(p_purpose text)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_challenge uuid;
begin
  delete from public.webauthn_challenges where expires_at <= now();
  insert into public.webauthn_challenges (user_id, purpose)
  values ((select auth.uid()), p_purpose)
  returning challenge into v_challenge;
  return v_challenge;
end;
$$;

-- Deleting the row is what makes a challenge single-use, even under a race.
create or replace function public.consume_webauthn_challenge(p_challenge uuid, p_purpose text)
returns boolean
language plpgsql security definer set search_path = public as $$
begin
  delete from public.webauthn_challenges
  where challenge = p_challenge
    and purpose = p_purpose
    and expires_at > now()
    and user_id is not distinct from (select auth.uid());
  return found;
end;
$$;

revoke all on function public.issue_webauthn_challenge(text),
  public.consume_webauthn_challenge(uuid, text) from public, anon, authenticated;
grant execute on function public.issue_webauthn_challenge(text),
  public.consume_webauthn_challenge(uuid, text) to authenticated, service_role;
