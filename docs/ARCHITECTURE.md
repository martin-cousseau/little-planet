# Little Planet v2 — Architecture Overview

## 1. Visual & Spatial Grammar

- **Projection:** 2:1 orthographic isometric (`32 logical px = 1 meter`, tile width `32 px`, tile height `16 px`, elevation step `16 px`).
- **Integer Zoom:** Canvas renders at `1×` through `4×` with integer backing-store DPR and `imageSmoothingEnabled = false`.
- **UI Contrast ("Quiet Gallery Chrome"):** Floating HUD pills use translucent warm espresso glass (`rgba(29, 22, 19, 0.78)` + backdrop blur), while life-module sheets use warm linen (`#FBF8F3`) and night espresso (`#1B1513`) with clean sans-serif (`Plus Jakarta Sans`) and tabular monospace (`JetBrains Mono`) typography.

## 2. Custom Canvas2D Isometric Engine (`src/engine/`)

Instead of a heavy WebGL/3D dependency, Little Planet v2 uses a lean pure-TypeScript HTML5 Canvas2D renderer:

1. **`isoMath.ts`** — Exact `worldToScreen(x, y, z)` and inverse `screenToWorld(sx, sy, z)` with integer camera zoom.
2. **`depthSort.ts`** — Deterministic 3D AABB topological depth sorter for multi-tile furniture, stacked props and mezzanines.
3. **`pathfinding.ts`** — Walk grid, stair interpolation, stackable surface heights, 8-direction A*, sliding and motion sampling.
4. **`renderer.ts` and `paperDoll.ts`** — Four Canvas2D passes for curated `shell_hybrid` and customizable `modular_grid` worlds, plus a 56-cell paper-doll compositor.

### Integrating movement and the HUD

- Create one `IsoRenderer(canvas, scene, { gestureTarget, onSpeechAnchors })` per mounted canvas. Use a positioned wrapper as the gesture target, with the canvas and `TouchStickOverlay` filling it. Keep interactive HUD controls above the overlay. Call `resize` with the wrapper's CSS size on layout changes and `destroy` on unmount.
- Build the walk grid from the scene's dimensions, row-major heightmap, furniture and stairs. Rebuild on collision changes and cancel stale paths. Replace the heightmap and stair arrays when editing the floor so the renderer refreshes its cached slabs.
- Give the overlay a stable `UnifiedMovementController`. In its `onTap(x, y)`, call `renderer.pickTile({ x, y })`. For a valid goal, call `controller.setPath(findPath(grid, local.position, goal, { allowNearestReachable: true }))`. Keyboard and stick movement cancel the route automatically.
- In the simulation tick, apply the position, velocity and facing from `controller.step(local.position, dtSeconds, grid, local.facing)` to the local player. Set the walk action while moving. Pass updated snapshots to `renderer.setScene`. Use `renderer.start()` for automatic rendering or call `renderFrame(nowMs)` from the simulation loop.
- Speech anchors and taps use canvas-local CSS pixels. Speech and emote expiry use Unix milliseconds. Animation phase offsets use seconds. Send world positions and velocities to peers so each client can project them with its own camera.

### Art conventions

The renderer centers both shell images on the projected grid center at ground level. Furniture sprites anchor at the bottom center of their projected box. Set `layer` to `floor_decal` for rugs and `overlay` for foreground props. An omitted layer defaults to the world pass.

Pending the pilot PNGs, `sheetCell` maps columns to S, SE, E, NE, N, NW, W, SW for idle and four walk rows. The last two rows hold front and back actions. Outfit PNGs share the same 512 × 448 registration. The procedural renderer uses slot colors and palette overrides while sheets load or when assets are unavailable.

## 3. Infinite Hubs & Portals

Every world hub is a row in `public.worlds`. Hubs connect via placeable portal props (`portal_target_world_id`, `portal_target_x`, `portal_target_y`) or instant fast-travel from the Hub Switcher pill beside the top-left Sunlit Coin rewards pill.

The starter hub is the **University Coffee Atrium** (`24×20` tiles, two elevations `z = 0.0` and `z = 2.0`), where each cozy architectural zone maps directly to a digital-twin life module.

## 4. Supabase Security Model (3-Tier RLS)

All Supabase API calls flow through a server-side HttpOnly cookie proxy (`app/api/supabase/route.ts`), with short-lived in-memory tokens for 2-player Realtime Presence & 10 Hz movement Broadcast.

- **Tier 1 — Shared Space World:** Worlds, furniture placements, shared lists, pets, and quests readable/writable by members of the same Space.
- **Tier 2 — Opt-In Shared:** Mood check-ins, project goals, journal entries explicitly marked `is_shared = true` within a Space, safe journal calendar day-status metadata via `get_member_journal_overview`, or gentle cycle cues shared only when toggled by the author.
- **Tier 3 — Strictly Owner-Only Private:** Private journal entries (`is_shared = false` and legacy unbound entries), private check-in notes, and raw cycle logs enforced at the PostgreSQL RLS layer (`auth.uid() = user_id`) so non-owners receive zero rows.

### Shared World Layout (`src/engine/layout/`, `src/features/build/`, `app/api/world-layout/route.ts`)

Every world has one layout with one revision, which all members of its Space edit together.

- **Assemblies:** `src/data/sunlitHubAssemblies.json` groups the sprites of the default map into things a player would move, each with a permanent ID. `scripts/generate-layout-registry.mjs` keeps the registry in PostgreSQL in step.
- **Operations:** An edit is a list of plain operations (`src/engine/layout/ops.ts`) that can be applied, inverted, and rebased. The browser shows them at once on top of the last confirmed layout, so an edit that fails leaves no trace.
- **Validation:** `POST /api/world-layout` loads the layout as the player, rebases the edit onto it, checks it with the same rules as the browser (`layoutCommit.ts`), and commits against exactly that revision. Heights, floors, and hosts are always derived and never accepted from a request. For now it only takes catalog furniture.
- **Conflicts:** Edits to different things all survive. Of two edits to the same thing the first one wins, and the other player is told. A mutation ID makes every retry safe.
- **Database boundary:** PostgreSQL enforces membership, atomicity, revisions, known objects, and tombstones. It does not know the floor plan, so a member who calls the RPC directly could misplace things in their own Space, but cannot bring back what was deleted forever.
- **Realtime:** `space:<id>:layout` announces new revisions of `world_layouts`. The browser then fetches the whole layout, also after a reconnect or when the tab becomes visible.

## 5. Multi-Horizon Analytics (`src/features/analytics/`, `app/api/analytics/route.ts`)

Analytics opens from the Life Hub drawer header as a fullscreen native `<dialog>` portal without modifying top-bar HUD controls or adding external chart dependencies.

- **Read-Only Authenticated Proxy:** `POST /api/analytics` validates strict Zod requests, verifies identity with `requireUser(token)` and active space membership against `space_members`, and runs fixed-projection, keyset-paginated (`id > afterId`) reads under the player's own RLS token (`Cache-Control: private, no-store`, no service-role keys, no database migration required).
- **Strict Privacy Boundaries:**
  - Personal feeds (`checkins`, `journal`, `workouts`, `sets`) always filter by the verified authenticated owner and never invoke `get_member_journal_overview` or read `cycle_logs`.
  - Journal metadata omits `title` and `body`. Word counts are computed server-side from owner-only batches of up to 50 entry IDs, discarding body text immediately so journal text never enters client state or rendered DOM.
  - The Weekly Room Digest uses an isolated loader querying only shared space sources (`gym_sessions`, positive `space_currency_ledger` credits, `space_gifts`), keeping manual shared sessions separate from rewarded tracker workouts and excluding all private journal, cycle, note, or member-identity fields.
- **Deterministic Horizons & Calendar Semantics:** Windows use half-open `[start, endExclusive)` ranges in the device's IANA timezone (Monday-first weeks, UTC date-only math, future dates excluded): `7D` (7 days), `30D` (30 days), `90D` (90 days, weekly), `1Y` (trailing 365 days, monthly), and `ALL` (from earliest eligible historical day, adaptive day/week/month buckets).
- **Not-Tracked Sources:** Bodyweight weigh-ins, focus blocks, and daily Top-3 check-ins are not present in the current schema. Their pure aggregators and chart views are implemented and tested behind explicit `not-tracked` adapters without probing unmigrated tables.

## 6. Travel Planet Dedicated Destination (`/travel`, `src/engine/globe/`, `src/features/travel/`)

Travel Planet is a standalone fullscreen route accessible via a Next.js `<Link href="/travel">` inside the Hub Switcher (preserving Sunlit Conservatory's active isometric hub ID and restoring a one-use in-memory return position on return without persisting coordinates to browser storage).

- **Dedicated Orthographic Globe Engine (`src/engine/globe/`):** Pure TypeScript Canvas2D orthographic Earth renderer with vendored Natural Earth / `world-atlas@2.0.2` geography (`110m` progressive upgrade to `50m`), hysteresis-guarded country focus detection, clustered trip pins, horizon-clipped great-circle arcs, and zero React/Supabase dependencies.
- **Tier 3 Owner-Private Persistence & Realtime:** All reads and writes go through `POST /api/travel` with strict owner + space RLS, compare-and-swap revisions, atomic bulk archiving (`archive_completed_travel_trips`), on-demand note fetching, and a route-owned Realtime subscription exclusively on `public.travel_sync_versions`. See [docs/TRAVEL.md](./TRAVEL.md) for the complete contract.
