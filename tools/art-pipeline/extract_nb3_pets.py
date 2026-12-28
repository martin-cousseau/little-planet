#!/usr/bin/env python3
"""
Extract, chroma-key, despill, and foot-align Gemini Nano Banana 3 `quad_pet_64`
4x4 pet sprite sheets into crisp transparent PNGs for Little Planet v2.

Expected raw Gemini NB3 inputs (4 rows SE/SW/NW/NE x 4 cols Idle/MoveA/MoveB/Rest
on flat #FF00FF magenta background):
  - tools/art-pipeline/raw/pet_<species>_<variant>_nb3_raw.png

Outputs (4 cols x 4 rows, 64x64 per cell -> 256x256 transparent RGBA PNG,
paws/talons aligned to PET_NB3_FOOT_X = 32, PET_NB3_FOOT_Y = 58):
  - public/assets/pets/<species>_<variant>_nb3_4x4.png

Note: Only genuine Gemini Nano Banana 3 raw outputs should be processed into
public/assets/pets/. Never generate procedural or synthetic placeholder PNGs.
"""

from __future__ import annotations

import argparse
from collections import deque
from pathlib import Path
import sys
import numpy as np
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[2]
RAW_DIR = REPO_ROOT / "tools" / "art-pipeline" / "raw"
OUT_DIR = REPO_ROOT / "public" / "assets" / "pets"

CELL_W = 64
CELL_H = 64
COLS = 4
ROWS = 4
# Target sprite height inside each 64x64 cell (matches procedural 64x64 proportions)
TARGET_PET_H = 48
# Exact paw/talon baseline y coordinate in every 64x64 cell (matches PET_NB3_FOOT_Y)
FOOT_BASELINE_Y = 58
# Horizontal foot anchor (matches PET_NB3_FOOT_X)
FOOT_CENTER_X = 32


def dilate_4(mask: np.ndarray) -> np.ndarray:
    out = mask.copy()
    out[1:, :] |= mask[:-1, :]
    out[:-1, :] |= mask[1:, :]
    out[:, 1:] |= mask[:, :-1]
    out[:, :-1] |= mask[:, 1:]
    return out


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


def chroma_key_magenta(rgba: np.ndarray) -> np.ndarray:
    """
    Remove flat #FF00FF magenta background with zero pink/purple halo.
    Uses border + pure-magenta BFS flood-fill + 2px edge despill so interior
    pet features (pink inner ears, noses, tongues, warm fur) are preserved.
    """
    out = rgba.astype(np.float32).copy()
    r, g, b = out[..., 0], out[..., 1], out[..., 2]

    min_rb = np.minimum(r, b)
    magenta_excess = min_rb - g
    rb_diff = np.abs(r - b)

    is_bg_candidate = (magenta_excess > 45.0) & (rb_diff < 95.0) & (min_rb > 90.0)
    pure_magenta = (
        (magenta_excess > 110.0)
        & (rb_diff < 55.0)
        & (r > 160.0)
        & (b > 160.0)
        & (g < 110.0)
    )

    seeds = pure_magenta.copy()
    seeds[0, :] = True
    seeds[-1, :] = True
    seeds[:, 0] = True
    seeds[:, -1] = True

    bg_mask = flood_fill_bg(is_bg_candidate, seeds)

    alpha = out[..., 3]
    alpha[bg_mask] = 0.0

    # Inspect 1px and 2px fringe around background
    d1 = dilate_4(bg_mask)
    fringe_1 = d1 & (~bg_mask)
    fringe_2 = dilate_4(d1) & (~d1)

    # Kill heavily magenta-contaminated 1px fringe pixels
    f1_kill = fringe_1 & (magenta_excess > 55.0) & (g < 90.0)
    alpha[f1_kill] = 0.0

    # Despill remaining 1px and 2px fringe pixels
    f1_despill = fringe_1 & (~f1_kill) & (magenta_excess > 20.0) & (rb_diff < 95.0)
    if np.any(f1_despill):
        cap = g[f1_despill] + 14.0
        r[f1_despill] = np.minimum(r[f1_despill], cap)
        b[f1_despill] = np.minimum(b[f1_despill], cap)
        excess = np.clip((magenta_excess[f1_despill] - 20.0) / 70.0, 0.0, 1.0)
        alpha[f1_despill] = alpha[f1_despill] * (1.0 - 0.55 * excess)

    f2_despill = fringe_2 & (magenta_excess > 20.0) & (rb_diff < 95.0)
    if np.any(f2_despill):
        cap = g[f2_despill] + 16.0
        r[f2_despill] = np.minimum(r[f2_despill], cap)
        b[f2_despill] = np.minimum(b[f2_despill], cap)

    out[..., 0] = np.clip(r, 0, 255)
    out[..., 1] = np.clip(g, 0, 255)
    out[..., 2] = np.clip(b, 0, 255)
    out[..., 3] = np.clip(alpha, 0, 255)
    return out.astype(np.uint8)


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

    cells_rgba = []
    bboxes = []
    for row in range(ROWS):
        for col in range(COLS):
            x0 = col * raw_cell_w
            y0 = row * raw_cell_h
            crop = np.array(img.crop((x0, y0, x0 + raw_cell_w, y0 + raw_cell_h)))
            keyed = chroma_key_magenta(crop)
            ys, xs = np.where(keyed[..., 3] > 32)
            if len(xs) == 0:
                raise RuntimeError(f"Empty cell at row={row}, col={col} in {src_path.name}")
            bx0, bx1 = int(xs.min()), int(xs.max()) + 1
            by0, by1 = int(ys.min()), int(ys.max()) + 1
            cells_rgba.append((row, col, keyed))
            bboxes.append((bx0, by0, bx1, by1))

    heights = [b[3] - b[1] for b in bboxes]
    widths = [b[2] - b[0] for b in bboxes]
    max_h = max(heights)
    max_w = max(widths)
    scale = min(target_height / max_h, (CELL_W - 4) / max_w)
    print(
        f"  Raw bbox W: {min(widths)}..{max_w}, H: {min(heights)}..{max_h} -> uniform scale={scale:.4f}"
    )

    sheet = Image.new("RGBA", (CELL_W * COLS, CELL_H * ROWS), (0, 0, 0, 0))
    for (row, col, keyed), (bx0, by0, bx1, by1) in zip(cells_rgba, bboxes):
        tight = Image.fromarray(keyed[by0:by1, bx0:bx1], mode="RGBA")
        new_w = max(1, int(round(tight.width * scale)))
        new_h = max(1, int(round(tight.height * scale)))
        resized = tight.resize((new_w, new_h), Image.Resampling.LANCZOS)
        arr = np.array(resized)

        # Crisp alpha edge thresholding so pixel outlines stay razor-sharp with zero halo
        a = arr[..., 3]
        arr[..., 3] = np.where(a < 96, 0, np.where(a > 192, 255, a))

        # Final safety despill on any remaining edge pixel
        r = arr[..., 0].astype(np.int16)
        g = arr[..., 1].astype(np.int16)
        b = arr[..., 2].astype(np.int16)
        edge_mag = (arr[..., 3] > 0) & ((np.minimum(r, b) - g) > 30) & (np.abs(r - b) < 70)
        if np.any(edge_mag):
            cap = np.clip(g[edge_mag] + 12, 0, 255).astype(np.uint8)
            arr[..., 0][edge_mag] = np.minimum(arr[..., 0][edge_mag], cap)
            arr[..., 2][edge_mag] = np.minimum(arr[..., 2][edge_mag], cap)
        resized = Image.fromarray(arr, mode="RGBA")

        # Bottom-center on paw/talon band (bottom 20% of sprite height)
        foot_band_h = max(3, int(new_h * 0.20))
        foot_alpha = arr[new_h - foot_band_h :, :, 3]
        _, fx = np.where(foot_alpha > 128)
        foot_cx = int(round((fx.min() + fx.max()) / 2.0)) if len(fx) > 0 else new_w // 2

        paste_x = col * CELL_W + (FOOT_CENTER_X - foot_cx)
        paste_x = max(col * CELL_W + 1, min((col + 1) * CELL_W - new_w - 1, paste_x))
        paste_y = row * CELL_H + max(1, FOOT_BASELINE_Y - new_h)
        sheet.alpha_composite(resized, (paste_x, paste_y))

    dst_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(dst_path, format="PNG", optimize=True)
    rel = dst_path.relative_to(REPO_ROOT) if dst_path.is_relative_to(REPO_ROOT) else dst_path
    print(f"  Saved {rel} ({sheet.size[0]}x{sheet.size[1]}, {dst_path.stat().st_size} bytes)")


def output_name_for_raw(raw_path: Path) -> Path:
    stem = raw_path.stem
    if stem.startswith("pet_"):
        stem = stem[len("pet_") :]
    if stem.endswith("_nb3_raw"):
        stem = stem[: -len("_nb3_raw")]
    return OUT_DIR / f"{stem}_nb3_4x4.png"


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Extract Gemini Nano Banana 3 4x4 quad_pet_64 sheets into 256x256 transparent PNGs."
    )
    parser.add_argument("--input", type=Path, help="Single raw NB3 4x4 PNG path to extract.")
    parser.add_argument("--output", type=Path, help="Destination PNG path (used with --input).")
    parser.add_argument(
        "--target-height",
        type=int,
        default=TARGET_PET_H,
        help=f"Target sprite height inside each 64x64 cell (default: {TARGET_PET_H}).",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(sys.argv[1:] if argv is None else argv)
    if args.input:
        dst = args.output or output_name_for_raw(args.input)
        process_pet_sheet(args.input, dst, target_height=args.target_height)
        return 0

    raw_files = sorted(RAW_DIR.glob("pet_*_nb3_raw.png")) if RAW_DIR.exists() else []
    if not raw_files:
        print(
            f"No raw Gemini NB3 pet sheets found in {RAW_DIR} (expected pet_<species>_<variant>_nb3_raw.png)."
        )
        return 0

    for raw_path in raw_files:
        process_pet_sheet(raw_path, output_name_for_raw(raw_path), target_height=args.target_height)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
