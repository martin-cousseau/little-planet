"""Tests for separating garment and accessory patches from the donor character.

They run on the shipped sheets: donor remains are painted back into a shipped patch and
the separation has to take exactly those out again.
"""

from __future__ import annotations

import contextlib
import copy
import io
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

from wardrobe.catalog import load_catalog, upsert_item, validate_catalog
from wardrobe.constants import (
    CELL_H,
    CELL_W,
    COLS,
    DEFAULT_REGIONS_PATH,
    DEFAULT_RUNTIME_REGIONS_PATH,
    REPO_ROOT,
    ROWS,
    SHEET_H,
    SHEET_W,
    dilate_8,
    get_cell,
    set_cell,
    to_rgba_array,
)
from wardrobe.regions import (
    _drop_garment_seams,
    extract_region_sheet,
    get_cell_region,
    load_regions,
    save_runtime_regions,
)
from wardrobe.separate import (
    add_head_landmarks,
    load_body_reference,
    main,
    mask_to_spans,
    patch_file_name,
    separate_item,
    skin_mask_image,
    skin_mask_path,
    spans_to_mask,
)
from wardrobe.validate import validate_skin_mask

CHARACTERS = REPO_ROOT / "public" / "assets" / "characters"
WARDROBE = CHARACTERS / "wardrobe"
CELLS = [(row, col) for row in range(ROWS) for col in range(COLS)]


def read_sheet(path: Path) -> np.ndarray:
    with Image.open(path) as image:
        return to_rgba_array(image)


def shipped(presentation: str, slot: str, item_id: str) -> np.ndarray:
    return read_sheet(WARDROBE / patch_file_name(presentation, slot, item_id))


def to_sheet(masks: dict) -> np.ndarray:
    sheet = np.zeros((SHEET_H, SHEET_W), dtype=bool)
    for (row, col), mask in masks.items():
        set_cell(sheet, row, col, mask)
    return sheet


def with_donor(patch: np.ndarray, presentation: str, masks: dict) -> np.ndarray:
    """Paint donor pixels over a patch, as cutting it from a dressed donor does."""
    base = read_sheet(CHARACTERS / f"{presentation}_nb3_4x3.png")
    return np.where(to_sheet(masks)[..., None], base, patch).astype(np.uint8)


def separate(patch: np.ndarray, presentation: str, slot: str, item_id: str):
    return separate_item(
        patch, presentation=presentation, slot=slot, item_id=item_id, source_dir=WARDROBE
    )


class TestDonorRemoval(unittest.TestCase):
    def test_top_loses_the_donor_head_in_every_cell(self) -> None:
        for presentation, item_id in (("female", "sage-knit"), ("male", "sage-knit")):
            body = load_body_reference(presentation)
            region = {
                key: cell.head & (np.indices(cell.head.shape)[0] < int(cell.region["neckY"]))
                for key, cell in body.cells.items()
            }
            dirty = with_donor(shipped(presentation, "top", item_id), presentation, region)
            result = separate(dirty, presentation, "top", item_id)
            for key in CELLS:
                with self.subTest(presentation=presentation, cell=key):
                    cell = get_cell(result.patch, *key).astype(int)
                    left = region[key] & (cell[..., 3] > 0)
                    self.assertGreater(np.count_nonzero(region[key]), 0)
                    face = np.indices(left.shape)[0] < int(body.cells[key].region["neckY"]) - 6
                    self.assertEqual(np.count_nonzero(left & face), 0)
                    # Neck skin inside the collar may stay, but only when it is tinted.
                    warm = cell[..., 0] > cell[..., 2] + 25
                    untinted = left & warm & ~get_cell(result.skin, *key)
                    self.assertEqual(np.count_nonzero(untinted), 0)

    def test_top_loses_the_donor_hair_and_gets_fabric_instead(self) -> None:
        body = load_body_reference("female")
        clean = shipped("female", "top", "sage-knit")
        hair = {
            key: cell.hair & (get_cell(clean, *key)[..., 3] > 0)
            for key, cell in body.cells.items()
        }
        dirty = with_donor(clean, "female", hair)
        result = separate(dirty, "female", "top", "sage-knit")
        painted = to_sheet(hair)
        self.assertGreater(np.count_nonzero(painted), 1000)

        opaque = result.patch[..., 3] > 0
        self.assertGreater(np.count_nonzero(opaque & painted), 0.9 * np.count_nonzero(painted))
        r, g, b = (result.patch[..., channel].astype(int) for channel in range(3))
        brown = opaque & painted & (r - b > 40) & (r > g + 15)
        self.assertLess(np.count_nonzero(brown), 0.05 * np.count_nonzero(painted))

    def test_hands_are_masked_and_brown_fabric_is_not(self) -> None:
        for item_id in ("sage-knit", "terracotta-hoodie"):
            patch = shipped("female", "top", item_id)
            body = load_body_reference("female")
            skin = separate(patch, "female", "top", item_id).skin
            for key in ((0, 0), (1, 0)):
                with self.subTest(item=item_id, cell=key):
                    cell_skin = get_cell(skin, *key)
                    self.assertGreater(np.count_nonzero(cell_skin), 10)
                    # Nothing is tinted further than a cuff away from the donor's skin.
                    reach = body.cells[key].skin
                    for _ in range(6):
                        reach = dilate_8(reach, 1)
                    self.assertEqual(np.count_nonzero(cell_skin & ~reach), 0)

    def test_shoes_keep_no_skin(self) -> None:
        result = separate(
            shipped("female", "shoes", "gum-sole-wing-runners"),
            "female",
            "shoes",
            "gum-sole-wing-runners",
        )
        self.assertFalse(result.skin.any())
        self.assertGreater(np.count_nonzero(result.patch[..., 3]), 500)

    def test_glasses_keep_only_their_metal_frame(self) -> None:
        body = load_body_reference("female")
        frame = shipped("female", "accessory", "round-glasses")
        yy = np.indices((CELL_H, CELL_W))[0]
        brows = {
            (row, col): body.cells[(row, col)].hair & (yy > 28) & (yy < 40)
            for row in range(2)
            for col in range(COLS)
        }
        empty = {key: brows[key] & (get_cell(frame, *key)[..., 3] == 0) for key in brows}
        result = separate(
            with_donor(frame, "female", empty), "female", "accessory", "round-glasses"
        )
        self.assertGreater(np.count_nonzero(to_sheet(empty)), 500)
        opaque = result.patch[..., 3] > 0
        dark = opaque & (result.patch[..., :3].max(axis=-1) < 120)
        self.assertEqual(np.count_nonzero(dark), 0)
        self.assertLess(np.count_nonzero(opaque), 1.2 * np.count_nonzero(frame[..., 3]))
        self.assertGreater(np.count_nonzero(opaque), 0.8 * np.count_nonzero(frame[..., 3]))

    def test_camera_keeps_its_leather_strap_behind_the_neck(self) -> None:
        item_id = "twin-lens-vintage-camera"
        result = separate(
            shipped("female", "accessory", item_id), "female", "accessory", item_id
        )
        for row, col in CELLS[6:]:
            with self.subTest(cell=(row, col)):
                self.assertGreater(np.count_nonzero(get_cell(result.patch, row, col)[..., 3]), 5)

    def test_separation_is_deterministic(self) -> None:
        patch = shipped("male", "bottom", "striped-rugby-shorts")
        first = separate(patch, "male", "bottom", "striped-rugby-shorts")
        second = separate(patch, "male", "bottom", "striped-rugby-shorts")
        np.testing.assert_array_equal(first.patch, second.patch)
        np.testing.assert_array_equal(first.skin, second.skin)
        self.assertGreater(np.count_nonzero(first.skin), 100)

    def test_unknown_slot_is_rejected(self) -> None:
        with self.assertRaises(ValueError):
            separate(np.zeros((SHEET_H, SHEET_W, 4), np.uint8), "male", "hair", "buzz")


class TestShippedAssets(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.catalog = load_catalog()
        cls.garments = [
            (item, presentation)
            for item in cls.catalog["items"]
            if item["slot"] in ("top", "bottom")
            for presentation in item["sheets"]
        ]

    def test_skin_masks_are_valid(self) -> None:
        masked = 0
        for item, presentation in self.garments:
            url = item.get("skinMaskSheets", {}).get(presentation)
            if url is None:
                continue
            masked += 1
            with self.subTest(item=item["id"], presentation=presentation):
                patch = shipped(presentation, item["slot"], item["id"])
                mask = read_sheet(REPO_ROOT / "public" / url.lstrip("/"))
                self.assertEqual(validate_skin_mask(patch, mask), [])
        self.assertGreater(masked, 0)

    def test_every_skin_mask_file_is_in_the_catalog(self) -> None:
        listed = {
            Path(url).name
            for item in self.catalog["items"]
            for url in item.get("skinMaskSheets", {}).values()
        }
        self.assertEqual({path.name for path in (WARDROBE / "skin").glob("*.png")}, listed)

    def test_no_top_overlaps_the_face(self) -> None:
        yy = np.indices((CELL_H, CELL_W))[0]
        for item, presentation in self.garments:
            if item["slot"] != "top":
                continue
            patch = shipped(presentation, "top", item["id"])
            body = load_body_reference(presentation)
            for key in CELLS[:6]:
                cell = body.cells[key]
                face = cell.head & (yy < int(cell.region["neckY"]) - 6)
                covered = np.count_nonzero(face & (get_cell(patch, *key)[..., 3] > 0))
                with self.subTest(item=item["id"], presentation=presentation, cell=key):
                    self.assertEqual(covered, 0)

    def test_hair_front_mattes_match_the_generator(self) -> None:
        for path in sorted((WARDROBE / "hair-front").glob("*.png")):
            presentation = path.name.split("_")[0]
            source = CHARACTERS / "hair" / path.name
            if not source.exists():
                source = CHARACTERS / f"{presentation}_nb3_4x3.png"
            with self.subTest(matte=path.name), Image.open(source) as sheet:
                matte = extract_region_sheet(
                    sheet, presentation, "hair_front", regions=load_regions()
                )
                np.testing.assert_array_equal(to_rgba_array(matte), read_sheet(path))


class TestSkinMaskValidation(unittest.TestCase):
    def setUp(self) -> None:
        self.patch = np.zeros((SHEET_H, SHEET_W, 4), dtype=np.uint8)
        self.patch[20:60, 20:60] = (90, 120, 160, 255)
        self.skin = np.zeros((SHEET_H, SHEET_W), dtype=bool)
        self.skin[30:35, 30:35] = True

    def test_valid_mask(self) -> None:
        self.assertEqual(validate_skin_mask(self.patch, skin_mask_image(self.skin)), [])

    def test_mask_outside_patch_or_blank_idle_cell(self) -> None:
        self.skin[:] = False
        self.skin[200:203, 200:203] = True
        errors = validate_skin_mask(self.patch, skin_mask_image(self.skin))
        self.assertTrue(any("9 pixels outside" in error for error in errors))
        self.assertTrue(any("idle cell" in error for error in errors))

    def test_soft_or_misshapen_mask(self) -> None:
        soft = to_rgba_array(skin_mask_image(self.skin)).copy()
        soft[30, 30, 3] = 100
        self.assertTrue(any("opaque" in error for error in validate_skin_mask(self.patch, soft)))
        self.assertEqual(len(validate_skin_mask(self.patch, soft[:10])), 1)


class TestRegions(unittest.TestCase):
    def test_spans_round_trip(self) -> None:
        mask = np.zeros((CELL_H, CELL_W), dtype=bool)
        mask[10, 5:9] = mask[10, 20:21] = mask[12, 0:96] = True
        self.assertEqual(mask_to_spans(mask), [[10, 5, 8], [10, 20, 20], [12, 0, 95]])
        np.testing.assert_array_equal(spans_to_mask(mask_to_spans(mask)), mask)

    def test_head_landmarks_and_runtime_copy_are_up_to_date(self) -> None:
        regions = load_regions()
        self.assertEqual(add_head_landmarks(copy.deepcopy(regions)), regions)
        with tempfile.TemporaryDirectory() as tmp:
            path = save_runtime_regions(regions, Path(tmp) / "regions.json")
            self.assertEqual(
                path.read_text("utf-8"), DEFAULT_RUNTIME_REGIONS_PATH.read_text("utf-8")
            )

    def test_head_shift_follows_the_walk_bob(self) -> None:
        regions = load_regions()
        for presentation in ("male", "female"):
            for row in range(ROWS):
                shifts = [
                    get_cell_region(regions, presentation, row, col)["headShift"]
                    for col in range(COLS)
                ]
                with self.subTest(presentation=presentation, row=row):
                    self.assertEqual(shifts[0], [0, 0])
                    self.assertGreater(shifts[2][1], 0)

    def test_garment_seams_leave_the_hair_matte(self) -> None:
        hair = np.zeros((CELL_H, CELL_W), dtype=bool)
        hair[20:70, 20:30] = True  # a lock falling over the shoulder
        hair[52, 30:50] = True  # the collar seam that touches it
        hair[30, 30:40] = True  # a flyaway above the neck
        kept = _drop_garment_seams(hair, 50)
        self.assertFalse(kept[52, 32:].any())
        self.assertTrue(kept[30, 30:40].all())
        self.assertTrue(kept[20:70, 20:30].all())


class TestCommandLine(unittest.TestCase):
    def test_refuses_to_separate_in_place(self) -> None:
        with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
            main(["--source", str(WARDROBE), "--output", str(WARDROBE)])

    def test_writes_patch_mask_and_catalog(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            catalog_path = Path(tmp) / "catalog.json"
            catalog = load_catalog()
            for item in catalog["items"]:
                if item["id"] == "pleated-skirt":
                    item.pop("skinMaskSheets", None)
            catalog_path.write_text(json.dumps(catalog), encoding="utf-8")
            with contextlib.redirect_stdout(io.StringIO()):
                status = main(
                    ["--source", str(WARDROBE), "--output", tmp, "--jobs", "1"]
                    + ["--catalog", str(catalog_path), "--item", "pleated-skirt"]
                )
            self.assertEqual(status, 0)
            output = Path(tmp) / patch_file_name("female", "bottom", "pleated-skirt")
            self.assertTrue(output.exists() and skin_mask_path(output).exists())
            item = next(i for i in load_catalog(catalog_path)["items"] if i["id"] == "pleated-skirt")
            self.assertEqual(
                item["skinMaskSheets"]["female"],
                f"/assets/characters/wardrobe/skin/{output.name}",
            )


class TestCatalogSkinMasks(unittest.TestCase):
    def setUp(self) -> None:
        self.catalog = load_catalog()

    def item(self, slot: str) -> dict:
        return next(item for item in self.catalog["items"] if item["slot"] == slot)

    def test_masks_are_only_allowed_on_garments(self) -> None:
        shoes = self.item("shoes")
        shoes["skinMaskSheets"] = dict(shoes["sheets"])
        self.assertTrue(any("only allowed" in error for error in validate_catalog(self.catalog)))

    def test_reprocessing_replaces_or_drops_the_mask(self) -> None:
        top = self.item("top")
        presentation = next(iter(top["sheets"]))
        for url in ("/assets/characters/wardrobe/skin/new.png", None):
            updated = upsert_item(
                self.catalog,
                item_id=top["id"],
                slot="top",
                presentation=presentation,
                sheet_url=top["sheets"][presentation],
                skin_mask_sheet_url=url,
            )
            entry = next(item for item in updated["items"] if item["id"] == top["id"])
            self.assertEqual(entry.get("skinMaskSheets", {}).get(presentation), url)


if __name__ == "__main__":
    unittest.main()
