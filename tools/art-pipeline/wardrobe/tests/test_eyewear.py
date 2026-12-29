"""Synthetic tests for opt-in eyewear extraction and eye-band face validation."""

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
from wardrobe.regions import (
    EYEWEAR_MATCH_DISTANCE,
    HELD_MATCH_DISTANCE,
    clean_held_accessory_cell,
    extract_region_sheet,
)
from wardrobe.validate import (
    EYEWEAR_BAND_BOTTOM_OFFSET,
    EYEWEAR_BAND_TOP_OFFSET,
    validate_sheet,
)

SKIN = (236, 188, 150, 255)
HAIR = (112, 68, 44, 255)
EYE = (36, 28, 26, 255)
FRAME = (150, 84, 42, 255)
LENS = (196, 220, 228, 255)
# Close to the hair, so the held default treats a temple arm as redrawn hair.
TEMPLE = (168, 104, 62, 255)
# In the base beside each temple arm, so the arm is close to a nearby base pixel.
TEMPLE_NEIGHBOUR = (150, 92, 56, 255)
SHIRT = (92, 132, 176, 255)
TROUSER = (150, 104, 62, 255)


def blank() -> np.ndarray:
    return np.zeros((CELL_H, CELL_W, 4), dtype=np.uint8)


def base_cell(row: int) -> np.ndarray:
    cell = blank()
    cell[8:46, 30:66] = HAIR
    cell[10:24, 66:70] = HAIR
    if row >= 2:
        cell[34:44, 30:32] = TEMPLE_NEIGHBOUR
        cell[34:44, 64:66] = TEMPLE_NEIGHBOUR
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


def add_glasses(cell: np.ndarray) -> None:
    cell[35:41, 40:47] = LENS
    cell[35:41, 50:57] = LENS
    cell[35, 40:57] = FRAME
    cell[40, 40:57] = FRAME
    cell[35:41, 40] = FRAME
    cell[35:41, 46] = FRAME
    cell[35:41, 50] = FRAME
    cell[35:41, 56] = FRAME
    cell[37, 47:50] = FRAME


def add_temple_arms(cell: np.ndarray) -> None:
    cell[34:44, 32:34] = TEMPLE
    cell[34:44, 62:64] = TEMPLE


def add_redrawn_hair(cell: np.ndarray) -> None:
    cell[42:46, 54:57] = (124, 76, 50, 255)


def sheets() -> tuple[np.ndarray, np.ndarray]:
    base = np.zeros((SHEET_H, SHEET_W, 4), dtype=np.uint8)
    generated = np.zeros_like(base)
    for row in range(ROWS):
        for col in range(COLS):
            cell = base_cell(row)
            set_cell(base, row, col, cell)
            drawn = cell.copy()
            if row < 2:
                add_glasses(drawn)
            else:
                add_temple_arms(drawn)
            add_redrawn_hair(drawn)
            set_cell(generated, row, col, drawn)
    return base, generated


def extract(base: np.ndarray, generated: np.ndarray, extraction: str) -> np.ndarray:
    return np.asarray(
        extract_region_sheet(
            Image.fromarray(generated),
            "male",
            "accessory",
            base_sheet=Image.fromarray(base),
            accessory_roi="eyes",
            accessory_extraction=extraction,
        )
    )


def recomposite(base: np.ndarray, patch: np.ndarray) -> np.ndarray:
    out = base.copy()
    mask = patch[..., 3] > 0
    out[mask] = patch[mask]
    return out


class EyewearExtractionTest(unittest.TestCase):
    def test_eyewear_match_distance_is_tighter_than_held_default(self) -> None:
        self.assertEqual(EYEWEAR_MATCH_DISTANCE, 18.0)
        self.assertEqual(HELD_MATCH_DISTANCE, 30.0)

    def test_eyewear_drops_redrawn_hair_and_keeps_temple_arms(self) -> None:
        base, generated = sheets()
        held = extract(base, generated, "held")
        eyewear = extract(base, generated, "eyewear")
        held_back = get_cell(held, 2, 0)
        eyewear_back = get_cell(eyewear, 2, 0)
        self.assertEqual(int(np.count_nonzero(held_back[34:44, 32:34, 3])), 0)
        self.assertGreater(int(np.count_nonzero(eyewear_back[34:44, 32:34, 3])), 12)
        self.assertGreater(int(np.count_nonzero(eyewear_back[34:44, 62:64, 3])), 12)
        self.assertEqual(int(np.count_nonzero(eyewear_back[42:46, 54:57, 3])), 0)
        front = get_cell(eyewear, 0, 0)
        self.assertGreater(int(np.count_nonzero(front[35:41, 40:57, 3])), 40)
        self.assertEqual(int(np.count_nonzero(front[42:46, 54:57, 3])), 0)

    def test_held_cleanup_default_still_drops_hair_coloured_temples(self) -> None:
        base, generated = sheets()
        patch = get_cell(extract(base, generated, "diff"), 2, 0)
        cleaned = clean_held_accessory_cell(patch, get_cell(base, 2, 0))
        self.assertEqual(int(np.count_nonzero(cleaned[..., 3])), 0)

    def test_cli_accepts_eyewear_extraction(self) -> None:
        args = build_parser().parse_args([
            "--input", "in.png",
            "--presentation", "male",
            "--slot", "accessory",
            "--item-id", "amber-pixel-specs",
            "--roi", "eyes",
            "--extraction", "eyewear",
        ])
        self.assertEqual(args.extraction, "eyewear")


class EyewearValidationTest(unittest.TestCase):
    def test_eye_band_is_derived_from_neck(self) -> None:
        self.assertEqual(EYEWEAR_BAND_TOP_OFFSET, 16)
        self.assertEqual(EYEWEAR_BAND_BOTTOM_OFFSET, 10)
        self.assertEqual(50 - EYEWEAR_BAND_TOP_OFFSET, 34)
        self.assertEqual(50 - EYEWEAR_BAND_BOTTOM_OFFSET, 40)

    def test_glasses_on_the_eyes_pass_eyewear_and_fail_headwear(self) -> None:
        base, generated = sheets()
        patch = extract(base, generated, "eyewear")
        composed = recomposite(base, patch)
        headwear = validate_sheet(
            composed,
            slot="accessory",
            presentation="male",
            base_sheet=Image.fromarray(base),
            is_patch=True,
            headwear=True,
        )
        eyewear = validate_sheet(
            composed,
            slot="accessory",
            presentation="male",
            base_sheet=Image.fromarray(base),
            is_patch=True,
            eyewear=True,
        )
        self.assertFalse(headwear.passed)
        self.assertTrue(eyewear.passed, eyewear.errors)
        self.assertEqual(eyewear.metrics["faceAndHair"]["mode"], "eyewear")
        bands = {tuple(cell["eyeBand"]) for cell in eyewear.metrics["faceAndHair"]["cells"]}
        self.assertTrue(bands)
        for top, bottom in bands:
            self.assertEqual(bottom - top, 6)

    def test_changed_mouth_fails_eyewear_check(self) -> None:
        base, generated = sheets()
        patch = extract(base, generated, "eyewear")
        composed = recomposite(base, patch)
        for row in range(2):
            for col in range(COLS):
                cell = get_cell(composed, row, col)
                cell[43:48, 40:56] = FRAME
                set_cell(composed, row, col, cell)
        report = validate_sheet(
            composed,
            slot="accessory",
            presentation="male",
            base_sheet=Image.fromarray(base),
            is_patch=True,
            eyewear=True,
        )
        self.assertFalse(report.passed)
        self.assertTrue(any("eyewear tolerance" in error for error in report.errors))

    def test_changed_cheek_below_the_eye_band_fails_eyewear_check(self) -> None:
        base, generated = sheets()
        patch = extract(base, generated, "eyewear")
        composed = recomposite(base, patch)
        for row in range(2):
            for col in range(COLS):
                cell = get_cell(composed, row, col)
                cell[42:44, 40:56] = FRAME
                set_cell(composed, row, col, cell)
        report = validate_sheet(
            composed,
            slot="accessory",
            presentation="male",
            base_sheet=Image.fromarray(base),
            is_patch=True,
            eyewear=True,
        )
        self.assertFalse(report.passed)
        self.assertTrue(any("eyewear tolerance" in error for error in report.errors))

    def test_changed_brows_above_the_eye_band_fail_eyewear_check(self) -> None:
        base, generated = sheets()
        patch = extract(base, generated, "eyewear")
        composed = recomposite(base, patch)
        for row in range(2):
            for col in range(COLS):
                cell = get_cell(composed, row, col)
                cell[32:34, 41:55] = FRAME
                set_cell(composed, row, col, cell)
        report = validate_sheet(
            composed,
            slot="accessory",
            presentation="male",
            base_sheet=Image.fromarray(base),
            is_patch=True,
            eyewear=True,
        )
        self.assertFalse(report.passed)
        self.assertTrue(any("eyewear tolerance" in error for error in report.errors))


if __name__ == "__main__":
    unittest.main()
