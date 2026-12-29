"""Synthetic tests for held-accessory fragment cleanup."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np

ART_PIPELINE_DIR = Path(__file__).resolve().parents[2]
if str(ART_PIPELINE_DIR) not in sys.path:
    sys.path.insert(0, str(ART_PIPELINE_DIR))

from wardrobe.constants import CELL_H, CELL_W, COLS, ROWS, SHEET_H, SHEET_W, get_cell, set_cell
from wardrobe.process_garment import build_parser
from wardrobe.regions import clean_held_accessory_cell, extract_region_sheet

SKIN = (236, 188, 150, 255)
HAIR = (112, 68, 44, 255)
HAIR_REDRAW = (124, 76, 48, 255)
SHIRT = (92, 132, 176, 255)
TROUSER = (150, 104, 62, 255)
CUP = (234, 224, 208, 255)
BAG = (70, 40, 90, 255)
STRAP = (96, 140, 128, 255)
OUTLINE = (40, 28, 24, 255)


def blank() -> np.ndarray:
    return np.zeros((CELL_H, CELL_W, 4), dtype=np.uint8)


def base_cell() -> np.ndarray:
    cell = blank()
    cell[8:40, 36:60] = HAIR
    cell[30:48, 40:56] = SKIN
    cell[48:90, 34:62] = SHIRT
    cell[60:100, 28:34] = SKIN
    cell[60:100, 62:68] = SKIN
    cell[90:136, 36:60] = TROUSER
    return cell


def add_cup_and_hand(patch: np.ndarray) -> None:
    patch[92:104, 64:76] = CUP
    patch[92, 64:76] = OUTLINE
    patch[103, 64:76] = OUTLINE
    patch[96:102, 60:65] = SKIN


def add_redrawn_hair(patch: np.ndarray) -> None:
    # A hair strand redrawn one pixel to the side: close to the base hair colour,
    # so a neighbourhood comparison explains it, but far enough from the same
    # pixel that the plain diff keeps it.
    patch[14:30, 58:61] = HAIR_REDRAW


class HeldAccessoryCleanupTest(unittest.TestCase):
    def test_drops_redrawn_hair_fragment_and_keeps_hand_with_cup(self) -> None:
        base = base_cell()
        patch = blank()
        add_cup_and_hand(patch)
        add_redrawn_hair(patch)
        patch[120:126, 36:40] = TROUSER  # redrawn trouser fleck, identical colour

        cleaned = clean_held_accessory_cell(patch, base)

        self.assertTrue(np.all(cleaned[14:30, 58:61, 3] == 0))
        self.assertTrue(np.all(cleaned[120:126, 36:40, 3] == 0))
        self.assertTrue(np.all(cleaned[93:103, 65:75, 3] == 255))
        self.assertTrue(np.all(cleaned[96:102, 60:65, 3] == 255))
        np.testing.assert_array_equal(cleaned[93:103, 65:75], patch[93:103, 65:75])

    def test_keeps_back_cell_bag_piece_by_unexplained_count(self) -> None:
        base = base_cell()
        patch = blank()
        # Bag seen from behind: mostly the trouser colour, so most pixels are
        # explained, but a leather outline and clasp leave >= 20 unexplained pixels
        # while the unexplained share stays below one half.
        patch[96:116, 40:58] = TROUSER
        patch[96, 40:58] = BAG
        patch[115, 40:58] = BAG
        bag = patch[..., 3] > 0
        self.assertGreaterEqual(int(bag.sum()), 40)

        cleaned = clean_held_accessory_cell(patch, base)
        kept = cleaned[..., 3] > 0
        self.assertEqual(int(kept.sum()), int(bag.sum()))

        # The same piece is rejected when only a share rule is used and the
        # unexplained share is low, which is why the count rule exists.
        share_only = clean_held_accessory_cell(patch, base, min_unexplained_pixels=10_000)
        self.assertEqual(int(np.count_nonzero(share_only[..., 3])), 0)

    def test_keeps_small_piece_that_is_mostly_new(self) -> None:
        base = base_cell()
        patch = blank()
        patch[70:74, 66:70] = STRAP  # 16 px, all unexplained
        cleaned = clean_held_accessory_cell(patch, base)
        self.assertEqual(int(np.count_nonzero(cleaned[..., 3])), 16)

    def test_held_mode_is_opt_in_for_sheet_extraction(self) -> None:
        base = np.zeros((SHEET_H, SHEET_W, 4), dtype=np.uint8)
        generated = np.zeros_like(base)
        for row in range(ROWS):
            for col in range(COLS):
                cell = base_cell()
                set_cell(base, row, col, cell)
                drawn = cell.copy()
                add_cup_and_hand(drawn)
                add_redrawn_hair(drawn)
                set_cell(generated, row, col, drawn)
        from PIL import Image

        default = np.asarray(
            extract_region_sheet(Image.fromarray(generated), "male", "accessory", base_sheet=Image.fromarray(base))
        )
        held = np.asarray(
            extract_region_sheet(
                Image.fromarray(generated),
                "male",
                "accessory",
                base_sheet=Image.fromarray(base),
                accessory_extraction="held",
            )
        )
        default_cell = get_cell(default, 0, 0)
        held_cell = get_cell(held, 0, 0)
        self.assertGreater(int(np.count_nonzero(default_cell[14:30, 58:61, 3])), 0)
        self.assertEqual(int(np.count_nonzero(held_cell[14:30, 58:61, 3])), 0)
        self.assertGreater(int(np.count_nonzero(held_cell[93:103, 65:75, 3])), 0)

    def test_cli_accepts_held_extraction(self) -> None:
        parser = build_parser()
        args = parser.parse_args([
            "--input", "in.png",
            "--presentation", "male",
            "--slot", "accessory",
            "--item-id", "coffee-cup",
            "--extraction", "held",
        ])
        self.assertEqual(args.extraction, "held")


if __name__ == "__main__":
    unittest.main()
