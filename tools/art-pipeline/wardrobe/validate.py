#!/usr/bin/env python3
"""Validation checks for processed 288x576 NB3 wardrobe and hair sprite sheets.

Verifies:
  1. Exact dimensions 288x576 and RGBA mode.
  2. All 12 cells (4 rows x 3 cols) are non-empty.
  3. Foot baseline row is within tolerance of row 137.
  4. Face and hair pixels are unchanged from the base sheet within tolerance
     (for top/bottom/accessory/shoes slots).
  5. Zero lingering magenta fringe pixels.
  6. A garment's skin mask is binary and lies inside its patch (`--skin-mask`).
"""

from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
from PIL import Image

try:
    from .constants import (
        CELL_H,
        CELL_W,
        COLS,
        DEFAULT_REGIONS_PATH,
        FOOT_BASELINE_ROW,
        ROWS,
        SHEET_H,
        SHEET_W,
        VALID_PRESENTATIONS,
        default_base_sheet_path,
        get_cell,
        to_rgba_array,
    )
    from .regions import _classify_base_garments, get_cell_region, load_regions, rgb_to_hsl_numpy
except ImportError:  # pragma: no cover - direct CLI invocation
    from constants import (  # type: ignore
        CELL_H,
        CELL_W,
        COLS,
        DEFAULT_REGIONS_PATH,
        FOOT_BASELINE_ROW,
        ROWS,
        SHEET_H,
        SHEET_W,
        VALID_PRESENTATIONS,
        default_base_sheet_path,
        get_cell,
        to_rgba_array,
    )
    from regions import _classify_base_garments, get_cell_region, load_regions, rgb_to_hsl_numpy  # type: ignore


@dataclass
class ValidationReport:
    """Structured result of validating a processed 288x576 NB3 sheet."""

    passed: bool
    errors: List[str] = field(default_factory=list)
    warnings: List[str] = field(default_factory=list)
    metrics: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def count_magenta_fringe(sheet_rgba: np.ndarray) -> Dict[str, int]:
    """Count lingering magenta fringe pixels using both strict and soft chroma rules."""
    arr = to_rgba_array(sheet_rgba)
    r = arr[..., 0].astype(np.int16)
    g = arr[..., 1].astype(np.int16)
    b = arr[..., 2].astype(np.int16)
    a = arr[..., 3]

    # Strict LIT-96 / art-spec §5 rule
    strict = (r > 200) & (g < 80) & (b > 200) & (a > 20)
    # Soft halo rule catching JPEG-compressed pink/magenta fringes (base sheets max <= 30)
    min_rb = np.minimum(r, b)
    soft = (
        ((min_rb - g) > 60)
        & (np.abs(r - b) < 75)
        & (min_rb > 130)
        & (a > 20)
    )
    return {
        "strict": int(np.count_nonzero(strict)),
        "soft": int(np.count_nonzero(soft)),
        "total": int(np.count_nonzero(strict | soft)),
    }


def _check_face_and_hair_preservation(
    sheet_arr: np.ndarray,
    base_arr: np.ndarray,
    presentation: str,
    regions: Optional[Dict[str, Any]],
    *,
    pixel_delta_thresh: float,
    max_changed_ratio: float,
    max_mean_mae: float,
    hat_occlusion: Optional[np.ndarray] = None,
) -> tuple[List[str], Dict[str, Any]]:
    """Verify face & head-hair pixels above neckY match the base sheet within tolerance."""
    errors: List[str] = []
    per_cell: List[Dict[str, Any]] = []
    worst_ratio = 0.0
    worst_mae = 0.0

    for row in range(ROWS):
        for col in range(COLS):
            cell = get_cell(sheet_arr, row, col)
            base_cell = get_cell(base_arr, row, col)

            if regions is not None and presentation in regions.get("presentations", {}):
                creg = get_cell_region(regions, presentation, row, col)
                neck_y = int(creg["neckY"])
                face_box = creg.get("faceBox")
            else:
                neck_y = 48
                face_box = [38, 28, 58, 46] if row < 2 else None

            # Evaluate all base-opaque pixels in head/hair above neck (y < neck_y - 2)
            # and explicitly inside the front face box.
            yy, _xx = np.indices((CELL_H, CELL_W))
            head_region = (yy < max(1, neck_y - 2)) & (base_cell[..., 3] > 128)
            face_region = np.zeros((CELL_H, CELL_W), dtype=bool)
            if row < 2 and face_box is not None:
                fx0, fy0, fx1, fy1 = face_box
                face_region[fy0:fy1, fx0:fx1] = base_cell[fy0:fy1, fx0:fx1, 3] > 128

            if hat_occlusion is not None:
                # A hat intentionally covers the upper hair. Pixels under the extracted
                # hat are excluded only above the eyes; the eyes and lower face are
                # always checked against the base sheet.
                covered = get_cell(hat_occlusion, row, col)[..., 3] > 0
                covered &= yy < max(1, neck_y - 16)
                head_region &= ~covered
                face_region &= ~covered

            eval_mask = head_region | face_region
            total_px = int(np.count_nonzero(eval_mask))
            if total_px == 0:
                continue

            rgb_dist = np.linalg.norm(
                cell[..., :3].astype(np.float32) - base_cell[..., :3].astype(np.float32),
                axis=-1,
            )
            alpha_diff = np.abs(
                cell[..., 3].astype(np.float32) - base_cell[..., 3].astype(np.float32)
            )
            changed = eval_mask & ((rgb_dist > pixel_delta_thresh) | (alpha_diff > 64.0))
            changed_ratio = float(np.count_nonzero(changed)) / float(total_px)
            mean_mae = float(np.mean(np.abs(
                cell[..., :3].astype(np.float32) - base_cell[..., :3].astype(np.float32)
            )[eval_mask]))

            # Also track front face specifically so even a localized face edit fails cleanly
            face_changed_ratio = 0.0
            face_mae = 0.0
            face_px = int(np.count_nonzero(face_region))
            if face_px > 0:
                face_changed = face_region & ((rgb_dist > pixel_delta_thresh) | (alpha_diff > 64.0))
                face_changed_ratio = float(np.count_nonzero(face_changed)) / float(face_px)
                face_mae = float(np.mean(np.abs(
                    cell[..., :3].astype(np.float32) - base_cell[..., :3].astype(np.float32)
                )[face_region]))

            worst_ratio = max(worst_ratio, changed_ratio, face_changed_ratio)
            worst_mae = max(worst_mae, mean_mae, face_mae)
            per_cell.append({
                "row": row,
                "col": col,
                "headChangedRatio": round(changed_ratio, 4),
                "headMae": round(mean_mae, 2),
                "faceChangedRatio": round(face_changed_ratio, 4),
                "faceMae": round(face_mae, 2),
            })

            if changed_ratio > max_changed_ratio or mean_mae > max_mean_mae:
                errors.append(
                    f"Cell ({row},{col}) head/hair altered beyond tolerance: "
                    f"changed={changed_ratio:.1%} (limit {max_changed_ratio:.1%}), "
                    f"MAE={mean_mae:.1f} (limit {max_mean_mae:.1f})"
                )
            elif face_px > 0 and (face_changed_ratio > max_changed_ratio or face_mae > max_mean_mae):
                errors.append(
                    f"Cell ({row},{col}) face pixels altered beyond tolerance: "
                    f"changed={face_changed_ratio:.1%} (limit {max_changed_ratio:.1%}), "
                    f"MAE={face_mae:.1f} (limit {max_mean_mae:.1f})"
                )

    return errors, {
        "worstChangedRatio": round(worst_ratio, 4),
        "worstMae": round(worst_mae, 2),
        "cells": per_cell,
    }


# Headwear sits on the hair and often on the forehead, so the share of changed
# head pixels is the wrong measurement. Only the face below the brow line is
# guarded, and with a tighter tolerance than the general accessory check.
HEADWEAR_BROW_OFFSET = 12
HEADWEAR_FACE_INSET = 3
HEADWEAR_PIXEL_DELTA = 28.0
HEADWEAR_MAX_CHANGED_RATIO = 0.08
HEADWEAR_MAX_MAE = 6.0
HEADWEAR_FEATURE_LIGHTNESS = 0.30


def _check_headwear_face_preservation(
    sheet_arr: np.ndarray,
    base_arr: np.ndarray,
    presentation: str,
    regions: Optional[Dict[str, Any]],
) -> tuple[List[str], Dict[str, Any]]:
    """Check that headwear leaves the eyes, brows, facial skin and mouth unchanged.

    Front views only. The protected pixels are the base face-skin pixels and the
    dark facial features inside the face box, from the brow line (neckY - 12)
    down to the bottom of the face box. The outer columns of the face box are
    excluded because a visor or headband strap passes there beside the temple.
    Hair, including hair inside the face box, is not protected: covering it is
    what headwear does. Back views have no face, so they are not checked here.
    """
    errors: List[str] = []
    per_cell: List[Dict[str, Any]] = []
    worst_ratio = 0.0
    worst_mae = 0.0

    for row in range(min(2, ROWS)):
        for col in range(COLS):
            cell = get_cell(sheet_arr, row, col)
            base_cell = get_cell(base_arr, row, col)
            if regions is not None and presentation in regions.get("presentations", {}):
                creg = get_cell_region(regions, presentation, row, col)
                neck_y = int(creg["neckY"])
                face_box = creg.get("faceBox")
            else:
                neck_y = 48
                face_box = [38, 28, 58, 46]
            if face_box is None:
                continue

            fx0, fy0, fx1, fy1 = (int(v) for v in face_box)
            brow_y = max(fy0, neck_y - HEADWEAR_BROW_OFFSET)
            yy, xx = np.indices((CELL_H, CELL_W))
            opaque = base_cell[..., 3] > 128
            in_box = (
                (yy >= fy0)
                & (yy < fy1)
                & (xx >= fx0 + HEADWEAR_FACE_INSET)
                & (xx < fx1 - HEADWEAR_FACE_INSET)
            )
            below_brow = (yy >= brow_y) & (yy < fy1)
            skin = _classify_base_garments(base_cell, presentation, row)["face"]
            _h, _s, lightness = rgb_to_hsl_numpy(base_cell[..., :3])
            features = in_box & opaque & (lightness < HEADWEAR_FEATURE_LIGHTNESS)
            protected = below_brow & opaque & ((skin & in_box) | features)
            protected_px = int(np.count_nonzero(protected))
            if protected_px == 0:
                per_cell.append({
                    "row": row,
                    "col": col,
                    "protectedPixels": 0,
                    "faceChangedRatio": 0.0,
                    "faceMae": 0.0,
                })
                continue

            rgb_dist = np.linalg.norm(
                cell[..., :3].astype(np.float32) - base_cell[..., :3].astype(np.float32),
                axis=-1,
            )
            alpha_diff = np.abs(
                cell[..., 3].astype(np.float32) - base_cell[..., 3].astype(np.float32)
            )
            changed = protected & ((rgb_dist > HEADWEAR_PIXEL_DELTA) | (alpha_diff > 64.0))
            changed_ratio = float(np.count_nonzero(changed)) / float(protected_px)
            mean_mae = float(np.mean(np.abs(
                cell[..., :3].astype(np.float32) - base_cell[..., :3].astype(np.float32)
            )[protected]))
            worst_ratio = max(worst_ratio, changed_ratio)
            worst_mae = max(worst_mae, mean_mae)
            per_cell.append({
                "row": row,
                "col": col,
                "protectedPixels": protected_px,
                "faceChangedRatio": round(changed_ratio, 4),
                "faceMae": round(mean_mae, 2),
            })
            if changed_ratio > HEADWEAR_MAX_CHANGED_RATIO or mean_mae > HEADWEAR_MAX_MAE:
                errors.append(
                    f"Cell ({row},{col}) face pixels altered beyond headwear tolerance: "
                    f"changed={changed_ratio:.1%} (limit {HEADWEAR_MAX_CHANGED_RATIO:.1%}), "
                    f"MAE={mean_mae:.1f} (limit {HEADWEAR_MAX_MAE:.1f})"
                )

    return errors, {
        "mode": "headwear",
        "worstChangedRatio": round(worst_ratio, 4),
        "worstMae": round(worst_mae, 2),
        "cells": per_cell,
    }



# Eyewear covers the eyes, so the eye band is exempt. Everything else on the
# face stays guarded: the brows above the band, and the cheeks, nose and mouth
# below it. The band is derived from neckY so it follows each cell's head
# position: neckY 50 gives rows 34..40.
EYEWEAR_BAND_TOP_OFFSET = 16
EYEWEAR_BAND_BOTTOM_OFFSET = 10
EYEWEAR_PIXEL_DELTA = 28.0
EYEWEAR_MAX_CHANGED_RATIO = 0.08
EYEWEAR_MAX_MAE = 6.0
EYEWEAR_FEATURE_LIGHTNESS = 0.30


def _check_eyewear_face_preservation(
    sheet_arr: np.ndarray,
    base_arr: np.ndarray,
    presentation: str,
    regions: Optional[Dict[str, Any]],
) -> tuple[List[str], Dict[str, Any]]:
    """Check that eyewear leaves the face outside the eye band unchanged.

    Front views only. The protected pixels are the base face-skin pixels and the
    dark facial features inside the face box, excluding the eye band from
    neckY - 16 to neckY - 10 inclusive, where the lenses and frames are expected
    to cover the eyes. Brows above the band, and the cheeks, the skin below the
    nose and the mouth below the band, must stay within a tight tolerance.
    Hair is not protected. Back views have no face, so they are not checked here.
    """
    errors: List[str] = []
    per_cell: List[Dict[str, Any]] = []
    worst_ratio = 0.0
    worst_mae = 0.0

    for row in range(min(2, ROWS)):
        for col in range(COLS):
            cell = get_cell(sheet_arr, row, col)
            base_cell = get_cell(base_arr, row, col)
            if regions is not None and presentation in regions.get("presentations", {}):
                creg = get_cell_region(regions, presentation, row, col)
                neck_y = int(creg["neckY"])
                face_box = creg.get("faceBox")
            else:
                neck_y = 48
                face_box = [38, 28, 58, 46]
            if face_box is None:
                continue

            fx0, fy0, fx1, fy1 = (int(v) for v in face_box)
            yy, xx = np.indices((CELL_H, CELL_W))
            opaque = base_cell[..., 3] > 128
            in_box = (yy >= fy0) & (yy < fy1) & (xx >= fx0) & (xx < fx1)
            skin = _classify_base_garments(base_cell, presentation, row)["face"]
            _h, _s, lightness = rgb_to_hsl_numpy(base_cell[..., :3])
            features = in_box & opaque & (lightness < EYEWEAR_FEATURE_LIGHTNESS)
            band_top = neck_y - EYEWEAR_BAND_TOP_OFFSET
            band_bottom = neck_y - EYEWEAR_BAND_BOTTOM_OFFSET
            eye_band = (yy >= band_top) & (yy <= band_bottom)
            protected = in_box & opaque & (skin | features) & ~eye_band
            protected_px = int(np.count_nonzero(protected))
            if protected_px == 0:
                per_cell.append({
                    "row": row,
                    "col": col,
                    "protectedPixels": 0,
                    "faceChangedRatio": 0.0,
                    "faceMae": 0.0,
                })
                continue

            rgb_dist = np.linalg.norm(
                cell[..., :3].astype(np.float32) - base_cell[..., :3].astype(np.float32),
                axis=-1,
            )
            alpha_diff = np.abs(
                cell[..., 3].astype(np.float32) - base_cell[..., 3].astype(np.float32)
            )
            changed = protected & ((rgb_dist > EYEWEAR_PIXEL_DELTA) | (alpha_diff > 64.0))
            changed_ratio = float(np.count_nonzero(changed)) / float(protected_px)
            mean_mae = float(np.mean(np.abs(
                cell[..., :3].astype(np.float32) - base_cell[..., :3].astype(np.float32)
            )[protected]))
            worst_ratio = max(worst_ratio, changed_ratio)
            worst_mae = max(worst_mae, mean_mae)
            per_cell.append({
                "row": row,
                "col": col,
                "eyeBand": [band_top, band_bottom],
                "protectedPixels": protected_px,
                "faceChangedRatio": round(changed_ratio, 4),
                "faceMae": round(mean_mae, 2),
            })
            if changed_ratio > EYEWEAR_MAX_CHANGED_RATIO or mean_mae > EYEWEAR_MAX_MAE:
                errors.append(
                    f"Cell ({row},{col}) face pixels outside the eye band altered beyond eyewear tolerance: "
                    f"changed={changed_ratio:.1%} (limit {EYEWEAR_MAX_CHANGED_RATIO:.1%}), "
                    f"MAE={mean_mae:.1f} (limit {EYEWEAR_MAX_MAE:.1f})"
                )

    return errors, {
        "mode": "eyewear",
        "worstChangedRatio": round(worst_ratio, 4),
        "worstMae": round(worst_mae, 2),
        "cells": per_cell,
    }


def validate_sheet(
    sheet: Image.Image | np.ndarray,
    *,
    slot: str = "full",
    presentation: Optional[str] = None,
    base_sheet: Optional[Image.Image | np.ndarray] = None,
    regions: Optional[Dict[str, Any]] = None,
    is_patch: bool = False,
    foot_target_row: int = FOOT_BASELINE_ROW,
    foot_tolerance: int = 1,
    alpha_thresh: int = 32,
    face_pixel_delta_thresh: float = 42.0,
    face_max_changed_ratio: float = 0.18,
    face_max_mae: float = 28.0,
    require_all_cells: bool = True,
    hat_occlusion: Optional[np.ndarray] = None,
    headwear: bool = False,
    eyewear: bool = False,
    strict_eyewear: bool = False,
    eyewear_mask: Optional[np.ndarray] = None,
    eyewear_palette: Optional[str] = None,
    eyewear_roi: Optional[str] = None,
    eyewear_source: Optional[np.ndarray] = None,
) -> ValidationReport:
    """Validate a 288x576 RGBA sheet (full sheet or extracted region patch).

    When `is_patch=True` and `base_sheet` is supplied, validates the patch's
    dimensions, cell presence, and magenta cleanliness directly, and validates
    foot baseline & face/hair preservation on the re-composited preview so
    region patches (e.g. `top`, which is transparent at feet and head) are
    checked end-to-end without false negatives.
    """
    errors: List[str] = []
    warnings: List[str] = []
    metrics: Dict[str, Any] = {"slot": slot, "isPatch": is_patch}

    if strict_eyewear:
        if slot != "accessory" or not eyewear or eyewear_roi != "eyes":
            raise ValueError("Strict eyewear validation requires accessory eyewear extraction with the eyes ROI")
        if base_sheet is None or presentation is None:
            raise ValueError("Strict eyewear validation requires a base sheet and a presentation")

    # 1. Exact dimensions & RGBA mode
    if isinstance(sheet, Image.Image):
        mode = sheet.mode
        w, h = sheet.size
        if mode != "RGBA":
            errors.append(f"Expected RGBA image mode, got {mode!r}")
        if (w, h) != (SHEET_W, SHEET_H):
            errors.append(f"Expected dimensions {SHEET_W}x{SHEET_H}, got {w}x{h}")
            return ValidationReport(passed=False, errors=errors, warnings=warnings, metrics=metrics)
        arr = np.asarray(sheet.convert("RGBA"), dtype=np.uint8)
    else:
        arr = np.asarray(sheet)
        if arr.ndim != 3 or arr.shape[2] != 4:
            errors.append(f"Expected RGBA array (H, W, 4), got shape {arr.shape}")
            return ValidationReport(passed=False, errors=errors, warnings=warnings, metrics=metrics)
        if arr.shape[:2] != (SHEET_H, SHEET_W):
            errors.append(
                f"Expected dimensions {SHEET_W}x{SHEET_H}, got {arr.shape[1]}x{arr.shape[0]}"
            )
            return ValidationReport(passed=False, errors=errors, warnings=warnings, metrics=metrics)
        arr = np.ascontiguousarray(arr, dtype=np.uint8)

    metrics["size"] = [SHEET_W, SHEET_H]
    metrics["mode"] = "RGBA"

    # 2. 12 non-empty cells present
    empty_cells: List[List[int]] = []
    cell_pixel_counts: List[int] = []
    for row in range(ROWS):
        for col in range(COLS):
            cell = get_cell(arr, row, col)
            count = int(np.count_nonzero(cell[..., 3] > alpha_thresh))
            cell_pixel_counts.append(count)
            if count == 0:
                empty_cells.append([row, col])

    metrics["nonEmptyCells"] = (ROWS * COLS) - len(empty_cells)
    metrics["emptyCells"] = empty_cells
    metrics["minCellPixels"] = int(min(cell_pixel_counts))

    if empty_cells:
        if require_all_cells:
            errors.append(
                f"Missing content in {len(empty_cells)}/12 cells: {empty_cells}"
            )
        else:
            warnings.append(f"Empty cells (allowed for slot={slot}): {empty_cells}")

    # 3. Magenta fringe check
    fringe = count_magenta_fringe(arr)
    metrics["magentaFringe"] = fringe
    if fringe["total"] > 0:
        errors.append(
            f"Detected {fringe['total']} magenta fringe pixels "
            f"(strict={fringe['strict']}, soft={fringe['soft']})"
        )

    # For patch validation, evaluate foot baseline & face/hair on re-composited base + patch
    eval_arr = arr
    base_arr: Optional[np.ndarray] = None
    if base_sheet is not None:
        base_arr = to_rgba_array(base_sheet)
        if base_arr.shape[:2] != (SHEET_H, SHEET_W):
            errors.append(
                f"Base sheet must be {SHEET_W}x{SHEET_H}, got {base_arr.shape[1]}x{base_arr.shape[0]}"
            )
            return ValidationReport(passed=False, errors=errors, warnings=warnings, metrics=metrics)
        if is_patch:
            comp = Image.fromarray(base_arr, mode="RGBA")
            comp.alpha_composite(Image.fromarray(arr, mode="RGBA"))
            eval_arr = np.asarray(comp, dtype=np.uint8)

    # 4. Foot baseline row check (within tolerance of row 137)
    check_feet = (not is_patch) or (slot in ("bottom", "shoes", "hair-sheet", "full_hair_sheet", "full")) or (base_arr is not None)
    if check_feet:
        foot_rows: List[Optional[int]] = []
        bad_feet: List[str] = []
        for row in range(ROWS):
            for col in range(COLS):
                cell = get_cell(eval_arr, row, col)
                ys = np.where(cell[..., 3] > alpha_thresh)[0]
                if len(ys) == 0:
                    foot_rows.append(None)
                    continue
                foot_y = int(ys.max())
                foot_rows.append(foot_y)
                if abs(foot_y - foot_target_row) > foot_tolerance:
                    bad_feet.append(f"({row},{col}):y={foot_y}")

        valid_feet = [y for y in foot_rows if y is not None]
        metrics["footRows"] = foot_rows
        if valid_feet:
            metrics["footMin"] = int(min(valid_feet))
            metrics["footMax"] = int(max(valid_feet))
        if bad_feet:
            errors.append(
                f"Foot baseline out of tolerance ({foot_target_row}±{foot_tolerance}): "
                + ", ".join(bad_feet)
            )

    # 5. Face & hair unchanged from base sheet within tolerance (for top/bottom/accessory/shoes)
    check_face_hair = (
        base_arr is not None
        and slot in ("top", "bottom", "accessory", "shoes")
    )
    if check_face_hair:
        reg_data = regions
        if reg_data is None and presentation is not None and DEFAULT_REGIONS_PATH.exists():
            reg_data = load_regions(DEFAULT_REGIONS_PATH)

        # Accessories (glasses/beret/headset) intentionally touch a small portion of
        # head/face pixels; allow a slightly wider ratio while still rejecting altered faces.
        eff_ratio = max(face_max_changed_ratio, 0.30) if slot == "accessory" else face_max_changed_ratio
        eff_mae = max(face_max_mae, 35.0) if slot == "accessory" else face_max_mae

        if strict_eyewear and is_patch:
            try:
                from .eyewear_layer import check_eyewear_layer
            except ImportError:  # pragma: no cover - direct CLI invocation
                from eyewear_layer import check_eyewear_layer  # type: ignore
            if reg_data is None or eyewear_palette is None:
                raise ValueError("Strict eyewear validation requires regions and a palette hint")
            face_errors, face_metrics = check_eyewear_layer(
                arr,
                base_arr,
                presentation or "male",
                reg_data,
                eyewear_palette,
                eyewear_mask,
                None if eyewear_source is None else to_rgba_array(eyewear_source),
            )
        elif eyewear and not is_patch:
            # Same reason as headwear: the registered source still contains
            # Gemini's redraw, so the face is checked on the recomposited patch.
            face_errors, face_metrics = [], {"mode": "eyewear", "checked": "recomposed-patch"}
        elif eyewear:
            face_errors, face_metrics = _check_eyewear_face_preservation(
                eval_arr,
                base_arr,
                presentation or "female",
                reg_data,
            )
        elif headwear and not is_patch:
            # The registered source still contains Gemini's small redraw of the
            # face. Those pixels are not part of the extracted headwear patch,
            # so the face is checked on the re-composited patch instead.
            face_errors, face_metrics = [], {"mode": "headwear", "checked": "recomposed-patch"}
        elif headwear:
            face_errors, face_metrics = _check_headwear_face_preservation(
                eval_arr,
                base_arr,
                presentation or "female",
                reg_data,
            )
        else:
            face_errors, face_metrics = _check_face_and_hair_preservation(
                eval_arr,
                base_arr,
                presentation or "female",
                reg_data,
                pixel_delta_thresh=face_pixel_delta_thresh,
                max_changed_ratio=eff_ratio,
                max_mean_mae=eff_mae,
                hat_occlusion=hat_occlusion,
            )
        metrics["faceAndHair"] = face_metrics
        errors.extend(face_errors)

    return ValidationReport(
        passed=len(errors) == 0,
        errors=errors,
        warnings=warnings,
        metrics=metrics,
    )


def validate_skin_mask(
    patch: Image.Image | np.ndarray, mask: Image.Image | np.ndarray
) -> List[str]:
    """Check the mask of the skin pixels the runtime tints in a garment patch."""
    patch_arr, mask_arr = to_rgba_array(patch), to_rgba_array(mask)
    if mask_arr.shape != (SHEET_H, SHEET_W, 4) or patch_arr.shape != mask_arr.shape:
        return [f"Skin mask must be {SHEET_W}x{SHEET_H} like its patch"]
    errors: List[str] = []
    alpha = mask_arr[..., 3]
    if np.any((alpha != 0) & (alpha != 255)):
        errors.append("Skin mask must be fully opaque or fully transparent")
    outside = int(np.count_nonzero((alpha > 0) & (patch_arr[..., 3] == 0)))
    if outside:
        errors.append(f"Skin mask marks {outside} pixels outside its patch")
    if not np.any(get_cell(mask_arr, 0, 0)[..., 3]):
        # The preview draws this cell and takes a blank mask for an undecoded image.
        errors.append("Skin mask has no skin in the idle cell (0,0)")
    return errors


def main(argv: List[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sheet", required=True, type=Path, help="288x576 RGBA PNG to validate")
    parser.add_argument(
        "--presentation",
        choices=VALID_PRESENTATIONS,
        default=None,
        help="Character presentation (loads default base sheet if --base-sheet omitted)",
    )
    parser.add_argument("--base-sheet", type=Path, default=None, help="Base sheet PNG path")
    parser.add_argument(
        "--slot",
        default="full",
        choices=("full", "top", "bottom", "accessory", "shoes", "hair", "hair-sheet", "hair_front"),
        help="Item slot being validated",
    )
    parser.add_argument("--patch", action="store_true", help="Sheet is an extracted region patch")
    parser.add_argument("--skin-mask", type=Path, default=None, help="Skin mask of the patch")
    parser.add_argument("--foot-tolerance", type=int, default=1, help="Allowed ±px from row 137")
    args = parser.parse_args(argv)

    base_path = args.base_sheet
    if base_path is None and args.presentation is not None:
        base_path = default_base_sheet_path(args.presentation)

    with Image.open(args.sheet) as img:
        base_img = Image.open(base_path) if base_path is not None and base_path.exists() else None
        try:
            report = validate_sheet(
                img,
                slot=args.slot,
                presentation=args.presentation,
                base_sheet=base_img,
                is_patch=args.patch,
                foot_tolerance=args.foot_tolerance,
                require_all_cells=(args.slot not in ("accessory", "hair_front") or not args.patch),
            )
            if args.skin_mask is not None:
                with Image.open(args.skin_mask) as mask:
                    report.errors.extend(validate_skin_mask(img, mask))
                report.passed = not report.errors
        finally:
            if base_img is not None:
                base_img.close()

    status = "PASS" if report.passed else "FAIL"
    print(f"[{status}] {args.sheet} (slot={args.slot})")
    for w in report.warnings:
        print(f"  WARN: {w}")
    for e in report.errors:
        print(f"  ERROR: {e}")
    return 0 if report.passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
