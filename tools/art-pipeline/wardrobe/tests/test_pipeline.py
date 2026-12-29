#!/usr/bin/env python3
"""Deterministic synthetic fixture tests for tools/art-pipeline/wardrobe."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Dict, Tuple

import numpy as np
from PIL import Image

# Allow running via `python3 -m unittest discover -s tools/art-pipeline/wardrobe/tests -v`
ART_PIPELINE_DIR = Path(__file__).resolve().parents[2]
if str(ART_PIPELINE_DIR) not in sys.path:
    sys.path.insert(0, str(ART_PIPELINE_DIR))

from wardrobe.catalog import (
    empty_catalog,
    load_catalog,
    save_catalog,
    upsert_item,
    validate_catalog,
)
from wardrobe.constants import (
    CELL_H,
    CELL_W,
    COLS,
    FOOT_BASELINE_ROW,
    ROWS,
    SHEET_H,
    SHEET_W,
    get_cell,
    set_cell,
)
from wardrobe.key_and_slice import chroma_key_magenta, key_and_slice_sheet
from wardrobe.process_garment import run_pipeline
from wardrobe.register import register_sheet, shift_array
from wardrobe.regions import (
    accessory_roi_mask,
    get_cell_region,
    load_regions,
    build_cell_region_mask,
    derive_cell_region,
    extract_region_sheet,
)
from wardrobe.validate import count_magenta_fringe, validate_sheet

OUTLINE = (43, 29, 32, 255)  # Warm dark plum outline (#2B1D20)
SKIN = (239, 198, 166, 255)
HAIR = (112, 70, 52, 255)
TOP_BLUE = (83, 115, 145, 255)
BOTTOM_KHAKI = (176, 138, 96, 255)
SHOE_WHITE = (232, 228, 222, 255)
MAGENTA = (255, 0, 255, 255)


def make_synthetic_cell(
    row: int,
    col: int,
    *,
    top_color: Tuple[int, int, int, int] = TOP_BLUE,
    bottom_color: Tuple[int, int, int, int] = BOTTOM_KHAKI,
    hair_color: Tuple[int, int, int, int] = HAIR,
    long_hair: bool = False,
    foot_row: int = FOOT_BASELINE_ROW,
    include_interior_hole: bool = True,
) -> np.ndarray:
    """Create a deterministic 96x144 synthetic character cell with crisp dark outlines."""
    cell = np.zeros((CELL_H, CELL_W, 4), dtype=np.uint8)
    bob = 2 if col == 2 else 0
    leg_offset = -3 if col == 1 else (3 if col == 2 else 0)
    dy = foot_row - FOOT_BASELINE_ROW

    def fill_outlined_rect(x0: int, y0: int, x1: int, y1: int, color: Tuple[int, int, int, int]) -> None:
        yy0, yy1 = max(0, y0 + dy), min(CELL_H, y1 + dy)
        xx0, xx1 = max(0, x0), min(CELL_W, x1)
        if yy1 <= yy0 or xx1 <= xx0:
            return
        cell[yy0:yy1, xx0:xx1] = OUTLINE
        if yy1 - yy0 > 2 and xx1 - xx0 > 2:
            cell[yy0 + 1 : yy1 - 1, xx0 + 1 : xx1 - 1] = color

    # Head & hair (y = 11..48 + bob)
    fill_outlined_rect(34, 11 + bob, 62, 48 + bob, SKIN)
    # Crown hair
    fill_outlined_rect(32, 11 + bob, 64, 28 + bob, hair_color)
    if row >= 2:
        # Back view: full hair covering back of head
        fill_outlined_rect(32, 11 + bob, 64, 48 + bob, hair_color)
    else:
        # Front eyes & mouth
        cell[35 + bob + dy : 38 + bob + dy, 42:44] = OUTLINE
        cell[35 + bob + dy : 38 + bob + dy, 52:54] = OUTLINE
        cell[43 + bob + dy : 44 + bob + dy, 46:50] = OUTLINE

    # Torso / top (y = 49..91 + bob)
    fill_outlined_rect(34, 49 + bob, 62, 92 + bob, top_color)

    # Outer arms & hands (x = 22..31 and 65..74, leaving a transparent gap beside hips)
    arm_gap = 2 if include_interior_hole else 0
    fill_outlined_rect(22, 54 + bob, 32 - arm_gap, 88 + bob, top_color)
    fill_outlined_rect(23, 88 + bob, 31 - arm_gap, 99 + bob, SKIN)
    fill_outlined_rect(64 + arm_gap, 54 + bob, 74, 88 + bob, top_color)
    fill_outlined_rect(65 + arm_gap, 88 + bob, 73, 99 + bob, SKIN)

    # Hips & two separated legs (leaving an enclosed hole between legs)
    fill_outlined_rect(34, 90 + bob, 62, 102 + bob, bottom_color)
    fill_outlined_rect(35 + leg_offset, 100 + bob, 45 + leg_offset, 125, bottom_color)
    fill_outlined_rect(51 - leg_offset, 100 + bob, 61 - leg_offset, 125, bottom_color)

    # Shoes ending at exact `foot_row` (inclusive)
    fill_outlined_rect(34 + leg_offset, 124, 46 + leg_offset, FOOT_BASELINE_ROW + 1, SHOE_WHITE)
    fill_outlined_rect(50 - leg_offset, 124, 62 - leg_offset, FOOT_BASELINE_ROW + 1, SHOE_WHITE)

    # Optional long hair cascading over shoulders/back below neck
    if long_hair:
        if row >= 2:
            fill_outlined_rect(34, 46 + bob, 62, 68 + bob, hair_color)
        else:
            fill_outlined_rect(29, 26 + bob, 36, 65 + bob, hair_color)
            fill_outlined_rect(60, 26 + bob, 67, 65 + bob, hair_color)

    return cell


def make_synthetic_sheet(**cell_kwargs: object) -> Image.Image:
    """Build a deterministic 288x576 RGBA synthetic 4x3 character sheet."""
    sheet = np.zeros((SHEET_H, SHEET_W, 4), dtype=np.uint8)
    for r in range(ROWS):
        for c in range(COLS):
            set_cell(sheet, r, c, make_synthetic_cell(r, c, **cell_kwargs))  # type: ignore[arg-type]
    return Image.fromarray(sheet, mode="RGBA")


def make_synthetic_regions(sheet: Image.Image, presentation: str = "male") -> Dict[str, object]:
    """Derive a regions dict directly from a synthetic 288x576 base sheet."""
    arr = np.asarray(sheet.convert("RGBA"), dtype=np.uint8)
    cells = []
    for r in range(ROWS):
        idle_ys = np.where(get_cell(arr, r, 0)[..., 3] > 32)[0]
        idle_top = int(idle_ys.min())
        for c in range(COLS):
            cells.append(
                derive_cell_region(
                    get_cell(arr, r, c),
                    presentation=presentation,
                    row=r,
                    col=c,
                    idle_head_top_y=idle_top,
                    overlap_px=2,
                )
            )
    return {
        "version": 1,
        "grid": {"cellWidth": CELL_W, "cellHeight": CELL_H, "cols": COLS, "rows": ROWS},
        "defaultOverlapPx": 2,
        "presentations": {presentation: {"baseSheet": "synthetic.png", "cells": cells}},
    }


def composite_on_magenta(sheet: Image.Image, scale: int = 4, add_edge_spill: bool = False) -> Image.Image:
    """Upscale a 288x576 sheet onto a flat #FF00FF canvas (simulating a raw Gemini output)."""
    arr = np.asarray(sheet.convert("RGBA"), dtype=np.uint8)
    up = np.repeat(np.repeat(arr, scale, axis=0), scale, axis=1)
    bg = np.zeros((up.shape[0], up.shape[1], 4), dtype=np.uint8)
    bg[..., 0] = 255
    bg[..., 1] = 0
    bg[..., 2] = 255
    bg[..., 3] = 255

    fg_mask = up[..., 3] > 0
    bg[fg_mask] = up[fg_mask]

    if add_edge_spill:
        # Inject realistic 1 px pink/magenta fringe around foreground boundary
        fg = up[..., 3] > 0
        ring = np.zeros_like(fg)
        ring[1:, :] |= fg[:-1, :]
        ring[:-1, :] |= fg[1:, :]
        ring[:, 1:] |= fg[:, :-1]
        ring[:, :-1] |= fg[:, 1:]
        ring &= ~fg
        # Blend 45% outline + 55% magenta on outer ring
        bg[ring, 0] = 165
        bg[ring, 1] = 18
        bg[ring, 2] = 158
        bg[ring, 3] = 255

    return Image.fromarray(bg[..., :3], mode="RGB")


class TestKeyAndSlice(unittest.TestCase):
    def test_magenta_keying_interior_holes_and_palette_safe_downscale(self) -> None:
        base = make_synthetic_sheet(include_interior_hole=True)
        raw_4x = composite_on_magenta(base, scale=4, add_edge_spill=True)
        self.assertEqual(raw_4x.size, (SHEET_W * 4, SHEET_H * 4))

        res = key_and_slice_sheet(raw_4x, scale_mode="auto")
        self.assertEqual(res.sheet.size, (SHEET_W, SHEET_H))
        self.assertEqual(res.sheet.mode, "RGBA")
        self.assertEqual(res.scale_mode_used, "grid")

        arr = np.asarray(res.sheet, dtype=np.uint8)
        base_arr = np.asarray(base, dtype=np.uint8)

        # Zero lingering magenta fringe
        fringe = count_magenta_fringe(arr)
        self.assertEqual(fringe["total"], 0)

        # Interior magenta hole between legs (cell 0,0 at x=48, y=110) must be transparent
        cell00 = get_cell(arr, 0, 0)
        self.assertEqual(int(cell00[110, 48, 3]), 0)
        # Interior magenta gap between left arm and torso (x=32, y=70) must be transparent
        self.assertEqual(int(cell00[70, 32, 3]), 0)

        # Interior palette colors (skin, top blue, dark plum outline) stay exact
        self.assertEqual(tuple(int(v) for v in cell00[32, 48]), SKIN)
        self.assertEqual(tuple(int(v) for v in cell00[65, 48]), TOP_BLUE)
        self.assertEqual(tuple(int(v) for v in cell00[49, 48]), OUTLINE)

        # Every cell matches base silhouette and foot baseline
        for r in range(ROWS):
            for c in range(COLS):
                cm = get_cell(arr, r, c)[..., 3] > 32
                bm = get_cell(base_arr, r, c)[..., 3] > 32
                iou = float(np.sum(cm & bm)) / float(np.sum(cm | bm))
                self.assertGreaterEqual(iou, 0.99)
                self.assertEqual(int(np.where(cm)[0].max()), FOOT_BASELINE_ROW)

    def test_fit_mode_normalizes_unframed_raw_to_foot_anchor(self) -> None:
        # Build a 3:4 non-1:2 raw with characters sitting higher inside each cell
        base = make_synthetic_sheet(foot_row=115)
        raw = composite_on_magenta(base, scale=3).resize((1080, 1440), Image.Resampling.NEAREST)

        res = key_and_slice_sheet(raw, scale_mode="auto")
        self.assertEqual(res.scale_mode_used, "fit")
        self.assertEqual(res.sheet.size, (SHEET_W, SHEET_H))
        arr = np.asarray(res.sheet, dtype=np.uint8)
        for r in range(ROWS):
            for c in range(COLS):
                ys = np.where(get_cell(arr, r, c)[..., 3] > 32)[0]
                self.assertGreater(len(ys), 0)
                self.assertLessEqual(abs(int(ys.max()) - FOOT_BASELINE_ROW), 1)

    def test_chroma_key_preserves_warm_dark_outline(self) -> None:
        # 20x20 patch with warm plum #2B1D20 square surrounded by #FF00FF
        patch = np.zeros((20, 20, 4), dtype=np.uint8)
        patch[:, :] = MAGENTA
        patch[6:14, 6:14] = OUTLINE
        patch[7:13, 7:13] = SKIN
        keyed = chroma_key_magenta(patch)
        self.assertEqual(int(keyed[0, 0, 3]), 0)
        self.assertEqual(tuple(int(v) for v in keyed[6, 6]), OUTLINE)
        self.assertEqual(tuple(int(v) for v in keyed[10, 10]), SKIN)


class TestRegistration(unittest.TestCase):
    def test_recovers_known_shifts_within_plus_minus_4px(self) -> None:
        base = make_synthetic_sheet()
        base_arr = np.asarray(base, dtype=np.uint8)

        # Deterministic per-cell shifts spanning ±2 and ±3 px in both x and y
        applied_shifts = [
            (+2, -3), (-3, +2), (+3, +2),
            (-2, -3), (+2, +3), (-3, -2),
            (+3, -2), (-2, +3), (+2, -2),
            (-3, +3), (+1, -3), (-2, +2),
        ]
        shifted_arr = np.zeros_like(base_arr)
        for idx, (sdx, sdy) in enumerate(applied_shifts):
            r, c = divmod(idx, COLS)
            cell = get_cell(base_arr, r, c)
            set_cell(shifted_arr, r, c, shift_array(cell, sdx, sdy))

        reg = register_sheet(shifted_arr, base_arr, max_shift=4)
        self.assertEqual(reg.sheet.size, (SHEET_W, SHEET_H))
        aligned_arr = np.asarray(reg.sheet, dtype=np.uint8)

        for idx, ((sdx, sdy), info) in enumerate(zip(applied_shifts, reg.cells)):
            r, c = divmod(idx, COLS)
            # Recovery shift must exactly invert the applied shift
            self.assertEqual((info.dx, info.dy), (-sdx, -sdy), msg=f"cell ({r},{c})")
            self.assertGreaterEqual(info.score, 0.999)
            self.assertGreaterEqual(info.iou, 0.999)
            self.assertEqual(info.foot_baseline_y, FOOT_BASELINE_ROW)
            self.assertAlmostEqual(info.head_delta_x, 0.0, places=2)
            self.assertTrue(info.aligned_ok)
            self.assertTrue(np.array_equal(get_cell(aligned_arr, r, c), get_cell(base_arr, r, c)))


class TestRegionsAndExtraction(unittest.TestCase):
    def test_top_and_bottom_overlap_hands_and_overrides(self) -> None:
        base = make_synthetic_sheet()
        regions = make_synthetic_regions(base, presentation="male")
        c00 = regions["presentations"]["male"]["cells"][0]

        top_mask = build_cell_region_mask(c00, "top", overlap_px=2)
        bot_mask = build_cell_region_mask(c00, "bottom", overlap_px=2)

        # At center waist (x=48), top & bottom must overlap by exact 2 px with zero gap
        waist_overlap_rows = np.where(top_mask[:, 48] & bot_mask[:, 48])[0]
        self.assertEqual(len(waist_overlap_rows), 2)

        # Continuous coverage from neckY down to footY (no seam gap)
        union_col = top_mask[c00["neckY"] : FOOT_BASELINE_ROW + 1, 48] | bot_mask[c00["neckY"] : FOOT_BASELINE_ROW + 1, 48]
        self.assertTrue(bool(np.all(union_col)))

        # Outer hand column (x=26, y=94) belongs to top and is excluded from bottom
        self.assertTrue(bool(top_mask[94, 26]))
        self.assertFalse(bool(bot_mask[94, 26]))

        # Head/face above neck (y=35, x=48) is excluded from both top and bottom
        self.assertFalse(bool(top_mask[35, 48]))
        self.assertFalse(bool(bot_mask[35, 48]))

        # Test extend_below (long coat/dress) and over_waist (high-waisted bottoms)
        long_top_mask = build_cell_region_mask(c00, "top", overlap_px=2, extend_below=20)
        high_bot_mask = build_cell_region_mask(c00, "bottom", overlap_px=2, over_waist=10)
        self.assertTrue(bool(long_top_mask[c00["waistY"] + 15, 48]))
        self.assertFalse(bool(top_mask[c00["waistY"] + 15, 48]))
        self.assertTrue(bool(high_bot_mask[c00["waistY"] - 8, 48]))
        self.assertFalse(bool(bot_mask[c00["waistY"] - 8, 48]))

        # Extract top & bottom patches from a dressed sheet with different top/bottom colors
        new_top_color = (91, 158, 141, 255)
        dressed = make_synthetic_sheet(top_color=new_top_color)
        top_patch = extract_region_sheet(dressed, "male", "top", regions=regions)
        bot_patch = extract_region_sheet(dressed, "male", "bottom", regions=regions)

        top_arr = get_cell(np.asarray(top_patch), 0, 0)
        bot_arr = get_cell(np.asarray(bot_patch), 0, 0)
        # Top patch has torso + outer hands, transparent at face and shoes
        self.assertEqual(tuple(int(v) for v in top_arr[65, 48]), new_top_color)
        self.assertEqual(tuple(int(v) for v in top_arr[94, 26]), SKIN)
        self.assertEqual(int(top_arr[35, 48, 3]), 0)
        self.assertEqual(int(top_arr[132, 40, 3]), 0)
        # Bottom patch has trousers + shoes, transparent at outer hand and chest
        self.assertEqual(tuple(int(v) for v in bot_arr[108, 40]), BOTTOM_KHAKI)
        self.assertEqual(tuple(int(v) for v in bot_arr[132, 40]), SHOE_WHITE)
        self.assertEqual(int(bot_arr[94, 26, 3]), 0)
        self.assertEqual(int(bot_arr[65, 48, 3]), 0)

    def test_hair_front_and_full_hair_extraction(self) -> None:
        long_hair_sheet = make_synthetic_sheet(long_hair=True)
        regions = make_synthetic_regions(long_hair_sheet, presentation="female")

        hf = extract_region_sheet(long_hair_sheet, "female", "hair_front", regions=regions)
        hair_full = extract_region_sheet(long_hair_sheet, "female", "hair", regions=regions)
        hf_back = get_cell(np.asarray(hf), 2, 0)
        full_front = get_cell(np.asarray(hair_full), 0, 0)

        # Back hair cascading over shoulders (y=58, x=48) is captured in hair_front
        self.assertGreater(int(hf_back[58, 48, 3]), 200)
        # Crown above neck is NOT in hair_front (only overlap with top region), but IS in hair
        self.assertEqual(int(hf_back[20, 48, 3]), 0)
        self.assertGreater(int(full_front[20, 48, 3]), 200)
        # Torso & shoes are transparent in hair extraction
        self.assertEqual(int(full_front[75, 48, 3]), 0)
        self.assertEqual(int(full_front[132, 40, 3]), 0)

    def test_accessory_extraction_by_diff_against_base(self) -> None:
        base = make_synthetic_sheet()
        base_arr = np.asarray(base, dtype=np.uint8)
        with_acc = base_arr.copy()

        beret_red = (158, 62, 64, 255)
        glasses_gold = (216, 155, 98, 255)
        for r in range(ROWS):
            for c in range(COLS):
                cell = get_cell(with_acc, r, c)
                # Add a beret sitting partly above head (added alpha) and partly on crown (color delta)
                cell[5:13, 35:61] = OUTLINE
                cell[6:12, 36:60] = beret_red
                # Add front-view glasses on rows 0-1
                if r < 2:
                    cell[34:39, 40:46] = glasses_gold
                    cell[34:39, 50:56] = glasses_gold
                # Add a 2-pixel isolated redraw noise speck on the trousers (must be cleaned out)
                cell[108, 40] = (10, 200, 10, 255)
                cell[108, 41] = (10, 200, 10, 255)

        acc_patch = extract_region_sheet(
            with_acc,
            "male",
            "accessory",
            base_sheet=base_arr,
        )
        acc_arr = np.asarray(acc_patch, dtype=np.uint8)
        c00 = get_cell(acc_arr, 0, 0)

        # Beret fill + its dark outline preserved
        self.assertEqual(tuple(int(v) for v in c00[8, 48]), beret_red)
        self.assertEqual(tuple(int(v) for v in c00[5, 48]), OUTLINE)
        # Glasses on front view preserved
        self.assertEqual(tuple(int(v) for v in c00[36, 43]), glasses_gold)
        # Unchanged torso/legs/shoes AND 2-px noise speck removed
        self.assertEqual(int(c00[68, 48, 3]), 0)
        self.assertEqual(int(c00[132, 40, 3]), 0)
        self.assertEqual(int(c00[108, 40, 3]), 0)


class TestValidation(unittest.TestCase):
    def setUp(self) -> None:
        self.base = make_synthetic_sheet()
        self.regions = make_synthetic_regions(self.base, presentation="male")

    def test_valid_sheet_passes(self) -> None:
        dressed = make_synthetic_sheet(top_color=(91, 158, 141, 255))
        report = validate_sheet(
            dressed,
            slot="top",
            presentation="male",
            base_sheet=self.base,
            regions=self.regions,
        )
        self.assertTrue(report.passed, msg=f"Unexpected errors: {report.errors}")
        self.assertEqual(report.metrics["nonEmptyCells"], 12)
        self.assertEqual(report.metrics["magentaFringe"]["total"], 0)

    def test_wrong_dimensions_fails(self) -> None:
        tiny = Image.new("RGBA", (100, 100), (0, 0, 0, 0))
        report = validate_sheet(tiny)
        self.assertFalse(report.passed)
        self.assertTrue(any("288x576" in e for e in report.errors))

    def test_missing_cell_fails(self) -> None:
        arr = np.asarray(self.base, dtype=np.uint8).copy()
        set_cell(arr, 2, 1, np.zeros((CELL_H, CELL_W, 4), dtype=np.uint8))
        report = validate_sheet(arr, slot="full")
        self.assertFalse(report.passed)
        self.assertEqual(report.metrics["nonEmptyCells"], 11)
        self.assertTrue(any("Missing content" in e for e in report.errors))

    def test_shifted_foot_baseline_fails(self) -> None:
        shifted = make_synthetic_sheet(foot_row=132)
        report = validate_sheet(shifted, slot="full", foot_tolerance=1)
        self.assertFalse(report.passed)
        self.assertTrue(any("Foot baseline" in e for e in report.errors))

    def test_altered_face_fails_for_garment_slots(self) -> None:
        arr = np.asarray(self.base, dtype=np.uint8).copy()
        # Paint bright green over front-right idle face
        c00 = get_cell(arr, 0, 0)
        c00[28:46, 38:58] = (20, 220, 40, 255)
        report = validate_sheet(
            arr,
            slot="top",
            presentation="male",
            base_sheet=self.base,
            regions=self.regions,
        )
        self.assertFalse(report.passed)
        self.assertTrue(any("altered beyond tolerance" in e for e in report.errors))

    def test_magenta_fringe_fails(self) -> None:
        arr = np.asarray(self.base, dtype=np.uint8).copy()
        arr[20, 20] = (255, 10, 250, 255)
        report = validate_sheet(arr, slot="full")
        self.assertFalse(report.passed)
        self.assertGreater(report.metrics["magentaFringe"]["total"], 0)
        self.assertTrue(any("magenta fringe" in e for e in report.errors))


class TestCatalogSchema(unittest.TestCase):
    def test_empty_and_populated_catalog_validates(self) -> None:
        cat = empty_catalog()
        self.assertEqual(validate_catalog(cat), [])

        cat = upsert_item(
            cat,
            item_id="sage-knit",
            slot="top",
            presentation="female",
            sheet_url="/assets/characters/wardrobe/female_top_sage-knit_nb3_4x3.png",
            label="Sage Knit",
            group="classic",
            palette_hint="#5b9e8d",
        )
        # Adding second presentation merges cleanly
        cat = upsert_item(
            cat,
            item_id="sage-knit",
            slot="top",
            presentation="male",
            sheet_url="/assets/characters/wardrobe/male_top_sage-knit_nb3_4x3.png",
        )
        cat = upsert_item(
            cat,
            item_id="charcoal-trousers",
            slot="bottom",
            presentation="female",
            sheet_url="/assets/characters/wardrobe/female_bottom_charcoal-trousers_nb3_4x3.png",
            group="formal",
            palette_hint="#3B3635",
        )
        cat = upsert_item(
            cat,
            item_id="short_curly",
            slot="hair-sheet",
            presentation="female",
            sheet_url="/assets/characters/hair/female_short_curly_nb3_4x3.png",
            hair_front_sheet_url="/assets/characters/wardrobe/female_hair_front_short_curly_nb3_4x3.png",
            group="classic",
            palette_hint="#6B422D",
        )
        cat["sets"].append({
            "id": "atrium-study",
            "label": "Atrium Study",
            "group": "classic",
            "presentations": ["female"],
            "top": "sage-knit",
            "bottom": "charcoal-trousers",
            "accessory": "none",
        })

        self.assertEqual(validate_catalog(cat), [])
        sage = next(i for i in cat["items"] if i["id"] == "sage-knit")
        self.assertEqual(sage["presentations"], ["male", "female"])
        self.assertEqual(sage["paletteHint"], "#5B9E8D")

        with tempfile.TemporaryDirectory() as tmp:
            cat_path = Path(tmp) / "wardrobeCatalog.json"
            save_catalog(cat, cat_path)
            reloaded = load_catalog(cat_path)
            self.assertEqual(reloaded, cat)

    def test_invalid_catalog_cases_rejected(self) -> None:
        # Wrong version and compositeOrder
        bad = empty_catalog()
        bad["version"] = 2
        bad["compositeOrder"] = ["top", "bottom"]
        errs = validate_catalog(bad)
        self.assertTrue(any("version" in e for e in errs))
        self.assertTrue(any("compositeOrder" in e for e in errs))

        # Invalid slot, group, hex color, and dangling set reference
        bad2 = empty_catalog()
        bad2["items"].append({
            "id": "bad_item",
            "slot": "cape",
            "label": "",
            "presentations": ["female"],
            "group": "punk",
            "paletteHint": "not-a-hex",
            "sheets": {"male": "/assets/foo.png"},
        })
        bad2["sets"].append({
            "id": "broken-set",
            "label": "Broken",
            "group": "classic",
            "presentations": ["female"],
            "top": "missing-top",
            "bottom": "missing-bottom",
            "accessory": "none",
        })
        errs2 = validate_catalog(bad2)
        self.assertTrue(any(".slot" in e for e in errs2))
        self.assertTrue(any(".group" in e for e in errs2))
        self.assertTrue(any(".paletteHint" in e for e in errs2))
        self.assertTrue(any("not listed in item presentations" in e for e in errs2))
        self.assertTrue(any("unknown item id" in e for e in errs2))


class TestEndToEndPipeline(unittest.TestCase):
    def test_process_garment_dry_run_and_write_with_contact_sheet(self) -> None:
        base = make_synthetic_sheet()
        regions = make_synthetic_regions(base, presentation="male")
        dressed = make_synthetic_sheet(top_color=(196, 109, 83, 255))
        # Apply a (+2, -2) shift to cell (0,0) before upscaling onto magenta
        dressed_arr = np.asarray(dressed, dtype=np.uint8).copy()
        set_cell(dressed_arr, 0, 0, shift_array(get_cell(dressed_arr, 0, 0), 2, -2))
        raw = composite_on_magenta(Image.fromarray(dressed_arr, mode="RGBA"), scale=4, add_edge_spill=True)

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            base_path = tmp_dir / "male_nb3_4x3.png"
            raw_path = tmp_dir / "raw_top.png"
            reg_path = tmp_dir / "regions.json"
            out_path = tmp_dir / "out_top.png"
            contact_path = tmp_dir / "contact.png"
            cat_path = tmp_dir / "wardrobeCatalog.json"

            base.save(base_path)
            raw.save(raw_path)
            reg_path.write_text(json.dumps(regions), encoding="utf-8")

            # Dry run produces contact sheet but does NOT write output or catalog
            dry_res = run_pipeline(
                input_path=raw_path,
                presentation="male",
                slot="top",
                item_id="terracotta-hoodie",
                group="creative",
                palette_hint="#C46D53",
                update_catalog=True,
                contact_sheet_path=contact_path,
                output_path=out_path,
                dry_run=True,
                base_sheet_path=base_path,
                regions_path=reg_path,
                catalog_path=cat_path,
            )
            self.assertTrue(dry_res.passed, msg=f"Errors: {dry_res.full_validation.errors + dry_res.output_validation.errors}")
            self.assertEqual((dry_res.registration.cells[0].dx, dry_res.registration.cells[0].dy), (-2, 2))
            self.assertTrue(contact_path.exists())
            self.assertFalse(out_path.exists())
            self.assertFalse(cat_path.exists())

            # Real run writes output PNG and updates catalog cleanly
            real_res = run_pipeline(
                input_path=raw_path,
                presentation="male",
                slot="top",
                item_id="terracotta-hoodie",
                label="Terracotta Hoodie",
                group="creative",
                palette_hint="#C46D53",
                update_catalog=True,
                contact_sheet_path=contact_path,
                output_path=out_path,
                dry_run=False,
                base_sheet_path=base_path,
                regions_path=reg_path,
                catalog_path=cat_path,
            )
            self.assertTrue(real_res.passed)
            self.assertTrue(out_path.exists())
            self.assertTrue(cat_path.exists())
            loaded_cat = load_catalog(cat_path)
            self.assertEqual(len(loaded_cat["items"]), 1)
            self.assertEqual(loaded_cat["items"][0]["id"], "terracotta-hoodie")


class TestAccessoryRoi(unittest.TestCase):
    def _sheet_with_glasses_and_body_jitter(self):
        base = make_synthetic_sheet()
        base_arr = np.asarray(base, dtype=np.uint8)
        with_acc = base_arr.copy()
        glasses_gold = (216, 155, 98, 255)
        jitter = (20, 210, 40, 255)
        for r in range(ROWS):
            for c in range(COLS):
                cell = get_cell(with_acc, r, c)
                if r < 2:
                    cell[34:39, 40:46] = glasses_gold
                    cell[34:39, 50:56] = glasses_gold
                # Body redraw jitter: a connected patch on the trousers and one on the shoes.
                cell[106:110, 42:47] = jitter
                cell[128:131, 38:42] = jitter
        return base_arr, with_acc, glasses_gold, jitter

    def test_head_roi_drops_body_jitter_and_keeps_glasses(self) -> None:
        base_arr, with_acc, glasses_gold, _ = self._sheet_with_glasses_and_body_jitter()
        full = np.asarray(
            extract_region_sheet(with_acc, "male", "accessory", base_sheet=base_arr), dtype=np.uint8
        )
        head = np.asarray(
            extract_region_sheet(
                with_acc, "male", "accessory", base_sheet=base_arr, accessory_roi="head"
            ),
            dtype=np.uint8,
        )
        f00 = get_cell(full, 0, 0)
        h00 = get_cell(head, 0, 0)
        self.assertGreater(int(f00[107, 44, 3]), 0)
        self.assertEqual(tuple(int(v) for v in h00[36, 43]), glasses_gold)
        self.assertEqual(int(h00[107, 44, 3]), 0)
        self.assertEqual(int(h00[129, 40, 3]), 0)

    def test_torso_roi_drops_head_and_keeps_body_items(self) -> None:
        base_arr, with_acc, _, jitter = self._sheet_with_glasses_and_body_jitter()
        torso = np.asarray(
            extract_region_sheet(
                with_acc, "male", "accessory", base_sheet=base_arr, accessory_roi="torso"
            ),
            dtype=np.uint8,
        )
        t00 = get_cell(torso, 0, 0)
        self.assertEqual(int(t00[36, 43, 3]), 0)
        self.assertEqual(tuple(int(v) for v in t00[107, 44]), jitter)

    def test_full_roi_matches_default_and_invalid_roi_raises(self) -> None:
        base_arr, with_acc, _, _ = self._sheet_with_glasses_and_body_jitter()
        default = np.asarray(
            extract_region_sheet(with_acc, "female", "accessory", base_sheet=base_arr), dtype=np.uint8
        )
        full = np.asarray(
            extract_region_sheet(
                with_acc, "female", "accessory", base_sheet=base_arr, accessory_roi="full"
            ),
            dtype=np.uint8,
        )
        self.assertTrue(bool(np.array_equal(default, full)))
        with self.assertRaises(ValueError):
            extract_region_sheet(
                with_acc, "female", "accessory", base_sheet=base_arr, accessory_roi="legs"
            )

    def test_roi_masks_overlap_around_the_neck(self) -> None:
        regions = load_regions()
        cell = get_cell_region(regions, "female", 0, 0)
        head = accessory_roi_mask(cell, "head")
        torso = accessory_roi_mask(cell, "torso")
        self.assertTrue(bool(head[cell["neckY"], 48]))
        self.assertTrue(bool(torso[cell["neckY"], 48]))
        self.assertFalse(bool(head[120, 48]))
        self.assertFalse(bool(torso[10, 48]))


class TestEraseBeforePastePreview(unittest.TestCase):
    def test_preview_erases_painted_bottom_outside_new_patch(self) -> None:
        from wardrobe.process_garment import _build_recomposited_preview

        base = make_synthetic_sheet()
        regions = make_synthetic_regions(base, presentation="female")
        patch = Image.new("RGBA", base.size, (0, 0, 0, 0))
        preview = _build_recomposited_preview(base, base, patch, "female", "bottom", regions)
        base_arr = np.asarray(base, dtype=np.uint8)
        prev_arr = np.asarray(preview, dtype=np.uint8)
        cell_region = get_cell_region(regions, "female", 0, 0)
        mask = build_cell_region_mask(cell_region, "bottom")
        base_cell = get_cell(base_arr, 0, 0)
        prev_cell = get_cell(prev_arr, 0, 0)
        inside = mask & (base_cell[..., 3] > 0)
        self.assertGreater(int(np.count_nonzero(inside)), 0)
        self.assertEqual(int(prev_cell[..., 3][inside].max()), 0)
        outside = ~mask
        self.assertTrue(bool(np.array_equal(prev_cell[outside], base_cell[outside])))


class TestEyeRoiAndAdaptiveTopHem(unittest.TestCase):
    def setUp(self) -> None:
        self.regions = load_regions()
        self.region = get_cell_region(self.regions, "male", 0, 0)

    def _repeat(self, cell: np.ndarray) -> np.ndarray:
        sheet = np.zeros((SHEET_H, SHEET_W, 4), dtype=np.uint8)
        for row in range(ROWS):
            for col in range(COLS):
                set_cell(sheet, row, col, cell)
        return sheet

    def test_eyes_roi_keeps_frames_and_drops_forehead_and_chin_changes(self) -> None:
        base = self._repeat(make_synthetic_cell(0, 0))
        generated = base.copy()
        frame = (190, 130, 60, 255)
        smudge = (125, 75, 65, 255)
        for row in range(ROWS):
            for col in range(COLS):
                cell = get_cell(generated, row, col).copy()
                neck = int(get_cell_region(self.regions, "male", row, col)["neckY"])
                cell[neck - 14 : neck - 8, 40:56] = frame
                cell[neck - 20 : neck - 17, 50:55] = smudge
                cell[neck - 3 : neck, 42:48] = smudge
                set_cell(generated, row, col, cell)

        extracted = np.asarray(
            extract_region_sheet(
                generated, "male", "accessory", base_sheet=base,
                regions=self.regions, accessory_roi="eyes",
            )
        )
        for row in range(ROWS):
            for col in range(COLS):
                region = get_cell_region(self.regions, "male", row, col)
                neck = int(region["neckY"])
                cell = get_cell(extracted, row, col)
                self.assertEqual(tuple(int(v) for v in cell[neck - 11, 47]), frame)
                self.assertEqual(int(cell[neck - 20 : neck - 16, :, 3].max()), 0)
                self.assertEqual(int(cell[neck - 3 :, :, 3].max()), 0)
                self.assertFalse(bool(np.any(
                    accessory_roi_mask(region, "eyes") & ~accessory_roi_mask(region, "head")
                )))

    def test_top_extraction_follows_generated_hem_below_waist(self) -> None:
        green = (70, 140, 120, 255)
        base = make_synthetic_cell(0, 0)
        generated = base.copy()
        end = int(self.region["waistY"]) + int(self.region["overlapPx"]) // 2
        generated[52:end + 3, 40:56] = green
        generated[end + 3, 40:56] = OUTLINE
        extracted = np.asarray(
            extract_region_sheet(
                self._repeat(generated), "male", "top",
                base_sheet=self._repeat(base), regions=self.regions,
            )
        )
        cell = get_cell(extracted, 0, 0)
        for y in range(end, end + 3):
            self.assertEqual(tuple(int(v) for v in cell[y, 47]), green)
        self.assertEqual(tuple(int(v) for v in cell[end + 3, 47]), OUTLINE)
        self.assertEqual(int(cell[end + 4, 47, 3]), 0)
        self.assertEqual(int(cell[end + 5, 47, 3]), 0)

    def test_legacy_top_remnants_below_waist_take_bottom_color(self) -> None:
        from wardrobe.regions import replace_legacy_top_remnants

        base = make_synthetic_cell(0, 0)
        end = int(self.region["waistY"]) + int(self.region["overlapPx"]) // 2
        base[end : end + 3, 47] = TOP_BLUE
        base[end + 3, 47] = BOTTOM_KHAKI
        replace_legacy_top_remnants(base, "male", 0, self.region)
        for y in range(end, end + 3):
            self.assertEqual(tuple(int(v) for v in base[y, 47]), BOTTOM_KHAKI)


class TestHatExtractionAndValidation(unittest.TestCase):
    def setUp(self) -> None:
        self.regions = load_regions()
        base = make_synthetic_cell(0, 0, hair_color=(139, 78, 76, 255))
        generated = base.copy()
        self.hat_color = (142, 74, 73, 255)
        generated[11:27, 32:64] = self.hat_color
        generated[11, 32:64] = OUTLINE
        self.base = np.zeros((SHEET_H, SHEET_W, 4), dtype=np.uint8)
        self.generated = np.zeros_like(self.base)
        for row in range(ROWS):
            for col in range(COLS):
                set_cell(self.base, row, col, base)
                set_cell(self.generated, row, col, generated)

    def test_hat_is_solid_even_when_its_color_matches_the_hair(self) -> None:
        from wardrobe.regions import extract_hat_cell

        region = get_cell_region(self.regions, "male", 0, 0)
        base = get_cell(self.base, 0, 0).copy()
        generated = get_cell(self.generated, 0, 0).copy()
        # Hair nearly identical to the hat must still be covered by the hat.
        base[13:26, 35:62] = self.hat_color
        patch = extract_hat_cell(generated, region, "#8E4A49")
        for y in range(12, 27):
            for x in range(33, 63):
                self.assertEqual(tuple(int(v) for v in patch[y, x]), self.hat_color)
        self.assertEqual(int(patch[28:, :, 3].max()), 0)

    def test_hat_occlusion_does_not_hide_changes_to_the_face(self) -> None:
        extracted = extract_region_sheet(
            self.generated,
            "male",
            "accessory",
            regions=self.regions,
            base_sheet=self.base,
            accessory_roi="head",
            accessory_extraction="hat",
            accessory_palette="#8E4A49",
        )
        occlusion = np.asarray(extracted)
        # Cover more of the head to exceed the normal accessory tolerance.
        full = self.generated.copy()
        occ = occlusion.copy()
        for row in range(ROWS):
            for col in range(COLS):
                cell = get_cell(full, row, col).copy()
                mark = get_cell(occ, row, col).copy()
                cell[27:33, 32:64] = self.hat_color
                mark[27:33, 32:64] = self.hat_color
                set_cell(full, row, col, cell)
                set_cell(occ, row, col, mark)

        # Contrasting base hair makes the hat's coverage count as a large head change.
        for row in range(ROWS):
            for col in range(COLS):
                base = get_cell(self.base, row, col).copy()
                base[11:33, 32:64] = (40, 40, 40, 255)
                set_cell(self.base, row, col, base)

        kwargs = dict(slot="accessory", presentation="male", base_sheet=self.base, regions=self.regions)
        ordinary = validate_sheet(full, **kwargs)
        self.assertFalse(ordinary.passed)
        allowed = validate_sheet(full, hat_occlusion=occ, **kwargs)
        self.assertEqual(allowed.errors, [])

        altered = full.copy()
        cell = get_cell(altered, 0, 0).copy()
        cell[34:48, 36:60] = (20, 180, 60, 255)
        mark = get_cell(occ, 0, 0).copy()
        # Even if a faulty mask extends over the face, the face remains validated.
        mark[34:48, 36:60] = (20, 180, 60, 255)
        set_cell(altered, 0, 0, cell)
        set_cell(occ, 0, 0, mark)
        rejected = validate_sheet(altered, hat_occlusion=occ, **kwargs)
        self.assertTrue(any("altered beyond tolerance" in e for e in rejected.errors))


class TestScarfAndBackTopExtension(unittest.TestCase):
    def setUp(self) -> None:
        self.regions = load_regions()

    def test_scarf_keeps_separated_neckwear_and_drops_other_changes(self) -> None:
        green = (91, 158, 141, 255)
        generated = np.zeros((SHEET_H, SHEET_W, 4), dtype=np.uint8)
        base = generated.copy()
        for row in range(ROWS):
            for col in range(COLS):
                region = get_cell_region(self.regions, "female", row, col)
                neck = int(region["neckY"])
                cell = make_synthetic_cell(row, col)
                cell[neck - 16 : int(region["waistY"]) + 16, 20:76] = TOP_BLUE
                set_cell(base, row, col, cell)
                cell[neck : neck + 4, 38:45] = green
                cell[neck : neck + 4, 51:58] = green
                cell[neck - 15 : neck - 11, 40:48] = green
                cell[int(region["waistY"]) + 12 : int(region["waistY"]) + 16, 40:48] = green
                cell[neck + 10 : neck + 15, 38:45] = HAIR
                cell[neck + 18, 55] = green
                set_cell(generated, row, col, cell)

        extracted = np.asarray(
            extract_region_sheet(
                generated, "female", "accessory", base_sheet=base,
                regions=self.regions, accessory_roi="neck",
                accessory_extraction="scarf", accessory_palette="#5B9E8D",
            )
        )
        for row in range(ROWS):
            for col in range(COLS):
                region = get_cell_region(self.regions, "female", row, col)
                neck = int(region["neckY"])
                cell = get_cell(extracted, row, col)
                expected = np.zeros((CELL_H, CELL_W), dtype=bool)
                expected[neck : neck + 4, 38:45] = True
                expected[neck : neck + 4, 51:58] = True
                np.testing.assert_array_equal(cell[..., 3] > 0, expected)

        with self.assertRaisesRegex(ValueError, "palette-hint"):
            extract_region_sheet(
                generated, "female", "accessory", base_sheet=base,
                regions=self.regions, accessory_roi="neck", accessory_extraction="scarf",
            )

    def test_back_extension_can_differ_from_front(self) -> None:
        base = np.zeros((SHEET_H, SHEET_W, 4), dtype=np.uint8)
        for row in range(ROWS):
            for col in range(COLS):
                set_cell(base, row, col, make_synthetic_cell(row, col))

        def extract(**kwargs: int) -> np.ndarray:
            return np.asarray(
                extract_region_sheet(
                    base, "male", "top", base_sheet=base, regions=self.regions, **kwargs
                )
            )

        front = extract(extend_below=14)
        back = extract(extend_below=0)
        combined = extract(extend_below=14, back_extend_below=0)
        different = False
        for row in range(ROWS):
            for col in range(COLS):
                expected = front if row < 2 else back
                np.testing.assert_array_equal(
                    get_cell(combined, row, col), get_cell(expected, row, col)
                )
                if row >= 2:
                    different |= not np.array_equal(
                        get_cell(front, row, col), get_cell(back, row, col)
                    )
        self.assertTrue(different)


if __name__ == "__main__":
    unittest.main()
