"""Synthetic tests for opt-in thin jewelry ROI, hysteresis extraction, and separation."""

from __future__ import annotations

import sys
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
from wardrobe.regions import (
    ACCESSORY_EXTRACTIONS,
    ACCESSORY_ROIS,
    EYEWEAR_MATCH_DISTANCE,
    accessory_roi_mask,
    extract_jewelry_cell,
    extract_region_sheet,
    get_cell_region,
    load_regions,
)
from wardrobe.separate import BodyCell, BodyReference, separate_accessory

SKIN = (236, 188, 150, 255)
HAIR = (112, 68, 44, 255)
CREAM_TOP = (224, 212, 192, 255)
CREAM_JITTER = (210, 196, 174, 255)
MUTED_PLACKET = (146, 112, 92, 255)
SKIRT = (84, 52, 42, 255)
OUTLINE = (43, 29, 32, 255)
MAGENTA_RIM = (78, 34, 62, 255)

PEARL = (252, 250, 246, 255)
PEARL_SOFT = (242, 236, 224, 255)  # Weak-delta pearl edge over cream top (~24 RGB delta)
GOLD = (240, 194, 48, 255)
BRONZE = (92, 58, 22, 255)


def _base_cell(row: int) -> np.ndarray:
    cell = np.zeros((CELL_H, CELL_W, 4), dtype=np.uint8)
    # Head + hair
    cell[10:48, 32:64] = HAIR
    if row < 2:
        cell[26:49, 38:58] = SKIN
        cell[38:44, 34:38] = SKIN  # visible ear
    else:
        cell[36:44, 38:44] = SKIN  # visible ear from behind
    # Neck + cream cardigan/blouse torso with a subtle center placket seam
    cell[48:53, 44:52] = SKIN
    cell[52:86, 30:66] = CREAM_TOP
    cell[66:78, 48] = (160, 126, 106, 255)
    cell[66:78, 49] = (166, 132, 112, 255)
    # Outer dark outline along sleeve/cardigan silhouette
    cell[52:86, 30] = OUTLINE
    cell[52:86, 65] = OUTLINE
    # Dark brown skirt + legs
    cell[86:114, 32:64] = SKIRT
    cell[114:138, 36:60] = SKIN
    return cell


def _add_jewelry_and_noise(cell: np.ndarray, row: int) -> None:
    if row < 2:
        # 4x4 pearl ear stud on visible ear
        cell[40:44, 34:38] = PEARL
        cell[39, 34:38] = BRONZE
        # Gold & pearl necklace chain (U-shape) with a weak-delta pearl link over cream
        cell[53:58, 43:45] = GOLD
        cell[53:58, 52:54] = GOLD
        cell[58:61, 44:46] = GOLD
        cell[58:61, 51:53] = GOLD
        cell[60:62, 46:51] = PEARL_SOFT  # weak-delta bridge over CREAM_TOP!
        cell[62:66, 47:51] = PEARL
        cell[66, 47:51] = BRONZE
        # Unwanted noise that must be rejected:
        # 1. Muted midtone vertical cardigan placket line (redrawn ~35 delta, ld2 ~24) touching below pendant
        cell[67:76, 49] = MUTED_PLACKET
        # 2. Disconnected cardigan redraw jitter
        cell[70:74, 35:39] = CREAM_JITTER
        # 3. 1px magenta-tinted outer silhouette rim artifact on sleeve edge
        cell[62:72, 65] = MAGENTA_RIM
        # 4. Hair crown redraw above ear band & skirt redraw below chest
        cell[16:22, 44:52] = (128, 80, 52, 255)
        cell[92:98, 44:52] = (110, 68, 54, 255)
    else:
        # Back view: 4x4 ear stud + small 8px gold nape chain
        cell[40:44, 39:43] = PEARL
        cell[52:54, 39:43] = GOLD
        # Unwanted noise: magenta-tinted rim & shifted hair edge
        cell[62:70, 30] = MAGENTA_RIM
        cell[18:24, 44:50] = (128, 80, 52, 255)


def _make_sheets() -> tuple[np.ndarray, np.ndarray]:
    base = np.zeros((SHEET_H, SHEET_W, 4), dtype=np.uint8)
    generated = np.zeros_like(base)
    for r in range(ROWS):
        for c in range(COLS):
            b = _base_cell(r)
            g = b.copy()
            _add_jewelry_and_noise(g, r)
            set_cell(base, r, c, b)
            set_cell(generated, r, c, g)
    return base, generated


class TestJewelryExtraction(unittest.TestCase):
    def test_jewelry_roi_covers_ears_and_upper_chest_and_excludes_crown_and_waist(self) -> None:
        self.assertIn("jewelry", ACCESSORY_ROIS)
        self.assertIn("jewelry", ACCESSORY_EXTRACTIONS)
        regions = load_regions()
        cell = get_cell_region(regions, "female", 0, 0)
        roi = accessory_roi_mask(cell, "jewelry")
        neck_y = int(cell["neckY"])
        waist_y = int(cell["waistY"])
        # Includes ear level, neck, and upper chest
        self.assertTrue(bool(roi[neck_y - 10, 48]))
        self.assertTrue(bool(roi[neck_y, 48]))
        self.assertTrue(bool(roi[neck_y + 15, 48]))
        # Excludes crown above ears and waist/skirt/legs
        self.assertFalse(bool(roi[neck_y - 20, 48]))
        self.assertFalse(bool(roi[waist_y - 4, 48]))
        self.assertFalse(bool(roi[110, 48]))

    def test_hysteresis_bridges_weak_chain_links_and_rejects_jitter_rims_and_plackets(self) -> None:
        base, generated = _make_sheets()
        regions = load_regions()
        roi_front = accessory_roi_mask(get_cell_region(regions, "female", 0, 0), "jewelry")
        extracted = extract_jewelry_cell(
            get_cell(generated, 0, 0), get_cell(base, 0, 0), roi_mask=roi_front
        )
        mask = extracted[..., 3] > 0

        # Pearl ear stud preserved
        self.assertGreaterEqual(int(np.count_nonzero(mask[40:44, 34:38])), 12)
        # Gold sides, weak-delta pearl bridge, and pendant preserved continuously
        self.assertTrue(bool(mask[54:58, 43:45].all()))
        self.assertTrue(bool(mask[54:58, 52:54].all()))
        self.assertGreaterEqual(int(np.count_nonzero(mask[60:62, 46:51])), 6)
        self.assertTrue(bool(mask[62:66, 47:51].all()))

        # All noise rejected: placket tail, cardigan jitter, magenta outer rim, crown & skirt
        self.assertEqual(int(np.count_nonzero(mask[68:76, 49])), 0)
        self.assertEqual(int(np.count_nonzero(mask[70:74, 35:39])), 0)
        self.assertEqual(int(np.count_nonzero(mask[62:72, 65])), 0)
        self.assertEqual(int(np.count_nonzero(mask[16:22, 44:52])), 0)
        self.assertEqual(int(np.count_nonzero(mask[92:98, 44:52])), 0)

    def test_preserves_small_back_view_nape_chain_and_stud_through_separation(self) -> None:
        base, generated = _make_sheets()
        regions = load_regions()
        extracted_sheet = np.asarray(
            extract_region_sheet(
                Image.fromarray(generated),
                "female",
                "accessory",
                regions=regions,
                base_sheet=Image.fromarray(base),
                accessory_roi="jewelry",
                accessory_extraction="jewelry",
            )
        )
        # Build synthetic BodyReference matching our base sheet to test thin separation directly
        cells = {}
        for r in range(ROWS):
            for c in range(COLS):
                b = get_cell(base, r, c)
                empty = np.zeros((CELL_H, CELL_W), dtype=bool)
                cells[(r, c)] = BodyCell(
                    region=get_cell_region(regions, "female", r, c),
                    base=b,
                    head=empty,
                    skin=empty,
                    hair=empty,
                    upper_garment=empty,
                    lower_garment=empty,
                    silhouette=b[..., 3] > 0,
                    neck=np.zeros_like(b),
                )
        body = BodyReference(
            "female",
            cells,
            np.array([SKIN[:3]], dtype=np.float32),
        )
        palette = np.array([PEARL[:3], GOLD[:3], BRONZE[:3]], dtype=np.float32)
        separated = separate_accessory(
            extracted_sheet,
            body,
            palette,
            on_head=True,
            preserve_thin=True,
            donor_distance=EYEWEAR_MATCH_DISTANCE,
            min_component_pixels=4,
        ).patch

        back = get_cell(separated, 2, 0)
        self.assertGreaterEqual(int(np.count_nonzero(back[40:44, 39:43, 3])), 12)
        self.assertGreaterEqual(int(np.count_nonzero(back[52:54, 39:43, 3])), 6)
        self.assertEqual(int(np.count_nonzero(back[62:70, 30, 3])), 0)

    def test_unchanged_sheet_produces_empty_jewelry_patch(self) -> None:
        base, _ = _make_sheets()
        regions = load_regions()
        out = np.asarray(
            extract_region_sheet(
                Image.fromarray(base),
                "female",
                "accessory",
                regions=regions,
                base_sheet=Image.fromarray(base),
                accessory_roi="jewelry",
                accessory_extraction="jewelry",
            )
        )
        self.assertEqual(int(np.count_nonzero(out[..., 3])), 0)

    def test_cli_accepts_jewelry_roi_and_extraction_and_rejects_non_accessory_slot(self) -> None:
        args = build_parser().parse_args([
            "--input", "in.png",
            "--presentation", "female",
            "--slot", "accessory",
            "--item-id", "pearl-studs-pendant",
            "--roi", "jewelry",
            "--extraction", "jewelry",
        ])
        self.assertEqual(args.roi, "jewelry")
        self.assertEqual(args.extraction, "jewelry")

        with self.assertRaises(ValueError):
            run_pipeline(
                input_path=Path("unused.png"),
                presentation="female",
                slot="top",
                item_id="sage-knit",
                accessory_extraction="jewelry",
                dry_run=True,
            )


if __name__ == "__main__":
    unittest.main()
