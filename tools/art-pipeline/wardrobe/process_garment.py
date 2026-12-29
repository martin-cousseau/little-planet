#!/usr/bin/env python3
"""Main CLI entrypoint for the NB3 wardrobe and hairstyle art pipeline.

Runs end-to-end processing on a raw Gemini Nano Banana 3 sprite sheet:
  1. Key magenta (#FF00FF) background, slice 4x3 grid, palette-safe downscale (288x576).
  2. Register every 96x144 cell against the presentation base sheet (±4 px).
  3. Extract slot patch (top, bottom, accessory, shoes, hair, hair_front) or full hair-sheet.
  4. Validate dimensions, cell occupancy, foot baseline (~137), face/hair preservation, and zero fringe.
  5. Optionally render a 4-panel visual contact sheet comparing base, registered, extracted,
     and re-composited previews.
  6. Save output PNG and optionally update src/data/wardrobeCatalog.json (skipped on --dry-run).
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from PIL import Image, ImageDraw, ImageFont

try:
    from .catalog import load_catalog, save_catalog, upsert_item
    from .constants import (
        CELL_H,
        CELL_W,
        COLS,
        DEFAULT_CATALOG_PATH,
        DEFAULT_REGIONS_PATH,
        REPO_ROOT,
        ROWS,
        SHEET_H,
        SHEET_W,
        VALID_GROUPS,
        get_cell,
        set_cell,
        VALID_PRESENTATIONS,
        default_base_sheet_path,
        default_output_path,
        public_asset_url,
        to_rgba_array,
    )
    from .key_and_slice import SliceResult, key_and_slice_sheet
    from .register import RegistrationResult, register_sheet
    from .regions import ACCESSORY_EXTRACTIONS, ACCESSORY_ROIS, EYEWEAR_MATCH_DISTANCE, drop_small_islands_sheet, female_skirt_flare_mask, replace_legacy_top_remnants, build_cell_region_mask, extract_region_sheet, get_cell_region, load_regions
    from .separate import (
        ITEM_RULES,
        SEPARABLE_SLOTS,
        ItemRule,
        SeparatedPatch,
        save_separated,
        separate_item,
        skin_mask_image,
        spans_to_mask,
    )
    from .validate import ValidationReport, validate_sheet, validate_skin_mask
except ImportError:  # pragma: no cover - direct CLI invocation
    from catalog import load_catalog, save_catalog, upsert_item  # type: ignore
    from constants import (  # type: ignore
        CELL_H,
        CELL_W,
        COLS,
        DEFAULT_CATALOG_PATH,
        DEFAULT_REGIONS_PATH,
        REPO_ROOT,
        ROWS,
        SHEET_H,
        SHEET_W,
        VALID_GROUPS,
        get_cell,
        set_cell,
        VALID_PRESENTATIONS,
        default_base_sheet_path,
        default_output_path,
        public_asset_url,
        to_rgba_array,
    )
    from key_and_slice import SliceResult, key_and_slice_sheet  # type: ignore
    from register import RegistrationResult, register_sheet  # type: ignore
    from regions import ACCESSORY_EXTRACTIONS, ACCESSORY_ROIS, EYEWEAR_MATCH_DISTANCE, drop_small_islands_sheet, female_skirt_flare_mask, replace_legacy_top_remnants, build_cell_region_mask, extract_region_sheet, get_cell_region, load_regions  # type: ignore
    from separate import (  # type: ignore
        ITEM_RULES,
        SEPARABLE_SLOTS,
        ItemRule,
        SeparatedPatch,
        save_separated,
        separate_item,
        skin_mask_image,
        spans_to_mask,
    )
    from validate import ValidationReport, validate_sheet, validate_skin_mask  # type: ignore

CLI_SLOTS = ("top", "bottom", "accessory", "shoes", "hair", "hair-sheet", "hair_front")


@dataclass
class PipelineResult:
    """Artifacts and metrics returned by `run_pipeline`."""

    slice_result: SliceResult
    registration: RegistrationResult
    extracted: Image.Image
    recomposited: Image.Image
    full_validation: ValidationReport
    output_validation: ValidationReport
    output_path: Path
    contact_sheet_path: Optional[Path]
    palette_hint: str

    @property
    def passed(self) -> bool:
        return self.full_validation.passed and self.output_validation.passed


def _load_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for candidate in (
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "DejaVuSans-Bold.ttf",
    ):
        try:
            return ImageFont.truetype(candidate, size)
        except OSError:
            continue
    return ImageFont.load_default()


def _sample_palette_hint(sheet: Image.Image, fallback: str = "#8A7F78") -> str:
    """Sample a representative midtone swatch hex from non-outline visible pixels."""
    arr = to_rgba_array(sheet)
    rgb = arr[..., :3].astype(np.float32)
    lum = 0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]
    mask = (arr[..., 3] > 192) & (lum >= 45.0) & (lum <= 235.0)
    if np.count_nonzero(mask) < 10:
        mask = arr[..., 3] > 128
    if not np.any(mask):
        return fallback
    med = np.median(rgb[mask], axis=0).astype(int)
    return f"#{med[0]:02X}{med[1]:02X}{med[2]:02X}"


def _erase_region(
    sheet_arr: np.ndarray,
    presentation: str,
    slot: str,
    regions: Dict[str, Any],
) -> None:
    """Clear the body region owned by a top/bottom patch, mirroring runtime erase-before-paste."""
    for row in range(ROWS):
        for col in range(COLS):
            cell_region = get_cell_region(regions, presentation, row, col)
            mask = build_cell_region_mask(cell_region, slot)
            if slot == "top":
                # Chin and neck always come from the hair sheet.
                mask = mask & ~spans_to_mask(cell_region.get("headSpans", ()))
            cell = get_cell(sheet_arr, row, col)
            if slot == "bottom" and presentation == "female":
                mask = mask | female_skirt_flare_mask(cell, row, cell_region)
            cell[mask] = 0
            set_cell(sheet_arr, row, col, cell)


def _build_recomposited_preview(
    base_sheet: Image.Image,
    registered_sheet: Image.Image,
    extracted: Image.Image,
    presentation: str,
    slot: str,
    regions: Dict[str, Any],
) -> Image.Image:
    """Composite extracted patch onto the base sheet following runtime layer order.

    Runtime order: hairBase -> erase bottom region + bottom patch -> erase top region +
    top patch -> shoes -> hairFront -> accessory. Top and bottom previews erase the
    owned region first, exactly like the runtime compositor.
    """
    if slot == "hair-sheet":
        # Exact runtime compositeOrder: hairBase (new hair sheet) -> base bottom -> base top -> new hairFront.
        # Exclude the base sheet's own long hair_front pixels from base_top so base hair baked onto
        # the default cardigan does not ghost behind a shorter hairstyle.
        comp = registered_sheet.convert("RGBA").copy()
        base_bottom = extract_region_sheet(base_sheet, presentation, "bottom", regions=regions)
        base_top = extract_region_sheet(base_sheet, presentation, "top", regions=regions)
        base_hair_front = extract_region_sheet(
            base_sheet, presentation, "hair_front", regions=regions
        )
        base_top_arr = to_rgba_array(base_top).copy()
        base_top_arr[to_rgba_array(base_hair_front)[..., 3] > 0] = 0
        new_hair_front = extract_region_sheet(
            registered_sheet,
            presentation,
            "hair_front",
            regions=regions,
        )
        comp.alpha_composite(base_bottom)
        comp.alpha_composite(Image.fromarray(base_top_arr, mode="RGBA"))
        comp.alpha_composite(new_hair_front)
        return comp

    comp_arr = to_rgba_array(base_sheet).copy()
    if slot in ("top", "bottom"):
        _erase_region(comp_arr, presentation, slot, regions)
    if slot == "top":
        for row in range(ROWS):
            for col in range(COLS):
                cell = get_cell(comp_arr, row, col).copy()
                replace_legacy_top_remnants(
                    cell, presentation, row, get_cell_region(regions, presentation, row, col)
                )
                set_cell(comp_arr, row, col, cell)
    comp = Image.fromarray(comp_arr, mode="RGBA")
    comp.alpha_composite(extracted.convert("RGBA"))
    if slot in ("top", "bottom"):
        # Restore base hair_front over the new garment, matching runtime compositeOrder.
        base_hair_front = extract_region_sheet(
            base_sheet,
            presentation,
            "hair_front",
            regions=regions,
        )
        comp.alpha_composite(base_hair_front)
    return comp

def _make_checkerboard(width: int, height: int, tile: int = 16) -> Image.Image:
    yy, xx = np.indices((height, width))
    grid = ((xx // tile + yy // tile) % 2) == 0
    rgb = np.where(grid[..., None], 246, 232).astype(np.uint8)
    rgb = np.repeat(rgb, 3, axis=2)
    alpha = np.full((height, width, 1), 255, dtype=np.uint8)
    return Image.fromarray(np.concatenate([rgb, alpha], axis=2), mode="RGBA")


def render_contact_sheet(
    *,
    base_sheet: Image.Image,
    registered_sheet: Image.Image,
    extracted_sheet: Image.Image,
    recomposited_sheet: Image.Image,
    registration: RegistrationResult,
    full_validation: ValidationReport,
    output_validation: ValidationReport,
    item_id: str,
    presentation: str,
    slot: str,
    raw_size: Tuple[int, int],
    scale_mode: str,
    zoom: int = 2,
) -> Image.Image:
    """Render a 4-panel visual QA contact sheet (base, registered, extracted, recomposited)."""
    panel_w = SHEET_W * zoom
    panel_h = SHEET_H * zoom
    margin = 24
    gutter = 20
    header_h = 84
    label_h = 32
    footer_h = 86

    total_w = margin * 2 + panel_w * 4 + gutter * 3
    total_h = header_h + label_h + panel_h + footer_h + margin

    canvas = Image.new("RGB", (total_w, total_h), (249, 245, 238))
    draw = ImageDraw.Draw(canvas)
    title_font = _load_font(22)
    sub_font = _load_font(14)
    label_font = _load_font(16)
    cell_font = _load_font(11)

    summary = registration.summary()
    passed = full_validation.passed and output_validation.passed
    badge_text = "PASS" if passed else "FAIL"
    badge_bg = (45, 134, 89) if passed else (186, 56, 56)

    title = f"NB3 Wardrobe Pipeline — {item_id}  ({presentation} / {slot})"
    draw.text((margin, 16), title, font=title_font, fill=(38, 30, 32))

    # Status pill on top-right
    pill_w = 88
    pill_x0 = total_w - margin - pill_w
    draw.rounded_rectangle((pill_x0, 14, pill_x0 + pill_w, 46), radius=10, fill=badge_bg)
    tw = draw.textlength(badge_text, font=label_font)
    draw.text((pill_x0 + (pill_w - tw) / 2, 21), badge_text, font=label_font, fill=(255, 255, 255))

    fringe = output_validation.metrics.get("magentaFringe", {}).get("total", 0)
    subtitle = (
        f"Raw: {raw_size[0]}x{raw_size[1]} ({scale_mode})  |  "
        f"Max shift: dx=±{summary['maxAbsDx']}px, dy=±{summary['maxAbsDy']}px  |  "
        f"Mean IoU: {summary['meanIou']:.4f} (lower-body: {summary['meanLowerBodyIou']:.4f})  |  "
        f"Foot row: {summary['footBaselineMin']}..{summary['footBaselineMax']}  |  "
        f"Magenta fringe: {fringe}"
    )
    draw.text((margin, 50), subtitle, font=sub_font, fill=(92, 80, 76))

    panel_titles = [
        f"1. Base Sheet ({presentation})",
        "2. Registered Full Sheet (288x576)",
        "3. Final Hair Sheet (288x576)"
        if slot == "hair-sheet"
        else f"3. Extracted Patch ({slot})",
        "4. Re-composited on Base",
    ]
    panels = [base_sheet, registered_sheet, extracted_sheet, recomposited_sheet]
    cell_map = {(c.row, c.col): c for c in registration.cells}

    for idx, (ptitle, img) in enumerate(zip(panel_titles, panels)):
        px = margin + idx * (panel_w + gutter)
        py = header_h
        draw.text((px + 2, py + 4), ptitle, font=label_font, fill=(45, 36, 38))

        box_y = py + label_h
        bg = _make_checkerboard(panel_w, panel_h, tile=16)
        scaled = img.convert("RGBA").resize((panel_w, panel_h), Image.Resampling.NEAREST)
        bg.alpha_composite(scaled, (0, 0))
        panel_rgb = bg.convert("RGB")
        pdraw = ImageDraw.Draw(panel_rgb)

        # Subtle cell grid dividers
        for c in range(1, COLS):
            gx = c * CELL_W * zoom
            pdraw.line([(gx, 0), (gx, panel_h)], fill=(195, 185, 175), width=1)
        for r in range(1, ROWS):
            gy = r * CELL_H * zoom
            pdraw.line([(0, gy), (panel_w, gy)], fill=(195, 185, 175), width=1)

        # Annotate per-cell shifts on panel 2 (Registered Full Sheet)
        if idx == 1:
            for r in range(ROWS):
                for c in range(COLS):
                    cr = cell_map[(r, c)]
                    tag = f"({cr.dx:+d},{cr.dy:+d}) y{cr.foot_baseline_y}"
                    tx = c * CELL_W * zoom + 4
                    ty = r * CELL_H * zoom + 4
                    tag_w = int(pdraw.textlength(tag, font=cell_font)) + 6
                    pdraw.rectangle((tx - 2, ty - 1, tx + tag_w, ty + 14), fill=(255, 252, 245))
                    pdraw.text((tx + 1, ty), tag, font=cell_font, fill=(55, 42, 46))

        canvas.paste(panel_rgb, (px, box_y))
        draw.rectangle(
            (px - 1, box_y - 1, px + panel_w, box_y + panel_h),
            outline=(155, 138, 124),
            width=2,
        )

    # Footer with per-cell diagnostics
    fy = header_h + label_h + panel_h + 14
    for row_idx in range(2):
        chunk = registration.cells[row_idx * 6 : (row_idx + 1) * 6]
        line = "   |   ".join(
            f"({c.row},{c.col}) d=({c.dx:+d},{c.dy:+d}) iou={c.iou:.3f} low={c.lower_body_iou:.3f} fy={c.foot_baseline_y}"
            for c in chunk
        )
        draw.text((margin, fy + row_idx * 22), line, font=cell_font, fill=(75, 65, 62))

    all_errors = full_validation.errors + output_validation.errors
    if all_errors:
        err_text = "Validation errors: " + "; ".join(all_errors[:3])
        draw.text((margin, fy + 48), err_text, font=sub_font, fill=(176, 42, 42))
    else:
        ok_text = (
            f"Validation PASS — 12/12 cells, 288x576 RGBA, foot rows "
            f"{summary['footBaselineMin']}..{summary['footBaselineMax']}, "
            f"max |head_dx|={summary['maxAbsHeadDeltaX']}px, 0 magenta fringe."
        )
        draw.text((margin, fy + 48), ok_text, font=sub_font, fill=(38, 114, 72))

    return canvas


def run_pipeline(
    *,
    input_path: Path,
    presentation: str,
    slot: str,
    item_id: str,
    label: Optional[str] = None,
    group: str = "classic",
    palette_hint: Optional[str] = None,
    update_catalog: bool = False,
    contact_sheet_path: Optional[Path] = None,
    output_path: Optional[Path] = None,
    dry_run: bool = False,
    base_sheet_path: Optional[Path] = None,
    regions_path: Path = DEFAULT_REGIONS_PATH,
    catalog_path: Path = DEFAULT_CATALOG_PATH,
    scale_mode: str = "auto",
    max_shift: int = 4,
    foot_tolerance: int = 1,
    over_waist: int = 0,
    extend_below: int = 0,
    back_extend_below: Optional[int] = None,
    hair_front_output: Optional[Path] = None,
    accessory_roi: str = "full",
    accessory_extraction: str = "diff",
    min_island_pixels: int = 0,
    clean_top: bool = False,
    strict_eyewear: bool = False,
    counterpart_dir: Optional[Path] = None,
    separate_donor: bool = True,
    repo_root: Path = REPO_ROOT,
) -> PipelineResult:
    """Execute the complete NB3 wardrobe/hair processing pipeline."""
    if presentation not in VALID_PRESENTATIONS:
        raise ValueError(f"Unsupported presentation: {presentation!r}")
    if slot not in CLI_SLOTS:
        raise ValueError(f"Unsupported slot: {slot!r}; expected one of {CLI_SLOTS}")
    if group not in VALID_GROUPS:
        raise ValueError(f"Unsupported group: {group!r}; expected one of {VALID_GROUPS}")

    if accessory_extraction not in ACCESSORY_EXTRACTIONS:
        raise ValueError(f"Unsupported accessory extraction: {accessory_extraction!r}")
    if accessory_extraction != "diff" and slot != "accessory":
        raise ValueError(
            "--extraction "
            + "|".join(e for e in ACCESSORY_EXTRACTIONS if e != "diff")
            + " is only valid for --slot accessory"
        )
    if clean_top and slot != "top":
        raise ValueError("--clean-top is only valid for --slot top")
    if strict_eyewear:
        if slot != "accessory" or accessory_extraction != "eyewear" or accessory_roi != "eyes":
            raise ValueError("--strict-eyewear requires --slot accessory --extraction eyewear --roi eyes")
        try:
            from .eyewear_layer import build_frame_lens_mask, drop_outline_tails, fill_eyewear_gaps, isolate_eyewear_layer, parse_palette
        except ImportError:  # pragma: no cover - direct CLI invocation
            from eyewear_layer import build_frame_lens_mask, drop_outline_tails, fill_eyewear_gaps, isolate_eyewear_layer, parse_palette  # type: ignore
        parse_palette(palette_hint)
    if min_island_pixels < 0:
        raise ValueError(f"min_island_pixels must be >= 0, got {min_island_pixels}")

    resolved_base = base_sheet_path or default_base_sheet_path(presentation, repo_root)
    resolved_output = output_path or default_output_path(presentation, slot, item_id, repo_root)
    reg_data = load_regions(regions_path)

    with Image.open(resolved_base) as opened_base:
        base_img = opened_base.convert("RGBA")

    # 1. Key magenta background, slice 4x3, palette-safe downscale
    slice_res = key_and_slice_sheet(input_path, scale_mode=scale_mode)

    # 2. Register against base sheet (±max_shift px cross-correlation)
    reg_res = register_sheet(slice_res.sheet, base_img, max_shift=max_shift, slot=slot)

    # 3. Extract requested slot patch (or full hair-sheet)
    extracted = extract_region_sheet(
        reg_res.sheet,
        presentation,
        slot,
        regions=reg_data,
        base_sheet=base_img,
        over_waist=over_waist,
        extend_below=extend_below,
        back_extend_below=back_extend_below,
        accessory_roi=accessory_roi,
        accessory_extraction=accessory_extraction,
        accessory_palette=palette_hint,
        clean_hem=clean_top,
    )

    # Remove the donor's face, hair, hands and clothes; list exposed skin in a mask
    separated: Optional[SeparatedPatch] = None
    if separate_donor and slot in SEPARABLE_SLOTS:
        rule = ITEM_RULES.get(item_id)
        if rule is None:
            if accessory_extraction in ("hat", "headset", "headwear"):
                rule = ItemRule(on_head=True)
            elif accessory_extraction == "eyewear":
                rule = ItemRule(
                    on_head=True,
                    preserve_thin=True,
                    donor_distance=EYEWEAR_MATCH_DISTANCE,
                    min_component_pixels=6,
                )
            elif accessory_extraction == "jewelry":
                rule = ItemRule(
                    on_head=True,
                    preserve_thin=True,
                    donor_distance=EYEWEAR_MATCH_DISTANCE,
                    min_component_pixels=4,
                )
            elif slot == "top" and clean_top:
                rule = ItemRule(clean_top=True)
        else:
            if slot == "top" and clean_top and not rule.clean_top:
                rule = replace(rule, clean_top=True)
            elif accessory_extraction == "eyewear" and not rule.preserve_thin:
                rule = replace(
                    rule,
                    on_head=True,
                    preserve_thin=True,
                    donor_distance=EYEWEAR_MATCH_DISTANCE,
                    min_component_pixels=6,
                )
            elif accessory_extraction == "jewelry" and not rule.preserve_thin:
                rule = replace(
                    rule,
                    on_head=True,
                    preserve_thin=True,
                    donor_distance=EYEWEAR_MATCH_DISTANCE,
                    min_component_pixels=4,
                )
        separated = separate_item(
            to_rgba_array(extracted),
            presentation=presentation,
            slot=slot,
            item_id=item_id,
            source_dir=counterpart_dir or resolved_output.parent,
            rule=rule,
            repo_root=repo_root,
            regions_path=regions_path,
        )
        extracted = Image.fromarray(separated.patch, mode="RGBA")

    # Opt-in per-item small-island cleanup (disabled when min_island_pixels == 0)
    if min_island_pixels > 0:
        extracted = drop_small_islands_sheet(extracted, min_island_pixels)
        if separated is not None:
            cleaned_arr = to_rgba_array(extracted)
            separated = SeparatedPatch(
                cleaned_arr,
                separated.skin & (cleaned_arr[..., 3] > 0),
            )

    eyewear_mask: Optional[np.ndarray] = None
    if strict_eyewear:
        eyewear_mask = build_frame_lens_mask(
            to_rgba_array(reg_res.sheet),
            to_rgba_array(base_img),
            presentation,
            reg_data,
            str(palette_hint),
        )
        registered = to_rgba_array(reg_res.sheet)
        layer = isolate_eyewear_layer(to_rgba_array(extracted), eyewear_mask)
        layer, restored = fill_eyewear_gaps(
            layer, registered, eyewear_mask, presentation, reg_data, str(palette_hint), to_rgba_array(base_img)
        )
        extracted = Image.fromarray(layer, mode="RGBA")
        # Restored lens interiors and frame gaps become part of the allowed mask.
        eyewear_mask = eyewear_mask | restored
        layer, outline_tails = drop_outline_tails(
            layer, to_rgba_array(base_img), presentation, reg_data, str(palette_hint)
        )
        extracted = Image.fromarray(layer, mode="RGBA")
        eyewear_mask = eyewear_mask & ~outline_tails
        if separated is not None:
            separated = SeparatedPatch(layer, separated.skin & (layer[..., 3] > 0))

    # 4. Build re-composited preview on base sheet
    recomposited = _build_recomposited_preview(
        base_img,
        reg_res.sheet,
        extracted,
        presentation,
        slot,
        reg_data,
    )

    # 5. Validate full registered sheet and final extracted output
    hat_occlusion = to_rgba_array(extracted) if accessory_extraction == "hat" else None
    headwear = accessory_extraction == "headwear"
    eyewear = accessory_extraction == "eyewear"
    full_val = validate_sheet(
        reg_res.sheet,
        slot=slot,
        presentation=presentation,
        base_sheet=base_img,
        regions=reg_data,
        is_patch=False,
        hat_occlusion=hat_occlusion,
        foot_tolerance=foot_tolerance,
        require_all_cells=True,
        headwear=headwear,
        eyewear=eyewear,
    )
    if slot == "hair-sheet":
        out_val = full_val
    else:
        strict_options: Dict[str, Any] = {}
        if strict_eyewear:
            strict_options = dict(
                strict_eyewear=True,
                eyewear_mask=eyewear_mask,
                eyewear_palette=palette_hint,
                eyewear_roi=accessory_roi,
                eyewear_source=registered,
            )
        out_val = validate_sheet(
            extracted,
            slot=slot,
            presentation=presentation,
            base_sheet=base_img,
            regions=reg_data,
            is_patch=True,
            hat_occlusion=hat_occlusion,
            foot_tolerance=foot_tolerance,
            headwear=headwear,
            eyewear=eyewear,
            require_all_cells=strict_eyewear or (slot not in ("accessory", "hair_front")),
            **strict_options,
        )
    if strict_eyewear:
        composite = to_rgba_array(recomposited)
        outside = ~eyewear_mask if eyewear_mask is not None else np.ones(composite.shape[:2], dtype=bool)
        changed = np.any(composite != to_rgba_array(base_img), axis=-1) & outside
        if np.any(changed):
            out_val.errors.append(
                f"Strict eyewear composite changes {int(np.count_nonzero(changed))} base pixels outside the frame/lens mask"
            )
            out_val.passed = False
        if separated is not None and separated.skin.any():
            out_val.errors.append("Strict eyewear layer must not contain a skin mask")
            out_val.passed = False

    if separated is not None and separated.skin.any():
        out_val.errors.extend(validate_skin_mask(extracted, skin_mask_image(separated.skin)))
        out_val.passed = not out_val.errors

    # 6. Always render contact sheet when requested (including on --dry-run or validation failure)
    if contact_sheet_path is not None:
        contact = render_contact_sheet(
            base_sheet=base_img,
            registered_sheet=reg_res.sheet,
            extracted_sheet=extracted,
            recomposited_sheet=recomposited,
            registration=reg_res,
            full_validation=full_val,
            output_validation=out_val,
            item_id=item_id,
            presentation=presentation,
            slot=slot,
            raw_size=slice_res.raw_size,
            scale_mode=slice_res.scale_mode_used,
        )
        contact_sheet_path.parent.mkdir(parents=True, exist_ok=True)
        contact.save(contact_sheet_path, format="PNG", optimize=True)

    resolved_hint = (palette_hint or _sample_palette_hint(extracted)).upper()

    # 7. Write output asset & optionally update catalog (only when valid and not --dry-run)
    if not dry_run and full_val.passed and out_val.passed:
        resolved_output.parent.mkdir(parents=True, exist_ok=True)
        skin_mask_url: Optional[str] = None
        if separated is not None:
            skin_mask = save_separated(separated, resolved_output)
            if skin_mask is not None:
                skin_mask_url = public_asset_url(skin_mask, repo_root)
        else:
            extracted.save(resolved_output, format="PNG", optimize=True)

        hair_front_url: Optional[str] = None
        if hair_front_output is not None and slot in ("hair-sheet", "hair"):
            hf_matte = extract_region_sheet(
                reg_res.sheet,
                presentation,
                "hair_front",
                regions=reg_data,
            )
            hair_front_output.parent.mkdir(parents=True, exist_ok=True)
            hf_matte.save(hair_front_output, format="PNG", optimize=True)
            hair_front_url = public_asset_url(hair_front_output, repo_root)

        if update_catalog:
            catalog = load_catalog(catalog_path)
            updated = upsert_item(
                catalog,
                item_id=item_id,
                slot=slot,
                presentation=presentation,
                sheet_url=public_asset_url(resolved_output, repo_root),
                label=label,
                group=group,
                palette_hint=resolved_hint,
                hair_front_sheet_url=hair_front_url,
                skin_mask_sheet_url=skin_mask_url,
            )
            save_catalog(updated, catalog_path)

    return PipelineResult(
        slice_result=slice_res,
        registration=reg_res,
        extracted=extracted,
        recomposited=recomposited,
        full_validation=full_val,
        output_validation=out_val,
        output_path=resolved_output,
        contact_sheet_path=contact_sheet_path,
        palette_hint=resolved_hint,
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("--input", required=True, type=Path, help="Raw Gemini 4x3 image path")
    parser.add_argument(
        "--presentation",
        required=True,
        choices=VALID_PRESENTATIONS,
        help="Character presentation (male or female)",
    )
    parser.add_argument(
        "--slot",
        required=True,
        choices=CLI_SLOTS,
        help="Slot to extract (top, bottom, accessory, shoes, hair, hair-sheet, hair_front)",
    )
    parser.add_argument("--item-id", required=True, help="Catalog item identifier (e.g. short_curly)")
    parser.add_argument("--label", default=None, help="Human-readable label for catalog")
    parser.add_argument(
        "--group",
        choices=VALID_GROUPS,
        default="classic",
        help="Style group for catalog (default: classic)",
    )
    parser.add_argument(
        "--palette-hint",
        default=None,
        help="Hex swatch color #RRGGBB (auto-sampled if omitted)",
    )
    parser.add_argument(
        "--update-catalog",
        action="store_true",
        help="Update src/data/wardrobeCatalog.json with this item",
    )
    parser.add_argument(
        "--contact-sheet",
        type=Path,
        default=None,
        help="Output path for 4-panel visual QA contact sheet PNG",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Override output 288x576 RGBA PNG path",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Run pipeline and optional contact sheet without writing output PNG or catalog",
    )
    parser.add_argument("--base-sheet", type=Path, default=None, help="Override base sheet PNG")
    parser.add_argument(
        "--regions",
        type=Path,
        default=DEFAULT_REGIONS_PATH,
        help="Path to regions.json (default: tools/art-pipeline/wardrobe/regions.json)",
    )
    parser.add_argument(
        "--catalog-path",
        type=Path,
        default=DEFAULT_CATALOG_PATH,
        help="Override catalog JSON path",
    )
    parser.add_argument(
        "--scale-mode",
        choices=("auto", "grid", "fit"),
        default="auto",
        help="Downscale mode (default: auto)",
    )
    parser.add_argument("--max-shift", type=int, default=4, help="Registration search radius (px)")
    parser.add_argument("--foot-tolerance", type=int, default=1, help="Allowed ±px from row 137")
    parser.add_argument(
        "--over-waist",
        type=int,
        default=0,
        help="Extend bottom region upward above waist by N pixels",
    )
    parser.add_argument(
        "--extend-below",
        type=int,
        default=0,
        help="Extend top region downward below waist by N pixels (long coats/dresses)",
    )
    parser.add_argument(
        "--back-extend-below",
        type=int,
        default=None,
        help="Override --extend-below for the back rows (aprons whose back ends at the waist)",
    )
    parser.add_argument(
        "--roi",
        choices=ACCESSORY_ROIS,
        default="full",
        help=(
            "Accessory slot only: limit diff extraction to the eye band (glasses), the head zone (hats, "
            "headbands), the neck and chest zone (scarves, cameras), the shoulder zone (back-slung items), "
            "the jewelry zone (ears, neck and upper chest), the torso zone (bags, held items), or the full cell (default)"
        ),
    )
    parser.add_argument(
        "--extraction",
        choices=ACCESSORY_EXTRACTIONS,
        default="diff",
        help=(
            "Accessory slot only: diff against the base (default), hat extracted by its "
            "--palette-hint color on the crown, headset cleaned to its neutral ear cups and band, "
            "scarf extracted by color, direction-aware camera or ukulele extraction, held for hand-held "
            "and hip accessories, headwear for visors and headbands, eyewear for glasses (unexplained-core "
            "extraction with thin temple preservation and eye-band face validation), or jewelry for thin "
            "chains, pendants and ear studs (dual-threshold hysteresis with donor-explained fragment rejection)"
        ),
    )
    parser.add_argument(
        "--strict-eyewear",
        action="store_true",
        help=(
            "Opt-in for --slot accessory --extraction eyewear --roi eyes: keep only the "
            "frame/lens mask defined by --palette-hint, and reject any pixel outside that "
            "mask or any skin- or eye-coloured pixel"
        ),
    )
    parser.add_argument(
        "--clean-top",
        action="store_true",
        help=(
            "Opt-in cleanup for --slot top: exclude donor lower-garment and skin bleed during "
            "hem extension and sliver cleanup, and prevent/fill back-view hair-occlusion cracks"
        ),
    )
    parser.add_argument(
        "--min-island-pixels",
        type=int,
        default=0,
        help=(
            "Opt-in per-cell cleanup after extraction and donor separation: drop detached "
            "8-connected opaque islands smaller than N pixels (default: 0, disabled)"
        ),
    )
    parser.add_argument(
        "--counterpart-dir",
        type=Path,
        default=None,
        help=(
            "Directory with the same item extracted with --no-separate for the other "
            "presentation. A female top needs it to rebuild fabric hidden by the donor's hair"
        ),
    )
    parser.add_argument(
        "--no-separate",
        action="store_true",
        help="Keep the donor's skin, hair and clothes in the patch (input for separate.py)",
    )
    parser.add_argument(
        "--hair-front-output",
        type=Path,
        default=None,
        help="Optional output PNG for extracted hair_front matte when processing hair-sheet",
    )
    return parser


def main(argv: List[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    result = run_pipeline(
        input_path=args.input,
        presentation=args.presentation,
        slot=args.slot,
        item_id=args.item_id,
        label=args.label,
        group=args.group,
        palette_hint=args.palette_hint,
        update_catalog=args.update_catalog,
        contact_sheet_path=args.contact_sheet,
        output_path=args.output,
        dry_run=args.dry_run,
        base_sheet_path=args.base_sheet,
        regions_path=args.regions,
        catalog_path=args.catalog_path,
        scale_mode=args.scale_mode,
        max_shift=args.max_shift,
        foot_tolerance=args.foot_tolerance,
        over_waist=args.over_waist,
        extend_below=args.extend_below,
        back_extend_below=args.back_extend_below,
        hair_front_output=args.hair_front_output,
        accessory_roi=args.roi,
        accessory_extraction=args.extraction,
        min_island_pixels=args.min_island_pixels,
        clean_top=args.clean_top,
        strict_eyewear=args.strict_eyewear,
        counterpart_dir=args.counterpart_dir,
        separate_donor=not args.no_separate,
    )

    summary = result.registration.summary()
    print(
        f"Processed {args.input.name} -> presentation={args.presentation}, "
        f"slot={args.slot}, item_id={args.item_id}"
    )
    print(
        f"  Slice: raw={result.slice_result.raw_size[0]}x{result.slice_result.raw_size[1]}, "
        f"scale_mode={result.slice_result.scale_mode_used}"
    )
    print(
        f"  Register: max_dx=±{summary['maxAbsDx']}, max_dy=±{summary['maxAbsDy']}, "
        f"mean_iou={summary['meanIou']:.4f}, lower_body_iou={summary['meanLowerBodyIou']:.4f}, "
        f"foot_rows={summary['footBaselineMin']}..{summary['footBaselineMax']}, "
        f"max_|head_dx|={summary['maxAbsHeadDeltaX']}px"
    )
    for c in result.registration.cells:
        print(
            f"    cell ({c.row},{c.col}): dx={c.dx:+d} dy={c.dy:+d} "
            f"score={c.score:.4f} iou={c.iou:.4f} low_iou={c.lower_body_iou:.4f} "
            f"foot_y={c.foot_baseline_y} head_dx={c.head_delta_x:+.2f}"
        )

    status = "PASS" if result.passed else "FAIL"
    print(f"  Validation: [{status}]")
    for err in result.full_validation.errors + result.output_validation.errors:
        print(f"    ERROR: {err}")
    for warn in result.full_validation.warnings + result.output_validation.warnings:
        print(f"    WARN: {warn}")

    if result.contact_sheet_path is not None:
        print(f"  Contact sheet: {result.contact_sheet_path}")

    if args.dry_run:
        print(f"  [DRY-RUN] Skipped writing output ({result.output_path})")
        if args.update_catalog:
            print(f"  [DRY-RUN] Skipped updating catalog ({args.catalog_path})")
    elif result.passed:
        print(f"  Output: {result.output_path}")
        if args.update_catalog:
            print(f"  Catalog updated: {args.catalog_path} (paletteHint={result.palette_hint})")
    else:
        print(f"  Skipped writing output due to validation failure: {result.output_path}")

    return 0 if result.passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
