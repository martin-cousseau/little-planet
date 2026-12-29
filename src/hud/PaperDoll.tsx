'use client';

import { useLayoutEffect, useRef } from 'react';
import type { OutfitConfig } from '@/lib/realtime/interpolation';
import { WARDROBE_CATALOG, type WardrobeSwatchItem } from '@/store/worldStore';
import {
  ACCESSORIES,
  BODY,
  BOTTOMS,
  DOLL_HEIGHT,
  DOLL_WIDTH,
  HAIR,
  SHADOW,
  SHOES,
  SHOE_STYLES,
  TOPS,
  type Art,
} from './paperDollArt';

type Color = readonly [red: number, green: number, blue: number, alpha?: number];

const OUTLINE: Color = [43, 29, 32];
const LIGHT: Color = [255, 243, 220];
/** Skin turns red in the shade, where cloth and hair turn plum. */
const SKIN_SHADE: Color = [107, 47, 42];

const FIXED: Readonly<Record<string, Color>> = {
  k: OUTLINE,
  s: [43, 29, 32, 41],
  e: [42, 33, 52],
  w: [255, 255, 255],
  v: [226, 214, 200],
  p: [120, 82, 50],
  q: [166, 111, 64],
  r: [200, 143, 85],
  n: [110, 95, 85],
  y: [205, 186, 168],
  z: [242, 233, 222],
  L: [92, 70, 60],
  _: [0, 0, 0, 0],
};

/** Shades 0 to 6: how far each one goes from the color toward the dark (-) or the light (+). */
const SHADES = [-0.8, -0.56, -0.36, -0.17, 0, 0.14, 0.28];

/** Hair falls over these. Any other accessory goes on top of it. */
const UNDER_HAIR = ['round-glasses', 'scarf'];

/** CSS pixels per drawn pixel, at most. A short phone needs the room for the pickers. */
const SCALE = 2.5;
const SCALE_ON_SHORT_SCREEN = 2;
const SHORT_SCREEN_PX = 720;

export function findSwatch(items: WardrobeSwatchItem[], id: string): WardrobeSwatchItem {
  const match = items.find((item) => item.id === id);
  if (match) return match;
  return items[0] ?? { id, label: id, hex: '#888888' };
}

/** The seven shades of a color. */
function dye(hex: string, dark: Color = OUTLINE): Color[] {
  const color = parseInt(hex.slice(1), 16);
  return SHADES.map((shade) => {
    const end = shade < 0 ? dark : LIGHT;
    const mix = (from: number, to: number) => from + (to - from) * Math.abs(shade);
    return [mix(color >> 16, end[0]), mix((color >> 8) & 255, end[1]), mix(color & 255, end[2])];
  });
}

/** Dresses the doll, back to front. Returns RGBA pixels, `DOLL_WIDTH` to a row. */
export function drawDoll(outfit: OutfitConfig) {
  const skin = dye(findSwatch(WARDROBE_CATALOG.skinTones, outfit.skinTone).hex, SKIN_SHADE);
  const hair = dye(findSwatch(WARDROBE_CATALOG.hairColors, outfit.hairColor).hex);
  const hairStyle = findSwatch(WARDROBE_CATALOG.hairStyles, outfit.hairStyle);
  const top = findSwatch(WARDROBE_CATALOG.tops, outfit.top);
  const bottom = findSwatch(WARDROBE_CATALOG.bottoms, outfit.bottom);
  const accessory = findSwatch(WARDROBE_CATALOG.accessories, outfit.accessory);

  const pixels = new Uint8ClampedArray(DOLL_WIDTH * DOLL_HEIGHT * 4);

  function paint(art: Art | undefined, own: Color[] = [], second: Color[] = own) {
    const rows = art?.rows.trim().split('\n') ?? [];
    rows.forEach((row, y) => {
      for (let x = 0; x < row.length; x += 1) {
        const pixel = row.charAt(x);
        if (!art || pixel === '.') continue;
        const [red, green, blue, alpha = 255] =
          own['0123456'.indexOf(pixel)] ??
          second['  CDEF'.indexOf(pixel)] ??
          skin['  ghij'.indexOf(pixel)] ??
          (pixel === 'B' ? hair[1] : FIXED[pixel]) ??
          OUTLINE;
        pixels.set([red, green, blue, alpha], ((art.y + y) * DOLL_WIDTH + art.x + x) * 4);
      }
    });
  }

  function paintAccessory() {
    paint(
      ACCESSORIES[accessory.id],
      dye(accessory.hex),
      dye(accessory.accentHex ?? accessory.hex),
    );
  }

  const isUnderHair = UNDER_HAIR.includes(accessory.id);
  paint(SHADOW);
  paint(BOTTOMS[bottom.id], dye(bottom.hex));
  const shoeStyle = outfit.shoes ? SHOE_STYLES[outfit.shoes] : undefined;
  if (shoeStyle) {
    const shoeItem = WARDROBE_CATALOG.shoes.find((item) => item.id === outfit.shoes);
    paint(shoeStyle, dye(shoeItem?.hex ?? '#7B4B36'), dye(shoeItem?.accentHex ?? '#EDE3D2'));
  } else {
    paint(SHOES);
  }
  paint(BODY, skin);
  paint(TOPS[top.id], dye(top.hex));
  if (isUnderHair) paintAccessory();
  paint(HAIR[hairStyle.id], hair);
  if (!isUnderHair) paintAccessory();
  return pixels;
}

/** The avatar as it will look in the current outfit, in the same pixel art as the world. */
export function PaperDoll({ outfit }: { outfit: OutfitConfig }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    context.putImageData(new ImageData(drawDoll(outfit), DOLL_WIDTH), 0, 0);

    // Whole device pixels per drawn pixel, or some would come out wider than others.
    const density = window.devicePixelRatio || 1;
    const limit = window.innerHeight < SHORT_SCREEN_PX ? SCALE_ON_SHORT_SCREEN : SCALE;
    const scale = Math.max(1, Math.floor(limit * density)) / density;
    canvas.style.width = `${DOLL_WIDTH * scale}px`;
    canvas.style.height = `${DOLL_HEIGHT * scale}px`;
  }, [outfit]);

  return (
    <canvas
      ref={canvasRef}
      width={DOLL_WIDTH}
      height={DOLL_HEIGHT}
      role="img"
      aria-label="Live avatar outfit preview"
      className="select-none [image-rendering:pixelated]"
      style={{ width: DOLL_WIDTH * SCALE, height: DOLL_HEIGHT * SCALE }}
    />
  );
}
