#!/usr/bin/env python3
"""Separate wardrobe patches from the donor character they were painted on.

Every garment and accessory is generated on a complete character. Cutting the
result with a geometric region (`regions.py`) or a pixel difference also keeps
whatever the donor character shows there: chin, neck and hand skin in the donor's
skin tone, the donor's long hair over the shoulders, slivers of the donor's skirt
or trousers, and redrawn eyes, brows and ears around an accessory. None of that
belongs to the item, and none of it follows the skin tone, hair style or hair
color selected for the avatar.

This step runs after extraction and splits a patch into:

  - garment / accessory pixels, which stay exactly as they were painted;
  - exposed body skin, which stays in the patch and is listed in a companion skin
    mask, so the runtime compositor can tint it with the selected skin tone;
  - donor head, donor hair and donor clothing, which are removed.

Fabric that was hidden behind the donor's hair is rebuilt from the same garment
painted on the other presentation, whose short hair leaves the shoulders visible.
Everything is deterministic and uses only NumPy and Pillow.
"""

from __future__ import annotations

import argparse
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

import numpy as np
from PIL import Image

try:
    from .catalog import load_catalog, save_catalog
    from .constants import (
        CELL_H,
        CELL_W,
        COLS,
        DEFAULT_CATALOG_PATH,
        DEFAULT_REGIONS_PATH,
        REPO_ROOT,
        ROWS,
        binary_open,
        connected_components,
        default_base_sheet_path,
        dilate_4,
        dilate_8,
        flood_fill_mask,
        get_cell,
        hue_in_range,
        remove_small_components,
        rgb_to_hsl_numpy,
        set_cell,
        to_rgba_array,
    )
    from .regions import (
        _classify_base_garments,
        _extract_hair_component_mask,
        _fill_enclosed_holes,
        _local_base_distance,
        _nearest_color_distance,
        _palette,
        get_cell_region,
        load_regions,
    )
    from .validate import validate_skin_mask
except ImportError:  # pragma: no cover - direct CLI invocation
    from catalog import load_catalog, save_catalog  # type: ignore
    from constants import (  # type: ignore
        CELL_H,
        CELL_W,
        COLS,
        DEFAULT_CATALOG_PATH,
        DEFAULT_REGIONS_PATH,
        REPO_ROOT,
        ROWS,
        binary_open,
        connected_components,
        default_base_sheet_path,
        dilate_4,
        dilate_8,
        flood_fill_mask,
        get_cell,
        hue_in_range,
        remove_small_components,
        rgb_to_hsl_numpy,
        set_cell,
        to_rgba_array,
    )
    from regions import (  # type: ignore
        _classify_base_garments,
        _extract_hair_component_mask,
        _fill_enclosed_holes,
        _local_base_distance,
        _nearest_color_distance,
        _palette,
        get_cell_region,
        load_regions,
    )
    from validate import validate_skin_mask  # type: ignore

# Sheets of each presentation whose hairstyle leaves the neck and shoulders visible.
# They share the base sheet's pose, so together they show the body behind long hair.
SHORT_HAIR_SHEETS: Dict[str, Tuple[str, ...]] = {
    "female": (
        "hair/female_curly_puff_nb3_4x3.png",
        "hair/female_high_bun_nb3_4x3.png",
        "hair/female_messy_crop_nb3_4x3.png",
    ),
    "male": (
        "male_nb3_4x3.png",
        "hair/male_curly_puff_nb3_4x3.png",
        "hair/male_high_bun_nb3_4x3.png",
        "hair/male_side_part_nb3_4x3.png",
    ),
}

YY, XX = np.indices((CELL_H, CELL_W))
CELLS = [(row, col) for row in range(ROWS) for col in range(COLS)]

# Rows above neckY that are searched for face skin when tracing the head.
HEAD_SEARCH_ABOVE = 8
HEAD_SEARCH_BELOW = 9
# Largest dark contour (the chin line) between face and neck skin, in pixels.
CHIN_CONTOUR_PX = 4
# Largest gap between the neck and a low or a wide collar.
NECK_GAP_PX = 8
NECK_SIDE_GAP_PX = 3
# Distance up to which a donor cuff is replaced by the wrist next to it.
CUFF_REACH_PX = 5
# Gemini redraws hair and hands up to this many pixels away from the base sheet.
REDRAW_RADIUS = 2
HAIR_REDRAW_PX = 4
HAIR_SHADOW_PX = 2
SKIN_SHADOW_PX = 2
# Width of the sleeve facing the viewer and of the far one, beside the torso.
NEAR_SLEEVE_PX = 11
FAR_SLEEVE_PX = 5
# Width of the strip in which a bare far arm or its hand can show.
FAR_ARM_PX = 7


def _hsl(cell: np.ndarray) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    return rgb_to_hsl_numpy(cell[..., :3])


def _is_warm_skin(cell: np.ndarray) -> np.ndarray:
    """Pixels in the hue, saturation and lightness range of the painted skin."""
    h, s, l = _hsl(cell)
    return (cell[..., 3] > 128) & hue_in_range(h, 350.0, 30.0) & (s >= 0.36) & (l >= 0.40)


def _is_lit_skin(cell: np.ndarray) -> np.ndarray:
    """Lit skin. No garment in the catalog uses this light, saturated peach."""
    h, s, l = _hsl(cell)
    return (cell[..., 3] > 0) & hue_in_range(h, 14.0, 26.0) & (s >= 0.55) & (l >= 0.67)


def _is_shaded_skin(cell: np.ndarray) -> np.ndarray:
    """Skin of the far arm or an ankle, in shade but still outside every fabric color."""
    h, s, l = _hsl(cell)
    return (
        (cell[..., 3] > 0)
        & hue_in_range(h, 16.0, 24.0)
        & (s >= 0.45)
        & (s <= 0.80)
        & (l >= 0.57)
        & (l <= 0.70)
    )


def derive_head_mask(
    short_hair_cells: Sequence[np.ndarray],
    row: int,
    cell_region: Dict[str, Any],
) -> np.ndarray:
    """Chin, jaw and neck pixels that the hair sheets of a presentation agree on.

    The selected hair sheet always paints this area itself, so a top neither erases
    nor replaces it: the face stays the same whatever is worn below it.
    """
    neck_y = int(cell_region["neckY"])
    majority = len(short_hair_cells) // 2 + 1
    window = (
        (YY >= neck_y - HEAD_SEARCH_ABOVE)
        & (YY <= neck_y + HEAD_SEARCH_BELOW)
        & (XX >= 30)
        & (XX <= 66)
    )
    skin_votes = sum(_is_warm_skin(cell).astype(np.int16) for cell in short_hair_cells)
    dark_votes = sum(
        ((cell[..., 3] > 128) & (_hsl(cell)[2] < 0.45)).astype(np.int16)
        for cell in short_hair_cells
    )
    skin = (skin_votes >= majority) & window
    dark = (dark_votes >= majority) & window

    # Close the chin line between the face and the neck.
    mask = skin.copy()
    for x in range(CELL_W):
        ys = np.flatnonzero(skin[:, x])
        for above, below in zip(ys[:-1], ys[1:]):
            if 1 < below - above <= CHIN_CONTOUR_PX + 1:
                mask[above:below, x] = True
    # Add the jaw outline, but not the collar outline beside the neck.
    jaw_y = neck_y + (0 if row < 2 else 1)
    mask |= dilate_4(skin & (YY <= jaw_y)) & dark

    face = mask & (YY <= neck_y - HEAD_SEARCH_ABOVE + 2)
    return flood_fill_mask(mask, face, connectivity=8)


def mask_to_spans(mask: np.ndarray) -> List[List[int]]:
    """Encode a mask as `[y, first_x, last_x]` runs."""
    spans: List[List[int]] = []
    for y in range(mask.shape[0]):
        xs = np.flatnonzero(mask[y])
        if len(xs) == 0:
            continue
        for run in np.split(xs, np.flatnonzero(np.diff(xs) > 1) + 1):
            spans.append([int(y), int(run[0]), int(run[-1])])
    return spans


def spans_to_mask(spans: Iterable[Sequence[int]]) -> np.ndarray:
    mask = np.zeros((CELL_H, CELL_W), dtype=bool)
    for y, first, last in spans:
        mask[y, first : last + 1] = True
    return mask


@dataclass(frozen=True)
class BodyCell:
    """What the donor character shows in one cell, independent of any garment."""

    region: Dict[str, Any]
    base: np.ndarray
    head: np.ndarray
    skin: np.ndarray
    hair: np.ndarray
    upper_garment: np.ndarray
    lower_garment: np.ndarray
    silhouette: np.ndarray
    # Chin and neck pixels as a hair sheet paints them, transparent elsewhere.
    neck: np.ndarray


@dataclass(frozen=True)
class BodyReference:
    presentation: str
    cells: Dict[Tuple[int, int], BodyCell]
    skin_palette: np.ndarray


def _donor_skin(cell: np.ndarray) -> np.ndarray:
    """Face, neck, hand and leg skin of a donor cell with its shadows."""
    h, s, l = _hsl(cell)
    lit = remove_small_components(_is_lit_skin(cell), 3)
    shade = (cell[..., 3] > 128) & hue_in_range(h, 345.0, 29.0) & (s >= 0.36) & (l >= 0.42)
    return lit | (dilate_8(lit, 3) & shade)


@lru_cache(maxsize=None)
def load_body_reference(
    presentation: str,
    repo_root: Path = REPO_ROOT,
    regions_path: Path = DEFAULT_REGIONS_PATH,
) -> BodyReference:
    """Load the donor body of a presentation from its shipped character sheets."""
    regions = load_regions(regions_path)
    characters = repo_root / "public" / "assets" / "characters"

    def read(path: Path) -> np.ndarray:
        with Image.open(path) as image:
            return to_rgba_array(image)

    base = read(default_base_sheet_path(presentation, repo_root))
    short_hair = [read(characters / name) for name in SHORT_HAIR_SHEETS[presentation]]

    cells: Dict[Tuple[int, int], BodyCell] = {}
    face_pixels: List[np.ndarray] = []
    for row, col in CELLS:
        region = get_cell_region(regions, presentation, row, col)
        base_cell = get_cell(base, row, col)
        short_cells = [get_cell(sheet, row, col) for sheet in short_hair]
        opaque_votes = sum((cell[..., 3] > 96).astype(np.int16) for cell in short_cells)
        hair = _extract_hair_component_mask(base_cell, presentation, row, region)
        head = derive_head_mask(short_cells, row, region)
        garments = _classify_base_garments(base_cell, presentation, row)
        cells[(row, col)] = BodyCell(
            region=region,
            base=base_cell,
            head=head,
            skin=_donor_skin(base_cell),
            hair=hair,
            upper_garment=garments["top"],
            lower_garment=garments["bottom"],
            silhouette=opaque_votes >= len(short_cells) // 2 + 1,
            neck=np.where(head[..., None], short_cells[0], 0).astype(np.uint8),
        )
        for cell in short_cells:
            face = binary_open(_is_warm_skin(cell) & (YY > 24) & (YY < 46), connectivity=8)
            face_pixels.append(cell[face])
    return BodyReference(presentation, cells, _palette(np.concatenate(face_pixels), 24))


# ---------------------------------------------------------------------------
# Exposed skin
# ---------------------------------------------------------------------------


def _far_arm_zone(cell: np.ndarray, donor: BodyCell) -> np.ndarray:
    """Strip along the silhouette where the arm on the far side of the body hangs."""
    region = donor.region
    left, right = _outer_edges(cell[..., 3] > 0)
    # Rows 0 and 2 show the far arm on the right, rows 1 and 3 on the left.
    if int(region["row"]) % 2 == 0:
        strip = (XX > right[:, None] - FAR_ARM_PX) & (XX <= right[:, None])
    else:
        strip = (XX < left[:, None] + FAR_ARM_PX) & (XX >= left[:, None])
    rows = (YY >= int(region["neckY"]) + 14) & (YY <= int(region["handBottomY"]) + 2)
    return strip & rows & (right[:, None] >= 0)


def _item_palette(patch: np.ndarray, body: BodyReference, slot: str) -> np.ndarray:
    """Colors of the item itself, sampled away from skin and donor hair."""
    samples: List[np.ndarray] = []
    for (row, col), donor in body.cells.items():
        cell = get_cell(patch, row, col)
        region = donor.region
        lit = _is_lit_skin(cell) | _is_shaded_skin(cell)
        usable = (cell[..., 3] > 200) & ~dilate_8(remove_small_components(lit, 3) | donor.skin, 2)
        if slot == "top":
            usable &= (YY > region["neckY"] + 6) & (YY < region["waistY"])
            usable &= ~_hair_reach(donor, body) & ~_far_arm_zone(cell, donor)
        elif slot == "bottom":
            x0, x1 = region["hipX"]
            usable &= (YY > region["waistY"] + 3) & (YY < region["shoeTopY"] - 2)
            usable &= (XX >= x0) & (XX <= x1)
        samples.append(cell[remove_small_components(usable, 12)])
    palette = _palette(np.concatenate(samples), 64)
    # Shaded arm skin can still slip into the samples. Colors that match the face
    # this closely are skin, not fabric.
    return palette[_nearest_color_distance(palette, body.skin_palette) >= 9.0]


def find_skin(
    cell: np.ndarray,
    donor: BodyCell,
    skin_palette: np.ndarray,
    item_palette: np.ndarray,
    *,
    bare_arms: bool = False,
) -> np.ndarray:
    """Exposed skin in an extracted cell, including its soft shadows.

    Lit skin has a color no garment uses. Shadows are taken only next to it, and only
    when they match the face better than the item, so a terracotta cuff or an oat
    sleeve touching a hand is left alone. A component must lie where the donor shows
    skin or, for bare arms and legs, contain a solid area of skin color. The arm on the
    far side is painted duller than the face: `bare_arms` looks for all of it, as a short
    sleeve shows it, and otherwise only the hand is considered.
    """
    h, s, l = _hsl(cell)
    opaque = cell[..., 3] > 0
    to_skin = _nearest_color_distance(cell[..., :3], skin_palette)
    to_item = _nearest_color_distance(cell[..., :3], item_palette)
    donor_skin = np.where(donor.skin[..., None], donor.base, 0).astype(np.uint8)
    redrawn = _local_base_distance(cell, donor_skin, REDRAW_RADIUS) < 24.0

    warm = opaque & hue_in_range(h, 345.0, 29.0) & (s >= 0.25) & (l >= 0.19)
    not_item = to_skin < to_item + 4.0
    lit = _is_lit_skin(cell) & (to_skin < 18.0)
    mid = warm & (l >= 0.42) & (to_skin < 14.0) & (to_skin + 4.0 < to_item)
    shaded = _is_shaded_skin(cell) & (to_skin < 18.0)
    region = donor.region
    donor_hands = donor.skin & (YY < int(region["handBottomY"]) + 4)
    hands = dilate_8(donor_hands, REDRAW_RADIUS)
    far_arm = _far_arm_zone(cell, donor) & hue_in_range(h, 8.0, 27.0) & (s >= 0.34)
    # A bottom only shows the far hand, sometimes in poses where the donor hides it.
    # Knee patches can have the same color but start lower.
    face_like = (to_skin < 20.0) & (YY < int(region["handBottomY"]) - 3)
    far_arm &= bare_arms | dilate_8(donor_hands, CUFF_REACH_PX) | face_like
    far_arm &= opaque & (l >= 0.42) & (l <= 0.70) & (to_skin < 45.0) & (to_skin + 6.0 < to_item)
    # Ankles between hem and shoe: far from the fabric, or pinker than its stitching.
    shoe_top = int(region["shoeTopY"])
    ankle = warm & (l >= 0.42) & (YY >= shoe_top - 12) & (YY <= shoe_top + 8) & (to_skin < 22.0)
    pinker = ((h <= 16.0) | (h >= 345.0)) & (s < 0.40) & (to_item > to_skin + 3.0)
    ankle &= (to_item > to_skin + 40.0) | (pinker & (YY >= shoe_top - 3))
    seeds = lit | shaded | mid | far_arm | ankle | (warm & redrawn & (l >= 0.42) & not_item)
    shadow = warm & (l >= 0.30) & (to_skin < 45.0) & (to_skin + 4.0 < to_item)

    skin = seeds | (dilate_8(seeds, SKIN_SHADOW_PX) & shadow)
    # Finger lines and knee shadows: warm pixels enclosed by skin.
    skin |= _fill_enclosed_holes(skin) & warm
    for _ in range(2):
        skin |= warm & (_count_neighbors_8(skin) >= 5)

    legs = dilate_8(donor.skin & (YY >= int(region["handBottomY"]) + 4), REDRAW_RADIUS)
    ankles = YY >= int(region["shoeTopY"]) - 6
    neck_y, hand_bottom = int(region["neckY"]), int(region["handBottomY"])
    near_neck = dilate_8(donor.head, 3) & (YY >= neck_y)
    chest = near_neck & (YY > neck_y + 8)
    labels, sizes = connected_components(skin, connectivity=8)
    keep = np.zeros_like(skin)
    for label in range(1, len(sizes)):
        component = labels == label
        bright = component & (lit | shaded)
        ys = np.nonzero(component)[0]
        contrast = float(to_item[component].mean())
        if bare_arms and (
            # Flecks of a warm knit or stripe on the sleeve, well above the hand.
            (sizes[label] < 14 and ys.min() <= hand_bottom - 16 and contrast < 25.0)
            or (sizes[label] <= 2 and contrast < 10.0)
            # Drawstrings and zips start below the neckline and run down the chest.
            or (ys.min() > neck_y + 6 and ys.max() - ys.min() > 6 and np.any(component & chest))
        ):
            continue
        on_hands = int(np.count_nonzero(component & hands))
        on_legs = int(np.count_nonzero(component & (legs | ankles)))
        if (
            (on_hands >= 2 and on_hands >= 0.15 * sizes[label])
            or np.count_nonzero(component & far_arm) >= 3
            or (np.count_nonzero(component & near_neck) >= 2 and np.count_nonzero(bright) >= 1)
            or (on_legs >= 2 and np.count_nonzero(bright) >= 2)
            or (np.all(ankles[component]) and sizes[label] >= 3 and l[component].mean() >= 0.5)
            or np.count_nonzero(component & ankle) >= 4
            # Bare arms and legs reach beyond the donor's own skin.
            or np.any(binary_open(bright, connectivity=4))
        ):
            keep |= component
    return keep


def _count_neighbors_8(mask: np.ndarray) -> np.ndarray:
    padded = np.pad(mask, 1).astype(np.int8)
    return sum(
        padded[1 + dy : padded.shape[0] - 1 + dy, 1 + dx : padded.shape[1] - 1 + dx]
        for dy in (-1, 0, 1)
        for dx in (-1, 0, 1)
        if dy or dx
    )


# ---------------------------------------------------------------------------
# Donor hair and hidden fabric
# ---------------------------------------------------------------------------


def _hair_reach(donor: BodyCell, body: BodyReference) -> np.ndarray:
    """Area the donor's hair may cover in a generated cell (long hair only)."""
    below_neck = donor.hair & (YY >= int(donor.region["neckY"]) + 4)
    if body.presentation == "male" or np.count_nonzero(below_neck) < 12:
        return np.zeros((CELL_H, CELL_W), dtype=bool)
    return dilate_8(donor.hair, HAIR_REDRAW_PX)


def find_donor_hair(
    cell: np.ndarray,
    donor: BodyCell,
    body: BodyReference,
    item_palette: np.ndarray,
    shadow_px: int = HAIR_SHADOW_PX,
) -> np.ndarray:
    """Donor hair in an extracted top, following Gemini's small redraws of it.

    Everything on the base sheet's hair and the outline and drop shadow around it is
    hidden fabric. Beyond that, only pixels connected to it that match the donor's hair better than
    the item are hair. A brown garment may lose a few pixels here; they are rebuilt
    from the same fabric.
    """
    reach = _hair_reach(donor, body)
    opaque = cell[..., 3] > 0
    if not np.any(reach):
        return np.zeros_like(opaque)
    near = dilate_8(donor.hair, shadow_px)
    hair_palette = _palette(donor.base[donor.hair & (donor.base[..., 3] > 200)], 32)
    to_hair = _nearest_color_distance(cell[..., :3], hair_palette)
    to_item = _nearest_color_distance(cell[..., :3], item_palette)
    lookalike = reach & (to_hair < 26.0) & (to_hair < to_item)
    return flood_fill_mask(opaque & (near | lookalike), near, connectivity=8)


def _outer_edges(mask: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
    left = np.full(CELL_H, -1, dtype=np.int64)
    right = np.full(CELL_H, -1, dtype=np.int64)
    for y in range(CELL_H):
        xs = np.flatnonzero(mask[y])
        if len(xs):
            left[y], right[y] = xs[0], xs[-1]
    return left, right


def _align_shoulders(donor: BodyCell, other: BodyCell) -> Tuple[int, np.ndarray, np.ndarray]:
    """Row offset and per-row edge offsets mapping `other`'s torso onto `donor`'s."""
    neck_y = int(donor.region["neckY"])
    rows = np.arange(neck_y + 3, neck_y + 30)
    left, right = _outer_edges(donor.silhouette)
    other_left, other_right = _outer_edges(other.silhouette)

    best: Optional[Tuple[float, int]] = None
    for dy in range(-3, 4):
        dl = left[rows] - other_left[rows - dy]
        dr = right[rows] - other_right[rows - dy]
        shoulder = slice(0, 12)
        cost = float(
            np.abs(dl[shoulder] - np.median(dl)).sum()
            + np.abs(dr[shoulder] - np.median(dr)).sum()
            + 0.5 * abs(dy)
        )
        if best is None or cost < best[0]:
            best = (cost, dy)
    assert best is not None
    dy = best[1]

    shift_left = np.zeros(CELL_H, dtype=np.int64)
    shift_right = np.zeros(CELL_H, dtype=np.int64)
    for y in range(max(0, neck_y - 4), min(CELL_H, neck_y + 40)):
        window = np.clip(np.arange(y - 2, y + 3), rows[0], rows[-1])
        shift_left[y] = int(np.median(left[window] - other_left[window - dy]))
        shift_right[y] = int(np.median(right[window] - other_right[window - dy]))
    limit = 5
    return dy, np.clip(shift_left, -limit, limit), np.clip(shift_right, -limit, limit)


def _back_torso(donor: BodyCell) -> np.ndarray:
    """Torso between the sleeves of a back view (row 2 faces left, row 3 right)."""
    left, right = _outer_edges(donor.silhouette)
    near_is_left = int(donor.region["row"]) == 2
    left_sleeve = NEAR_SLEEVE_PX if near_is_left else FAR_SLEEVE_PX
    right_sleeve = FAR_SLEEVE_PX if near_is_left else NEAR_SLEEVE_PX
    return (XX >= left[:, None] + left_sleeve) & (XX <= right[:, None] - right_sleeve)


def _warp_counterpart(
    cell: np.ndarray,
    donor: BodyCell,
    other: BodyCell,
    middle_shift: Optional[int] = None,
    *,
    fallback_transparent: bool = False,
    alpha_source: Optional[np.ndarray] = None,
) -> np.ndarray:
    """Counterpart cell moved onto this presentation's shoulders, without resampling.

    Each half follows its own shoulder edge. `middle_shift` moves the torso between
    the sleeves separately, to line up seams, stripes and prints on the back. When
    `fallback_transparent=True`, any torso pixel where `middle_shift` lands on a
    transparent source pixel falls back to the shoulder-aligned pixel so large torso
    shifts never tear vertical cracks between sleeve and back.
    """
    dy, shift_left, shift_right = _align_shoulders(donor, other)
    left, right = _outer_edges(donor.silhouette)
    columns = np.arange(CELL_W)
    torso = _back_torso(donor)
    out = np.zeros_like(cell)
    shoulder_out = np.zeros_like(cell) if (fallback_transparent and middle_shift is not None) else None
    alpha_ref = alpha_source if alpha_source is not None else cell
    for y in range(CELL_H):
        src_y = y - dy
        if not 0 <= src_y < CELL_H or left[y] < 0:
            continue
        middle = (left[y] + right[y]) // 2
        shoulder_shift = np.where(columns <= middle, shift_left[y], shift_right[y])
        shift = np.where(torso[y], middle_shift, shoulder_shift) if middle_shift is not None else shoulder_shift
        src_x = columns - shift
        valid = (src_x >= 0) & (src_x < CELL_W)
        out[y, valid] = cell[src_y, src_x[valid]]
        if shoulder_out is not None:
            fb_x = columns - shoulder_shift
            fb_valid = (fb_x >= 0) & (fb_x < CELL_W)
            shoulder_out[y, fb_valid] = cell[src_y, fb_x[fb_valid]]
            ref_row = np.zeros(CELL_W, dtype=bool)
            ref_row[valid] = alpha_ref[src_y, src_x[valid], 3] > 0
            use_fb = (~ref_row) & fb_valid
            out[y, use_fb] = shoulder_out[y, use_fb]
    return out


def _find_middle_shift(
    cell: np.ndarray,
    counterpart: np.ndarray,
    hidden: np.ndarray,
    donor: BodyCell,
    other: BodyCell,
    *,
    penalize_gaps: bool = False,
) -> int:
    """Horizontal torso shift that best continues the fabric around a hidden area."""
    neck_y = int(donor.region["neckY"])
    border = dilate_8(hidden, 4) & ~hidden & (cell[..., 3] > 200) & (YY > neck_y + 6)
    x0, x1 = donor.region["hipX"]
    border &= (XX >= x0) & (XX <= x1)
    body_hidden = hidden & donor.silhouette & (YY >= neck_y + 2)
    body_hidden_count = max(1, int(np.count_nonzero(body_hidden)))
    best, best_cost = 0, np.inf
    for shift in range(-6, 7):
        warped = _warp_counterpart(counterpart, donor, other, shift)
        shared = border & (warped[..., 3] > 200)
        if np.count_nonzero(shared) < 20:
            continue
        delta = cell[shared][:, :3].astype(np.float32) - warped[shared][:, :3].astype(np.float32)
        cost = float(np.minimum(np.linalg.norm(delta, axis=-1), 90.0).mean()) + 0.4 * abs(shift)
        if penalize_gaps:
            uncovered = int(np.count_nonzero(body_hidden & (warped[..., 3] == 0)))
            cost += 150.0 * (uncovered / float(body_hidden_count))
        if cost < best_cost:
            best, best_cost = shift, cost
    return best


def _fabric_shade(warped: np.ndarray, torso: np.ndarray) -> np.ndarray:
    """Folds and seams of the counterpart, as a factor of its plain fabric color."""
    shade = np.ones((CELL_H, CELL_W), dtype=np.float32)
    fabric = torso & (warped[..., 3] > 200)
    if np.any(fabric):
        median = np.median(warped[fabric][:, :3].astype(np.float32), axis=0)
        plain = np.linalg.norm(warped[..., :3].astype(np.float32) - median, axis=-1) < 60.0
        # The counterpart's own print, including its outline, casts no shade here.
        plain &= ~dilate_8(binary_open(fabric & ~plain, connectivity=4), 3)
        ratio = _luminance(warped[..., :3]) / max(1.0, float(_luminance(median[None])[0]))
        shade = np.where(plain, np.clip(ratio, 0.6, 1.1), 1.0).astype(np.float32)
    return shade


def _continue_columns(
    cell: np.ndarray, hidden: np.ndarray, warped: np.ndarray, donor: BodyCell
) -> np.ndarray:
    """Extend the vertical stripes visible below the hair up to the collar."""
    neck_y, waist_y = int(donor.region["neckY"]), int(donor.region["waistY"])
    torso = _back_torso(donor) & (YY >= neck_y + 5) & (YY < waist_y - 4)
    visible = torso & ~hidden & (cell[..., 3] > 200)
    shade = _fabric_shade(warped, torso)
    out = warped.copy()
    for y, x in zip(*np.nonzero(hidden & torso)):
        below = np.flatnonzero(visible[:, x] & (np.arange(CELL_H) > y))
        if len(below) < 3:
            continue
        color = np.median(cell[below[:5], x, :3].astype(np.float32), axis=0)
        out[y, x, :3] = np.clip(np.round(color * shade[y, x]), 0, 255).astype(np.uint8)
        out[y, x, 3] = 255
    return out


@dataclass(frozen=True)
class RaceNumber:
    """A bib painted on the back, merged from the cells of one facing direction."""

    pixels: np.ndarray
    boxes: Dict[Tuple[int, int], Tuple[int, int]]


def _find_race_number(
    cells: Dict[Tuple[int, int], Tuple[np.ndarray, np.ndarray]],
    body: BodyReference,
    row: int,
) -> Optional[RaceNumber]:
    """Locate the pale bib in each cell and merge what every cell shows of it.

    Hair covers a different part of the bib in each walk frame. The cells are aligned
    at the bottom edge and at the side edge that the hair never reaches.
    """
    boxes: Dict[Tuple[int, int], Tuple[int, int, int, int]] = {}
    for col in range(COLS):
        cell, hidden = cells[(row, col)]
        _h, s, l = _hsl(cell)
        pale = _back_torso(body.cells[(row, col)]) & ~hidden & (cell[..., 3] > 200)
        pale &= (s < 0.72) & (l > 0.66)
        pale = flood_fill_mask(pale, binary_open(pale, connectivity=4), connectivity=8)
        if np.any(pale):
            ys, xs = np.nonzero(pale)
            boxes[(row, col)] = (int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max()))
    if not boxes:
        return None
    width = max(x1 - x0 for x0, _y0, x1, _y1 in boxes.values()) + 1
    height = max(y1 - y0 for _x0, y0, _x1, y1 in boxes.values()) + 1
    origins = {
        key: (x0 if row == 2 else x1 - width + 1, y1 - height + 1)
        for key, (x0, _y0, x1, y1) in boxes.items()
    }
    merged = np.zeros((height, width, 4), dtype=np.uint8)
    by_size = sorted(boxes, key=lambda key: (boxes[key][1] - boxes[key][3], key))
    for key in by_size:
        x, y = origins[key]
        cell, hidden = cells[key]
        window = cell[y : y + height, x : x + width]
        known = ~hidden[y : y + height, x : x + width] & (window[..., 3] > 200)
        take = known & (merged[..., 3] == 0)
        merged[take] = window[take]
    bright = merged[(merged[..., 3] > 0) & (_hsl(merged)[2] > 0.74)]
    merged[merged[..., 3] == 0] = np.round(np.median(bright, axis=0)).astype(np.uint8)
    return RaceNumber(merged, origins)


def _continue_rows(
    cell: np.ndarray,
    hidden: np.ndarray,
    warped: np.ndarray,
    key: Tuple[int, int],
    donor: BodyCell,
    number: Optional[RaceNumber],
) -> np.ndarray:
    """Extend a horizontal chest stripe and the race number on it across the back."""
    neck_y, waist_y = int(donor.region["neckY"]), int(donor.region["waistY"])
    torso = _back_torso(donor) & (YY >= neck_y + 5) & (YY < waist_y - 4)
    visible = torso & ~dilate_8(hidden, 2) & (cell[..., 3] > 200)
    if number is not None and key in number.boxes:
        x, y = number.boxes[key]
        height, width = number.pixels.shape[:2]
        visible[y - 1 : y + height + 1, x - 1 : x + width + 1] = False
    if not np.any(visible):
        return warped

    rgb = cell[..., :3].astype(np.float32)
    fabric = np.median(warped[torso & (warped[..., 3] > 200)][:, :3].astype(np.float32), axis=0)
    # Shadows and seams keep the hue of the fabric; the stripe does not.
    hue, saturation, _l = _hsl(cell)
    turn = np.abs((hue - rgb_to_hsl_numpy(fabric[None] / 1.0)[0][0] + 180.0) % 360.0 - 180.0)
    striped = visible & (turn > 60.0) & (saturation > 0.12)
    stripe = np.median(rgb[striped], axis=0) if np.any(striped) else fabric
    shade = _fabric_shade(warped, torso)
    out = warped.copy()
    for y in range(CELL_H):
        line = hidden[y] & torso[y]
        if not np.any(line):
            continue
        in_stripe = np.count_nonzero(striped[y]) > 0.3 * max(1, np.count_nonzero(visible[y]))
        color = stripe if in_stripe else fabric
        out[y, line, :3] = np.clip(np.round(color * shade[y, line, None]), 0, 255).astype(np.uint8)
        out[y, line, 3] = 255
    if number is not None and key in number.boxes:
        x, y = number.boxes[key]
        height, width = number.pixels.shape[:2]
        out[y : y + height, x : x + width] = number.pixels
    return out


def _luminance(rgb: np.ndarray) -> np.ndarray:
    return rgb.astype(np.float32) @ np.array([0.299, 0.587, 0.114], dtype=np.float32)


@dataclass(frozen=True)
class FabricMatch:
    """Color mapping from the counterpart's fabric to this patch's fabric."""

    offset: np.ndarray
    palette: np.ndarray
    source_ranks: Optional[np.ndarray] = None
    target_ramp: Optional[np.ndarray] = None

    def apply(self, rgb: np.ndarray) -> np.ndarray:
        if self.source_ranks is not None and self.target_ramp is not None:
            rank = np.searchsorted(self.source_ranks, _luminance(rgb)) / len(self.source_ranks)
            index = np.clip((rank * len(self.target_ramp)).astype(int), 0, len(self.target_ramp) - 1)
            return self.target_ramp[index].astype(np.uint8)
        moved = np.clip(rgb.astype(np.float32) + self.offset, 0, 255)
        delta = np.linalg.norm(moved[:, None, :] - self.palette[None], axis=-1)
        nearest = delta.argmin(axis=1)
        snapped = self.palette[nearest]
        close = delta[np.arange(len(moved)), nearest] < 22.0
        return np.round(np.where(close[:, None], snapped, moved)).astype(np.uint8)


def _match_fabric(
    pairs: Sequence[Tuple[np.ndarray, np.ndarray]], *, same_item: bool
) -> FabricMatch:
    ours = np.concatenate([pair[0] for pair in pairs]).astype(np.float32)
    theirs = np.concatenate([pair[1] for pair in pairs]).astype(np.float32)
    palette = _palette(np.concatenate([ours, np.full((len(ours), 1), 255.0)], axis=1), 64)
    if same_item:
        close = np.linalg.norm(ours - theirs, axis=-1) < 40.0
        offset = np.median(ours[close] - theirs[close], axis=0) if np.any(close) else np.zeros(3)
        return FabricMatch(offset.astype(np.float32), palette)
    ramp = ours[np.argsort(_luminance(ours), kind="stable")]
    return FabricMatch(np.zeros(3, np.float32), palette, np.sort(_luminance(theirs)), ramp)


# ---------------------------------------------------------------------------
# Slots
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class SeparatedPatch:
    """A patch without donor pixels and the skin the runtime has to tint in it."""

    patch: np.ndarray
    skin: np.ndarray


def _find_lower_garment_slivers(
    cell: np.ndarray,
    donor: BodyCell,
    skin: np.ndarray,
    *,
    clean_top: bool = False,
) -> np.ndarray:
    """Donor skirt or trouser slivers cut out together with the hands (and below hem when clean_top)."""
    region = donor.region
    beside_hips = (XX <= int(region["leftArmMaxX"]) + 1) | (XX >= int(region["rightArmMinX"]) - 1)
    opaque = cell[..., 3] > 0
    outlined = np.where(dilate_8(donor.lower_garment, 1)[..., None], donor.base, 0).astype(np.uint8)
    if not clean_top:
        zone = opaque & ~skin & beside_hips & (YY > int(region["waistY"]))
        lower = zone & (_local_base_distance(cell, outlined, 1) < 30.0)
        slivers = lower & ~dilate_8(skin, 1)
        # Whatever is left there without touching a hand, a sleeve or the hem.
        attached = flood_fill_mask(opaque & ~slivers, skin | (opaque & ~zone), connectivity=8)
        return slivers | (zone & ~attached)

    # Opt-in clean_top path: also strip donor skirt pixels clinging directly below/beside
    # hands (protecting only crisp 1px dark hand outlines) and any donor lower-garment
    # pixels strictly below the runtime top-erase boundary.
    _h, _s, lightness = _hsl(cell)
    overlap = max(0, int(region.get("overlapPx", 2)))
    waist_y = int(region["waistY"])
    below_cut = YY >= waist_y + overlap // 2
    zone = opaque & ~skin & ((beside_hips & (YY > waist_y)) | below_cut)
    lower = zone & (_local_base_distance(cell, outlined, 1) < 30.0)
    hand_outline = dilate_4(skin, 1) & (lightness < 0.22)
    # Protect crisp dark hem outlines directly beneath non-skirt top fabric.
    non_lower_fabric = opaque & ~skin & ~lower & (lightness >= 0.22)
    hem_outline = np.zeros_like(opaque)
    hem_outline[1:, :] = below_cut[1:, :] & (lightness[1:, :] < 0.22) & non_lower_fabric[:-1, :]
    slivers = lower & ~hand_outline & ~hem_outline
    attached = flood_fill_mask(opaque & ~slivers, skin | (opaque & ~zone), connectivity=8)
    return slivers | (zone & ~attached)


def _clean_top_cell(
    cell: np.ndarray,
    donor: BodyCell,
    body: BodyReference,
    item_palette: np.ndarray,
    shadow_px: int = HAIR_SHADOW_PX,
    *,
    clean_top: bool = False,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Return (cell without donor pixels, skin, area hidden by donor hair)."""
    hair = find_donor_hair(cell, donor, body, item_palette, shadow_px)
    visible = cell.copy()
    visible[hair] = 0
    skin = find_skin(visible, donor, body.skin_palette, item_palette, bare_arms=True)

    # The hair sheet paints chin and neck. Keep only fabric there, such as a collar.
    h, _s, l = _hsl(visible)
    neck_y = int(donor.region["neckY"])
    to_item = _nearest_color_distance(visible[..., :3], item_palette)
    to_skin = _nearest_color_distance(visible[..., :3], body.skin_palette)
    collar = donor.head & (visible[..., 3] > 0) & (to_item < 14.0) & (to_item + 6.0 < to_skin)
    warm_line = hue_in_range(h, 330.0, 35.0) & (l < 0.45) & dilate_8(skin, 1)
    head = donor.head & (skin | warm_line) & ~collar
    # Jaw outlines and nape hair redrawn just outside the head.
    own = np.where(dilate_8(donor.head | (donor.hair & (YY < neck_y)), 1)[..., None], donor.base, 0)
    around = dilate_8(donor.head, 2) & (YY < neck_y + 3) & ~skin & hue_in_range(h, 330.0, 35.0)
    around &= _local_base_distance(visible, own.astype(np.uint8), 1) < 24.0
    head |= around & (to_item > 10.0)
    visible[head] = 0
    skin &= ~head

    slivers = _find_lower_garment_slivers(visible, donor, skin, clean_top=clean_top)
    visible[slivers] = 0
    return visible, skin & ~slivers, hair


def _find_neck_specks(cell: np.ndarray, donor_region: Dict[str, Any]) -> np.ndarray:
    """Crumbs of the donor's jaw line left above the collar."""
    opaque = cell[..., 3] > 0
    body_part = opaque & (YY >= int(donor_region["neckY"]) + 6)
    attached = flood_fill_mask(opaque, body_part, connectivity=4)
    return opaque & ~attached & (YY < int(donor_region["neckY"]) + 6)


def _fill_notches(cell: np.ndarray, hidden: np.ndarray, donor: BodyCell) -> np.ndarray:
    """Close gaps the counterpart leaves between a rebuilt shoulder and its sleeve."""
    out = cell.copy()
    inside = donor.silhouette & (YY >= int(donor.region["neckY"]) + 6)
    for _ in range(3):
        opaque = out[..., 3] > 0
        gaps = hidden & inside & ~opaque & (_count_neighbors_8(opaque) >= 5)
        if not np.any(gaps):
            break
        for y, x in zip(*np.nonzero(gaps)):
            window = (slice(max(0, y - 1), y + 2), slice(max(0, x - 1), x + 2))
            near = out[window][opaque[window]]
            out[y, x] = near[np.argsort(_luminance(near[:, :3]), kind="stable")[len(near) // 2]]
    return out


def _fill_hair_gaps(
    cell: np.ndarray, hidden: np.ndarray, donor: BodyCell, skin: np.ndarray
) -> np.ndarray:
    """Close remaining interior hair-occlusion gaps inside `donor.silhouette` from adjacent fabric.

    Bridges horizontal gaps (up to 6 px wide) bounded on both sides by opaque non-skin
    garment pixels, then closes residual interior edge notches with >= 4 fabric neighbors.
    """
    out = cell.copy()
    neck_y = int(donor.region["neckY"])
    waist_y = int(donor.region["waistY"])
    inside = hidden & donor.silhouette & (YY >= neck_y + 2) & (YY < waist_y)

    # 1. Bridge horizontal interior spans bounded on both sides by opaque garment fabric.
    fabric = (out[..., 3] > 0) & ~skin
    for y in range(max(0, neck_y + 2), min(CELL_H, waist_y)):
        gap_xs = np.flatnonzero(inside[y] & (out[y, :, 3] == 0))
        if len(gap_xs) == 0:
            continue
        for run in np.split(gap_xs, np.flatnonzero(np.diff(gap_xs) > 1) + 1):
            x0, x1 = int(run[0]), int(run[-1])
            if x1 - x0 + 1 > 6:
                continue
            has_left = x0 > 0 and bool(fabric[y, x0 - 1])
            has_right = x1 + 1 < CELL_W and bool(fabric[y, x1 + 1])
            if not (has_left and has_right):
                continue
            left_px = out[y, x0 - 1]
            right_px = out[y, x1 + 1]
            for x in run:
                out[y, x] = left_px if (x - x0) <= (x1 - x) else right_px

    # 2. Iteratively fill remaining interior pockets bordered by >= 4 non-skin fabric pixels.
    for _ in range(4):
        fabric = (out[..., 3] > 0) & ~skin
        gaps = inside & (out[..., 3] == 0) & (_count_neighbors_8(fabric) >= 4)
        if not np.any(gaps):
            break
        for y, x in zip(*np.nonzero(gaps)):
            window = (slice(max(0, y - 1), y + 2), slice(max(0, x - 1), x + 2))
            near = out[window][fabric[window]]
            out[y, x] = near[np.argsort(_luminance(near[:, :3]), kind="stable")[len(near) // 2]]
    return out


def _fill_neck_gap(cell: np.ndarray, donor: BodyCell) -> np.ndarray:
    """Continue the neck down to the collar. Edits `cell` and returns the added skin.

    The collar of a garment can sit lower or wider than the collar on the hair sheets,
    which end the neck there. The donor's chin, neck or hair used to hide that gap.
    """
    neck_y = int(donor.region["neckY"])
    opaque = cell[..., 3] > 0
    covered = opaque | donor.head
    gap = np.zeros_like(covered)
    for x in range(CELL_W):
        head_ys = np.flatnonzero(donor.head[:, x])
        # Columns that end above the neck line belong to the cheeks and the jaw.
        if len(head_ys) == 0 or head_ys[-1] < neck_y + 2:
            continue
        bottom = int(head_ys[-1])
        below = np.flatnonzero(opaque[bottom + 1 : bottom + 1 + NECK_GAP_PX, x])
        if len(below):
            gap[bottom + 1 : bottom + 1 + int(below[0]), x] = True
    for y in range(neck_y, neck_y + HEAD_SEARCH_BELOW + 1):
        xs = np.flatnonzero(covered[y])
        for first, last in zip(xs[:-1], xs[1:]):
            beside_neck = donor.head[y, first] != donor.head[y, last]
            if beside_neck and 1 < last - first <= NECK_SIDE_GAP_PX + 1:
                gap[y, first + 1 : last] = True
    gap &= ~covered
    if not np.any(gap):
        return gap

    skin_ys, skin_xs = np.nonzero(_is_warm_skin(donor.neck) & (YY >= neck_y))
    if len(skin_ys) == 0:
        return np.zeros_like(gap)
    for y, x in zip(*np.nonzero(gap)):
        nearest = np.argmin((skin_ys - y) ** 2 + (skin_xs - x) ** 2)
        cell[y, x, :3] = donor.neck[skin_ys[nearest], skin_xs[nearest], :3]
        cell[y, x, 3] = 255
    return gap


def separate_top(
    patch: np.ndarray,
    body: BodyReference,
    counterpart: Optional[Tuple[np.ndarray, BodyReference]] = None,
    *,
    same_item: bool = True,
    pattern_axis: Optional[str] = None,
    clean_top: bool = False,
) -> SeparatedPatch:
    """Remove the donor from an extracted top and rebuild fabric behind its hair."""
    palette = _item_palette(patch, body, "top")
    # A print is cut off at the hair itself, so as much of it as possible stays.
    shadow_px = HAIR_SHADOW_PX if pattern_axis is None else 1
    cells = {
        key: _clean_top_cell(
            get_cell(patch, *key), donor, body, palette, shadow_px, clean_top=clean_top
        )
        for key, donor in body.cells.items()
    }
    hidden_pixels = sum(int(np.count_nonzero(hair)) for _cell, _skin, hair in cells.values())
    fills: Dict[Tuple[int, int], Tuple[np.ndarray, np.ndarray]] = {}
    match: Optional[FabricMatch] = None
    if hidden_pixels:
        if counterpart is None:
            raise ValueError(
                "The donor's hair hides part of this top. Pass the same garment painted on "
                "the other presentation to rebuild it."
            )
        other_patch, other_body = counterpart
        other = separate_top(other_patch, other_body, clean_top=clean_top)
        pairs = []
        for key, (cell, skin, hair) in cells.items():
            donor, other_donor = body.cells[key], other_body.cells[key]
            source = get_cell(other.patch, *key)
            middle = None
            if key[0] >= 2 and np.any(hair):
                middle = _find_middle_shift(
                    cell, source, hair, donor, other_donor, penalize_gaps=clean_top
                )
            warped = _warp_counterpart(
                source, donor, other_donor, middle, fallback_transparent=clean_top
            )
            skin_layer = np.repeat(get_cell(other.skin[..., None], *key), 4, axis=2).astype(np.uint8)
            warped_skin = (
                _warp_counterpart(
                    skin_layer,
                    donor,
                    other_donor,
                    middle,
                    fallback_transparent=clean_top,
                    alpha_source=source,
                )[..., 0]
                > 0
            )
            fills[key] = (warped, warped_skin)
            shared = (cell[..., 3] > 200) & (warped[..., 3] > 200) & ~skin & ~warped_skin
            shared &= (YY < int(donor.region["waistY"]) - 2) & ~hair
            pairs.append((cell[shared][:, :3], warped[shared][:, :3]))
        match = _match_fabric(pairs, same_item=same_item)

    out = np.zeros_like(patch)
    skin_sheet = np.zeros(patch.shape[:2], dtype=bool)
    numbers: Dict[int, Optional[RaceNumber]] = {}
    if pattern_axis == "rows":
        # Digits are as dark as the hair, so only the base sheet's hair is ruled out here.
        backs = {
            key: (get_cell(patch, *key), dilate_8(donor.hair, 1))
            for key, donor in body.cells.items()
        }
        numbers = {row: _find_race_number(backs, body, row) for row in (2, 3)}
    for key, (cell, skin, hair) in cells.items():
        if match is not None and np.any(hair):
            warped, warped_skin = fills[key]
            fill = hair & (warped[..., 3] > 0)
            fabric = fill & ~warped_skin
            matched = warped.copy()
            matched[fabric, :3] = match.apply(warped[fabric][:, :3])
            if pattern_axis == "columns" and key[0] >= 2:
                matched = _continue_columns(cell, hair, matched, body.cells[key])
            elif pattern_axis == "rows" and key[0] >= 2:
                matched = _continue_rows(
                    cell, hair, matched, key, body.cells[key], numbers[key[0]]
                )
            cell[fabric, :3] = matched[fabric][:, :3]
            exposed = fill & warped_skin
            cell[exposed, :3] = warped[exposed][:, :3]
            cell[fill, 3] = warped[fill][:, 3]
            skin = skin | exposed
            cell = _fill_notches(cell, hair, body.cells[key])
            if clean_top:
                cell = _fill_hair_gaps(cell, hair, body.cells[key], skin)
        specks = _find_neck_specks(cell, donor_region=body.cells[key].region)
        cell[specks] = 0
        skin = (skin & ~specks) | _fill_neck_gap(cell, body.cells[key])
        set_cell(out, *key, cell)
        set_cell(skin_sheet, *key, skin)
    return SeparatedPatch(out, skin_sheet)


def _replace_upper_garment(
    cell: np.ndarray, donor: BodyCell, skin: np.ndarray, item_palette: np.ndarray
) -> np.ndarray:
    """Remove the donor's cuffs and hem from a bottom. Returns the skin that replaces cuffs.

    The region of a bottom starts at the waist, where the donor's top still shows. A long
    top hides that, but a short sleeve or hem does not. A cuff becomes the wrist below it
    and a hem becomes the waistband below it.
    """
    region = donor.region
    opaque = cell[..., 3] > 0
    upper = np.where(donor.upper_garment[..., None], donor.base, 0).astype(np.uint8)
    leftover = opaque & ~skin & (YY <= int(region["handBottomY"]) + 2)
    leftover &= _local_base_distance(cell, upper, REDRAW_RADIUS) < 30.0
    # Straight above a hand there is only sleeve, even when the item has the same color.
    hand = donor.skin & (YY < int(region["handBottomY"]) + 4) & (YY > int(region["neckY"]) + 14)
    cuff = np.zeros_like(hand)
    for step in range(1, CUFF_REACH_PX + 1):
        cuff[:-step] |= hand[step:]
    cuff = dilate_4(cuff & ~hand & donor.upper_garment, 1)
    leftover &= cuff | (_nearest_color_distance(cell[..., :3], item_palette) > 12.0)
    lightness = _hsl(cell)[2]
    added = np.zeros_like(skin)
    if not np.any(leftover):
        return added

    fabric = opaque & ~skin & ~dilate_8(leftover, 1) & (lightness > 0.20)
    lit_skin = skin & (lightness > 0.50)
    source = cell.copy()
    skin_ys, skin_xs = np.nonzero(lit_skin)
    fabric_ys, fabric_xs = np.nonzero(fabric)
    for y, x in zip(*np.nonzero(leftover)):
        to_skin = (skin_ys - y) ** 2 + (skin_xs - x) ** 2
        # Look for fabric straight down first: waistbands run horizontally.
        to_fabric = (fabric_ys - y) ** 2 + 4 * (fabric_xs - x) ** 2
        near_skin = len(to_skin) and to_skin.min() <= CUFF_REACH_PX**2
        if near_skin and (not len(to_fabric) or to_skin.min() <= to_fabric.min()):
            nearest = int(to_skin.argmin())
            cell[y, x, :3] = source[skin_ys[nearest], skin_xs[nearest], :3]
            added[y, x] = True
        elif len(to_fabric):
            nearest = int(to_fabric.argmin())
            cell[y, x, :3] = source[fabric_ys[nearest], fabric_xs[nearest], :3]
        else:
            cell[y, x] = 0
    return added


def separate_bottom(patch: np.ndarray, body: BodyReference) -> SeparatedPatch:
    """Remove the donor's cuffs and hem from a bottom and find its exposed skin."""
    palette = _item_palette(patch, body, "bottom")
    out = patch.copy()
    skin_sheet = np.zeros(patch.shape[:2], dtype=bool)
    for key, donor in body.cells.items():
        cell = get_cell(patch, *key).copy()
        skin = find_skin(cell, donor, body.skin_palette, palette)
        skin |= _replace_upper_garment(cell, donor, skin, palette)
        set_cell(out, *key, cell)
        set_cell(skin_sheet, *key, skin)
    return SeparatedPatch(out, skin_sheet)


def separate_shoes(patch: np.ndarray, body: BodyReference) -> SeparatedPatch:
    """Keep only the shoes: the base or the selected bottom already paints the legs."""
    out = patch.copy()
    for key, donor in body.cells.items():
        cell = get_cell(patch, *key).copy()
        opaque = cell[..., 3] > 0
        legs = (donor.lower_garment | donor.skin) & (YY >= int(donor.region["shoeTopY"]) - 14)
        leg_colors = _palette(donor.base[legs & (_hsl(donor.base)[2] > 0.30)], 32)
        like_leg = opaque & (_nearest_color_distance(cell[..., :3], leg_colors) < 16.0)
        # Legs enter the patch from above. Trim of a similar color lies inside the shoe.
        like_leg &= dilate_8(legs, REDRAW_RADIUS) & ~((donor.base[..., 3] > 128) & ~legs)
        if body.presentation == "female":
            like_leg |= _is_lit_skin(cell) | _is_shaded_skin(cell)
        rows = np.arange(CELL_H)[:, None]
        top_edge = opaque & ~np.roll(opaque, 1, axis=0) & (rows <= int(donor.region["shoeTopY"]) + 1)
        leg = flood_fill_mask(like_leg, top_edge & like_leg, connectivity=4)
        rest = opaque & ~leg
        shoe = rest & dilate_4(binary_open(rest, connectivity=4), 1)
        cell[~remove_small_components(shoe, 12)] = 0
        set_cell(out, *key, cell)
    return SeparatedPatch(out, np.zeros(patch.shape[:2], dtype=bool))


# ---------------------------------------------------------------------------
# Accessories
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class FrameMetal:
    """Color of a thin frame that is too close to skin for a palette match."""

    hue: Tuple[float, float]
    lightness: Tuple[float, float]
    min_saturation: float = 0.38
    # Shaded rim pixels lean towards the skin. They count only next to sure metal.
    shaded_hue: float = 5.0
    shaded_reach: int = 3

    def find(self, cell: np.ndarray) -> np.ndarray:
        h, s, l = _hsl(cell)
        light = (cell[..., 3] > 0) & (l >= self.lightness[0]) & (l <= self.lightness[1])
        metal = light & (s >= self.min_saturation) & hue_in_range(h, *self.hue)
        metal = remove_small_components(metal, 3)
        shaded = light & (s >= 0.30) & (l <= 0.70)
        shaded &= hue_in_range(h, self.hue[0] - self.shaded_hue, self.hue[1])
        for _ in range(self.shaded_reach):
            metal |= dilate_8(metal, 1) & shaded
        return metal


def accessory_palette(
    sources: Sequence[Tuple[np.ndarray, BodyReference]],
    *,
    min_component_pixels: int = 5,
    min_foreign_distance: float = 26.0,
) -> np.ndarray:
    """Colors of an accessory: solid areas the donor character cannot explain.

    Pass the item's sheets of every presentation. The donors wear different clothes, so
    a brown strap lost against one of them stands out against the other.
    """
    samples: List[np.ndarray] = []
    for patch, body in sources:
        for key, donor in body.cells.items():
            cell = get_cell(patch, *key)
            foreign = (cell[..., 3] > 200) & (
                _local_base_distance(cell, donor.base, 2) > min_foreign_distance
            )
            foreign &= _nearest_color_distance(cell[..., :3], body.skin_palette) > 12.0
            samples.append(cell[remove_small_components(foreign, min_component_pixels)])
    pixels = np.concatenate(samples)
    if len(pixels) == 0:
        raise ValueError("The accessory cannot be told apart from the donor character.")
    return _palette(pixels, 96)


def _separate_frame(patch: np.ndarray, metal: FrameMetal) -> np.ndarray:
    """Keep only the metal frame of a pair of glasses; lenses become transparent.

    The pixel difference lost other rim pixels in each cell. The six front cells, and
    likewise the six back cells, show the same glasses: moved by the head bob, and
    mirrored in the other facing row. They are aligned with each cell, and every pixel
    that two of them agree on is restored.
    """
    out = np.zeros_like(patch)
    for row, col in CELLS:
        cell = get_cell(patch, row, col)
        views = [cell]
        views += [get_cell(patch, row, other) for other in range(COLS) if other != col]
        views += [get_cell(patch, row ^ 1, other)[:, ::-1] for other in range(COLS)]
        own = metal.find(cell)
        votes = own.astype(np.int16)
        aligned = [(own, cell)]
        for view in views[1:]:
            mask = metal.find(view)
            move = max(
                ((dy, dx) for dy in range(-6, 7) for dx in range(-9, 10)),
                key=lambda move: (
                    int(np.count_nonzero(own & np.roll(mask, move, axis=(0, 1)))),
                    -abs(move[0]) - abs(move[1]),
                ),
            )
            mask = np.roll(mask, move, axis=(0, 1))
            votes += mask
            aligned.append((mask, np.roll(view, move, axis=(0, 1))))
        agreed = remove_small_components(votes >= 2, 3)
        frame = np.zeros_like(cell)
        for mask, view in reversed(aligned):
            frame[agreed & mask] = view[agreed & mask]
        set_cell(out, row, col, frame)
    return out


def separate_accessory(
    patch: np.ndarray,
    body: BodyReference,
    palette: np.ndarray,
    *,
    on_head: bool = False,
    frame: Optional[FrameMetal] = None,
    preserve_thin: bool = False,
    donor_distance: float = 30.0,
    min_component_pixels: int = 6,
) -> SeparatedPatch:
    """Remove redrawn eyes, brows, ears, hair, skin and clothing around an accessory.

    Accessories are cut out by pixel difference, so everything Gemini redrew near the
    item is in the patch. The avatar already shows all of it in its own colors. Pixels
    the donor explains better than the item are peeled off from the outside, so shading
    inside the item is never touched. Carried items can hang from a brown leather strap
    that looks like the donor's hair, so dark brown is only peeled off headwear.

    When `preserve_thin=True` (opt-in for eyewear and thin jewelry), uses a tighter
    2 px neighborhood at `donor_distance`, skips morphological `binary_open` so 1-2 px
    temple arms and necklace chains stay continuous, drops detached donor-explained
    fragments, and only recovers 1 px dark outlines that did not already exist on the base.
    """
    if frame is not None:
        return SeparatedPatch(_separate_frame(patch, frame), np.zeros(patch.shape[:2], dtype=bool))
    out = np.zeros_like(patch)
    for key, donor in body.cells.items():
        cell = get_cell(patch, *key).copy()
        opaque = cell[..., 3] > 0
        if not np.any(opaque):
            set_cell(out, *key, cell)
            continue
        hue, saturation, lightness = _hsl(cell)
        donor_radius = 2 if preserve_thin else 3
        to_donor = _local_base_distance(cell, donor.base, donor_radius)
        to_item = _nearest_color_distance(cell[..., :3], palette)
        to_skin = _nearest_color_distance(cell[..., :3], body.skin_palette)
        skin = _is_warm_skin(cell) & (to_skin < 20.0) & (to_skin < to_item + 4.0)
        # Leather is yellower than skin in the shade.
        leather = hue_in_range(hue, 21.0, 40.0) & (saturation >= 0.40) & (lightness < 0.60)
        leather &= (to_item < 26.0) & (not on_head)
        skin &= ~leather
        donor_like = ~leather & (to_donor < donor_distance) & (to_item > np.minimum(9.0, to_donor + 3.0))
        if not on_head:
            donor_like &= (lightness > 0.5) | ~hue_in_range(hue, 330.0, 60.0)
        loose = opaque & (skin | donor_like)
        outside = np.pad(~opaque, 1, constant_values=True)
        rim = dilate_4(outside)[1:-1, 1:-1] & loose
        item = opaque & ~flood_fill_mask(loose, rim, connectivity=4)
        if not preserve_thin:
            # Threads of donor clothing or hair in a color the item also has.
            solid = dilate_8(binary_open(item, connectivity=4), 1)
            item &= solid | leather | ((to_donor >= donor_distance) & (not on_head)) | (
                (lightness <= 0.5) & hue_in_range(hue, 330.0, 60.0) & (not on_head)
            )
            item = remove_small_components(item, min_component_pixels)
            # Its own outline is as dark as the donor's, so it is found by adjacency.
            item |= opaque & ~skin & (lightness < 0.30) & dilate_4(item, 1)
        else:
            # Preserve 1-2 px chains/temple arms (no binary_open), but drop detached
            # components that are mostly donor-explained after peeling.
            unexplained = to_donor >= donor_distance
            labels, sizes = connected_components(item, connectivity=8)
            kept = np.zeros_like(item)
            for label in range(1, len(sizes)):
                if sizes[label] < min_component_pixels:
                    continue
                comp = labels == label
                n_unexp = int(np.count_nonzero(comp & unexplained))
                share = n_unexp / float(sizes[label])
                if n_unexp >= 16 or (n_unexp >= min_component_pixels and share >= 0.40):
                    kept |= comp
            _bh, _bs, base_l = _hsl(donor.base)
            new_outline = (
                opaque
                & ~skin
                & (lightness < 0.30)
                & ((donor.base[..., 3] <= 64) | (base_l >= 0.30))
                & dilate_4(kept, 1)
            )
            item = kept | new_outline
        cell[~item] = 0
        set_cell(out, *key, cell)
    return SeparatedPatch(out, np.zeros(patch.shape[:2], dtype=bool))


# ---------------------------------------------------------------------------
# Items and command line
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class ItemRule:
    """What separating an item needs to know beyond its pixels."""

    # Item id of the same cut in the other presentation, when it is not the same item.
    counterpart_id: Optional[str] = None
    # Direction the back's stripes or print run in, when the presentations differ there.
    pattern_axis: Optional[str] = None
    on_head: bool = False
    frame: Optional[FrameMetal] = None
    preserve_thin: bool = False
    donor_distance: float = 30.0
    min_component_pixels: int = 6
    clean_top: bool = False


ITEM_RULES: Dict[str, ItemRule] = {
    "blazer": ItemRule(counterpart_id="dinner-jacket"),
    "velvet-wrap-dress": ItemRule(counterpart_id="espresso-tee"),
    "numbered-cycling-jersey": ItemRule(pattern_axis="rows"),
    "racing-stripe-track-top": ItemRule(pattern_axis="columns"),
    "round-glasses": ItemRule(frame=FrameMetal(hue=(25.0, 55.0), lightness=(0.40, 0.78))),
    "headset": ItemRule(on_head=True),
    "beret": ItemRule(on_head=True),
    "striped-terry-headband": ItemRule(on_head=True),
    "pushed-up-retro-visor": ItemRule(on_head=True),
}

SEPARABLE_SLOTS = ("top", "bottom", "shoes", "accessory")


def other_presentation(presentation: str) -> str:
    return "male" if presentation == "female" else "female"


def patch_file_name(presentation: str, slot: str, item_id: str) -> str:
    return f"{presentation}_{slot}_{item_id}_nb3_4x3.png"


def _read_sheet(path: Path) -> np.ndarray:
    with Image.open(path) as image:
        return to_rgba_array(image)


def separate_item(
    patch: np.ndarray,
    *,
    presentation: str,
    slot: str,
    item_id: str,
    source_dir: Path,
    rule: Optional[ItemRule] = None,
    repo_root: Path = REPO_ROOT,
    regions_path: Path = DEFAULT_REGIONS_PATH,
) -> SeparatedPatch:
    """Separate one extracted patch.

    `source_dir` holds the extracted patch of the other presentation, which is used to
    rebuild fabric behind the donor's hair and to learn the colors of an accessory.
    """
    if slot not in SEPARABLE_SLOTS:
        raise ValueError(f"Cannot separate slot {slot!r}; expected one of {SEPARABLE_SLOTS}")
    rule = rule or ITEM_RULES.get(item_id, ItemRule())
    body = load_body_reference(presentation, repo_root, regions_path)
    if slot == "bottom":
        return separate_bottom(patch, body)
    if slot == "shoes":
        return separate_shoes(patch, body)

    other = other_presentation(presentation)
    counterpart_id = rule.counterpart_id or item_id
    counterpart_path = source_dir / patch_file_name(other, slot, counterpart_id)
    counterpart = None
    if counterpart_path.exists():
        counterpart = (
            _read_sheet(counterpart_path),
            load_body_reference(other, repo_root, regions_path),
        )
    if slot == "top":
        # Only the female donor has hair long enough to hide fabric.
        return separate_top(
            patch,
            body,
            counterpart if presentation == "female" else None,
            same_item=counterpart_id == item_id,
            pattern_axis=rule.pattern_axis if presentation == "female" else None,
            clean_top=rule.clean_top,
        )
    if rule.frame is not None:
        return separate_accessory(patch, body, np.zeros((0, 3), np.float32), frame=rule.frame)
    sources = [(patch, body)] + ([counterpart] if counterpart is not None else [])
    if rule.preserve_thin:
        try:
            palette = accessory_palette(
                sources,
                min_component_pixels=min(3, rule.min_component_pixels),
                min_foreign_distance=min(26.0, rule.donor_distance),
            )
        except ValueError:
            palette = np.zeros((0, 3), dtype=np.float32)
    else:
        palette = accessory_palette(sources)
    return separate_accessory(
        patch,
        body,
        palette,
        on_head=rule.on_head,
        preserve_thin=rule.preserve_thin,
        donor_distance=rule.donor_distance,
        min_component_pixels=rule.min_component_pixels,
    )


def skin_mask_image(skin: np.ndarray) -> Image.Image:
    """Encode a skin mask as a white sheet that is opaque where the runtime tints."""
    sheet = np.zeros((*skin.shape, 4), dtype=np.uint8)
    sheet[skin] = 255
    return Image.fromarray(sheet, mode="RGBA")


def skin_mask_path(patch_path: Path) -> Path:
    """Skin masks live next to the patches, under `skin/` and the same file name."""
    return patch_path.parent / "skin" / patch_path.name


def save_separated(result: SeparatedPatch, patch_path: Path) -> Optional[Path]:
    """Write a patch and its skin mask. Returns the mask path, or None without skin."""
    patch_path.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(result.patch, mode="RGBA").save(patch_path, format="PNG", optimize=True)
    mask_path = skin_mask_path(patch_path)
    if not np.any(result.skin):
        mask_path.unlink(missing_ok=True)
        return None
    mask_path.parent.mkdir(parents=True, exist_ok=True)
    skin_mask_image(result.skin).save(mask_path, format="PNG", optimize=True)
    return mask_path


def _find_head_shift(views: List[np.ndarray], idle_views: List[np.ndarray]) -> List[int]:
    """`[dx, dy]` that moves the idle frame's head onto the head of another frame."""
    window = (slice(12, 44), slice(20, 76))
    best = (float("inf"), 0, 0)
    for dy in range(-4, 5):
        for dx in range(-4, 5):
            moved = (slice(12 + dy, 44 + dy), slice(20 + dx, 76 + dx))
            error = sum(
                float(np.abs(view[moved].astype(int) - idle[window].astype(int)).mean())
                for view, idle in zip(views, idle_views)
            )
            best = min(best, (error, dx, dy))
    return [best[1], best[2]]


def add_head_landmarks(regions: Dict[str, Any], repo_root: Path = REPO_ROOT) -> Dict[str, Any]:
    """Add to every cell where its head is.

    `headSpans` are the head pixels a top must not touch, and `headShift` is how far the
    walk cycle moves the head from its place in the idle frame.
    """
    characters = repo_root / "public" / "assets" / "characters"
    for presentation, entry in regions["presentations"].items():
        cells = entry["cells"] if isinstance(entry, dict) else entry
        sheets = [_read_sheet(characters / name) for name in SHORT_HAIR_SHEETS[presentation]]
        for cell in cells:
            row, col = int(cell["row"]), int(cell["col"])
            views = [get_cell(sheet, row, col) for sheet in sheets]
            idle_views = [get_cell(sheet, row, 0) for sheet in sheets]
            cell["headShift"] = _find_head_shift(views, idle_views)
            cell["headSpans"] = mask_to_spans(derive_head_mask(views, row, cell))
    return regions


def _separate_job(
    job: Tuple[Path, Path, str, str, str],
) -> Tuple[str, str, str, bool, int, List[str]]:
    source_dir, output_dir, presentation, slot, item_id = job
    name = patch_file_name(presentation, slot, item_id)
    patch = _read_sheet(source_dir / name)
    result = separate_item(
        patch, presentation=presentation, slot=slot, item_id=item_id, source_dir=source_dir
    )
    mask = save_separated(result, output_dir / name)
    errors = [] if mask is None else validate_skin_mask(result.patch, skin_mask_image(result.skin))
    changed = int(np.count_nonzero(np.any(result.patch != patch, axis=-1)))
    return presentation, slot, item_id, mask is not None, changed, errors


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Separate every catalog patch from its donor character.",
    )
    parser.add_argument(
        "--source",
        required=True,
        type=Path,
        help="Directory with the patches as extracted, before any separation",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=REPO_ROOT / "public" / "assets" / "characters" / "wardrobe",
        help="Directory for the separated patches and their skin/ masks",
    )
    parser.add_argument("--catalog", type=Path, default=DEFAULT_CATALOG_PATH)
    parser.add_argument("--item", action="append", help="Limit the run to this item id")
    parser.add_argument("--jobs", type=int, default=4, help="Parallel worker processes")
    args = parser.parse_args(argv)
    if args.source.resolve() == args.output.resolve():
        parser.error("--source must be a separate copy: separated patches are not a valid input")

    catalog = load_catalog(args.catalog)
    entries = {
        entry["id"]: entry
        for entry in catalog["items"]
        if entry["slot"] in SEPARABLE_SLOTS and (not args.item or entry["id"] in args.item)
    }
    jobs = [
        (args.source, args.output, presentation, entry["slot"], item_id)
        for item_id, entry in entries.items()
        for presentation, url in entry["sheets"].items()
        if Path(url).name == patch_file_name(presentation, entry["slot"], item_id)
    ]
    with ProcessPoolExecutor(max_workers=max(1, args.jobs)) as pool:
        results = list(pool.map(_separate_job, jobs))

    failed = False
    for presentation, slot, item_id, has_skin, changed, errors in results:
        masks = entries[item_id].setdefault("skinMaskSheets", {})
        masks.pop(presentation, None)
        if has_skin:
            path = skin_mask_path(args.output / patch_file_name(presentation, slot, item_id))
            masks[presentation] = "/assets/characters/wardrobe/skin/" + path.name
        print(f"{presentation:6} {slot:9} {item_id}: {changed} px changed, skin mask: {has_skin}")
        for error in errors:
            failed = True
            print(f"  - ERROR: {error}")
    for entry in entries.values():
        if not entry.get("skinMaskSheets"):
            entry.pop("skinMaskSheets", None)
    print(f"Separated {len(results)} patches")
    if failed:
        return 1
    save_catalog(catalog, args.catalog)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
