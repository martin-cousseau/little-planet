#!/usr/bin/env python3
"""
Extract the 24 Build Mode furniture sprites from the two Gemini Nano Banana 3
sheets (4x3 grid, magenta #FF00FF background) into public/assets/furniture/<id>.png.

Each 2304x1728 sheet is split into 576x576 cells. The magenta background is
removed by a border flood-fill plus pure-magenta holes (leaf gaps), edge pixels
are unmixed from the magenta so the dark-brown outline stays brown with no
purple halo, and each sprite is cropped to its opaque bounds with a 2px
transparent pad. Sprites are mirrored horizontally so that rotation 0 matches
the catalog orientation (front faces the lower left, +y), then downscaled so the
longest side is at most MAX_SIDE px, and saved as RGBA PNGs.

Raw sheets live in tools/art-pipeline/raw/ (gitignored). Pass --raw-dir to read
them from another checkout.
"""

from __future__ import annotations

import argparse
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_RAW_DIR = REPO_ROOT / "tools" / "art-pipeline" / "raw"
OUT_DIR = REPO_ROOT / "public" / "assets" / "furniture"

COLS, ROWS = 4, 3
PAD = 2
MAX_SIDE = 256
BG = np.array([253.0, 3.0, 251.0], dtype=np.float32)

SHEETS: list[tuple[str, list[str]]] = [
    (
        "furniture_sheet_1_raw.png",
        [
            "lp2_linen_sofa", "lp2_reading_armchair", "lp2_window_bench", "lp2_rattan_stool",
            "lp2_floor_cushion", "lp2_round_coffee_table", "lp2_farmhouse_table", "lp2_side_table",
            "lp2_writing_desk", "lp2_round_rug", "lp2_striped_rug", "lp2_low_bookshelf",
        ],
    ),
    (
        "furniture_sheet_2_raw.png",
        [
            "lp2_monstera", "lp2_olive_tree", "lp2_snake_plant", "lp2_fern_stand",
            "lp2_succulent", "lp2_floor_lamp", "lp2_table_lamp", "lp2_paper_lantern",
            "lp2_candle_trio", "lp2_book_stack", "lp2_bud_vase", "lp2_record_player",
        ],
    ),
]


def dilate(mask: np.ndarray) -> np.ndarray:
    out = mask.copy()
    out[1:, :] |= mask[:-1, :]
    out[:-1, :] |= mask[1:, :]
    out[:, 1:] |= mask[:, :-1]
    out[:, :-1] |= mask[:, 1:]
    out[1:, 1:] |= mask[:-1, :-1]
    out[1:, :-1] |= mask[:-1, 1:]
    out[:-1, 1:] |= mask[1:, :-1]
    out[:-1, :-1] |= mask[1:, 1:]
    return out


def flood(candidate: np.ndarray, seeds: np.ndarray) -> np.ndarray:
    h, w = candidate.shape
    visited = np.zeros((h, w), dtype=bool)
    sy, sx = np.where(candidate & seeds)
    visited[sy, sx] = True
    queue = deque(zip(sy.tolist(), sx.tolist()))
    while queue:
        y, x = queue.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < h and 0 <= nx < w and candidate[ny, nx] and not visited[ny, nx]:
                visited[ny, nx] = True
                queue.append((ny, nx))
    return visited


def chroma_key(rgb: np.ndarray) -> np.ndarray:
    """Return RGBA float array with magenta removed and edges unmixed."""
    rgb = rgb.astype(np.float32)
    h, w, _ = rgb.shape
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    excess = np.minimum(r, b) - g
    rb_diff = np.abs(r - b)

    strong = (excess > 190.0) & (rb_diff < 40.0) & (g < 60.0)
    candidate = ((excess > 70.0) & (rb_diff < 80.0) & (np.minimum(r, b) > 120.0)) | strong
    seeds = strong.copy()
    seeds[0, :] = True
    seeds[-1, :] = True
    seeds[:, 0] = True
    seeds[:, -1] = True
    # Background: magenta connected to the border, plus enclosed pure-magenta holes.
    bg = flood(candidate, seeds) | strong

    out = np.zeros((h, w, 4), dtype=np.float32)
    out[..., :3] = rgb
    out[..., 3] = 255.0
    out[bg] = 0.0

    band = dilate(dilate(bg)) & ~bg
    bg_excess = float(min(BG[0], BG[2]) - BG[1])
    for y, x in zip(*np.where(band)):
        p = rgb[y, x]
        e = float(min(p[0], p[2]) - p[1])
        if e <= 12.0 or abs(float(p[0] - p[2])) > 90.0:
            continue
        alpha = min(1.0, max(0.0, 1.0 - e / bg_excess))
        if alpha < 0.08:
            out[y, x] = 0.0
            continue
        fg = np.clip((p - (1.0 - alpha) * BG) / alpha, 0.0, 255.0)
        spill = min(fg[0], fg[2]) - fg[1]
        if spill > 8.0 and abs(fg[0] - fg[2]) < 90.0:
            cap = fg[1] + 6.0
            fg[0] = min(fg[0], cap)
            fg[2] = min(fg[2], cap)
        out[y, x, :3] = fg
        out[y, x, 3] = alpha * 255.0
    return out


def resize_rgba(rgba: np.ndarray, size: tuple[int, int]) -> np.ndarray:
    """Premultiplied Lanczos resize so transparent magenta never bleeds into edges."""
    a = rgba[..., 3:4] / 255.0
    pm = np.concatenate([rgba[..., :3] * a, rgba[..., 3:4]], axis=2)
    img = Image.fromarray(np.clip(pm, 0, 255).astype(np.uint8), mode="RGBA")
    small = np.asarray(img.resize(size, Image.Resampling.LANCZOS)).astype(np.float32)
    sa = small[..., 3:4] / 255.0
    rgb = np.where(sa > 0, small[..., :3] / np.maximum(sa, 1e-6), 0.0)
    return np.concatenate([np.clip(rgb, 0, 255), small[..., 3:4]], axis=2)


def despill(rgba: np.ndarray) -> np.ndarray:
    r, g, b = rgba[..., 0], rgba[..., 1], rgba[..., 2]
    visible = rgba[..., 3] > 0
    spill = visible & ((np.minimum(r, b) - g) > 8.0) & (np.abs(r - b) < 90.0)
    cap = g + 6.0
    rgba[..., 0] = np.where(spill, np.minimum(r, cap), r)
    rgba[..., 2] = np.where(spill, np.minimum(b, cap), b)
    # Drop nearly invisible dust.
    rgba[..., 3] = np.where(rgba[..., 3] < 10.0, 0.0, rgba[..., 3])
    rgba[rgba[..., 3] == 0] = 0.0
    return rgba


def extract_cell(cell: np.ndarray) -> Image.Image:
    keyed = chroma_key(cell)
    keyed = despill(keyed)
    ys, xs = np.where(keyed[..., 3] > 8)
    if len(xs) == 0:
        raise RuntimeError("empty cell")
    crop = keyed[ys.min(): ys.max() + 1, xs.min(): xs.max() + 1]
    h, w = crop.shape[:2]
    padded = np.zeros((h + PAD * 2, w + PAD * 2, 4), dtype=np.float32)
    padded[PAD: PAD + h, PAD: PAD + w] = crop
    # Mirror so rotation 0 faces the lower left, like the catalog footprint.
    padded = padded[:, ::-1].copy()
    longest = max(padded.shape[:2])
    if longest > MAX_SIDE:
        scale = MAX_SIDE / longest
        size = (max(1, round(padded.shape[1] * scale)), max(1, round(padded.shape[0] * scale)))
        padded = resize_rgba(padded, size)
        padded = despill(padded)
    return Image.fromarray(np.round(padded).astype(np.uint8), mode="RGBA")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--raw-dir", type=Path, default=DEFAULT_RAW_DIR)
    args = parser.parse_args()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for sheet_name, ids in SHEETS:
        sheet = np.asarray(Image.open(args.raw_dir / sheet_name).convert("RGB"))
        sh, sw = sheet.shape[:2]
        cw, ch = sw // COLS, sh // ROWS
        for index, item_id in enumerate(ids):
            row, col = divmod(index, COLS)
            cell = sheet[row * ch:(row + 1) * ch, col * cw:(col + 1) * cw]
            sprite = extract_cell(cell)
            dest = OUT_DIR / f"{item_id}.png"
            sprite.save(dest, format="PNG", optimize=True)
            print(f"{dest.relative_to(REPO_ROOT)} {sprite.size[0]}x{sprite.size[1]} {dest.stat().st_size} B")


if __name__ == "__main__":
    main()
