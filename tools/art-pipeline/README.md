# Little Planet v2 — Art Pipeline (`nb3-pixel-craft`)

Little Planet v2 adopts the open-source [`nb3-pixel-craft`](https://github.com/cayden970207/nb3-pixel-craft) pipeline (MIT + CC0-1.0) for all in-world pixel art, stripped down to the exact two tiers our game uses:

- **Characters & Props:** `studio_64` (64×64 logical cells, 2×3 jewel eyes, warm plum `#2b1d20` 1px outline, `32 px = 1 m` 2:1 isometric projection).
- **Multi-Species Pets:** `quad_pet_64` (parametric 4-legged sprites: cats, dogs, bunnies, foxes).
- **Rooms:** One sprite per floor tile, wall bay, stair, railing and object, put together by a level file.

## Generation Modes

1. **Mode A — Gemini API Key (Automated):**
   Set `GEMINI_API_KEY` in your local environment (never commit it) and run the `nb3-pixel-craft` prompt workflows + Python post-processing scripts (`extract_nb3_strip.py`, `stabilize_strip.py`, `assemble_sheet.py`).
2. **Mode B — Zero-API Gemini Web Relay (Default when no API key is set):**
   Generate raw candidate sheets interactively in Gemini Web (Nano Banana / Gemini image generation) using the `nb3-pixel-craft` skill prompts and starter cards, save them into `tools/art-pipeline/raw/` (gitignored), and run the local Python post-processing scripts to extract, stabilize, and assemble crisp zero-mixel PNG atlases into `public/assets/`.

## Verify Local Environment

```bash
python3 tools/art-pipeline/check_env.py
```

## Phase 0 Pilot Gate Manifest

See [`manifest.json`](./manifest.json) for the exact Phase 0 deliverable list:
- 1 blank 56-cell `studio_64` paper-doll body
- 2 starter outfits
- 2 starter `quad_pet_64` pets (Calico Cat, Shiba Inu)
- 15 core placeable furniture sprites with footprints and station bindings

## Sunlit Hub Assets

```bash
python3 tools/art-pipeline/export-sunlit-assets.py --source path/to/art-workspace
```

Writes `public/assets/hubs/sunlit/*.webp` and the catalog `src/data/sunlitHubAssets.json`. Sprite sizes follow from `src/data/sunlitHubLevel.json`, so run it again after enlarging something in the level.
