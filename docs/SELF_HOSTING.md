# Self-Hosting Little Planet v2 (Supabase Free + Vercel Hobby)

This guide supplements [`README.md`](../README.md) with the migration list, authentication settings, profile management, and troubleshooting.

## 1. Migration Inventory (`001–027`)

Apply all 26 files under [`supabase/migrations/`](../supabase/migrations/) **in strict numerical order** on a fresh Supabase database.

| # | Migration | What it creates | Privacy / Realtime notes |
| --- | --- | --- | --- |
| `001` | `001_core_spaces_worlds.sql` | `profiles`, `spaces`, `space_members`, `wardrobe_state`, `worlds`, `world_placements`, `pets`, `room_messages`, `coin_ledger`, RLS helpers, `ensure_player_bootstrap`, `keep_alive` | Run once on a fresh DB. Establishes 3-tier RLS baseline. |
| `002` | `002_passkeys_auth.sql` | `passkey_credentials`, `webauthn_challenges`, challenge RPCs | Tier 3; credentials inserted/updated by `service_role` only. |
| `003` | `003_pets_and_life_modules.sql` | Pet species columns + `daily_checkins`, `gym_sessions`, `project_goals`, `trips`, `journal_entries`, `cycle_logs`, `get_partner_cycle_phase_summary` | Tier 1 (`pets`, `trips`, `gym_sessions`), Tier 2 (`daily_checkins`, `project_goals`), Tier 3 (`journal_entries`, `cycle_logs`). |
| `004` | `004_gym_tracker_rewards.sql` | `gym_programs`, `gym_program_sessions`, `gym_session_exercises`, `gym_workout_logs`, `gym_set_logs`, `space_currency_ledger`, `space_gifts` | Gym tables are Tier 3; shared ledger & gifts are Tier 1 read. |
| `005` | `005_daily_checkin_shared_rewards.sql` | `space_coin_balances` view, `get_space_coin_balance`, `award_daily_checkin` (`+25` coins) | Hardens `space_currency_ledger` so `source_ref` rewards mint via RPC only. |
| `006` | `006_shared_pets_realtime.sql` | Pet soft-death columns & RPCs (`begin_pet_death`, `finalize_pet_death`, `sweep_stale_pet_deaths`) | Adds `public.pets` (`REPLICA IDENTITY FULL`) to `supabase_realtime`. |
| `007` | `007_partner_wardrobe_sync.sql` | `update_member_outfit` RPC | Adds `public.wardrobe_state` (`REPLICA IDENTITY FULL`) to `supabase_realtime`. |
| `008` | `008_fix_update_member_outfit_conflict.sql` | Replaces `update_member_outfit` fixing `ON CONFLICT` ambiguity | Required so cross-member outfit saves do not error. |
| `009` | `009_journal_sharing_and_calendar.sql` | `is_shared` (default `false`), `space_id` membership FK, `get_member_journal_overview` RPC | Journal remains private-by-default (owner-only RLS); opt-in per-entry sharing clears automatically if a member leaves a space. |
| `010` | `010_ephemeral_moods.sql` | `ephemeral_moods`, `ephemeral_mood_events`, kiss/pet mood RPCs | Adds `public.ephemeral_moods` (`REPLICA IDENTITY FULL`) to `supabase_realtime`. |
| `011` | `011_daily_kiss_accumulation.sql` | Updates ephemeral mood RPCs for whole-local-day kiss accumulation | Resets at each user's local midnight (`profiles.timezone`). |
| `012` | `012_goal_created_reward.sql` | `award_goal_created` (`+5` coins) | Idempotent per goal. |
| `013` | `013_member_last_seen.sql` | `space_members.last_seen_at`, `touch_last_seen` RPC | Server-authoritative timestamp; not directly writable by clients. |
| `014` | `014_goals_and_daily_tasks.sql` | `daily_tasks`, `project_goals` v2 columns/triggers, task & goal coin reward RPCs | Adds `public.daily_tasks` and `public.project_goals` (`REPLICA IDENTITY FULL`) to `supabase_realtime`. |
| `015` | `015_map_pinned_notes.sql` | `map_pinned_notes` (24h TTL), `award_pin_created` (`+1` coin) | Adds `public.map_pinned_notes` (`REPLICA IDENTITY FULL`) to `supabase_realtime`. |
| `016` | `016_travel_trips.sql` | `travel_trips`, `travel_sync_versions`, `archive_completed_travel_trips` | Tier 3 owner-private `/travel` backend. Publishes **only** `public.travel_sync_versions` to `supabase_realtime`. |
| `017` | `017_atomic_daily_checkin_rewards.sql` | `daily_checkins_award_coins` trigger, `is_eligible_daily_checkin_date`, updated `award_daily_checkin` | Atomically awards `+25` coins at most once per user per local day. Existing RLS policies are unchanged. |
| `018` | `018_pet_adoption_shared_coins.sql` | `pet_adoption_cost()` (`20`), atomic `adopt_pet` RPC, `award_gym_workout` RPC, `space_sync_versions` table & triggers | Revokes direct pet INSERT/DELETE and all direct `space_currency_ledger` client writes; adds `public.space_sync_versions` (`REPLICA IDENTITY FULL`) to `supabase_realtime` (never publishes `space_currency_ledger`). |
| `019` | `019_pet_neglect_death_pricing.sql` | `pet_adoption_death_surcharge()` (`10`), `space_pet_neglect_deaths`, `pet_neglect_policy`, `pets.neglect_clock_floor`, `settle_neglected_pets`, `get_pet_adoption_quote`, updated `begin_pet_death` & `adopt_pet`, future `last_petted_at` clamp | Extends `space_sync_versions` stream with `'pet_deaths'`; no new client write paths; grandfathers existing pets with a fresh 36h clock. |
| `020` | `020_world_layouts.sql` | `world_layouts`, `world_object_overrides`, `space_layout_tombstones`, `world_layout_commits`, the registry `layout_definitions` & `layout_objects`, new `world_placements` columns, `get_world_layout` & `apply_world_layout_ops` RPCs | Tier 1 read; changes only through the RPCs. Existing placements keep their IDs and positions, and direct furniture writes from tabs that are already open keep working. Tombstones are permanent, and `delete_layout_object_permanently` stays closed to every role until `023`. Publishes **only** `public.world_layouts` (`REPLICA IDENTITY FULL`) to `supabase_realtime`. |
| `021` | `021_wardrobe_shoes_slot.sql` | Replaces `update_member_outfit` so its allowlist also accepts the optional `shoes` slot, validated like the other string slots | No new tables or client write paths; outfits without `shoes` keep the footwear painted on the bottom. |
| `022` | `022_tile_world_starter_hub.sql` | `starter_hub_world_spec`, `upgrade_legacy_starter_hub_insert` (`BEFORE INSERT` guard), in-place starter-hub backfill, updated `ensure_player_bootstrap` | Describes the starter hub as the `44×36` multi-level `modular_grid` tile world (`sunlit-conservatory-coffee-loft`), keeping stable world IDs, renamed slugs, custom fields/shells, table defaults, placements, pets, and `020` layouts intact. Runs as one atomic `DO` block (safe standalone or inside `--single-transaction` / MCP) with in-transaction verification. |
| `023` | `023_permanent_object_deletion.sql` | `delete_layout_object_permanently` RPC (same signature as in `020`) | Lets signed-in members of a space delete an object of the original map forever, in all of its worlds. Granted to `authenticated` only, never to `anon` or `service_role`. What stood on the object moves to storage. **There is no way back**, not even through a reset. Safe to run again. If you ever re-run `020`, run `023` again after it: `020` closes deletion. |
| `024` | `024_layout_reset.sql` | `reset_world_layout` RPC | Owner-only (`space_members.role = 'owner'`). Resets one world's moved/stored original map objects back to default and moves placed catalog furniture to Stored. Granted to `authenticated` only, never to `anon` or `service_role`. **Never** touches `space_layout_tombstones`: permanently deleted objects remain deleted forever. Objects whose default host was deleted stay in Stored. Reapply `024` after rerunning `020` so snapshots include `reset_revision`. |
| `025` | `025_floor_and_edge_overrides.sql` | Floor and edge overrides | Adds atomic strokes to layout commits and snapshots. Room reset clears overrides and preserves permanent deletions. Reapply after rerunning 020 or 024. |
| `026` | `026_layout_structure.sql` | Lounge platform overrides (`world_platform_overrides`), `write_world_layout` RPC | Adds `platform.set` to layout commits and snapshots, also together with the steps in one commit. A room reset clears it and keeps permanent deletions. Takes the write functions of `020`, `023` and `024` away from `authenticated`: only `service_role` may call `write_world_layout`, on behalf of a player. Read [the upgrade steps](#upgrading-an-existing-instance-to-026) first, and run it again after `020`, `023`, `024` or `025`. |
| `027` | `027_map_pin_height.sql` | `map_pinned_notes.world_z` | Remembers on which floor a pin was put. Null means the highest floor, as for every pin from before. Adds `INSERT` and `UPDATE` on this one column for `authenticated`; the policies and triggers of `015` stay as they are. Read [the upgrade steps](#upgrading-an-existing-instance-to-027) first, and run it again after `015`. |

#### Upgrading an existing instance to `026`

1. Set `SUPABASE_SERVICE_ROLE_KEY` on the server and deploy the application. It works with and without `026`: until then, everything but the platform can be edited as before.
2. Apply `026_layout_structure.sql`. From then on an application from before `026` can still show the room, but can no longer save changes to it.
3. If you ever run `020`, `023`, `024` or `025` again, run `026` again after them. They hand the write functions back to the players.

**How writes work.** `/api/world-layout` asks Supabase Auth who the player is, and calls `write_world_layout` with the service role key in their name. PostgreSQL checks membership and ownership for that player, tries the change, rolls it back and returns the rooms that would come out of it. The server checks that everything in them is supported, that both flights of stairs are clear and that every floor can be reached, and has exactly those rooms saved. If anything has changed in between, it starts over. Players cannot call the function, and the key never leaves the server.

**A stored layout that does not hold together** never keeps a room from opening. Whatever does not fit goes back to its default place or to storage, the latest change first, and everything else stays. The next edit saves that along with itself. Objects that were deleted forever stay deleted, and furniture is never lost. Old tabs can still write to `world_placements` directly, which is covered by the same recovery.

#### Upgrading an existing instance to `027`

1. Apply `027_map_pin_height.sql` **before** you deploy the application, which is the other way round than for `026`. The application from before `027` does not notice the new column, but one from after it cannot save a pin without it.
2. Deploy the application. If pins still cannot be saved, the API may not know the column yet: run `notify pgrst, 'reload schema';` in the SQL Editor.
3. If you ever run `015` again, run `027` again after it. `015` takes the rights to the new column away.

To go back, deploy the older application and leave the column where it is.

### Running Migrations with `psql`

```bash
export SUPABASE_DB_URL="postgresql://postgres:<db-password>@db.<your-project-ref>.supabase.co:5432/postgres?sslmode=require"

(
  set -eu
  : "${SUPABASE_DB_URL:?Set SUPABASE_DB_URL to your database connection string}"
  for f in supabase/migrations/[0-9][0-9][0-9]_*.sql; do
    echo "Applying $f..."
    psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 --single-transaction -f "$f"
  done
)
```

The loop stops if any migration fails. Use it only on a fresh database.

Alternatively, paste and run each file `001` through `027` in order in the Supabase Dashboard **SQL Editor**.

To verify pet adoption, shared layouts, map pins, starter-hub tile-world seeding, RLS, and revision triggers against a disposable PostgreSQL database with all migrations applied (all files roll back cleanly):

```bash
psql "$TEST_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f supabase/tests/pet_adoption.sql
psql "$TEST_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f supabase/tests/world_layouts.sql
psql "$TEST_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f supabase/tests/map_pin_height.sql
psql "$TEST_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f supabase/tests/tile_world_starter_hub.sql
```

Conflicting layout edits and concurrent starter-hub upgrade races need several connections that really commit. These scripts need `psql`, only accept a database on your own machine, and remove what they create:

```bash
TEST_DATABASE_URL="postgresql://postgres@localhost/postgres" node supabase/tests/world_layouts_concurrency.mjs
TEST_DATABASE_URL="postgresql://postgres@localhost/postgres" node supabase/tests/tile_world_starter_hub_concurrency.mjs
```

If you change `public.pet_adoption_cost()` in a future migration, regenerate `src/lib/petAdoptionCost.ts` with `node scripts/generate-pet-price.mjs` (and verify parity with `--check`).

If you change `src/data/sunlitHubAssemblies.json`, add a migration with an empty registry block, fill it in with `node scripts/generate-layout-registry.mjs --write <migration>`, and verify with `--check`. Object IDs are permanent: list one that goes away under `retired`, and never use it again.

## 2. Supabase Auth Configuration

1. **Create confirmed user accounts:**
   - Open **Authentication -> Users -> Add user -> Create new user**.
   - Create both player accounts and check **Auto Confirm User**.
   - Why: `app/api/supabase/route.ts` calls `/auth/v1/otp` with `create_user: false` (blocking uninvited signups), and `src/lib/supabase/passkeyAdmin.ts` requires `email_confirmed_at` to be non-empty before issuing a passkey session.
2. **Configure Site URL** (**Authentication -> URL Configuration**):
   - **Site URL:** `https://planet.example.com` (replace with your production origin, or `http://localhost:3000` for local-only use).
   - The app does not send a custom redirect URL, so the default magic link returns to the **Site URL**. Use email codes to sign in on another origin, such as localhost when testing against the same project.

3. **Magic Link + 6-Digit OTP email template** (**Authentication -> Email Templates -> Magic Link**):
   - Little Planet supports both Supabase's default magic-link fragment redirect (to `/`) and `/auth/callback?token_hash={{ .TokenHash }}&type=magiclink`, as well as entering the 6-digit OTP code (`{{ .Token }}`).
   - Including `{{ .Token }}` in the Magic Link template ensures players using the installed **iOS Home Screen PWA** can sign in directly by typing the 6-digit code without Safari intercepting the link. Example body:
     ```html
     <p>Click to sign in to Little Planet:</p>
     <p><a href="{{ .ConfirmationURL }}">Sign in</a></p>
     <p>Or enter this 6-digit code in the app: <strong>{{ .Token }}</strong></p>
     ```

## 3. WebAuthn / Face ID Domain Rules

Passkey verification lives in [`app/api/passkey/ceremony.ts`](../app/api/passkey/ceremony.ts) and enforces:

- **Development (`NODE_ENV !== 'production'`):** Any `http://localhost:<port>` origin is automatically accepted with `rpId = 'localhost'`.
- **Production (`NODE_ENV === 'production'`):**
  - `SUPABASE_SERVICE_ROLE_KEY` must be set (otherwise passkey endpoints return `503`).
  - `WEBAUTHN_RP_ID` must be set and must **not** be `localhost`.
  - `WEBAUTHN_ORIGIN` must be an `https://` origin (defaults to `https://${WEBAUTHN_RP_ID}` if omitted).
  - The request's `Origin` header must match `WEBAUTHN_ORIGIN` exactly, and its hostname must equal `WEBAUTHN_RP_ID` or be a subdomain (`*.${WEBAUTHN_RP_ID}`).
- **Custom domains & Vercel preview URLs:**
  - Use a stable domain (`your-app.vercel.app` or a custom domain like `planet.example.com`).
  - Changing `WEBAUTHN_RP_ID` after users enroll passkeys invalidates those credentials because WebAuthn binds keys to the RP ID.
  - Per-branch Vercel preview URLs do not match a fixed production `WEBAUTHN_ORIGIN`; sign in with email OTP on preview deployments.

## 4. Pairing a Couple & Managing Profiles in Supabase

User profiles, avatar presentations, wardrobes, nicknames, and couple memberships are stored in Supabase. There is currently no in-app UI for entering an invite code; pair users directly via SQL after creating them in **Authentication -> Users**.

### Fresh Couple Pairing SQL

Run the [pairing SQL in the README](../README.md#4-create-users--pair-a-couple-in-supabase). It runs as a single block, so an error rolls back all of its changes.

### Updating Profiles

If a player signed in before pairing, the pairing SQL keeps the profile already created for them. To change a profile, replace the example UUID and values below and run the update in the Supabase **SQL Editor**:

```sql
update public.profiles
set display_name = 'Player One',
    timezone = 'UTC'
where id = '00000000-0000-4000-8000-000000000001';
```

### If One Player Already Signed In Before Pairing

If a user signed in before running the pairing SQL, `ensure_player_bootstrap` created a solo space for them. The pairing SQL points `wardrobe_state.space_id` to the new shared space, so both players load that space after refreshing the app. It preserves their existing outfits. Furniture, pets, and other content from a previous solo space stay in that space. You can inspect the existing spaces with:

```sql
-- Inspect existing spaces and their member counts:
select s.id, s.name, count(m.user_id) as member_count
from public.spaces s
left join public.space_members m on m.space_id = s.id
group by s.id, s.name;
```

### In-App Customization After Pairing

- **Avatar style (`male`/`female`) & outfits:** Players can change their own or their partner's look anytime in **Wardrobe** (`update_member_outfit` RPC keeps `wardrobe_state.equipped` and `profiles.avatar_config.presentation` in sync). Note that `presentation: 'male'` hides the Cycle Tracker tab in the Life Hub drawer.
- **Partner nickname:** Each player can rename what they call their partner from the pencil button in **Wardrobe** (`space_members.partner_nickname`, private to the viewer).

## 5. Deploying to Vercel Hobby & Testing the Keep-Alive Cron

1. Deploy using the Vercel Deploy Button in [`README.md`](../README.md) or import your fork in Vercel as a standard Next.js project (no custom build command needed).
2. Add environment variables in **Project Settings -> Environment Variables** (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `WEBAUTHN_RP_ID`, `WEBAUTHN_ORIGIN`, `CRON_SECRET`).
3. Redeploy after finalizing `WEBAUTHN_RP_ID` and `WEBAUTHN_ORIGIN`.
4. Verify the keep-alive cron endpoint (defined in [`vercel.json`](../vercel.json) as `0 6 * * *`):
   ```bash
   curl -i \
     -H "Authorization: Bearer <your-cron-secret>" \
     https://planet.example.com/api/cron/daily
   ```
   Expected response: `200 OK` with `{"ok":true,"heartbeatAt":"..."}`.

## 6. Troubleshooting

| Symptom / Status | Likely Cause | Fix |
| --- | --- | --- |
| App opens in local preview with no sign-in screen | `SUPABASE_URL` or `SUPABASE_ANON_KEY` missing | Set both in `.env.local` (or Vercel) and restart/redeploy. |
| Email OTP never arrives and shows no error | Account not created in Supabase Auth (`create_user: false` hides unknown emails), or SMTP rate limit hit | Create the user in **Authentication -> Users** with **Auto Confirm User** checked; check Supabase Auth logs. |
| Passkey button missing or returns `503` | `SUPABASE_SERVICE_ROLE_KEY` unset, or `WEBAUTHN_RP_ID` unset / set to `localhost` in production | Set `SUPABASE_SERVICE_ROLE_KEY`, `WEBAUTHN_RP_ID`, and `WEBAUTHN_ORIGIN` in Vercel and redeploy. |
| Passkey login fails with `403` | `WEBAUTHN_ORIGIN` does not match browser origin, or user's `email_confirmed_at` is null | Ensure `WEBAUTHN_ORIGIN` exactly matches the browser origin and confirm the user's email in Supabase Auth. |
| API requests return `403` locally with `npm start` | Production build enforces HTTPS origins and `Secure` cookies | Use `npm run dev` on `http://localhost:3000`. |
| Two players each see an empty partner slot | Each player bootstrapped their own solo space | Run the couple pairing SQL in Section 4 so both users share one `space_id` in `space_members` and `wardrobe_state`. |
| Realtime changes (pets, coins, outfits, furniture, tasks, pins, `/travel`) do not arrive | Missing later migrations (`006`, `007`, `010`, `014`, `015`, `016`, `018`, `020`) or Realtime disabled | Confirm all 27 migrations ran without errors and check **Database -> Publications -> `supabase_realtime`** includes `public.pets`, `public.space_sync_versions`, and `public.world_layouts`. |
| Signed-in players see “We couldn’t load your room” | Migration `020` is missing | Apply `020_world_layouts.sql` before you deploy. The room opens only once its layout is known. Until then `/api/world-layout` answers `503 LAYOUT_NOT_MIGRATED`. |
| The room opens, but no change to it is saved (`503 LAYOUT_NOT_MIGRATED`) | Migration `026` is applied, but `SUPABASE_SERVICE_ROLE_KEY` is missing on the server or wrong | Set the key of the same project and redeploy. |
| The lounge platform cannot be reshaped, everything else in build mode works | Migration `026` is missing | Apply `026_layout_structure.sql`. |
| New map pins fail with “Could not save pinned note.” | Migration `027` is missing, or `015` was run again after it | Apply `027_map_pin_height.sql`. |
| “Delete forever” always fails, everything else in build mode works | Migration `023` is missing, or `020` was run again after it | Apply `023_permanent_object_deletion.sql`. Until then `DELETE /api/world-layout` answers `503 LAYOUT_NOT_MIGRATED`, and nothing is deleted. |
| “Reset room” always fails for the owner | Migration `024` is missing | Apply `024_layout_reset.sql`. Until then `POST /api/world-layout` (`action: 'reset'`) answers `503 LAYOUT_NOT_MIGRATED`. |
| `/api/feedback` returns `503 FEEDBACK_NOT_CONFIGURED` | Optional Linear variables not set | Expected on self-hosted instances without Linear; set `LINEAR_API_KEY` + `LINEAR_TEAM_ID` only if you want Linear triage. |
