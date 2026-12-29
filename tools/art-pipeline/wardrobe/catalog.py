#!/usr/bin/env python3
"""Schema validation and atomic updates for src/data/wardrobeCatalog.json."""

from __future__ import annotations

import argparse
import copy
import json
import os
import re
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional

try:
    from .constants import (
        COMPOSITE_ORDER,
        DEFAULT_CATALOG_PATH,
        VALID_CATALOG_SLOTS,
        VALID_GROUPS,
        VALID_PRESENTATIONS,
    )
except ImportError:  # pragma: no cover - direct CLI invocation
    from constants import (  # type: ignore
        COMPOSITE_ORDER,
        DEFAULT_CATALOG_PATH,
        VALID_CATALOG_SLOTS,
        VALID_GROUPS,
        VALID_PRESENTATIONS,
    )

CATALOG_VERSION = 1
HEX_COLOR_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")
ITEM_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]*$")

TOP_LEVEL_KEYS = frozenset({"version", "compositeOrder", "groups", "items", "sets"})
ITEM_REQUIRED_KEYS = frozenset(
    {"id", "slot", "label", "presentations", "group", "paletteHint", "sheets"}
)
ITEM_ALLOWED_KEYS = ITEM_REQUIRED_KEYS | frozenset({"hairFrontSheets", "skinMaskSheets"})
# Slots whose patches can show bare skin that the runtime has to tint.
SKIN_MASK_SLOTS = ("top", "bottom")
SET_REQUIRED_KEYS = frozenset(
    {"id", "label", "group", "presentations", "top", "bottom", "accessory"}
)


def empty_catalog() -> Dict[str, Any]:
    """Return a fresh valid wardrobe catalog conforming to schema v1."""
    return {
        "version": CATALOG_VERSION,
        "compositeOrder": list(COMPOSITE_ORDER),
        "groups": list(VALID_GROUPS),
        "items": [],
        "sets": [],
    }


def _validate_presentations(value: Any, ctx: str, errors: List[str]) -> List[str]:
    if not isinstance(value, list) or len(value) == 0:
        errors.append(f"{ctx}.presentations must be a non-empty list")
        return []
    seen: List[str] = []
    for p in value:
        if not isinstance(p, str) or p not in VALID_PRESENTATIONS:
            errors.append(
                f"{ctx}.presentations contains invalid value {p!r}; "
                f"expected one of {list(VALID_PRESENTATIONS)}"
            )
        elif p in seen:
            errors.append(f"{ctx}.presentations contains duplicate value {p!r}")
        else:
            seen.append(p)
    return seen


def _validate_sheet_map(
    value: Any,
    ctx: str,
    allowed_presentations: List[str],
    errors: List[str],
) -> None:
    if not isinstance(value, dict):
        errors.append(f"{ctx} must be an object mapping presentation -> path")
        return
    for pres, url in value.items():
        if pres not in VALID_PRESENTATIONS:
            errors.append(f"{ctx} has invalid presentation key {pres!r}")
        elif allowed_presentations and pres not in allowed_presentations:
            errors.append(
                f"{ctx} defines key {pres!r} which is not listed in item presentations"
            )
        if not isinstance(url, str) or not url.strip():
            errors.append(f"{ctx}[{pres!r}] must be a non-empty string")


def validate_catalog(data: Any, *, check_references: bool = True) -> List[str]:
    """Validate a wardrobe catalog dict against schema v1. Returns list of errors."""
    errors: List[str] = []
    if not isinstance(data, dict):
        return ["Catalog root must be a JSON object"]

    missing_root = TOP_LEVEL_KEYS - set(data.keys())
    extra_root = set(data.keys()) - TOP_LEVEL_KEYS
    if missing_root:
        errors.append(f"Missing top-level keys: {sorted(missing_root)}")
    if extra_root:
        errors.append(f"Unexpected top-level keys: {sorted(extra_root)}")

    version = data.get("version")
    if isinstance(version, bool) or version != CATALOG_VERSION:
        errors.append(f"version must be {CATALOG_VERSION}, got {version!r}")

    comp_order = data.get("compositeOrder")
    if comp_order != list(COMPOSITE_ORDER):
        errors.append(
            f"compositeOrder must be {list(COMPOSITE_ORDER)}, got {comp_order!r}"
        )

    groups = data.get("groups")
    if not isinstance(groups, list) or groups != list(VALID_GROUPS):
        errors.append(f"groups must be {list(VALID_GROUPS)}, got {groups!r}")
    valid_groups = set(VALID_GROUPS)

    items = data.get("items")
    seen_item_ids: Dict[str, str] = {}
    if not isinstance(items, list):
        errors.append("items must be a list")
    else:
        for idx, item in enumerate(items):
            ctx = f"items[{idx}]"
            if not isinstance(item, dict):
                errors.append(f"{ctx} must be an object")
                continue

            missing = ITEM_REQUIRED_KEYS - set(item.keys())
            extra = set(item.keys()) - ITEM_ALLOWED_KEYS
            if missing:
                errors.append(f"{ctx} missing required keys: {sorted(missing)}")
            if extra:
                errors.append(f"{ctx} has unexpected keys: {sorted(extra)}")

            item_id = item.get("id")
            slot = item.get("slot")
            if not isinstance(item_id, str) or not ITEM_ID_RE.match(item_id):
                errors.append(f"{ctx}.id must match {ITEM_ID_RE.pattern}, got {item_id!r}")
            elif item_id in seen_item_ids:
                errors.append(f"Duplicate item id {item_id!r} at {ctx}")
            elif isinstance(slot, str):
                seen_item_ids[item_id] = slot

            if not isinstance(slot, str) or slot not in VALID_CATALOG_SLOTS:
                errors.append(
                    f"{ctx}.slot must be one of {list(VALID_CATALOG_SLOTS)}, got {slot!r}"
                )

            label = item.get("label")
            if not isinstance(label, str) or not label.strip():
                errors.append(f"{ctx}.label must be a non-empty string")

            pres_list = _validate_presentations(item.get("presentations"), ctx, errors)

            group = item.get("group")
            if not isinstance(group, str) or group not in valid_groups:
                errors.append(
                    f"{ctx}.group must be one of {list(VALID_GROUPS)}, got {group!r}"
                )

            palette_hint = item.get("paletteHint")
            if not isinstance(palette_hint, str) or not HEX_COLOR_RE.match(palette_hint):
                errors.append(
                    f"{ctx}.paletteHint must be a 6-digit hex color (#RRGGBB), got {palette_hint!r}"
                )

            _validate_sheet_map(item.get("sheets"), f"{ctx}.sheets", pres_list, errors)

            if "hairFrontSheets" in item:
                if slot != "hair":
                    errors.append(f"{ctx}.hairFrontSheets is only allowed when slot == 'hair'")
                _validate_sheet_map(
                    item["hairFrontSheets"],
                    f"{ctx}.hairFrontSheets",
                    pres_list,
                    errors,
                )

            if "skinMaskSheets" in item:
                if slot not in SKIN_MASK_SLOTS:
                    errors.append(
                        f"{ctx}.skinMaskSheets is only allowed when slot is one of "
                        f"{list(SKIN_MASK_SLOTS)}"
                    )
                _validate_sheet_map(
                    item["skinMaskSheets"], f"{ctx}.skinMaskSheets", pres_list, errors
                )
                sheets, masks = item.get("sheets"), item["skinMaskSheets"]
                if isinstance(sheets, dict) and isinstance(masks, dict):
                    for pres in sorted(set(masks) - set(sheets)):
                        errors.append(f"{ctx}.skinMaskSheets[{pres!r}] has no matching sheet")

    sets = data.get("sets")
    seen_set_ids: set[str] = set()
    if not isinstance(sets, list):
        errors.append("sets must be a list")
    else:
        for idx, outfit_set in enumerate(sets):
            ctx = f"sets[{idx}]"
            if not isinstance(outfit_set, dict):
                errors.append(f"{ctx} must be an object")
                continue

            missing = SET_REQUIRED_KEYS - set(outfit_set.keys())
            extra = set(outfit_set.keys()) - SET_REQUIRED_KEYS
            if missing:
                errors.append(f"{ctx} missing required keys: {sorted(missing)}")
            if extra:
                errors.append(f"{ctx} has unexpected keys: {sorted(extra)}")

            set_id = outfit_set.get("id")
            if not isinstance(set_id, str) or not ITEM_ID_RE.match(set_id):
                errors.append(f"{ctx}.id must match {ITEM_ID_RE.pattern}, got {set_id!r}")
            elif set_id in seen_set_ids:
                errors.append(f"Duplicate set id {set_id!r} at {ctx}")
            else:
                seen_set_ids.add(set_id)

            label = outfit_set.get("label")
            if not isinstance(label, str) or not label.strip():
                errors.append(f"{ctx}.label must be a non-empty string")

            group = outfit_set.get("group")
            if not isinstance(group, str) or group not in valid_groups:
                errors.append(
                    f"{ctx}.group must be one of {list(VALID_GROUPS)}, got {group!r}"
                )

            _validate_presentations(outfit_set.get("presentations"), ctx, errors)

            for ref_slot in ("top", "bottom", "accessory"):
                ref_id = outfit_set.get(ref_slot)
                if not isinstance(ref_id, str) or not ref_id.strip():
                    errors.append(f"{ctx}.{ref_slot} must be a non-empty string")
                    continue
                if check_references and seen_item_ids:
                    if ref_slot == "accessory" and ref_id == "none":
                        continue
                    actual_slot = seen_item_ids.get(ref_id)
                    if actual_slot is None:
                        errors.append(f"{ctx}.{ref_slot} references unknown item id {ref_id!r}")
                    elif actual_slot != ref_slot:
                        errors.append(
                            f"{ctx}.{ref_slot} references item {ref_id!r} with slot {actual_slot!r}"
                        )

    return errors


def load_catalog(path: Path = DEFAULT_CATALOG_PATH) -> Dict[str, Any]:
    """Load and validate a catalog JSON file (or initialize an empty catalog if absent)."""
    if not path.exists():
        return empty_catalog()
    data = json.loads(path.read_text(encoding="utf-8"))
    errs = validate_catalog(data)
    if errs:
        raise ValueError(f"Invalid catalog at {path}:\n  - " + "\n  - ".join(errs))
    return data


def save_catalog(catalog: Dict[str, Any], path: Path = DEFAULT_CATALOG_PATH) -> None:
    """Validate and atomically write a catalog JSON file."""
    errs = validate_catalog(catalog)
    if errs:
        raise ValueError("Refusing to save invalid catalog:\n  - " + "\n  - ".join(errs))

    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(catalog, indent=2, ensure_ascii=False) + "\n"
    fd, tmp_name = tempfile.mkstemp(prefix=".wardrobe-catalog-", suffix=".json", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(payload)
        os.replace(tmp_name, path)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise


def _default_label(item_id: str) -> str:
    return " ".join(part.capitalize() for part in re.split(r"[-_]+", item_id) if part)


def upsert_item(
    catalog: Dict[str, Any],
    *,
    item_id: str,
    slot: str,
    presentation: str,
    sheet_url: str,
    label: Optional[str] = None,
    group: Optional[str] = None,
    palette_hint: Optional[str] = None,
    hair_front_sheet_url: Optional[str] = None,
    skin_mask_sheet_url: Optional[str] = None,
) -> Dict[str, Any]:
    """Insert or update an item entry in a copy of `catalog` and validate the result."""
    catalog_slot = "hair" if slot in ("hair-sheet", "full_hair_sheet", "hair_front") else slot
    if catalog_slot not in VALID_CATALOG_SLOTS:
        raise ValueError(
            f"Unsupported catalog slot {slot!r}; expected one of {VALID_CATALOG_SLOTS}"
        )
    if presentation not in VALID_PRESENTATIONS:
        raise ValueError(
            f"Unsupported presentation {presentation!r}; expected one of {VALID_PRESENTATIONS}"
        )

    updated = copy.deepcopy(catalog)
    items: List[Dict[str, Any]] = updated["items"]
    existing = next((it for it in items if it.get("id") == item_id), None)

    if existing is not None:
        if existing.get("slot") != catalog_slot:
            raise ValueError(
                f"Item {item_id!r} already exists with slot {existing.get('slot')!r}, "
                f"cannot update as {catalog_slot!r}"
            )
        pres_set = set(existing["presentations"]) | {presentation}
        existing["presentations"] = [p for p in VALID_PRESENTATIONS if p in pres_set]
        if label is not None:
            existing["label"] = label
        if group is not None:
            existing["group"] = group
        if palette_hint is not None:
            existing["paletteHint"] = palette_hint.upper()
        if slot == "hair_front":
            existing.setdefault("hairFrontSheets", {})[presentation] = sheet_url
        else:
            existing["sheets"][presentation] = sheet_url
            if hair_front_sheet_url is not None and catalog_slot == "hair":
                existing.setdefault("hairFrontSheets", {})[presentation] = hair_front_sheet_url
    else:
        entry: Dict[str, Any] = {
            "id": item_id,
            "slot": catalog_slot,
            "label": label if label is not None else _default_label(item_id),
            "presentations": [presentation],
            "group": group if group is not None else "classic",
            "paletteHint": (palette_hint or "#8A7F78").upper(),
            "sheets": {} if slot == "hair_front" else {presentation: sheet_url},
        }
        if slot == "hair_front":
            entry["hairFrontSheets"] = {presentation: sheet_url}
        elif hair_front_sheet_url is not None and catalog_slot == "hair":
            entry["hairFrontSheets"] = {presentation: hair_front_sheet_url}
        items.append(entry)

    if catalog_slot in SKIN_MASK_SLOTS:
        # A reprocessed patch replaces its mask too, or drops it when no skin is left.
        entry = next(it for it in items if it.get("id") == item_id)
        masks = {p: url for p, url in entry.pop("skinMaskSheets", {}).items() if p != presentation}
        if skin_mask_sheet_url is not None:
            masks[presentation] = skin_mask_sheet_url
        if masks:
            entry["skinMaskSheets"] = {p: masks[p] for p in VALID_PRESENTATIONS if p in masks}

    errs = validate_catalog(updated)
    if errs:
        raise ValueError("Catalog update failed validation:\n  - " + "\n  - ".join(errs))
    return updated


def main(argv: List[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--validate",
        type=Path,
        default=DEFAULT_CATALOG_PATH,
        help="Validate a wardrobeCatalog.json file",
    )
    args = parser.parse_args(argv)

    if not args.validate.exists():
        print(f"[FAIL] Catalog file not found: {args.validate}")
        return 1
    data = json.loads(args.validate.read_text(encoding="utf-8"))
    errs = validate_catalog(data)
    if errs:
        print(f"[FAIL] {args.validate}:")
        for err in errs:
            print(f"  - {err}")
        return 1
    print(
        f"[PASS] {args.validate} "
        f"({len(data['items'])} items, {len(data['sets'])} sets)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
