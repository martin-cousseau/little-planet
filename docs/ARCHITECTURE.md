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
