"""Synthetic tests for opt-in --clean-top hem, sliver, and hair-occlusion fixes."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np

ART_PIPELINE_DIR = Path(__file__).resolve().parents[2]
if str(ART_PIPELINE_DIR) not in sys.path:
    sys.path.insert(0, str(ART_PIPELINE_DIR))

from wardrobe.constants import CELL_H, CELL_W
from wardrobe.process_garment import build_parser, run_pipeline
from wardrobe.regions import (
    build_cell_region_mask,
    find_top_hem_extension,
    get_cell_region,
    load_regions,
)
from wardrobe.separate import (
    BodyCell,
    _fill_hair_gaps,
    _find_lower_garment_slivers,
    _find_middle_shift,
    _warp_counterpart,
)

NAVY = (61, 74, 99, 255)
NAVY_SHADE = (46, 56, 78, 255)
BLOUSE = (242, 230, 213, 255)
SKIRT = (82, 54, 46, 255)  # Dark brown skirt (luminance ~61 < 85.0!)
SKIN = (238, 190, 152, 255)
OUTLINE = (38, 24, 28, 255)


def _make_body_cell(
    region: dict,
    base: np.ndarray,
    *,
    silhouette: np.ndarray,
    lower_garment: np.ndarray | None = None,
) -> BodyCell:
    empty = np.zeros((CELL_H, CELL_W), dtype=bool)
    return BodyCell(
        region=region,
        base=base,
        head=empty,
        skin=empty,
        hair=empty,
        upper_garment=empty,
        lower_garment=empty if lower_garment is None else lower_garment,
        silhouette=silhouette,
        neck=np.zeros_like(base),
    )


class TestCleanTopHemAndSlivers(unittest.TestCase):
    def setUp(self) -> None:
        self.regions = load_regions()
        self.region = get_cell_region(self.regions, "female", 0, 0)

    def test_clean_hem_drops_dark_brown_skirt_and_skin_while_preserving_hem_and_seams(self) -> None:
        base = np.zeros((CELL_H, CELL_W, 4), dtype=np.uint8)
        cell = np.zeros((CELL_H, CELL_W, 4), dtype=np.uint8)
        waist_y = int(self.region["waistY"])
        start_y = waist_y + int(self.region["overlapPx"]) // 2

        # Base: cream top down to waist, dark brown skirt below y=81
        base[52:82, 30:62] = BLOUSE
        base[81:114, 30:62] = SKIRT

        # Generated blazer: left panel (x=31..44) extends 2 px below start_y with a
        # vertical interior dark seam at x=36 and dark hem outline at start_y+2;
        # center (x=45..52) has tucked blouse ending at y=78 with brown skirt below;
        # right panel (x=53..60) has a hand skin pixel directly below start_y at x=60.
        cell[52:start_y + 2, 31:45] = NAVY
        cell[52:start_y + 2, 36] = OUTLINE  # vertical interior blazer seam
        cell[start_y + 2, 31:45] = OUTLINE  # crisp hem outline
        cell[start_y + 3:114, 31:45] = SKIRT  # brown skirt below hem outline

        cell[52:79, 45:53] = BLOUSE
        cell[79:114, 45:53] = SKIRT  # brown skirt inside open center gap

        cell[52:start_y, 53:60] = NAVY
        cell[start_y, 53:60] = OUTLINE
        cell[start_y + 1:114, 53:60] = SKIRT
        cell[start_y - 1:start_y + 3, 60] = SKIN  # hand skin at edge of hipX

        mask = build_cell_region_mask(self.region, "top")

        # Default (clean_hem=False): dark brown skirt (lum ~61 < 85) is pulled in at start_y
        # in the center gap and below the right hem outline.
        default_ext = find_top_hem_extension(cell, base, self.region, mask, start_y)
        self.assertTrue(bool(default_ext[start_y, 48]))

        # Opt-in (clean_hem=True): keeps navy panel + vertical seam + 1px hem outline,
        # rejects brown skirt below hem & in open center gap, and rejects hand skin.
        clean_ext = find_top_hem_extension(
            cell,
            base,
            self.region,
            mask,
            start_y,
            clean_hem=True,
            presentation="female",
            row=0,
        )
        # Navy extension + vertical seam + dark hem outline kept
        self.assertTrue(bool(clean_ext[start_y:start_y + 3, 33:44].all()))
        self.assertTrue(bool(clean_ext[start_y:start_y + 3, 36].all()))
        # Brown skirt below hem outline rejected
        self.assertFalse(bool(clean_ext[start_y + 3, 31:45].any()))
        # Brown skirt in center gap rejected
        self.assertFalse(bool(clean_ext[start_y:, 45:53].any()))
        # Brown skirt below right panel outline rejected, while outline itself kept
        self.assertTrue(bool(clean_ext[start_y, 55]))
        self.assertFalse(bool(clean_ext[start_y + 1:, 53:60].any()))
        # Hand skin column rejected
        self.assertFalse(bool(clean_ext[start_y:, 60].any()))

    def test_clean_top_slivers_drops_clinging_skirt_tails_and_keeps_hand_outline(self) -> None:
        waist_y = int(self.region["waistY"])
        left_x = int(self.region["leftArmMaxX"])
        base = np.zeros((CELL_H, CELL_W, 4), dtype=np.uint8)
        lower_mask = np.zeros((CELL_H, CELL_W), dtype=bool)
        lower_mask[waist_y - 2:110, left_x - 2:64] = True
        base[lower_mask] = SKIRT

        cell = np.zeros((CELL_H, CELL_W, 4), dtype=np.uint8)
        # Sleeve + torso above waist
        cell[60:waist_y + 1, left_x - 3:60] = NAVY
        # Outer hand below cuff + crisp 1px dark hand outline + clinging brown skirt tail
        skin = np.zeros((CELL_H, CELL_W), dtype=bool)
        skin[waist_y + 1:waist_y + 6, left_x - 2:left_x + 1] = True
        cell[skin] = SKIN
        cell[waist_y + 6, left_x - 2:left_x + 1] = OUTLINE  # hand bottom outline (L < 0.22)
        cell[waist_y + 7:waist_y + 10, left_x] = SKIRT  # brown skirt tail below hand
        cell[waist_y + 3:waist_y + 6, left_x + 1] = SKIRT  # brown skirt touching right of hand
        # Brown skirt row below hem in center torso
        cell[waist_y + 1, 40:52] = SKIRT

        donor = _make_body_cell(
            self.region,
            base,
            silhouette=cell[..., 3] > 0,
            lower_garment=lower_mask,
        )

        # Default (clean_top=False) leaves brown skirt pixel adjacent to skin and below-hem center skirt
        default_slivers = _find_lower_garment_slivers(cell, donor, skin, clean_top=False)
        self.assertFalse(bool(default_slivers[waist_y + 4, left_x + 1]))
        self.assertFalse(bool(default_slivers[waist_y + 1, 45]))

        # Opt-in (clean_top=True) removes clinging skirt tail & below-hem skirt, keeps hand outline
        clean_slivers = _find_lower_garment_slivers(cell, donor, skin, clean_top=True)
        self.assertTrue(bool(clean_slivers[waist_y + 4, left_x + 1]))
        self.assertTrue(bool(clean_slivers[waist_y + 7:waist_y + 10, left_x].all()))
        self.assertTrue(bool(clean_slivers[waist_y + 1, 40:52].all()))
        self.assertFalse(bool(clean_slivers[waist_y + 6, left_x - 1]))
        self.assertFalse(bool(clean_slivers[skin].any()))


class TestCleanTopHairGapRestoration(unittest.TestCase):
    def setUp(self) -> None:
        self.regions = load_regions()
        self.region = get_cell_region(self.regions, "female", 3, 0)

    def test_warp_fallback_and_penalized_middle_shift_prevent_vertical_back_crack(self) -> None:
        # Build a back-right cell (row 3) where donor silhouette spans x=30..62 and
        # counterpart spans x=30..62 with a dark shading edge on the left. A naive
        # middle_shift=+6 tears a vertical crack at x=35..36 (torso left boundary).
        sil = np.zeros((CELL_H, CELL_W), dtype=bool)
        sil[50:90, 30:62] = True
        base = np.zeros((CELL_H, CELL_W, 4), dtype=np.uint8)
        base[sil] = NAVY

        donor = _make_body_cell(self.region, base, silhouette=sil)
        other = _make_body_cell(self.region, base, silhouette=sil)

        counterpart = np.zeros((CELL_H, CELL_W, 4), dtype=np.uint8)
        counterpart[50:90, 30:62] = NAVY
        counterpart[50:90, 30:36] = NAVY_SHADE

        # Visible female cell (hair hides x=30..48, y=50..74) with shading on right border
        hidden = np.zeros((CELL_H, CELL_W), dtype=bool)
        hidden[50:75, 30:49] = True
        vis = counterpart.copy()
        vis[hidden] = 0
        vis[50:75, 49:54] = NAVY_SHADE  # tempts naive shift=+6 without gap penalty

        # Naive warp with shift=+6 creates a transparent vertical crack inside silhouette (25 rows)
        cracked = _warp_counterpart(counterpart, donor, other, middle_shift=6, fallback_transparent=False)
        self.assertGreaterEqual(int(np.count_nonzero(hidden & sil & (cracked[..., 3] == 0))), 25)

        # With fallback_transparent=True, the crack is completely closed
        repaired = _warp_counterpart(counterpart, donor, other, middle_shift=6, fallback_transparent=True)
        self.assertEqual(int(np.count_nonzero(hidden & sil & (repaired[..., 3] == 0))), 0)

        # With penalize_gaps=True, _find_middle_shift refuses a shift that opens a big gap
        shift = _find_middle_shift(vis, counterpart, hidden, donor, other, penalize_gaps=True)
        warped_penalized = _warp_counterpart(counterpart, donor, other, shift, fallback_transparent=False)
        self.assertEqual(int(np.count_nonzero(hidden & sil & (warped_penalized[..., 3] == 0))), 0)

    def test_fill_hair_gaps_closes_interior_3px_gap_without_leaking_outside_silhouette(self) -> None:
        sil = np.zeros((CELL_H, CELL_W), dtype=bool)
        sil[50:86, 32:62] = True
        hidden = np.zeros((CELL_H, CELL_W), dtype=bool)
        hidden[50:74, 32:54] = True

        cell = np.zeros((CELL_H, CELL_W, 4), dtype=np.uint8)
        cell[sil] = NAVY
        # Punch a 3px-wide interior vertical crack inside hair & silhouette
        cell[55:70, 38:41] = 0
        skin = np.zeros((CELL_H, CELL_W), dtype=bool)
        donor = _make_body_cell(self.region, cell, silhouette=sil)

        filled = _fill_hair_gaps(cell, hidden, donor, skin)
        self.assertTrue(bool((filled[55:70, 38:41, 3] > 0).all()))
        # Nothing painted outside silhouette
        self.assertEqual(int(np.count_nonzero(filled[~sil, 3])), 0)

    def test_cli_accepts_clean_top_and_rejects_non_top_slot(self) -> None:
        parser = build_parser()
        default_args = parser.parse_args([
            "--input", "in.png",
            "--presentation", "female",
            "--slot", "top",
            "--item-id", "structured-blazer-satin-blouse",
        ])
        self.assertFalse(default_args.clean_top)

        opt_args = parser.parse_args([
            "--input", "in.png",
            "--presentation", "female",
            "--slot", "top",
            "--item-id", "structured-blazer-satin-blouse",
            "--clean-top",
        ])
        self.assertTrue(opt_args.clean_top)

        with self.assertRaises(ValueError):
            run_pipeline(
                input_path=Path("unused.png"),
                presentation="female",
                slot="accessory",
                item_id="amber-pixel-specs",
                clean_top=True,
                dry_run=True,
            )


if __name__ == "__main__":
    unittest.main()
