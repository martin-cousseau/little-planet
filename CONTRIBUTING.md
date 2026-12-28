# Contributing to Little Planet

Thanks for helping build Little Planet!

## Getting Started

1. Fork the repository and create a feature branch from `main`.
2. Install dependencies with `npm install`.
3. Copy `.env.example` to `.env.local` if working on Supabase-backed features.

## Pull Request Checklist

Before opening a PR, verify all checks pass locally with zero errors:

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

## Project Standards

- **Zero Personal Data or Secrets:** Never commit `.env*` files, API keys, private Supabase project refs, personal emails, or hardcoded personal locations.
- **Engine Purity:** Keep `src/engine/` pure TypeScript with zero React dependencies so isometric math, depth sorting, walkability, and pathfinding remain fast and unit-testable.
- **UI Restraint:** Keep ≥85% of the viewport unobstructed at rest. Never use pixel fonts in readable UI drawers or forms.
- **Art Grammar:** All pixel sprites must adhere to `studio_64` / `quad_pet_64` (`32 px = 1 m`, 2:1 isometric, 1px `#2b1d20` plum outline, zero mixels).
