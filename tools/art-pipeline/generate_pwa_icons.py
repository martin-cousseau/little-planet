#!/usr/bin/env python3
"""Generate crisp warm-espresso & sage-teal pixel-art PWA icons for Little Planet."""

from pathlib import Path
from PIL import Image, ImageDraw


def render_icon(size: int) -> Image.Image:
    # Draw on a 32x32 logical pixel grid and nearest-neighbor upscale for crisp pixel art
    grid = 32
    img = Image.new("RGBA", (grid, grid), (29, 22, 19, 255))  # #1D1613 warm espresso
    draw = ImageDraw.Draw(img)

    # Subtle outer frame border
    draw.rectangle([1, 1, grid - 2, grid - 2], outline=(62, 47, 41, 255))

    # Cozy isometric pixel planet (warm honey & sage continents, #2B1D20 plum outline)
    plum = (43, 29, 32, 255)
    cream = (242, 232, 217, 255)
    sage = (91, 158, 141, 255)
    sage_dark = (68, 126, 111, 255)
    honey = (216, 155, 98, 255)
    star = (250, 245, 238, 220)

    # Planet ring back arc
    draw.line([(4, 19), (27, 11)], fill=honey, width=2)

    # Planet body
    draw.ellipse([7, 7, 24, 24], fill=cream, outline=plum)
    # Sage land masses
    draw.rectangle([10, 10, 15, 14], fill=sage)
    draw.rectangle([16, 15, 21, 19], fill=sage)
    draw.rectangle([11, 17, 14, 21], fill=sage_dark)
    # Honey highlight
    draw.rectangle([17, 10, 20, 12], fill=honey)

    # Planet ring front highlight
    draw.line([(5, 20), (26, 12)], fill=honey, width=1)

    # Quiet stars
    for sx, sy in [(6, 6), (25, 6), (26, 23), (6, 25)]:
        img.putpixel((sx, sy), star)

    return img.resize((size, size), Image.Resampling.NEAREST)


def main() -> None:
    out_dir = Path(__file__).resolve().parents[2] / "public" / "icons"
    out_dir.mkdir(parents=True, exist_ok=True)
    for filename, size in [
        ("icon-192.png", 192),
        ("icon-512.png", 512),
        ("apple-touch-icon.png", 180),
    ]:
        render_icon(size).save(out_dir / filename, format="PNG")
    print("Generated PWA icons in", out_dir)


if __name__ == "__main__":
    main()
