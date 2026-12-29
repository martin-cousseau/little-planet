#!/usr/bin/env python3
"""Pure-NumPy 2D silhouette cross-correlation registration for NB3 4x3 sheets.

Aligns each 96x144 cell of a candidate 288x576 sheet against the corresponding
cell of the presentation base sheet within ±4 px in x and y, verifying the foot
baseline (~row 137) and head alignment.
"""

from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
from PIL import Image

try:
    from .constants import (
        CELL_H,
        CELL_W,
        COLS,
        FOOT_BASELINE_ROW,
        ROWS,
        SHEET_H,
        SHEET_W,
        VALID_PRESENTATIONS,
        default_base_sheet_path,
        get_cell,
        set_cell,
        to_rgba_array,
    )
except ImportError:  # pragma: no cover - direct CLI invocation
    from constants import (  # type: ignore
        CELL_H,
        CELL_W,
        COLS,
        FOOT_BASELINE_ROW,
        ROWS,
        SHEET_H,
        SHEET_W,
        VALID_PRESENTATIONS,
        default_base_sheet_path,
        get_cell,
        set_cell,
        to_rgba_array,
    )


@dataclass(frozen=True)
class CellRegistration:
    """Per-cell registration shift and alignment diagnostics."""

    row: int
    col: int
    dx: int
    dy: int
    score: float
    iou: float
    lower_body_iou: float
    foot_baseline_y: int
    base_foot_baseline_y: int
    foot_delta_y: int
    head_center_x: float
    base_head_center_x: float
    head_delta_x: float
    head_top_y: int
    base_head_top_y: int
    aligned_ok: bool


@dataclass(frozen=True)
class RegistrationResult:
    """Aligned 288x576 sheet plus per-cell registration metrics."""

    sheet: Image.Image
    cells: List[CellRegistration]

    def summary(self) -> Dict[str, object]:
        dxs = [c.dx for c in self.cells]
        dys = [c.dy for c in self.cells]
        ious = [c.iou for c in self.cells]
        low_ious = [c.lower_body_iou for c in self.cells]
        scores = [c.score for c in self.cells]
        feet = [c.foot_baseline_y for c in self.cells]
        head_deltas = [abs(c.head_delta_x) for c in self.cells]
        return {
            "maxAbsDx": max(abs(v) for v in dxs),
            "maxAbsDy": max(abs(v) for v in dys),
            "meanScore": round(float(np.mean(scores)), 4),
            "meanIou": round(float(np.mean(ious)), 4),
            "minIou": round(float(np.min(ious)), 4),
            "meanLowerBodyIou": round(float(np.mean(low_ious)), 4),
            "minLowerBodyIou": round(float(np.min(low_ious)), 4),
            "footBaselineMin": int(min(feet)),
            "footBaselineMax": int(max(feet)),
            "maxAbsHeadDeltaX": round(float(max(head_deltas)), 2),
            "allAlignedOk": all(c.aligned_ok for c in self.cells),
            "cells": [asdict(c) for c in self.cells],
        }


def shift_array(arr: np.ndarray, dx: int, dy: int) -> np.ndarray:
    """Translate a 2D or 3D array by (dx, dy) with zero fill (no wrap-around).

    Positive dx moves content right; positive dy moves content down:
    `out[y + dy, x + dx] = arr[y, x]`.
    """
    h, w = arr.shape[:2]
    out = np.zeros_like(arr)

    src_y0 = max(0, -dy)
    src_y1 = min(h, h - dy)
    dst_y0 = max(0, dy)
    dst_y1 = min(h, h + dy)

    src_x0 = max(0, -dx)
    src_x1 = min(w, w - dx)
    dst_x0 = max(0, dx)
    dst_x1 = min(w, w + dx)

    if src_y1 > src_y0 and src_x1 > src_x0:
        out[dst_y0:dst_y1, dst_x0:dst_x1] = arr[src_y0:src_y1, src_x0:src_x1]
    return out


def _slot_correlation_weights(slot: Optional[str]) -> np.ndarray:
    """Spatial weighting mask for 2D silhouette cross-correlation."""
    weights = np.ones((CELL_H, CELL_W), dtype=np.float32)
    if slot in ("hair", "hair-sheet", "full_hair_sheet", "hair_front"):
        # Emphasize unchanged torso/legs/feet so tall buns or wide curls do not bias alignment
        weights[:48, :] = 0.25
        weights[48:95, :] = 1.0
        weights[95:, :] = 1.5
    elif slot == "top":
        # Head and lower body/feet anchor the rig even if sleeves/coat silhouette changes
        weights[:48, :] = 1.25
        weights[48:92, :] = 0.6
        weights[92:, :] = 1.5
    elif slot == "bottom":
        # Head, upper torso, and feet anchor the rig even if skirt/pants silhouette changes
        weights[:86, :] = 1.25
        weights[86:124, :] = 0.6
        weights[124:, :] = 1.5
    return weights


def _mask_iou(a: np.ndarray, b: np.ndarray) -> float:
    union = int(np.sum(a | b))
    if union == 0:
        return 0.0
    return float(np.sum(a & b)) / float(union)


def _measure_foot_and_head(cell: np.ndarray, alpha_thresh: int = 32) -> Tuple[int, int, float]:
    """Return (foot_baseline_y, head_top_y, head_center_x) for a 96x144 cell."""
    mask = cell[..., 3] > alpha_thresh
    ys, xs = np.where(mask)
    if len(ys) == 0:
        return -1, -1, float(CELL_W // 2)

    foot_y = int(ys.max())
    head_top_y = int(ys.min())

    # Head centroid over rows [14..46] (stable across hairstyles while excluding shoulders)
    head_band = mask[14:47, :]
    _hy, hxs = np.where(head_band)
    if len(hxs) > 0:
        head_cx = float(hxs.mean())
    else:
        head_cx = float(xs.mean())
    return foot_y, head_top_y, head_cx


def register_cell(
    cand_cell: np.ndarray,
    base_cell: np.ndarray,
    row: int,
    col: int,
    max_shift: int = 4,
    slot: Optional[str] = None,
    alpha_thresh: int = 32,
) -> Tuple[np.ndarray, CellRegistration]:
    """Register a single 96x144 cell against its base cell via pure-NumPy 2D cross-correlation."""
    cand_mask = cand_cell[..., 3] > alpha_thresh
    base_mask = base_cell[..., 3] > alpha_thresh

    if not np.any(cand_mask) or not np.any(base_mask):
        raise ValueError(f"Cannot register empty cell at row={row}, col={col}")

    weights = _slot_correlation_weights(slot)
    base_f = base_mask.astype(np.float32)
    base_norm = float(np.sqrt(np.sum(weights * base_f * base_f)))

    base_foot_y, base_head_top_y, base_head_cx = _measure_foot_and_head(base_cell, alpha_thresh)
    cand_ys = np.where(cand_mask)[0]
    raw_cand_foot_y = int(cand_ys.max())

    best_dx = 0
    best_dy = 0
    best_score = -1.0
    best_tie_key = (-1.0, -999, -999)

    cand_f = cand_mask.astype(np.float32)

    for dy in range(-max_shift, max_shift + 1):
        for dx in range(-max_shift, max_shift + 1):
            shifted_f = shift_array(cand_f, dx, dy)
            cand_norm = float(np.sqrt(np.sum(weights * shifted_f * shifted_f)))
            if cand_norm == 0.0 or base_norm == 0.0:
                score = 0.0
            else:
                score = float(np.sum(weights * shifted_f * base_f)) / (cand_norm * base_norm)

            # Tie-breaker: prefer closer foot baseline, then smaller displacement magnitude
            est_foot_y = min(CELL_H - 1, max(0, raw_cand_foot_y + dy))
            foot_penalty = -abs(est_foot_y - base_foot_y)
            disp_penalty = -(dx * dx + dy * dy)
            # Quantize score to 1e-6 so exact ties break deterministically by foot & shift
            tie_key = (round(score, 6), foot_penalty, disp_penalty)

            if tie_key > best_tie_key:
                best_tie_key = tie_key
                best_score = score
                best_dx = dx
                best_dy = dy

    aligned = shift_array(cand_cell, best_dx, best_dy)
    aligned_mask = aligned[..., 3] > alpha_thresh

    iou = _mask_iou(aligned_mask, base_mask)
    lower_body_iou = _mask_iou(aligned_mask[95:140, :], base_mask[95:140, :])
    foot_y, head_top_y, head_cx = _measure_foot_and_head(aligned, alpha_thresh)

    foot_delta_y = foot_y - base_foot_y
    head_delta_x = head_cx - base_head_cx

    # Verify feet baseline (~137, within ±1 px of base) and head alignment
    foot_ok = abs(foot_delta_y) <= 1 and abs(foot_y - FOOT_BASELINE_ROW) <= 2
    head_tol = 4.5 if slot in ("hair", "hair-sheet", "full_hair_sheet", "hair_front") else 2.5
    head_ok = abs(head_delta_x) <= head_tol
    iou_ok = lower_body_iou >= 0.80 if slot != "bottom" else iou >= 0.75

    info = CellRegistration(
        row=row,
        col=col,
        dx=best_dx,
        dy=best_dy,
        score=round(best_score, 4),
        iou=round(iou, 4),
        lower_body_iou=round(lower_body_iou, 4),
        foot_baseline_y=foot_y,
        base_foot_baseline_y=base_foot_y,
        foot_delta_y=foot_delta_y,
        head_center_x=round(head_cx, 2),
        base_head_center_x=round(base_head_cx, 2),
        head_delta_x=round(head_delta_x, 2),
        head_top_y=head_top_y,
        base_head_top_y=base_head_top_y,
        aligned_ok=bool(foot_ok and head_ok and iou_ok),
    )
    return aligned, info


def register_sheet(
    sheet: Image.Image | np.ndarray,
    base_sheet: Image.Image | np.ndarray,
    max_shift: int = 4,
    slot: Optional[str] = None,
) -> RegistrationResult:
    """Register all 12 cells of a 288x576 sheet against the base character sheet."""
    cand_arr = to_rgba_array(sheet)
    base_arr = to_rgba_array(base_sheet)

    if cand_arr.shape[:2] != (SHEET_H, SHEET_W):
        raise ValueError(
            f"Candidate sheet must be {SHEET_W}x{SHEET_H}, got {cand_arr.shape[1]}x{cand_arr.shape[0]}"
        )
    if base_arr.shape[:2] != (SHEET_H, SHEET_W):
        raise ValueError(
            f"Base sheet must be {SHEET_W}x{SHEET_H}, got {base_arr.shape[1]}x{base_arr.shape[0]}"
        )

    aligned_arr = np.zeros_like(cand_arr)
    cell_results: List[CellRegistration] = []

    for row in range(ROWS):
        for col in range(COLS):
            aligned_cell, info = register_cell(
                get_cell(cand_arr, row, col),
                get_cell(base_arr, row, col),
                row=row,
                col=col,
                max_shift=max_shift,
                slot=slot,
            )
            set_cell(aligned_arr, row, col, aligned_cell)
            cell_results.append(info)

    return RegistrationResult(
        sheet=Image.fromarray(aligned_arr, mode="RGBA"),
        cells=cell_results,
    )


def main(argv: List[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path, help="Input 288x576 RGBA sheet")
    parser.add_argument("--output", required=True, type=Path, help="Aligned 288x576 RGBA PNG path")
    parser.add_argument(
        "--presentation",
        choices=VALID_PRESENTATIONS,
        required=True,
        help="Character presentation (male or female)",
    )
    parser.add_argument("--base-sheet", type=Path, default=None, help="Override base sheet PNG")
    parser.add_argument("--slot", default=None, help="Optional slot hint for spatial weighting")
    parser.add_argument("--max-shift", type=int, default=4, help="Max x/y pixel shift (default: 4)")
    args = parser.parse_args(argv)

    base_path = args.base_sheet or default_base_sheet_path(args.presentation)
    with Image.open(args.input) as cand_img, Image.open(base_path) as base_img:
        res = register_sheet(cand_img, base_img, max_shift=args.max_shift, slot=args.slot)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    res.sheet.save(args.output, format="PNG", optimize=True)
    for c in res.cells:
        print(
            f"  cell ({c.row},{c.col}): dx={c.dx:+d}, dy={c.dy:+d}, "
            f"score={c.score:.4f}, iou={c.iou:.4f}, low_iou={c.lower_body_iou:.4f}, "
            f"foot_y={c.foot_baseline_y} (base {c.base_foot_baseline_y}), "
            f"head_dx={c.head_delta_x:+.2f}"
        )
    print(f"Saved aligned sheet: {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
