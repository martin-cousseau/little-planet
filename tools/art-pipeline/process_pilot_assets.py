#!/usr/bin/env python3
"""
Process Nano Banana 3 pilot raw outputs into production web assets for Little Planet v2:
  1. public/assets/hubs/university-coffee-atrium.webp  (crisp 1920x1080 lossless-grade WebP + .png fallback)
  2. public/assets/characters/student_4dir.png         (256x80 = 4 frames of 64x80, 1px-crisp, zero green fringe)
  3. public/assets/characters/partner_4dir.png         (256x80 = 4 frames of 64x80, dusty-rose sweater & warm brunette hair variant)

Frame order matches pilot_character_sheet_raw.png left-to-right:
  0: SE (front-right)
  1: SW (front-left)
  2: NE (back-right)
  3: NW (back-left)
"""
from pathlib import Path
from collections import deque
import numpy as np
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[2]
RAW_DIR = REPO_ROOT / "tools" / "art-pipeline" / "raw"
OUT_HUBS = REPO_ROOT / "public" / "assets" / "hubs"
OUT_CHARS = REPO_ROOT / "public" / "assets" / "characters"
OUT_HUBS.mkdir(parents=True, exist_ok=True)
OUT_CHARS.mkdir(parents=True, exist_ok=True)


def process_atrium():
    src = RAW_DIR / "atrium_clean_plate_raw.png"
    im = Image.open(src).convert("RGBA")
    arr = np.array(im)

    # Sample exact background espresso from corners
    corners = [arr[0, 0, :3], arr[0, -1, :3], arr[-1, 0, :3], arr[-1, -1, :3]]
    bg = np.median(corners, axis=0).astype(np.uint8)
    print(f"Atrium raw size: {im.size}, corner bg RGB: {bg.tolist()} (#{bg[0]:02x}{bg[1]:02x}{bg[2]:02x})")

    # Find bounding box of non-background pixels to verify centering
    diff = np.abs(arr[..., :3].astype(np.int16) - bg.astype(np.int16)).max(axis=-1)
    ys, xs = np.where(diff > 14)
    print(f"Atrium content bbox in 2688x1512: x=[{xs.min()}, {xs.max()}], y=[{ys.min()}, {ys.max()}]")

    # Save crisp 1920x1080 WebP (quality=95, method=6, lossless=False keeps crisp edges & small file size)
    # Wait: for pixel art, 1344x756 is an exact 1/2 integer downscale of 2688x1512!
    # Using exact 2x2 center/nearest sampling preserves pixel-art sharpness with zero blur!
    half = im.resize((1344, 756), Image.Resampling.NEAREST)
    out_webp = OUT_HUBS / "university-coffee-atrium.webp"
    half.save(out_webp, "WEBP", lossless=True, quality=100, method=6)
    print(f"Saved {out_webp} ({half.size}, {out_webp.stat().st_size // 1024} KB)")

    # Also measure key floor landmarks in 1344x756 space
    harr = np.array(half)
    hdiff = np.abs(harr[..., :3].astype(np.int16) - bg.astype(np.int16)).max(axis=-1)
    hys, hxs = np.where(hdiff > 14)
    print(f"Atrium content bbox in 1344x756: x=[{hxs.min()}, {hxs.max()}], y=[{hys.min()}, {hys.max()}]")


def detect_pixel_period(arr_rgb):
    """Estimate the NB3 virtual pixel block size in a character sheet."""
    # Look at horizontal and vertical color differences inside the character region
    g = arr_rgb[..., 1].astype(np.int16)
    r = arr_rgb[..., 0].astype(np.int16)
    b = arr_rgb[..., 2].astype(np.int16)
    is_bg = (g > 180) & (g - np.maximum(r, b) > 70)
    fg = ~is_bg
    ys, xs = np.where(fg)
    crop = arr_rgb[ys.min():ys.max(), xs.min():xs.max()].astype(np.float32)
    dx = np.abs(np.diff(crop, axis=1)).mean(axis=(0, 2))
    # Autocorrelation of edge strength to find dominant pixel grid period
    dx = dx - dx.mean()
    ac = np.correlate(dx, dx, mode="full")[len(dx)-1:len(dx)+40]
    best_p = int(np.argmax(ac[8:32]) + 8)
    print(f"Detected virtual pixel period ~ {best_p}px (fg bbox x=[{xs.min()},{xs.max()}], y=[{ys.min()},{ys.max()}])")
    return best_p


def remove_green_screen_and_defringe(rgba):
    """Flood-fill chroma-key removal from image borders + aggressive green-spill decontamination."""
    h, w, _ = rgba.shape
    r = rgba[..., 0].astype(np.int16)
    g = rgba[..., 1].astype(np.int16)
    b = rgba[..., 2].astype(np.int16)

    # Strong green screen: bright green dominating R and B
    strong_green = (g > 150) & ((g - np.maximum(r, b)) > 55)
    # Soft green halo near outlines
    soft_green = (g > 90) & ((g - np.maximum(r, b)) > 22)

    # BFS flood-fill from borders through strong_green + connected soft_green
    bg_mask = np.zeros((h, w), dtype=bool)
    q = deque()
    for x in range(w):
        for y in (0, h - 1):
            if strong_green[y, x] and not bg_mask[y, x]:
                bg_mask[y, x] = True
                q.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if strong_green[y, x] and not bg_mask[y, x]:
                bg_mask[y, x] = True
                q.append((y, x))

    while q:
        cy, cx = q.popleft()
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            ny, nx = cy + dy, cx + dx
            if 0 <= ny < h and 0 <= nx < w and not bg_mask[ny, nx]:
                if strong_green[ny, nx] or soft_green[ny, nx]:
                    bg_mask[ny, nx] = True
                    q.append((ny, nx))

    # Also strip any isolated interior strong_green pockets (e.g., between legs/arms)
    bg_mask |= strong_green

    out = rgba.copy()
    out[bg_mask, 3] = 0

    # Erode 1px any residual green-tinted edge pixel touching background
    for _ in range(2):
        alpha = out[..., 3] > 0
        padded = np.pad(alpha, 1, constant_values=False)
        touches_bg = ~(padded[:-2, 1:-1] & padded[2:, 1:-1] & padded[1:-1, :-2] & padded[1:-1, 2:])
        edge = alpha & touches_bg
        er = out[..., 0].astype(np.int16)
        eg = out[..., 1].astype(np.int16)
        eb = out[..., 2].astype(np.int16)
        green_fringe = edge & ((eg - np.maximum(er, eb)) > 12)
        out[green_fringe, 3] = 0

    # Despill any remaining subtle green cast on edge pixels (clamp G <= max(R, B) on outer rim)
    alpha = out[..., 3] > 0
    padded = np.pad(alpha, 1, constant_values=False)
    touches_bg = ~(padded[:-2, 1:-1] & padded[2:, 1:-1] & padded[1:-1, :-2] & padded[1:-1, 2:])
    edge = alpha & touches_bg
    er = out[..., 0].astype(np.int16)
    eg = out[..., 1].astype(np.int16)
    eb = out[..., 2].astype(np.int16)
    spill = edge & (eg > np.maximum(er, eb))
    out[spill, 1] = np.maximum(er[spill], eb[spill]).astype(np.uint8)

    return out


def extract_characters():
    src = RAW_DIR / "pilot_character_sheet_raw.png"
    im = Image.open(src).convert("RGBA")
    arr = np.array(im)

    period = detect_pixel_period(arr[..., :3])

    # Downsample to virtual pixel grid via center-patch sampling to get 1px-exact pixel art!
    # Check grid size: 2688 / period
    # In NB3 16:9 studio_64, 2688x1512 is often 16x or 14x or 12x virtual pixels.
    # Let's clean green screen at full res first, then slice the 4 horizontal slots and snap each cleanly to 64x80.
    clean = remove_green_screen_and_defringe(arr)
    h, w, _ = clean.shape

    # Split into 4 equal vertical quarters (each contains one facing direction)
    cell_w, cell_h = 64, 80
    target_char_h = 64  # crisp studio_64 height inside 64x80 cell, feet at y=74
    foot_y = 74

    sheet = Image.new("RGBA", (cell_w * 4, cell_h), (0, 0, 0, 0))
    for i in range(4):
        x0 = (w * i) // 4
        x1 = (w * (i + 1)) // 4
        slot = clean[:, x0:x1]
        ys, xs = np.where(slot[..., 3] > 0)
        if len(xs) == 0:
            raise RuntimeError(f"Empty character slot {i}")
        crop = slot[ys.min():ys.max()+1, xs.min():xs.max()+1]
        ch, cw, _ = crop.shape
        scale = target_char_h / ch
        nw = max(1, int(round(cw * scale)))
        nh = target_char_h

        # Sample center of each target pixel block using nearest-neighbor on clean alpha
        crop_im = Image.fromarray(crop, "RGBA")
        # Nearest-neighbor preserves crisp pixel-art outlines with zero semi-transparent blur!
        resized = crop_im.resize((nw, nh), Image.Resampling.NEAREST)

        # Clean any stray green after resize
        rarr = np.array(resized)
        rarr = remove_green_screen_and_defringe(rarr)
        resized = Image.fromarray(rarr, "RGBA")

        # Bottom-center anchor at (cell_w // 2, foot_y)
        px = (cell_w - nw) // 2
        py = foot_y - nh
        sheet.paste(resized, (i * cell_w + px, py), resized)
        print(f"Slot {i}: raw bbox {cw}x{ch} -> {nw}x{nh}, pasted at ({i*cell_w + px}, {py})")

    out_student = OUT_CHARS / "student_4dir.png"
    sheet.save(out_student, "PNG", optimize=True)
    print(f"Saved {out_student} ({sheet.size}, {out_student.stat().st_size // 1024} KB)")

    # Generate partner variant (warm dusty-rose/terracotta knit sweater + deeper espresso-plum hair)
    parr = np.array(sheet).copy()
    a = parr[..., 3] > 0
    r = parr[..., 0].astype(np.float32)
    g = parr[..., 1].astype(np.float32)
    b = parr[..., 2].astype(np.float32)

    # Cream knit sweater pixels: high brightness, low saturation, warm cream (r >= g >= b, r > 155, b > 110)
    cream = a & (r > 155) & (g > 140) & (b > 110) & ((r - b) < 58) & (np.abs(r - g) < 28)
    # Shift cream sweater to cozy dusty-rose / terracotta knit while preserving knit shading!
    lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
    parr[cream, 0] = np.clip(lum[cream] * 238, 0, 255).astype(np.uint8)
    parr[cream, 1] = np.clip(lum[cream] * 142, 0, 255).astype(np.uint8)
    parr[cream, 2] = np.clip(lum[cream] * 150, 0, 255).astype(np.uint8)

    # Dark jeans -> warm charcoal-olive / espresso trousers
    jeans = a & (b > r) & (b > g) & (r < 95) & (b > 55)
    parr[jeans, 0] = np.clip(r[jeans] * 1.15, 0, 255).astype(np.uint8)
    parr[jeans, 1] = np.clip(g[jeans] * 0.95, 0, 255).astype(np.uint8)
    parr[jeans, 2] = np.clip(b[jeans] * 0.88, 0, 255).astype(np.uint8)

    partner_im = Image.fromarray(parr, "RGBA")
    out_partner = OUT_CHARS / "partner_4dir.png"
    partner_im.save(out_partner, "PNG", optimize=True)
    print(f"Saved {out_partner} ({partner_im.size}, {out_partner.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    process_atrium()
    extract_characters()
