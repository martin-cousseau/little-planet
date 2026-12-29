"""Synthetic tests for interior-hole protection during magenta chroma-keying."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np

ART_PIPELINE_DIR = Path(__file__).resolve().parents[2]
if str(ART_PIPELINE_DIR) not in sys.path:
    sys.path.insert(0, str(ART_PIPELINE_DIR))

from wardrobe.key_and_slice import (
    INTERIOR_DETAIL_BLEND_MIN,
    KEY_MAGENTA_RGB,
    _blend_deviation,
    chroma_key_magenta,
)

MAGENTA_BG = (255, 0, 252, 255)
CREAM_SHELL = (224, 214, 195, 255)
PLUM_BUTTON = (150, 47, 150, 255)
DARK_HAIR = (84, 52, 38, 255)
RACKET_STRING = (198, 186, 168, 255)
RACKET_FRAME = (132, 86, 54, 255)


def _magenta_canvas(height: int = 80, width: int = 80) -> np.ndarray:
    canvas = np.zeros((height, width, 4), dtype=np.uint8)
    canvas[:, :] = MAGENTA_BG
    return canvas


class TestChromaKeyInteriorHoles(unittest.TestCase):
    def test_plum_button_enclosed_by_cream_shell_is_kept_opaque(self) -> None:
        cell = _magenta_canvas()
        # Cream console shell enclosing a 9x9 plum button matching NB3 console RGBs
        cell[16:64, 16:64] = CREAM_SHELL
        cell[35:44, 35:44] = PLUM_BUTTON

        component = np.zeros(cell.shape[:2], dtype=bool)
        component[35:44, 35:44] = True
        deviation = _blend_deviation(cell[..., :3].astype(np.float32), component)
        self.assertGreaterEqual(deviation, INTERIOR_DETAIL_BLEND_MIN)

        keyed = chroma_key_magenta(cell)
        # Outer background removed
        self.assertEqual(int(keyed[2, 2, 3]), 0)
        # Cream shell and plum button stay fully opaque
        self.assertTrue(bool(np.all(keyed[35:44, 35:44, 3] == 255)))
        self.assertTrue(bool(np.all(keyed[20:30, 20:30, 3] == 255)))

    def test_true_magenta_hole_enclosed_by_cream_shell_is_removed(self) -> None:
        cell = _magenta_canvas()
        cell[16:64, 16:64] = CREAM_SHELL
        # Pure background magenta hole (with a 1 px JPEG-like blend border)
        cell[34:45, 34:45] = (240, 105, 224, 255)
        cell[35:44, 35:44] = MAGENTA_BG

        keyed = chroma_key_magenta(cell)
        self.assertTrue(bool(np.all(keyed[35:44, 35:44, 3] == 0)))
        self.assertTrue(bool(np.all(keyed[20:30, 20:30, 3] == 255)))

    def test_magenta_curl_gap_enclosed_by_dark_hair_is_removed(self) -> None:
        cell = _magenta_canvas()
        cell[14:66, 14:66] = DARK_HAIR
        # Enclosed gap in curls darkened slightly by JPEG chroma subsampling along
        # the blend segment between background magenta and dark hair.
        blended_gap = tuple(
            int(round(0.75 * m + 0.25 * h))
            for m, h in zip(KEY_MAGENTA_RGB, DARK_HAIR[:3])
        ) + (255,)
        cell[34:42, 34:42] = blended_gap

        component = np.zeros(cell.shape[:2], dtype=bool)
        component[34:42, 34:42] = True
        deviation = _blend_deviation(cell[..., :3].astype(np.float32), component)
        self.assertLess(deviation, INTERIOR_DETAIL_BLEND_MIN)

        keyed = chroma_key_magenta(cell)
        self.assertEqual(int(keyed[2, 2, 3]), 0)
        self.assertTrue(bool(np.all(keyed[34:42, 34:42, 3] == 0)))
        self.assertTrue(bool(np.all(keyed[18:28, 18:28, 3] == 255)))

    def test_magenta_gaps_between_racket_string_lines_are_removed(self) -> None:
        cell = _magenta_canvas()
        # Wooden oval/rect racket frame
        cell[12:68, 12:68] = RACKET_FRAME
        cell[18:62, 18:62] = MAGENTA_BG
        # Crisscrossing thin string lines creating small enclosed magenta cells
        for y in (26, 36, 46, 54):
            cell[y : y + 2, 18:62] = RACKET_STRING
        for x in (26, 36, 46, 54):
            cell[18:62, x : x + 2] = RACKET_STRING
        # Simulate slight JPEG bleed inside one string square (blended toward string color)
        blended = tuple(
            int(round(0.70 * m + 0.30 * s))
            for m, s in zip(KEY_MAGENTA_RGB, RACKET_STRING[:3])
        ) + (255,)
        cell[28:36, 28:36] = blended

        keyed = chroma_key_magenta(cell)
        # All interior string gaps (both pure magenta and blended) are keyed out
        self.assertTrue(bool(np.all(keyed[28:36, 28:36, 3] == 0)))
        self.assertTrue(bool(np.all(keyed[38:46, 38:46, 3] == 0)))
        self.assertTrue(bool(np.all(keyed[20:26, 20:26, 3] == 0)))
        # Racket frame and strings remain opaque
        self.assertTrue(bool(np.all(keyed[13:17, 20:60, 3] == 255)))
        self.assertTrue(bool(np.all(keyed[26:28, 28:36, 3] > 0)))
        self.assertTrue(bool(np.all(keyed[28:36, 26:28, 3] > 0)))

    def test_tinted_magenta_overhanging_glasses_lens_gap_is_removed(self) -> None:
        # Reproduce the male round-glasses overhanging lens case at realistic 4x
        # raw cell scale: a darkened magenta background gap behind a thin
        # 1-sprite-px (~5 raw px) gold glasses rim. Its core deviates > 96 from
        # the magenta-to-gold blend line, yet it sits right behind the thin rim
        # bordering the outer magenta background and must still be keyed out.
        cell = _magenta_canvas(height=576, width=384)
        gold_rim = (224, 148, 99, 255)
        skin = (239, 198, 166, 255)
        tinted_lens_bg = (162, 7, 148, 255)
        # Head/face on the right
        cell[80:300, 150:280] = skin
        # Thin 5 px overhanging gold rim enclosing a lens gap on the left
        cell[140:200, 130:155] = gold_rim
        cell[145:195, 135:150] = tinted_lens_bg

        component = np.zeros(cell.shape[:2], dtype=bool)
        component[145:195, 135:150] = True
        deviation = _blend_deviation(cell[..., :3].astype(np.float32), component)
        self.assertGreaterEqual(deviation, INTERIOR_DETAIL_BLEND_MIN)

        keyed = chroma_key_magenta(cell)
        self.assertEqual(int(keyed[2, 2, 3]), 0)
        self.assertTrue(bool(np.all(keyed[145:195, 135:150, 3] == 0)))
        self.assertTrue(bool(np.all(keyed[145:195, 130:135, 3] > 0)))


if __name__ == "__main__":
    unittest.main()
