# Little Planet

A cozy, open-source 2-player isometric pixel-art digital twin and life companion built with **Next.js 16**, **React 19**, **HTML5 Canvas2D**, **Tailwind CSS 4**, and **Supabase**.

> **Status:** Phase 0 — Public MIT scaffold, iOS-first standalone PWA shell, 2:1 isometric projection core, and `nb3-pixel-craft` art pipeline setup.

## Vision

Little Planet blends **modern Habbo-style 2:1 isometric pixel craft** (`studio_64`, `32 px = 1 m`, warm plum `#2b1d20` outlines) with **quiet, ultra-clean modern UI chrome** (warm espresso-glass floating pills and warm linen/night-espresso paper drawers, zero pixel UI fonts).

- **Living Shared World:** Walk, chat, emote, and co-build in customizable multi-level hubs starting with the **University Coffee Atrium**, linked via walkable portals to unlimited future hubs.
- **Character & Multi-Species Pets:** 56-cell paper-doll wardrobe customization and parametric `quad_pet_64` companions (cats, dogs, bunnies, and more).
- **Digital Twin Life Modules:** Daily check-ins, shared goals & quests, gym sessions, trips & memories, private-by-default journal with opt-in per-entry space sharing and fullscreen calendar dashboards, plus a strictly owner-only cycle tracker enforced by 3-tier Supabase Row-Level Security.
- **iOS-First Standalone PWA:** Safe-area edge-to-edge layout, integer-scaled crisp Canvas2D rendering, Face ID WebAuthn passkeys + 6-digit email OTP.

## Tech Stack

- **Framework:** Next.js 16 (App Router), React 19, TypeScript (strict)
- **Styling:** Tailwind CSS 4 (Warm Espresso Glass + Warm Linen / Night Espresso tokens)
- **Renderer:** Custom pure-TypeScript HTML5 Canvas2D 2:1 isometric engine
- **State & Validation:** Zustand 5, Zod 4
- **Backend & Realtime:** Supabase (PostgreSQL + 3-tier RLS + Realtime Presence/Broadcast) via HttpOnly server proxy
- **Testing:** Vitest 5, ESLint 9

## Local Development

```bash
npm install
cp .env.example .env.local
npm run dev
```

Without Supabase variables, `npm run dev` opens a playable local preview: nothing is saved or shared. `npm start` only accepts API calls over HTTPS, so use `npm run dev` for plain `http://localhost`.

### Quality Checks

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

## Environment Variables

Copy `.env.example` to `.env.local` and fill in your own values (never commit `.env.local`):

| Variable | Required | Description |
| --- | --- | --- |
| `SUPABASE_URL` | Yes (Phase 1+) | Your Supabase project URL |
| `SUPABASE_ANON_KEY` | Yes (Phase 1+) | Supabase anon / publishable key |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only | Used for WebAuthn passkey verification & keep-alive cron |
| `WEBAUTHN_RP_ID` | Yes (Phase 1+) | Relying party hostname (e.g. `localhost` or your production domain) |
| `WEBAUTHN_ORIGIN` | Yes (Phase 1+) | Full origin URL (e.g. `http://localhost:3000` or `https://...`) |
| `CRON_SECRET` | Optional | Secret header for the daily Supabase keep-alive cron route |
| `NEXT_PUBLIC_DEFAULT_LAT` / `LON` | Optional | Generic default coordinates for Open-Meteo window weather |
| `GEMINI_API_KEY` | Optional | Enables Mode A automated art generation (leave blank for Mode B Web Relay) |

## Art Pipeline Attribution

Little Planet's pixel-art production workflow is built on [`cayden970207/nb3-pixel-craft`](https://github.com/cayden970207/nb3-pixel-craft) (MIT License / CC0-1.0 for starter sheets). See [`tools/art-pipeline/README.md`](./tools/art-pipeline/README.md) and [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md).

## License

[MIT](./LICENSE)
