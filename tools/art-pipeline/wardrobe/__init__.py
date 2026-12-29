"""NB3 wardrobe and hairstyle sprite-sheet art pipeline.

Pure Python 3 + Pillow + NumPy (no SciPy) tooling for keying, slicing,
registering, region-extracting, validating, and cataloging 288x576 RGBA
(4 rows x 3 columns, 96x144 per cell) character sheets.
"""

from .constants import (
    CELL_H,
    CELL_W,
    COLS,
    COL_NAMES,
    FOOT_ANCHOR_X,
    FOOT_ANCHOR_Y,
    FOOT_BASELINE_ROW,
    ROWS,
    ROW_NAMES,
    SHEET_H,
    SHEET_W,
    TARGET_CHAR_H,
    VALID_GROUPS,
    VALID_PRESENTATIONS,
)

__all__ = [
    "CELL_W",
    "CELL_H",
    "COLS",
    "ROWS",
    "SHEET_W",
    "SHEET_H",
    "TARGET_CHAR_H",
    "FOOT_ANCHOR_X",
    "FOOT_ANCHOR_Y",
    "FOOT_BASELINE_ROW",
    "ROW_NAMES",
    "COL_NAMES",
    "VALID_PRESENTATIONS",
    "VALID_GROUPS",
]
