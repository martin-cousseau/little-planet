"""Computes exact Cayden nb3-pixel-scene-craft pixel passes from _raw_data_pass.png:
  - 02_hard_mask.png
  - 05_depth16.png
  - 05_walk_nav.png
  - 06_water_map.png
  - 07_passes_contact_sheet.png
"""
import json
import os
import numpy as np
from PIL import Image, ImageDraw

DIR = os.path.dirname(os.path.abspath(__file__))
KZ = 27.712812921  # exact 32.0 * cos(30 deg)


def edt_1d_sq(f):
    """Exact 1D squared Euclidean distance transform (Felzenszwalb & Huttenlocher) vectorized along axis 0."""
    # f shape: (N, M) float64
    N, M = f.shape
    out = np.empty_like(f)
    # Vectorized per column is fast enough for 1280x720 (~0.15s) or use exact parabola envelope
    idx = np.arange(N, dtype=np.int32)
    for col in range(M):
        fc = f[:, col]
        v = np.empty(N, dtype=np.int32)
        z = np.empty(N + 1, dtype=np.float64)
        k = 0
        v[0] = 0
        z[0] = -1e18
        z[1] = 1e18
        for q in range(1, N):
            fq = fc[q]
            if fq >= 1e15:
                continue
            while True:
                vk = v[k]
                s = ((fq + q * q) - (fc[vk] + vk * vk)) / (2.0 * (q - vk))
                if s <= z[k]:
                    k -= 1
                    if k < 0:
                        k = 0
                        break
                else:
                    break
            k += 1
            v[k] = q
            z[k] = s
            z[k + 1] = 1e18
        k = 0
        for q in range(N):
            while z[k + 1] < q:
                k += 1
            d = q - v[k]
            out[q, col] = d * d + fc[v[k]]
    return out


def exact_edt(mask_bool):
    """Exact 2D Euclidean distance to the nearest False pixel (0 where False)."""
    INF = 1e16
    f = np.where(mask_bool, INF, 0.0).astype(np.float64)
    d1 = edt_1d_sq(f)
    d2 = edt_1d_sq(d1.T).T
    return np.sqrt(np.maximum(d2, 0.0))


def main():
    raw = np.asarray(Image.open(os.path.join(DIR, '_raw_data_pass.png')).convert('RGBA'))
    H, W, _ = raw.shape
    R = raw[:, :, 0].astype(np.int32)
    G = raw[:, :, 1].astype(np.int32)
    tag = raw[:, :, 2].astype(np.int32)
    A = raw[:, :, 3].astype(np.int32)

    hit = (tag > 0)
    # Decode world Y from 16-bit RG in [-1.0m, +7.0m]
    q = (R << 8) | G
    Y = (q / 65535.0) * 8.0 - 1.0
    is_flat = (A > 200)

    # Walkable tags: 10=ground wood, 20=mezz wood, 30=stairs, 40=tile, 50=stone, 60=rug
    walk_tags = (tag == 10) | (tag == 20) | (tag == 30) | (tag == 40) | (tag == 50) | (tag == 60)
    floor = hit & walk_tags & is_flat
    water = hit & (tag == 200)
    leafy = hit & (tag == 120)
    overhead = hit & (tag == 110)

    # Surface kind mapping matching Cayden maps_from_passes.py:
    # 40=wood, 120=stairs, 200=stone/tile, 0=blocked
    surf = np.zeros((H, W), dtype=np.uint8)
    surf[(tag == 10) | (tag == 20) | (tag == 60)] = 40
    surf[tag == 30] = 120
    surf[(tag == 40) | (tag == 50)] = 200

    # Floor levels in meters
    levels = [-0.15, 0.0, 0.28, 2.0]
    ground = np.full((H, W), levels[0], dtype=np.float64)
    for lv in levels:
        ground = np.where(Y >= lv - 0.06, lv, ground)

    up = hit & ~water & ~floor & ((Y - ground) > 0.10)
    rows_grid = np.mgrid[0:H, 0:W][0].astype(np.float64) + 0.5
    foot_row = rows_grid + KZ * (Y - ground)
    D = np.where(up, np.clip(np.floor(foot_row), 1, 65535), 0).astype(np.int32)

    # 02_hard_mask.png: white = hard architecture & props, black = floor, foliage, water, bg
    hard_mask = np.where(up & ~leafy, 255, 0).astype(np.uint8)
    Image.fromarray(hard_mask, mode='L').save(os.path.join(DIR, '02_hard_mask.png'), optimize=True)

    # 05_depth16.png: R = D >> 8, G = 128 if overhead/leafy-overhead else 0, B = D & 255, A = 255 if D > 0
    over_flag = overhead | (up & leafy & ((Y - ground) > 1.6))
    dep = np.stack([
        (D >> 8).astype(np.uint8),
        np.where(over_flag, 128, 0).astype(np.uint8),
        (D & 255).astype(np.uint8),
        np.where(D > 0, 255, 0).astype(np.uint8),
    ], axis=-1)
    Image.fromarray(dep, mode='RGBA').save(os.path.join(DIR, '05_depth16.png'), optimize=True)

    # 05_walk_nav.png: R = 128 + 2*sdf, G = (Y - min_floor)*KZ*4, B = surf
    d_in = exact_edt(floor)
    d_out = exact_edt(~floor)
    sdf = np.where(floor, d_in, -d_out)
    min_y = float(Y[floor].min()) if np.any(floor) else 0.0
    nav = np.stack([
        np.clip(np.round(128.0 + 2.0 * sdf), 0, 255).astype(np.uint8),
        np.where(floor, np.clip(np.round((Y - min_y) * KZ * 4.0), 0, 255), 0).astype(np.uint8),
        np.where(floor, surf, 0).astype(np.uint8),
    ], axis=-1)
    Image.fromarray(nav, mode='RGB').save(os.path.join(DIR, '05_walk_nav.png'), optimize=True)

    # 06_water_map.png: R = 255 where water
    water_img = np.zeros((H, W, 3), dtype=np.uint8)
    water_img[water, 0] = 255
    Image.fromarray(water_img, mode='RGB').save(os.path.join(DIR, '06_water_map.png'), optimize=True)

    # Create a readable composite visualization for panel 5 of the contact sheet (Depth16 + WalkNav + Overhead)
    vis = np.zeros((H, W, 3), dtype=np.uint8)
    vis[:, :] = [20, 18, 26]
    # Depth silhouette in cool violet-slate
    d_norm = np.clip(D / float(H), 0, 1)
    vis[up, 0] = (95 + 70 * d_norm[up]).astype(np.uint8)
    vis[up, 1] = (80 + 60 * d_norm[up]).astype(np.uint8)
    vis[up, 2] = (125 + 85 * d_norm[up]).astype(np.uint8)
    # Walkable floor in mint/cyan graded by elevation
    elev_norm = np.clip((Y - min_y) / 2.2, 0, 1)
    vis[floor, 0] = (55 + 80 * elev_norm[floor]).astype(np.uint8)
    vis[floor, 1] = (205 + 45 * elev_norm[floor]).astype(np.uint8)
    vis[floor, 2] = (145 + 95 * elev_norm[floor]).astype(np.uint8)
    # Stairs in bright gold-cyan
    st = floor & (tag == 30)
    vis[st] = [90, 235, 255]
    # Overhead beams/rails in vivid cyan
    vis[over_flag] = [70, 215, 235]
    vis_img = Image.fromarray(vis, mode='RGB')

    # Build 6-panel contact sheet (07_passes_contact_sheet.png) matching Cayden's samples/greybox_passes.png!
    tw, th = 640, 360
    pad = 12
    header = 26
    sheet = Image.new('RGB', (tw * 3 + pad * 4, (th + header) * 2 + pad * 3), (18, 16, 22))
    draw = ImageDraw.Draw(sheet)

    # Checkerboard backdrop for transparent RGBA top overlay
    chk = Image.new('RGB', (W, H), (34, 32, 40))
    arr_chk = np.asarray(chk).copy()
    yy, xx = np.mgrid[0:H, 0:W]
    odd = ((xx // 16) + (yy // 16)) % 2 == 1
    arr_chk[odd] = [48, 45, 56]
    top_bg = Image.fromarray(arr_chk, mode='RGB')
    top_rgba = Image.open(os.path.join(DIR, '04_top_overlay_rails.png')).convert('RGBA')
    top_bg.paste(top_rgba, (0, 0), top_rgba)

    panels = [
        ('1. TRUE CLEAN PLATE (01_clean_plate — 0 Props)', Image.open(os.path.join(DIR, '01_clean_plate.png')).convert('RGB'), (232, 185, 118)),
        ('2. FULL STORYBOOK GREYBOX (02_full_greybox — 5 Zones)', Image.open(os.path.join(DIR, '02_full_greybox.png')).convert('RGB'), (118, 214, 198)),
        ('3. EXACT FLAT RGB PROP IDs (03_prop_id — 0 AA)', Image.open(os.path.join(DIR, '03_prop_id.png')).convert('RGB'), (232, 136, 196)),
        ('4. FOREGROUND TOP-OVERLAY RGBA (04_top_overlay_rails)', top_bg, (132, 180, 238)),
        ('5. DEPTH16 + OVERHEAD (Cyan) + WALK NAV (Mint)', vis_img, (116, 232, 206)),
        ('6. 1:1 57px CHARACTER SCALE CHECK (Door / Bar / Mezz)', Image.open(os.path.join(DIR, '06_scale_check.png')).convert('RGB'), (235, 178, 110)),
    ]

    for idx, (label, img, border_col) in enumerate(panels):
        col_i = idx % 3
        row_i = idx // 3
        x0 = pad + col_i * (tw + pad)
        y0 = pad + row_i * (th + header + pad)
        draw.rectangle([x0 - 1, y0 - 1, x0 + tw + 1, y0 + header + th + 1], outline=border_col, width=2)
        draw.rectangle([x0, y0, x0 + tw, y0 + header], fill=(28, 25, 34))
        draw.text((x0 + 8, y0 + 7), label, fill=border_col)
        resized = img.resize((tw, th), Image.Resampling.NEAREST)
        sheet.paste(resized, (x0, y0 + header))

    sheet.save(os.path.join(DIR, '07_passes_contact_sheet.png'), optimize=True)

    # Clean up intermediate raw pass
    os.remove(os.path.join(DIR, '_raw_data_pass.png'))

    print(f'02_hard_mask.png: hard_px={int((hard_mask > 0).sum())}')
    print(f'05_depth16.png: depth_px={int((D > 0).sum())}, overhead_px={int(over_flag.sum())}')
    print(f'05_walk_nav.png: floor_px={int(floor.sum())}, stairs_px={int(st.sum())}')
    print(f'06_water_map.png: water_px={int(water.sum())}')
    print('07_passes_contact_sheet.png: saved 1968x808')


if __name__ == '__main__':
    main()
