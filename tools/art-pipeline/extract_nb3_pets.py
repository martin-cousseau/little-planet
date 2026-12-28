#!/usr/bin/env python3
"""
Extract, chroma-key, colour-decontaminate, and foot-align Gemini Nano Banana 3
4x4 pet sprite sheets into crisp 512x512 transparent RGBA PNGs for Little Planet v2.

Expected raw Gemini NB3 inputs (2048x2048, 4 rows SE/SW/NW/NE x 4 cols
Idle/MoveA/MoveB/Rest, 512x512 raw cells on flat ~#FF00FF magenta background):
  - tools/art-pipeline/raw/pet_<species>_nb3_raw.png

Outputs (4 cols x 4 rows, 128x128 per cell -> 512x512 transparent RGBA PNG,
paws/talons aligned to PET_NB3_FOOT_X = 64, PET_NB3_FOOT_Y = 116):
  - public/assets/pets/<species>_nb3_4x4.png

Note: Only genuine Gemini Nano Banana 3 raw outputs should be processed into
public/assets/pets/. Never generate procedural or synthetic placeholder PNGs.
"""

from __future__ import annotations

import argparse
from collections import deque
from pathlib import Path
import sys
import numpy as np
from PIL import Image, ImageDraw

REPO_ROOT = Path(__file__).resolve().parents[2]
RAW_DIR = REPO_ROOT / "tools" / "art-pipeline" / "raw"
OUT_DIR = REPO_ROOT / "public" / "assets" / "pets"

CELL_W = 128
CELL_H = 128
COLS = 4
ROWS = 4
# Target sprite height inside each 128x128 cell (leaves clean headroom & margins)
TARGET_PET_H = 96
# Exact paw/talon baseline y coordinate in every 128x128 cell (matches PET_NB3_FOOT_Y)
FOOT_BASELINE_Y = 116
# Horizontal foot anchor (matches PET_NB3_FOOT_X)
FOOT_CENTER_X = 64

# Expected final sheet dimensions
SHEET_W = CELL_W * COLS  # 512
SHEET_H = CELL_H * ROWS  # 512


def dilate_4(mask: np.ndarray, steps: int = 1) -> np.ndarray:
    out = mask.copy()
    for _ in range(steps):
        nxt = out.copy()
        nxt[1:, :] |= out[:-1, :]
        nxt[:-1, :] |= out[1:, :]
        nxt[:, 1:] |= out[:, :-1]
        nxt[:, :-1] |= out[:, 1:]
        out = nxt
    return out


def sample_sheet_bg(rgb: np.ndarray) -> np.ndarray:
    """Sample the flat background magenta RGB from the outer 2px border of the raw sheet."""
    border = np.concatenate(
        [
            rgb[0:2, :, :].reshape(-1, 3),
            rgb[-2:, :, :].reshape(-1, 3),
            rgb[:, 0:2, :].reshape(-1, 3),
            rgb[:, -2:, :].reshape(-1, 3),
        ],
        axis=0,
    )
    return np.median(border.astype(np.float32), axis=0)


def flood_fill_bg(candidate: np.ndarray, seeds: np.ndarray) -> np.ndarray:
    """BFS flood-fill over 4-connected True pixels in candidate starting from seeds."""
    h, w = candidate.shape
    visited = np.zeros((h, w), dtype=bool)
    sy, sx = np.where(candidate & seeds)
    q = deque(zip(sy.tolist(), sx.tolist()))
    visited[sy, sx] = True
    while q:
        y, x = q.popleft()
        if y > 0 and candidate[y - 1, x] and not visited[y - 1, x]:
            visited[y - 1, x] = True
            q.append((y - 1, x))
        if y + 1 < h and candidate[y + 1, x] and not visited[y + 1, x]:
            visited[y + 1, x] = True
            q.append((y + 1, x))
        if x > 0 and candidate[y, x - 1] and not visited[y, x - 1]:
            visited[y, x - 1] = True
            q.append((y, x - 1))
        if x + 1 < w and candidate[y, x + 1] and not visited[y, x + 1]:
            visited[y, x + 1] = True
            q.append((y, x + 1))
    return visited


def unmix_magenta_pixels(
    r: np.ndarray,
    g: np.ndarray,
    b: np.ndarray,
    alpha: np.ndarray,
    mask: np.ndarray,
    bg_rgb: np.ndarray,
) -> None:
    """
    Colour-decontaminate pixels blended over flat magenta background:
      C = fg_alpha * F + (1 - fg_alpha) * BG

    For warm/neutral sprite colours (dark outlines, fur, cream bellies, white
    whiskers, warm salmon-pink inner ears/noses where B <= G), foreground
    magenta excess min(F_r, F_b) - F_g <= 0, so the background mixing fraction is
      t = (min(C_r, C_b) - C_g) / (min(BG_r, BG_b) - BG_g).
    Un-mixing F = (C - t * BG) / (1 - t) recovers true foreground colour (both
    dark brown outlines AND pure white whiskers) with smooth anti-aliased alpha
    and mathematically drives magenta excess to 0.
    """
    if not np.any(mask):
        return

    bg_r, bg_g, bg_b = float(bg_rgb[0]), float(bg_rgb[1]), float(bg_rgb[2])
    bg_me = max(1.0, min(bg_r, bg_b) - bg_g)

    cr = r[mask]
    cg = g[mask]
    cb = b[mask]
    ca = alpha[mask]

    me = np.minimum(cr, cb) - cg
    # Estimate background mixing fraction t in [0, 1]
    t = np.clip(me / bg_me, 0.0, 0.995)
    fg_a = np.clip(1.0 - t, 0.005, 1.0)

    fr = np.clip((cr - t * bg_r) / fg_a, 0.0, 255.0)
    fg = np.clip((cg - t * bg_g) / fg_a, 0.0, 255.0)
    fb = np.clip((cb - t * bg_b) / fg_a, 0.0, 255.0)

    # Guard against residual magenta from slight bg_r != bg_b asymmetry
    cap = fg + 4.0
    fr = np.minimum(fr, np.where(fb > fg + 4.0, cap, fr))
    fb = np.minimum(fb, cap)

    # Dark outline anti-aliasing noise guard: when a pixel was mostly magenta
    # over a dark outline (low green, high t), slight green noise can inflate
    # un-mixed RGB toward pale gray if fg_a is very small. Dampen low-green
    # faint fringes cleanly.
    faint_dark = (cg < 40.0) & (t > 0.62)
    if np.any(faint_dark):
        damp = np.clip((0.80 - t[faint_dark]) / 0.18, 0.0, 1.0)
        fg_a[faint_dark] *= damp
        # Clamp un-mixed colour toward dark brown outline range so no pale halo appears
        fr[faint_dark] = np.minimum(fr[faint_dark], 95.0)
        fg[faint_dark] = np.minimum(fg[faint_dark], 55.0)
        fb[faint_dark] = np.minimum(fb[faint_dark], 48.0)

    new_alpha = ca * fg_a
    # Zero very faint background residue cleanly
    dead = new_alpha < 10.0
    new_alpha[dead] = 0.0
    fr[dead] = 0.0
    fg[dead] = 0.0
    fb[dead] = 0.0

    r[mask] = fr
    g[mask] = fg
    b[mask] = fb
    alpha[mask] = new_alpha


def chroma_key_magenta(rgba: np.ndarray, bg_rgb: np.ndarray) -> np.ndarray:
    """
    Remove flat ~#FF00FF magenta background (both exterior AND enclosed interior
    holes such as Shiba's curled tail loop, gaps between legs, and owl feather/
    talon crevices) while preserving warm pink inner ears, noses, tongues, and
    delicate white whiskers.

    Uses sampled sheet background comparison + BFS flood-fill + 6px analytical
    colour-decontamination un-mixing so zero pink/purple halo remains.
    """
    out = rgba.astype(np.float32).copy()
    r, g, b, alpha = out[..., 0], out[..., 1], out[..., 2], out[..., 3]

    bg_r, bg_g, bg_b = float(bg_rgb[0]), float(bg_rgb[1]), float(bg_rgb[2])
    min_rb = np.minimum(r, b)
    me = min_rb - g
    rb_diff = np.abs(r - b)
    dist_bg = np.sqrt((r - bg_r) ** 2 + (g - bg_g) ** 2 + (b - bg_b) ** 2)

    # 1. Pure background pixels (exterior + enclosed interior holes).
    #    Strict green ceiling (g < 45) ensures delicate white whiskers (g >= 58)
    #    and warm pink inner ears/noses (g > 80, B <= G) are NEVER marked as
    #    pure background.
    is_bg_candidate = (
        (dist_bg < 82.0)
        & (me > 155.0)
        & (g < 45.0)
        & (rb_diff < 50.0)
    )

    # Seeds: outer border of the cell + any enclosed interior region very close
    # to the sampled flat sheet magenta background.
    interior_hole_seeds = (
        (dist_bg < 72.0)
        & (me > 160.0)
        & (g < 42.0)
        & (rb_diff < 45.0)
    )
    seeds = interior_hole_seeds.copy()
    seeds[0, :] = True
    seeds[-1, :] = True
    seeds[:, 0] = True
    seeds[:, -1] = True

    bg_mask = flood_fill_bg(is_bg_candidate, seeds)

    # Also treat tiny enclosed narrow crevices (e.g., 1-4px magenta gaps between
    # dark outlines/feathers where surrounding dark outline slightly lowers R/B)
    # as background seeds for decontamination so no magenta dot stays trapped.
    crevice_magenta = (
        (~bg_mask)
        & (me > 115.0)
        & (g < 48.0)
        & (rb_diff < 48.0)
        & (min_rb > 150.0)
    )
    # Very strong crevice magenta (essentially pure bg darkened slightly) -> kill directly
    crevice_kill = crevice_magenta & (me > 145.0) & (g < 35.0)
    bg_mask |= crevice_kill

    # Clear pure background pixels completely (zero RGB prevents bleed on smoothing)
    alpha[bg_mask] = 0.0
    r[bg_mask] = 0.0
    g[bg_mask] = 0.0
    b[bg_mask] = 0.0

    # 2. Colour-decontaminate anti-aliased edge zone around both exterior and
    #    interior background masks (raw 2048px sheets have a 3-5px AA transition),
    #    plus any isolated crevice magenta pixels.
    edge_zone = (dilate_4(bg_mask | crevice_magenta, steps=6)) & (~bg_mask)
    # Apply analytical un-mixing to every edge-zone pixel carrying magenta spill.
    # Warm pink inner ears/noses have B <= G (me <= 0) and are unaffected.
    to_unmix = edge_zone & (me > 8.0) & (rb_diff < 95.0)
    unmix_magenta_pixels(r, g, b, alpha, to_unmix, bg_rgb)

    # Also catch any rare stray high-magenta pixel outside the 6px zone (e.g.
    # deep narrow crevice between overlapping outlines) without touching
    # genuine dark plum shadow lines (me ~ 16-25) or warm pinks (me <= 0).
    stray_magenta = (
        (alpha > 0.0)
        & (~to_unmix)
        & (me > 40.0)
        & (rb_diff < 75.0)
        & (g < 150.0)
    )
    unmix_magenta_pixels(r, g, b, alpha, stray_magenta, bg_rgb)

    # Guarantee zero RGB on all fully transparent pixels
    zero_a = alpha <= 0.0
    r[zero_a] = 0.0
    g[zero_a] = 0.0
    b[zero_a] = 0.0

    out[..., 0] = np.clip(np.round(r), 0, 255)
    out[..., 1] = np.clip(np.round(g), 0, 255)
    out[..., 2] = np.clip(np.round(b), 0, 255)
    out[..., 3] = np.clip(np.round(alpha), 0, 255)
    return out.astype(np.uint8)


def post_resize_clean(arr: np.ndarray, bg_rgb: np.ndarray) -> np.ndarray:
    """
    Post-LANCZOS cleanup at 128x128 cell resolution:
    - Prunes invisible LANCZOS negative-lobe dust (alpha < 8) while keeping
      smooth anti-aliased alpha across 8..255 (no jagged hard thresholding).
    - Decontaminates any semi-transparent or edge pixel with residual magenta.
    - Guarantees (0, 0, 0, 0) on every fully transparent pixel so browser
      bilinear/bicubic smoothing never bleeds magenta.
    """
    out = arr.astype(np.float32).copy()
    r, g, b, alpha = out[..., 0], out[..., 1], out[..., 2], out[..., 3]

    # Remove faint LANCZOS ringing dust only; keep soft anti-aliased alpha
    alpha[alpha < 8.0] = 0.0

    # Identify semi-transparent pixels and 1px border around transparency
    transparent = alpha == 0.0
    semi_or_edge = (~transparent) & ((alpha < 250.0) | dilate_4(transparent, steps=1))

    me = np.minimum(r, b) - g
    rb_diff = np.abs(r - b)

    # Gentle despill on any edge / semi-transparent pixel with residual magenta
    # or LANCZOS-ringing blue-above-green cast (warm pink ears/noses have B <= G).
    edge_mag = semi_or_edge & (me > 12.0)
    if np.any(edge_mag):
        cap = g[edge_mag] + 4.0
        b_orig = arr[..., 2].astype(np.float32)[edge_mag]
        b[edge_mag] = np.minimum(b[edge_mag], cap)
        # Only pull down R when R and B are balanced (true magenta cast); keep warm reds warm
        balanced = rb_diff[edge_mag] < 85.0
        if np.any(balanced):
            r_vals = r[edge_mag]
            g_vals = g[edge_mag]
            r_excess = r_vals - g_vals
            b_excess = b_orig - g_vals
            magenta_part = np.minimum(r_excess, b_excess)
            r_vals[balanced] = np.clip(r_vals[balanced] - magenta_part[balanced] * 0.85, 0.0, 255.0)
            r[edge_mag] = r_vals

    # Safety check: any remaining visible pixel with high magenta excess (e.g.
    # deep interior crevice residue) gets despilled cleanly
    any_mag = (~transparent) & (me > 32.0) & (rb_diff < 80.0)
    if np.any(any_mag):
        cap = g[any_mag] + 6.0
        b[any_mag] = np.minimum(b[any_mag], cap)
        r[any_mag] = np.minimum(r[any_mag], np.maximum(g[any_mag] + 18.0, cap))

    # Zero RGB on all fully transparent pixels
    zero_a = alpha <= 0.0
    r[zero_a] = 0.0
    g[zero_a] = 0.0
    b[zero_a] = 0.0
    alpha[zero_a] = 0.0

    out[..., 0] = np.clip(np.round(r), 0, 255)
    out[..., 1] = np.clip(np.round(g), 0, 255)
    out[..., 2] = np.clip(np.round(b), 0, 255)
    out[..., 3] = np.clip(np.round(alpha), 0, 255)
    return out.astype(np.uint8)


def compute_foot_anchor_x(alpha: np.ndarray) -> int:
    """
    Compute the horizontal foot anchor inside a tightly-cropped resized sprite.
    Anchors on the bottom 20% paw/talon band so sweeping tails do not cause
    horizontal jitter, with a gentle guard for mid-air leap / downward wingtip
    poses where the bottom 20% band represents only one extremity.
    """
    h, w = alpha.shape
    foot_band_h = max(4, int(round(h * 0.20)))
    foot_alpha = alpha[h - foot_band_h :, :]
    _, fx = np.where(foot_alpha > 128)
    if len(fx) == 0:
        _, fx = np.where(foot_alpha > 32)
    foot_cx = (fx.min() + fx.max()) / 2.0 if len(fx) > 0 else w / 2.0

    # Body center of mass for outlier guard (e.g. bunny leap / owl downstroke)
    _, all_x = np.where(alpha > 64)
    if len(all_x) > 0:
        com_x = float(all_x.mean())
        max_dev = 0.14 * w
        if abs(foot_cx - com_x) > max_dev:
            foot_cx = com_x + np.sign(foot_cx - com_x) * max_dev

    return int(round(foot_cx))


def process_pet_sheet(
    src_path: Path,
    dst_path: Path,
    target_height: int = TARGET_PET_H,
) -> None:
    img = Image.open(src_path).convert("RGBA")
    w, h = img.size
    print(f"Processing {src_path.name}: {w}x{h}")

    raw_cell_w = w // COLS
    raw_cell_h = h // ROWS
    if raw_cell_w <= 0 or raw_cell_h <= 0:
        raise RuntimeError(f"Invalid sheet dimensions {w}x{h} for {COLS}x{ROWS} grid")

    full_arr = np.array(img)
    bg_rgb = sample_sheet_bg(full_arr[..., :3])
    print(f"  Sampled sheet bg RGB: ({bg_rgb[0]:.1f}, {bg_rgb[1]:.1f}, {bg_rgb[2]:.1f})")

    cells_rgba = []
    bboxes = []
    for row in range(ROWS):
        for col in range(COLS):
            x0 = col * raw_cell_w
            y0 = row * raw_cell_h
            crop = full_arr[y0 : y0 + raw_cell_h, x0 : x0 + raw_cell_w].copy()
            keyed = chroma_key_magenta(crop, bg_rgb)
            ys, xs = np.where(keyed[..., 3] > 32)
            if len(xs) == 0:
                raise RuntimeError(f"Empty cell at row={row}, col={col} in {src_path.name}")
            bx0, bx1 = int(xs.min()), int(xs.max()) + 1
            by0, by1 = int(ys.min()), int(ys.max()) + 1
            cells_rgba.append((row, col, keyed))
            bboxes.append((bx0, by0, bx1, by1))

    # One uniform scale per sheet so animation frames never jitter in size
    # and sleeping/rest poses naturally remain shorter.
    heights = [b[3] - b[1] for b in bboxes]
    widths = [b[2] - b[0] for b in bboxes]
    max_h = max(heights)
    max_w = max(widths)
    scale = min(target_height / max_h, (CELL_W - 6) / max_w)
    print(
        f"  Raw bbox W: {min(widths)}..{max_w}, H: {min(heights)}..{max_h} -> uniform scale={scale:.4f}"
    )

    sheet_arr = np.zeros((SHEET_H, SHEET_W, 4), dtype=np.uint8)
    for (row, col, keyed), (bx0, by0, bx1, by1) in zip(cells_rgba, bboxes):
        # Include 1px transparent padding around tight crop so LANCZOS never
        # clips edge anti-aliasing at the crop border.
        pad = 2
        px0 = max(0, bx0 - pad)
        py0 = max(0, by0 - pad)
        px1 = min(raw_cell_w, bx1 + pad)
        py1 = min(raw_cell_h, by1 + pad)
        tight_pad = Image.fromarray(keyed[py0:py1, px0:px1], mode="RGBA")
        new_w = max(1, int(round(tight_pad.width * scale)))
        new_h = max(1, int(round(tight_pad.height * scale)))
        resized = tight_pad.resize((new_w, new_h), Image.Resampling.LANCZOS)
        arr = post_resize_clean(np.array(resized), bg_rgb)

        # Re-tighten to actual non-transparent pixels after LANCZOS
        rys, rxs = np.where(arr[..., 3] > 0)
        if len(rxs) == 0:
            raise RuntimeError(f"Empty resized cell at row={row}, col={col} in {src_path.name}")
        tx0, tx1 = int(rxs.min()), int(rxs.max()) + 1
        ty0, ty1 = int(rys.min()), int(rys.max()) + 1
        arr = arr[ty0:ty1, tx0:tx1]
        sub_h, sub_w = arr.shape[:2]

        # Align paw/talon baseline to FOOT_BASELINE_Y=116 and foot center to FOOT_CENTER_X=64
        foot_cx = compute_foot_anchor_x(arr[..., 3])
        cell_x = FOOT_CENTER_X - foot_cx
        cell_x = max(1, min(CELL_W - sub_w - 1, cell_x))
        cell_y = max(1, min(CELL_H - sub_h - 1, FOOT_BASELINE_Y - sub_h))

        dst_x = col * CELL_W + cell_x
        dst_y = row * CELL_H + cell_y
        sheet_arr[dst_y : dst_y + sub_h, dst_x : dst_x + sub_w] = arr

    # Final invariant: every transparent pixel has zero RGB
    sheet_arr[sheet_arr[..., 3] == 0, :3] = 0
    sheet = Image.fromarray(sheet_arr, mode="RGBA")

    dst_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(dst_path, format="PNG", optimize=True)
    rel = dst_path.relative_to(REPO_ROOT) if dst_path.is_relative_to(REPO_ROOT) else dst_path
    print(f"  Saved {rel} ({sheet.size[0]}x{sheet.size[1]}, {dst_path.stat().st_size} bytes)")


def verify_sheet(path: Path) -> tuple[bool, dict[str, object]]:
    """
    Verify an extracted 4x4 NB3 pet sheet:
    - Dimensions must be 512x512 RGBA
    - All 4 sheet corners must be fully transparent (alpha == 0)
    - Zero visible pixels with magenta fringe:
        alpha > 0 AND min(R, B) - G > 60 AND |R - B| < 80
        (note: warm legitimate pink inner ears/noses have B <= G so min(R,B)-G <= 0)
    - Zero fully transparent pixels with non-zero RGB (prevents smoothing bleed)
    """
    im = Image.open(path).convert("RGBA")
    w, h = im.size
    arr = np.array(im)
    r = arr[..., 0].astype(np.int16)
    g = arr[..., 1].astype(np.int16)
    b = arr[..., 2].astype(np.int16)
    a = arr[..., 3]

    me = np.minimum(r, b) - g
    rb_diff = np.abs(r - b)

    # Magenta fringe pixels (strictly excludes warm pinks where R > G >= B)
    fringe_mask = (a > 0) & (me > 60) & (rb_diff < 80)
    # Also track any mild magenta tint (me > 30) for diagnostic transparency
    mild_fringe_mask = (a > 0) & (me > 30) & (rb_diff < 80)

    corners = [
        int(a[0, 0]),
        int(a[0, w - 1]),
        int(a[h - 1, 0]),
        int(a[h - 1, w - 1]),
    ]
    corners_transparent = all(c == 0 for c in corners)
    transparent_dirty_rgb = int(((a == 0) & ((r != 0) | (g != 0) | (b != 0))).sum())
    fringe_count = int(fringe_mask.sum())
    mild_fringe_count = int(mild_fringe_mask.sum())
    semi_alpha_count = int(((a > 0) & (a < 255)).sum())

    # Check every cell has non-empty sprite pixels
    empty_cells = []
    if w == SHEET_W and h == SHEET_H:
        for row in range(ROWS):
            for col in range(COLS):
                cell_a = a[row * CELL_H : (row + 1) * CELL_H, col * CELL_W : (col + 1) * CELL_W]
                if int((cell_a > 32).sum()) < 50:
                    empty_cells.append((row, col))

    ok = (
        w == SHEET_W
        and h == SHEET_H
        and fringe_count == 0
        and corners_transparent
        and transparent_dirty_rgb == 0
        and len(empty_cells) == 0
    )
    return ok, {
        "file": path.name,
        "width": w,
        "height": h,
        "bytes": path.stat().st_size,
        "fringe_count": fringe_count,
        "mild_fringe_count": mild_fringe_count,
        "corners_alpha": corners,
        "corners_transparent": corners_transparent,
        "transparent_dirty_rgb": transparent_dirty_rgb,
        "semi_alpha_pixels": semi_alpha_count,
        "empty_cells": empty_cells,
    }


def generate_contact_sheets(sheet_paths: list[Path], review_dir: Path) -> None:
    """
    Generate visual QA contact sheets compositing all extracted pet outputs over
    both a light warm cream background and a dark espresso background, at 1x and 2x.
    """
    review_dir.mkdir(parents=True, exist_ok=True)
    backgrounds = [
        ("light", (245, 237, 224, 255), (90, 70, 55, 255), (210, 198, 182, 255)),
        ("dark", (30, 22, 18, 255), (242, 232, 218, 255), (65, 52, 44, 255)),
    ]

    for scale in (1, 2):
        for bg_name, bg_rgba, text_rgba, grid_rgba in backgrounds:
            tile_w = SHEET_W * scale
            tile_h = SHEET_H * scale
            header_h = 28 * scale
            pad = 16 * scale
            grid_cols = 3
            grid_rows = (len(sheet_paths) + grid_cols - 1) // grid_cols
            canvas_w = pad + grid_cols * (tile_w + pad)
            canvas_h = pad + grid_rows * (tile_h + header_h + pad)
            canvas = Image.new("RGBA", (canvas_w, canvas_h), bg_rgba)
            draw = ImageDraw.Draw(canvas)

            for idx, p in enumerate(sheet_paths):
                r_idx = idx // grid_cols
                c_idx = idx % grid_cols
                ox = pad + c_idx * (tile_w + pad)
                oy = pad + r_idx * (tile_h + header_h + pad)

                draw.text((ox + 4, oy + 4 * scale), p.stem, fill=text_rgba)
                sy = oy + header_h

                # Draw subtle cell grid and foot baseline guides (y=116, x=64)
                for gx in range(COLS + 1):
                    lx = ox + gx * CELL_W * scale
                    draw.line([(lx, sy), (lx, sy + tile_h)], fill=grid_rgba, width=1)
                for gy in range(ROWS + 1):
                    ly = sy + gy * CELL_H * scale
                    draw.line([(ox, ly), (ox + tile_w, ly)], fill=grid_rgba, width=1)
                for row in range(ROWS):
                    by = sy + (row * CELL_H + FOOT_BASELINE_Y) * scale
                    draw.line([(ox, by), (ox + tile_w, by)], fill=(180, 120, 90, 110), width=1)

                sprite = Image.open(p).convert("RGBA")
                if scale > 1:
                    sprite = sprite.resize((tile_w, tile_h), Image.Resampling.NEAREST)
                canvas.alpha_composite(sprite, (ox, sy))

            out_file = review_dir / f"pets_qa_{bg_name}_{scale}x.png"
            canvas.convert("RGB").save(out_file, format="PNG", optimize=True)
            print(f"  QA sheet saved: {out_file} ({canvas.size[0]}x{canvas.size[1]})")

    # Also build a tight 2x closeup strip of Row 0 (SE Idle, Move A, Move B, Rest)
    # on split light/dark background for fine edge/hole/whisker inspection.
    closeup_scale = 2
    row_w = SHEET_W * closeup_scale
    row_h = CELL_H * closeup_scale
    pad = 12
    total_w = row_w * 2 + pad * 3
    total_h = pad + len(sheet_paths) * (row_h + pad)
    closeup = Image.new("RGBA", (total_w, total_h), (128, 128, 128, 255))
    cdraw = ImageDraw.Draw(closeup)
    for idx, p in enumerate(sheet_paths):
        y = pad + idx * (row_h + pad)
        sprite = Image.open(p).convert("RGBA").crop((0, 0, SHEET_W, CELL_H))
        sprite_2x = sprite.resize((row_w, row_h), Image.Resampling.NEAREST)
        # Left half: light bg, Right half: dark bg
        cdraw.rectangle([pad, y, pad + row_w - 1, y + row_h - 1], fill=(245, 237, 224, 255))
        cdraw.rectangle([pad * 2 + row_w, y, pad * 2 + row_w * 2 - 1, y + row_h - 1], fill=(24, 18, 16, 255))
        closeup.alpha_composite(sprite_2x, (pad, y))
        closeup.alpha_composite(sprite_2x, (pad * 2 + row_w, y))
    closeup_path = review_dir / "pets_qa_row0_closeup_2x.png"
    closeup.convert("RGB").save(closeup_path, format="PNG", optimize=True)
    print(f"  QA closeup saved: {closeup_path} ({closeup.size[0]}x{closeup.size[1]})")


def output_name_for_raw(raw_path: Path) -> Path:
    stem = raw_path.stem
    if stem.startswith("pet_"):
        stem = stem[len("pet_") :]
    if stem.endswith("_nb3_raw"):
        stem = stem[: -len("_nb3_raw")]
    return OUT_DIR / f"{stem}_nb3_4x4.png"


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Extract Gemini Nano Banana 3 4x4 pet sheets into 512x512 (128x128 cell) transparent RGBA PNGs."
    )
    parser.add_argument("--input", type=Path, help="Single raw NB3 4x4 PNG path to extract.")
    parser.add_argument("--output", type=Path, help="Destination PNG path (used with --input).")
    parser.add_argument(
        "--target-height",
        type=int,
        default=TARGET_PET_H,
        help=f"Target sprite height inside each {CELL_W}x{CELL_H} cell (default: {TARGET_PET_H}).",
    )
    parser.add_argument(
        "--verify",
        action="store_true",
        help="Verify extracted 512x512 pet sheets (dimensions, magenta fringe count, corner transparency, clean zero-alpha RGB).",
    )
    parser.add_argument(
        "--contact-sheet",
        type=Path,
        help="Directory where light/dark 1x and 2x visual QA contact sheets will be written.",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)

    extracted: list[Path] = []
    if args.input:
        dst = args.output or output_name_for_raw(args.input)
        process_pet_sheet(args.input, dst, target_height=args.target_height)
        extracted.append(dst)
    elif not args.verify or (RAW_DIR.exists() and not list(OUT_DIR.glob("*_nb3_4x4.png"))):
        raw_files = sorted(RAW_DIR.glob("pet_*_nb3_raw.png")) if RAW_DIR.exists() else []
        if not raw_files and not args.verify:
            print(
                f"No raw Gemini NB3 pet sheets found in {RAW_DIR} (expected pet_<species>_nb3_raw.png)."
            )
            return 0
        for raw_path in raw_files:
            dst = output_name_for_raw(raw_path)
            process_pet_sheet(raw_path, dst, target_height=args.target_height)
            extracted.append(dst)

    verify_targets = extracted if extracted else sorted(OUT_DIR.glob("*_nb3_4x4.png"))

    if args.contact_sheet:
        if not verify_targets:
            print(f"No extracted pet sheets found in {OUT_DIR} for contact sheet.", file=sys.stderr)
            return 1
        generate_contact_sheets(verify_targets, args.contact_sheet)

    if args.verify:
        if not verify_targets:
            print(f"No extracted pet sheets found in {OUT_DIR} to verify.", file=sys.stderr)
            return 1
        print("\nVerification Report:")
        all_ok = True
        for p in verify_targets:
            ok, stats = verify_sheet(p)
            status = "PASS" if ok else "FAIL"
            print(
                f"  [{status}] {stats['file']}: {stats['width']}x{stats['height']}, "
                f"{stats['bytes']} bytes, fringe(>60)={stats['fringe_count']}, "
                f"mild(>30)={stats['mild_fringe_count']}, corners_alpha={stats['corners_alpha']}, "
                f"dirty_zero_rgb={stats['transparent_dirty_rgb']}, semi_alpha={stats['semi_alpha_pixels']}"
            )
            if not ok:
                all_ok = False
        return 0 if all_ok else 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
