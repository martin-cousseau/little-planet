# Contributing to Little Planet

This guide covers local setup, quality checks, art and privacy requirements, and how to add rooms, pets, furniture, and life modules.

## Local Setup & Pre-Commit Hook

1. Fork [martin-cousseau/little-planet](https://github.com/martin-cousseau/little-planet) and create a feature branch from `main`.
2. Install dependencies (Node.js `22.12+` on 22.x, `24.x`, or `26+`):
   ```bash
   npm ci
   cp .env.example .env.local
   npm run dev
   ```
3. Enable the tracked pre-commit hook so public-repo hygiene runs automatically before every commit:
   ```bash
   git config core.hooksPath .githooks
   ```
   [`.githooks/pre-commit`](./.githooks/pre-commit) runs `node scripts/check-public-hygiene.mjs` (same as `npm run check:hygiene`), which scans tracked files under `src/`, `app/`, `supabase/migrations/`, and `scripts/` for known personal email domains, known personal account UUIDs, and banned account-specific identifiers. The automated check does not scan documentation, so review documentation changes manually.

## Pull Request Checklist

Before opening a PR, verify every item below:

- [ ] **Hygiene check passes:** `npm run check:hygiene` exits `0` with zero violations.
- [ ] **No personal data anywhere:** No `.env` / `.env.local` files, API keys, Supabase project refs, Vercel IDs, personal emails, real UUIDs, couple pairings, or personal locations in code, tests, migrations, or docs. Use obvious placeholders (`player@example.com`, `00000000-0000-4000-8000-000000000001`).
- [ ] **All user state lives in Supabase:** User profiles, gender/avatar presentation (`male`/`female`), wardrobe outfits, nicknames, and couple memberships must never be hardcoded in application code.
- [ ] **Quality gates pass locally:**
  ```bash
  npm run check:hygiene
  npm run typecheck
  npm run lint
  npm test
  npm run build
  ```
- [ ] **Engine purity preserved:** Code under `src/engine/` (including `src/engine/globe/`) remains pure TypeScript with zero React or Supabase imports.
- [ ] **RLS & privacy verified:** Any new table, column, RPC, or API route enforces the correct privacy tier and includes tests under `src/lib/supabase/__tests__/`.
- [ ] **Art policy followed:** Any added or modified game/repo art complies with the Gemini / Nano Banana 3 policy below.
- [ ] **UI restraint preserved:** Keep at least ~85% of the world viewport unobstructed at rest, use the Warm Espresso Glass / Warm Linen & Night Espresso tokens, keep tap targets `>= 44 px`, and never use pixel fonts in readable UI drawers or forms.

## Strict Art Policy (Gemini / Nano Banana 3 Only)

All repository and in-game art (room tiles and objects, character sheets, hair layers, furniture items, pet sprite sheets, UI emblems, and Travel Planet backdrops) **must come exclusively from Gemini / Nano Banana 3 (`nb3-pixel-craft`)**:

- **No other image generators:** Never generate, edit, or backfill repository art with any other AI image tool or model.
- **Generate each item individually:** Every furniture item, pet sprite sheet, character/hair sheet, room object, or UI icon must be generated individually rather than packed into multi-item mashups.
- **Visual grammar:**
  - Characters & props: `studio_64` (`32 px = 1 m`, 2:1 orthographic isometric, warm plum `#2b1d20` outlines, zero mixels).
  - Pets: `quad_pet_64` (`4×4` sheets at `512×512`, `128×128` cells: rows `SE`/`SW`/`NW`/`NE`; cols idle / move A / move B / rest).
  - Rooms: one sprite per floor tile, wall bay, stair, railing, and object, seen from the 2:1 isometric camera on a transparent background, with no floor or shadow baked in. The engine places, sorts, and shades them (see [Adding a New Room](#adding-a-new-room-hub)).
- **Pipeline workflow:** Use [`cayden970207/nb3-pixel-craft`](https://github.com/cayden970207/nb3-pixel-craft) in Mode A (`GEMINI_API_KEY` in your local shell, never committed) or Mode B (Gemini Web, saving raw images to the gitignored `tools/art-pipeline/raw/` folder). See the [art pipeline guide](./tools/art-pipeline/README.md) for extraction. Check local Python dependencies with:
  ```bash
  python3 tools/art-pipeline/check_env.py
  ```

## RLS Privacy Tier Rules & Migration Conventions

Every database change must live in a **new sequentially numbered migration** (`supabase/migrations/<next_number>_<short_name>.sql`) — never rewrite already-shipped migrations.

### The 3 Privacy Tiers

| Tier | Scope | Access Rule | Examples |
| --- | --- | --- | --- |
| **Tier 1 — Shared Space** | Couple / Space | Readable (and where appropriate writable) by verified members of `space_id` via `public.is_space_member(space_id)`. | `worlds`, `world_placements`, `pets`, `wardrobe_state`, `trips`, `map_pinned_notes`, `ephemeral_moods`, `space_currency_ledger`, `space_gifts` |
| **Tier 2 — Opt-In Shared** | Owner + explicit opt-in | Owner reads/writes; space members read a row **only** when the author explicitly opts in (`shared_with_partner = true` or `is_shared = true` within an active membership). | `daily_checkins`, `project_goals`, `daily_tasks`, explicitly shared `journal_entries` |
| **Tier 3 — Strictly Owner-Only** | Owner only | `user_id = (select auth.uid())` (or `owner_id = (select auth.uid()) and public.is_space_member(space_id)`). Partners receive **zero rows** at the PostgreSQL RLS layer. | Private `journal_entries` (`is_shared = false` by default and unbound legacy rows), `cycle_logs`, `gym_programs` / `gym_program_sessions` / `gym_session_exercises` / `gym_workout_logs` / `gym_set_logs`, `travel_trips`, `travel_sync_versions`, `passkey_credentials`, `coin_ledger` |

### Mandatory SQL & API Security Rules

1. **Default-deny grants:** Always start with `revoke all on ... from public, anon, authenticated;`, enable RLS (`alter table ... enable row level security;`), and grant only the exact columns clients are allowed to read or write. Never grant client writes on server-authoritative fields (`coins`, `unlocked_items`, `dying_at`, `revision`, `last_seen_at`, `source_fields`, `external_ref`, etc.).
2. **Scalar `auth.uid()` subquery:** Always write `(select auth.uid())` in RLS policies so PostgreSQL evaluates it once per statement instead of per row.
3. **Reject anonymous sessions:** Add a restrictive `identified_user` policy (or RPC guard) rejecting unauthenticated and anonymous Supabase JWTs (`coalesce((select auth.jwt()) ->> 'is_anonymous', 'false') <> 'true'`).
4. **Lock `search_path` on functions:** Every `security definer` or `security invoker` function must set `search_path = ''` (or `public` with schema-qualified references), revoke public/anon execution, and verify caller identity + space membership explicitly.
5. **Protect Tier 3 data from Realtime & broad proxies:**
   - Never add Tier 3 content tables (`journal_entries`, `cycle_logs`, `travel_trips`, gym logs) to `supabase_realtime`. If a Tier 3 feature needs live sync, publish only an opaque revision table (like `public.travel_sync_versions` in migration `016`).
   - Keep sensitive Tier 3 tables off the generic `/api/supabase` table allowlist when a dedicated route with fixed projections is safer (as `app/api/travel/route.ts` and `app/api/gym/route.ts` do).
   - Never use `SUPABASE_SERVICE_ROLE_KEY` in feature routes. Service-role usage is restricted to WebAuthn passkeys (`src/lib/supabase/passkeyAdmin.ts`) and the daily heartbeat cron (`app/api/cron/daily/route.ts`).
6. **Clean session teardown:** Every client store that holds user data must clear all state in `reset()` on sign-out or account switch so one player's private records never survive into another session.

## Adding New Rooms, Pets, Furniture, or Modules

### Adding a New Room (Hub)

A room is data: a level file that says what stands where, and a catalog of the sprites it uses. `src/data/sunlitHubLevel.json` and `src/data/sunlitHubAssets.json` are the working example.

1. **Art:** Generate every floor tile, wall bay, stair, railing, and object individually via Gemini / Nano Banana 3. `tools/art-pipeline/export-sunlit-assets.py` crops and resizes them, writes the WebP files to `public/assets/hubs/<room>/`, and writes the asset catalog. Its paths are set for the Sunlit hub, so adapt them for a new room.
2. **Level file:** Describe the levels with their heights and floor regions, stairs, platform edges, walls, objects, stations, and pet anchors. Positions are in grid tiles and heights in meters. The schemas in `src/engine/sunlitHubLevel.ts` check the file and reject unknown assets, parents, and stations.
3. **Engine:** Add a factory like `src/engine/atriumWorld.ts` with the hub ID and the spawns. The walk grid, the depth order, and the contact shadows are derived from the level file, so there is no separate collision map to maintain.
4. **Tests:** Cover the room like `sunlitHubLevel.test.ts` and `hubRoutes.test.ts` in `src/engine/__tests__/`: every sprite file exists, every station and walkable pet anchor can be reached, and walking between all levels never jumps.
5. **Registration:** Register the hub metadata in `DEFAULT_HUBS` (`src/store/worldStore.ts`) and connect portals via `public.worlds` / `public.world_placements` (`portal_target_world_id`, `portal_target_x`, `portal_target_y`).

### Adding a New Pet Species

1. **Art:** Generate an individual `4×4` sprite sheet via Gemini / Nano Banana 3 and extract a `512×512` (`128×128` cell) PNG into `public/assets/pets/<species>_nb3_4x4.png` using `tools/art-pipeline/extract_nb3_pets.py`.
2. **Engine & palettes:**
   - Extend `PetSpecies` in `src/engine/types.ts` and `src/lib/supabase/client.ts`.
   - Add 5–6 curated coats in `src/engine/petPalettes.ts` (`PET_PALETTES`) with index `0` marked `isBaseArt: true` matching the unmodified NB3 sheet.
   - Register the sheet URL, render scale, and shadow radius in `PET_SPRITE_MANIFEST` (`src/engine/petSprites.ts`) and routine behavior in `src/engine/petAi.ts`.
3. **UI & database:**
   - Add species labels, suggested names, and procedural fallback pixel data in `src/features/pets/species.ts`.
   - Add a new migration in `supabase/migrations/` expanding the `pets.species` `CHECK` constraint (currently `'cat', 'dog', 'bunny', 'fox', 'shiba', 'owl'` from migration `003`).
4. **Tests:** Update `src/engine/__tests__/petSprites.test.ts`, `nb3PetRecolor.test.ts`, and `petAi.test.ts`.

### Adding Furniture (Build Mode)

1. Generate the item individually with Gemini / Nano Banana 3 and extract a transparent sprite to `public/assets/furniture/<catalog_id>.png`. The existing `tools/art-pipeline/extract_nb3_furniture.py` processes the original two furniture sheets; adapt its extraction settings for new input.
2. Add its footprint, layer (`'floor'` or `'world'`), stackable surface, and color variants to `CATALOG` in `src/features/build/catalog.ts` (never rename existing `catalog_item_id` values).
3. Add its pixel dimensions, `widthScale`, and anchor calibration to `FURNITURE_SPRITE_SPECS` in `src/features/build/nb3Furniture.ts` and verify tests in `src/features/build/__tests__/`.

### Adding a New Life Module or Destination

1. **Database:** Add a numbered migration under `supabase/migrations/` following the 3-tier RLS rules above.
2. **Server route:** Allowlist the table/RPC in `app/api/supabase/route.ts` with strict Zod validation, or create a dedicated route under `app/api/<module>/route.ts` enforcing `isJsonRequest`, `isSameOrigin`, `withAuth`, `requireUser`, and `Cache-Control: private, no-store`.
3. **Client feature:** Place pure state/domain logic and React components under `src/features/<module>/`. Wire into `src/features/life/LifeModulesDrawer.tsx` and `src/features/stations.ts` (or a standalone App Router page like `app/travel/page.tsx` or `app/gym/page.tsx`), and ensure `reset()` runs on sign-out in `src/features/Phase23Layer.tsx`.
4. **Tests:** Add RLS and route tests in `src/lib/supabase/__tests__/` plus unit tests in `src/features/<module>/__tests__/`.
