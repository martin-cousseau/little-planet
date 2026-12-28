# Little Planet v2 — Architecture Overview

## 1. Visual & Spatial Grammar

- **Projection:** 2:1 orthographic isometric (`32 logical px = 1 meter`, tile width `32 px`, tile height `16 px`, elevation step `16 px`).
- **Integer Zoom:** Canvas renders strictly at integer display multipliers (`2×`, `3×`, `4×`) with `imageSmoothingEnabled = false` to guarantee crisp, zero-mixel pixel art on Retina / iOS displays.
- **UI Contrast ("Quiet Gallery Chrome"):** Floating HUD pills use translucent warm espresso glass (`rgba(29, 22, 19, 0.78)` + backdrop blur), while life-module sheets use warm linen (`#FBF8F3`) and night espresso (`#1B1513`) with clean sans-serif (`Plus Jakarta Sans`) and tabular monospace (`JetBrains Mono`) typography.

## 2. Custom Canvas2D Isometric Engine (`src/engine/`)

Instead of a heavy WebGL/3D dependency, Little Planet v2 uses a lean pure-TypeScript HTML5 Canvas2D renderer:

1. **`isoMath.ts`** — Exact `worldToScreen(x, y, z)` and inverse `screenToWorld(sx, sy, z)` with integer camera zoom.
2. **`depthSort.ts`** *(Phase 1)* — Deterministic 3D AABB topological depth sorter supporting multi-tile furniture, stacked props (e.g., mugs on tables), and multi-level mezzanines.
3. **`walkGrid.ts` & `pathfinder.ts`** *(Phase 1)* — Walkability grid, stair Z-slope interpolation, stackable surface heights, and 8-direction A* pathfinding without corner cutting.
4. **`renderer.ts` & `paperDollCache.ts`** *(Phase 1)* — 4-pass Canvas2D renderer supporting both curated `shell_hybrid` worlds (Clean Plate + Top-Overlay occlusion) and fully customizable `modular_grid` worlds, plus an offscreen 56-cell paper-doll compositor.

## 3. Infinite Hubs & Portals

Every world hub is a row in `public.worlds`. Hubs connect via placeable portal props (`portal_target_world_id`, `portal_target_x`, `portal_target_y`) or instant fast-travel from the top-left Hub Switcher pill.

The starter hub is the **University Coffee Atrium** (`24×20` tiles, two elevations `z = 0.0` and `z = 2.0`), where each cozy architectural zone maps directly to a digital-twin life module.

## 4. Supabase Security Model (3-Tier RLS)

All Supabase API calls flow through a server-side HttpOnly cookie proxy (`app/api/supabase/route.ts`), with short-lived in-memory tokens for 2-player Realtime Presence & 10 Hz movement Broadcast.

- **Tier 1 — Shared Space World:** Worlds, furniture placements, shared lists, pets, and quests readable/writable by members of the same Space.
- **Tier 2 — Opt-In Shared:** Mood check-ins or gentle cycle cues shared only when explicitly toggled by the author.
- **Tier 3 — Strictly Owner-Only Private:** Intimate journal entries, private check-in notes, and cycle logs enforced at the PostgreSQL RLS layer (`auth.uid() = owner_id`) so even a Space partner receives zero rows.
