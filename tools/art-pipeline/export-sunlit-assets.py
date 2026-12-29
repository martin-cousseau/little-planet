#!/usr/bin/env python3
"""Export the modular Sunlit Hub sprites to web-sized WebP plus an asset catalog.

Reads the art workspace (manifest.json, batch-plan.json and clean/*.png) and writes

  public/assets/hubs/sunlit/<id>.webp   the sprite at about twice its largest size on the map
  src/data/sunlitHubAssets.json         the catalog the engine validates at startup

How large a sprite appears is read from src/data/sunlitHubLevel.json, so the level
stays the only place where sizes are authored. Sprites are only ever scaled down,
uniformly. The catalog never contains source paths or generation links.

Usage:
  python3 tools/art-pipeline/export-sunlit-assets.py --source DIR [--force]
  (or set SUNLIT_ASSET_SOURCE)
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = ROOT / "public/assets/hubs/sunlit"
CATALOG = ROOT / "src/data/sunlitHubAssets.json"
LEVEL = ROOT / "src/data/sunlitHubLevel.json"

EXPECTED_ASSETS = 68
MAX_TOTAL_BYTES = 8 * 1024 * 1024
TILE_WIDTH = 64
OVERSAMPLE = 2
MIN_WIDTH = 48
# For sprites that the level does not place.
DEFAULT_WIDTH = 256
WEBP = {"format": "WEBP", "quality": 87, "method": 6, "alpha_quality": 100}

FLOOR_TILES = {7, 9, 21, 22, 23, 24, 25, 26}
CENTERED = FLOOR_TILES | {27, 57}
HANGING = {14, 16, 62}
STRUCTURE = {1, 2, 3, 4, 5, 6, 8, 10, 11, 12, 13, 15, 17, 18, 19, 20}
# The painted handrail climbs less steeply than the staircase it belongs to.
NEEDS_CALIBRATION = {12}
# The glass of the pastry case still carries the key color it was cut out with.
KEY_SPILL = {65}
# The outermost part of a painted floor tile is pale, dark or see-through. Drawn next
# to each other, such edges show as thin lines across the floor.
TILE_EDGE = 0.014
# The ceramic pattern fits into its painting 3.8 times. One repeat of it as two vectors in
# fractions of the tile, the middle of a square with whole motifs around it, how many
# repeats along both edges to take from there, and how many the tile should have.
PATTERNS = {24: (((0.2643, 0.0068), (0.0060, 0.2590)), (0.2973, 0.0945), (2, 3), 4)}
# Its two motifs: where each is in a repeat, and how far it reaches sideways and up.
MOTIFS = ((0.0, 0.345, 0.345), (0.5, 0.6, 0.65))

FORBIDDEN = re.compile(r"https?://|gemini|/workspace|/home/|/Users/|@", re.IGNORECASE)


def category(number: int) -> str:
    if number in FLOOR_TILES:
        return "floor_tile"
    return "structure" if number in STRUCTURE else "prop"


def anchor(number: int) -> str:
    if number in CENTERED:
        return "center"
    return "top_center" if number in HANGING else "bottom_center"


def displayed_widths(level: dict) -> dict[str, float]:
    """The widest that each asset is drawn at zoom 1, in world pixels."""
    widths: dict[str, float] = {}

    def note(asset_id: str, width: float) -> None:
        widths[asset_id] = max(widths.get(asset_id, 0), width)

    placed = level["segments"] + level["props"]
    for entry in level["levels"]:
        for region in entry["tileRegions"]:
            note(region["assetId"], region.get("span", 1) * TILE_WIDTH)
        placed = placed + [edge for edge in entry.get("platformEdges", []) if "assetId" in edge]
    for item in placed:
        box = {**item["footprint"], **item.get("art", {})}
        note(item["assetId"], (box["width"] + box["depth"]) * TILE_WIDTH / 2 * item.get("scaleMultiplier", 1))
    return widths


def remove_key_spill(image: Image.Image) -> Image.Image:
    """Turn leftover magenta into pale, slightly see-through glass."""
    rgba = np.asarray(image).astype(np.float32)
    red, green, blue, alpha = (rgba[..., i] for i in range(4))
    spill = np.clip((np.minimum(red, blue) - green - 4) / 16, 0, 1)
    light = np.maximum(np.maximum(red, green), blue)
    for channel, tone in enumerate((0.86, 0.94, 0.95)):
        rgba[..., channel] += (light * tone - rgba[..., channel]) * spill
    rgba[..., 3] = alpha * (1 - 0.45 * spill)
    return Image.fromarray(np.clip(rgba, 0, 255).astype(np.uint8), "RGBA")


def even_light(image: Image.Image) -> Image.Image:
    """Remove the slow change of color from one edge of a floor tile to the other."""
    rgba = np.asarray(image).astype(np.float32)
    height, width = rgba.shape[:2]
    y, x = np.mgrid[0:height, 0:width]
    across, down = (x + 0.5) / width - 0.5, (y + 0.5) / height
    opaque = rgba[..., 3] > 250
    for edge in (down + across, down - across):
        slot = np.clip(edge * 64, 0, 63).astype(int)
        count = np.maximum(np.bincount(slot[opaque], minlength=64), 1)
        for channel in range(3):
            values = rgba[..., channel]
            profile = np.bincount(slot[opaque], values[opaque], minlength=64) / count
            at = (np.arange(64) + 0.5) / 64
            trend = np.polyval(np.polyfit(at[2:-2], profile[2:-2], 3), np.clip(edge, 0.03, 0.97))
            rgba[..., channel] = values * profile[2:-2].mean() / trend
    return Image.fromarray(np.clip(rgba, 0, 255).astype(np.uint8), "RGBA")


def wrap_motifs(
    s: np.ndarray, t: np.ndarray, repeats: int, whole: tuple[int, int],
) -> tuple[np.ndarray, np.ndarray]:
    """Start a pattern over after `whole` repeats, but only ever between two motifs, never across one.

    Motifs on opposite edges of the tile are the same one, because the next tile shows its other half.
    """
    nearest = np.full(s.shape, np.inf)
    result = s.copy(), t.copy()
    for middle, reach_x, reach_y in MOTIFS:
        column, row = np.round(s - middle), np.round(t - middle)
        for i, j in ((0, 0), (1, 0), (-1, 0), (0, 1), (0, -1)):
            ds, dt = s - middle - column - i, t - middle - row - j
            distance = np.maximum(np.abs(ds - dt) / reach_x, np.abs(ds + dt) / reach_y)
            closer = distance < nearest
            nearest = np.where(closer, distance, nearest)
            result[0][closer] = ((column + i) % repeats % whole[0] + middle + ds)[closer]
            result[1][closer] = ((row + j) % repeats % whole[1] + middle + dt)[closer]
    return result


def make_tileable(image: Image.Image, number: int) -> Image.Image:
    """Repaint a floor tile so that copies of it join without a visible line."""
    rgba = np.asarray(even_light(image))
    height, width = rgba.shape[:2]
    y, x = np.mgrid[0:height, 0:width]
    # Along the two edges of the tile, 0..1 inside of it.
    across = (x + 0.5) / width - 0.5
    down = (y + 0.5) / height
    u, v = down + across, down - across
    inside = np.minimum(np.minimum(u, 1 - u), np.minimum(v, 1 - v))
    if number in PATTERNS:
        ((ux, uy), (vx, vy)), start, whole, repeats = PATTERNS[number]
        s, t = wrap_motifs(u * repeats, v * repeats, repeats, whole)
        u, v = start[0] + s * ux + t * vx, start[1] + s * uy + t * vy
    else:
        u, v = (np.clip(edge, TILE_EDGE, 1 - TILE_EDGE) for edge in (u, v))
    column = np.clip((u - v + 1) / 2 * width, 0, width - 1).astype(int)
    row = np.clip((u + v) / 2 * height, 0, height - 1).astype(int)
    tile = rgba[row, column].copy()
    # A little larger than the tile, so that its smoothed outline lies on its neighbor.
    tile[..., 3] = np.where(inside > -TILE_EDGE / 2, 255, 0)
    return Image.fromarray(tile, "RGBA")


def is_current(path: Path, source: str, size: tuple[int, int]) -> bool:
    """Whether an earlier run already wrote this sprite from the same input, at the same size."""
    if not path.exists() or path.stat().st_mtime < max(Path(source).stat().st_mtime, Path(__file__).stat().st_mtime):
        return False
    with Image.open(path) as existing:
        return existing.size == size


def export(job: tuple[str, int, str, float, bool]) -> tuple[str, tuple[int, int], tuple[int, int], int]:
    asset_id, number, source, target_width, force = job
    path = OUT_DIR / f"{asset_id}.webp"
    with Image.open(source) as opened:
        clean = opened.size
        width = min(clean[0], max(MIN_WIDTH, math.ceil(target_width)))
        size = (width, max(1, round(width * clean[1] / clean[0])))
        if not force and is_current(path, source, size):
            return asset_id, clean, size, path.stat().st_size
        image = opened.convert("RGBA")
    if number in KEY_SPILL:
        image = remove_key_spill(image)
    if number in FLOOR_TILES:
        image = make_tileable(image, number)
    if size != clean:
        # Premultiplied, or the cut-out color would bleed into the outline.
        image = image.convert("RGBa").resize(size, Image.Resampling.LANCZOS, reducing_gap=4).convert("RGBA")
    image.save(path, **WEBP)
    return asset_id, clean, size, path.stat().st_size


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--source", type=Path, default=os.environ.get("SUNLIT_ASSET_SOURCE"),
                        help="the art workspace, unless SUNLIT_ASSET_SOURCE is set")
    parser.add_argument("--force", action="store_true", help="also rewrite sprites that are up to date")
    options = parser.parse_args()
    if options.source is None:
        parser.error("pass --source or set SUNLIT_ASSET_SOURCE")
    source: Path = options.source

    manifest = json.loads((source / "manifest.json").read_text())
    plan = json.loads((source / "batch-plan.json").read_text())
    planned = {item["id"]: item for batch in plan["batches"] for item in batch["items"]}
    widths = displayed_widths(json.loads(LEVEL.read_text())) if LEVEL.exists() else {}

    items = sorted(manifest["items"], key=lambda item: (item["inventory_no"], item["id"]))
    ids = [item["id"] for item in items]
    clean_files = {path.stem for path in (source / "clean").glob("*.png")}
    if len(ids) != EXPECTED_ASSETS or len(set(ids)) != len(ids) or set(ids) != clean_files:
        print(f"[export] manifest ({len(ids)}) and clean/ ({len(clean_files)}) do not match", file=sys.stderr)
        return 1
    missing = set(planned) - set(ids)
    if missing:
        print(f"[export] planned but never extracted: {sorted(missing)}", file=sys.stderr)
        return 1
    unknown = set(widths) - set(ids)
    if unknown:
        print(f"[export] the level uses unknown assets: {sorted(unknown)}", file=sys.stderr)
        return 1

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    jobs = [(item["id"], item["inventory_no"], str(source / "clean" / f"{item['id']}.png"),
             widths[item["id"]] * OVERSAMPLE if item["id"] in widths else DEFAULT_WIDTH, options.force) for item in items]
    with ProcessPoolExecutor(max_workers=min(8, os.cpu_count() or 1)) as pool:
        results = {result[0]: result for result in pool.map(export, jobs)}

    assets = []
    for item in items:
        _, clean, size, _ = results[item["id"]]
        number = item["inventory_no"]
        drift = abs((size[0] / size[1]) / (clean[0] / clean[1]) - 1) * 100
        assets.append({
            "id": item["id"], "inventoryNo": number, "name": item["name"], "zone": item["zone"],
            "url": f"/assets/hubs/sunlit/{item['id']}.webp",
            "cleanWidth": clean[0], "cleanHeight": clean[1],
            "exportedWidth": size[0], "exportedHeight": size[1],
            "anchor": anchor(number), "category": category(number),
            "aspectRatioDiffPct": round(drift, 3), "needsCalibration": number in NEEDS_CALIBRATION,
        })
    rows = ",\n".join("    " + json.dumps(asset, ensure_ascii=False) for asset in assets)
    text = f'{{\n  "version": 1,\n  "assets": [\n{rows}\n  ]\n}}\n'
    if FORBIDDEN.search(text):
        print("[export] the catalog would contain a private path or link", file=sys.stderr)
        return 1
    CATALOG.parent.mkdir(parents=True, exist_ok=True)
    CATALOG.write_text(text)

    total = sum(result[3] for result in results.values())
    print(f"[export] {len(assets)} sprites, {total / 1024 / 1024:.2f} MB, "
          f"worst aspect drift {max(a['aspectRatioDiffPct'] for a in assets):.2f} %, "
          f"{len(set(ids) - set(widths))} not placed in the level")
    if total >= MAX_TOTAL_BYTES:
        print("[export] over the 8 MB budget", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
