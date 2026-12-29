"""Opt-in glasses-only extraction and strict validation over an untouched base face."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Tuple

import numpy as np

try:
    from .constants import (
        CELL_H, CELL_W, COLS, ROWS, connected_components, flood_fill_mask, remove_small_components,
        get_cell, rgb_to_hsl_numpy, to_rgba_array,
    )
    from .regions import _classify_base_garments, accessory_roi_mask, get_cell_region
except ImportError:  # pragma: no cover - direct CLI invocation
    from constants import (  # type: ignore
        CELL_H, CELL_W, COLS, ROWS, connected_components, flood_fill_mask, remove_small_components,
        get_cell, rgb_to_hsl_numpy, to_rgba_array,
    )
    from regions import _classify_base_garments, accessory_roi_mask, get_cell_region  # type: ignore


def parse_palette(palette_hint: str | None) -> np.ndarray:
    if not isinstance(palette_hint, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", palette_hint):
        raise ValueError("--strict-eyewear requires an explicit --palette-hint #RRGGBB")
    return np.array([int(palette_hint[i:i + 2], 16) for i in (1, 3, 5)], dtype=np.uint8)


def _hue_distance(a: np.ndarray | float, b: np.ndarray | float) -> np.ndarray:
    d = np.abs(np.asarray(a, dtype=np.float32) - np.asarray(b, dtype=np.float32)) % 360.0
    return np.minimum(d, 360.0 - d)


def face_coloured_pixels(
    cell: np.ndarray,
    base: np.ndarray,
    presentation: str,
    row: int,
    region: Dict[str, Any],
    palette_hint: str,
) -> Tuple[np.ndarray, np.ndarray]:
    """Return skin-coloured and eye-coloured pixels, independently of extracted alpha.

    Dark frame outlines share a narrow range with dark pupils. A dark pixel is
    treated as eye material when it is near-neutral like a pupil, or when it
    reproduces a dark base eye at the same location without matching the frame.
    """
    hint = parse_palette(palette_hint)
    hh, hs, _ = (float(v) for v in rgb_to_hsl_numpy(hint))
    h, s, l = rgb_to_hsl_numpy(cell[..., :3])
    bh, bs, bl = rgb_to_hsl_numpy(base[..., :3])
    chromatic = hs >= 0.25

    # Warm facial skin: lighter, less orange than amber, or the shaded blend
    # between a frame and the cheek directly underneath it.
    warm = (h <= 45.0) | (h >= 350.0)
    material_match = (
        (_hue_distance(h, hh) <= 18.0) & (s >= max(0.30, hs * 0.72))
        if chromatic else (s <= 0.25)
    )
    bright_skin = warm & (l >= 0.62) & (h >= 5.0)
    if chromatic and 0.0 <= hh <= 45.0:
        # Keep bright amber highlights whose hue is close to the glasses.
        bright_skin &= ~((_hue_distance(h, hh) <= 12.0) & (s >= 0.50) & (h >= hh - 1.0) & (l < 0.70))

    shaded_skin = np.zeros(l.shape, dtype=bool)
    if row < 2:
        shaded_skin = warm & (l >= 0.36) & ~material_match & (s >= 0.15)
        if chromatic:
            shaded_skin &= (_hue_distance(h, hh) >= 4.0)

    skin = bright_skin | shaded_skin

    # Compare against the base character's own face skin. Chromaticity keeps
    # shaded skin and skin blended into an outer edge distinct from amber.
    if row < 2:
        base_skin = _classify_base_garments(base, presentation, row)["face"]
        if np.any(base_skin):
            reference = np.median(base[base_skin, :3].astype(np.float32), axis=0)
            ref_hue = float(rgb_to_hsl_numpy(np.clip(reference, 0, 255).astype(np.uint8))[0])
            rgb = cell[..., :3].astype(np.float32)
            chroma = rgb / np.maximum(rgb.sum(axis=-1, keepdims=True), 1.0)
            ref_chroma = reference / max(float(reference.sum()), 1.0)
            distance = np.linalg.norm(chroma - ref_chroma, axis=-1)
            lens_highlight = (
                chromatic
                & (s >= 0.68)
                & (h >= ref_hue + 3.0)
                & (_hue_distance(h, hh) <= 16.0)
                & (l <= 0.76)
                & (distance >= 0.04)
            )
            reference_skin = (
                warm
                & (l >= 0.38)
                & (distance <= 0.060)
                & ~lens_highlight
            )
            # A skin-coloured glasses palette must still be distinguishable;
            # colours matching the declared palette at high saturation remain.
            if chromatic and float(_hue_distance(hh, ref_hue)) <= 4.0:
                reference_skin &= np.linalg.norm(rgb - hint.astype(np.float32), axis=-1) > 45.0
            skin = (skin & ~lens_highlight) | reference_skin

    # Neutral light pixels are sclera; near-neutral very dark pixels are pupils.
    sclera = (l >= 0.68) & (s <= 0.30)
    pupil = (l <= 0.16) & (s <= 0.35)
    copied_eye = np.zeros(l.shape, dtype=bool)
    face = region.get("faceBox")
    if row < 2 and face:
        x0, y0, x1, y1 = (int(v) for v in face)
        neck = int(region["neckY"])
        yy, xx = np.indices(l.shape)
        band = (
            (xx >= x0) & (xx < x1) & (yy >= max(y0, neck - 16))
            & (yy <= min(y1 - 1, neck - 10))
        )
        base_eye = band & (base[..., 3] > 128) & (bl < 0.30)
        same = np.linalg.norm(
            cell[..., :3].astype(np.float32) - base[..., :3].astype(np.float32), axis=-1
        ) <= 12.0
        copied_eye = base_eye & same & ~material_match
        copied_eye &= (l < 0.20) | (s < 0.25)

    iris = np.zeros(l.shape, dtype=bool)
    if row < 2 and face:
        x0, y0, x1, y1 = (int(v) for v in face)
        yy, xx = np.indices(l.shape)
        neck = int(region["neckY"])
        band = (xx >= x0) & (xx < x1) & (yy >= neck - 16) & (yy <= neck - 10)
        base_iris = band & (base[..., 3] > 128) & (bl < 0.55) & ~_classify_base_garments(base, presentation, row)["face"]
        same = np.linalg.norm(
            cell[..., :3].astype(np.float32) - base[..., :3].astype(np.float32), axis=-1
        ) <= 10.0
        iris = base_iris & same & (l >= 0.34) & ~material_match

    eyes = sclera | pupil | copied_eye | iris
    return skin, eyes


def frame_lens_mask(
    source: np.ndarray,
    base: np.ndarray,
    presentation: str,
    row: int,
    region: Dict[str, Any],
    palette_hint: str,
) -> np.ndarray:
    """Derive the glasses mask from the registered source and the item palette.

    Core pixels match the declared glasses colour and differ from the base.
    Dark rims and temples are included only next to that core, within the eye
    ROI. The mask does not depend on the final extracted layer.
    """
    hint = parse_palette(palette_hint)
    hh, hs, hl = (float(v) for v in rgb_to_hsl_numpy(hint))
    h, s, l = rgb_to_hsl_numpy(source[..., :3])
    roi = accessory_roi_mask(region, "eyes")
    visible = (source[..., 3] > 64) & roi
    diff = np.linalg.norm(
        source[..., :3].astype(np.float32) - base[..., :3].astype(np.float32), axis=-1
    )
    changed = (diff >= 18.0) | (base[..., 3] <= 64)
    skin, eyes = face_coloured_pixels(source, base, presentation, row, region, palette_hint)
    allowed = visible & changed & ~skin & ~eyes

    if hs >= 0.25:
        core = (
            allowed
            & (_hue_distance(h, hh) <= 14.0)
            & (s >= max(0.30, hs * 0.72))
            & (l >= 0.20)
            & (l <= min(0.82, hl + 0.40))
        )
        dark = allowed & (l < 0.40) & (
            (_hue_distance(h, hh) <= 60.0) | (s < 0.25)
        )
        # Medium frame shades sit between the dark rim and the bright lens.
        mid = (
            allowed
            & (l >= 0.40) & (l < 0.50)
            & (_hue_distance(h, hh) <= 7.0)
            & (s >= 0.40)
        )
    else:
        core = allowed & (s <= 0.25) & (l > 0.16) & (l < 0.68)
        dark = allowed & (s <= 0.25) & (l > 0.16)
        mid = np.zeros_like(core)

    # Back views show only short temples; allow darker frame material to seed them.
    if row >= 2:
        core = core | (dark & (_hue_distance(h, hh) <= 45.0) & (l >= 0.18))

    material = core | dark | mid
    connected = flood_fill_mask(material, core, connectivity=8)

    labels, sizes = connected_components(connected, connectivity=8)
    if len(sizes) <= 1:
        return np.zeros(l.shape, dtype=bool)
    largest = int(np.argmax(sizes[1:])) + 1
    keep = labels == largest
    # Allow a second substantial piece (front lenses can be separated in profile).
    for label in range(1, len(sizes)):
        if label != largest and sizes[label] >= max(12, int(sizes[largest] * 0.30)):
            keep |= labels == label

    return keep


def build_frame_lens_mask(
    source_sheet: np.ndarray,
    base_sheet: np.ndarray,
    presentation: str,
    regions: Dict[str, Any],
    palette_hint: str,
) -> np.ndarray:
    source = to_rgba_array(source_sheet)
    base = to_rgba_array(base_sheet)
    masks = np.zeros(source.shape[:2], dtype=bool)
    for row in range(ROWS):
        for col in range(COLS):
            ys = slice(row * CELL_H, (row + 1) * CELL_H)
            xs = slice(col * CELL_W, (col + 1) * CELL_W)
            masks[ys, xs] = frame_lens_mask(
                get_cell(source, row, col),
                get_cell(base, row, col),
                presentation,
                row,
                get_cell_region(regions, presentation, row, col),
                palette_hint,
            )
    return masks


def enclosed_holes(opaque: np.ndarray) -> np.ndarray:
    """Transparent pixels that cannot reach the cell border through transparent pixels."""
    background = ~np.asarray(opaque, dtype=bool)
    border = np.zeros_like(background)
    border[0, :] = background[0, :]
    border[-1, :] = background[-1, :]
    border[:, 0] = background[:, 0]
    border[:, -1] = background[:, -1]
    return background & ~flood_fill_mask(background, border, connectivity=4)


def isolate_eyewear_layer(extracted: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """Keep glasses-mask pixels only. Transparent pixels are cleared completely."""
    arr = to_rgba_array(extracted)
    keep = (arr[..., 3] > 0) & mask
    out = np.zeros_like(arr)
    out[keep] = arr[keep]
    # Removing face remnants can leave tiny detached pieces of the old edge.
    for row in range(ROWS):
        for col in range(COLS):
            ys = slice(row * CELL_H, (row + 1) * CELL_H)
            xs = slice(col * CELL_W, (col + 1) * CELL_W)
            out[ys, xs] = np.where(
                remove_small_components(out[ys, xs, 3] > 0, min_size=3, connectivity=8)[..., None],
                out[ys, xs],
                0,
            )
    return out


def fill_eyewear_gaps(
    layer: np.ndarray,
    source: np.ndarray,
    mask: np.ndarray,
    presentation: str,
    regions: Dict[str, Any],
    palette_hint: str,
    base_sheet: np.ndarray,
) -> Tuple[np.ndarray, np.ndarray]:
    """Restore glasses pixels that extraction dropped inside the glasses.

    Two kinds of gaps are filled from the registered source, per cell:

    * lens interiors: transparent pixels fully enclosed by the glasses layer
      (lens highlights that the skin classifier rejected);
    * frame gaps: transparent pixels that belong to the frame/lens mask and
      sit between glasses pixels on both sides, horizontally or vertically
      (a one-pixel break in a rim), unless they are skin- or eye-coloured.

    Returns the filled layer and the filled-pixel mask.
    """
    out = to_rgba_array(layer).copy()
    src = to_rgba_array(source)
    filled = np.zeros(out.shape[:2], dtype=bool)
    base = to_rgba_array(base_sheet)
    for row in range(ROWS):
        for col in range(COLS):
            ys = slice(row * CELL_H, (row + 1) * CELL_H)
            xs = slice(col * CELL_W, (col + 1) * CELL_W)
            cell = out[ys, xs]
            src_cell = src[ys, xs]
            cell_mask = mask[ys, xs]
            opaque = cell[..., 3] > 0
            visible = src_cell[..., 3] > 0
            interior = enclosed_holes(opaque) & visible
            gaps = np.zeros_like(opaque)
            skin, eyes = face_coloured_pixels(
                src_cell, base[ys, xs], presentation, row, get_cell_region(regions, presentation, row, col), palette_hint
            )
            candidates = cell_mask & ~opaque & visible & ~interior & ~skin & ~eyes
            for y, x in zip(*np.where(candidates)):
                horizontal = 0 < x < CELL_W - 1 and opaque[y, x - 1] and opaque[y, x + 1]
                vertical = 0 < y < CELL_H - 1 and opaque[y - 1, x] and opaque[y + 1, x]
                gaps[y, x] = bool(horizontal or vertical)
            add = interior | gaps
            cell[add] = src_cell[add]
            filled[ys, xs] = add
    return out, filled


def drop_outline_tails(
    layer: np.ndarray,
    base_sheet: np.ndarray,
    presentation: str,
    regions: Dict[str, Any],
    palette_hint: str,
) -> Tuple[np.ndarray, np.ndarray]:
    """Remove redrawn face-outline pixels that hang below the glasses.

    In front views the outer frame edge can sit on the base silhouette. When
    Gemini redraws that outline darker, the dark outline pixels below the
    frame stay attached to it and darken the cheek edge under the glasses.
    In each silhouette column, the frame ends at its lowest palette-coloured
    pixel followed by at most one dark rim pixel; darker, non-palette pixels
    further down on the silhouette are outline and are cleared.
    """
    out = to_rgba_array(layer).copy()
    base = to_rgba_array(base_sheet)
    hint = parse_palette(palette_hint)
    hh, hs, _ = (float(v) for v in rgb_to_hsl_numpy(hint))
    dropped = np.zeros(out.shape[:2], dtype=bool)
    for row in range(min(2, ROWS)):
        for col in range(COLS):
            ys = slice(row * CELL_H, (row + 1) * CELL_H)
            xs = slice(col * CELL_W, (col + 1) * CELL_W)
            cell = out[ys, xs]
            base_cell = base[ys, xs]
            region = get_cell_region(regions, presentation, row, col)
            roi = accessory_roi_mask(region, "eyes")
            opaque = cell[..., 3] > 0
            solid = base_cell[..., 3] > 0
            silhouette = np.zeros_like(opaque)
            silhouette[:, 1:] |= ~solid[:, :-1]
            silhouette[:, :-1] |= ~solid[:, 1:]
            silhouette[1:, :] |= ~solid[:-1, :]
            silhouette[:-1, :] |= ~solid[1:, :]
            silhouette &= solid
            silhouette[[0, -1], :] = True
            silhouette[:, [0, -1]] = True
            h, sat, _ = rgb_to_hsl_numpy(cell[..., :3])
            if hs >= 0.25:
                palette = (_hue_distance(h, hh) <= 14.0) & (sat >= max(0.30, hs * 0.72))
            else:
                palette = sat <= 0.25
            for x in np.where((opaque & silhouette & roi).any(axis=0))[0]:
                column = opaque[:, x] & silhouette[:, x] & roi[:, x]
                palette_rows = np.where(column & palette[:, x])[0]
                if len(palette_rows) == 0:
                    continue
                rim_end = int(palette_rows.max()) + 1
                for y in np.where(column & ~palette[:, x])[0]:
                    if y > rim_end:
                        cell[y, x] = 0
                        dropped[ys, xs][y, x] = True
    return out, dropped


def check_eyewear_layer(
    patch_sheet: np.ndarray,
    base_sheet: np.ndarray,
    presentation: str,
    regions: Dict[str, Any],
    palette_hint: str,
    mask: np.ndarray | None,
    source: np.ndarray | None = None,
) -> Tuple[List[str], Dict[str, Any]]:
    """Require zero layer pixels outside the glasses mask and zero skin/eye pixels."""
    errors: List[str] = []
    cells: List[Dict[str, Any]] = []
    patch = to_rgba_array(patch_sheet)
    base = to_rgba_array(base_sheet)
    if mask is None or mask.shape != patch.shape[:2] or mask.dtype != np.bool_:
        return ["Strict eyewear validation requires a frame/lens mask with the same size as the sheet"], {
            "mode": "strict-eyewear"
        }

    for row in range(ROWS):
        for col in range(COLS):
            ys = slice(row * CELL_H, (row + 1) * CELL_H)
            xs = slice(col * CELL_W, (col + 1) * CELL_W)
            cell = patch[ys, xs]
            region = get_cell_region(regions, presentation, row, col)
            opaque = cell[..., 3] > 0
            allowed = mask[ys, xs] & accessory_roi_mask(region, "eyes")
            outside = opaque & ~allowed
            skin, eyes = face_coloured_pixels(cell, base[ys, xs], presentation, row, region, palette_hint)
            # A restored lens highlight can be skin-coloured. It is accepted
            # only when it is the registered source pixel at that position and
            # lies strictly inside the glasses: clearing it leaves a hole
            # enclosed by glasses pixels. Without the source, or for any other
            # colour, skin and eye pixels are rejected.
            if source is not None:
                src_cell = source[ys, xs]
                from_source = np.all(cell == src_cell, axis=-1) & (src_cell[..., 3] == 255)
                for y, x in zip(*np.where(opaque & (skin | eyes) & from_source)):
                    cleared = opaque.copy()
                    cleared[y, x] = False
                    if enclosed_holes(cleared)[y, x]:
                        skin[y, x] = False
                        eyes[y, x] = False
            counts = {
                "outsideMask": int(np.count_nonzero(outside)),
                "skinPixels": int(np.count_nonzero(opaque & skin)),
                "eyePixels": int(np.count_nonzero(opaque & eyes)),
            }
            cells.append({"row": row, "col": col, **counts})
            if any(counts.values()):
                errors.append(
                    f"Cell ({row},{col}) extracted eyewear contains forbidden pixels: "
                    f"outside frame/lens mask={counts['outsideMask']}, "
                    f"skin-coloured={counts['skinPixels']}, eye-coloured={counts['eyePixels']} "
                    "(each must be 0)"
                )
    return errors, {
        "mode": "strict-eyewear",
        "outsideMask": sum(c["outsideMask"] for c in cells),
        "skinPixels": sum(c["skinPixels"] for c in cells),
        "eyePixels": sum(c["eyePixels"] for c in cells),
        "cells": cells,
    }
