"""Shared constants, path helpers, and pure-NumPy morphology/color utilities."""

from __future__ import annotations

from collections import deque
from pathlib import Path
from typing import Tuple

import numpy as np
from PIL import Image

# NB3 4x3 character sprite-sheet layout (matches src/engine/paperDoll.ts)
CELL_W = 96
CELL_H = 144
COLS = 3
ROWS = 4
SHEET_W = CELL_W * COLS  # 288
SHEET_H = CELL_H * ROWS  # 576

# Target character scaling & foot anchor (matches tools/art-pipeline/extract_nb3_characters.py)
TARGET_CHAR_H = 128
FOOT_ANCHOR_X = 48
FOOT_ANCHOR_Y = 138
FOOT_BASELINE_ROW = 137  # Lowest opaque foot row (1 px above FOOT_ANCHOR_Y)

# Semantic grid labels
ROW_NAMES: Tuple[str, ...] = ("front_right", "front_left", "back_left", "back_right")
COL_NAMES: Tuple[str, ...] = ("idle", "walk_a", "walk_b")

# Catalog & CLI vocabularies
VALID_PRESENTATIONS: Tuple[str, ...] = ("male", "female")
VALID_GROUPS: Tuple[str, ...] = ("classic", "creative", "sportive", "it", "formal")
VALID_CATALOG_SLOTS: Tuple[str, ...] = ("top", "bottom", "accessory", "shoes", "hair")
COMPOSITE_ORDER: Tuple[str, ...] = (
    "hairBase",
    "bottom",
    "top",
    "shoes",
    "hairFront",
    "accessory",
)

# Repository root resolved relative to this file (tools/art-pipeline/wardrobe/constants.py)
WARDROBE_DIR = Path(__file__).resolve().parent
REPO_ROOT = WARDROBE_DIR.parents[2]
DEFAULT_REGIONS_PATH = WARDROBE_DIR / "regions.json"
DEFAULT_RUNTIME_REGIONS_PATH = REPO_ROOT / "src" / "data" / "wardrobeRegions.json"
DEFAULT_CATALOG_PATH = REPO_ROOT / "src" / "data" / "wardrobeCatalog.json"


def default_base_sheet_path(presentation: str, repo_root: Path = REPO_ROOT) -> Path:
    """Return the canonical base character sheet path for a presentation."""
    if presentation not in VALID_PRESENTATIONS:
        raise ValueError(
            f"Unsupported presentation {presentation!r}; expected one of {VALID_PRESENTATIONS}"
        )
    return repo_root / "public" / "assets" / "characters" / f"{presentation}_nb3_4x3.png"


def default_output_path(
    presentation: str,
    slot: str,
    item_id: str,
    repo_root: Path = REPO_ROOT,
) -> Path:
    """Return the default output PNG path for a wardrobe or hair-sheet item."""
    if presentation not in VALID_PRESENTATIONS:
        raise ValueError(
            f"Unsupported presentation {presentation!r}; expected one of {VALID_PRESENTATIONS}"
        )
    if slot in ("hair-sheet", "full_hair_sheet"):
        return (
            repo_root
            / "public"
            / "assets"
            / "characters"
            / "hair"
            / f"{presentation}_{item_id}_nb3_4x3.png"
        )
    normalized_slot = slot.replace("-", "_")
    return (
        repo_root
        / "public"
        / "assets"
        / "characters"
        / "wardrobe"
        / f"{presentation}_{normalized_slot}_{item_id}_nb3_4x3.png"
    )


def public_asset_url(path: Path, repo_root: Path = REPO_ROOT) -> str:
    """Convert a filesystem path under public/ to a web-root URL path."""
    public_dir = (repo_root / "public").resolve()
    resolved = path.resolve()
    try:
        rel = resolved.relative_to(public_dir)
        return "/" + rel.as_posix()
    except ValueError:
        return "/" + path.as_posix().lstrip("/")


def to_rgba_array(image: Image.Image | np.ndarray) -> np.ndarray:
    """Convert a PIL Image or NumPy array to a contiguous uint8 (H, W, 4) RGBA array."""
    if isinstance(image, Image.Image):
        arr = np.asarray(image.convert("RGBA"), dtype=np.uint8)
    else:
        arr = np.asarray(image, dtype=np.uint8)
        if arr.ndim != 3 or arr.shape[2] != 4:
            raise ValueError(f"Expected RGBA array with shape (H, W, 4), got {arr.shape}")
    return np.ascontiguousarray(arr)


def get_cell(sheet: np.ndarray, row: int, col: int) -> np.ndarray:
    """Extract a (CELL_H, CELL_W, 4) view of a single cell from a 288x576 sheet."""
    y0 = row * CELL_H
    x0 = col * CELL_W
    return sheet[y0 : y0 + CELL_H, x0 : x0 + CELL_W]


def set_cell(sheet: np.ndarray, row: int, col: int, cell: np.ndarray) -> None:
    """Write a (CELL_H, CELL_W, 4) cell into a 288x576 sheet in place."""
    y0 = row * CELL_H
    x0 = col * CELL_W
    sheet[y0 : y0 + CELL_H, x0 : x0 + CELL_W] = cell


# ---------------------------------------------------------------------------
# Pure-NumPy binary morphology & connected-component primitives (zero SciPy)
# ---------------------------------------------------------------------------


def dilate_4(mask: np.ndarray, iterations: int = 1) -> np.ndarray:
    """4-connected binary dilation in pure NumPy."""
    out = np.asarray(mask, dtype=bool).copy()
    for _ in range(iterations):
        src = out.copy()
        out[1:, :] |= src[:-1, :]
        out[:-1, :] |= src[1:, :]
        out[:, 1:] |= src[:, :-1]
        out[:, :-1] |= src[:, 1:]
    return out


def dilate_8(mask: np.ndarray, iterations: int = 1) -> np.ndarray:
    """8-connected binary dilation in pure NumPy."""
    out = np.asarray(mask, dtype=bool).copy()
    for _ in range(iterations):
        src = out.copy()
        out[1:, :] |= src[:-1, :]
        out[:-1, :] |= src[1:, :]
        out[:, 1:] |= src[:, :-1]
        out[:, :-1] |= src[:, 1:]
        out[1:, 1:] |= src[:-1, :-1]
        out[1:, :-1] |= src[:-1, 1:]
        out[:-1, 1:] |= src[1:, :-1]
        out[:-1, :-1] |= src[1:, 1:]
    return out


def erode_4(mask: np.ndarray, iterations: int = 1) -> np.ndarray:
    """4-connected binary erosion in pure NumPy (out-of-bounds treated as False)."""
    out = np.asarray(mask, dtype=bool).copy()
    for _ in range(iterations):
        padded = np.pad(out, 1, mode="constant", constant_values=False)
        out = (
            padded[1:-1, 1:-1]
            & padded[:-2, 1:-1]
            & padded[2:, 1:-1]
            & padded[1:-1, :-2]
            & padded[1:-1, 2:]
        )
    return out


def erode_8(mask: np.ndarray, iterations: int = 1) -> np.ndarray:
    """8-connected binary erosion in pure NumPy (out-of-bounds treated as False)."""
    out = np.asarray(mask, dtype=bool).copy()
    for _ in range(iterations):
        padded = np.pad(out, 1, mode="constant", constant_values=False)
        out = (
            padded[1:-1, 1:-1]
            & padded[:-2, 1:-1]
            & padded[2:, 1:-1]
            & padded[1:-1, :-2]
            & padded[1:-1, 2:]
            & padded[:-2, :-2]
            & padded[:-2, 2:]
            & padded[2:, :-2]
            & padded[2:, 2:]
        )
    return out


def binary_open(mask: np.ndarray, connectivity: int = 4, iterations: int = 1) -> np.ndarray:
    """Morphological opening (erode then dilate) in pure NumPy."""
    if connectivity == 8:
        return dilate_8(erode_8(mask, iterations), iterations)
    return dilate_4(erode_4(mask, iterations), iterations)


def binary_close(mask: np.ndarray, connectivity: int = 4, iterations: int = 1) -> np.ndarray:
    """Morphological closing (dilate then erode) in pure NumPy."""
    if connectivity == 8:
        return erode_8(dilate_8(mask, iterations), iterations)
    return erode_4(dilate_4(mask, iterations), iterations)


def flood_fill_mask(
    candidate: np.ndarray,
    seeds: np.ndarray,
    connectivity: int = 4,
) -> np.ndarray:
    """BFS flood-fill over True pixels in `candidate` starting from `candidate & seeds`."""
    cand = np.asarray(candidate, dtype=bool)
    seed_mask = cand & np.asarray(seeds, dtype=bool)
    h, w = cand.shape
    visited = np.zeros((h, w), dtype=bool)
    sy, sx = np.where(seed_mask)
    if len(sy) == 0:
        return visited

    visited[sy, sx] = True
    queue = deque(zip(sy.tolist(), sx.tolist()))

    if connectivity == 8:
        offsets = (
            (-1, 0),
            (1, 0),
            (0, -1),
            (0, 1),
            (-1, -1),
            (-1, 1),
            (1, -1),
            (1, 1),
        )
        while queue:
            y, x = queue.popleft()
            for dy, dx in offsets:
                ny, nx = y + dy, x + dx
                if 0 <= ny < h and 0 <= nx < w and cand[ny, nx] and not visited[ny, nx]:
                    visited[ny, nx] = True
                    queue.append((ny, nx))
    else:
        while queue:
            y, x = queue.popleft()
            if y > 0 and cand[y - 1, x] and not visited[y - 1, x]:
                visited[y - 1, x] = True
                queue.append((y - 1, x))
            if y + 1 < h and cand[y + 1, x] and not visited[y + 1, x]:
                visited[y + 1, x] = True
                queue.append((y + 1, x))
            if x > 0 and cand[y, x - 1] and not visited[y, x - 1]:
                visited[y, x - 1] = True
                queue.append((y, x - 1))
            if x + 1 < w and cand[y, x + 1] and not visited[y, x + 1]:
                visited[y, x + 1] = True
                queue.append((y, x + 1))

    return visited


def connected_components(
    mask: np.ndarray,
    connectivity: int = 8,
) -> Tuple[np.ndarray, np.ndarray]:
    """Label connected components in a boolean 2D mask.

    Returns (labels, sizes) where `labels` has shape (H, W) int32 (0 = background,
    1..N = component IDs) and `sizes[label]` is the pixel count for each label.
    """
    m = np.asarray(mask, dtype=bool)
    h, w = m.shape
    labels = np.zeros((h, w), dtype=np.int32)
    sizes = [0]
    ys, xs = np.where(m)
    if len(ys) == 0:
        return labels, np.array(sizes, dtype=np.int32)

    offsets = (
        ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1))
        if connectivity == 8
        else ((-1, 0), (1, 0), (0, -1), (0, 1))
    )
    current = 0
    for start_y, start_x in zip(ys.tolist(), xs.tolist()):
        if labels[start_y, start_x] != 0:
            continue
        current += 1
        labels[start_y, start_x] = current
        count = 1
        q = deque([(start_y, start_x)])
        while q:
            y, x = q.popleft()
            for dy, dx in offsets:
                ny, nx = y + dy, x + dx
                if 0 <= ny < h and 0 <= nx < w and m[ny, nx] and labels[ny, nx] == 0:
                    labels[ny, nx] = current
                    count += 1
                    q.append((ny, nx))
        sizes.append(count)

    return labels, np.array(sizes, dtype=np.int32)


def remove_small_components(
    mask: np.ndarray,
    min_size: int,
    connectivity: int = 8,
) -> np.ndarray:
    """Keep only connected components with at least `min_size` pixels."""
    if min_size <= 1:
        return np.asarray(mask, dtype=bool).copy()
    labels, sizes = connected_components(mask, connectivity=connectivity)
    keep = sizes >= min_size
    keep[0] = False
    return keep[labels]


def rgb_to_hsl_numpy(rgb: np.ndarray) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Vectorized RGB [0..255] -> (H [0..360), S [0..1], L [0..1]) matching nb3OutfitRecolor.ts."""
    arr = np.asarray(rgb, dtype=np.float32) / 255.0
    rf, gf, bf = arr[..., 0], arr[..., 1], arr[..., 2]
    mx = np.maximum(np.maximum(rf, gf), bf)
    mn = np.minimum(np.minimum(rf, gf), bf)
    l = (mx + mn) * 0.5
    d = mx - mn

    denom = np.where(l > 0.5, 2.0 - mx - mn, mx + mn)
    s = np.where(d > 0.0, d / np.maximum(denom, 1e-7), 0.0)

    h = np.zeros_like(l)
    nz = d > 0.0
    r_max = nz & (mx == rf)
    g_max = nz & (~r_max) & (mx == gf)
    b_max = nz & (~r_max) & (~g_max)

    h[r_max] = (
        (gf[r_max] - bf[r_max]) / d[r_max] + np.where(gf[r_max] < bf[r_max], 6.0, 0.0)
    ) * 60.0
    h[g_max] = ((bf[g_max] - rf[g_max]) / d[g_max] + 2.0) * 60.0
    h[b_max] = ((rf[b_max] - gf[b_max]) / d[b_max] + 4.0) * 60.0
    return h, s, l


def hue_in_range(h: np.ndarray, lo: float, hi: float) -> np.ndarray:
    """Wrap-aware hue range test matching `hueIn` in nb3OutfitRecolor.ts."""
    if lo <= hi:
        return (h >= lo) & (h <= hi)
    return (h >= lo) | (h <= hi)
