# NB3 Wardrobe & Hairstyle Art Pipeline

Pure Python 3 (`Pillow` + `NumPy` only — no SciPy required) post-processing pipeline for converting raw Gemini Nano Banana 3 (NB3) 4×3 character sprite sheets into crisp, rig-aligned `288×576` RGBA wardrobe patches and hairstyle sheets.

## Rig Specification

All processed sheets conform to the Little Planet v2 NB3 4×3 grid:

- **Dimensions:** `288×576` RGBA (`3 columns × 4 rows`, `96×144` px per cell)
- **Rows (facing directions):**
  - Row `0`: Front-right (`SE / E / S`)
  - Row `1`: Front-left (`SW / W`)
  - Row `2`: Back-left (`NW / N`)
  - Row `3`: Back-right (`NE`)
- **Columns (animation frames):**
  - Col `0`: Idle
  - Col `1`: Walk A
  - Col `2`: Walk B (walk cycle `0 → 1 → 0 → 2`)
- **Foot anchor:** `(48, 138)` per cell, with the lowest opaque foot pixel sitting on row `137` (`±1` px tolerance).
- **Canonical base sheets:**
  - `public/assets/characters/male_nb3_4x3.png`
  - `public/assets/characters/female_nb3_4x3.png`

## Setup

Only Python 3 with `Pillow` and `numpy` is required:

```bash
python3 -c "import PIL, numpy; print('OK:', PIL.__version__, numpy.__version__)"
```

Keep raw Gemini downloads in `tools/art-pipeline/raw/` (gitignored).

## Pipeline Architecture

| Module | Responsibility |
| --- | --- |
| `constants.py` | Grid/anchor constants, repo-relative path helpers, and pure-NumPy binary morphology + HSL utilities. |
| `key_and_slice.py` | Border flood-fill + interior magenta (`#FF00FF`) hole keying + 2-pass magenta edge despill, 4×3 slicing, and palette-safe `BOX` downscaling to `288×576` RGBA. |
| `register.py` | Per-cell pure-NumPy 2D silhouette cross-correlation registration within `±4` px in `x` and `y` against the base sheet, verifying foot baseline (~row `137`) and head alignment. |
| `regions.py` | Derives `regions.json` from the male and female base sheets and extracts `top`, `bottom`, `shoes`, `hair_front`, `hair`, `full_hair_sheet`, and diff-extracted `accessory` sheets. |
| `regions.json` | Saved per-presentation, per-cell anatomical landmarks (`neckY`, `waistY`, `hipX`, `leftArmMaxX`, `rightArmMinX`, `handBottomY`, `shoeTopY`, `footY`, `faceBox`, `overlapPx`, `headShift`, `headSpans`). |
| `separate.py` | Separates top, bottom, shoes and accessory patches from the donor character they were painted on: removes donor head, hair and clothing, rebuilds fabric hidden by the donor's hair, and lists exposed skin in a skin mask. |
| `validate.py` | Enforces exact `288×576` RGBA dimensions, 12 non-empty cells, foot baseline near row `137`, unchanged face & hair pixels (for non-hair slots), and zero magenta fringe. |
| `catalog.py` | Schema v1 validation and atomic updates for `src/data/wardrobeCatalog.json`. |
| `process_garment.py` | End-to-end CLI entrypoint with 4-panel visual QA contact sheet rendering. |

## Workflow & CLI Examples

### 1. Rebuild `regions.json` from Base Sheets (if base art ever changes)

```bash
python3 tools/art-pipeline/wardrobe/regions.py build
```

This also rewrites the runtime copy, `src/data/wardrobeRegions.json`.

### 2. Process a Wardrobe Garment (`top`, `bottom`, `accessory`, `shoes`)

Default output path: `public/assets/characters/wardrobe/{presentation}_{slot}_{itemId}_nb3_4x3.png`.

```bash
# Process a female top (tee, cardigan, hoodie, etc.)
python3 tools/art-pipeline/wardrobe/process_garment.py \
  --input tools/art-pipeline/raw/female_sage_knit_raw.jpeg \
  --presentation female \
  --slot top \
  --item-id sage-knit \
  --label "Sage Knit" \
  --group classic \
  --palette-hint "#5B9E8D" \
  --contact-sheet tools/art-pipeline/tmp/female_sage_knit_contact.png \
  --update-catalog

# Process a long coat extending 22 px below the waist
python3 tools/art-pipeline/wardrobe/process_garment.py \
  --input tools/art-pipeline/raw/male_trench_coat_raw.jpeg \
  --presentation male \
  --slot top \
  --item-id trench-coat \
  --group formal \
  --extend-below 22 \
  --contact-sheet tools/art-pipeline/tmp/male_trench_coat_contact.png

# Process high-waisted bottoms extending 6 px above the waist
python3 tools/art-pipeline/wardrobe/process_garment.py \
  --input tools/art-pipeline/raw/female_high_trousers_raw.jpeg \
  --presentation female \
  --slot bottom \
  --item-id high-trousers \
  --over-waist 6 \
  --contact-sheet tools/art-pipeline/tmp/female_high_trousers_contact.png

# Process an accessory extracted by pixel difference against the base sheet
python3 tools/art-pipeline/wardrobe/process_garment.py \
  --input tools/art-pipeline/raw/female_round_glasses_raw.jpeg \
  --presentation female \
  --slot accessory \
  --item-id round-glasses \
  --group classic \
  --contact-sheet tools/art-pipeline/tmp/female_round_glasses_contact.png

# Scope the accessory difference to the head (glasses, hats, headbands).
# Use --roi neck for scarves and --roi torso for bags and held items; --roi full (default) keeps the whole cell.
python3 tools/art-pipeline/wardrobe/process_garment.py \
  --input tools/art-pipeline/raw/female_round_glasses_raw.jpeg \
  --presentation female \
  --slot accessory \
  --item-id round-glasses \
  --group classic \
  --roi head \
  --contact-sheet tools/art-pipeline/tmp/female_round_glasses_contact.png
```

#### Separating the patch from the donor character

Raw art always shows a complete donor character, so a region cut or a pixel difference also contains the donor's chin, neck, hands, long hair and clothing. None of that may ship: the runtime tints only what it knows to be skin or hair, so donor remains would keep one skin tone and one hair color on every avatar. `process_garment.py` therefore runs `separate.py` on every `top`, `bottom`, `shoes` and `accessory`:

- **Tops** lose the donor's head, hair and lower garment. The chin and neck come from the selected hair sheet. Fabric that the female donor's long hair hides is rebuilt from the same item painted on the male presentation.
- **Bottoms** lose the donor's sleeves and hem. **Shoes** lose ankle skin and trouser cuffs. **Accessories** keep only their own colors.
- Hands, bare arms, legs and ankles stay in the patch and are listed in `wardrobe/skin/<patch file name>`, a sheet that is opaque white where the runtime applies the selected skin tone. The catalog references it as `skinMaskSheets`.

A female top needs the unseparated male patch as its counterpart. Extract both presentations with `--no-separate` into a scratch directory, then separate them together, which also writes the masks to the catalog:

```bash
# For each presentation: --no-separate --output /tmp/extracted/{presentation}_top_{itemId}_nb3_4x3.png
python3 tools/art-pipeline/wardrobe/separate.py --source /tmp/extracted --item sage-knit
```

Alternatively, pass `--counterpart-dir /tmp/extracted` to `process_garment.py` when processing the female top. Items that need more than their pixels (a counterpart under another id, stripes that run differently on the back, a metal frame, headwear) have an entry in `ITEM_RULES`.

`separate.py` must read unseparated patches; its own output is not a valid input. The patches that shipped before this step existed are the source of the current assets and can be regenerated from git history:

```bash
mkdir -p /tmp/extracted
git archive e6bbc20 public/assets/characters/wardrobe | tar -x -C /tmp/extracted
python3 tools/art-pipeline/wardrobe/separate.py \
  --source /tmp/extracted/public/assets/characters/wardrobe --jobs 8
```

### 3. Process a Full Hairstyle Sheet (`--slot hair-sheet`)

Default output path: `public/assets/characters/hair/{presentation}_{itemId}_nb3_4x3.png`.

```bash
python3 tools/art-pipeline/wardrobe/process_garment.py \
  --input tools/art-pipeline/raw/female_short_curly_raw.jpeg \
  --presentation female \
  --slot hair-sheet \
  --item-id short_curly \
  --contact-sheet tools/art-pipeline/tmp/short-curly-contact.png
```

To also save the extracted `hair_front` overlap matte alongside the full hair sheet, pass `--hair-front-output <path>`. The matte leaves out the donor garment's thin collar and shoulder seams, which touch the hair and share its color. To rebuild the matte of an existing hairstyle:

```bash
python3 tools/art-pipeline/wardrobe/regions.py extract --slot hair_front --presentation female \
  --input public/assets/characters/hair/female_curly_puff_nb3_4x3.png \
  --output public/assets/characters/wardrobe/hair-front/female_curly_puff_nb3_4x3.png
```

### 4. Dry-Run Region Proof (`--slot hair --dry-run`)

Use `--dry-run` with `--contact-sheet` to run keying, registration, extraction, validation, and generate the 4-panel visual QA sheet without writing the output asset or modifying the catalog:

```bash
python3 tools/art-pipeline/wardrobe/process_garment.py \
  --input tools/art-pipeline/raw/female_wavy_long_raw.jpeg \
  --presentation female \
  --slot hair \
  --item-id wavy_long_proof \
  --dry-run \
  --contact-sheet tools/art-pipeline/tmp/hair-pipeline-proof.png
```

### 5. Standalone Module CLIs

```bash
# Key and slice only
python3 tools/art-pipeline/wardrobe/key_and_slice.py \
  --input tools/art-pipeline/raw/example_raw.jpeg \
  --output tools/art-pipeline/tmp/sliced.png

# Register only
python3 tools/art-pipeline/wardrobe/register.py \
  --input tools/art-pipeline/tmp/sliced.png \
  --presentation female \
  --output tools/art-pipeline/tmp/registered.png

# Validate a processed sheet
python3 tools/art-pipeline/wardrobe/validate.py \
  --sheet public/assets/characters/hair/female_short_curly_nb3_4x3.png \
  --presentation female \
  --slot hair-sheet

# Validate a separated garment together with its skin mask
python3 tools/art-pipeline/wardrobe/validate.py \
  --sheet public/assets/characters/wardrobe/male_top_sage-knit_nb3_4x3.png \
  --skin-mask public/assets/characters/wardrobe/skin/male_top_sage-knit_nb3_4x3.png \
  --presentation male \
  --slot top \
  --patch

# Validate wardrobeCatalog.json schema
python3 tools/art-pipeline/wardrobe/catalog.py \
  --validate src/data/wardrobeCatalog.json
```

## Region Format (`regions.json`)

Each presentation (`male`, `female`) defines 12 per-cell entries in row-major order (`row` `0..3`, `col` `0..2`):

```json
{
  "row": 0,
  "col": 0,
  "direction": "front_right",
  "frame": "idle",
  "headTopY": 11,
  "neckY": 50,
  "waistY": 86,
  "handBottomY": 102,
  "hipX": [29, 62],
  "leftArmMaxX": 28,
  "rightArmMinX": 63,
  "shoeTopY": 118,
  "footY": 137,
  "faceBox": [36, 24, 61, 49],
  "overlapPx": 2,
  "headShift": [0, 0],
  "headSpans": [[47, 42, 55], [48, 43, 54]]
}
```

- **Neck line (`neckY`):** `y ≈ 47–50` on idle/walk A (`+2–3` px walk-B bob). Everything above remains owned by the hair base sheet.
- **Head (`headSpans`):** Chin and neck pixels as `[y, firstX, lastX]` runs, derived from the short hairstyles of the presentation. They reach below `neckY` but belong to the hair sheet, so a top neither erases nor covers them.
- **Head shift (`headShift`):** `[dx, dy]` of the head compared to the idle frame of the same row. The runtime recolor classifies the face and hair of a walk frame at their idle position.
- **Waist split (`waistY`):** Male `y ≈ 90–92`, female `y ≈ 86–88` (`+bob`). Adjacent `top` and `bottom` masks overlap by `overlapPx` rows (`2` px by default) across the waist so seams never gap.
- **Outer hand columns (`leftArmMaxX`, `rightArmMinX`, `handBottomY`):** Columns outside `hipX` down to `handBottomY` belong to `top` and are excluded from `bottom`, preventing bottoms from overwriting sleeves/hands.
- **Overrides:**
  - `--extend-below N`: extends `top` downward past `waistY` (coats, tunics, dresses).
  - `--back-extend-below N`: overrides `--extend-below` for back rows 2 and 3. For an apron that hangs below the waist only in front, use `--extend-below 14 --back-extend-below 0`; automatic hem following still applies to every row.
  - `--over-waist N`: extends `bottom` upward above `waistY` (high-waisted trousers, overalls).
  - `--min-island-pixels N`: opt-in per-cell cleanup after extraction and donor separation that drops detached 8-connected opaque islands smaller than `N` pixels (default `0`, disabled). Useful for small accessories (such as a bow tie) whose diff and separation leave stray detached specks.
  - `--clean-top`: opt-in cleanup for `--slot top` (default disabled). Excludes donor lower-garment and hand-skin pixels from hem extension and lower-hem/cuff sliver retention, and enables coverage-aware counterpart alignment with shoulder-aligned fallback and bounded gap filling to prevent back-view hair-occlusion cracks.
- **Automatic top hem:** When a base sheet is available, `--slot top` extraction follows the generated garment below the nominal cut. For each torso column it walks up to 8 px downward, never reaching `shoeTopY`, while the generated pixel is closer to the generated top's colors than to the lower body's colors, and it includes the dark outline of the hem. This preserves curved and slightly longer hems without copying the generated trousers or skirt, so the top can be combined with any bottom. Use `--extend-below N` for coats, tunics and dresses that extend further; automatic following then starts after that extension.
- **Accessories (`--slot accessory`):** Extracted per cell via alpha + RGB Euclidean delta thresholding against the base sheet, 1 px rim-jitter filtering, pure-NumPy connected-component speckle removal, and 1 px dark outline recovery.
- **Accessory ROI (`--roi eyes|head|neck|shoulder|torso|jewelry|full`):** Limits that difference to one body zone, so small redraw differences elsewhere on the body (hands, hems, silhouette jitter) are not kept as accessory pixels.
  - `eyes`: rows from `neckY - 16` to `neckY - 4` (glasses, sunglasses). Keeps redraw
    differences on the forehead, hairline and chin out of the extracted eyewear.
  - `head`: rows above `neckY + overlapPx + 2` (glasses, hats, headbands, visors).
  - `neck`: rows from `neckY - 6` up to, but excluding, `waistY + 8` (scarves and other neckwear).
  - `shoulder`: rows from `neckY - 23` to `waistY + 14`, excluding the front face (back-slung ukuleles and similar equipment).
  - `torso`: rows from `neckY - overlapPx - 2` down to the feet (bags, held items).
  - `jewelry`: rows from `neckY - 16` up to `max(neckY + 12, waistY - 6)` covering ears, neck, and upper chest (ear studs, drop earrings, chains, pendants), excluding the hair crown above the ears and the lower torso, waist, and legs.
  - `full`: the whole cell. This is the default and matches earlier output.
  - The head and torso zones overlap by a few rows around the neck, so an item sitting on the neck line is not cut.

- **Accessory extraction (`--extraction diff|hat|headset|scarf|camera|ukulele|held|headwear|eyewear|jewelry`):** The default `diff` compares the generated sheet with the base. `hat` extracts a crown hat such as the beret by the color given in `--palette-hint`, including areas where the hat is similar in color to the hair, and fills enclosed holes. Validation ignores only the upper-head pixels covered by that hat; the eyes and lower face are still checked. `headset` cleans the difference for a neutral charcoal headset, removing warm hair and skin fragments and small detached pieces. `scarf` extracts neckwear by the color in `--palette-hint`, retaining separate visible parts where hair covers the wrap. Use it with `--roi neck`. Accessories are composited after tops and front hair. `camera` uses `--roi neck` to extract the camera and both straps in front views and the horizontal strap across the hair or neck in back views. `ukulele` uses `--roi shoulder`: front views keep the headstock beside the head and the diagonal strap, while back views keep the complete instrument. Both are composited over the top. Held items should be generated in the base arm pose, because an accessory patch containing a moved arm would also carry the default top's sleeve over every other top. `held` extracts hand-held and hip accessories and drops detached components that only redraw the base character. `headwear` uses the same component cleanup to drop detached redrawn hair. Use it with `--roi head`. Its validation checks the base recomposited with the extracted patch: covering hair is allowed, while the brows, eyes, facial skin and mouth below the brow line must stay within a tight tolerance (at most 8% changed pixels and a mean colour error of 6). `eyewear` uses `--roi eyes` with unexplained-core extraction and thin-temple-preserving donor separation so 1–2 px back-view temple arms stay continuous while attached hair/ear outlines and detached fragments are dropped; validation checks face pixels outside the eye band against the same strict 8% / MAE 6 tolerance. `jewelry` uses `--roi jewelry` with dual-threshold hysteresis seeded from high-delta unexplained cores and core-palette bridging to preserve small high-contrast ear studs, continuous 1–2 px chains over light clothing, and back-view nape links while rejecting redrawn hair, rim, and clothing fragments.

#### Strict eyewear mode (`--strict-eyewear`)

`--strict-eyewear` is opt-in and only valid with `--slot accessory --extraction eyewear --roi eyes` and an explicit `--palette-hint #RRGGBB`. It is meant for glasses whose generated sheet redraws the face: the patch keeps only the glasses, and the base face stays untouched. Without the flag, extraction and validation are unchanged, and the plain eyewear face limit (8% changed pixels, MAE 6) is not loosened.

1. **Frame/lens mask.** `eyewear_layer.build_frame_lens_mask` builds a glasses mask per cell from the registered source, the base and the palette hint. It does not depend on the extracted layer.
2. **Isolation.** `isolate_eyewear_layer` keeps only extracted pixels inside that mask and drops detached pieces smaller than 3 px.
3. **Gap fill.** `fill_eyewear_gaps` restores glasses pixels that extraction dropped, copying them from the registered source:
   - *lens interiors*: transparent pixels fully enclosed by the glasses, typically lens highlights that the skin classifier rejected;
   - *frame gaps*: transparent pixels in the frame/lens mask that sit between glasses pixels on both sides, horizontally or vertically (a one-pixel break in a rim), unless the source pixel there is skin- or eye-coloured.

   Restored pixels are added to the allowed mask.
4. **Outline tails.** `drop_outline_tails` runs on front views. Where the outer frame edge lies on the base silhouette and Gemini redrew that outline darker, dark outline pixels hanging below the frame are removed. In each silhouette column the frame ends at its lowest palette-coloured pixel plus at most one dark rim pixel.
5. **Validation.** The patch fails if any layer pixel lies outside the mask and eye ROI, or if any layer pixel is skin- or eye-coloured. The one exception: a skin-coloured lens highlight is accepted only when it is exactly the registered source pixel and lies strictly inside the glasses, meaning that clearing it leaves a hole enclosed by glasses pixels. The recomposited preview must also equal the base everywhere outside the mask, and the layer must carry no skin mask.

```bash
python3 tools/art-pipeline/wardrobe/process_garment.py \
  --input tools/art-pipeline/raw/male_amber_specs_raw.jpeg \
  --presentation male \
  --slot accessory \
  --item-id amber-pixel-specs \
  --group it \
  --roi eyes \
  --extraction eyewear \
  --palette-hint '#8C5432' \
  --strict-eyewear
```

## Runtime Compositing: Erase Before Paste

Region patches are opaque only where the generated garment has pixels. A narrower or shorter garment (jeans under a flared skirt, a tee under a longer hem) would otherwise leave the painted base garment visible around the patch.

At runtime, `compositeNb3LayerBuffers` in `src/engine/nb3OutfitRecolor.ts` therefore:

1. Recolors the hair-style base sheet with the selected skin tone and hair color.
2. Clears every pixel inside the `bottom` region when an NB3 bottom patch is loaded, and inside the `top` region when an NB3 top patch is loaded. Both regions are cleared **before** any patch is drawn, because clearing the top after pasting the bottom would remove bottom pixels in the waist overlap. The chin and neck (`headSpans`) are kept.
3. Tints the skin of the bottom and top patches with the selected skin tone, using their `skinMaskSheets`. A garment is drawn only once its mask has loaded too, so donor skin never flashes.
4. Pastes layers in catalog order: bottom, top, shoes, hairFront, accessory.

The female base skirt flares into the outer columns that the bottom region leaves untouched to preserve hands and sleeves. When an NB3 bottom is loaded, those skirt pixels and their outlines are also cleared, while the base hands and sleeves remain. If an NB3 top is combined with a legacy recolored bottom, remnants of the base top's curved hem just below the waist cut are replaced by the legacy bottom pixel directly beneath them, or cleared if that column has no bottom. The contact-sheet preview mirrors both steps.

Redesigning an existing item keeps its catalog id: processing with the same id and `--update-catalog` attaches the new sheet to the existing entry, and rendering uses that sheet wherever the id is saved.

The region masks are rebuilt at runtime from `src/data/wardrobeRegions.json`, which mirrors this directory's `regions.json` for both the `288×576` sheet and the `96×144` preview cell. Hair that falls over an erased region is restored by the `hairFront` matte (`public/assets/characters/wardrobe/hair-front/`), and the accessory is composited last so glasses stay visible over hair.

The contact sheet preview (`--contact-sheet`) applies the same erase-before-paste order, so panel 4 matches the runtime composite.

## Validation Rules

`validate.py` fails a sheet if any of the following fail:

1. **Format:** Must be exact `288×576` RGBA.
2. **Occupancy:** All 12 cells (`4×3`) must contain foreground pixels (`alpha > 32`) — for extracted `accessory` and `hair_front` patches, empty back/short-hair cells are permitted when `require_all_cells=False`.
3. **Foot baseline:** Lowest opaque row in every cell must be within `137 ± 1` px (configurable via `--foot-tolerance`).
4. **Face & hair preservation:** For `top`, `bottom`, `accessory`, and `shoes` slots, head/hair pixels above `neckY` and front `faceBox` pixels must remain within tolerance of the base sheet.
5. **Zero magenta fringe:** Both strict LIT-96 magenta (`R > 200, G < 80, B > 200, A > 20`) and softer pink chroma halos (`min(R, B) - G > 60, |R - B| < 75, min(R, B) > 130, A > 20`) must have count `0`.
6. **Skin mask:** The mask of a `top` or `bottom` must be binary, lie inside its patch, and mark skin in the idle cell.

## Running Tests

Run the deterministic synthetic fixture test suite from the repository root:

```bash
python3 -m unittest discover -s tools/art-pipeline/wardrobe/tests -v
```
