"""Tests for opt-in glasses-only extraction and strict layer validation."""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

ART_PIPELINE_DIR = Path(__file__).resolve().parents[2]
if str(ART_PIPELINE_DIR) not in sys.path:
    sys.path.insert(0, str(ART_PIPELINE_DIR))

from wardrobe import validate
from wardrobe.constants import COLS, ROWS, SHEET_H, SHEET_W, get_cell, set_cell
from wardrobe.eyewear_layer import (
    build_frame_lens_mask,
    drop_outline_tails,
    fill_eyewear_gaps,
    isolate_eyewear_layer,
)
from wardrobe.process_garment import build_parser, run_pipeline
from wardrobe.regions import load_regions
from wardrobe.validate import validate_sheet

PALETTE = "#8C5432"
SKIN = (236, 188, 150, 255)
HAIR = (112, 68, 44, 255)
EYE = (36, 28, 26, 255)
SCLERA = (238, 236, 232, 255)
FRAME = (100, 52, 28, 255)
LENS = (207, 131, 63, 255)


def fixture() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    base = np.zeros((SHEET_H, SHEET_W, 4), dtype=np.uint8)
    generated = np.zeros_like(base)
    glasses = np.zeros((SHEET_H, SHEET_W), dtype=bool)
    regions = load_regions()
    for row in range(ROWS):
        for col in range(COLS):
            neck = int(regions["presentations"]["male"][f"{row},{col}"]["neckY"]) if isinstance(
                regions.get("presentations", {}).get("male"), dict
            ) and f"{row},{col}" in regions["presentations"]["male"] else _neck(regions, row, col)
            b = np.zeros((144, 96, 4), dtype=np.uint8)
            b[8:neck, 30:66] = HAIR
            if row < 2:
                b[28:neck, 34:62] = SKIN
                b[neck - 14:neck - 11, 42:45] = EYE
                b[neck - 14:neck - 11, 51:54] = EYE
            b[neck:136, 34:62] = (92, 132, 176, 255)
            b[136:138, 34:62] = SKIN
            g = b.copy()
            if row < 2:
                top = neck - 15
                g[top:top + 7, 40:48] = FRAME
                g[top:top + 7, 50:58] = FRAME
                g[top + 1:top + 6, 41:47] = LENS
                g[top + 1:top + 6, 51:57] = LENS
                g[top + 2, 48:50] = FRAME
                # The generated source redraws the rest of the face.
                g[28:top, 36:60] = (222, 166, 132, 255)
                g[top + 7:top + 8, 41:47] = (177, 117, 92, 255)
            else:
                top = neck - 14
                g[top:top + 2, 31:39] = (168, 104, 62, 255)
            mask = np.any(g != b, axis=-1)
            if row < 2:
                mask[28:neck - 15, 36:60] = False
                mask[neck - 8, 41:47] = False
            set_cell(base, row, col, b)
            set_cell(generated, row, col, g)
            glasses[row * 144:(row + 1) * 144, col * 96:(col + 1) * 96] = mask
    return base, generated, glasses


def _neck(regions, row, col):
    from wardrobe.regions import get_cell_region
    return int(get_cell_region(regions, "male", row, col)["neckY"])


class StrictEyewearTest(unittest.TestCase):
    def setUp(self) -> None:
        self.regions = load_regions()
        self.base, self.generated, self.glasses = fixture()
        self.mask = build_frame_lens_mask(
            self.generated, self.base, "male", self.regions, PALETTE
        )
        layer = np.zeros_like(self.base)
        layer[self.glasses] = self.generated[self.glasses]
        self.layer = layer

    def check(self, layer: np.ndarray, **overrides):
        options = dict(
            slot="accessory",
            presentation="male",
            base_sheet=self.base,
            regions=self.regions,
            is_patch=True,
            eyewear=True,
            strict_eyewear=True,
            eyewear_mask=self.mask,
            eyewear_palette=PALETTE,
            eyewear_roi="eyes",
        )
        options.update(overrides)
        return validate_sheet(layer, **options)

    def changed(self, y: int, x: int, colour, row: int = 0) -> np.ndarray:
        layer = self.layer.copy()
        cell = get_cell(layer, row, 0).copy()
        cell[y, x] = colour
        set_cell(layer, row, 0, cell)
        return layer

    def test_glasses_only_layer_passes(self) -> None:
        report = self.check(self.layer)
        self.assertTrue(report.passed, report.errors)
        metrics = report.metrics["faceAndHair"]
        self.assertEqual(metrics["outsideMask"], 0)
        self.assertEqual(metrics["skinPixels"], 0)
        self.assertEqual(metrics["eyePixels"], 0)
        np.testing.assert_array_equal(self.mask, self.glasses)

    def test_single_pixel_outside_frame_lens_mask_fails(self) -> None:
        neck = _neck(self.regions, 0, 0)
        for y, x, row in ((neck - 10, 48, 0), (60, 48, 0), (60, 48, 2)):
            with self.subTest(y=y, x=x, row=row):
                report = self.check(self.changed(y, x, FRAME, row))
                self.assertFalse(report.passed)
                self.assertEqual(report.metrics["faceAndHair"]["outsideMask"], 1)

    def test_single_skin_pixel_inside_mask_fails(self) -> None:
        neck = _neck(self.regions, 0, 0)
        for colour in (SKIN, (177, 117, 92, 255)):
            with self.subTest(colour=colour):
                report = self.check(self.changed(neck - 13, 43, colour))
                self.assertFalse(report.passed)
                self.assertEqual(report.metrics["faceAndHair"]["skinPixels"], 1)

    def test_single_eye_pixel_inside_mask_fails(self) -> None:
        neck = _neck(self.regions, 0, 0)
        for colour in (EYE, SCLERA):
            with self.subTest(colour=colour):
                report = self.check(self.changed(neck - 13, 43, colour))
                self.assertFalse(report.passed)
                self.assertEqual(report.metrics["faceAndHair"]["eyePixels"], 1)

    def test_partially_transparent_forbidden_pixel_fails(self) -> None:
        neck = _neck(self.regions, 0, 0)
        report = self.check(self.changed(neck - 13, 43, (*SKIN[:3], 20)))
        self.assertFalse(report.passed)

    def test_missing_mask_fails(self) -> None:
        self.assertFalse(self.check(self.layer, eyewear_mask=None).passed)

    def test_isolation_removes_face_drift(self) -> None:
        layer = isolate_eyewear_layer(self.generated, self.mask)
        np.testing.assert_array_equal(layer[..., 3] > 0, self.glasses)
        self.assertTrue(self.check(layer).passed)

    def test_restricted_to_eyewear_with_eyes_roi(self) -> None:
        for overrides in (
            {"eyewear_roi": "full"},
            {"eyewear_roi": "head"},
            {"eyewear": False},
            {"slot": "top"},
        ):
            with self.subTest(overrides=overrides):
                with self.assertRaises(ValueError):
                    self.check(self.layer, **overrides)

        with self.assertRaises(ValueError):
            run_pipeline(
                input_path=Path("missing.png"),
                presentation="male",
                slot="accessory",
                item_id="test-glasses",
                accessory_roi="head",
                accessory_extraction="eyewear",
                palette_hint=PALETTE,
                strict_eyewear=True,
            )
        with self.assertRaises(ValueError):
            run_pipeline(
                input_path=Path("missing.png"),
                presentation="male",
                slot="accessory",
                item_id="test-glasses",
                accessory_roi="eyes",
                accessory_extraction="eyewear",
                strict_eyewear=True,
            )

    def test_cli_is_opt_in_and_default_limits_are_unchanged(self) -> None:
        args = ["--input", "in.png", "--presentation", "male", "--slot", "accessory",
                "--item-id", "test-glasses", "--roi", "eyes", "--extraction", "eyewear"]
        self.assertFalse(build_parser().parse_args(args).strict_eyewear)
        self.assertTrue(build_parser().parse_args(args + ["--strict-eyewear"]).strict_eyewear)
        self.assertEqual(validate.EYEWEAR_MAX_CHANGED_RATIO, 0.08)
        self.assertEqual(validate.EYEWEAR_MAX_MAE, 6.0)

        # The default check still measures face changes across the whole face.
        layer = self.layer.copy()
        for row in range(2):
            for col in range(COLS):
                cell = get_cell(layer, row, col).copy()
                neck = _neck(self.regions, row, col)
                cell[28:neck - 3, 34:62] = LENS
                set_cell(layer, row, col, cell)
        report = validate_sheet(
            layer, slot="accessory", presentation="male", base_sheet=self.base,
            regions=self.regions, is_patch=True, eyewear=True,
        )
        self.assertEqual(report.metrics["faceAndHair"]["mode"], "eyewear")
        self.assertFalse(report.passed)

    def test_pipeline_composites_glasses_over_untouched_base(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            base_path = root / "base.png"
            input_path = root / "input.png"
            Image.fromarray(self.base).save(base_path)
            source = np.zeros_like(self.generated)
            source[:] = (255, 0, 255, 255)
            visible = self.generated[..., 3] > 0
            source[visible] = self.generated[visible]
            Image.fromarray(source).save(input_path)

            common = dict(
                input_path=input_path,
                presentation="male",
                slot="accessory",
                item_id="test-glasses",
                palette_hint=PALETTE,
                accessory_roi="eyes",
                accessory_extraction="eyewear",
                base_sheet_path=base_path,
                output_path=root / "out.png",
                scale_mode="grid",
                separate_donor=False,
                dry_run=True,
            )
            default = run_pipeline(**common)
            strict = run_pipeline(**common, strict_eyewear=True)
            self.assertFalse(default.passed)
            self.assertTrue(strict.passed, strict.full_validation.errors + strict.output_validation.errors)

            layer = np.asarray(strict.extracted)
            composite = np.asarray(strict.recomposited)
            outside = layer[..., 3] == 0
            np.testing.assert_array_equal(composite[outside], self.base[outside])
            np.testing.assert_array_equal(layer[..., 3] > 0, self.glasses)


HIGHLIGHT = (246, 177, 122, 255)
OUTLINE = (82, 44, 53, 255)


class EyewearGapFillTest(unittest.TestCase):
    """Lens interiors, rim gaps and outline tails in strict eyewear mode."""

    def setUp(self) -> None:
        self.regions = load_regions()
        self.base, self.generated, self.glasses = fixture()
        self.mask = build_frame_lens_mask(self.generated, self.base, "male", self.regions, PALETTE)
        layer = np.zeros_like(self.base)
        layer[self.glasses] = self.generated[self.glasses]
        self.layer = layer
        self.neck = _neck(self.regions, 0, 0)

    def fill(self, layer: np.ndarray, source: np.ndarray, mask: np.ndarray | None = None):
        return fill_eyewear_gaps(
            layer,
            source,
            self.mask if mask is None else mask,
            "male",
            self.regions,
            PALETTE,
            self.base,
        )

    def edit(self, sheet: np.ndarray, y: int, x: int, colour, row: int = 0, col: int = 0) -> np.ndarray:
        sheet = sheet.copy()
        cell = get_cell(sheet, row, col).copy()
        cell[y, x] = colour
        set_cell(sheet, row, col, cell)
        return sheet

    def check(self, layer: np.ndarray, source: np.ndarray | None, mask: np.ndarray | None = None):
        return validate_sheet(
            layer,
            slot="accessory",
            presentation="male",
            base_sheet=self.base,
            regions=self.regions,
            is_patch=True,
            eyewear=True,
            strict_eyewear=True,
            eyewear_mask=self.mask if mask is None else mask,
            eyewear_palette=PALETTE,
            eyewear_roi="eyes",
            eyewear_source=source,
        )

    def test_enclosed_lens_highlight_is_restored_from_source(self) -> None:
        y, x = self.neck - 13, 43
        source = self.edit(self.generated, y, x, HIGHLIGHT)
        holed = self.edit(self.layer, y, x, (0, 0, 0, 0))
        filled, restored = self.fill(holed, source)
        np.testing.assert_array_equal(filled, self.edit(self.layer, y, x, HIGHLIGHT))
        self.assertEqual(int(np.count_nonzero(restored)), 1)
        self.assertTrue(self.check(filled, source, self.mask | restored).passed)

    def test_highlight_needs_source_and_enclosure_to_pass_validation(self) -> None:
        y, x = self.neck - 13, 43
        source = self.edit(self.generated, y, x, HIGHLIGHT)
        layer = self.edit(self.layer, y, x, HIGHLIGHT)
        self.assertTrue(self.check(layer, source).passed)
        # Without the registered source the highlight is still a skin-coloured pixel.
        self.assertFalse(self.check(layer, None).passed)
        # A different skin colour at the same interior position is rejected.
        self.assertFalse(self.check(self.edit(self.layer, y, x, SKIN), source).passed)
        # The same highlight on the bridge opens to the outside and is rejected.
        bridge = self.neck - 13
        source_bridge = self.edit(self.generated, bridge, 48, HIGHLIGHT)
        self.assertFalse(self.check(self.edit(self.layer, bridge, 48, HIGHLIGHT), source_bridge).passed)

    def test_one_pixel_rim_gap_is_restored_from_source(self) -> None:
        y, x = self.neck - 15, 43
        gapped = self.edit(self.layer, y, x, (0, 0, 0, 0))
        filled, restored = self.fill(gapped, self.generated)
        np.testing.assert_array_equal(filled, self.layer)
        self.assertEqual(int(np.count_nonzero(restored)), 1)

    def test_rim_gap_with_skin_source_is_not_filled(self) -> None:
        y, x = self.neck - 15, 43
        gapped = self.edit(self.layer, y, x, (0, 0, 0, 0))
        filled, restored = self.fill(gapped, self.edit(self.generated, y, x, SKIN))
        np.testing.assert_array_equal(filled, gapped)
        self.assertFalse(restored.any())

    def test_gap_outside_frame_mask_is_not_filled(self) -> None:
        y, x = self.neck - 15, 43
        gapped = self.edit(self.layer, y, x, (0, 0, 0, 0))
        mask = self.mask.copy()
        mask[y, x] = False
        filled, restored = self.fill(gapped, self.generated, mask)
        np.testing.assert_array_equal(filled, gapped)
        self.assertFalse(restored.any())

    def test_transparent_pixel_beside_glasses_is_not_filled(self) -> None:
        # Below the bottom rim the pixel has glasses only above it.
        y, x = self.neck - 8, 43
        filled, restored = self.fill(self.layer, self.edit(self.generated, y, x, FRAME))
        np.testing.assert_array_equal(filled, self.layer)
        self.assertFalse(restored.any())

    def test_outline_tail_below_front_frame_is_removed(self) -> None:
        bottom = self.neck - 9
        layer = self.layer.copy()
        base = self.base.copy()
        edges = {}
        for row in range(2):
            for col in range(COLS):
                b = get_cell(base, row, col).copy()
                cell = get_cell(layer, row, col).copy()
                edge = int(np.where(cell[bottom, :, 3] > 0)[0].max())
                edges[row, col] = edge
                # Make the frame's outer column the silhouette edge of the head.
                b[:, edge + 1:] = 0
                cell[bottom, edge] = OUTLINE
                cell[bottom + 1, edge] = OUTLINE
                cell[bottom + 2, edge] = OUTLINE
                set_cell(base, row, col, b)
                set_cell(layer, row, col, cell)
        cleaned, dropped = drop_outline_tails(layer, base, "male", self.regions, PALETTE)
        self.assertEqual(int(np.count_nonzero(dropped)), 12)
        for (row, col), edge in edges.items():
            cell = get_cell(cleaned, row, col)
            self.assertGreater(int(cell[bottom, edge, 3]), 0, "the dark bottom rim stays")
            self.assertEqual(int(cell[bottom + 1, edge, 3]), 0)
            self.assertEqual(int(cell[bottom + 2, edge, 3]), 0)

    def test_outline_cleanup_keeps_back_view_temples(self) -> None:
        cleaned, dropped = drop_outline_tails(self.layer, self.base, "male", self.regions, PALETTE)
        np.testing.assert_array_equal(cleaned, self.layer)
        self.assertFalse(dropped.any())


if __name__ == "__main__":
    unittest.main()
