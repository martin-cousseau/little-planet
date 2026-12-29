# Little Planet

![Little Planet: a cozy pixel-art island floating beneath a starry sky](./docs/images/hero-banner.webp)

An open-source isometric pixel-art world and life companion for two players, built with Next.js 16, React 19, HTML5 Canvas2D, Tailwind CSS 4, and Supabase. You can self-host it on Supabase Free and Vercel Hobby.

## Screenshots

<table>
  <tr>
      <td align="center" valign="middle">
        <a href="./docs/images/world-desktop.webp"><img src="./docs/images/world-desktop.webp" width="640" alt="Desktop view of the Sunlit Conservatory with two characters, pets, and pinned notes"></a><br>
        <sub><b>The shared world</b> · Desktop</sub>
      </td>
      <td align="center" valign="middle">
        <a href="./docs/images/life-hub-mobile.webp"><img src="./docs/images/life-hub-mobile.webp" width="196" alt="iPhone view of Life Hub showing a daily mood, energy, and sleep check-in"></a><br>
        <sub><b>Life Hub</b> · iPhone</sub>
      </td>
  </tr>
  <tr>
      <td align="center" valign="middle">
        <a href="./docs/images/goals-desktop.webp"><img src="./docs/images/goals-desktop.webp" width="640" alt="Desktop view of Goals and Tasks with daily tasks and shared goals"></a><br>
        <sub><b>Goals &amp; Daily Tasks</b> · Desktop</sub>
      </td>
      <td align="center" valign="middle">
        <a href="./docs/images/tasks-mobile.webp"><img src="./docs/images/tasks-mobile.webp" width="196" alt="iPhone view of the quick daily tasks panel"></a><br>
        <sub><b>Daily Tasks</b> · iPhone</sub>
      </td>
  </tr>
</table>

**Analytics & Focus**

[![Desktop Analytics dashboard showing completed solo and shared tasks over 30 days](./docs/images/analytics-desktop.webp)](./docs/images/analytics-desktop.webp)

**Travel Planet**

[![Travel Planet globe with visited countries, trip markers, and routes between cities](./docs/images/travel-desktop.webp)](./docs/images/travel-desktop.webp)

*Captured from the local app using sample data. Select an image to view it at full size.*

## Demo

There is no hosted public demo yet. Follow the [self-host guide](#self-hosting-guide-supabase-free--vercel-hobby) to run your own instance, or use [local development](#local-development) to try the offline preview.

## Features

- **Sunlit Conservatory (`/`):** Real-time 2-player isometric world with tap-to-walk A\* pathfinding, virtual touch stick / keyboard movement, live Presence, 10 Hz movement interpolation, ephemeral speech bubbles, emotes, kiss interactions, floating daily mood emojis, and 24-hour pinned map notes.
- **Wardrobe & Build Mode:** Live-synced avatar customization (male/female presentation, skin tones, hairstyles, outfits, accessories, and presets — partners can dress each other) plus 24 placeable isometric furniture items with rotations and color variants. The original furniture of the hub can be moved, turned, and stored as well. Partners can paint individual floors with eight finishes and remove or restore railings and half walls. Both partners arrange the same room, and see each other's changes live.
- **Multi-Species Pets:** Six shared companion species (`cat`, `dog`, `bunny`, `fox`, `shiba`, `owl`) with curated coats, autonomous AI routines, petting/care, and Realtime sync.
- **Life Hub & Analytics:** Daily check-ins (with shared Sunlit Coin rewards), collaborative Goals & Daily Tasks, shared Trips planner, a private-by-default Journal with optional per-entry space sharing and calendar dashboards, an owner-only Cycle Tracker (with optional period-date-only partner summary), and a fullscreen Multi-Horizon Analytics dashboard.
- **Dedicated Destinations:** Standalone **Gym Tracker** at `/gym` (programs, workout runner, set logs, milestones) and **Travel Planet** at `/travel` (pure Canvas2D orthographic Earth globe, personal stay history, stats, and Schengen 90/180 estimates).
- **iOS-First Standalone PWA & Passkey Auth:** Safe-area edge-to-edge layout, **Face ID / platform passkeys** as primary sign-in, and **email magic link + 6-digit OTP** fallback.

## Prerequisites

- **Node.js** `22.12+` (22.x), `24.x`, or `26+` (required by Vitest 5) and **npm**
- **Git**
- A free **[Supabase](https://supabase.com)** project (PostgreSQL + Auth + Realtime)
- A free **[Vercel](https://vercel.com)** Hobby account (for production hosting + daily keep-alive cron)
- *(Optional, art contributors only)* **Python 3** with `Pillow` and `NumPy` (`python3 tools/art-pipeline/check_env.py`)

## Local Development

```bash
git clone https://github.com/martin-cousseau/little-planet.git
cd little-planet
npm ci
cp .env.example .env.local
git config core.hooksPath .githooks
npm run dev
```

Open `http://localhost:3000`.

- **Offline preview:** The copied `.env.local` has empty Supabase values, so the app opens a playable offline world. Nothing is saved or synced.
- **Connected development:** Follow steps 1, 2, and 4 of the [self-host guide](#self-hosting-guide-supabase-free--vercel-hobby), fill in `.env.local`, and restart `npm run dev`. In development, passkeys work on any `http://localhost:<port>`.
- **HTTPS note for `npm start`:** Production cookies use `Secure` and same-origin checks require `https://` when `NODE_ENV=production`. Always use `npm run dev` on plain `http://localhost`.

## Environment Variables

Set these variables in `.env.local` for local development and in your Vercel project settings for production. Never commit `.env.local`.

| Variable | Required | Scope | Description |
| --- | --- | --- | --- |
| `SUPABASE_URL` | Yes | Server | Supabase project URL (`https://<project-ref>.supabase.co`). If set, `NEXT_PUBLIC_SUPABASE_URL` takes precedence. |
| `SUPABASE_ANON_KEY` | Yes | Server | Supabase anon / publishable key. Resolution order: `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, then `SUPABASE_ANON_KEY`. |
| `SUPABASE_SERVICE_ROLE_KEY` | For layout writes and passkeys | Server-only | Saves changes to the shared room once migration `026` is applied. Also required for Face ID / WebAuthn passkey registration, login verification, and session issuance; optional override for `/api/cron/daily`. |
| `WEBAUTHN_RP_ID` | Production | Server | WebAuthn relying-party hostname (e.g. `planet.example.com` or `your-app.vercel.app`). Must not be `localhost` in production. |
| `WEBAUTHN_ORIGIN` | No | Server | Exact HTTPS origin used by players (e.g. `https://planet.example.com`). Defaults to `https://<WEBAUTHN_RP_ID>` if omitted. |
| `CRON_SECRET` | For Cron | Server | Bearer secret used by Vercel Cron (`GET /api/cron/daily`) to keep Supabase Free from pausing (`openssl rand -hex 32`). |
| `LINEAR_API_KEY` | Optional | Server | Enables in-app bug/feature triage via `/api/feedback`. Leave blank to disable (`503 FEEDBACK_NOT_CONFIGURED`). |
| `LINEAR_TEAM_ID` | Optional | Server | Target Linear team ID (required only when `LINEAR_API_KEY` is set). |
| `LINEAR_PROJECT_ID` | Optional | Server | Optional Linear project ID for created feedback issues. |
| `LINEAR_FEEDBACK_LABEL_ID` | Optional | Server | Optional Linear label ID attached to created feedback issues. |
| `GEMINI_API_KEY` | Optional | Local CLI | Local art-pipeline Mode A only. Set it in your shell; unused by the web app. |

## Architecture Overview

```mermaid
flowchart TB
    subgraph Client["Browser · React PWA"]
        World["Sunlit Conservatory (/)<br/>Isometric Canvas2D engine"]
        Life["Life Hub, Analytics and Gym Tracker"]
        Travel["Travel Planet (/travel)<br/>Orthographic globe"]
    end

    subgraph Vercel["Vercel · Next.js 16"]
        Proxy["/api/supabase<br/>Auth, data, RPC, and Realtime tokens"]
        Passkeys["/api/passkey/*<br/>WebAuthn passkey verification"]
        APIs["/api/travel · /api/gym · /api/analytics<br/>Feature APIs"]
        Cron["/api/cron/daily<br/>Database keep-alive"]
    end

    subgraph Supabase["Supabase"]
        Auth["Supabase Auth"]
        DB[("PostgreSQL<br/>Three-tier row-level security")]
        Realtime["Supabase Realtime<br/>Presence, movement, and data changes"]
    end

    Client -->|"HttpOnly session cookies"| Proxy
    Client -->|"Face ID / platform passkeys"| Passkeys
    Client -->|"Feature requests"| APIs

    Proxy -->|"Email magic link and 6-digit OTP"| Auth
    Passkeys -->|"Admin API: issue a session"| Auth
    Proxy -->|"Player access token"| DB
    APIs -->|"Player access token"| DB
    Cron --> DB
    Passkeys -->|"Passkey credentials"| DB

    DB -->|"Database changes"| Realtime
    Client <-->|"WebSocket"| Realtime
```

- **User data:** Accounts, profiles, avatar presentations (`male`/`female`), wardrobes, nicknames, and couple pairings are stored in Supabase.
- **3-Tier Row-Level Security (RLS):**
  - **Tier 1 (Shared Space):** Worlds, furniture placements, pets, shared trips planner, map pins, ephemeral moods, shared Sunlit Coin ledger & gifts.
  - **Tier 2 (Opt-In Shared):** Daily check-ins, goals & tasks (`shared_with_partner`), and journal entries only when explicitly shared (`is_shared = true`).
  - **Tier 3 (Owner-Only Private):** Private journal entries (`is_shared = false` by default), raw `cycle_logs`, Gym Tracker programs/logs, Travel Planet `travel_trips` & `travel_sync_versions`, `passkey_credentials`, and `coin_ledger`.

For more detail, see [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) and [`docs/TRAVEL.md`](./docs/TRAVEL.md).

## Self-Hosting Guide (Supabase Free + Vercel Hobby)

The steps below set up a new instance. See [`docs/SELF_HOSTING.md`](./docs/SELF_HOSTING.md) for a list of migrations, email template details, and troubleshooting.

### 1. Create a Supabase Project & Apply Migrations `001–026`

1. Create a new project on [Supabase](https://supabase.com/dashboard) (Free tier).
2. From **Project Settings -> API**, note your **Project URL**, **anon / publishable key**, and **service_role key**.
3. Apply **all 26 SQL migrations** in [`supabase/migrations/`](./supabase/migrations/) **in numerical order (`001` through `026`)**:
   - **Option A — Supabase SQL Editor:** Open **SQL Editor** and run each file from `001_core_spaces_worlds.sql` through `026_layout_structure.sql` in exact order (`001`, `002`, ..., `026`).
   - **Option B — `psql`:** Set `SUPABASE_DB_URL` to the connection string from your project **Connect** dialog, then run this from the repository root:
     ```bash
     (
       set -eu
       : "${SUPABASE_DB_URL:?Set SUPABASE_DB_URL to your database connection string}"
       for f in supabase/migrations/[0-9][0-9][0-9]_*.sql; do
         echo "Applying $f..."
         psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 --single-transaction -f "$f"
       done
     )
     ```
Apply migrations only to a fresh database; do not rerun the whole set. The loop stops at the first error, and each migration runs in its own transaction. Migrations `006`, `007`, `010`, `014`, `015`, `016`, `018`, and `020` also register their Realtime tables (including `public.space_sync_versions` and `public.world_layouts`) on the `supabase_realtime` publication automatically.

### 2. Configure Supabase Auth (Magic Link + 6-Digit OTP)

1. In Supabase Dashboard -> **Authentication -> URL Configuration**:
   - Set **Site URL** to your deployment origin (e.g. `https://your-app.vercel.app` or `https://planet.example.com`; use `http://localhost:3000` for local-only testing).
2. In **Authentication -> Email Templates -> Magic Link**, keep the default sign-in link and add `{{ .Token }}` to the email body so players can use either the link or the 6-digit code. See the [example template](./docs/SELF_HOSTING.md#2-supabase-auth-configuration).
3. Enable the email provider under **Authentication -> Sign In / Providers -> Email**. The app sends sign-in requests with `create_user: false` and does not create accounts. Also disable public sign-ups in Supabase Auth to prevent account creation outside the app.

### 3. Deploy to Vercel Hobby & Configure WebAuthn Passkeys

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fmartin-cousseau%2Flittle-planet&env=SUPABASE_URL,SUPABASE_ANON_KEY,SUPABASE_SERVICE_ROLE_KEY,WEBAUTHN_RP_ID,WEBAUTHN_ORIGIN,CRON_SECRET&envDescription=Supabase%20credentials%2C%20WebAuthn%20domain%2C%20and%20daily%20cron%20secret%20for%20Little%20Planet%20v2.&envLink=https%3A%2F%2Fgithub.com%2Fmartin-cousseau%2Flittle-planet%2Fblob%2Fmain%2F.env.example)

Alternatively, fork this repository, import it in [Vercel](https://vercel.com/new), set the environment variables, and deploy.

**WebAuthn / Passkey domain rules (`app/api/passkey/ceremony.ts`):**
- Set `WEBAUTHN_RP_ID` to your production hostname (e.g. `planet.example.com` or `your-app.vercel.app`), or to a parent domain of that hostname. Production does not allow `localhost`.
- Set `WEBAUTHN_ORIGIN` to the exact HTTPS origin that players open.
- If you only learn your `.vercel.app` URL after the first deploy, omit `WEBAUTHN_RP_ID` and `WEBAUTHN_ORIGIN` initially. Then set both variables and the Supabase **Site URL** for the final domain and **redeploy**.
- Changing `WEBAUTHN_RP_ID` later makes existing passkeys unusable. On Vercel preview URLs, which differ from the production origin, use email codes.

**Daily Keep-Alive Cron:** [`vercel.json`](./vercel.json) schedules `GET /api/cron/daily` once a day at `06:00 UTC`, which is supported by Vercel Hobby. Vercel sends `CRON_SECRET` as a bearer token, and the endpoint calls `public.keep_alive()` to keep a Supabase Free project active.

### 4. Create Users & Pair a Couple in Supabase

Passkeys are the primary sign-in method, with email magic links and 6-digit codes as fallback. Create both accounts first so each player can sign in by email and then register a passkey.

1. In **Authentication -> Users -> Add user -> Create new user**, create two accounts and check **Auto Confirm User** for each.
2. Open the **SQL Editor** and run the following SQL. Replace the two example UUIDs with the User UIDs from Supabase. You can also change the display names and IANA timezones.

```sql
do $$
declare
  -- Replace with the two User UIDs from Supabase Authentication -> Users.
  v_player_one uuid := '00000000-0000-4000-8000-000000000001';
  v_player_two uuid := '00000000-0000-4000-8000-000000000002';
  v_space_id   uuid;
begin
  if v_player_one = v_player_two then
    raise exception 'Choose two different users';
  end if;

  if (
    select count(*) from auth.users
    where id in (v_player_one, v_player_two)
      and email_confirmed_at is not null
      and not coalesce(is_anonymous, false)
  ) <> 2 then
    raise exception 'Both users must exist and have confirmed email addresses';
  end if;

  -- Take the same per-user locks as ensure_player_bootstrap.
  perform pg_advisory_xact_lock(hashtextextended(u.id::text, 0))
  from (select v_player_one as id union all select v_player_two) u
  order by u.id;

  if exists (
    select 1
    from public.space_members a
    join public.space_members b on b.space_id = a.space_id
    where a.user_id = v_player_one and b.user_id = v_player_two
  ) then
    raise exception 'These users already share a space';
  end if;

  -- Create profiles and starting balances for users who have not signed in.
  -- Existing profiles are kept unchanged.
  with created as (
    insert into public.profiles (id, display_name, timezone)
    values
      (v_player_one, 'Player One', 'UTC'),
      (v_player_two, 'Player Two', 'UTC')
    on conflict (id) do nothing
    returning id, coins
  )
  insert into public.coin_ledger (user_id, delta, reason, idempotency_key)
  select id, coins, 'starter_grant', 'starter_grant'
  from created
  where coins > 0;

  insert into public.spaces (name, invite_code)
  values (
    'Our Little Planet',
    upper(left(replace(gen_random_uuid()::text, '-', ''), 12))
  )
  returning id into v_space_id;

  insert into public.space_members (space_id, user_id, role)
  values
    (v_space_id, v_player_one, 'owner'),
    (v_space_id, v_player_two, 'member');

  -- Make the new space active for both users and keep existing outfits.
  insert into public.wardrobe_state (user_id, space_id, equipped, unlocked_items)
  select u.id, v_space_id,
         '{"body": "body_studio64_neutral", "outfit": "outfit_atrium_knit"}'::jsonb,
         array['outfit_atrium_knit', 'outfit_campus_cardigan']
  from (values (v_player_one), (v_player_two)) as u(id)
  on conflict (user_id) do update
    set space_id = excluded.space_id;
end;
$$;
```

3. Each player signs in with an email magic link or 6-digit code, then registers a passkey for future sign-ins. At first load, `ensure_player_bootstrap` creates the default world for the shared space. Players choose their avatar presentation in the app.

Run the pairing SQL once. It rolls back completely if it fails, including when the two users already share a space. It preserves profiles of users who have already signed in; see [updating profiles](./docs/SELF_HOSTING.md#updating-profiles) to change those.

## Tests & Quality Gates

Enable the repo's pre-commit hygiene hook once after cloning:

```bash
git config core.hooksPath .githooks
```

Run all quality gates locally before opening a pull request:

```bash
npm run check:hygiene
npm run typecheck
npm run lint
npm test
npm run build
```

## Contributing

Contributions — new rooms, pets, furniture, life modules, bug fixes, and documentation improvements — are welcome. Read [`CONTRIBUTING.md`](./CONTRIBUTING.md) before opening a PR for:

- Pull request checklist and pre-commit hygiene setup
- Strict **Gemini / Nano Banana 3** pixel-art policy
- **3-tier RLS** privacy rules and migration conventions
- Extension points for new hubs, pets, furniture, and modules

## Art Pipeline & Third-Party Credits

- Little Planet's pixel-art production workflow builds on [`cayden970207/nb3-pixel-craft`](https://github.com/cayden970207/nb3-pixel-craft) (MIT License / CC0-1.0 for starter sheets). See [`tools/art-pipeline/README.md`](./tools/art-pipeline/README.md).
- Geographic data and projection libraries used by Travel Planet (`/travel`) are attributed in [`docs/THIRD_PARTY_NOTICES.md`](./docs/THIRD_PARTY_NOTICES.md).

## License

[MIT](./LICENSE)
