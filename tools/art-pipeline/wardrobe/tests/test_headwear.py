"""Synthetic tests for opt-in headwear extraction and face-only validation."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

ART_PIPELINE_DIR = Path(__file__).resolve().parents[2]
if str(ART_PIPELINE_DIR) not in sys.path:
    sys.path.insert(0, str(ART_PIPELINE_DIR))

from wardrobe.constants import CELL_H, CELL_W, COLS, ROWS, SHEET_H, SHEET_W, get_cell, set_cell
from wardrobe.process_garment import build_parser
from wardrobe.regions import extract_region_sheet
from wardrobe.validate import validate_sheet

SKIN = (236, 188, 150, 255)
HAIR = (112, 68, 44, 255)
EYE = (36, 28, 26, 255)
BAND = (232, 222, 204, 255)
STRIPE = (196, 92, 84, 255)
SHIRT = (92, 132, 176, 255)
TROUSER = (150, 104, 62, 255)


def blank() -> np.ndarray:
    return np.zeros((CELL_H, CELL_W, 4), dtype=np.uint8)


def base_cell(row: int) -> np.ndarray:
    cell = blank()
    cell[8:46, 30:66] = HAIR
    cell[10:24, 66:70] = HAIR
    if row < 2:
        cell[28:50, 38:58] = SKIN
        cell[36:39, 42:45] = EYE
        cell[36:39, 51:54] = EYE
        cell[33:35, 42:46] = EYE
        cell[33:35, 50:54] = EYE
        cell[45:47, 46:51] = EYE
    cell[50:90, 34:62] = SHIRT
    cell[90:136, 36:60] = TROUSER
    cell[136:138, 38:58] = SKIN
    return cell


def add_band(cell: np.ndarray) -> None:
    cell[14:33, 30:66] = BAND
    cell[20:22, 30:66] = STRIPE


def add_redrawn_hair(cell: np.ndarray) -> None:
    # A detached strand redrawn just outside the hair, close to the hair colour.
    cell[12:22, 70:72] = HAIR


def sheets() -> tuple[np.ndarray, np.ndarray]:
    base = np.zeros((SHEET_H, SHEET_W, 4), dtype=np.uint8)
    generated = np.zeros_like(base)
    for row in range(ROWS):
        for col in range(COLS):
            cell = base_cell(row)
            set_cell(base, row, col, cell)
            drawn = cell.copy()
            add_band(drawn)
            add_redrawn_hair(drawn)
            set_cell(generated, row, col, drawn)
    return base, generated


class HeadwearExtractionTest(unittest.TestCase):
    def test_headwear_drops_redrawn_hair_and_keeps_the_band(self) -> None:
        base, generated = sheets()
        default = np.asarray(
            extract_region_sheet(
                Image.fromarray(generated),
                "male",
                "accessory",
                base_sheet=Image.fromarray(base),
                accessory_roi="head",
            )
        )
        headwear = np.asarray(
            extract_region_sheet(
                Image.fromarray(generated),
                "male",
                "accessory",
                base_sheet=Image.fromarray(base),
                accessory_roi="head",
                accessory_extraction="headwear",
            )
        )
        default_cell = get_cell(default, 0, 0)
        headwear_cell = get_cell(headwear, 0, 0)
        self.assertGreater(int(np.count_nonzero(default_cell[12:22, 70:72, 3])), 0)
        self.assertEqual(int(np.count_nonzero(headwear_cell[12:22, 70:72, 3])), 0)
        self.assertGreater(int(np.count_nonzero(headwear_cell[16:32, 36:60, 3])), 80)
        np.testing.assert_array_equal(headwear_cell[20:22, 36:60], get_cell(generated, 0, 0)[20:22, 36:60])

    def test_cli_accepts_headwear_extraction(self) -> None:
        args = build_parser().parse_args([
            "--input", "in.png",
            "--presentation", "male",
            "--slot", "accessory",
            "--item-id", "pushed-up-retro-visor",
            "--roi", "head",
            "--extraction", "headwear",
        ])
        self.assertEqual(args.extraction, "headwear")


class HeadwearValidationTest(unittest.TestCase):
    def test_covered_hair_passes_headwear_check_and_fails_default_check(self) -> None:
        base, generated = sheets()
        patch = np.asarray(
            extract_region_sheet(
                Image.fromarray(generated),
                "male",
                "accessory",
                base_sheet=Image.fromarray(base),
                accessory_roi="head",
                accessory_extraction="headwear",
            )
        )
        default = validate_sheet(
            patch,
            slot="accessory",
            presentation="male",
            base_sheet=Image.fromarray(base),
            is_patch=True,
        )
        headwear = validate_sheet(
            patch,
            slot="accessory",
            presentation="male",
            base_sheet=Image.fromarray(base),
            is_patch=True,
            headwear=True,
        )
        self.assertFalse(default.passed)
        self.assertTrue(any("head/hair altered" in error for error in default.errors))
        self.assertTrue(headwear.passed, headwear.errors)
        self.assertEqual(headwear.metrics["faceAndHair"]["mode"], "headwear")

    def test_changed_eyes_fail_headwear_check(self) -> None:
        base, generated = sheets()
        patch = np.asarray(
            extract_region_sheet(
                Image.fromarray(generated),
                "male",
                "accessory",
                base_sheet=Image.fromarray(base),
                accessory_roi="head",
                accessory_extraction="headwear",
            )
        )
        damaged = patch.copy()
        for row in range(2):
            for col in range(COLS):
                cell = get_cell(damaged, row, col)
                cell[36:40, 41:55] = BAND
                set_cell(damaged, row, col, cell)
        report = validate_sheet(
            damaged,
            slot="accessory",
            presentation="male",
            base_sheet=Image.fromarray(base),
            is_patch=True,
            headwear=True,
        )
        self.assertFalse(report.passed)
        self.assertTrue(any("headwear tolerance" in error for error in report.errors))

    def test_back_views_may_change_hair(self) -> None:
        base, generated = sheets()
        patch = np.asarray(
            extract_region_sheet(
                Image.fromarray(generated),
                "female",
                "accessory",
                base_sheet=Image.fromarray(base),
                accessory_roi="head",
                accessory_extraction="headwear",
            )
        )
        report = validate_sheet(
            patch,
            slot="accessory",
            presentation="female",
            base_sheet=Image.fromarray(base),
            is_patch=True,
            headwear=True,
        )
        self.assertTrue(report.passed, report.errors)
        checked = {(cell["row"], cell["col"]) for cell in report.metrics["faceAndHair"]["cells"]}
        self.assertTrue(checked)
        self.assertTrue(all(row < 2 for row, _col in checked))


if __name__ == "__main__":
    unittest.main()
