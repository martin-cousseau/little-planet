/**
 * Luminance-preserving Gemini NB3 sprite-sheet recolorer and crisp NB3 accessory
 * overlay renderer. Operates strictly via Canvas2D `ImageData` RGBA loops (zero
 * `ctx.filter`) so Safari / iOS WebKit renders identically and characters remain
 * 100% opaque.
 */

import {
  getCatalogItem,
  getHairFrontSheetUrl,
  getLayerSheetUrl,
  getSkinMaskSheetUrl,
  getWardrobeCatalog,
  WARDROBE_COMPOSITE_ORDER,
  type CompositeLayer,
  type WardrobeCatalog,
} from '@/data/wardrobeCatalog';
import {
  getWardrobeCellRegion,
  getWardrobeHeadMask,
  getWardrobeSheetRegionMask,
  type WardrobeCellRegion,
  type WardrobeRegionSlot,
} from '@/engine/wardrobeRegionMask';
import {
  createCanvas,
  isValidNb3Sheet,
  loadImage,
  NB3_CELL_HEIGHT,
  NB3_CELL_WIDTH,
  NB3_FEMALE_SHEET_URL,
  NB3_MALE_SHEET_URL,
  NB3_SHEET_COLS,
  NB3_SHEET_ROWS,
  OUTLINE,
  getPixelContext,
  resolveNb3Presentation,
  type ImageLoader,
  type PixelContext,
  type SpriteImage,
} from './paperDoll';
import type { AvatarPresentation, OutfitConfig as EngineOutfit } from './types';

export { WARDROBE_COMPOSITE_ORDER, type CompositeLayer };

export type Nb3Region = 'none' | 'skin' | 'hair' | 'top' | 'bottom';

export const NB3_HAIR_STYLES = [
  'soft-bob',
  'wavy-long',
  'messy-crop',
  'high-bun',
  'curly-puff',
  'side-part',
  'short-curly',
] as const;

export type Nb3HairStyle = (typeof NB3_HAIR_STYLES)[number];

/**
 * Resolves the NB3 4x3 sprite-sheet URL for a presentation + hair style from the
 * wardrobe catalog. Falls back to the presentation's base sheet when the hair style
 * is missing, unknown, or omits a sheet for that presentation.
 */
export function resolveNb3BaseSheetUrl(
  presentation: AvatarPresentation,
  hairStyle?: string | null,
  catalog: WardrobeCatalog = getWardrobeCatalog(),
): string {
  const baseUrl = presentation === 'female' ? NB3_FEMALE_SHEET_URL : NB3_MALE_SHEET_URL;
  if (!hairStyle) return baseUrl;
  return getLayerSheetUrl('hair', hairStyle, presentation, catalog) ?? baseUrl;
}

/** Accepts either a store `OutfitConfig` or an engine `OutfitConfig`. */
export interface Nb3RecolorOutfit {
  presentation?: AvatarPresentation;
  skinTone?: string;
  skin?: string;
  hairStyle?: string;
  hair?: string | null;
  hairColor?: string;
  top?: string;
  bottom?: string;
  pants?: string;
  shoes?: string | null;
  accessory?: string | null;
  hat?: string | null;
  palette?: Record<string, string>;
}

export interface Nb3RecolorPalette {
  presentation: AvatarPresentation;
  skinHex: string;
  hairHex: string;
  topId: string;
  topHex: string;
  bottomId: string;
  bottomHex: string;
  shoesId: string;
  hairStyle: string;
  accessory: string;
  accessoryHex: string;
  accessoryAccentHex: string;
}

export interface Nb3LoadedLayerKey {
  bottom?: string | null;
  bottomSkin?: string | null;
  top?: string | null;
  topSkin?: string | null;
  shoes?: string | null;
  hairFront?: string | null;
  accessory?: string | null;
}

export interface Nb3OutfitLayerUrls {
  presentation: AvatarPresentation;
  hairBase: string;
  bottom: string | null;
  /** Mask of the bare skin in the bottom patch, or `null` when it shows none. */
  bottomSkin: string | null;
  top: string | null;
  /** Mask of the bare skin in the top patch, or `null` when it shows none. */
  topSkin: string | null;
  shoes: string | null;
  hairFront: string | null;
  accessory: string | null;
}

export interface Nb3LayerSheets {
  bottom?: SpriteImage | null;
  bottomSkin?: SpriteImage | null;
  top?: SpriteImage | null;
  topSkin?: SpriteImage | null;
  shoes?: SpriteImage | null;
  hairFront?: SpriteImage | null;
  accessory?: SpriteImage | null;
}

export interface Nb3LayerBuffers {
  hairBase: Uint8ClampedArray;
  bottom?: Uint8ClampedArray | null;
  bottomSkin?: Uint8ClampedArray | null;
  top?: Uint8ClampedArray | null;
  topSkin?: Uint8ClampedArray | null;
  shoes?: Uint8ClampedArray | null;
  hairFront?: Uint8ClampedArray | null;
  accessory?: Uint8ClampedArray | null;
}

export interface Nb3CompositeResult {
  data: Uint8ClampedArray;
  appliedLayers: CompositeLayer[];
  usedProceduralAccessory: boolean;
}

export interface Nb3RecolorOptions {
  /** Skip recoloring the painted top region on `hairBase` when an NB3 top patch replaces it. */
  skipTop?: boolean;
  /** Skip recoloring the painted bottom region on `hairBase` when an NB3 bottom patch replaces it. */
  skipBottom?: boolean;
}

const SKIN_HEX: Readonly<Record<string, string>> = {
  porcelain: '#F6DFCE',
  'warm-ivory': '#EFC9AC',
  'warm-honey': '#D8A377',
  'golden-tan': '#BD8358',
  'rich-caramel': '#945E3E',
  'deep-espresso': '#633B28',
};

const HAIR_HEX: Readonly<Record<string, string>> = {
  espresso: '#38251F',
  chestnut: '#6B422D',
  'honey-blonde': '#C79B59',
  auburn: '#9A4834',
  midnight: '#262936',
  'ash-sage': '#71857D',
};

const TOP_HEX: Readonly<Record<string, string>> = {
  'sage-knit': '#5B9E8D',
  'cream-cardigan': '#EAE0D0',
  'terracotta-hoodie': '#C46D53',
  'espresso-tee': '#44322C',
  'denim-overshirt': '#537391',
  'oat-turtleneck': '#D89B62',
};

const BOTTOM_HEX: Readonly<Record<string, string>> = {
  'charcoal-trousers': '#3B3635',
  'indigo-jeans': '#41597A',
  'camel-chinos': '#B48D63',
  'pleated-skirt': '#6E4C52',
  'olive-joggers': '#5B6B52',
};

const ACCESSORY_COLORS: Readonly<Record<string, { hex: string; accentHex: string }>> = {
  none: { hex: '#D8CEC2', accentHex: '#B8AEA2' },
  'round-glasses': { hex: '#D89B62', accentHex: '#F3E5D0' },
  headset: { hex: '#4A4340', accentHex: '#7A706B' },
  beret: { hex: '#8E4A49', accentHex: '#6B3433' },
  'coffee-cup': { hex: '#EAE0D0', accentHex: '#6F4E37' },
  scarf: { hex: '#5B9E8D', accentHex: '#D89B62' },
};

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

function isHexColor(value: string | undefined): value is string {
  return typeof value === 'string' && HEX_COLOR_RE.test(value);
}

function lookupHex(
  table: Readonly<Record<string, string>>,
  paletteHex: string | undefined,
  id: string | undefined,
  fallback: string,
): string {
  if (isHexColor(paletteHex)) return paletteHex;
  if (id && table[id]) return table[id]!;
  if (isHexColor(id)) return id;
  return fallback;
}

/** Resolves any store or engine outfit object into concrete NB3 recolor hexes, item IDs, and accessories. */
export function resolveNb3RecolorPalette(
  outfit: Nb3RecolorOutfit | EngineOutfit,
  presentationOverride?: AvatarPresentation,
  catalog: WardrobeCatalog = getWardrobeCatalog(),
): Nb3RecolorPalette {
  const src = outfit as Nb3RecolorOutfit;
  const presentation = presentationOverride ?? resolveNb3Presentation(src);
  const palette = src.palette;
  const skinId = src.skinTone ?? src.skin;
  const defaultHairStyle = presentation === 'female' ? 'soft-bob' : 'messy-crop';
  const rawHairStyle = src.hairStyle ?? src.hair;
  const hairStyle = rawHairStyle && rawHairStyle.length > 0 ? rawHairStyle : defaultHairStyle;
  const topId = src.top ?? '';
  const bottomId = src.bottom ?? src.pants ?? '';
  const shoesId = src.shoes ?? '';
  const accessoryId = src.hat === 'beret' ? 'beret' : (src.accessory ?? 'none');
  const accessoryEntry = ACCESSORY_COLORS[accessoryId] ?? ACCESSORY_COLORS.none!;

  const catalogTopHex = getCatalogItem('top', topId, catalog)?.paletteHint;
  const catalogBottomHex = getCatalogItem('bottom', bottomId, catalog)?.paletteHint;
  const catalogAccessoryHex = getCatalogItem('accessory', accessoryId, catalog)?.paletteHint;

  return {
    presentation,
    skinHex: lookupHex(SKIN_HEX, palette?.skin, skinId, '#EFC9AC'),
    hairHex: lookupHex(HAIR_HEX, palette?.hair, src.hairColor, '#38251F'),
    topId,
    topHex: lookupHex(TOP_HEX, palette?.top ?? catalogTopHex, topId, '#EAE0D0'),
    bottomId,
    bottomHex: lookupHex(BOTTOM_HEX, palette?.pants ?? catalogBottomHex, bottomId, '#3B3635'),
    shoesId,
    hairStyle,
    accessory: accessoryId || 'none',
    accessoryHex:
      isHexColor(palette?.hat) && accessoryId === 'beret'
        ? palette.hat
        : isHexColor(palette?.accessory) && accessoryId !== 'none'
          ? palette.accessory
          : isHexColor(catalogAccessoryHex) && accessoryId !== 'none'
            ? catalogAccessoryHex
            : accessoryEntry.hex,
    accessoryAccentHex: accessoryEntry.accentHex,
  };
}

/**
 * Resolves every NB3 layer sheet URL registered in the wardrobe catalog for an outfit.
 * Slots without an NB3 patch for the presentation resolve to `null` and fall back cleanly.
 */
export function resolveNb3OutfitLayerUrls(
  outfit: Nb3RecolorOutfit | EngineOutfit,
  presentationOverride?: AvatarPresentation,
  catalog: WardrobeCatalog = getWardrobeCatalog(),
): Nb3OutfitLayerUrls {
  const palette = resolveNb3RecolorPalette(outfit, presentationOverride, catalog);
  const pres = palette.presentation;
  return {
    presentation: pres,
    hairBase: resolveNb3BaseSheetUrl(pres, palette.hairStyle, catalog),
    bottom: getLayerSheetUrl('bottom', palette.bottomId, pres, catalog),
    bottomSkin: getSkinMaskSheetUrl('bottom', palette.bottomId, pres, catalog),
    top: getLayerSheetUrl('top', palette.topId, pres, catalog),
    topSkin: getSkinMaskSheetUrl('top', palette.topId, pres, catalog),
    shoes: palette.shoesId ? getLayerSheetUrl('shoes', palette.shoesId, pres, catalog) : null,
    hairFront: getHairFrontSheetUrl(palette.hairStyle, pres, catalog),
    accessory:
      palette.accessory !== 'none'
        ? getLayerSheetUrl('accessory', palette.accessory, pres, catalog)
        : null,
  };
}

/**
 * Deterministic cache key for any NB3 outfit combination, keying on full item IDs,
 * palette colors, hair style, presentation, and optionally which layer sheets are loaded.
 */
export function nb3OutfitCacheKey(
  outfit: Nb3RecolorOutfit | EngineOutfit,
  presentationOverride?: AvatarPresentation,
  loadedLayers?: Nb3LoadedLayerKey,
): string {
  const p = resolveNb3RecolorPalette(outfit, presentationOverride);
  const parts = [
    p.presentation,
    p.hairStyle,
    p.skinHex.toLowerCase(),
    p.hairHex.toLowerCase(),
    `${p.topId}:${p.topHex.toLowerCase()}`,
    `${p.bottomId}:${p.bottomHex.toLowerCase()}`,
    p.shoesId,
    `${p.accessory}:${p.accessoryHex.toLowerCase()}`,
  ];
  if (loadedLayers) {
    const tags: string[] = [];
    if (loadedLayers.bottom) tags.push(`bottom=${loadedLayers.bottom}`);
    if (loadedLayers.bottomSkin) tags.push(`bottomSkin=${loadedLayers.bottomSkin}`);
    if (loadedLayers.top) tags.push(`top=${loadedLayers.top}`);
    if (loadedLayers.topSkin) tags.push(`topSkin=${loadedLayers.topSkin}`);
    if (loadedLayers.shoes) tags.push(`shoes=${loadedLayers.shoes}`);
    if (loadedLayers.hairFront) tags.push(`hairFront=${loadedLayers.hairFront}`);
    if (loadedLayers.accessory) tags.push(`accessory=${loadedLayers.accessory}`);
    if (tags.length > 0) parts.push(`layers[${tags.join(',')}]`);
  }
  return parts.join('|');
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function hueIn(h: number, lo: number, hi: number): boolean {
  return lo <= hi ? h >= lo && h <= hi : h >= lo || h <= hi;
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rf = r / 255;
  const gf = g / 255;
  const bf = b / 255;
  const max = Math.max(rf, gf, bf);
  const min = Math.min(rf, gf, bf);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rf) h = ((gf - bf) / d + (gf < bf ? 6 : 0)) * 60;
  else if (max === gf) h = ((bf - rf) / d + 2) * 60;
  else h = ((rf - gf) / d + 4) * 60;
  return [h, s, l];
}

function hueToRgb(p: number, q: number, t: number): number {
  let u = t;
  if (u < 0) u += 1;
  if (u > 1) u -= 1;
  if (u < 1 / 6) return p + (q - p) * 6 * u;
  if (u < 1 / 2) return q;
  if (u < 2 / 3) return p + (q - p) * (2 / 3 - u) * 6;
  return p;
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const ll = clamp(l, 0, 1);
  const ss = clamp(s, 0, 1);
  if (ss === 0) {
    const v = Math.round(ll * 255);
    return [v, v, v];
  }
  const hh = (((h % 360) + 360) % 360) / 360;
  const q = ll < 0.5 ? ll * (1 + ss) : ll + ss - ll * ss;
  const p = 2 * ll - q;
  return [
    Math.round(hueToRgb(p, q, hh + 1 / 3) * 255),
    Math.round(hueToRgb(p, q, hh) * 255),
    Math.round(hueToRgb(p, q, hh - 1 / 3) * 255),
  ];
}

function hexToHsl(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return rgbToHsl((n >> 16) & 255, (n >> 8) & 255, n & 255);
}

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function shadeHex(hex: string, factor: number): string {
  const [r, g, b] = hexToRgb(hex);
  const nr = clamp(Math.round(r * factor), 0, 255);
  const ng = clamp(Math.round(g * factor), 0, 255);
  const nb = clamp(Math.round(b * factor), 0, 255);
  return `rgb(${nr},${ng},${nb})`;
}

function tintHex(hex: string, mix: number): string {
  const [r, g, b] = hexToRgb(hex);
  const nr = clamp(Math.round(r + (255 - r) * mix), 0, 255);
  const ng = clamp(Math.round(g + (250 - g) * mix), 0, 255);
  const nb = clamp(Math.round(b + (240 - b) * mix), 0, 255);
  return `rgb(${nr},${ng},${nb})`;
}

/**
 * Pixel region classifier calibrated directly against
 * `public/assets/characters/male_nb3_4x3.png` and `female_nb3_4x3.png`.
 *
 * Returns `'none'` for dark outlines, eyes, facial lineart, white male tee,
 * white male sneakers, and dark female boots so they remain crisp and untouched.
 */
export function classifyNb3Pixel(
  presentation: AvatarPresentation,
  lx: number,
  ly: number,
  row: number,
  h: number,
  s: number,
  l: number,
): Nb3Region {
  if (presentation === 'male') {
    return classifyMalePixel(lx, ly, row, h, s, l);
  }
  return classifyFemalePixel(lx, ly, row, h, s, l);
}

function classifyMalePixel(
  lx: number,
  ly: number,
  row: number,
  h: number,
  s: number,
  l: number,
): Nb3Region {
  if (l < 0.19) return 'none';

  // Top: steel-blue denim overshirt (cool blue hue cleanly separated from warm skin/hair/pants).
  if (ly >= 46 && ly <= 98 && hueIn(h, 178, 260) && s >= 0.13 && l <= 0.78) {
    return 'top';
  }

  const isFront = row < 2;
  // Front face interior box where facial features (eyes/brows/nose/mouth/chin) live — NEVER hair.
  const inFrontFace =
    isFront &&
    ly >= 33 &&
    ly <= 56 &&
    (row === 0 ? lx >= 40 && lx <= 62 : lx >= 34 && lx <= 56);

  // Face & neck skin.
  if (ly >= 24 && ly <= 58) {
    if (
      hueIn(h, 8, 36) &&
      ((l >= 0.58 && s >= 0.34) || (l >= 0.46 && s >= 0.42))
    ) {
      return 'skin';
    }
    // Lower face / chin / neck warm mid-shadow pixels inside front face stay skin (never hair).
    if (inFrontFace && ly >= 40 && hueIn(h, 8, 32) && l >= 0.36 && s >= 0.28) {
      return 'skin';
    }
    // Dark facial features (eyes, eyebrows, nose line, mouth, jaw contour) stay crisp untouched.
    if (inFrontFace) {
      return 'none';
    }
  }

  // Hands (y = 72..102): distinguished from khaki trousers (H ~ 24..34, S ~ 0.31..0.50).
  if (ly >= 72 && ly <= 102) {
    // Bright peach hand pixels anywhere in waist/arm zone.
    if (
      hueIn(h, 8, 28) &&
      ((l >= 0.64 && s >= 0.50) || (l >= 0.52 && s >= 0.54 && h <= 24))
    ) {
      return 'skin';
    }
    // Outer arms/hands outside hip column: require redder skin hue (<= 23.5°) so back-right
    // trouser hip pixels (H >= 24.5°) are never captured as skin.
    if ((lx <= 34 || lx >= 61) && hueIn(h, 355, 23.5) && l >= 0.35 && s >= 0.24) {
      return 'skin';
    }
  }

  // Hair: warm brown crown, high buns/puffs (y >= 2), and shoulder-length styles
  // (never inside front face or center neck shadow).
  const hairMaxY = isFront ? 66 : 71;
  const inFrontNeck = isFront && ly >= 50 && lx >= 40 && lx <= 56;
  if (ly >= 2 && ly <= hairMaxY && !inFrontFace && !inFrontNeck) {
    if (hueIn(h, 330, 32) && s >= 0.18 && l >= 0.19 && l <= 0.56) {
      // Preserve warm lower-ear edge highlights on short-haired front views.
      const isEarEdge =
        isFront &&
        ly >= 43 &&
        ly <= 49 &&
        l > 0.48 &&
        (row === 0 ? lx >= 35 && lx <= 39 : lx >= 57 && lx <= 61);
      if (!isEarEdge) {
        return 'hair';
      }
    }
  }

  // Bottom: khaki trousers (y = 86..126), excluding white/grey sneakers (S < 0.18) and outer hands.
  if (ly >= 86 && ly <= 126) {
    const isOuterHandColumn = ly <= 101 && (lx <= 33 || lx >= 63);
    if (!isOuterHandColumn) {
      if (hueIn(h, 8, 46) && s >= 0.20 && l >= 0.21 && l <= 0.72) {
        return 'bottom';
      }
      if (ly >= 92 && ly <= 122 && hueIn(h, 345, 42) && s >= 0.24 && l >= 0.20 && l <= 0.32) {
        return 'bottom';
      }
    }
  }

  return 'none';
}

function classifyFemalePixel(
  lx: number,
  ly: number,
  row: number,
  h: number,
  s: number,
  l: number,
): Nb3Region {
  if (l < 0.175) return 'none';

  const isBack = row >= 2;
  // Front face interior box where facial features (eyes/brows/nose/mouth/chin) live — NEVER hair.
  const inFrontFace =
    !isBack &&
    ly >= 31 &&
    ly <= 54 &&
    (row === 0 ? lx >= 41 && lx <= 58 : lx >= 37 && lx <= 54);

  // Skin: face & neck.
  if (ly >= 22 && ly <= 56) {
    if (
      hueIn(h, 8, 30) &&
      ((l >= 0.58 && s >= 0.40) || (l >= 0.46 && s >= 0.44))
    ) {
      return 'skin';
    }
    if (inFrontFace && ly >= 39 && hueIn(h, 8, 30) && l >= 0.36 && s >= 0.28) {
      return 'skin';
    }
    if (inFrontFace) {
      return 'none';
    }
  }

  // Skin: hands (y = 76..104).
  if (ly >= 76 && ly <= 104) {
    if (
      hueIn(h, 10, 28) &&
      ((l >= 0.64 && s >= 0.56) || (l >= 0.50 && s >= 0.46 && h <= 25))
    ) {
      return 'skin';
    }
    if ((lx <= 32 || lx >= 61) && hueIn(h, 2, 27) && l >= 0.36 && s >= 0.26) {
      return 'skin';
    }
  }

  // Skin: bare lower legs between pleated skirt hem (y=111) and boots (y=120+).
  if (ly >= 107 && ly <= 125) {
    if (hueIn(h, 10, 32) && l >= 0.44 && s >= 0.36) {
      return 'skin';
    }
  }

  // Hair: high buns/puffs (y >= 2), flows down back shoulders to y=74 and sides of front torso to y=66.
  const hairMaxY = isBack ? 74 : 66;
  if (ly >= 2 && ly <= hairMaxY && !inFrontFace) {
    if (hueIn(h, 338, 25) && s >= 0.24 && l >= 0.185 && l <= 0.55) {
      // Avoid cardigan shaded creases in front chest center.
      const inFrontChest = !isBack && ly >= 52 && lx >= 35 && lx <= 61 && h >= 20 && s < 0.32;
      if (!inFrontChest) return 'hair';
    }
    // Bright copper hair highlights on crown and outer flowing waves.
    if (ly <= 62 && hueIn(h, 12, 23) && s >= 0.34 && l >= 0.52 && l <= 0.64) {
      if (isBack || ly <= 28 || lx <= 34 || lx >= 61) {
        return 'hair';
      }
    }
  }

  // Top: cream cable-knit cardigan & inner knit (y = 46..92).
  if (ly >= 46 && ly <= 92) {
    // High-L warm cream highlights (near-white pixels can reach S=1.0 in HSL).
    if (l >= 0.80 && hueIn(h, 24, 68)) {
      return 'top';
    }
    if (hueIn(h, 22, 56) && l >= 0.48 && s <= 0.68) {
      return 'top';
    }
    if (ly >= 50 && ly <= 88 && l >= 0.66 && s <= 0.26) {
      return 'top';
    }
    // Cable-knit shadow creases inside cardigan.
    if (ly >= 52 && ly <= 90 && hueIn(h, 16, 44) && l >= 0.33 && l < 0.50 && s <= 0.38) {
      if (!(isBack && ly <= 66)) {
        return 'top';
      }
    }
  }

  // Bottom: dark plum-brown pleated skirt (y = 83..111). Strictly stops at y=111 so boots stay untouched.
  if (ly >= 83 && ly <= 111) {
    const inSkirtX =
      ly < 86
        ? lx >= 36 && lx <= 60
        : ly >= 99
          ? lx >= 29 && lx <= 67
          : lx >= 32 && lx <= 63;
    if (inSkirtX && hueIn(h, 330, 32) && s >= 0.15 && l >= 0.175 && l <= 0.42) {
      return 'bottom';
    }
  }

  return 'none';
}

/** Darker pixels are lineart, which keeps its color on every skin tone. */
const SKIN_OUTLINE_LIGHTNESS = 0.19;

interface RegionReference {
  baseL: number;
  minL: number;
  maxL: number;
  baseS: number;
}

const REGION_REFS: Record<AvatarPresentation, Record<Exclude<Nb3Region, 'none'>, RegionReference>> = {
  male: {
    skin: { baseL: 0.74, minL: 0.44, maxL: 0.88, baseS: 0.72 },
    hair: { baseL: 0.36, minL: 0.20, maxL: 0.54, baseS: 0.34 },
    top: { baseL: 0.46, minL: 0.22, maxL: 0.64, baseS: 0.26 },
    bottom: { baseL: 0.50, minL: 0.24, maxL: 0.68, baseS: 0.42 },
  },
  female: {
    skin: { baseL: 0.74, minL: 0.42, maxL: 0.88, baseS: 0.72 },
    hair: { baseL: 0.38, minL: 0.20, maxL: 0.56, baseS: 0.38 },
    top: { baseL: 0.74, minL: 0.36, maxL: 0.92, baseS: 0.44 },
    bottom: { baseL: 0.26, minL: 0.18, maxL: 0.39, baseS: 0.29 },
  },
};

function recolorSample(
  region: Exclude<Nb3Region, 'none'>,
  presentation: AvatarPresentation,
  pixelS: number,
  pixelL: number,
  targetHsl: readonly [number, number, number],
): [number, number, number] {
  const [th, ts, tl] = targetHsl;
  const ref = REGION_REFS[presentation][region];

  let outL: number;
  if (pixelL <= ref.baseL) {
    const t = clamp((ref.baseL - pixelL) / Math.max(0.06, ref.baseL - ref.minL), 0, 1);
    const shadowFloor = Math.max(0.10, tl * (0.44 + 0.22 * tl));
    outL = tl - t * (tl - shadowFloor);
  } else {
    const t = clamp((pixelL - ref.baseL) / Math.max(0.06, ref.maxL - ref.baseL), 0, 1);
    const hiDelta = Math.min(0.24, (1 - tl) * (0.48 + 0.20 * tl));
    outL = tl + t * hiDelta;
  }

  const sRatio = clamp(pixelS / Math.max(0.08, ref.baseS), 0.6, 1.4);
  const outS = clamp(ts * (0.82 + 0.18 * sRatio), 0, 0.95);

  let outH = th;
  if (region === 'skin' && pixelL < ref.baseL) {
    const shadowT = clamp((ref.baseL - pixelL) / Math.max(0.06, ref.baseL - ref.minL), 0, 1);
    outH = (th - 4 * shadowT + 360) % 360;
  }

  return hslToRgb(outH, outS, outL);
}

/** Rows above this line move with the head; hands and garments below keep their own place. */
const HEAD_BOTTOM_Y = 48;

/**
 * Maps a cell position to where the idle frame shows the same part of the head. The rows
 * and columns that tell the face from the hair are defined on that frame.
 */
function toIdleHead(cell: WardrobeCellRegion, lx: number, ly: number): [number, number] {
  if (ly >= HEAD_BOTTOM_Y) return [lx, ly];
  const [dx, dy] = cell.headShift;
  return [lx - dx!, ly - dy!];
}

/** Counts the 8-connected neighbors of a pixel that satisfy `matches`. */
function countNeighbors(
  x: number,
  y: number,
  width: number,
  height: number,
  matches: (pixel: number) => boolean,
): number {
  let count = 0;
  for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
    for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
      if ((nx !== x || ny !== y) && matches(ny * width + nx)) count++;
    }
  }
  return count;
}

/** First row below the locks that fall over the chest in a front view. */
const FRONT_HAIR_BOTTOM_Y = 66;

/** Largest highlight, in pixels, that can be mistaken for skin inside a mass of hair. */
const MAX_HAIR_HIGHLIGHT_PX = 8;

/**
 * Whether a pixel of a front view lies beside the head outline, where only long hair is
 * as brown as the face: past the far cheek, on either side of the neck or below it. Rows
 * above the outline use the edge of the male face box, which is wider than the face.
 */
function isBesideHead(
  presentation: AvatarPresentation,
  cell: WardrobeCellRegion,
  lx: number,
  ly: number,
): boolean {
  if (ly > cell.headSpans[cell.headSpans.length - 1]![0]!) return true;
  const spans = cell.headSpans.filter(([y]) => y === ly);
  if (spans.length > 0) {
    const isLeft = spans.every(([, firstX]) => lx < firstX!);
    const isRight = spans.every(([, , lastX]) => lx > lastX!);
    if (ly >= cell.neckY) return isLeft || isRight;
    return cell.row === 0 ? isRight : isLeft;
  }
  const [headX, headY] = toIdleHead(cell, lx, ly);
  if (presentation === 'female' || headY < 33 || ly >= cell.neckY) return false;
  return cell.row === 0 ? headX >= 59 && headX <= 62 : headX >= 34 && headX <= 37;
}

/**
 * Gives hair the pixels that `classifyNb3Pixel` cannot attribute by color and position.
 *
 * - The brightest highlights of brown hair have the color of skin. They are specks
 *   surrounded by hair, above the forehead or below the ears.
 * - Hair beside the far cheek and the neck lies inside the box that protects the facial
 *   features. It is as brown as an eyebrow, but continues the mass of hair next to it.
 */
function completeHair(
  data: Uint8ClampedArray,
  regions: Nb3Region[],
  width: number,
  height: number,
  presentation: AvatarPresentation,
  cellOffsetX: number,
  cellOffsetY: number,
): void {
  const isHair = (pixel: number): boolean => regions[pixel] === 'hair';
  const seen = new Uint8Array(regions.length);
  const besideHead: number[] = [];
  for (let start = 0; start < regions.length; start++) {
    const i = start * 4;
    const mayBeHair = regions[start] === 'none' || regions[start] === 'skin';
    if (!mayBeHair || data[i + 3] === 0) continue;
    const sheetY = Math.floor(start / width) + cellOffsetY;
    const row = Math.floor(sheetY / NB3_CELL_HEIGHT);
    const ly = sheetY % NB3_CELL_HEIGHT;
    const sheetX = (start % width) + cellOffsetX;
    const lx = sheetX % NB3_CELL_WIDTH;
    const cell = getWardrobeCellRegion(presentation, row, Math.floor(sheetX / NB3_CELL_WIDTH));
    if (row < 2 && ly >= 33 && ly < FRONT_HAIR_BOTTOM_Y) {
      const [h, s, l] = rgbToHsl(data[i]!, data[i + 1]!, data[i + 2]!);
      const isBrown = hueIn(h, 330, 32) && s >= 0.18 && l >= 0.19 && l <= 0.42;
      if (isBrown && isBesideHead(presentation, cell, lx, ly)) {
        besideHead.push(start);
        continue;
      }
    }

    const headY = toIdleHead(cell, lx, ly)[1];
    const awayFromFace = row < 2 ? headY < 31 : headY < 34 || headY > 52;
    if (regions[start] !== 'skin' || seen[start] === 1 || !awayFromFace) continue;
    const speck = [start];
    seen[start] = 1;
    let hairNeighbors = 0;
    let otherNeighbors = 0;
    for (let k = 0; k < speck.length; k++) {
      const x = speck[k]! % width;
      const y = Math.floor(speck[k]! / width);
      countNeighbors(x, y, width, height, (pixel) => {
        if (regions[pixel] === 'hair') hairNeighbors++;
        else if (regions[pixel] !== 'skin') otherNeighbors++;
        else if (seen[pixel] === 0) {
          seen[pixel] = 1;
          speck.push(pixel);
        }
        return false;
      });
    }
    if (speck.length <= MAX_HAIR_HIGHLIGHT_PX && hairNeighbors >= 2 * otherNeighbors) {
      for (const pixel of speck) regions[pixel] = 'hair';
    }
  }

  for (let grew = true; grew; ) {
    grew = false;
    for (const pixel of besideHead) {
      if (isHair(pixel)) continue;
      const x = pixel % width;
      const y = Math.floor(pixel / width);
      // A contour of the cheek only touches the hair with its end.
      if (countNeighbors(x, y, width, height, isHair) < 2) continue;
      regions[pixel] = 'hair';
      grew = true;
    }
  }
}

/** First row below the head in the cells that show the character from behind. */
const BACK_HEAD_BOTTOM_Y = 56;

/**
 * Finds skin edges that `classifyNb3Pixel` takes for hair or lineart.
 *
 * The brown contour of an ear, jaw or nape has the same color as brown hair, so a single
 * pixel cannot tell them apart. Its neighborhood can: a contour is a thin line along the
 * skin, while hair forms a mass. A bright pixel where hair meets the forehead is the
 * soft edge of the skin; as hair it would become the brightest highlight. Light, warm
 * pixels on the silhouette of the face are skin blended with its outline. Seen from
 * behind, the same holds next to the ear and cheek, where no eye or tooth can be meant.
 */
function findSkinContours(
  data: Uint8ClampedArray,
  regions: readonly Nb3Region[],
  width: number,
  height: number,
  cellOffsetY: number,
): number[] {
  const contours: number[] = [];
  for (let y = 0; y < height; y++) {
    const sheetY = y + cellOffsetY;
    const isBackOfHead =
      Math.floor(sheetY / NB3_CELL_HEIGHT) >= 2 && sheetY % NB3_CELL_HEIGHT < BACK_HEAD_BOTTOM_Y;
    for (let x = 0; x < width; x++) {
      const own = regions[y * width + x];
      const i = (y * width + x) * 4;
      if ((own !== 'hair' && own !== 'none') || data[i + 3] === 0) continue;
      const count = (matches: (pixel: number) => boolean): number =>
        countNeighbors(x, y, width, height, matches);
      if (count((pixel) => regions[pixel] === 'skin') < 2) continue;
      const [h, , l] = rgbToHsl(data[i]!, data[i + 1]!, data[i + 2]!);
      const isSkin =
        own === 'hair'
          ? l >= 0.44 || count((pixel) => regions[pixel] === 'hair') <= 3
          : hueIn(h, 330, 40) &&
            l >= 0.36 &&
            l <= 0.92 &&
            (isBackOfHead || count((pixel) => data[pixel * 4 + 3]! < 128) >= 1);
      if (isSkin) contours.push(y * width + x);
    }
  }
  return contours;
}

/**
 * Pure RGBA buffer recolorer. Mutates `data` in place, preserving alpha on every
 * pixel so characters stay 100% opaque. Works in Node tests and browsers alike.
 * When `skipTop` or `skipBottom` is set (because an NB3 garment layer sheet is
 * replacing that slot), recoloring is skipped for that region while skin and hair
 * continue to recolor normally.
 */
export function recolorNb3Pixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  palette: Nb3RecolorPalette,
  cellOffsetX = 0,
  cellOffsetY = 0,
  options?: Nb3RecolorOptions,
): Uint8ClampedArray {
  const targets: Record<Exclude<Nb3Region, 'none'>, [number, number, number]> = {
    skin: hexToHsl(palette.skinHex),
    hair: hexToHsl(palette.hairHex),
    top: hexToHsl(palette.topHex),
    bottom: hexToHsl(palette.bottomHex),
  };
  const skipTop = Boolean(options?.skipTop);
  const skipBottom = Boolean(options?.skipBottom);

  const regions: Nb3Region[] = new Array<Nb3Region>(width * height).fill('none');
  for (let py = 0; py < height; py++) {
    const sheetY = py + cellOffsetY;
    const row = Math.floor(sheetY / NB3_CELL_HEIGHT);
    const ly = sheetY % NB3_CELL_HEIGHT;
    for (let px = 0; px < width; px++) {
      const idx = (py * width + px) * 4;
      if (data[idx + 3]! === 0) continue;
      const sheetX = px + cellOffsetX;
      const lx = sheetX % NB3_CELL_WIDTH;
      const [h, s, l] = rgbToHsl(data[idx]!, data[idx + 1]!, data[idx + 2]!);
      const cell = getWardrobeCellRegion(
        palette.presentation,
        row,
        Math.floor(sheetX / NB3_CELL_WIDTH),
      );
      const [headX, headY] = toIdleHead(cell, lx, ly);
      let region = classifyNb3Pixel(palette.presentation, headX, headY, row, h, s, l);
      // The walk bob moves the neck below the rows the classifier expects it in.
      if (region !== 'skin' && hueIn(h, 8, 30) && l >= 0.46 && s >= 0.4) {
        if (ly >= cell.neckY && getWardrobeHeadMask(cell)[ly * NB3_CELL_WIDTH + lx] === 1) {
          region = 'skin';
        }
      }
      regions[py * width + px] = region;
    }
  }
  completeHair(data, regions, width, height, palette.presentation, cellOffsetX, cellOffsetY);
  for (const pixel of findSkinContours(data, regions, width, height, cellOffsetY)) regions[pixel] = 'skin';

  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const region = regions[py * width + px]!;
      if (region === 'none') continue;
      if (region === 'top' && skipTop) continue;
      if (region === 'bottom' && skipBottom) continue;
      const idx = (py * width + px) * 4;
      const [, s, l] = rgbToHsl(data[idx]!, data[idx + 1]!, data[idx + 2]!);
      // Alpha is preserved verbatim — never make opaque pixels translucent.
      const [nr, ng, nb] = recolorSample(region, palette.presentation, s, l, targets[region]);
      data[idx] = nr;
      data[idx + 1] = ng;
      data[idx + 2] = nb;
    }
  }
  return data;
}

/**
 * Returns a copy of a garment patch whose bare skin follows the selected skin tone.
 *
 * Patches are painted on a donor character with light skin. `skinMask` is opaque on the
 * hands, arms and legs that belong to that character; the garment itself is untouched.
 * Uses the same shading as the face, and leaves outlines dark like `classifyNb3Pixel`.
 */
export function tintPatchSkin(
  patch: Uint8ClampedArray,
  skinMask: Uint8ClampedArray,
  palette: Nb3RecolorPalette,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(patch);
  const target = hexToHsl(palette.skinHex);
  const len = Math.min(out.length, skinMask.length);
  for (let i = 0; i < len; i += 4) {
    if (skinMask[i + 3] === 0 || out[i + 3] === 0) continue;
    const [, s, l] = rgbToHsl(out[i]!, out[i + 1]!, out[i + 2]!);
    if (l < SKIN_OUTLINE_LIGHTNESS) continue;
    const [r, g, b] = recolorSample('skin', palette.presentation, s, l, target);
    out[i] = r;
    out[i + 1] = g;
    out[i + 2] = b;
  }
  return out;
}

/** Straight-alpha Porter-Duff `source-over` composite of `src` onto `dst` in place. */
export function compositeAlphaOver(
  dst: Uint8ClampedArray,
  src: Uint8ClampedArray,
): Uint8ClampedArray {
  const len = Math.min(dst.length, src.length);
  for (let i = 0; i < len; i += 4) {
    const sa = src[i + 3]!;
    if (sa === 0) continue;
    const sr = src[i]!;
    const sg = src[i + 1]!;
    const sb = src[i + 2]!;
    const da = dst[i + 3]!;
    if (sa === 255 || da === 0) {
      dst[i] = sr;
      dst[i + 1] = sg;
      dst[i + 2] = sb;
      dst[i + 3] = sa;
      continue;
    }
    const saF = sa / 255;
    const daF = da / 255;
    const invSa = 1 - saF;
    const outA = saF + daF * invSa;
    dst[i] = Math.round((sr * saF + dst[i]! * daF * invSa) / outA);
    dst[i + 1] = Math.round((sg * saF + dst[i + 1]! * daF * invSa) / outA);
    dst[i + 2] = Math.round((sb * saF + dst[i + 2]! * daF * invSa) / outA);
    dst[i + 3] = Math.round(outA * 255);
  }
  return dst;
}

/**
 * Restores pixels from the already-recolored `hairBase` onto `dst`, masked by the
 * alpha channel of `hairFrontMatte`, so long hair stays in front of NB3 tops.
 */
export function compositeHairFrontMatte(
  dst: Uint8ClampedArray,
  recoloredHairBase: Uint8ClampedArray,
  hairFrontMatte: Uint8ClampedArray,
): Uint8ClampedArray {
  const len = Math.min(dst.length, recoloredHairBase.length, hairFrontMatte.length);
  for (let i = 0; i < len; i += 4) {
    const ma = hairFrontMatte[i + 3]!;
    if (ma === 0) continue;
    const ha = recoloredHairBase[i + 3]!;
    if (ha === 0) continue;
    // Nothing was erased or painted over this hair pixel: restoring it would only
    // re-blend a soft edge onto itself and change its alpha.
    if (
      dst[i] === recoloredHairBase[i] &&
      dst[i + 1] === recoloredHairBase[i + 1] &&
      dst[i + 2] === recoloredHairBase[i + 2] &&
      dst[i + 3] === ha
    ) {
      continue;
    }
    const sa = ma === 255 ? ha : Math.round((ha * ma) / 255);
    if (sa === 0) continue;
    const sr = recoloredHairBase[i]!;
    const sg = recoloredHairBase[i + 1]!;
    const sb = recoloredHairBase[i + 2]!;
    const da = dst[i + 3]!;
    if (sa === 255 || da === 0) {
      dst[i] = sr;
      dst[i + 1] = sg;
      dst[i + 2] = sb;
      dst[i + 3] = sa;
      continue;
    }
    const saF = sa / 255;
    const daF = da / 255;
    const invSa = 1 - saF;
    const outA = saF + daF * invSa;
    dst[i] = Math.round((sr * saF + dst[i]! * daF * invSa) / outA);
    dst[i + 1] = Math.round((sg * saF + dst[i + 1]! * daF * invSa) / outA);
    dst[i + 2] = Math.round((sb * saF + dst[i + 2]! * daF * invSa) / outA);
    dst[i + 3] = Math.round(outA * 255);
  }
  return dst;
}

/**
 * Clears every pixel of `dst` inside the body region owned by `slot` (erase-before-paste).
 *
 * Region patches are opaque only where the generated garment sheet has pixels. When the
 * new garment is narrower or shorter than the painted one (jeans under a flared skirt,
 * a tee under a longer overshirt hem), plain source-over leaves the painted garment
 * visible around the patch. Erasing the owned region first removes it. Hair that falls
 * over the region is restored afterwards by the hairFront layer.
 *
 * Returns false (and leaves `dst` untouched) when no mask exists for the buffer size.
 */
export function eraseWardrobeRegion(
  dst: Uint8ClampedArray,
  width: number,
  height: number,
  presentation: AvatarPresentation,
  slot: WardrobeRegionSlot,
): boolean {
  const mask = getWardrobeSheetRegionMask(presentation, slot, width, height);
  if (!mask) return false;
  const pixels = Math.min(mask.length, Math.floor(dst.length / 4));
  for (let i = 0; i < pixels; i++) {
    if (mask[i] === 0) continue;
    const o = i * 4;
    dst[o] = 0;
    dst[o + 1] = 0;
    dst[o + 2] = 0;
    dst[o + 3] = 0;
  }
  return true;
}

/**
 * Replaces remnants of the base character's painted top just below the top region.
 *
 * The base top's curved hem extends a few rows past the straight waist cut in some
 * columns. When an NB3 top replaces the base top and the bottom is still the legacy
 * recolored one, those remnants would show as a strip of the old top. Each remnant is
 * replaced by the legacy bottom pixel directly below it in the same column, or cleared
 * when the bottom garment does not cover that column.
 */
export function replaceLegacyTopRemnants(
  dst: Uint8ClampedArray,
  source: Uint8ClampedArray,
  width: number,
  height: number,
  presentation: AvatarPresentation,
  cellOffsetX = 0,
  cellOffsetY = 0,
): void {
  const mask = getWardrobeSheetRegionMask(presentation, 'top', width, height);
  if (!mask) return;
  for (let oy = 0; oy < height; oy += NB3_CELL_HEIGHT) {
    for (let ox = 0; ox < width; ox += NB3_CELL_WIDTH) {
      const row = Math.floor((oy + cellOffsetY) / NB3_CELL_HEIGHT);
      const col = Math.floor((ox + cellOffsetX) / NB3_CELL_WIDTH);
      const cell = getWardrobeCellRegion(presentation, row, col);
      const start = cell.waistY + Math.floor(Math.max(0, cell.overlapPx) / 2);
      const end = Math.min(NB3_CELL_HEIGHT, start + 9);
      const classify = (x: number, y: number): Nb3Region => {
        const i = ((oy + y) * width + ox + x) * 4;
        if (source[i + 3] === 0) return 'none';
        const hsl = rgbToHsl(source[i]!, source[i + 1]!, source[i + 2]!);
        return classifyNb3Pixel(presentation, x, y, row, hsl[0], hsl[1], hsl[2]);
      };
      for (let x = 0; x < NB3_CELL_WIDTH; x++) {
        for (let y = start; y < end; y++) {
          const pixel = (oy + y) * width + ox + x;
          if (mask[pixel] !== 0) continue;
          const i = pixel * 4;
          if (dst[i + 3] === 0 || classify(x, y) !== 'top') continue;
          let from = -1;
          const limit = Math.min(NB3_CELL_HEIGHT, start + 14);
          for (let k = y + 1; k < limit; k++) {
            if (classify(x, k) === 'bottom') {
              from = ((oy + k) * width + ox + x) * 4;
              break;
            }
          }
          if (from >= 0) {
            dst[i] = dst[from]!;
            dst[i + 1] = dst[from + 1]!;
            dst[i + 2] = dst[from + 2]!;
            dst[i + 3] = dst[from + 3]!;
          } else {
            dst[i] = 0;
            dst[i + 1] = 0;
            dst[i + 2] = 0;
            dst[i + 3] = 0;
          }
        }
      }
    }
  }
}

/** Rows of the top region, from its upper edge, where hair and chin still overlap it. */
const NECKLINE_ROWS = 5;

/**
 * Restores the hair and jaw that the top region erased around the neckline.
 * The region starts just above the shoulders, where strands of hair, the jaw and their
 * outlines still belong to the selected hairstyle. The new top is pasted over them.
 */
function restoreNeckline(
  dst: Uint8ClampedArray,
  recoloredHairBase: Uint8ClampedArray,
  source: Uint8ClampedArray,
  width: number,
  height: number,
  presentation: AvatarPresentation,
  cellOffsetX: number,
  cellOffsetY: number,
): void {
  if (!getWardrobeSheetRegionMask(presentation, 'top', width, height)) return;
  for (let oy = 0; oy < height; oy += NB3_CELL_HEIGHT) {
    for (let ox = 0; ox < width; ox += NB3_CELL_WIDTH) {
      const row = Math.floor((oy + cellOffsetY) / NB3_CELL_HEIGHT);
      const col = Math.floor((ox + cellOffsetX) / NB3_CELL_WIDTH);
      const cell = getWardrobeCellRegion(presentation, row, col);
      const start = Math.max(0, cell.neckY - Math.max(0, cell.overlapPx));
      const isHead = (x: number, y: number): boolean => {
        const i = ((oy + y) * width + ox + x) * 4;
        if (source[i + 3] === 0) return false;
        const [h, s, l] = rgbToHsl(source[i]!, source[i + 1]!, source[i + 2]!);
        const region = classifyNb3Pixel(presentation, x, y, row, h, s, l);
        // Locks are separated by dark lineart.
        return region === 'hair' || region === 'skin' || (region === 'none' && l < 0.35);
      };
      for (let y = start; y < start + NECKLINE_ROWS; y++) {
        for (let x = 1; x < NB3_CELL_WIDTH - 1; x++) {
          const i = ((oy + y) * width + ox + x) * 4;
          if (source[i + 3] === 0 || dst[i + 3] !== 0) continue;
          let head = 0;
          for (let ny = y - 1; ny <= y + 1; ny++) {
            for (let nx = x - 1; nx <= x + 1; nx++) if (isHead(nx, ny)) head++;
          }
          // The seams and outlines of the painted garment are brown too, but thin.
          if (head < 5) continue;
          dst.set(recoloredHairBase.subarray(i, i + 4), i);
        }
      }
    }
  }
}

/**
 * Finds the female base skirt's flare in the outer columns reserved for hands.
 * The geometric bottom region excludes these columns so the base sleeves and hands
 * survive; the skirt flares into them during walking frames. Each outer pixel is
 * assigned by breadth-first search to its nearest sleeve/hand seed or central skirt seed.
 * Returns the byte offsets of the skirt pixels.
 */
function findFemaleSkirtFlare(
  source: Uint8ClampedArray,
  width: number,
  height: number,
  cellOffsetX: number,
  cellOffsetY: number,
): number[] {
  const flare: number[] = [];
  if (!getWardrobeSheetRegionMask('female', 'bottom', width, height)) return flare;
  const w = NB3_CELL_WIDTH;
  for (let oy = 0; oy < height; oy += NB3_CELL_HEIGHT) {
    for (let ox = 0; ox < width; ox += NB3_CELL_WIDTH) {
      const row = Math.floor((oy + cellOffsetY) / NB3_CELL_HEIGHT);
      const col = Math.floor((ox + cellOffsetX) / NB3_CELL_WIDTH);
      const cell = getWardrobeCellRegion('female', row, col);
      const overlap = Math.max(0, cell.overlapPx);
      const start = Math.max(0, cell.waistY - (overlap - Math.floor(overlap / 2)));
      const end = Math.min(NB3_CELL_HEIGHT - 1, cell.handBottomY);
      const yMin = Math.max(0, start - 2);
      const yMax = Math.min(NB3_CELL_HEIGHT - 1, end + 1);
      const isOuter = (x: number) => x <= cell.leftArmMaxX || x >= cell.rightArmMinX;
      const index = (x: number, y: number) => ((oy + y) * width + ox + x) * 4;
      const owner = new Uint8Array(NB3_CELL_WIDTH * NB3_CELL_HEIGHT);
      const queue: number[] = [];
      const bottomSeeds: number[] = [];

      for (let y = yMin; y <= yMax; y++) {
        for (let x = 0; x < w; x++) {
          const i = index(x, y);
          if (!source[i + 3]) continue;
          const [h, s, l] = rgbToHsl(source[i]!, source[i + 1]!, source[i + 2]!);
          if (l < 0.175) continue;
          const hand =
            y >= 76 &&
            y <= 104 &&
            ((hueIn(h, 10, 28) &&
              ((l >= 0.64 && s >= 0.56) || (l >= 0.5 && s >= 0.46 && h <= 25))) ||
              ((x <= 32 || x >= 61) && hueIn(h, 2, 27) && l >= 0.36 && s >= 0.26));
          const top =
            y >= 46 &&
            y <= 92 &&
            ((l >= 0.8 && hueIn(h, 24, 68)) ||
              (hueIn(h, 22, 56) && l >= 0.48 && s <= 0.68) ||
              (y >= 50 && y <= 88 && l >= 0.66 && s <= 0.26) ||
              (y >= 52 &&
                y <= 90 &&
                hueIn(h, 16, 44) &&
                l >= 0.33 &&
                l < 0.5 &&
                s <= 0.38 &&
                (row < 2 || y > 66)));
          if (hand || top) {
            owner[y * w + x] = 1;
            queue.push(y * w + x);
          } else if (
            !isOuter(x) &&
            y >= start &&
            y <= end &&
            hueIn(h, 330, 32) &&
            s >= 0.15 &&
            l <= 0.42
          ) {
            owner[y * w + x] = 2;
            bottomSeeds.push(y * w + x);
          }
        }
      }
      for (const seed of bottomSeeds) queue.push(seed);
      const neighbors = [[-1, 0], [1, 0], [0, -1], [0, 1]] as const;
      for (let q = 0; q < queue.length; q++) {
        const current = queue[q]!;
        const x = current % w;
        const y = Math.floor(current / w);
        for (const [dx, dy] of neighbors) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || nx >= w || ny < yMin || ny > yMax || !isOuter(nx)) continue;
          const next = ny * w + nx;
          if (owner[next] !== 0 || !source[index(nx, ny) + 3]) continue;
          owner[next] = owner[current]!;
          queue.push(next);
        }
      }
      for (let y = start; y <= end; y++) {
        for (let x = 0; x < w; x++) {
          if (isOuter(x) && owner[y * w + x] === 2) {
            flare.push(index(x, y));
          }
        }
      }
    }
  }
  return flare;
}

/** Clears the female base skirt's flare when an NB3 bottom replaces the skirt. */
export function clearFemaleSkirtFlare(
  dst: Uint8ClampedArray,
  source: Uint8ClampedArray,
  width: number,
  height: number,
  cellOffsetX = 0,
  cellOffsetY = 0,
): void {
  for (const i of findFemaleSkirtFlare(source, width, height, cellOffsetX, cellOffsetY)) {
    dst.fill(0, i, i + 4);
  }
}

/**
 * Pure deterministic NB3 layered compositor. Applies layers in the exact canonical
 * `WARDROBE_COMPOSITE_ORDER`:
 *   1. hairBase  — skin + hair recolor; top/bottom recolor only when no NB3 patch replaces them
 *   2. bottom    — erase the bottom region, then the NB3 bottom patch, if present
 *   3. top       — erase the top region (never the chin and neck), then the NB3 top patch
 *                  Bare skin in both patches is tinted through their skin masks
 *   4. shoes     — NB3 shoe patch, if present
 *   5. hairFront — recolored hairBase pixels masked by hairFront alpha matte
 *   6. accessory — NB3 accessory patch if present, else sets `usedProceduralAccessory`
 */
export function compositeNb3LayerBuffers(
  buffers: Nb3LayerBuffers,
  width: number,
  height: number,
  palette: Nb3RecolorPalette,
  cellOffsetX = 0,
  cellOffsetY = 0,
): Nb3CompositeResult {
  const recoloredHairBase = new Uint8ClampedArray(buffers.hairBase);
  recolorNb3Pixels(recoloredHairBase, width, height, palette, cellOffsetX, cellOffsetY, {
    skipTop: Boolean(buffers.top),
    skipBottom: Boolean(buffers.bottom),
  });

  const out = new Uint8ClampedArray(recoloredHairBase);
  // Erase-before-paste: clear the regions owned by the NB3 patches from the base
  // BEFORE any patch is drawn, so a later top erase never removes bottom pixels
  // already pasted into the waist overlap.
  if (buffers.bottom) {
    eraseWardrobeRegion(out, width, height, palette.presentation, 'bottom');
    if (palette.presentation === 'female') {
      clearFemaleSkirtFlare(out, buffers.hairBase, width, height, cellOffsetX, cellOffsetY);
    }
  }
  if (buffers.top) {
    eraseWardrobeRegion(out, width, height, palette.presentation, 'top');
    restoreNeckline(
      out,
      recoloredHairBase,
      buffers.hairBase,
      width,
      height,
      palette.presentation,
      cellOffsetX,
      cellOffsetY,
    );
    if (!buffers.bottom) {
      if (palette.presentation === 'female') {
        // The top region covers the hand columns, but the skirt flaring into them stays.
        const flare = findFemaleSkirtFlare(
          buffers.hairBase, width, height, cellOffsetX, cellOffsetY,
        );
        for (const i of flare) out.set(recoloredHairBase.subarray(i, i + 4), i);
      }
      replaceLegacyTopRemnants(
        out,
        buffers.hairBase,
        width,
        height,
        palette.presentation,
        cellOffsetX,
        cellOffsetY,
      );
    }
  }
  const appliedLayers: CompositeLayer[] = [];
  let usedProceduralAccessory = false;

  for (const layer of WARDROBE_COMPOSITE_ORDER) {
    switch (layer) {
      case 'hairBase':
        appliedLayers.push('hairBase');
        break;
      case 'bottom':
        if (buffers.bottom) {
          compositeAlphaOver(
            out,
            buffers.bottomSkin
              ? tintPatchSkin(buffers.bottom, buffers.bottomSkin, palette)
              : buffers.bottom,
          );
          appliedLayers.push('bottom');
        }
        break;
      case 'top':
        if (buffers.top) {
          compositeAlphaOver(
            out,
            buffers.topSkin ? tintPatchSkin(buffers.top, buffers.topSkin, palette) : buffers.top,
          );
          appliedLayers.push('top');
        }
        break;
      case 'shoes':
        if (buffers.shoes) {
          compositeAlphaOver(out, buffers.shoes);
          appliedLayers.push('shoes');
        }
        break;
      case 'hairFront':
        if (buffers.hairFront) {
          compositeHairFrontMatte(out, recoloredHairBase, buffers.hairFront);
          appliedLayers.push('hairFront');
        }
        break;
      case 'accessory':
        if (buffers.accessory) {
          compositeAlphaOver(out, buffers.accessory);
          appliedLayers.push('accessory');
        } else if (palette.accessory !== 'none') {
          usedProceduralAccessory = true;
        }
        break;
    }
  }

  return {
    data: out,
    appliedLayers,
    usedProceduralAccessory,
  };
}

/**
 * Whether a sheet left no pixels on the canvas. Every NB3 cell holds a character, so this
 * means that the browser had nothing decoded to copy, which `drawImage` does not report.
 */
function isBlank(data: Uint8ClampedArray): boolean {
  for (let alpha = 3; alpha < data.length; alpha += 4) {
    if (data[alpha] !== 0) return false;
  }
  return true;
}

// --- Crisp NB3-scale accessory overlays -------------------------------------

interface CellAnchors {
  headCx: number;
  topY: number;
  earLeftX: number;
  earRightX: number;
  earY: number;
  neckCx: number;
  neckY: number;
  /** Front-view eye centers, undefined on back rows 2-3. */
  eyes?: readonly [[number, number], [number, number]];
  /** Front-view held-cup anchor near leading hand, undefined on back rows 2-3. */
  cup?: readonly [number, number];
}

function cellAnchors(pres: AvatarPresentation, row: number, col: number): CellAnchors {
  const bob = col === 2 ? 2.5 : col === 1 ? 0.5 : 0;
  const female = pres === 'female';

  if (row === 0) {
    // Front-right (SE / E / S)
    const headCx = female ? (col === 0 ? 44 : 46) : (col === 1 ? 47 : 46);
    const eyes: [[number, number], [number, number]] = female
      ? [
          [col === 0 ? 46 : 47.5, 36 + bob],
          [col === 0 ? 55 : 56.5, 35.5 + bob],
        ]
      : [
          [col === 0 ? 46.5 : 47.5, 37.5 + bob],
          [col === 0 ? 55.8 : 56.8, 37 + bob],
        ];
    return {
      headCx,
      topY: 12 + bob,
      earLeftX: headCx - 13,
      earRightX: headCx + 15,
      earY: 36 + bob,
      neckCx: headCx + 2,
      neckY: 52 + bob,
      eyes,
      cup: [col === 2 ? 42 : col === 1 ? 66 : 63, col === 1 ? 92 : 91 + bob * 0.5],
    };
  }
  if (row === 1) {
    // Front-left (SW / W)
    const headCx = female ? (col === 0 ? 52 : 50) : (col === 0 ? 51 : 49);
    const eyes: [[number, number], [number, number]] = female
      ? [
          [col === 0 ? 40.5 : 38.5, 35.5 + bob],
          [col === 0 ? 49.5 : 48, 36 + bob],
        ]
      : [
          [col === 0 ? 41 : 39.2, 37.5 + bob],
          [col === 0 ? 50.5 : 48.2, 36.5 + bob],
        ];
    return {
      headCx,
      topY: 12 + bob,
      earLeftX: headCx - 15,
      earRightX: headCx + 13,
      earY: 36 + bob,
      neckCx: headCx - 2,
      neckY: 52 + bob,
      eyes,
      cup: [col === 2 ? 53 : col === 1 ? 30 : 32, col === 1 ? 92 : 91 + bob * 0.5],
    };
  }
  if (row === 2) {
    // Back-left (NW / N)
    const headCx = female ? 51 : 49;
    return {
      headCx,
      topY: 12 + bob,
      earLeftX: headCx - 14,
      earRightX: headCx + 14,
      earY: 36 + bob,
      neckCx: headCx - 1,
      neckY: 53 + bob,
    };
  }
  // Row 3: Back-right (NE)
  const headCx = female ? 44 : 47;
  return {
    headCx,
    topY: 12 + bob,
    earLeftX: headCx - 14,
    earRightX: headCx + 14,
    earY: 36 + bob,
    neckCx: headCx + 1,
    neckY: 53 + bob,
  };
}

function drawRoundedRect(
  ctx: PixelContext,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function drawRoundGlasses(ctx: PixelContext, a: CellAnchors, row: number, frameHex: string): void {
  if (!a.eyes) return;
  const [[ex1, ey1], [ex2, ey2]] = a.eyes;
  const r = 4.2;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Subtle warm lens glint (kept very light so eyes stay sharp and dark)
  for (const [ex, ey] of a.eyes) {
    ctx.beginPath();
    ctx.arc(ex, ey, r - 0.6, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 248, 232, 0.22)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(ex - 1.3, ey - 1.3, 1.0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.fill();
  }

  // Dark outline behind frames for NB3 crispness
  const drawFrames = (stroke: string, width: number) => {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
    // Temple arm toward visible ear
    ctx.beginPath();
    if (row === 0) {
      ctx.moveTo(ex1 - r, ey1 - 0.5);
      ctx.lineTo(a.earLeftX + 2, ey1 - 1.2);
    } else {
      ctx.moveTo(ex2 + r, ey2 - 0.5);
      ctx.lineTo(a.earRightX - 2, ey2 - 1.2);
    }
    ctx.stroke();
    // Bridge
    ctx.beginPath();
    ctx.moveTo(ex1 + r - 0.3, (ey1 + ey2) / 2 - 0.4);
    ctx.lineTo(ex2 - r + 0.3, (ey1 + ey2) / 2 - 0.4);
    ctx.stroke();
    // Both rims
    for (const [ex, ey] of a.eyes!) {
      ctx.beginPath();
      ctx.arc(ex, ey, r, 0, Math.PI * 2);
      ctx.stroke();
    }
  };

  drawFrames(OUTLINE, 3.0);
  drawFrames(frameHex, 1.5);
  ctx.restore();
}

function drawHeadset(
  ctx: PixelContext,
  a: CellAnchors,
  row: number,
  bodyHex: string,
  accentHex: string,
): void {
  ctx.save();
  ctx.lineCap = 'round';
  const leftX = a.earLeftX + 1.5;
  const rightX = a.earRightX - 1.5;
  const midX = (leftX + rightX) / 2;
  const rx = (rightX - leftX) / 2;
  const bandCenterY = a.earY - 1;
  const ry = Math.max(16, bandCenterY - (a.topY + 0.5));

  // Snug elliptical headband hugging the crown
  const traceBand = () => {
    ctx.beginPath();
    ctx.ellipse(midX, bandCenterY, rx, ry, 0, Math.PI, 0, false);
  };
  traceBand();
  ctx.lineWidth = 5.0;
  ctx.strokeStyle = OUTLINE;
  ctx.stroke();
  traceBand();
  ctx.lineWidth = 2.8;
  ctx.strokeStyle = bodyHex;
  ctx.stroke();
  traceBand();
  ctx.lineWidth = 0.9;
  ctx.strokeStyle = accentHex;
  ctx.stroke();

  // Padded earcups (closer ear slightly fuller, far ear tucked neatly)
  const drawCup = (cx: number, cy: number, cupRx: number, cupRy: number) => {
    ctx.beginPath();
    ctx.ellipse(cx, cy, cupRx, cupRy, 0, 0, Math.PI * 2);
    ctx.fillStyle = bodyHex;
    ctx.fill();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = OUTLINE;
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(cx, cy, cupRx * 0.52, cupRy * 0.58, 0, 0, Math.PI * 2);
    ctx.fillStyle = accentHex;
    ctx.fill();
  };

  const leftNear = row === 0 || row === 3;
  drawCup(leftX, a.earY + 1.5, leftNear ? 4.2 : 2.9, leftNear ? 6.0 : 5.0);
  drawCup(rightX, a.earY + 1.5, leftNear ? 2.9 : 4.2, leftNear ? 5.0 : 6.0);
  ctx.restore();
}

function drawBeret(
  ctx: PixelContext,
  a: CellAnchors,
  row: number,
  bodyHex: string,
  accentHex: string,
): void {
  ctx.save();
  const tilt = row === 0 || row === 3 ? -0.15 : 0.15;
  const cx = a.headCx + (row === 0 || row === 3 ? -1.5 : 1.5);
  const cy = a.topY + 8.0;

  ctx.translate(cx, cy);
  ctx.rotate(tilt);

  // Little wool stem at crown
  ctx.beginPath();
  ctx.moveTo(0, -6.5);
  ctx.lineTo(tilt < 0 ? -1.5 : 1.5, -10.2);
  ctx.lineWidth = 2.5;
  ctx.lineCap = 'round';
  ctx.strokeStyle = OUTLINE;
  ctx.stroke();
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = accentHex;
  ctx.stroke();

  // Main domed wool cap tucked snugly over crown hair
  ctx.beginPath();
  ctx.ellipse(0, 0, 18.5, 8.2, 0, 0, Math.PI * 2);
  ctx.fillStyle = bodyHex;
  ctx.fill();
  ctx.lineWidth = 2.0;
  ctx.strokeStyle = OUTLINE;
  ctx.stroke();

  // Lower fitted headband brim
  ctx.beginPath();
  ctx.ellipse(0, 4.6, 14.5, 3.0, 0, 0, Math.PI);
  ctx.fillStyle = accentHex;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = OUTLINE;
  ctx.stroke();

  // Soft wool highlight
  ctx.beginPath();
  ctx.ellipse(-3.5, -2.8, 8.6, 2.5, -0.08, 0, Math.PI * 2);
  ctx.fillStyle = tintHex(bodyHex, 0.25);
  ctx.fill();
  ctx.restore();
}

function drawScarf(
  ctx: PixelContext,
  a: CellAnchors,
  row: number,
  bodyHex: string,
  accentHex: string,
): void {
  ctx.save();
  const nx = a.neckCx;
  const ny = a.neckY + 1.5;

  // Soft angled drape tail (front chest on rows 0-1, back shoulder on rows 2-3)
  ctx.save();
  const tailCx = row === 0 ? nx + 3.5 : row === 1 ? nx - 3.5 : row === 2 ? nx - 3 : nx + 3;
  const tailTop = ny + 2.5;
  const tailLen = row < 2 ? 15 : 12;
  const tailTilt = row === 0 || row === 3 ? 0.08 : -0.08;
  ctx.translate(tailCx, tailTop);
  ctx.rotate(tailTilt);
  drawRoundedRect(ctx, -3.8, 0, 7.6, tailLen, 3);
  ctx.fillStyle = bodyHex;
  ctx.fill();
  ctx.lineWidth = 1.7;
  ctx.strokeStyle = OUTLINE;
  ctx.stroke();
  // Knit accent band & subtle fold shadow
  ctx.fillStyle = accentHex;
  ctx.fillRect(-2.6, tailLen - 5.2, 5.2, 2.3);
  ctx.fillStyle = shadeHex(bodyHex, 0.80);
  ctx.fillRect(-2.6, 2.6, 5.2, 1.5);
  ctx.restore();

  // Curved cozy knit collar wrap hugging the neckline
  ctx.beginPath();
  ctx.moveTo(nx - 11.5, ny - 1.5);
  ctx.quadraticCurveTo(nx, ny + 3.2, nx + 11.5, ny - 1.5);
  ctx.quadraticCurveTo(nx + 13.5, ny + 2.2, nx + 10.5, ny + 5.5);
  ctx.quadraticCurveTo(nx, ny + 9.2, nx - 10.5, ny + 5.5);
  ctx.quadraticCurveTo(nx - 13.5, ny + 2.2, nx - 11.5, ny - 1.5);
  ctx.closePath();
  ctx.fillStyle = bodyHex;
  ctx.fill();
  ctx.lineWidth = 1.8;
  ctx.strokeStyle = OUTLINE;
  ctx.stroke();

  // Knit ridge highlight & woven stripe following the curve
  ctx.beginPath();
  ctx.moveTo(nx - 8.5, ny + 0.6);
  ctx.quadraticCurveTo(nx, ny + 4.0, nx + 8.5, ny + 0.6);
  ctx.lineWidth = 1.6;
  ctx.lineCap = 'round';
  ctx.strokeStyle = tintHex(bodyHex, 0.24);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(nx - 8.2, ny + 3.4);
  ctx.quadraticCurveTo(nx, ny + 6.6, nx + 8.2, ny + 3.4);
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = accentHex;
  ctx.stroke();
  ctx.restore();
}

function drawCoffeeCup(
  ctx: PixelContext,
  a: CellAnchors,
  cupHex: string,
  sleeveHex: string,
): void {
  if (!a.cup) return;
  const [cx, cy] = a.cup;
  ctx.save();
  // Tapered takeaway cup body
  ctx.beginPath();
  ctx.moveTo(cx - 4.8, cy - 5);
  ctx.lineTo(cx + 4.8, cy - 5);
  ctx.lineTo(cx + 3.6, cy + 6.5);
  ctx.lineTo(cx - 3.6, cy + 6.5);
  ctx.closePath();
  ctx.fillStyle = cupHex;
  ctx.fill();
  ctx.lineWidth = 1.7;
  ctx.strokeStyle = OUTLINE;
  ctx.stroke();

  // Kraft cardboard sleeve
  ctx.beginPath();
  ctx.moveTo(cx - 4.3, cy - 1.2);
  ctx.lineTo(cx + 4.3, cy - 1.2);
  ctx.lineTo(cx + 3.9, cy + 3.4);
  ctx.lineTo(cx - 3.9, cy + 3.4);
  ctx.closePath();
  ctx.fillStyle = sleeveHex;
  ctx.fill();
  ctx.lineWidth = 1.1;
  ctx.strokeStyle = OUTLINE;
  ctx.stroke();

  // White dome lid
  drawRoundedRect(ctx, cx - 5.6, cy - 7.6, 11.2, 3.2, 1.4);
  ctx.fillStyle = tintHex(cupHex, 0.35);
  ctx.fill();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = OUTLINE;
  ctx.stroke();
  ctx.restore();
}

/**
 * Draws crisp NB3-scale accessory overlays onto a canvas containing
 * `cols × rows` cells of `96 × 144`.
 */
export function drawNb3Accessories(
  ctx: PixelContext,
  palette: Nb3RecolorPalette,
  cols = NB3_SHEET_COLS,
  rows = NB3_SHEET_ROWS,
): void {
  if (palette.accessory === 'none') return;

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      ctx.save();
      ctx.translate(col * NB3_CELL_WIDTH, row * NB3_CELL_HEIGHT);
      const a = cellAnchors(palette.presentation, row, col);
      switch (palette.accessory) {
        case 'round-glasses':
          drawRoundGlasses(ctx, a, row, palette.accessoryHex);
          break;
        case 'headset':
          drawHeadset(ctx, a, row, palette.accessoryHex, palette.accessoryAccentHex);
          break;
        case 'beret':
          drawBeret(ctx, a, row, palette.accessoryHex, palette.accessoryAccentHex);
          break;
        case 'scarf':
          drawScarf(ctx, a, row, palette.accessoryHex, palette.accessoryAccentHex);
          break;
        case 'coffee-cup':
          drawCoffeeCup(ctx, a, palette.accessoryHex, palette.accessoryAccentHex);
          break;
        default:
          break;
      }
      ctx.restore();
    }
  }
  ctx.restore();
}

// --- Layered Canvas2D Composition & LRU Caches ------------------------------

export const DEFAULT_NB3_SHEET_CACHE_LIMIT = 32;
const PREVIEW_CACHE_LIMIT = 48;

type CachedCanvas = HTMLCanvasElement | OffscreenCanvas;

function hasAnyLayerSheet(layers?: Nb3LayerSheets): boolean {
  return Boolean(
    layers?.bottom || layers?.top || layers?.shoes || layers?.hairFront || layers?.accessory,
  );
}

function drawSpriteRegion(
  ctx: PixelContext,
  sheet: SpriteImage,
  width: number,
  height: number,
  cropCell: boolean,
): void {
  if (cropCell) {
    ctx.drawImage(sheet, 0, 0, width, height, 0, 0, width, height);
  } else {
    ctx.drawImage(sheet, 0, 0, width, height);
  }
}

/**
 * Composites `baseSheet` + optional NB3 layer sheets onto `ctx` in exact
 * `WARDROBE_COMPOSITE_ORDER`. Returns `false` if `baseSheet` painted nothing
 * (preserving LIT-147 so blank/un-decoded sheets are never displayed or cached).
 */
function compositeNb3SheetsOnCanvas(
  ctx: PixelContext,
  baseSheet: SpriteImage,
  width: number,
  height: number,
  palette: Nb3RecolorPalette,
  layers: Nb3LayerSheets | undefined,
  cols: number,
  rows: number,
  canvasFactory: typeof createCanvas,
  cropCell: boolean,
): boolean {
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, width, height);
  drawSpriteRegion(ctx, baseSheet, width, height, cropCell);

  let baseImg: ImageData;
  try {
    baseImg = ctx.getImageData(0, 0, width, height);
  } catch {
    return false;
  }
  // Never show or cache an avatar whose base sheet drew nothing (LIT-147).
  if (isBlank(baseImg.data)) return false;

  if (!hasAnyLayerSheet(layers)) {
    recolorNb3Pixels(baseImg.data, width, height, palette, 0, 0);
    ctx.putImageData(baseImg, 0, 0);
    drawNb3Accessories(ctx, palette, cols, rows);
    return true;
  }

  const scratch = canvasFactory(width, height);
  const scratchCtx = getPixelContext(scratch);
  if (!scratch || !scratchCtx || typeof scratchCtx.getImageData !== 'function') {
    recolorNb3Pixels(baseImg.data, width, height, palette, 0, 0);
    ctx.putImageData(baseImg, 0, 0);
    drawNb3Accessories(ctx, palette, cols, rows);
    return true;
  }

  const readLayer = (
    sheet: SpriteImage | null | undefined,
    required = false,
  ): Uint8ClampedArray | null => {
    if (!sheet) return null;
    try {
      scratchCtx.imageSmoothingEnabled = false;
      scratchCtx.clearRect(0, 0, width, height);
      drawSpriteRegion(scratchCtx, sheet, width, height, cropCell);
      let data = new Uint8ClampedArray(scratchCtx.getImageData(0, 0, width, height).data);
      if (isBlank(data)) {
        // WebKit may not have decoded the image yet. Retry a blank first draw before
        // erasing the base garment. Hair and accessory frames may still be legitimately empty.
        scratchCtx.clearRect(0, 0, width, height);
        drawSpriteRegion(scratchCtx, sheet, width, height, cropCell);
        data = new Uint8ClampedArray(scratchCtx.getImageData(0, 0, width, height).data);
        if (required && isBlank(data)) {
          for (const [url, cached] of sheetLoadedCache) {
            if (cached === sheet) forgetSheet(url, sheet);
          }
          garmentUnavailable = true;
        }
      }
      return data;
    } catch {
      return null;
    }
  };
  let garmentUnavailable = false;

  const buffers: Nb3LayerBuffers = {
    hairBase: baseImg.data,
    bottom: readLayer(layers?.bottom, true),
    bottomSkin: readLayer(layers?.bottomSkin, true),
    top: readLayer(layers?.top, true),
    topSkin: readLayer(layers?.topSkin, true),
    shoes: readLayer(layers?.shoes),
    hairFront: readLayer(layers?.hairFront),
    accessory: readLayer(layers?.accessory),
  };

  if (garmentUnavailable) return false;

  const result = compositeNb3LayerBuffers(buffers, width, height, palette, 0, 0);
  baseImg.data.set(result.data);
  ctx.putImageData(baseImg, 0, 0);

  if (result.usedProceduralAccessory) {
    drawNb3Accessories(ctx, palette, cols, rows);
  }
  return true;
}

function setLru<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/**
 * Per-renderer LRU cache of full `288 × 576` immutable composited NB3 sprite sheets.
 * Keyed on the full outfit (item IDs + colors + presentation + hair style), the
 * base sheet identity, AND the identities of all loaded NB3 layer sheets so a
 * pre-load fallback render automatically upgrades once any layer sheet finishes loading.
 */
export class Nb3OutfitSheetCache {
  private readonly entries = new Map<string, { source: SpriteImage; sheet: CachedCanvas }>();
  private readonly sourceIds = new WeakMap<object, number>();
  private nextSourceId = 1;
  private readonly canvasFactory: typeof createCanvas;
  private readonly maxEntries: number;

  constructor(options: { canvasFactory?: typeof createCanvas; maxEntries?: number } = {}) {
    this.canvasFactory = options.canvasFactory ?? createCanvas;
    this.maxEntries = options.maxEntries ?? DEFAULT_NB3_SHEET_CACHE_LIMIT;
  }

  private sourceId(source: SpriteImage): number {
    let id = this.sourceIds.get(source);
    if (id === undefined) {
      id = this.nextSourceId++;
      this.sourceIds.set(source, id);
    }
    return id;
  }

  private layerKeyFor(layers?: Nb3LayerSheets): Nb3LoadedLayerKey | undefined {
    if (!hasAnyLayerSheet(layers)) return undefined;
    return {
      bottom: layers?.bottom ? String(this.sourceId(layers.bottom)) : null,
      bottomSkin: layers?.bottomSkin ? String(this.sourceId(layers.bottomSkin)) : null,
      top: layers?.top ? String(this.sourceId(layers.top)) : null,
      topSkin: layers?.topSkin ? String(this.sourceId(layers.topSkin)) : null,
      shoes: layers?.shoes ? String(this.sourceId(layers.shoes)) : null,
      hairFront: layers?.hairFront ? String(this.sourceId(layers.hairFront)) : null,
      accessory: layers?.accessory ? String(this.sourceId(layers.accessory)) : null,
    };
  }

  getSheet(
    baseSheet: SpriteImage,
    outfit: Nb3RecolorOutfit | EngineOutfit,
    layers?: Nb3LayerSheets,
  ): SpriteImage {
    const palette = resolveNb3RecolorPalette(outfit);
    const layerKey = this.layerKeyFor(layers);
    const key = `${nb3OutfitCacheKey(outfit, palette.presentation, layerKey)}|src:${this.sourceId(baseSheet)}`;
    const existing = this.entries.get(key);
    if (existing && existing.source === baseSheet) {
      // Touch for LRU recency.
      setLru(this.entries, key, existing, this.maxEntries);
      return existing.sheet;
    }

    const width = NB3_CELL_WIDTH * NB3_SHEET_COLS;
    const height = NB3_CELL_HEIGHT * NB3_SHEET_ROWS;
    const canvas = this.canvasFactory(width, height);
    const ctx = getPixelContext(canvas);
    if (!canvas || !ctx || typeof ctx.getImageData !== 'function') {
      return baseSheet;
    }

    const ok = compositeNb3SheetsOnCanvas(
      ctx,
      baseSheet,
      width,
      height,
      palette,
      layers,
      NB3_SHEET_COLS,
      NB3_SHEET_ROWS,
      this.canvasFactory,
      false,
    );
    if (!ok) {
      return baseSheet;
    }

    setLru(this.entries, key, { source: baseSheet, sheet: canvas }, this.maxEntries);
    return canvas;
  }

  get size(): number {
    return this.entries.size;
  }

  clear(): void {
    this.entries.clear();
  }
}

// --- Preview 96x144 Data-URL Cache (for Nb3CharacterPreview) ----------------

export interface Nb3PreviewLoadOptions {
  catalog?: WardrobeCatalog;
  /** Optional progressive callback invoked when base sheet renders before slow layer sheets finish. */
  onPartial?: (dataUrl: string) => void;
}

const previewUrlCache = new Map<string, string>();
const fallbackPreviewCache = new Map<string, string>();
const sheetPromiseCache = new Map<string, Promise<SpriteImage | null>>();
const sheetLoadedCache = new Map<string, SpriteImage>();
let cacheEpoch = 0;

function domCanvasFactory(width: number, height: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function loadSheetByUrl(
  url: string,
  loader: ImageLoader = loadImage,
): Promise<SpriteImage | null> {
  const loaded = sheetLoadedCache.get(url);
  if (loaded) return Promise.resolve(loaded);
  const existing = sheetPromiseCache.get(url);
  if (existing) return existing;
  const epoch = cacheEpoch;
  const pending = loader(url)
    .then((img) => {
      if (epoch !== cacheEpoch) return null;
      if (!isValidNb3Sheet(img)) {
        if (sheetPromiseCache.get(url) === pending) sheetPromiseCache.delete(url);
        return null;
      }
      sheetLoadedCache.set(url, img);
      return img;
    })
    .catch(() => {
      if (epoch === cacheEpoch && sheetPromiseCache.get(url) === pending) {
        sheetPromiseCache.delete(url);
      }
      return null;
    });
  sheetPromiseCache.set(url, pending);
  return pending;
}

/** Drops a sheet that could not be drawn, so that the next load decodes it afresh. */
function forgetSheet(url: string, sheet: SpriteImage): void {
  if (sheetLoadedCache.get(url) !== sheet) return;
  sheetLoadedCache.delete(url);
  sheetPromiseCache.delete(url);
}

function declaredLayerKey(urls: Nb3OutfitLayerUrls): Nb3LoadedLayerKey | undefined {
  if (!urls.bottom && !urls.top && !urls.shoes && !urls.hairFront && !urls.accessory) {
    return undefined;
  }
  return {
    bottom: urls.bottom,
    bottomSkin: urls.bottomSkin,
    top: urls.top,
    topSkin: urls.topSkin,
    shoes: urls.shoes,
    hairFront: urls.hairFront,
    accessory: urls.accessory,
  };
}

function readLoadedLayersFromCache(
  urls: Nb3OutfitLayerUrls,
  includeHairFront: boolean,
): {
  layers: Nb3LayerSheets;
  allDeclaredLoaded: boolean;
  loadedKey: Nb3LoadedLayerKey | undefined;
} {
  const layers: Nb3LayerSheets = {};
  const key: Nb3LoadedLayerKey = {};
  let allDeclaredLoaded = true;
  let anyLoaded = false;

  const check = (
    slot: keyof Nb3LayerSheets,
    url: string | null,
    enabled = true,
  ): void => {
    if (!url || !enabled) return;
    const loaded = sheetLoadedCache.get(url);
    if (loaded) {
      layers[slot] = loaded;
      key[slot] = url;
      anyLoaded = true;
    } else {
      allDeclaredLoaded = false;
    }
  };

  // A garment counts as loaded only together with its skin mask, so that no preview
  // shows the donor's skin tone while the mask is still on its way.
  const checkGarment = (slot: 'bottom' | 'top'): void => {
    const skinSlot = `${slot}Skin` as const;
    const skinUrl = urls[skinSlot];
    if (skinUrl && !(sheetLoadedCache.has(skinUrl) && sheetLoadedCache.has(urls[slot] ?? ''))) {
      allDeclaredLoaded = false;
      return;
    }
    check(slot, urls[slot]);
    check(skinSlot, skinUrl);
  };
  checkGarment('bottom');
  checkGarment('top');
  check('shoes', urls.shoes);
  check('hairFront', urls.hairFront, includeHairFront);
  check('accessory', urls.accessory);

  return {
    layers,
    allDeclaredLoaded,
    loadedKey: anyLoaded ? key : undefined,
  };
}

/** Renders the preview cell of an already-decoded sheet, or forgets a sheet that draws nothing. */
function renderLoadedSheet(
  url: string,
  palette: Nb3RecolorPalette,
  layers?: Nb3LayerSheets,
): string | null {
  const sheet = sheetLoadedCache.get(url);
  if (!sheet) return null;
  const dataUrl = renderCellDataUrl(sheet, palette, layers);
  if (!dataUrl) forgetSheet(url, sheet);
  return dataUrl;
}

/** Loads a sheet and renders its preview cell, decoding it once more if it draws nothing. */
async function loadAndRenderSheet(
  url: string,
  palette: Nb3RecolorPalette,
  loader: ImageLoader,
  layers?: Nb3LayerSheets,
): Promise<string | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const sheet = await loadSheetByUrl(url, loader);
    if (!sheet) return null;
    const dataUrl = renderCellDataUrl(sheet, palette, layers);
    if (dataUrl) return dataUrl;
    forgetSheet(url, sheet);
  }
  return null;
}

function renderCellDataUrl(
  baseSheet: SpriteImage,
  palette: Nb3RecolorPalette,
  layers?: Nb3LayerSheets,
): string | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = NB3_CELL_WIDTH;
  canvas.height = NB3_CELL_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx || typeof ctx.getImageData !== 'function') return null;

  const ok = compositeNb3SheetsOnCanvas(
    ctx,
    baseSheet,
    NB3_CELL_WIDTH,
    NB3_CELL_HEIGHT,
    palette,
    layers,
    1,
    1,
    domCanvasFactory,
    true,
  );
  if (!ok) return null;

  try {
    const dataUrl = canvas.toDataURL('image/png');
    return dataUrl.startsWith('data:image/png') ? dataUrl : null;
  } catch {
    return null;
  }
}

/**
 * Synchronous cache peek so tab switches (`Me` <-> `Partner`) and color edits on
 * already-decoded hairstyle + layer sheets show the composited preview immediately.
 * Never returns or caches a render produced from a fallback base sheet or partial layers.
 */
export function peekNb3PreviewDataUrl(
  outfit: Nb3RecolorOutfit,
  presentation?: AvatarPresentation,
  catalog: WardrobeCatalog = getWardrobeCatalog(),
): string | null {
  const palette = resolveNb3RecolorPalette(outfit, presentation, catalog);
  const urls = resolveNb3OutfitLayerUrls(outfit, palette.presentation, catalog);
  const key = nb3OutfitCacheKey(outfit, palette.presentation, declaredLayerKey(urls));
  const hit = previewUrlCache.get(key);
  if (hit) {
    setLru(previewUrlCache, key, hit, PREVIEW_CACHE_LIMIT);
    return hit;
  }
  const { layers, allDeclaredLoaded } = readLoadedLayersFromCache(urls, true);
  if (!allDeclaredLoaded) return null;
  const dataUrl = renderLoadedSheet(urls.hairBase, palette, hasAnyLayerSheet(layers) ? layers : undefined);
  if (!dataUrl) return null;
  setLru(previewUrlCache, key, dataUrl, PREVIEW_CACHE_LIMIT);
  return dataUrl;
}

/**
 * Returns a temporary recolored/partially-layered preview from already-decoded sheets
 * while a hairstyle-specific sheet or catalog garment layer is still loading. Never
 * writes into `previewUrlCache` under the full outfit key.
 */
export function peekNb3FallbackPreviewDataUrl(
  outfit: Nb3RecolorOutfit,
  presentation?: AvatarPresentation,
  catalog: WardrobeCatalog = getWardrobeCatalog(),
): string | null {
  const palette = resolveNb3RecolorPalette(outfit, presentation, catalog);
  const urls = resolveNb3OutfitLayerUrls(outfit, palette.presentation, catalog);
  const fullLoaded = readLoadedLayersFromCache(urls, true);
  if (sheetLoadedCache.has(urls.hairBase) && fullLoaded.allDeclaredLoaded) {
    return null;
  }

  const baseUrl = palette.presentation === 'female' ? NB3_FEMALE_SHEET_URL : NB3_MALE_SHEET_URL;
  let chosenBaseUrl: string | null = null;
  let includeHairFront = false;
  if (sheetLoadedCache.has(urls.hairBase)) {
    chosenBaseUrl = urls.hairBase;
    includeHairFront = true;
  } else if (urls.hairBase !== baseUrl && sheetLoadedCache.has(baseUrl)) {
    chosenBaseUrl = baseUrl;
    includeHairFront = false;
  }
  if (!chosenBaseUrl) return null;

  const partial = includeHairFront ? fullLoaded : readLoadedLayersFromCache(urls, false);
  const fallbackKey = `${chosenBaseUrl}|${nb3OutfitCacheKey(outfit, palette.presentation, partial.loadedKey)}`;
  const hit = fallbackPreviewCache.get(fallbackKey);
  if (hit) {
    setLru(fallbackPreviewCache, fallbackKey, hit, DEFAULT_NB3_SHEET_CACHE_LIMIT);
    return hit;
  }
  const dataUrl = renderLoadedSheet(
    chosenBaseUrl,
    palette,
    hasAnyLayerSheet(partial.layers) ? partial.layers : undefined,
  );
  if (!dataUrl) return null;
  setLru(fallbackPreviewCache, fallbackKey, dataUrl, DEFAULT_NB3_SHEET_CACHE_LIMIT);
  return dataUrl;
}

/**
 * Renders (or returns cached) 96×144 cell `(0,0)` PNG data URL for `Nb3CharacterPreview`,
 * lazy-loading the hairstyle sheet and any NB3 garment/hairFront/accessory layers declared
 * in the catalog. Falls back cleanly to recolor/procedural rendering when any layer is absent
 * or fails to load.
 */
export async function getNb3PreviewDataUrl(
  outfit: Nb3RecolorOutfit,
  presentation?: AvatarPresentation,
  loader: ImageLoader = loadImage,
  options?: Nb3PreviewLoadOptions,
): Promise<string | null> {
  const catalog = options?.catalog ?? getWardrobeCatalog();
  const palette = resolveNb3RecolorPalette(outfit, presentation, catalog);
  const urls = resolveNb3OutfitLayerUrls(outfit, palette.presentation, catalog);
  const key = nb3OutfitCacheKey(outfit, palette.presentation, declaredLayerKey(urls));
  const cached = previewUrlCache.get(key);
  if (cached) {
    setLru(previewUrlCache, key, cached, PREVIEW_CACHE_LIMIT);
    return cached;
  }

  const epoch = cacheEpoch;
  const baseUrl = palette.presentation === 'female' ? NB3_FEMALE_SHEET_URL : NB3_MALE_SHEET_URL;

  const layerEntries: ReadonlyArray<readonly [keyof Nb3LayerSheets, string | null]> = [
    ['bottom', urls.bottom],
    ['bottomSkin', urls.bottomSkin],
    ['top', urls.top],
    ['topSkin', urls.topSkin],
    ['shoes', urls.shoes],
    ['hairFront', urls.hairFront],
    ['accessory', urls.accessory],
  ];
  const declaredLayers = layerEntries.filter(
    (entry): entry is readonly [keyof Nb3LayerSheets, string] => entry[1] !== null,
  );

  if (declaredLayers.length === 0) {
    const dataUrl = await loadAndRenderSheet(urls.hairBase, palette, loader);
    if (dataUrl) {
      if (epoch === cacheEpoch) setLru(previewUrlCache, key, dataUrl, PREVIEW_CACHE_LIMIT);
      return dataUrl;
    }
    return urls.hairBase === baseUrl ? null : loadAndRenderSheet(baseUrl, palette, loader);
  }

  // Lazy-load all declared layer sheets in parallel with the base hair sheet.
  const hairBasePromise = loadSheetByUrl(urls.hairBase, loader);
  const layerPromises = declaredLayers.map(
    async ([slot, url]) => [slot, await loadSheetByUrl(url, loader)] as const,
  );

  // If a progressive callback is supplied and layers are still pending, emit a temporary
  // render as soon as the base hair sheet decodes.
  let settledAll = false;
  if (options?.onPartial) {
    void hairBasePromise.then((hairImg) => {
      if (settledAll || !hairImg || epoch !== cacheEpoch) return;
      const partialLayers = readLoadedLayersFromCache(urls, true);
      if (partialLayers.allDeclaredLoaded) return;
      const partialUrl = renderCellDataUrl(
        hairImg,
        palette,
        hasAnyLayerSheet(partialLayers.layers) ? partialLayers.layers : undefined,
      );
      if (partialUrl) options.onPartial?.(partialUrl);
    });
  }

  const [, loadedPairs] = await Promise.all([hairBasePromise, Promise.all(layerPromises)]);
  settledAll = true;

  const layers: Nb3LayerSheets = {};
  let allLayersLoaded = true;
  for (const [slot, img] of loadedPairs) {
    if (img) {
      layers[slot] = img;
    } else {
      allLayersLoaded = false;
    }
  }
  for (const slot of ['bottom', 'top'] as const) {
    if (urls[`${slot}Skin`] && !layers[`${slot}Skin`]) layers[slot] = null;
  }

  const activeLayers = hasAnyLayerSheet(layers) ? layers : undefined;
  const dataUrl = await loadAndRenderSheet(urls.hairBase, palette, loader, activeLayers);
  if (dataUrl) {
    if (allLayersLoaded && epoch === cacheEpoch) {
      setLru(previewUrlCache, key, dataUrl, PREVIEW_CACHE_LIMIT);
    }
    return dataUrl;
  }

  if (urls.hairBase === baseUrl) return null;
  // Never apply a hairstyle-specific hairFront matte onto the fallback base hair sheet.
  const fallbackLayers: Nb3LayerSheets = { ...layers, hairFront: null };
  return loadAndRenderSheet(
    baseUrl,
    palette,
    loader,
    hasAnyLayerSheet(fallbackLayers) ? fallbackLayers : undefined,
  );
}

/** Clears the preview data-URL and decoded sheet caches (used by tests). */
export function clearNb3PreviewCache(): void {
  cacheEpoch += 1;
  previewUrlCache.clear();
  fallbackPreviewCache.clear();
  sheetPromiseCache.clear();
  sheetLoadedCache.clear();
}
