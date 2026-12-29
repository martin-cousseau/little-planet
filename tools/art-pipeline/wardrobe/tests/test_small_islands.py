"""Synthetic tests for opt-in per-item small-island cleanup."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from PIL import Image

ART_PIPELINE_DIR = Path(__file__).resolve().parents[2]
if str(ART_PIPELINE_DIR) not in sys.path:
    sys.path.insert(0, str(ART_PIPELINE_DIR))

from wardrobe.constants import (
    CELL_H,
    CELL_W,
    COLS,
    ROWS,
    SHEET_H,
    SHEET_W,
    get_cell,
    set_cell,
)
from wardrobe.process_garment import build_parser, run_pipeline
from wardrobe.regions import drop_small_islands_cell, drop_small_islands_sheet
from wardrobe.tests.test_pipeline import (
    composite_on_magenta,
    make_synthetic_regions,
    make_synthetic_sheet,
)

WINE = (125, 51, 67, 255)
OUTLINE = (43, 29, 32, 255)
SPECK = (164, 103, 85, 255)
TROUSER_SPECK = (142, 92, 66, 255)


def _blank_cell() -> np.ndarray:
    return np.zeros((CELL_H, CELL_W, 4), dtype=np.uint8)


class TestSmallIslandCleanup(unittest.TestCase):
    def test_drops_detached_fragments_and_close_neck_speck_without_eating_bow_or_band(self) -> None:
        # Front cell: ~100 px bow tie + distant 10-25 px detached trouser/shoe fragments
        front = _blank_cell()
        front[54:62, 42:55] = WINE  # 8x13 = 104 px bow
        front[92:97, 44:49] = TROUSER_SPECK  # 25 px distant fragment
        front[122:126, 35:38] = TROUSER_SPECK  # 12 px distant fragment
        front[101:103, 60:63] = TROUSER_SPECK  # 6 px distant fragment

        cleaned_front = drop_small_islands_cell(front, 32)
        np.testing.assert_array_equal(cleaned_front[54:62, 42:55], front[54:62, 42:55])
        self.assertEqual(int(np.count_nonzero(cleaned_front[..., 3])), 104)

        # Back cell: ~68 px narrow neck band + distant fragments + 6 px skin speck 5 px above band
        back = _blank_cell()
        back[53:57, 41:58] = WINE  # 4x17 = 68 px back band
        back[46:48, 47:50] = SPECK  # 6 px skin speck 5 px above band
        back[124:128, 52:56] = TROUSER_SPECK  # 16 px distant fragment

        cleaned_back = drop_small_islands_cell(back, 32)
        np.testing.assert_array_equal(cleaned_back[53:57, 41:58], back[53:57, 41:58])
        self.assertEqual(int(np.count_nonzero(cleaned_back[46:48, 47:50, 3])), 0)
        self.assertEqual(int(np.count_nonzero(cleaned_back[..., 3])), 68)

    def test_preserves_multiple_large_components_and_diagonally_connected_pixels(self) -> None:
        cell = _blank_cell()
        # Two separate legitimate components >= 32 px
        cell[50:56, 36:42] = WINE  # 36 px
        cell[50:56, 54:60] = WINE  # 36 px
        # One diagonal outline pixel touching the first component (8-connected)
        cell[49, 35] = OUTLINE
        # One detached 18 px island
        cell[100:103, 45:51] = TROUSER_SPECK

        cleaned = drop_small_islands_cell(cell, 32)
        self.assertEqual(tuple(int(v) for v in cleaned[49, 35]), OUTLINE)
        self.assertEqual(int(np.count_nonzero(cleaned[50:56, 36:42, 3])), 36)
        self.assertEqual(int(np.count_nonzero(cleaned[50:56, 54:60, 3])), 36)
        self.assertEqual(int(np.count_nonzero(cleaned[100:103, 45:51, 3])), 0)

    def test_zero_threshold_is_noop_and_negative_raises(self) -> None:
        sheet = np.zeros((SHEET_H, SHEET_W, 4), dtype=np.uint8)
        cell = _blank_cell()
        cell[55:57, 45:48] = SPECK  # 6 px
        set_cell(sheet, 2, 2, cell)

        unchanged = np.asarray(drop_small_islands_sheet(sheet, 0), dtype=np.uint8)
        np.testing.assert_array_equal(unchanged, sheet)

        with self.assertRaises(ValueError):
            drop_small_islands_cell(cell, -1)
        with self.assertRaises(ValueError):
            drop_small_islands_sheet(sheet, -5)

    def test_pipeline_min_island_pixels_is_opt_in_and_cleans_accessory_sheet(self) -> None:
        base = make_synthetic_sheet()
        regions = make_synthetic_regions(base, presentation="male")
        base_arr = np.asarray(base, dtype=np.uint8)
        with_bowtie = base_arr.copy()

        for r in range(ROWS):
            for c in range(COLS):
                cell = get_cell(with_bowtie, r, c)
                if r < 2:
                    # Front bow tie (~96 px)
                    cell[54:62, 42:54] = WINE
                else:
                    # Back collar band (~64 px)
                    cell[53:57, 40:56] = WINE
                # Detached stray 12 px speck on trousers (far from collar, high color contrast)
                cell[112:115, 38:42] = (30, 195, 175, 255)

        raw = composite_on_magenta(Image.fromarray(with_bowtie, mode="RGBA"), scale=4)

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            base_path = tmp_dir / "male_nb3_4x3.png"
            raw_path = tmp_dir / "bowtie_raw.png"
            reg_path = tmp_dir / "regions.json"
            base.save(base_path)
            raw.save(raw_path)
            reg_path.write_text(json.dumps(regions), encoding="utf-8")

            # Default (min_island_pixels=0): unchanged behavior, detached speck remains
            default_res = run_pipeline(
                input_path=raw_path,
                presentation="male",
                slot="accessory",
                item_id="silk-evening-bowtie",
                group="formal",
                accessory_roi="torso",
                base_sheet_path=base_path,
                regions_path=reg_path,
                separate_donor=False,
                dry_run=True,
            )
            self.assertTrue(default_res.passed, default_res.full_validation.errors + default_res.output_validation.errors)
            default_arr = np.asarray(default_res.extracted, dtype=np.uint8)

            # Opt-in (min_island_pixels=32): detached specks dropped, bow and back band intact
            cleaned_res = run_pipeline(
                input_path=raw_path,
                presentation="male",
                slot="accessory",
                item_id="silk-evening-bowtie",
                group="formal",
                accessory_roi="torso",
                min_island_pixels=32,
                base_sheet_path=base_path,
                regions_path=reg_path,
                separate_donor=False,
                dry_run=True,
            )
            self.assertTrue(cleaned_res.passed, cleaned_res.full_validation.errors + cleaned_res.output_validation.errors)
            cleaned_arr = np.asarray(cleaned_res.extracted, dtype=np.uint8)

            for r in range(ROWS):
                for c in range(COLS):
                    d_cell = get_cell(default_arr, r, c)
                    c_cell = get_cell(cleaned_arr, r, c)
                    # Default kept the 12 px speck
                    self.assertGreater(int(np.count_nonzero(d_cell[110:118, 36:44, 3])), 0)
                    # Cleaned dropped the speck
                    self.assertEqual(int(np.count_nonzero(c_cell[110:118, 36:44, 3])), 0)
                    # Bow (front) and band (back) preserved identically
                    np.testing.assert_array_equal(c_cell[52:64, 38:58], d_cell[52:64, 38:58])
                    self.assertGreater(int(np.count_nonzero(c_cell[52:64, 38:58, 3])), 50)

            with self.assertRaises(ValueError):
                run_pipeline(
                    input_path=raw_path,
                    presentation="male",
                    slot="accessory",
                    item_id="silk-evening-bowtie",
                    min_island_pixels=-1,
                    base_sheet_path=base_path,
                    regions_path=reg_path,
                    dry_run=True,
                )

    def test_cli_accepts_min_island_pixels_and_defaults_to_zero(self) -> None:
        parser = build_parser()
        default_args = parser.parse_args([
            "--input", "in.png",
            "--presentation", "male",
            "--slot", "accessory",
            "--item-id", "silk-evening-bowtie",
        ])
        self.assertEqual(default_args.min_island_pixels, 0)

        opt_in_args = parser.parse_args([
            "--input", "in.png",
            "--presentation", "male",
            "--slot", "accessory",
            "--item-id", "silk-evening-bowtie",
            "--min-island-pixels", "32",
        ])
        self.assertEqual(opt_in_args.min_island_pixels, 32)


if __name__ == "__main__":
    unittest.main()
