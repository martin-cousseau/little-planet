"""Synthetic tests for camera, ukulele, and strap extraction."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ART_PIPELINE_DIR = Path(__file__).resolve().parents[2]
if str(ART_PIPELINE_DIR) not in sys.path:
    sys.path.insert(0, str(ART_PIPELINE_DIR))

from wardrobe.constants import CELL_H, CELL_W, COLS, ROWS, SHEET_H, SHEET_W, get_cell, set_cell
from wardrobe.process_garment import build_parser
from wardrobe.regions import accessory_roi_mask, extract_region_sheet, get_cell_region, load_regions
from wardrobe.strapped import extract_camera_cell, extract_ukulele_cell

BLUE = (83, 115, 145, 255)
HAIR = (82, 48, 34, 255)
TAN = (190, 139, 85, 255)
CASING = (62, 43, 34, 255)
SILVER = (155, 155, 155, 255)
WALNUT = (94, 52, 31, 255)
WOOD = (204, 128, 55, 255)

REGION = {
    "neckY": 50,
    "waistY": 88,
    "faceBox": [38, 30, 58, 49],
    "overlapPx": 2,
}


def canvas(color) -> tuple:
    base = np.zeros((CELL_H, CELL_W, 4), dtype=np.uint8)
    base[12:50, 32:64] = HAIR
    base[50:140, 30:66] = color
    return base, base.copy()


def draw(array, fn) -> np.ndarray:
    image = Image.fromarray(array)
    fn(ImageDraw.Draw(image))
    array[:] = np.asarray(image)
    return array


class TestStrappedExtraction(unittest.TestCase):
    def setUp(self) -> None:
        self.regions = load_regions()

    def test_camera_front_keeps_both_lenses_and_straps(self) -> None:
        # Shift the camera downward to cover walking frames.
        for row, bottom in ((0, 83), (1, 87)):
            with self.subTest(row=row):
                base, generated = canvas(BLUE)
                top = 67

                def camera(d):
                    d.line([(41, 53), (43, top)], fill=TAN, width=2)
                    d.line([(54, 53), (52, top)], fill=TAN, width=2)
                    d.rectangle((41, top, 54, bottom), fill=CASING)
                    d.rectangle((46, top + 2, 53, bottom - 1), fill=SILVER)
                    d.ellipse((48, top + 3, 51, top + 6), fill=CASING)
                    d.ellipse((48, bottom - 5, 51, bottom - 2), fill=CASING)

                draw(generated, camera)
                generated[52, 44] = TAN  # disconnected fragment near the neck
                generated[120:124, 40:44] = CASING
                original = generated.copy()
                out = extract_camera_cell(generated, base, REGION, row)
                mask = out[..., 3] > 0

                self.assertTrue(mask[top + 1:bottom, 42:54].all())
                self.assertTrue(mask[56:66, 40:45].any(axis=1).all())
                self.assertTrue(mask[56:66, 51:56].any(axis=1).all())
                self.assertFalse(mask[120:124, 40:44].any())
                self.assertFalse(mask[70:85, 30:39].any())
                np.testing.assert_array_equal(out[mask], generated[mask])
                np.testing.assert_array_equal(generated, original)
                self.assertFalse(out[~mask].any())

    def test_camera_back_extracts_only_horizontal_strap(self) -> None:
        for row in (2, 3):
            with self.subTest(row=row):
                base, generated = canvas(BLUE)
                base[45:80, 30:66] = HAIR
                generated[:] = base
                generated[55:57, 40:57] = TAN
                generated[75:85, 40:52] = CASING
                out = extract_camera_cell(generated, base, REGION, row)
                mask = out[..., 3] > 0
                self.assertGreaterEqual(int(mask[55:57, 40:57].sum()), 25)
                self.assertFalse(mask[:53].any())
                self.assertFalse(mask[59:].any())

    def test_ukulele_front_keeps_headstock_and_diagonal_strap(self) -> None:
        for row in (0, 1):
            with self.subTest(row=row):
                base, generated = canvas(BLUE)
                direction = 1 if row == 0 else -1

                def instrument(d):
                    if row == 0:
                        d.rectangle((21, 38, 28, 47), fill=WOOD)
                        d.line([(27, 46), (31, 52)], fill=WALNUT, width=3)
                    else:
                        d.rectangle((67, 38, 74, 47), fill=WOOD)
                        d.line([(68, 46), (64, 52)], fill=WALNUT, width=3)
                    start = (36, 57) if direction == 1 else (60, 57)
                    end = (56, 81) if direction == 1 else (40, 81)
                    d.line([start, end], fill=WALNUT, width=3)
                    # Unrelated changes on the face and legs.
                    d.rectangle((44, 34, 49, 39), fill=WALNUT)
                    d.rectangle((35, 120, 42, 126), fill=WALNUT)

                draw(generated, instrument)
                out = extract_ukulele_cell(generated, base, REGION, row)
                mask = out[..., 3] > 0
                head = mask[38:48, 21:29] if row == 0 else mask[38:48, 67:75]
                self.assertTrue(head.all())
                self.assertTrue(mask[59:80, 30:66].any(axis=1).all())
                self.assertFalse(mask[34:40, 44:50].any())
                self.assertFalse(mask[120:127, 35:43].any())

    def test_ukulele_back_keeps_instrument_and_drops_surrounding_hair(self) -> None:
        expected = np.zeros((CELL_H, CELL_W), dtype=bool)
        for row in (2, 3):
            with self.subTest(row=row):
                base, generated = canvas(BLUE)

                def instrument(d):
                    d.rectangle((67, 37, 74, 46), fill=WOOD)
                    d.line([(67, 45), (51, 66)], fill=WALNUT, width=5)
                    d.ellipse((37, 64, 58, 88), fill=WOOD, outline=WALNUT, width=1)
                    d.ellipse((45, 72, 49, 76), fill=CASING)

                draw(generated, instrument)
                expected[:] = np.any(generated != base, axis=-1)
                generated[31:35, 72:74] = HAIR
                generated[88:94, 63:66] = (235, 190, 155, 255)
                region = dict(REGION, faceBox=None)
                out = extract_ukulele_cell(generated, base, region, row)
                mask = out[..., 3] > 0
                self.assertGreaterEqual(float((mask & expected).sum()) / expected.sum(), 0.95)
                self.assertTrue(mask[37:47, 67:75].all())
                self.assertFalse(mask[88:94, 63:66].any())
                self.assertFalse(mask[31:35, 72:74].any())

    def test_unchanged_sheets_produce_empty_accessories(self) -> None:
        base, _ = canvas(BLUE)
        for row in range(ROWS):
            for extractor in (extract_camera_cell, extract_ukulele_cell):
                with self.subTest(row=row, extractor=extractor.__name__):
                    self.assertFalse(extractor(base.copy(), base, REGION, row).any())

    def test_sheet_dispatch_and_cli_support_strapped_accessories(self) -> None:
        base = np.zeros((SHEET_H, SHEET_W, 4), dtype=np.uint8)
        generated = base.copy()
        for row in range(ROWS):
            for col in range(COLS):
                b, g = canvas(BLUE)
                if row >= 2:
                    b[45:80, 30:66] = HAIR
                    g[:] = b
                    region = get_cell_region(self.regions, "male", row, col)
                    y = int(region["neckY"]) + 5
                    g[y:y + 2, 40:57] = TAN
                else:
                    g[68:86, 41:55] = CASING
                    g[70:84, 47:54] = SILVER
                set_cell(base, row, col, b)
                set_cell(generated, row, col, g)

        result = np.asarray(extract_region_sheet(
            generated, "male", "accessory", base_sheet=base, regions=self.regions,
            accessory_roi="neck", accessory_extraction="camera",
        ))
        for row in range(ROWS):
            for col in range(COLS):
                region = get_cell_region(self.regions, "male", row, col)
                expected = extract_camera_cell(
                    get_cell(generated, row, col), get_cell(base, row, col), region, row,
                    roi_mask=accessory_roi_mask(region, "neck"),
                )
                np.testing.assert_array_equal(get_cell(result, row, col), expected)
                self.assertTrue(expected[..., 3].any())

        ukulele = np.asarray(extract_region_sheet(
            base, "male", "accessory", base_sheet=base, regions=self.regions,
            accessory_roi="shoulder", accessory_extraction="ukulele",
        ))
        self.assertFalse(ukulele.any())

        for extraction, roi in (("camera", "neck"), ("ukulele", "shoulder")):
            args = build_parser().parse_args([
                "--input", "input.png", "--presentation", "male", "--slot", "accessory",
                "--item-id", "test-accessory", "--label", "Test accessory",
                "--roi", roi, "--extraction", extraction,
            ])
            self.assertEqual(args.extraction, extraction)
            self.assertEqual(args.roi, roi)

    def test_shoulder_roi_preserves_face_and_limits_vertical_extent(self) -> None:
        mask = accessory_roi_mask(REGION, "shoulder")
        self.assertFalse(mask[30:48, 38:59].any())
        self.assertTrue(mask[40, 25])
        self.assertFalse(mask[:27].any())
        self.assertTrue(mask[60, 48])
        self.assertFalse(mask[102:].any())


if __name__ == "__main__":
    unittest.main()
