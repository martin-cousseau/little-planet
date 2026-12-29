#!/usr/bin/env python3
"""Per-presentation, per-cell region derivation and garment/hair/accessory extraction.

Derives `regions.json` from the canonical male and female base sheets following
art-spec.md §3.2:
  - Neck line around y=47-50 (+ walk bob); head above belongs to hair sheet.
  - Waist line around male y=90, female y=86-88 (+ walk bob), with outer hand
    columns belonging to `top` down to y~100 and excluded from `bottom`.
  - Bottom owns hips/legs down to shoes (row 137).
  - 1-2 px overlap between adjacent regions so seams never gap.
  - Optional `over_waist` and `extend_below` overrides.

Supports extracting:
  - `top`, `bottom`, `shoes`, `hair_front`, `hair`, `full_hair_sheet`, `accessory`.
"""

from __future__ import annotations

import argparse
import json
import re
from collections import deque
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from PIL import Image

try:
    from .constants import (
        CELL_H,
        CELL_W,
        COLS,
        COL_NAMES,
        DEFAULT_REGIONS_PATH,
        DEFAULT_RUNTIME_REGIONS_PATH,
        FOOT_ANCHOR_X,
        FOOT_ANCHOR_Y,
        FOOT_BASELINE_ROW,
        REPO_ROOT,
        ROWS,
        ROW_NAMES,
        SHEET_H,
        SHEET_W,
        VALID_PRESENTATIONS,
        binary_close,
        default_base_sheet_path,
        dilate_4,
        erode_4,
        binary_open,
        connected_components,
        dilate_8,
        flood_fill_mask,
        get_cell,
        hue_in_range,
        remove_small_components,
        rgb_to_hsl_numpy,
        set_cell,
        to_rgba_array,
    )
except ImportError:  # pragma: no cover - direct CLI invocation
    from constants import (  # type: ignore
        CELL_H,
        CELL_W,
        COLS,
        COL_NAMES,
        DEFAULT_REGIONS_PATH,
        DEFAULT_RUNTIME_REGIONS_PATH,
        FOOT_ANCHOR_X,
        FOOT_ANCHOR_Y,
        FOOT_BASELINE_ROW,
        REPO_ROOT,
        ROWS,
        ROW_NAMES,
        SHEET_H,
        SHEET_W,
        VALID_PRESENTATIONS,
        binary_close,
        default_base_sheet_path,
        dilate_4,
        erode_4,
        binary_open,
        connected_components,
        dilate_8,
        flood_fill_mask,
        get_cell,
        hue_in_range,
        remove_small_components,
        rgb_to_hsl_numpy,
        set_cell,
        to_rgba_array,
    )

VALID_EXTRACT_SLOTS = (
    "top",
    "bottom",
    "shoes",
    "hair_front",
    "hair",
    "full_hair_sheet",
    "hair-sheet",
    "accessory",
)


def _classify_base_garments(
    cell: np.ndarray,
    presentation: str,
    row: int,
) -> Dict[str, np.ndarray]:
    """Classify painted top, bottom, shoe, and face-skin pixels on a base cell."""
    alpha = cell[..., 3] > 32
    h, s, l = rgb_to_hsl_numpy(cell[..., :3])
    yy, xx = np.indices((CELL_H, CELL_W))
    is_back = row >= 2

    if presentation == "male":
        top_m = (
            alpha
            & (yy >= 46)
            & (yy <= 98)
            & hue_in_range(h, 178.0, 260.0)
            & (s >= 0.13)
            & (l >= 0.19)
            & (l <= 0.78)
        )
        bot_m = (
            alpha
            & (yy >= 84)
            & (yy <= 126)
            & (~((yy <= 101) & ((xx <= 33) | (xx >= 63))))
            & (
                (hue_in_range(h, 8.0, 46.0) & (s >= 0.20) & (l >= 0.21) & (l <= 0.72))
                | (
                    (yy >= 92)
                    & (yy <= 122)
                    & hue_in_range(h, 345.0, 42.0)
                    & (s >= 0.24)
                    & (l >= 0.20)
                    & (l <= 0.32)
                )
            )
        )
        shoe_m = alpha & (yy >= 120) & (yy <= 139) & (s < 0.22) & (l >= 0.30)
        face_m = (
            alpha
            & (not is_back)
            & (yy >= 24)
            & (yy <= 52)
            & (xx >= 34)
            & (xx <= 62)
            & hue_in_range(h, 8.0, 36.0)
            & (l >= 0.50)
            & (s >= 0.34)
        )
    else:
        top_m = (
            alpha
            & (yy >= 48)
            & (yy <= 93)
            & (
                ((l >= 0.78) & hue_in_range(h, 24.0, 68.0))
                | (hue_in_range(h, 22.0, 56.0) & (l >= 0.48) & (s <= 0.68))
                | ((yy >= 50) & (yy <= 88) & (l >= 0.66) & (s <= 0.26))
            )
        )
        in_skirt_x = np.where(
            yy < 86,
            (xx >= 35) & (xx <= 61),
            np.where(yy >= 99, (xx >= 29) & (xx <= 67), (xx >= 32) & (xx <= 64)),
        )
        bot_m = (
            alpha
            & (yy >= 82)
            & (yy <= 112)
            & in_skirt_x
            & hue_in_range(h, 330.0, 32.0)
            & (s >= 0.15)
            & (l >= 0.175)
            & (l <= 0.42)
        )
        leg_skin = (
            alpha
            & (yy >= 107)
            & (yy <= 123)
            & hue_in_range(h, 10.0, 32.0)
            & (l >= 0.44)
            & (s >= 0.36)
        )
        shoe_m = alpha & (yy >= 116) & (yy <= 139) & (~leg_skin)
        face_m = (
            alpha
            & (not is_back)
            & (yy >= 22)
            & (yy <= 52)
            & (xx >= 36)
            & (xx <= 60)
            & hue_in_range(h, 8.0, 30.0)
            & (l >= 0.50)
            & (s >= 0.40)
        )

    return {
        "alpha": alpha,
        "top": top_m,
        "bottom": bot_m,
        "shoes": shoe_m,
        "face": face_m,
    }


def _find_central_hip_bounds(
    alpha: np.ndarray,
    bot_mask: np.ndarray,
    waist_y: int,
) -> Tuple[int, int]:
    """Find [hip_x0, hip_x1] in the waist/hip band while excluding detached outer arms."""
    y0 = min(CELL_H - 1, waist_y + 1)
    y1 = min(CELL_H, waist_y + 16)
    band_bot = bot_mask[y0:y1, :]
    _bys, bxs = np.where(band_bot)
    if len(bxs) > 0:
        hip_x0 = int(bxs.min())
        hip_x1 = int(bxs.max())
    else:
        hip_x0, hip_x1 = 33, 63

    # If the silhouette splits into multiple horizontal runs (detached arms),
    # clamp to the central torso/hip run containing x=48.
    central_lefts: List[int] = []
    central_rights: List[int] = []
    for y in range(waist_y, min(CELL_H, waist_y + 10)):
        xs = np.where(alpha[y])[0]
        if len(xs) == 0:
            continue
        splits = np.where(np.diff(xs) > 1)[0] + 1
        runs = np.split(xs, splits)
        if len(runs) >= 2:
            for run in runs:
                if run[0] <= 50 and run[-1] >= 44:
                    central_lefts.append(int(run[0]))
                    central_rights.append(int(run[-1]))
                    break

    if central_lefts and central_rights:
        hip_x0 = max(hip_x0, int(np.min(central_lefts)))
        hip_x1 = min(hip_x1, int(np.max(central_rights)))

    hip_x0 = max(28, min(40, hip_x0))
    hip_x1 = max(56, min(68, hip_x1))
    return hip_x0, hip_x1


def derive_cell_region(
    base_cell: np.ndarray,
    presentation: str,
    row: int,
    col: int,
    idle_head_top_y: Optional[int] = None,
    overlap_px: int = 2,
) -> Dict[str, Any]:
    """Derive per-cell body-region landmarks from a single 96x144 base cell."""
    masks = _classify_base_garments(base_cell, presentation, row)
    alpha = masks["alpha"]
    ys, _xs = np.where(alpha)
    if len(ys) == 0:
        raise ValueError(f"Base sheet cell ({row}, {col}) for {presentation} is empty")

    head_top_y = int(ys.min())
    foot_y = int(ys.max())
    bob = 0 if idle_head_top_y is None else max(0, min(3, head_top_y - idle_head_top_y))

    # Neck line: y ≈ 47-50 (+ walk bob), just below chin (art-spec.md §3.2)
    neck_lo = 47 + bob
    neck_hi = min(54, 50 + bob)
    widths = {y: int(alpha[y].sum()) for y in range(neck_lo, neck_hi + 1)}
    narrow_y = min(widths, key=lambda y: (widths[y], abs(y - (49 + bob))))

    face_ys = np.where(masks["face"])[0]
    if row < 2 and len(face_ys) > 0:
        chin_y = int(np.percentile(face_ys, 97))
        neck_y = int(round((chin_y + 1 + narrow_y) / 2.0))
    else:
        neck_y = narrow_y
    neck_y = max(neck_lo, min(neck_hi, neck_y))

    # Waist line: male y ≈ 90 (+ bob), female y ≈ 86-88 (+ bob) (art-spec.md §3.2)
    if presentation == "male":
        waist_lo, waist_hi, prior_waist = 89 + bob, 92 + bob, 90 + bob
    else:
        waist_lo, waist_hi, prior_waist = 86 + bob, 88 + bob, 87 + bob

    center_top_ys = np.where(masks["top"][:, 36:60])[0]
    center_bot_ys = np.where(masks["bottom"][:, 36:60])[0]
    if len(center_top_ys) > 10 and len(center_bot_ys) > 10:
        top_hem = float(np.percentile(center_top_ys, 95))
        bot_top = float(np.percentile(center_bot_ys, 5))
        measured_waist = int(round((top_hem + bot_top) * 0.5))
        waist_y = max(waist_lo, min(waist_hi, measured_waist))
    else:
        waist_y = prior_waist

    hip_x0, hip_x1 = _find_central_hip_bounds(alpha, masks["bottom"], waist_y)
    left_arm_max_x = hip_x0 - 1
    right_arm_min_x = hip_x1 + 1

    # Hand bottom y in outer columns (excluding bottom garment pixels so flared skirts don't trigger)
    outer_cols = np.zeros(CELL_W, dtype=bool)
    outer_cols[: left_arm_max_x + 1] = True
    outer_cols[right_arm_min_x:] = True
    non_bottom_fg = alpha & (~masks["bottom"])
    hand_zone = non_bottom_fg[80:104, :][:, outer_cols]
    hand_ys = np.where(hand_zone)[0]
    if len(hand_ys) > 0:
        hand_bottom_y = max(96, min(102, 80 + int(hand_ys.max())))
    else:
        hand_bottom_y = min(101, max(98, waist_y + 10))

    # Shoe top y
    shoe_ys = np.where(masks["shoes"])[0]
    if len(shoe_ys) > 5:
        shoe_top_y = int(np.percentile(shoe_ys, 5))
    else:
        shoe_top_y = 122 if presentation == "male" else 118

    # Face bounding box on front rows strictly above neck_y (for validation)
    face_box: Optional[List[int]] = None
    if row < 2:
        fys, fxs = np.where(masks["face"])
        if len(fxs) > 10:
            fx0 = max(32, int(fxs.min()))
            fx1 = min(64, int(fxs.max()) + 1)
            fy0 = max(24, int(fys.min()))
            fy1 = min(neck_y - 1, int(fys.max()) + 1)
            if fy1 > fy0 + 4 and fx1 > fx0 + 4:
                face_box = [fx0, fy0, fx1, fy1]
        if face_box is None:
            face_box = [38, 28 + bob, 58, max(38 + bob, neck_y - 2)]

    return {
        "row": row,
        "col": col,
        "direction": ROW_NAMES[row],
        "frame": COL_NAMES[col],
        "headTopY": head_top_y,
        "neckY": neck_y,
        "waistY": waist_y,
        "handBottomY": hand_bottom_y,
        "hipX": [hip_x0, hip_x1],
        "leftArmMaxX": left_arm_max_x,
        "rightArmMinX": right_arm_min_x,
        "shoeTopY": shoe_top_y,
        "footY": foot_y,
        "faceBox": face_box,
        "overlapPx": overlap_px,
    }


def derive_regions_from_base_sheets(
    male_base_path: Optional[Path] = None,
    female_base_path: Optional[Path] = None,
    overlap_px: int = 2,
    repo_root: Path = REPO_ROOT,
) -> Dict[str, Any]:
    """Derive per-presentation, per-cell region definitions from male & female base sheets."""
    paths = {
        "male": male_base_path or default_base_sheet_path("male", repo_root),
        "female": female_base_path or default_base_sheet_path("female", repo_root),
    }

    presentations: Dict[str, Any] = {}
    for pres in VALID_PRESENTATIONS:
        sheet_path = paths[pres]
        with Image.open(sheet_path) as im:
            arr = to_rgba_array(im)
        if arr.shape[:2] != (SHEET_H, SHEET_W):
            raise ValueError(
                f"Base sheet {sheet_path} must be {SHEET_W}x{SHEET_H}, "
                f"got {arr.shape[1]}x{arr.shape[0]}"
            )

        cells: List[Dict[str, Any]] = []
        for row in range(ROWS):
            idle_cell = get_cell(arr, row, 0)
            idle_ys = np.where(idle_cell[..., 3] > 32)[0]
            idle_top = int(idle_ys.min()) if len(idle_ys) > 0 else 11
            for col in range(COLS):
                cell = get_cell(arr, row, col)
                cells.append(
                    derive_cell_region(
                        cell,
                        presentation=pres,
                        row=row,
                        col=col,
                        idle_head_top_y=idle_top,
                        overlap_px=overlap_px,
                    )
                )

        try:
            rel_base = sheet_path.resolve().relative_to(repo_root.resolve()).as_posix()
        except ValueError:
            rel_base = sheet_path.name

        presentations[pres] = {
            "baseSheet": rel_base,
            "cells": cells,
        }

    return {
        "version": 1,
        "grid": {
            "cellWidth": CELL_W,
            "cellHeight": CELL_H,
            "cols": COLS,
            "rows": ROWS,
            "footAnchor": [FOOT_ANCHOR_X, FOOT_ANCHOR_Y],
            "footBaselineRow": FOOT_BASELINE_ROW,
        },
        "defaultOverlapPx": overlap_px,
        "presentations": presentations,
    }


def _dump_with_inline_spans(data: Dict[str, Any], indent: int) -> str:
    """JSON with each cell's head landmarks on one line, so the file stays reviewable."""
    text = json.dumps(data, indent=indent, ensure_ascii=False)
    return re.sub(
        r'("head(?:Spans|Shift)": )(\[[\[\]\d,\s-]*\])',
        lambda match: match.group(1) + json.dumps(json.loads(match.group(2))),
        text,
    )


def save_regions(regions: Dict[str, Any], path: Path = DEFAULT_REGIONS_PATH) -> Path:
    """Write derived regions JSON to disk."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(_dump_with_inline_spans(regions, 2) + "\n", encoding="utf-8")
    return path


# Cell fields the runtime compositor needs to rebuild the erase masks.
RUNTIME_CELL_KEYS = (
    "row",
    "col",
    "neckY",
    "waistY",
    "handBottomY",
    "leftArmMaxX",
    "rightArmMinX",
    "shoeTopY",
    "footY",
    "overlapPx",
    "headShift",
    "headSpans",
)


def save_runtime_regions(
    regions: Dict[str, Any], path: Path = DEFAULT_RUNTIME_REGIONS_PATH
) -> Path:
    """Write the subset of the regions that the runtime compositor reads."""
    runtime = {
        "version": regions["version"],
        "cellWidth": CELL_W,
        "cellHeight": CELL_H,
        "presentations": {
            presentation: [
                {key: cell[key] for key in RUNTIME_CELL_KEYS} for cell in entry["cells"]
            ]
            for presentation, entry in regions["presentations"].items()
        },
    }
    path.write_text(_dump_with_inline_spans(runtime, 1) + "\n", encoding="utf-8")
    return path


def load_regions(path: Path = DEFAULT_REGIONS_PATH) -> Dict[str, Any]:
    """Load regions JSON, deriving and saving it from base sheets if missing."""
    if not path.exists():
        regions = derive_regions_from_base_sheets()
        save_regions(regions, path)
        return regions
    return json.loads(path.read_text(encoding="utf-8"))


def get_cell_region(
    regions: Dict[str, Any],
    presentation: str,
    row: int,
    col: int,
) -> Dict[str, Any]:
    """Fetch the region entry for (presentation, row, col)."""
    pres_data = regions["presentations"][presentation]
    for entry in pres_data["cells"]:
        if entry["row"] == row and entry["col"] == col:
            return entry
    raise KeyError(f"Missing region entry for presentation={presentation}, row={row}, col={col}")


def build_cell_region_mask(
    cell_region: Dict[str, Any],
    slot: str,
    *,
    overlap_px: Optional[int] = None,
    over_waist: int = 0,
    extend_below: int = 0,
) -> np.ndarray:
    """Build a (144, 96) boolean mask for geometric slots (`top`, `bottom`, `shoes`).

    Overlap math at the waist boundary (`waistY`):
      - `top_over = overlap // 2`
      - `bot_over = overlap - top_over`
      - `top` spans `[neckY - overlap, waistY + top_over + extend_below)` plus outer
        hand columns down to `handBottomY + top_over`.
      - `bottom` spans `[waistY - bot_over - over_waist, footY + 2)` excluding outer
        hand columns (`x <= leftArmMaxX` or `x >= rightArmMinX`) for `y <= handBottomY`.
      - In the torso/hip columns, `top` and `bottom` overlap by exactly `overlap` rows
        (`[waistY - bot_over, waistY + top_over)`) with zero seam gap.
    """
    overlap = int(cell_region.get("overlapPx", 2) if overlap_px is None else overlap_px)
    overlap = max(0, overlap)
    top_over = overlap // 2
    bot_over = overlap - top_over

    neck_y = int(cell_region["neckY"])
    waist_y = int(cell_region["waistY"])
    hand_bottom_y = int(cell_region["handBottomY"])
    left_arm_max_x = int(cell_region["leftArmMaxX"])
    right_arm_min_x = int(cell_region["rightArmMinX"])
    shoe_top_y = int(cell_region["shoeTopY"])
    foot_y = int(cell_region["footY"])

    yy, xx = np.indices((CELL_H, CELL_W))

    if slot == "top":
        y_start = max(0, neck_y - overlap)
        y_end = min(CELL_H, waist_y + top_over + max(0, extend_below))
        torso = (yy >= y_start) & (yy < y_end)
        arm_y_end = min(CELL_H - 1, hand_bottom_y + top_over)
        outer_hands = (
            (yy >= y_start)
            & (yy <= arm_y_end)
            & ((xx <= left_arm_max_x + top_over) | (xx >= right_arm_min_x - top_over))
        )
        return torso | outer_hands

    if slot == "bottom":
        y_start = max(max(0, neck_y - overlap), waist_y - bot_over - max(0, over_waist))
        y_end = min(CELL_H, foot_y + 2)
        base_band = (yy >= y_start) & (yy < y_end)
        outer_hand_excl = (yy <= hand_bottom_y) & (
            (xx <= left_arm_max_x) | (xx >= right_arm_min_x)
        )
        return base_band & (~outer_hand_excl)

    if slot == "shoes":
        y_start = max(0, shoe_top_y - overlap)
        y_end = min(CELL_H, foot_y + 2)
        return (yy >= y_start) & (yy < y_end)

    raise ValueError(f"build_cell_region_mask does not apply to slot {slot!r}")


def _classify_hair_pixels(
    cell: np.ndarray,
    presentation: str,
    row: int,
    cell_region: Dict[str, Any],
) -> np.ndarray:
    """Identify hair-colored pixels in a 96x144 cell (handles brown + arbitrary dyed hair)."""
    alpha = cell[..., 3] > 32
    h, s, l = rgb_to_hsl_numpy(cell[..., :3])
    yy, xx = np.indices((CELL_H, CELL_W))
    is_back = row >= 2
    neck_y = int(cell_region["neckY"])

    # Exclude front face box so eyes/brows/mouth/skin are never classified as hair
    in_front_face = np.zeros((CELL_H, CELL_W), dtype=bool)
    face_box = cell_region.get("faceBox")
    if not is_back and face_box is not None:
        fx0, fy0, fx1, fy1 = face_box
        in_front_face[fy0:fy1, fx0:fx1] = True
    if not is_back:
        # Also protect central front neck/chin shadow
        in_front_face |= (yy >= neck_y - 4) & (yy <= neck_y + 5) & (xx >= 40) & (xx <= 56)

    # Calibrated NB3 hair classifier (mirrors src/engine/nb3OutfitRecolor.ts)
    hair_max_y = 78 if is_back else 72
    if presentation == "male":
        nb3_hair = (
            alpha
            & (yy >= 2)
            & (yy <= hair_max_y)
            & (~in_front_face)
            & hue_in_range(h, 330.0, 32.0)
            & (s >= 0.18)
            & (l >= 0.175)
            & (l <= 0.58)
        )
    else:
        in_front_chest = (
            (not is_back)
            & (yy >= 52)
            & (xx >= 35)
            & (xx <= 61)
            & (h >= 20.0)
            & (s < 0.32)
        )
        base_brown = (
            hue_in_range(h, 338.0, 25.0)
            & (s >= 0.22)
            & (l >= 0.175)
            & (l <= 0.58)
            & (~in_front_chest)
        )
        copper_hi = (
            (yy <= 66)
            & hue_in_range(h, 12.0, 23.0)
            & (s >= 0.34)
            & (l >= 0.50)
            & (l <= 0.65)
            & (is_back | (yy <= 28) | (xx <= 35) | (xx >= 60))
        )
        nb3_hair = alpha & (yy >= 2) & (yy <= hair_max_y) & (~in_front_face) & (base_brown | copper_hi)

    # Adaptive crown-color matcher only for non-brown hairstyles (blonde/black/dyed)
    # where standard NB3 brown-hair rules do not already cover the crown.
    head_top = int(cell_region.get("headTopY", 10))
    crown_band = alpha & (yy >= max(0, head_top)) & (yy <= min(28, head_top + 16)) & (l >= 0.16)
    adaptive_hair = np.zeros((CELL_H, CELL_W), dtype=bool)
    crown_count = int(np.count_nonzero(crown_band))
    if crown_count >= 12:
        nb3_crown_coverage = float(np.count_nonzero(nb3_hair & crown_band)) / float(crown_count)
        if nb3_crown_coverage < 0.45:
            crown_rgb = cell[..., :3][crown_band].astype(np.float32)
            med_rgb = np.median(crown_rgb, axis=0)
            med_l = float(np.median(l[crown_band]))
            dist = np.linalg.norm(
                cell[..., :3].astype(np.float32) - med_rgb[None, None, :], axis=-1
            )
            adaptive_hair = (
                alpha
                & (yy >= 2)
                & (yy <= hair_max_y)
                & (~in_front_face)
                & (dist <= 44.0)
                & (np.abs(l - med_l) <= 0.24)
            )

    return nb3_hair | adaptive_hair


def _count_neighbors_4(mask: np.ndarray) -> np.ndarray:
    """Count 4-connected True neighbors for each pixel in a 2D boolean mask."""
    m = mask.astype(np.uint8)
    counts = np.zeros_like(m)
    counts[1:, :] += m[:-1, :]
    counts[:-1, :] += m[1:, :]
    counts[:, 1:] += m[:, :-1]
    counts[:, :-1] += m[:, 1:]
    return counts


def _extract_hair_component_mask(
    cell: np.ndarray,
    presentation: str,
    row: int,
    cell_region: Dict[str, Any],
) -> np.ndarray:
    """Connected hair mass touching above the neck line, plus its 1 px dark outline."""
    alpha = cell[..., 3] > 32
    _h, _s, l = rgb_to_hsl_numpy(cell[..., :3])
    yy, _xx = np.indices((CELL_H, CELL_W))
    neck_y = int(cell_region["neckY"])

    hair_cand = _classify_hair_pixels(cell, presentation, row, cell_region)
    # Include only interior dark hair creases bordered on >=2 sides by hair pixels
    # (prevents creeping along exterior garment/sleeve outlines touching hair tips).
    hair_neighbors = _count_neighbors_4(hair_cand)
    dark_interior = alpha & (l < 0.24) & (yy <= (78 if row >= 2 else 72)) & (hair_neighbors >= 2)
    hair_plus_crease = hair_cand | dark_interior

    # Keep only components connected to the hair mass above the neck line
    seeds = hair_cand & (yy < neck_y + 2)
    connected = flood_fill_mask(hair_plus_crease, seeds, connectivity=8)

    # Add crisp 1 px dark outline strictly adjacent to connected hair (excluding face interior)
    in_face = np.zeros((CELL_H, CELL_W), dtype=bool)
    if row < 2 and cell_region.get("faceBox") is not None:
        fx0, fy0, fx1, fy1 = cell_region["faceBox"]
        in_face[fy0:fy1, fx0:fx1] = True
    outline = dilate_4(connected) & (~connected) & alpha & (l < 0.28) & (~in_face)
    return connected | outline


def _drop_garment_seams(hair: np.ndarray, neck_y: int) -> np.ndarray:
    """Remove the donor garment's collar and shoulder seams from a hair component.

    Their brown lines touch the hair and share its color, but are only a pixel or two
    wide, while a strand of hair on the shoulders is part of a thicker lock.
    """
    yy = np.indices(hair.shape)[0]
    locks = binary_open(hair, connectivity=8) | (hair & (yy < neck_y - 2))
    return hair & dilate_8(locks, 1)


ACCESSORY_ROIS = ("eyes", "head", "neck", "shoulder", "torso", "jewelry", "full")
ACCESSORY_EXTRACTIONS = (
    "diff",
    "hat",
    "headset",
    "scarf",
    "camera",
    "ukulele",
    "held",
    "headwear",
    "eyewear",
    "jewelry",
)


def accessory_roi_mask(cell_region: Dict[str, Any], roi: str) -> np.ndarray:
    """Boolean (144, 96) mask limiting accessory diff extraction to one body zone.

    - "eyes": narrow band across the eyes and ears (glasses, sunglasses). Excludes the
      forehead, hairline and lower face, where redraw differences would otherwise leak
      into the accessory.
    - "head": rows above the neck line plus a small margin (glasses, hats, headbands, visors).
    - "neck": from just below the chin to just below the waist (scarves and other neckwear).
    - "shoulder": from beside the head down to the hips (back-slung instruments and equipment).
    - "torso": from just above the neck line down to the feet (bags, held items).
    - "jewelry": ears, neck and upper chest (studs, drop earrings, chains, pendants),
      excluding the hair crown above the ears and the lower torso, waist and legs.
    - "full": the whole cell (default, unchanged behaviour).

    The head and torso zones overlap by a few rows around the neck so a scarf or
    necklace sitting on the neck line is never cut by the zone boundary.
    """
    if roi not in ACCESSORY_ROIS:
        raise ValueError(f"Unsupported accessory roi {roi!r}; expected one of {ACCESSORY_ROIS}")
    mask = np.ones((CELL_H, CELL_W), dtype=bool)
    if roi == "full":
        return mask
    yy = np.indices((CELL_H, CELL_W))[0]
    neck_y = int(cell_region["neckY"])
    overlap = max(2, int(cell_region.get("overlapPx", 2)))
    if roi == "eyes":
        return (yy >= max(0, neck_y - 16)) & (yy <= neck_y - 4)
    if roi == "head":
        return yy < neck_y + overlap + 2
    if roi == "neck":
        return (yy >= max(0, neck_y - 6)) & (yy < int(cell_region["waistY"]) + 8)
    if roi == "jewelry":
        y_end = max(neck_y + 12, int(cell_region["waistY"]) - 6)
        return (yy >= max(0, neck_y - 16)) & (yy < y_end)
    if roi == "shoulder":
        region = (yy >= max(0, neck_y - 23)) & (yy < int(cell_region["waistY"]) + 14)
        face = cell_region.get("faceBox")
        if face:
            x0, y0, x1, y1 = (int(v) for v in face)
            xx = np.indices((CELL_H, CELL_W))[1]
            region &= ~((xx >= x0) & (xx <= x1) & (yy >= y0) & (yy < min(y1, neck_y - 2)))
        return region
    return yy >= max(0, neck_y - overlap - 2)


HELD_MATCH_RADIUS = 2
HELD_MATCH_DISTANCE = 30.0
HELD_MIN_UNEXPLAINED_PIXELS = 20
HELD_MIN_UNEXPLAINED_SHARE = 0.5
HELD_SHARE_MIN_UNEXPLAINED_PIXELS = 12
# Eyewear temple arms sit against hair and are partly explained by it at the held
# default of 30. A tighter distance keeps those arms while still dropping detached
# redrawn hair fragments, whose pixels stay within this distance of the hair.
EYEWEAR_MATCH_DISTANCE = 18.0
EYEWEAR_HIGH_DELTA = 32.0
EYEWEAR_LOW_DELTA = 22.0

# Thin jewelry (ear studs, chains, pendants) uses dual-threshold hysteresis seeded
# from high-delta unexplained cores so weak-delta chain/pearl links over light
# clothing stay connected while unrelated body/hair redraw jitter is rejected.
JEWELRY_HIGH_DELTA = 44.0
JEWELRY_LOW_DELTA = 18.0
JEWELRY_STRONG_LOCAL_DISTANCE = 28.0
JEWELRY_WEAK_LOCAL_DISTANCE = 16.0
JEWELRY_PALETTE_BRIDGE_LOCAL_DISTANCE = 10.0
JEWELRY_PALETTE_MATCH_DISTANCE = 22.0
JEWELRY_MIN_STRONG_PIXELS = 3
JEWELRY_MIN_COMPONENT_PIXELS = 4


def _shift_cell(img: np.ndarray, dy: int, dx: int) -> np.ndarray:
    """Translate a cell by (dy, dx), filling vacated pixels with transparent black."""
    out = np.zeros_like(img)
    h, w = img.shape[:2]
    ys_dst = slice(max(0, dy), min(h, h + dy))
    ys_src = slice(max(0, -dy), min(h, h - dy))
    xs_dst = slice(max(0, dx), min(w, w + dx))
    xs_src = slice(max(0, -dx), min(w, w - dx))
    out[ys_dst, xs_dst] = img[ys_src, xs_src]
    return out


def _local_base_distance(patch_cell: np.ndarray, base_cell: np.ndarray, radius: int) -> np.ndarray:
    """Distance from each patch pixel to the closest opaque base pixel within radius.

    A small neighbourhood absorbs the 1-2 px local redraw that Gemini applies to
    hair, hands and shoes, so a redrawn body pixel still counts as explained by
    the base even though it no longer matches the base pixel at the same spot.
    """
    patch_rgb = patch_cell[..., :3].astype(np.float32)
    best = np.full(patch_cell.shape[:2], np.inf, dtype=np.float32)
    for dy in range(-radius, radius + 1):
        for dx in range(-radius, radius + 1):
            shifted = _shift_cell(base_cell, dy, dx)
            dist = np.linalg.norm(patch_rgb - shifted[..., :3].astype(np.float32), axis=-1)
            dist = np.where(shifted[..., 3] > 64, dist, np.inf)
            best = np.minimum(best, dist)
    return best


def clean_held_accessory_cell(
    patch_cell: np.ndarray,
    base_cell: np.ndarray,
    *,
    radius: int = HELD_MATCH_RADIUS,
    match_distance: float = HELD_MATCH_DISTANCE,
    min_unexplained_pixels: int = HELD_MIN_UNEXPLAINED_PIXELS,
    min_unexplained_share: float = HELD_MIN_UNEXPLAINED_SHARE,
    share_min_unexplained_pixels: int = HELD_SHARE_MIN_UNEXPLAINED_PIXELS,
) -> np.ndarray:
    """Drop body fragments that a pixel diff keeps in a hand-held or hip accessory patch.

    Gemini redraws hair strands, hands and shoes slightly even when the pose is
    registered exactly, and the pixel diff then keeps those redrawn body pixels as
    stray fragments. Those fragments form their own connected components whose
    pixels are almost all explained by nearby base pixels. A real accessory, and
    the hand holding it, is mostly unexplained.

    A component is kept when its unexplained pixel count reaches
    min_unexplained_pixels, or when its unexplained share reaches
    min_unexplained_share and it still has at least share_min_unexplained_pixels
    unexplained pixels. The count rule keeps a bag or strap piece that shares
    colours with the clothes behind it, and the share rule keeps a small but
    clearly new piece. The kept component includes the gripping hand, which is
    drawn above the sleeve.
    """
    patch = to_rgba_array(patch_cell)
    base = to_rgba_array(base_cell)
    mask = patch[..., 3] > 0
    if not np.any(mask):
        return np.zeros_like(patch)
    explained = mask & (_local_base_distance(patch, base, radius) < match_distance)
    labels, sizes = connected_components(mask, connectivity=8)
    keep = np.zeros_like(mask)
    for label in range(1, len(sizes)):
        component = labels == label
        unexplained = int(np.count_nonzero(component & ~explained))
        share = unexplained / float(sizes[label])
        if unexplained >= min_unexplained_pixels or (
            unexplained >= share_min_unexplained_pixels and share >= min_unexplained_share
        ):
            keep |= component
    out = np.zeros_like(patch)
    out[keep] = patch[keep]
    return out


def drop_small_islands_cell(cell: np.ndarray, min_pixels: int) -> np.ndarray:
    """Drop 8-connected opaque islands smaller than `min_pixels` from one cell.

    Opt-in post-cleanup for items whose diff and donor separation leave small
    detached fragments (for example trouser specks or a neck crumb above a
    collar band). When `min_pixels <= 1`, the cell is returned unchanged.
    """
    if min_pixels < 0:
        raise ValueError(f"min_pixels must be >= 0, got {min_pixels}")
    arr = to_rgba_array(cell)
    if min_pixels <= 1:
        return arr.copy()
    keep = remove_small_components(arr[..., 3] > 0, min_size=min_pixels, connectivity=8)
    out = np.zeros_like(arr)
    out[keep] = arr[keep]
    return out


def drop_small_islands_sheet(
    sheet: Image.Image | np.ndarray,
    min_pixels: int,
) -> Image.Image:
    """Drop 8-connected opaque islands smaller than `min_pixels` per cell across a 4x3 sheet."""
    if min_pixels < 0:
        raise ValueError(f"min_pixels must be >= 0, got {min_pixels}")
    arr = to_rgba_array(sheet)
    if arr.shape[:2] != (SHEET_H, SHEET_W):
        raise ValueError(
            f"Expected {SHEET_W}x{SHEET_H} sheet, got {arr.shape[1]}x{arr.shape[0]}"
        )
    if min_pixels <= 1:
        return Image.fromarray(arr.copy(), mode="RGBA")
    out = np.zeros_like(arr)
    for row in range(ROWS):
        for col in range(COLS):
            set_cell(
                out,
                row,
                col,
                drop_small_islands_cell(get_cell(arr, row, col), min_pixels),
            )
    return Image.fromarray(out, mode="RGBA")


def extract_accessory_cell(
    reg_cell: np.ndarray,
    base_cell: np.ndarray,
    *,
    alpha_delta_thresh: int = 40,
    color_delta_thresh: float = 38.0,
    min_component_pixels: int = 6,
    roi_mask: Optional[np.ndarray] = None,
) -> np.ndarray:
    """Extract an accessory patch from a registered cell by diffing against the base cell.

    Uses pure-NumPy alpha + color delta thresholding, silhouette-edge jitter
    suppression, connected-component speckle removal, and 1 px outline recovery
    so thin frames (glasses) and solid props (beret, headset, scarf, cup) are
    preserved cleanly with their dark outlines.
    """
    reg = to_rgba_array(reg_cell)
    base = to_rgba_array(base_cell)

    reg_a = reg[..., 3].astype(np.int16)
    base_a = base[..., 3].astype(np.int16)
    reg_rgb = reg[..., :3].astype(np.float32)
    base_rgb = base[..., :3].astype(np.float32)

    # 1. Silhouette additions where base was transparent or significantly less opaque
    added_alpha = (reg_a > 96) & ((reg_a - base_a) >= alpha_delta_thresh) & (base_a <= 64)

    # 2. Color deltas on mutually visible pixels
    both_visible = (reg_a > 96) & (base_a > 64)
    rgb_dist = np.linalg.norm(reg_rgb - base_rgb, axis=-1)
    color_changed = both_visible & (rgb_dist >= color_delta_thresh)

    # Suppress isolated 1 px body-silhouette redraw jitter along the base outer rim
    base_fg = base_a > 32
    base_rim = base_fg & (~erode_4(base_fg))
    strong_interior = (color_changed & (~base_rim)) | added_alpha
    rim_keep = base_rim & color_changed & (
        (rgb_dist >= color_delta_thresh * 1.45) | dilate_4(strong_interior)
    )
    raw_diff = strong_interior | rim_keep

    # 3. Pure-NumPy morphological cleanup: close tiny 1px pinholes only where visibly altered,
    #    then remove isolated speckles smaller than min_component_pixels (keeps thin 1px rims).
    soft_support = added_alpha | (both_visible & (rgb_dist >= color_delta_thresh * 0.55))
    closed = binary_close(raw_diff, connectivity=4, iterations=1) & soft_support
    cleaned = remove_small_components(raw_diff | closed, min_size=min_component_pixels, connectivity=8)
    if roi_mask is not None:
        cleaned = cleaned & roi_mask

    if not np.any(cleaned):
        return np.zeros_like(reg)

    # 4. Recover 1 px accessory outline touching cleaned pixels
    _h, _s, l = rgb_to_hsl_numpy(reg[..., :3])
    neighbor = dilate_4(cleaned) & (~cleaned) & (reg_a > 64)
    outline_support = (l < 0.30) | (rgb_dist >= color_delta_thresh * 0.65) | added_alpha
    final_mask = cleaned | (neighbor & outline_support)
    if roi_mask is not None:
        final_mask = final_mask & roi_mask

    out = np.zeros_like(reg)
    out[final_mask] = reg[final_mask]
    return out


def extract_eyewear_cell(
    reg_cell: np.ndarray,
    base_cell: np.ndarray,
    *,
    alpha_delta_thresh: int = 40,
    match_distance: float = EYEWEAR_MATCH_DISTANCE,
    roi_mask: Optional[np.ndarray] = None,
) -> np.ndarray:
    """Extract eyewear (frames, lenses, thin back-view temple arms) without hair/ear fringes.

    Diffing blindly and dilating into dark pixels fuses nearby redrawn hair strands and
    ear/cheek outlines onto the glasses component. Instead, seed strictly from pixels
    unexplained by nearby base pixels (`_local_base_distance >= match_distance`) or
    added silhouette, bridge thin 1-2 px temple arms via hysteresis, and add only 1 px
    dark frame rims that did not already exist as dark outlines on the base cell.
    """
    reg = to_rgba_array(reg_cell)
    base = to_rgba_array(base_cell)
    roi = np.ones((CELL_H, CELL_W), dtype=bool) if roi_mask is None else np.asarray(roi_mask, dtype=bool)

    reg_a = reg[..., 3].astype(np.int16)
    base_a = base[..., 3].astype(np.int16)
    reg_rgb = reg[..., :3].astype(np.float32)
    base_rgb = base[..., :3].astype(np.float32)

    added_alpha = (reg_a > 96) & ((reg_a - base_a) >= alpha_delta_thresh) & (base_a <= 64)
    both_visible = (reg_a > 96) & (base_a > 64)
    rgb_dist = np.linalg.norm(reg_rgb - base_rgb, axis=-1)
    local_dist = _local_base_distance(reg, base, HELD_MATCH_RADIUS)

    # Strong unexplained pixels (frames, lenses, overhanging rims, temple arms)
    strong = roi & (
        added_alpha
        | (both_visible & (rgb_dist >= EYEWEAR_HIGH_DELTA) & (local_dist >= match_distance))
    )
    # Weak hysteresis support keeps thin 1-2 px temple arms intact without pulling hair redraws.
    # Also bridge high-direct-delta pixels matching the learned frame/lens palette where brown
    # hair 2 px away slightly lowers local_dist just below match_distance.
    _h, _s, reg_l = rgb_to_hsl_numpy(reg[..., :3])
    weak = roi & both_visible & (rgb_dist >= EYEWEAR_LOW_DELTA) & (local_dist >= match_distance)
    non_dark_strong = strong & (reg_l >= 0.28)
    if np.any(non_dark_strong):
        core_palette = _palette(reg[non_dark_strong], 24)
        to_core = _nearest_color_distance(reg[..., :3], core_palette)
        weak = weak | (
            roi
            & both_visible
            & (reg_l >= 0.28)
            & (rgb_dist >= 40.0)
            & (local_dist >= match_distance * 0.75)
            & (to_core <= 18.0)
        )
    core = flood_fill_mask(strong | weak, strong, connectivity=8)
    # Close 1 px concave pinholes inside frames/lenses only where visibly altered
    soft_support = roi & (added_alpha | (both_visible & (rgb_dist >= EYEWEAR_LOW_DELTA)))
    core = core | (binary_close(core, connectivity=4, iterations=1) & soft_support)
    core = remove_small_components(core, min_size=3, connectivity=8)
    if not np.any(core):
        return np.zeros_like(reg)

    # Recover crisp 1 px dark frame rim without grabbing pre-existing dark hair/ear outlines
    _bh, _bs, base_l = rgb_to_hsl_numpy(base[..., :3])
    neighbor = dilate_4(core) & (~core) & roi & (reg_a > 64)
    new_dark_rim = (
        (reg_l < 0.28)
        & ((base_a <= 64) | (base_l >= 0.30))
        & (added_alpha | (rgb_dist >= 28.0))
    )
    unexplained_edge = (local_dist >= match_distance) & (
        added_alpha | (rgb_dist >= EYEWEAR_LOW_DELTA)
    )
    final_mask = core | (neighbor & (new_dark_rim | unexplained_edge))

    candidate = np.zeros_like(reg)
    candidate[final_mask] = reg[final_mask]
    return clean_held_accessory_cell(
        candidate,
        base,
        radius=HELD_MATCH_RADIUS,
        match_distance=match_distance,
    )


def extract_jewelry_cell(
    reg_cell: np.ndarray,
    base_cell: np.ndarray,
    *,
    alpha_delta_thresh: int = 40,
    roi_mask: Optional[np.ndarray] = None,
) -> np.ndarray:
    """Extract thin jewelry (ear studs, 1-2 px chains, pendants) via dual-threshold hysteresis.

    Seeds from high-delta pixels unexplained by the local base neighborhood (rejecting
    1-2 px hair/cardigan/silhouette redraw jitter), then grows 8-connectedly through
    moderate-delta chain/pearl pixels that are unexplained or match the learned core
    jewelry palette. Preserves small high-contrast ear studs and back-view nape links
    while rejecting disconnected body jitter.
    """
    reg = to_rgba_array(reg_cell)
    base = to_rgba_array(base_cell)
    roi = np.ones((CELL_H, CELL_W), dtype=bool) if roi_mask is None else np.asarray(roi_mask, dtype=bool)

    reg_a = reg[..., 3].astype(np.int16)
    base_a = base[..., 3].astype(np.int16)
    reg_rgb = reg[..., :3].astype(np.float32)
    base_rgb = base[..., :3].astype(np.float32)

    added_alpha = (reg_a > 96) & ((reg_a - base_a) >= alpha_delta_thresh) & (base_a <= 64)
    both_visible = (reg_a > 96) & (base_a > 64)
    rgb_dist = np.linalg.norm(reg_rgb - base_rgb, axis=-1)
    local_dist = _local_base_distance(reg, base, HELD_MATCH_RADIUS)
    _h, reg_s, reg_l = rgb_to_hsl_numpy(reg[..., :3])
    _bh, _bs, base_l = rgb_to_hsl_numpy(base[..., :3])

    # Suppress 1 px outer silhouette-rim JPEG chroma shifts (slightly magenta-tinted dark
    # plum/taupe outlines along the character edge) from seeding standalone jewelry cores.
    base_fg = base_a > 32
    base_rim = base_fg & (~erode_4(base_fg))
    rim_zone = base_rim | (dilate_4(base_rim) & (base_a <= 64))
    magenta_tinted_dark = (reg_l < 0.45) & (reg_rgb[..., 2] > reg_rgb[..., 1] + 2.0)
    muted_dark = (reg_l < 0.34) & (reg_s < 0.42)

    # Strong unexplained cores: require local_dist even on added_alpha so 1 px shifted
    # hair/cheek silhouette pixels are rejected while overhanging pearls/gold pass.
    raw_strong = (
        roi
        & (reg_a > 96)
        & (local_dist >= JEWELRY_STRONG_LOCAL_DISTANCE)
        & (~magenta_tinted_dark)
        & (added_alpha | (both_visible & (rgb_dist >= JEWELRY_HIGH_DELTA)))
    )
    interior_strong = raw_strong & (~rim_zone) & (~muted_dark)
    rim_strong = raw_strong & rim_zone & (
        dilate_4(interior_strong)
        | ((~muted_dark) & (reg_l >= 0.42) & (rgb_dist >= JEWELRY_HIGH_DELTA * 1.5))
    )
    strong = interior_strong | rim_strong
    strong = remove_small_components(strong, min_size=JEWELRY_MIN_STRONG_PIXELS, connectivity=8)
    if not np.any(strong):
        return np.zeros_like(reg)

    # Learn luminous or saturated core jewelry colors (e.g. pearl/silver L>=0.65 or
    # gold/gem/bronze S>=0.35) so palette bridging connects thin chains and beads over
    # light clothing without walking down muted midtone clothing seams or chin shadows.
    is_jewelry_tone = (reg_l >= 0.65) | (reg_s >= 0.35)
    palette_seeds = strong & is_jewelry_tone & (reg_l >= 0.32)
    if not np.any(palette_seeds):
        palette_seeds = strong & (reg_l >= 0.32)
    if not np.any(palette_seeds):
        palette_seeds = strong
    core_palette = _palette(reg[palette_seeds], 32)
    to_core = _nearest_color_distance(reg[..., :3], core_palette)

    # Palette-matched weak pixels can bridge across any length of chain/beads; generic
    # non-palette weak pixels are bounded to 1 px around strong cores so muted clothing
    # plackets or chin shadows never grow long tails off the jewelry.
    weak_palette = (
        (rgb_dist >= JEWELRY_LOW_DELTA)
        & (local_dist >= JEWELRY_PALETTE_BRIDGE_LOCAL_DISTANCE)
        & (to_core <= JEWELRY_PALETTE_MATCH_DISTANCE)
        & (reg_l >= 0.30)
        & is_jewelry_tone
        & (~magenta_tinted_dark)
    )
    weak_near_core = (
        dilate_8(strong, 1)
        & (rgb_dist >= 24.0)
        & (local_dist >= JEWELRY_WEAK_LOCAL_DISTANCE)
        & (~magenta_tinted_dark)
    )
    weak = roi & (reg_a > 96) & (
        (added_alpha & (local_dist >= JEWELRY_WEAK_LOCAL_DISTANCE) & (~magenta_tinted_dark))
        | (both_visible & (weak_palette | weak_near_core))
    )

    grown = flood_fill_mask(strong | weak, strong, connectivity=8)
    # Bridge 1 px concave chain/bead gaps without expanding outward into skin or hair
    bridged = (
        binary_close(grown, connectivity=8, iterations=1)
        & (~grown)
        & roi
        & (reg_a > 96)
        & (~magenta_tinted_dark)
        & ((rgb_dist >= 12.0) | (to_core <= JEWELRY_PALETTE_MATCH_DISTANCE))
        & (local_dist >= JEWELRY_PALETTE_BRIDGE_LOCAL_DISTANCE)
    )
    grown = grown | bridged

    # Recover crisp 1 px dark outline strictly where the base was not already dark outline
    neighbor = dilate_4(grown) & (~grown) & roi & (reg_a > 64)
    new_dark_rim = (
        (reg_l < 0.30)
        & (~magenta_tinted_dark)
        & ((base_a <= 64) | (base_l >= 0.30))
        & (rgb_dist >= 26.0)
        & ((local_dist >= JEWELRY_WEAK_LOCAL_DISTANCE) | (_count_neighbors_4(grown) >= 2))
    )
    mask = grown | (neighbor & new_dark_rim)

    # Component filter: preserve small studs and short back-view nape chains while
    # dropping any fragment that lacks bright/colored interior jewelry support.
    unexplained = local_dist >= JEWELRY_WEAK_LOCAL_DISTANCE
    labels, sizes = connected_components(mask, connectivity=8)
    keep = np.zeros_like(mask)
    for label in range(1, len(sizes)):
        if sizes[label] < JEWELRY_MIN_COMPONENT_PIXELS:
            continue
        comp = labels == label
        n_strong = int(np.count_nonzero(comp & strong))
        n_interior_strong = int(np.count_nonzero(comp & interior_strong))
        n_bright = int(np.count_nonzero(comp & (reg_l >= 0.35)))
        n_unexp = int(np.count_nonzero(comp & unexplained))
        if (
            n_strong >= JEWELRY_MIN_STRONG_PIXELS
            and n_interior_strong >= 2
            and n_bright >= 2
            and (n_unexp >= 10 or (n_unexp / float(sizes[label])) >= 0.45)
        ):
            keep |= comp

    out = np.zeros_like(reg)
    out[keep] = reg[keep]
    return out


def _fill_enclosed_holes(mask: np.ndarray) -> np.ndarray:
    """Return mask plus every region enclosed by it."""
    padded = np.pad(mask, 1, mode="constant", constant_values=False)
    seeds = np.zeros_like(padded)
    seeds[0, 0] = True
    outside = flood_fill_mask(~padded, seeds, connectivity=4)
    return (~outside)[1:-1, 1:-1]


def extract_hat_cell(
    reg_cell: np.ndarray,
    cell_region: Dict[str, Any],
    palette_hint: str,
    *,
    roi_mask: Optional[np.ndarray] = None,
) -> np.ndarray:
    """Extract a solid hat on the crown using its own color.

    A hat covers the top of the head, and its color can be close to the hair beneath it,
    so a pixel difference leaves holes. Select the connected region matching the hat's
    palette, keep the component that reaches the crown, and fill its enclosed holes.
    """
    reg = to_rgba_array(reg_cell)
    value = palette_hint.lstrip("#")
    if len(value) != 6:
        raise ValueError(f"Invalid hat palette hint: {palette_hint!r}")
    hint = np.array([[int(value[i : i + 2], 16) for i in (0, 2, 4)]], dtype=np.uint8)
    hh, hs, hl = (float(a[0]) for a in rgb_to_hsl_numpy(hint))
    h, s, l = rgb_to_hsl_numpy(reg[..., :3])
    yy = np.indices((CELL_H, CELL_W))[0]
    crown = yy < int(cell_region["neckY"]) - 6
    if roi_mask is not None:
        crown &= roi_mask
    alpha = reg[..., 3] > 96

    if hs >= 0.15:
        hue_distance = np.abs((h - hh + 180.0) % 360.0 - 180.0)
        color = (hue_distance <= 13.0) & (s >= max(0.15, hs * 0.55)) & (l >= 0.19)
    else:
        color = (s <= 0.22) & (np.abs(l - hl) < 0.25)
    candidates = alpha & crown & color

    # Opening breaks thin connections to similarly colored hair or skin edges.
    opened = binary_open(candidates, connectivity=8, iterations=1)
    labels, sizes = connected_components(opened, connectivity=8)
    out = np.zeros_like(reg)
    if len(sizes) <= 1:
        return out
    top_limit = int(cell_region.get("headTopY", int(cell_region["neckY"]) - 39)) + 8
    best, best_score = 0, -1.0
    for k in range(1, len(sizes)):
        reaches_crown = int(np.where(labels == k)[0].min()) <= top_limit
        score = float(sizes[k]) * (1.0 if reaches_crown else 0.1)
        if score > best_score:
            best, best_score = k, score
    main = labels == best
    mask = dilate_8(main) & candidates
    mask = _fill_enclosed_holes(binary_close(mask, connectivity=8, iterations=2) & alpha)
    mask &= reg[..., 3] > 32
    outline = dilate_8(mask) & ~mask & (reg[..., 3] > 64) & crown & (l < 0.30)
    mask = _fill_enclosed_holes(mask | outline) & (reg[..., 3] > 32) & crown
    out[mask] = reg[mask]
    return out


def clean_headset_cell(extracted: np.ndarray) -> np.ndarray:
    """Remove redraw artifacts from a charcoal headset patch.

    Drops warm hair and skin pixels captured by the difference and keeps only the
    substantial connected parts of the headset (both ear cups and the band).
    """
    out = np.zeros_like(extracted)
    h, s, l = rgb_to_hsl_numpy(extracted[..., :3])
    warm = hue_in_range(h, 5.0, 45.0) & (s > 0.30) & (l > 0.30)
    mask = (extracted[..., 3] > 0) & ~warm
    labels, sizes = connected_components(dilate_8(mask), connectivity=8)
    components = [mask & (labels == k) for k in range(1, len(sizes))]
    if not components:
        return out
    largest = max(int(c.sum()) for c in components)
    for comp in components:
        if int(comp.sum()) >= max(12, largest * 0.12):
            out[comp] = extracted[comp]
    return out


def extract_scarf_cell(
    reg_cell: np.ndarray,
    palette_hint: str,
    *,
    roi_mask: Optional[np.ndarray] = None,
    min_component_pixels: int = 6,
) -> np.ndarray:
    """Extract a scarf by its palette, excluding redrawn hair, hands and clothing.

    The scarf is composited over every top, so its patch must contain only the scarf.
    Separate visible parts are kept because long hair can hide the middle of the wrap.
    """
    reg = to_rgba_array(reg_cell)
    value = palette_hint.lstrip("#")
    if len(value) != 6:
        raise ValueError(f"Invalid scarf palette hint: {palette_hint!r}")
    hint = np.array([[int(value[i : i + 2], 16) for i in (0, 2, 4)]], dtype=np.uint8)
    hh, hs, hl = (float(a[0]) for a in rgb_to_hsl_numpy(hint))
    h, s, l = rgb_to_hsl_numpy(reg[..., :3])
    roi = np.ones((CELL_H, CELL_W), dtype=bool) if roi_mask is None else roi_mask
    alpha = reg[..., 3] > 96
    if hs >= 0.15:
        hue_distance = np.abs((h - hh + 180.0) % 360.0 - 180.0)
        color = (hue_distance <= 28.0) & (s >= max(0.12, hs * 0.4)) & (l >= 0.16)
    else:
        color = (s <= 0.22) & (np.abs(l - hl) < 0.28)
    candidates = remove_small_components(
        alpha & roi & color, min_size=max(1, min_component_pixels), connectivity=8
    )
    mask = binary_close(candidates, connectivity=8, iterations=1) & alpha & roi
    mask |= candidates
    mask = _fill_enclosed_holes(mask) & (reg[..., 3] > 32) & roi
    outline = dilate_8(mask) & ~mask & (reg[..., 3] > 64) & roi
    mask |= outline & ((l < 0.29) | color)
    out = np.zeros_like(reg)
    out[mask] = reg[mask]
    return out


TOP_HEM_SEARCH_PX = 8


def _palette(pixels: np.ndarray, colors: int) -> np.ndarray:
    """Representative colors of a set of RGBA pixels (deterministic median cut)."""
    if len(pixels) == 0:
        return np.zeros((0, 3), dtype=np.float32)
    rgb = pixels[:, :3].astype(np.uint8).reshape(1, -1, 3)
    quantized = Image.fromarray(rgb, mode="RGB").quantize(
        colors=colors, method=Image.Quantize.MEDIANCUT
    )
    used = np.unique(np.asarray(quantized))
    palette = np.asarray(quantized.getpalette(), dtype=np.float32).reshape(-1, 3)
    return palette[used]


def _nearest_color_distance(rgb: np.ndarray, palette: np.ndarray) -> np.ndarray:
    if len(palette) == 0:
        return np.full(rgb.shape[:-1], 1e6, dtype=np.float32)
    delta = rgb.astype(np.float32)[..., None, :] - palette
    return np.sqrt((delta * delta).sum(axis=-1)).min(axis=-1)


def female_skirt_flare_mask(
    cell: np.ndarray,
    row: int,
    cell_region: Dict[str, Any],
) -> np.ndarray:
    """Find female base-skirt pixels inside the outer columns reserved for hands.

    The bottom region excludes those columns to preserve the base hands and sleeves,
    but the base skirt flares into them. A breadth-first search assigns each remaining
    pixel to the nearest upper-body seed (sleeve or hand) or central skirt seed.
    Mirrors clearFemaleSkirtFlare in src/engine/nb3OutfitRecolor.ts.
    """
    h, s, l = rgb_to_hsl_numpy(cell[..., :3])
    overlap = max(0, int(cell_region.get("overlapPx", 2)))
    start = max(0, int(cell_region["waistY"]) - (overlap - overlap // 2))
    end = min(CELL_H - 1, int(cell_region["handBottomY"]))
    left = int(cell_region["leftArmMaxX"])
    right = int(cell_region["rightArmMinX"])
    y_min, y_max = max(0, start - 2), min(CELL_H - 1, end + 1)

    alpha = cell[..., 3] > 0
    yy, xx = np.indices((CELL_H, CELL_W))
    light = alpha & (l >= 0.175)
    hand = light & (yy >= 76) & (yy <= 104) & (
        (hue_in_range(h, 10.0, 28.0) & (
            ((l >= 0.64) & (s >= 0.56)) | ((l >= 0.50) & (s >= 0.46) & (h <= 25.0))
        ))
        | (((xx <= 32) | (xx >= 61)) & hue_in_range(h, 2.0, 27.0) & (l >= 0.36) & (s >= 0.26))
    )
    top = light & (yy >= 46) & (yy <= 92) & (
        ((l >= 0.80) & hue_in_range(h, 24.0, 68.0))
        | (hue_in_range(h, 22.0, 56.0) & (l >= 0.48) & (s <= 0.68))
        | ((yy >= 50) & (yy <= 88) & (l >= 0.66) & (s <= 0.26))
        | (
            (yy >= 52) & (yy <= 90) & hue_in_range(h, 16.0, 44.0)
            & (l >= 0.33) & (l < 0.50) & (s <= 0.38) & (not row >= 2 or yy > 66)
        )
    )
    skirt = (
        light & ~(hand | top)
        & hue_in_range(h, 330.0, 32.0) & (s >= 0.15) & (l <= 0.42)
    )

    owner: Dict[Tuple[int, int], int] = {}
    queue: deque[Tuple[int, int]] = deque()
    bottom_seeds: List[Tuple[int, int]] = []
    for y in range(y_min, y_max + 1):
        for x in range(CELL_W):
            outer = x <= left or x >= right
            if hand[y, x] or top[y, x]:
                owner[(y, x)] = 1
                queue.append((y, x))
            elif skirt[y, x] and not outer and start <= y <= end:
                owner[(y, x)] = 2
                bottom_seeds.append((y, x))
    queue.extend(bottom_seeds)
    while queue:
        y, x = queue.popleft()
        for dy, dx in ((0, -1), (0, 1), (-1, 0), (1, 0)):
            ny, nx = y + dy, x + dx
            if not (y_min <= ny <= y_max and 0 <= nx < CELL_W):
                continue
            if (ny, nx) in owner or not alpha[ny, nx]:
                continue
            if not (nx <= left or nx >= right):
                continue
            owner[(ny, nx)] = owner[(y, x)]
            queue.append((ny, nx))

    mask = np.zeros((CELL_H, CELL_W), dtype=bool)
    for (y, x), value in owner.items():
        if value == 2 and start <= y <= end and (x <= left or x >= right):
            mask[y, x] = True
    return mask


def replace_legacy_top_remnants(
    cell: np.ndarray,
    presentation: str,
    row: int,
    cell_region: Dict[str, Any],
) -> None:
    """Fill remnants of the base top below the waist cut with the bottom beneath them.

    Mirrors replaceLegacyTopRemnants in src/engine/nb3OutfitRecolor.ts.
    """
    source = cell.copy()
    h, s, l = rgb_to_hsl_numpy(source[..., :3])
    alpha = source[..., 3] > 0
    yy, xx = np.indices((CELL_H, CELL_W))
    cls = _classify_base_garments(source, presentation, row)
    if presentation == "male":
        is_top = cls["top"] & alpha
    else:
        back = row >= 2
        hair_max = 74 if back else 66
        hair = np.zeros((CELL_H, CELL_W), dtype=bool)
        hair_zone = (yy <= hair_max) & (yy >= 2)
        chest = (xx >= 35) & (xx <= 61) & (yy >= 52) & (h >= 20) & (s < 0.32)
        if back:
            chest[:] = False
        hair |= hair_zone & hue_in_range(h, 338.0, 25.0) & (s >= 0.24) & (l >= 0.185) & (l <= 0.55) & (~chest)
        highlight = (
            hair_zone & (yy <= 62)
            & (h >= 12.0) & (h <= 23.0)
            & (s >= 0.34) & (l >= 0.52) & (l <= 0.64)
            & (back | (yy <= 28) | (xx <= 34) | (xx >= 61))
        )
        is_top = (
            (yy >= 46) & (yy <= 92)
            & (
                ((l >= 0.80) & hue_in_range(h, 24.0, 68.0))
                | (hue_in_range(h, 22.0, 56.0) & (l >= 0.48) & (s <= 0.68))
                | ((yy >= 50) & (yy <= 88) & (l >= 0.66) & (s <= 0.26))
                | (
                    (yy >= 52) & (yy <= 90) & hue_in_range(h, 16.0, 44.0)
                    & (l >= 0.33) & (l < 0.50) & (s <= 0.38)
                    & (not back or yy > 66)
                )
            )
            & alpha & (l >= 0.175) & (~hair) & (~highlight)
        )
    is_bottom = cls["bottom"] & alpha

    mask = build_cell_region_mask(cell_region, "top")
    start = int(cell_region["waistY"]) + max(0, int(cell_region.get("overlapPx", 2))) // 2
    end = min(CELL_H, start + 9)
    limit = min(CELL_H, start + 14)
    for x in range(CELL_W):
        for y in range(start, end):
            if mask[y, x] or cell[y, x, 3] == 0 or not is_top[y, x]:
                continue
            replacement = None
            for k in range(y + 1, limit):
                if is_bottom[k, x]:
                    replacement = cell[k, x].copy()
                    break
            if replacement is None:
                cell[y, x] = 0
            else:
                cell[y, x] = replacement


def find_top_hem_extension(
    cell: np.ndarray,
    base: np.ndarray,
    cell_region: Dict[str, Any],
    mask: np.ndarray,
    start_y: int,
    *,
    clean_hem: bool = False,
    presentation: Optional[str] = None,
    row: int = 0,
) -> np.ndarray:
    """Continue each torso column below the nominal waist line to the generated top's hem.

    Generated tops rarely end exactly on the base waist line. Cutting them there leaves
    a straight cut edge. This walks downward a few rows per column while the generated
    pixel matches the colors of the generated torso better than the colors of the lower
    body, then includes the dark outline of the hem. Lower-body pixels are never taken,
    so the top can still be combined with any bottom.

    When `clean_hem=True` (opt-in), excludes donor lower-garment pixels and hand skin
    from the torso palette sample and hem walk, and restricts hem-outline termination to
    true dark outlines immediately below top fabric so dark-brown skirts are never pulled
    into the patch.
    """
    extension = np.zeros((CELL_H, CELL_W), dtype=bool)
    limit = min(CELL_H, int(cell_region["shoeTopY"]) - 1, start_y + TOP_HEM_SEARCH_PX)
    if start_y <= 0 or limit <= start_y:
        return extension
    hip = cell_region.get("hipX")
    if hip is not None:
        x0, x1 = int(hip[0]), int(hip[1])
    else:
        x0 = int(cell_region["leftArmMaxX"]) + 1
        x1 = int(cell_region["rightArmMinX"]) - 1
    x0, x1 = max(0, x0 - 1), min(CELL_W - 1, x1 + 1)

    yy, xx = np.indices((CELL_H, CELL_W))
    central = (xx >= x0) & (xx <= x1)
    neck_y = int(cell_region["neckY"])
    waist_y = int(cell_region["waistY"])
    top_sample = (yy >= neck_y + 8) & (yy < waist_y - 5) & central & (cell[..., 3] > 200)
    bottom_band = (yy >= limit) & (yy < min(CELL_H, int(cell_region["shoeTopY"]), limit + 14)) & central

    if not clean_hem:
        top_palette = _palette(cell[top_sample], 40)
        bottom_palette = _palette(
            np.concatenate(
                [cell[bottom_band & (cell[..., 3] > 200)], base[bottom_band & (base[..., 3] > 200)]],
                axis=0,
            ),
            32,
        )
        if len(top_palette) == 0 or len(bottom_palette) == 0:
            return extension

        band = cell[start_y:limit, x0 : x1 + 1, :3]
        to_top = _nearest_color_distance(band, top_palette)
        to_bottom = _nearest_color_distance(band, bottom_palette)
        is_top = (to_top + 12.0 < to_bottom) & (to_top < 70.0)
        luminance = band.astype(np.float32) @ np.array([0.299, 0.587, 0.114], dtype=np.float32)

        for x in range(x0, x1 + 1):
            if not (mask[start_y - 1, x] and cell[start_y - 1, x, 3] > 0):
                continue
            for y in range(start_y, limit):
                if cell[y, x, 3] == 0:
                    break
                if is_top[y - start_y, x - x0]:
                    extension[y, x] = True
                    continue
                if luminance[y - start_y, x - x0] < 85.0:
                    extension[y, x] = True
                break
        return extension & (~mask)

    # Clean-hem opt-in path: prevent donor lower-garment and hand-skin bleed below waist.
    ch, cs, cl = rgb_to_hsl_numpy(cell[..., :3])
    warm_skin = (cell[..., 3] > 128) & hue_in_range(ch, 350.0, 29.0) & (cs >= 0.36) & (cl >= 0.44)
    dark_outline = (cell[..., 3] > 0) & (cl < 0.22)

    if presentation in VALID_PRESENTATIONS:
        base_lower = _classify_base_garments(base, presentation, row)["bottom"]
    else:
        base_lower = bottom_band & (base[..., 3] > 128)
    base_lower_rgb = np.where(dilate_8(base_lower, 1)[..., None], base, 0).astype(np.uint8)
    matches_base_lower = (cell[..., 3] > 0) & (_local_base_distance(cell, base_lower_rgb, 1) < 28.0)

    clean_top_sample = top_sample & (~matches_base_lower) & (~warm_skin) & (~dark_outline)
    if np.count_nonzero(clean_top_sample) < 12:
        clean_top_sample = top_sample & (~matches_base_lower) & (~warm_skin)
    if np.count_nonzero(clean_top_sample) == 0:
        clean_top_sample = top_sample

    bottom_pixels_list = [
        cell[bottom_band & (cell[..., 3] > 200)],
        base[bottom_band & (base[..., 3] > 200)],
    ]
    if np.any(base_lower & (base[..., 3] > 200)):
        bottom_pixels_list.append(base[base_lower & (base[..., 3] > 200)])
    top_palette = _palette(cell[clean_top_sample], 40)
    bottom_palette = _palette(np.concatenate(bottom_pixels_list, axis=0), 32)
    if len(top_palette) == 0 or len(bottom_palette) == 0:
        return extension

    # Evaluate start_y - 1 as well so we only extend columns whose cut pixel is real top fabric.
    eval_y0 = start_y - 1
    band = cell[eval_y0:limit, x0 : x1 + 1, :3]
    to_top = _nearest_color_distance(band, top_palette)
    to_bottom = _nearest_color_distance(band, bottom_palette)
    band_lower = matches_base_lower[eval_y0:limit, x0 : x1 + 1]
    band_skin = warm_skin[eval_y0:limit, x0 : x1 + 1]
    band_dark = dark_outline[eval_y0:limit, x0 : x1 + 1]
    band_l = cl[eval_y0:limit, x0 : x1 + 1]
    band_lum = band.astype(np.float32) @ np.array([0.299, 0.587, 0.114], dtype=np.float32)

    is_top_fabric = (
        (to_top + 12.0 < to_bottom)
        & (to_top < 70.0)
        & (~band_lower)
        & (~band_skin)
        & (~band_dark)
    )
    is_hem_outline = (
        (band_dark | (band_lum < 62.0))
        & (~band_skin)
        & (~(band_lower & (band_l >= 0.19)))
    )

    width = x1 - x0 + 1
    for x in range(x0, x1 + 1):
        xi = x - x0
        if not (mask[start_y - 1, x] and cell[start_y - 1, x, 3] > 0):
            continue
        # Only walk below start_y if the pixel directly above is genuine top fabric,
        # or a vertical dark seam bordered horizontally by top fabric (never extend a
        # column that is already brown skirt, skin, or a horizontal hem outline).
        is_seam_top = (
            band_dark[0, xi]
            and not band_lower[0, xi]
            and (
                (xi > 0 and is_top_fabric[0, xi - 1])
                or (xi + 1 < width and is_top_fabric[0, xi + 1])
            )
        )
        if not (is_top_fabric[0, xi] or is_seam_top):
            continue
        for y in range(start_y, limit):
            yi = y - eval_y0
            if cell[y, x, 3] == 0:
                break
            if is_top_fabric[yi, xi]:
                extension[y, x] = True
                continue
            # Allow continuing through a vertical interior seam between top panels/sleeves
            if (
                is_hem_outline[yi, xi]
                and (
                    (xi > 0 and is_top_fabric[yi, xi - 1])
                    or (xi + 1 < width and is_top_fabric[yi, xi + 1])
                )
            ):
                extension[y, x] = True
                continue
            if is_hem_outline[yi, xi]:
                extension[y, x] = True
            break
    return extension & (~mask)


def extract_region_sheet(
    registered_sheet: Image.Image | np.ndarray,
    presentation: str,
    slot: str,
    *,
    regions: Optional[Dict[str, Any]] = None,
    base_sheet: Optional[Image.Image | np.ndarray] = None,
    overlap_px: Optional[int] = None,
    over_waist: int = 0,
    extend_below: int = 0,
    alpha_delta_thresh: int = 40,
    color_delta_thresh: float = 38.0,
    min_component_pixels: int = 6,
    accessory_roi: str = "full",
    accessory_extraction: str = "diff",
    accessory_palette: Optional[str] = None,
    back_extend_below: Optional[int] = None,
    clean_hem: bool = False,
) -> Image.Image:
    """Extract a slot patch (or full hair sheet) from a registered 288x576 RGBA sheet."""
    if slot not in VALID_EXTRACT_SLOTS:
        raise ValueError(f"Unsupported slot {slot!r}; expected one of {VALID_EXTRACT_SLOTS}")

    reg_arr = to_rgba_array(registered_sheet)
    if reg_arr.shape[:2] != (SHEET_H, SHEET_W):
        raise ValueError(
            f"Expected {SHEET_W}x{SHEET_H} registered sheet, got {reg_arr.shape[1]}x{reg_arr.shape[0]}"
        )

    if slot in ("full_hair_sheet", "hair-sheet"):
        out = reg_arr.copy()
        out[out[..., 3] == 0] = 0
        return Image.fromarray(out, mode="RGBA")

    if slot == "accessory":
        if base_sheet is None:
            raise ValueError("base_sheet is required for accessory diff extraction")
        base_arr = to_rgba_array(base_sheet)
        if accessory_roi not in ACCESSORY_ROIS:
            raise ValueError(
                f"Unsupported accessory roi {accessory_roi!r}; expected one of {ACCESSORY_ROIS}"
            )
        roi_regions = regions if regions is not None else load_regions()
        out_arr = np.zeros_like(reg_arr)
        for row in range(ROWS):
            for col in range(COLS):
                roi_mask = None
                if accessory_roi != "full":
                    roi_mask = accessory_roi_mask(
                        get_cell_region(roi_regions, presentation, row, col), accessory_roi
                    )
                if accessory_extraction == "eyewear":
                    acc_cell = extract_eyewear_cell(
                        get_cell(reg_arr, row, col),
                        get_cell(base_arr, row, col),
                        alpha_delta_thresh=alpha_delta_thresh,
                        match_distance=EYEWEAR_MATCH_DISTANCE,
                        roi_mask=roi_mask,
                    )
                elif accessory_extraction == "jewelry":
                    acc_cell = extract_jewelry_cell(
                        get_cell(reg_arr, row, col),
                        get_cell(base_arr, row, col),
                        alpha_delta_thresh=alpha_delta_thresh,
                        roi_mask=roi_mask,
                    )
                else:
                    acc_cell = extract_accessory_cell(
                        get_cell(reg_arr, row, col),
                        get_cell(base_arr, row, col),
                        alpha_delta_thresh=alpha_delta_thresh,
                        color_delta_thresh=color_delta_thresh,
                        min_component_pixels=min_component_pixels,
                        roi_mask=roi_mask,
                    )
                    if accessory_extraction == "hat":
                        if not accessory_palette:
                            raise ValueError("hat extraction requires --palette-hint")
                        acc_cell = extract_hat_cell(
                            get_cell(reg_arr, row, col),
                            get_cell_region(roi_regions, presentation, row, col),
                            accessory_palette,
                            roi_mask=roi_mask,
                        )
                    elif accessory_extraction == "scarf":
                        if not accessory_palette:
                            raise ValueError("scarf extraction requires --palette-hint")
                        acc_cell = extract_scarf_cell(
                            get_cell(reg_arr, row, col),
                            accessory_palette,
                            roi_mask=roi_mask,
                            min_component_pixels=min_component_pixels,
                        )
                    elif accessory_extraction in ("camera", "ukulele"):
                        try:
                            from .strapped import extract_camera_cell, extract_ukulele_cell
                        except ImportError:  # pragma: no cover - direct CLI invocation
                            from strapped import extract_camera_cell, extract_ukulele_cell  # type: ignore
                        extractor = extract_camera_cell if accessory_extraction == "camera" else extract_ukulele_cell
                        acc_cell = extractor(
                            get_cell(reg_arr, row, col),
                            get_cell(base_arr, row, col),
                            get_cell_region(roi_regions, presentation, row, col),
                            row,
                            roi_mask=roi_mask,
                        )
                    elif accessory_extraction == "headset":
                        acc_cell = clean_headset_cell(acc_cell)
                    elif accessory_extraction in ("held", "headwear"):
                        acc_cell = clean_held_accessory_cell(
                            acc_cell,
                            get_cell(base_arr, row, col),
                        )
                    elif accessory_extraction != "diff":
                        raise ValueError(f"Unsupported accessory extraction: {accessory_extraction!r}")
                set_cell(out_arr, row, col, acc_cell)
        return Image.fromarray(out_arr, mode="RGBA")

    reg_data = regions if regions is not None else load_regions()
    out_arr = np.zeros_like(reg_arr)

    for row in range(ROWS):
        for col in range(COLS):
            cell = get_cell(reg_arr, row, col)
            cell_region = get_cell_region(reg_data, presentation, row, col)
            cell_overlap = int(cell_region.get("overlapPx", 2) if overlap_px is None else overlap_px)

            if slot in ("top", "bottom", "shoes"):
                cell_extend = extend_below
                if slot == "top" and row >= 2 and back_extend_below is not None:
                    cell_extend = back_extend_below
                mask = build_cell_region_mask(
                    cell_region,
                    slot,
                    overlap_px=cell_overlap,
                    over_waist=over_waist,
                    extend_below=cell_extend,
                )
                opaque = cell[..., 3] > 0
                patch_mask = mask & opaque
                if slot == "top" and base_sheet is not None:
                    start_y = int(cell_region["waistY"]) + cell_overlap // 2 + max(0, cell_extend)
                    patch_mask = patch_mask | find_top_hem_extension(
                        cell,
                        get_cell(to_rgba_array(base_sheet), row, col),
                        cell_region,
                        mask,
                        start_y,
                        clean_hem=clean_hem,
                        presentation=presentation,
                        row=row,
                    )
            elif slot == "hair_front":
                hair_comp = _extract_hair_component_mask(cell, presentation, row, cell_region)
                hair_comp = _drop_garment_seams(hair_comp, int(cell_region["neckY"]))
                top_mask = build_cell_region_mask(
                    cell_region,
                    "top",
                    overlap_px=cell_overlap,
                    extend_below=extend_below,
                )
                patch_mask = hair_comp & top_mask & (cell[..., 3] > 0)
            elif slot == "hair":
                yy = np.indices((CELL_H, CELL_W))[0]
                neck_y = int(cell_region["neckY"])
                head_above = yy < neck_y
                hair_comp = _extract_hair_component_mask(cell, presentation, row, cell_region)
                patch_mask = (head_above | hair_comp) & (cell[..., 3] > 0)
            else:  # pragma: no cover - guarded by VALID_EXTRACT_SLOTS
                raise ValueError(f"Unsupported slot {slot!r}")

            out_cell = np.zeros_like(cell)
            out_cell[patch_mask] = cell[patch_mask]
            set_cell(out_arr, row, col, out_cell)

    return Image.fromarray(out_arr, mode="RGBA")


def main(argv: List[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    build_p = sub.add_parser("build", help="Derive and save regions.json from base sheets")
    build_p.add_argument("--male-base", type=Path, default=None)
    build_p.add_argument("--female-base", type=Path, default=None)
    build_p.add_argument("--overlap", type=int, default=2)
    build_p.add_argument("--output", type=Path, default=DEFAULT_REGIONS_PATH)

    ext_p = sub.add_parser("extract", help="Extract a slot patch from a registered 288x576 sheet")
    ext_p.add_argument("--input", required=True, type=Path)
    ext_p.add_argument("--output", required=True, type=Path)
    ext_p.add_argument("--presentation", choices=VALID_PRESENTATIONS, required=True)
    ext_p.add_argument("--slot", choices=VALID_EXTRACT_SLOTS, required=True)
    ext_p.add_argument("--regions", type=Path, default=DEFAULT_REGIONS_PATH)
    ext_p.add_argument("--base-sheet", type=Path, default=None)
    ext_p.add_argument("--overlap", type=int, default=None)
    ext_p.add_argument("--over-waist", type=int, default=0)
    ext_p.add_argument("--extend-below", type=int, default=0)

    args = parser.parse_args(argv)

    if args.command == "build":
        regions = derive_regions_from_base_sheets(
            male_base_path=args.male_base,
            female_base_path=args.female_base,
            overlap_px=args.overlap,
        )
        # Imported here because separate.py builds on this module.
        try:
            from .separate import add_head_landmarks
        except ImportError:  # pragma: no cover - direct CLI invocation
            from separate import add_head_landmarks  # type: ignore

        add_head_landmarks(regions)
        save_regions(regions, args.output)
        if args.output == DEFAULT_REGIONS_PATH:
            save_runtime_regions(regions)
        print(f"Wrote {args.output} ({len(regions['presentations'])} presentations, 12 cells each)")
        return 0

    reg_data = load_regions(args.regions)
    base_path = args.base_sheet or default_base_sheet_path(args.presentation)
    with Image.open(args.input) as reg_img:
        base_img = Image.open(base_path) if args.slot == "accessory" else None
        try:
            patch = extract_region_sheet(
                reg_img,
                args.presentation,
                args.slot,
                regions=reg_data,
                base_sheet=base_img,
                overlap_px=args.overlap,
                over_waist=args.over_waist,
                extend_below=args.extend_below,
            )
        finally:
            if base_img is not None:
                base_img.close()

    args.output.parent.mkdir(parents=True, exist_ok=True)
    patch.save(args.output, format="PNG", optimize=True)
    print(f"Extracted {args.slot} patch -> {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
