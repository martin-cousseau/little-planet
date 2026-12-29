# Little Planet v2 — Architecture Overview

## 1. Visual & Spatial Grammar

- **Projection:** 2:1 orthographic isometric. A grid tile is `64 × 32` world px, and one elevation step is `32` world px. One meter is `2.45` elevation steps.
- **Continuous Zoom:** The camera zooms smoothly by wheel and pinch. The backing store follows the device pixel ratio, and sprites are drawn with `imageSmoothingEnabled = false` on whole device pixels.
- **UI Contrast ("Quiet Gallery Chrome"):** Floating HUD pills use translucent warm espresso glass (`rgba(29, 22, 19, 0.78)` + backdrop blur), while life-module sheets use warm linen (`#FBF8F3`) and night espresso (`#1B1513`) with clean sans-serif (`Plus Jakarta Sans`) and tabular monospace (`JetBrains Mono`) typography.

## 2. Custom Canvas2D Isometric Engine (`src/engine/`)

Instead of a heavy WebGL/3D dependency, Little Planet v2 uses a lean pure-TypeScript HTML5 Canvas2D renderer:

1. **`isoMath.ts`** — Exact `worldToScreen(point, camera)` and its inverse `screenToWorld(screen, camera, z)`.
2. **`depthSort.ts`** — Deterministic 3D AABB topological depth sorter for multi-tile furniture, stacked props and mezzanines.
3. **`pathfinding.ts`** — Walk grid, stair interpolation, stackable surface heights, 8-direction A*, sliding and motion sampling.
4. **`sunlitHubLevel.ts`** — Checks the level file and the asset catalog in `src/data/`, and derives the walk grid, stairs, floors, sprite placement, stations and pet anchors from them.
5. **`modularHubArt.ts`** — Paints the still room. It is sorted once and cached as chunks of 512 device pixels per zoom level, with a small overview of the whole room behind them. Floor tiles are painted when they are first needed and kept in a bounded cache. `updateLayout()` takes another layout of the same room and paints only the parts of those chunks that it changes.
6. **`renderer.ts` and `paperDoll.ts`** — Draw each frame: the cached room, then only the area around actors and furniture again, with everything in depth order. The local player shines through whatever covers them. Nobody else does.

A scene without a `modularLayout` is drawn as a plain grid of blocks, which needs no images.

### Loading the room

The room is shown only when every sprite in `layout.requiredUrls` is there. `imageRetry.ts` asks for a missing sprite up to three times. `IsoRenderer` reports `loading`, `ready` or `failed` through `onRoomStatus`, and `retryRoom()` asks again for what is missing. Until the room is ready nothing in it can be seen, tapped or walked on. `WorldStage` covers it with `WorldStatusScreen`, while the HUD and chat stay usable.

Before that, the stage needs to know how the space has arranged its room. `useBuildStore` keeps that in `edits`, which is `null` until the first snapshot of the shared layout has arrived. If it fails, `WorldStatusScreen` offers to try again. The daily check-in, a modal, waits until the room can be seen, so it never covers that. The default room is never shown in its place, because it could contain things that the space has deleted. Without Supabase, `edits` is the empty set at once.

### Integrating movement and the HUD

- Create one `IsoRenderer(canvas, scene, { gestureTarget, onSpeechAnchors, onRoomStatus })` per mounted canvas. Use a positioned wrapper as the gesture target, with the canvas and `TouchStickOverlay` filling it. Keep interactive HUD controls above the overlay. Call `resize` with the wrapper's CSS size on layout changes and `destroy` on unmount.
- Take the scene, the walk grid, the stations and the pet anchors from `createAtriumWorld(edits)`. Do not move anybody before `renderer.roomReady`.
- When `edits` changes, pass the scene of the new world to `renderer.setScene`, its grid and anchors to `PetSimulationController.setRoom`, and its stations to `OfflinePartnerAi.setStations`. Nothing is created anew. Whoever is under something new walks out with `stepOut` (`src/engine/layout/reachability.ts`), and birds follow their perch.
- Give the overlay a stable `UnifiedMovementController`. In its `onTap(x, y)`, call `renderer.pickTile({ x, y })`. For a valid goal, call `controller.setPath(findPath(grid, local.position, goal, { allowNearestReachable: true }))`. Keyboard and stick movement cancel the route automatically.
- In the simulation tick, apply the position, velocity and facing from `controller.step(local.position, dtSeconds, grid, local.facing)` to the local player. Set the walk action while moving. Pass updated snapshots to `renderer.setScene`. Use `renderer.start()` for automatic rendering or call `renderFrame(nowMs)` from the simulation loop.
- Speech anchors and taps use canvas-local CSS pixels. Speech and emote expiry use Unix milliseconds. Animation phase offsets use seconds. Send world positions and velocities to peers so each client can project them with its own camera.

### Art conventions

Sprites of the room are scaled evenly to their footprint and anchored at its bottom center, unless the level file says otherwise. Placed furniture anchors at the bottom center of its projected box. Set `layer` to `floor_decal` for rugs and `overlay` for foreground props. An omitted layer defaults to the world pass.

Placed furniture stores the height at which it was put down. `settlePlacements` moves it to the floor or table that is below it now, for display only and without saving anything.

Pending the pilot PNGs, `sheetCell` maps columns to S, SE, E, NE, N, NW, W, SW for idle and four walk rows. The last two rows hold front and back actions. Outfit PNGs share the same 512 × 448 registration. The procedural renderer uses slot colors and palette overrides while sheets load or when assets are unavailable.

## 3. Infinite Hubs & Portals

Every world hub is a row in `public.worlds`. Hubs connect via placeable portal props (`portal_target_world_id`, `portal_target_x`, `portal_target_y`) or instant fast-travel from the Hub Switcher pill beside the top-left Sunlit Coin rewards pill.

The starter hub is the **Sunlit Conservatory** (`44×36` tiles on four levels: terrace, ground floor, lounge and mezzanine), where each cozy architectural zone maps directly to a digital-twin life module. Players and pets can also walk below the mezzanine.

## 4. Supabase Security Model (3-Tier RLS)

All Supabase API calls flow through a server-side HttpOnly cookie proxy (`app/api/supabase/route.ts`), with short-lived in-memory tokens for 2-player Realtime Presence & 10 Hz movement Broadcast.

- **Tier 1 — Shared Space World:** Worlds, furniture placements, shared lists, pets, and quests readable/writable by members of the same Space.
- **Tier 2 — Opt-In Shared:** Mood check-ins, project goals, journal entries explicitly marked `is_shared = true` within a Space, safe journal calendar day-status metadata via `get_member_journal_overview`, or gentle cycle cues shared only when toggled by the author.
- **Tier 3 — Strictly Owner-Only Private:** Private journal entries (`is_shared = false` and legacy unbound entries), private check-in notes, and raw cycle logs enforced at the PostgreSQL RLS layer (`auth.uid() = user_id`) so non-owners receive zero rows.

### Shared World Layout (`src/engine/layout/`, `src/features/build/`, `app/api/world-layout/route.ts`)

Every world has one layout with one revision, which all members of its Space edit together.

- **Assemblies:** `src/data/sunlitHubAssemblies.json` groups the sprites of the default map into things a player would move, each with a permanent ID. `scripts/generate-layout-registry.mjs` keeps the registry in PostgreSQL in step.
- **Resolving:** `resolveLevel` (`src/engine/layout/resolve.ts`) works the edits into the default level before anything is drawn or derived from it. What is stored or deleted forever is not in the result, so it has no sprite, collision, station or perch. A turn is the mirror image of the sprite on the transposed tiles. Without edits, the result is the default map itself.
- **Occupancy and reachability:** The walk grid, the preview and the server share `occupancy.ts`, `reachability.ts` and `validate.ts`. Nothing solid may stand on stairs or in front of them, or cut off more than three tiles of the room.
- **Operations:** An edit is a list of plain operations (`src/engine/layout/ops.ts`) that can be applied, inverted, and rebased. The browser shows them at once on top of the last confirmed layout, so an edit that fails leaves no trace.
- **Validation:** `POST /api/world-layout` loads the layout as the player, rebases the edit onto it, checks it with the same rules as the browser (`layoutCommit.ts`) on the floor of that very space, and commits against exactly that revision. Heights, and what furniture stands on, are always derived and never accepted from a request. It takes catalog furniture and the original objects that stand on a floor or on a table. What belongs to the building or hangs on a wall is refused. Items already saved in spots that no longer fit (walls, stairs, uneven floor, out of bounds, or too tall below the loft) are never moved unasked; build mode derives them on the fly (`rescue.ts`) and offers to move each to its nearest valid spot. To let undo put a stuck item back where it came from, `furniture.insert`, `furniture.update` and `object.set` accept a narrow `restore: true` flag that ends at the server (never written to PostgreSQL): for furniture it skips standing, landing and cut-off checks while still refusing occupied tiles, missing floor tiles, or incomplete positions, deriving height and host as `settlePlacements` does and preserving null `level_id`; for floor map objects it skips only `landing`, `cutoff` and `headroom`. Stairs, platform and `findLayoutFault` rules stay unchanged.
- **Tables and what is on them:** An original object on a table stores its host and its offset in half tiles, so it follows without an edit of its own. Furniture stores its own tiles, so moving its table writes both in one commit. Storing a table puts whatever was placed on it into storage, too. What came with it on the default map leaves and returns with it. `arrange.ts` holds these rules.
- **Build mode on the canvas:** `mapScene.ts` takes what is in hand out of the scene and names the sprites to see through: the loft while a floor below it is arranged, and whatever covers the place in hand (`src/engine/covering.ts`). `IsoRenderer.drawHeld` draws the item itself on a canvas above the tile grid.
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
