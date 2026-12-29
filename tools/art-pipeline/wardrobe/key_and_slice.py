#!/usr/bin/env python3
"""Magenta chroma-keying, 4x3 grid slicing, and palette-safe downscaling for NB3 sheets.

Processes raw Gemini Nano Banana 3 character outputs (~1408x2816 or any 1:2
aspect ratio 4x3 sheet, as well as unframed sheets) into crisp 288x576 RGBA
sprite sheets (4 rows x 3 columns, 96x144 cells) with zero magenta fringe and
foot anchor at (48, 138).
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from pathlib import Path
from typing import List, Tuple

import numpy as np
from PIL import Image, ImageOps

try:
    from .constants import (
        CELL_H,
        CELL_W,
        COLS,
        FOOT_ANCHOR_X,
        FOOT_ANCHOR_Y,
        FOOT_BASELINE_ROW,
        ROWS,
        SHEET_H,
        SHEET_W,
        TARGET_CHAR_H,
        connected_components,
        dilate_4,
        flood_fill_mask,
        to_rgba_array,
    )
except ImportError:  # pragma: no cover - direct CLI invocation
    from constants import (  # type: ignore
        CELL_H,
        CELL_W,
        COLS,
        FOOT_ANCHOR_X,
        FOOT_ANCHOR_Y,
        FOOT_BASELINE_ROW,
        ROWS,
        SHEET_H,
        SHEET_W,
        TARGET_CHAR_H,
        connected_components,
        dilate_4,
        flood_fill_mask,
        to_rgba_array,
    )


@dataclass(frozen=True)
class SliceResult:
    """Output of keying, slicing, and downscaling a raw 4x3 sprite sheet."""

    sheet: Image.Image
    scale_mode_used: str
    raw_size: Tuple[int, int]
    cell_bboxes: List[Tuple[int, int, int, int]]


# Background magenta used as the reference for the interior-hole blend test.
KEY_MAGENTA_RGB = np.array([255.0, 0.0, 252.0], dtype=np.float32)
# Minimum distance (in RGB) between an enclosed hole's core colour and the
# segment joining background magenta to the colours surrounding the hole.
# Measured on NB3 wardrobe sheets: plum console buttons enclosed by the cream
# shell score 107-139, while real background gaps (curl gaps, leg gaps, racket
# strings) score at most 85. 96 sits in the middle of that gap.
INTERIOR_DETAIL_BLEND_MIN = 96.0
# Maximum distance (in sprite pixels) from the outer magenta background for an
# enclosed component to count as an aperture behind a thin rim (such as an
# overhanging glasses lens whose tinted magenta can deviate > 96 from the
# magenta-to-frame blend line). Measured on NB3 sheets: overhanging glasses
# lens gaps sit <= 1.3 sprite px (2-6 raw px) from the outer background, while
# interior painted details like console buttons sit >= 3.3 sprite px (16-30 raw px).
THIN_RIM_OUTER_BG_SPRITE_PX = 1.8


def _erode_unpadded_4(mask: np.ndarray) -> np.ndarray:
    """4-connected erosion that leaves pixels on the image border untouched."""
    out = mask.copy()
    out[1:, :] &= mask[:-1, :]
    out[:-1, :] &= mask[1:, :]
    out[:, 1:] &= mask[:, :-1]
    out[:, :-1] &= mask[:, 1:]
    return out


def _blend_deviation(
    rgb: np.ndarray, component: np.ndarray
) -> float:
    """Distance of a component's core colour from the background/surround blend line.

    A real background gap is background magenta, possibly blended with the
    colours around it by JPEG chroma subsampling or anti-aliasing, so its core
    lies close to the segment from ``KEY_MAGENTA_RGB`` to the median colour of
    the ring surrounding the component. Painted detail (for example a plum
    button) has its own hue and sits well off that segment.
    """
    ys, xs = np.nonzero(component)
    if len(ys) == 0:
        return 0.0
    h, w = component.shape
    pad = 3
    y0, y1 = max(0, int(ys.min()) - pad), min(h, int(ys.max()) + pad + 1)
    x0, x1 = max(0, int(xs.min()) - pad), min(w, int(xs.max()) + pad + 1)
    comp = component[y0:y1, x0:x1]
    patch_rgb = rgb[y0:y1, x0:x1]

    core = _erode_unpadded_4(_erode_unpadded_4(comp))
    if not core.any():
        core = _erode_unpadded_4(comp)
    if not core.any():
        core = comp
    d2 = dilate_4(comp, iterations=2)
    ring = dilate_4(d2, iterations=1) & ~d2
    if not ring.any():
        return 0.0
    core_colour = np.median(patch_rgb[core], axis=0)
    ring_colour = np.median(patch_rgb[ring], axis=0)
    direction = ring_colour - KEY_MAGENTA_RGB
    length_sq = float(np.dot(direction, direction))
    if length_sq == 0.0:
        return float(np.linalg.norm(core_colour - KEY_MAGENTA_RGB))
    t = float(np.clip(np.dot(core_colour - KEY_MAGENTA_RGB, direction) / length_sq, 0.0, 1.0))
    return float(np.linalg.norm(core_colour - (KEY_MAGENTA_RGB + t * direction)))


def _near_outer_background(
    component: np.ndarray,
    outer_background: np.ndarray,
    max_steps: int,
) -> bool:
    """True when `component` is within `max_steps` 4-connected pixels of `outer_background`."""
    ys, xs = np.nonzero(component)
    if len(ys) == 0 or max_steps <= 0:
        return False
    h, w = component.shape
    y0, y1 = max(0, int(ys.min()) - max_steps), min(h, int(ys.max()) + max_steps + 1)
    x0, x1 = max(0, int(xs.min()) - max_steps), min(w, int(xs.max()) + max_steps + 1)
    outer_crop = outer_background[y0:y1, x0:x1]
    if not outer_crop.any():
        return False
    comp_crop = component[y0:y1, x0:x1]
    return bool((dilate_4(comp_crop, iterations=max_steps) & outer_crop).any())


def protected_interior_detail_mask(
    rgb: np.ndarray,
    enclosed_candidates: np.ndarray,
    interior_seeds: np.ndarray,
    outer_background: np.ndarray | None = None,
) -> np.ndarray:
    """Return enclosed seeded components whose core colour is painted detail, not background."""
    protected = np.zeros(enclosed_candidates.shape, dtype=bool)
    seeded = interior_seeds & enclosed_candidates
    if not seeded.any():
        return protected
    h, w = enclosed_candidates.shape
    rim_steps = max(2, int(round(THIN_RIM_OUTER_BG_SPRITE_PX * min(h / CELL_H, w / CELL_W))))
    labels, _ = connected_components(enclosed_candidates, connectivity=4)
    for label in np.unique(labels[seeded]):
        if label == 0:
            continue
        component = labels == label
        if outer_background is not None and _near_outer_background(
            component, outer_background, rim_steps
        ):
            continue
        if _blend_deviation(rgb, component) >= INTERIOR_DETAIL_BLEND_MIN:
            protected |= component
    return protected


def chroma_key_magenta(rgba: np.ndarray) -> np.ndarray:
    """Key out flat #FF00FF magenta background and enclosed magenta holes with edge despill.

    Combines:
      1. Border flood-fill + interior pure-magenta hole seeding (so enclosed
         gaps between legs or arms and torso are cleanly punched out while
         interior clothing/skin/plum outlines stay intact).
      2. Aggressive 1-pixel fringe cleanup and unmixing + 2-pixel progressive
         magenta despill so warm dark pixel-art outlines remain sharp with zero
         pink/purple halo.
      3. Zeroing RGB on fully transparent pixels before downscaling so magenta
         never bleeds during resampling.
    """
    out = to_rgba_array(rgba).astype(np.float32)
    r, g, b, alpha = out[..., 0], out[..., 1], out[..., 2], out[..., 3]

    min_rb = np.minimum(r, b)
    magenta_excess = min_rb - g  # Pure #FF00FF -> 255
    rb_diff = np.abs(r - b)

    # Candidate background pixels: noticeably magenta or already transparent
    is_bg_candidate = (
        (alpha == 0.0)
        | ((magenta_excess > 45.0) & (rb_diff < 95.0) & (min_rb > 90.0))
    )

    # Interior hole seeds: unmistakable magenta (even after JPEG chroma subsampling).
    # Verified on base sheets: foreground max magenta_excess <= 30.
    interior_magenta = (
        (magenta_excess > 85.0)
        & (rb_diff < 65.0)
        & (r > 145.0)
        & (b > 145.0)
        & (g < 115.0)
    )

    # Enclosed candidate regions are keyed only through interior seeds. Some
    # painted details (plum console buttons inside a cream shell) satisfy the
    # seed test, so drop seeds that belong to a component whose core colour is
    # clearly off the background-to-surround blend line.
    border_seeds = np.zeros_like(interior_magenta)
    border_seeds[0, :] = True
    border_seeds[-1, :] = True
    border_seeds[:, 0] = True
    border_seeds[:, -1] = True
    outer_background = flood_fill_mask(is_bg_candidate, border_seeds, connectivity=4)
    enclosed_candidates = is_bg_candidate & ~outer_background
    protected_detail = protected_interior_detail_mask(
        out[..., :3], enclosed_candidates, interior_magenta, outer_background
    )

    enclosed_seeds = interior_magenta & enclosed_candidates & ~protected_detail
    if np.any(enclosed_seeds):
        bg_mask = outer_background | flood_fill_mask(
            enclosed_candidates, enclosed_seeds, connectivity=4
        )
    else:
        bg_mask = outer_background
    alpha[bg_mask] = 0.0

    # Inspect 1px fringe around keyed background and drop heavily contaminated fringe
    d1 = dilate_4(bg_mask)
    fringe_1 = d1 & (~bg_mask)
    f1_kill = fringe_1 & (magenta_excess > 55.0) & (g < 95.0) & (rb_diff < 95.0)
    if np.any(f1_kill):
        alpha[f1_kill] = 0.0
        bg_mask = bg_mask | f1_kill
        d1 = dilate_4(bg_mask)
        fringe_1 = d1 & (~bg_mask)

    fringe_2 = dilate_4(d1) & (~d1)

    # Unmix & despill remaining 1px fringe pixels without hurting dark warm plum outlines
    f1_despill = fringe_1 & (alpha > 0.0) & (magenta_excess > 18.0) & (rb_diff < 95.0)
    if np.any(f1_despill):
        excess = np.clip((magenta_excess[f1_despill] - 18.0) / 70.0, 0.0, 1.0)
        cap = g[f1_despill] + 12.0
        r[f1_despill] = np.minimum(r[f1_despill], cap)
        b[f1_despill] = np.minimum(b[f1_despill], cap)
        alpha[f1_despill] = alpha[f1_despill] * (1.0 - 0.55 * excess)

    # Soft despill on 2px fringe to catch JPEG chroma ringing
    f2_despill = fringe_2 & (alpha > 0.0) & (magenta_excess > 20.0) & (rb_diff < 95.0)
    if np.any(f2_despill):
        cap = g[f2_despill] + 14.0
        r[f2_despill] = np.minimum(r[f2_despill], cap)
        b[f2_despill] = np.minimum(b[f2_despill], cap)

    # Zero RGB on fully transparent pixels so resampling never leaks magenta
    zero_mask = alpha < 4.0
    alpha[zero_mask] = 0.0
    r[zero_mask] = 0.0
    g[zero_mask] = 0.0
    b[zero_mask] = 0.0

    out[..., 0] = np.clip(np.rint(r), 0, 255)
    out[..., 1] = np.clip(np.rint(g), 0, 255)
    out[..., 2] = np.clip(np.rint(b), 0, 255)
    out[..., 3] = np.clip(np.rint(alpha), 0, 255)
    return out.astype(np.uint8)


def palette_safe_downscale(cell_rgba: np.ndarray, target_size: Tuple[int, int]) -> np.ndarray:
    """Downscale a keyed RGBA cell using area averaging (BOX) with crisp alpha & despill.

    BOX resampling uses strictly non-negative weights (zero ringing / no new
    overshoot colors), is exact for integer downscale factors, and preserves
    crisp 1 px dark pixel-art outlines on fractional scales (e.g. 469x704 -> 96x144).
    """
    arr = to_rgba_array(cell_rgba).copy()
    arr[arr[..., 3] == 0] = 0

    src_h, src_w = arr.shape[:2]
    dst_w, dst_h = target_size
    if (src_w, src_h) == (dst_w, dst_h):
        resized = arr
    else:
        resample = (
            Image.Resampling.BOX
            if (src_w >= dst_w and src_h >= dst_h)
            else Image.Resampling.NEAREST
        )
        resized = np.asarray(
            Image.fromarray(arr, mode="RGBA").resize((dst_w, dst_h), resample),
            dtype=np.uint8,
        ).copy()

    # Crisp alpha edge matching extract_nb3_characters.py (~3-4% partial alpha)
    a = resized[..., 3]
    resized[..., 3] = np.where(a < 96, 0, np.where(a > 192, 255, a)).astype(np.uint8)

    # Final safety despill on any remaining edge pixel after resampling
    r = resized[..., 0].astype(np.int16)
    g = resized[..., 1].astype(np.int16)
    b = resized[..., 2].astype(np.int16)
    edge_mag = (
        (resized[..., 3] > 0)
        & ((np.minimum(r, b) - g) > 28)
        & (np.abs(r - b) < 75)
        & (np.minimum(r, b) > 90)
    )
    if np.any(edge_mag):
        cap = np.clip(g[edge_mag] + 12, 0, 255).astype(np.uint8)
        resized[..., 0][edge_mag] = np.minimum(resized[..., 0][edge_mag], cap)
        resized[..., 2][edge_mag] = np.minimum(resized[..., 2][edge_mag], cap)

    resized[resized[..., 3] == 0] = 0
    return resized


def _should_use_grid_mode(
    raw_w: int,
    raw_h: int,
    cell_shapes: List[Tuple[int, int]],
    bboxes: List[Tuple[int, int, int, int]],
) -> bool:
    """Decide whether a raw sheet is already framed to the 1:2 NB3 4x3 rig grid."""
    aspect = raw_w / max(1, raw_h)
    if abs(aspect - (SHEET_W / SHEET_H)) > 0.04:
        return False

    proj_feet: List[float] = []
    proj_heights: List[float] = []
    for (ch, _cw), (_bx0, by0, _bx1, by1) in zip(cell_shapes, bboxes):
        scale_y = CELL_H / max(1, ch)
        proj_feet.append((by1 - 1) * scale_y)
        proj_heights.append((by1 - by0) * scale_y)

    median_foot = float(np.median(proj_feet))
    median_height = float(np.median(proj_heights))
    return (
        abs(median_foot - FOOT_BASELINE_ROW) <= 6.0
        and 112.0 <= median_height <= 142.0
    )


def key_and_slice_sheet(
    image: Image.Image | Path | str,
    scale_mode: str = "auto",
) -> SliceResult:
    """Key magenta background, slice into 4x3 cells, and downscale to 288x576 RGBA.

    Args:
        image: Raw Gemini sprite sheet (PIL Image or path).
        scale_mode:
            - "auto" (default): uses direct 96x144 cell downscaling when the input
              is already framed to the 1:2 NB3 grid (preserving exact body scale
              even for tall hair/hats), otherwise falls back to "fit".
            - "grid": direct 96x144 palette-safe downscale per 4x3 cell.
            - "fit": uniform tight-bbox scaling (`TARGET_CHAR_H = 128`) and foot
              anchoring at `(48, 138)`, matching `extract_nb3_characters.py`.
    """
    if scale_mode not in ("auto", "grid", "fit"):
        raise ValueError(f"Unsupported scale_mode {scale_mode!r}; expected 'auto', 'grid', or 'fit'")

    if isinstance(image, (str, Path)):
        with Image.open(image) as opened:
            img = ImageOps.exif_transpose(opened).convert("RGBA")
    else:
        img = ImageOps.exif_transpose(image).convert("RGBA")

    w, h = img.size
    if w < COLS or h < ROWS:
        raise ValueError(f"Input image too small for a {ROWS}x{COLS} grid: {w}x{h}")

    cells_rgba: List[Tuple[int, int, np.ndarray]] = []
    bboxes: List[Tuple[int, int, int, int]] = []
    cell_shapes: List[Tuple[int, int]] = []

    for row in range(ROWS):
        y0 = int(round(row * h / ROWS))
        y1 = int(round((row + 1) * h / ROWS))
        for col in range(COLS):
            x0 = int(round(col * w / COLS))
            x1 = int(round((col + 1) * w / COLS))
            crop = np.asarray(img.crop((x0, y0, x1, y1)), dtype=np.uint8)
            keyed = chroma_key_magenta(crop)
            ys, xs = np.where(keyed[..., 3] > 32)
            if len(xs) == 0:
                raise ValueError(
                    f"Empty cell at row={row}, col={col} after magenta chroma-keying"
                )
            bx0, bx1 = int(xs.min()), int(xs.max()) + 1
            by0, by1 = int(ys.min()), int(ys.max()) + 1
            cells_rgba.append((row, col, keyed))
            bboxes.append((bx0, by0, bx1, by1))
            cell_shapes.append((y1 - y0, x1 - x0))

    resolved_mode = (
        ("grid" if _should_use_grid_mode(w, h, cell_shapes, bboxes) else "fit")
        if scale_mode == "auto"
        else scale_mode
    )

    sheet = Image.new("RGBA", (SHEET_W, SHEET_H), (0, 0, 0, 0))

    if resolved_mode == "grid":
        for row, col, keyed in cells_rgba:
            cell_96x144 = palette_safe_downscale(keyed, (CELL_W, CELL_H))
            sheet.paste(Image.fromarray(cell_96x144, mode="RGBA"), (col * CELL_W, row * CELL_H))
    else:
        # Uniform bbox scaling + foot anchor at (48, 138) matching extract_nb3_characters.py
        heights = [b[3] - b[1] for b in bboxes]
        widths = [b[2] - b[0] for b in bboxes]
        scale = min(TARGET_CHAR_H / max(heights), (CELL_W - 6) / max(widths))

        for (row, col, keyed), (bx0, by0, bx1, by1) in zip(cells_rgba, bboxes):
            tight = keyed[by0:by1, bx0:bx1]
            new_w = max(1, int(round(tight.shape[1] * scale)))
            new_h = max(1, int(round(tight.shape[0] * scale)))
            resized_arr = palette_safe_downscale(tight, (new_w, new_h))

            foot_band_h = max(4, int(new_h * 0.15))
            foot_alpha = resized_arr[new_h - foot_band_h :, :, 3]
            _fy, fx = np.where(foot_alpha > 128)
            if len(fx) == 0:
                _fy, fx = np.where(resized_arr[..., 3] > 32)
            foot_cx = int(round((int(fx.min()) + int(fx.max())) / 2.0)) if len(fx) > 0 else new_w // 2

            paste_x = col * CELL_W + (FOOT_ANCHOR_X - foot_cx)
            paste_x = max(col * CELL_W + 1, min((col + 1) * CELL_W - new_w - 1, paste_x))
            paste_y = row * CELL_H + (FOOT_ANCHOR_Y - new_h)
            paste_y = max(row * CELL_H, min((row + 1) * CELL_H - new_h, paste_y))

            sheet.alpha_composite(Image.fromarray(resized_arr, mode="RGBA"), (paste_x, paste_y))

    return SliceResult(
        sheet=sheet,
        scale_mode_used=resolved_mode,
        raw_size=(w, h),
        cell_bboxes=bboxes,
    )


def main(argv: List[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path, help="Raw Gemini 4x3 sprite sheet")
    parser.add_argument("--output", required=True, type=Path, help="Output 288x576 RGBA PNG path")
    parser.add_argument(
        "--scale-mode",
        choices=("auto", "grid", "fit"),
        default="auto",
        help="Downscale mode (default: auto)",
    )
    args = parser.parse_args(argv)

    result = key_and_slice_sheet(args.input, scale_mode=args.scale_mode)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    result.sheet.save(args.output, format="PNG", optimize=True)
    print(
        f"Saved {args.output} ({result.sheet.width}x{result.sheet.height}, "
        f"raw={result.raw_size[0]}x{result.raw_size[1]}, mode={result.scale_mode_used})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
