/**
 * Luminance-preserving Gemini NB3 pet sprite-sheet recolorer and LRU sheet/preview caches.
 * Operates strictly via Canvas2D `ImageData` RGBA loops (zero `ctx.filter`) so Safari / iOS
 * WebKit renders identically, alpha stays bit-for-bit untouched, and base-art default coats
 * short-circuit to the unmodified PNG sheet with zero pixel drift.
 */

import { hslToRgb, rgbToHsl } from './nb3OutfitRecolor';
import {
  createCanvas,
  getPixelContext,
  loadImage,
  type ImageLoader,
  type SpriteImage,
} from './paperDoll';
import { resolvePetCoat } from './petPalettes';
import {
  isValidPetNb3Sheet,
  PET_NB3_CELL_HEIGHT,
  PET_NB3_CELL_WIDTH,
  PET_NB3_SHEET_COLS,
  PET_NB3_SHEET_ROWS,
  resolvePetSheetUrl,
} from './petSprites';
import type { PetSpecies } from './types';

export type PetRecolorRegion = 'none' | 'primary' | 'secondary' | 'accent';
export type Nb3PetPreviewPose = 'idle' | 'rest';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function hueIn(h: number, lo: number, hi: number): boolean {
  return lo <= hi ? h >= lo && h <= hi : h >= lo || h <= hi;
}

function hexToHsl(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return rgbToHsl((n >> 16) & 255, (n >> 8) & 255, n & 255);
}

interface PetRegionReference {
  readonly baseL: number;
  readonly minL: number;
  readonly maxL: number;
  readonly baseS: number;
}

interface SpeciesRegionRefs {
  readonly primary: PetRegionReference;
  readonly secondary: PetRegionReference;
  readonly accent?: PetRegionReference;
}

const PET_REGION_REFS: Readonly<Record<PetSpecies, SpeciesRegionRefs>> = {
  cat: {
    primary: { baseL: 0.61, minL: 0.30, maxL: 0.73, baseS: 0.68 },
    secondary: { baseL: 0.85, minL: 0.66, maxL: 0.94, baseS: 0.76 },
    accent: { baseL: 0.48, minL: 0.30, maxL: 0.56, baseS: 0.54 },
  },
  dog: {
    primary: { baseL: 0.69, minL: 0.32, maxL: 0.76, baseS: 0.72 },
    secondary: { baseL: 0.80, minL: 0.74, maxL: 0.88, baseS: 0.78 },
  },
  shiba: {
    primary: { baseL: 0.60, minL: 0.30, maxL: 0.70, baseS: 0.68 },
    secondary: { baseL: 0.83, minL: 0.60, maxL: 0.92, baseS: 0.74 },
  },
  owl: {
    primary: { baseL: 0.48, minL: 0.23, maxL: 0.64, baseS: 0.44 },
    secondary: { baseL: 0.78, minL: 0.58, maxL: 0.90, baseS: 0.58 },
  },
  bunny: {
    primary: { baseL: 0.88, minL: 0.38, maxL: 0.93, baseS: 0.72 },
    secondary: { baseL: 0.94, minL: 0.91, maxL: 0.97, baseS: 0.78 },
  },
  fox: {
    primary: { baseL: 0.57, minL: 0.38, maxL: 0.66, baseS: 0.74 },
    secondary: { baseL: 0.85, minL: 0.60, maxL: 0.93, baseS: 0.68 },
    accent: { baseL: 0.29, minL: 0.20, maxL: 0.38, baseS: 0.45 },
  },
};

/**
 * Per-species HSL pixel classifier calibrated against all 6 `public/assets/pets/*_nb3_4x4.png`
 * sheets. Returns `'none'` for dark outlines, eyes, specular eye catchlights, noses,
 * cat/bunny pink inner ears, and owl golden amber eyes/beak/talons.
 */
export function classifyNb3PetPixel(
  species: PetSpecies,
  h: number,
  s: number,
  l: number,
  hasAccent = false,
): PetRecolorRegion {
  // Universal white eye specular catchlight guard across all 6 species.
  if (l >= 0.96 && s <= 0.35) return 'none';

  switch (species) {
    case 'cat': {
      // Outlines, eyes, and deep creases.
      if (l < 0.27 || (l < 0.34 && hueIn(h, 330, 10))) return 'none';
      // Pink nose and pale pink inner ears.
      if (hueIn(h, 335, 16) && l >= 0.50 && s >= 0.28) return 'none';
      // Secondary cream chest, muzzle, paws, and tail tip.
      if ((l >= 0.74 && hueIn(h, 22, 55)) || (l >= 0.65 && s <= 0.54 && hueIn(h, 18, 45))) {
        return 'secondary';
      }
      // Optional tabby-stripe / point contrast (Cream Siamese, Warm Calico).
      if (hasAccent && l < 0.54 && hueIn(h, 8, 35)) {
        return 'accent';
      }
      // Primary ginger coat + tabby stripes.
      if (hueIn(h, 6, 48) && l >= 0.27) {
        return 'primary';
      }
      return 'none';
    }

    case 'dog': {
      // Outlines, dark eyes, and espresso nose.
      if (l < 0.30 || (l < 0.37 && hueIn(h, 335, 13))) return 'none';
      // Secondary lighter chest ruff and muzzle/tail highlights.
      if (l >= 0.76 && hueIn(h, 26, 52)) {
        return 'secondary';
      }
      // Primary golden coat and warm shading.
      if (hueIn(h, 10, 48) && l >= 0.30) {
        return 'primary';
      }
      return 'none';
    }

    case 'shiba': {
      // Outlines, dark eyes, and espresso nose.
      if (l < 0.27 || (l < 0.34 && hueIn(h, 335, 11))) return 'none';
      // Secondary iconic cream urajiro markings.
      if ((l >= 0.72 && hueIn(h, 22, 55)) || (l >= 0.58 && s <= 0.54 && hueIn(h, 15, 42))) {
        return 'secondary';
      }
      // Primary red-sesame coat.
      if (hueIn(h, 8, 45) && l >= 0.27) {
        return 'primary';
      }
      return 'none';
    }

    case 'owl': {
      // Outlines and dark eye pupils.
      if (l < 0.22 || (l < 0.28 && hueIn(h, 330, 8))) return 'none';
      // Protected golden amber eyes, beak, and talons.
      if (hueIn(h, 26, 56) && s >= 0.62 && l >= 0.35 && l <= 0.73) return 'none';
      // Secondary heart-shaped facial disc and speckled cream belly.
      if ((l >= 0.66 && hueIn(h, 24, 52)) || (l >= 0.56 && s <= 0.42 && hueIn(h, 20, 44))) {
        return 'secondary';
      }
      // Primary scalloped plumage.
      if (hueIn(h, 4, 42) && l >= 0.22) {
        return 'primary';
      }
      return 'none';
    }

    case 'bunny': {
      // Outlines and dark eyes.
      if (l < 0.31 || (l < 0.39 && hueIn(h, 335, 8))) return 'none';
      // Protected dusty-rose pink inner ears and pink nose.
      if (hueIn(h, 335, 16.5) && l >= 0.56 && s >= 0.36) return 'none';
      // Secondary bright cotton tail and specular highlights.
      if (l >= 0.92 && hueIn(h, 32, 62)) {
        return 'secondary';
      }
      // Primary oat-cream coat and shaded contours.
      if (hueIn(h, 5, 55) && l >= 0.31) {
        return 'primary';
      }
      return 'none';
    }

    case 'fox': {
      // Outlines, dark eyes, and black nose.
      if (l < 0.20) return 'none';
      // Secondary cream cheeks, chest bib, and fluffy tail tip.
      if ((l >= 0.70 && hueIn(h, 20, 56)) || (l >= 0.58 && s <= 0.50 && hueIn(h, 14, 42))) {
        return 'secondary';
      }
      // Accent dark chocolate stockings/legs and dark ear backs.
      if (l >= 0.20 && l < 0.38 && hueIn(h, 355, 22) && s >= 0.25) {
        return 'accent';
      }
      // Primary autumn-red rufous coat.
      if (hueIn(h, 10, 42) && l >= 0.38) {
        return 'primary';
      }
      return 'none';
    }
  }
}

function recolorPetSample(
  species: PetSpecies,
  region: Exclude<PetRecolorRegion, 'none'>,
  pixelS: number,
  pixelL: number,
  targetHsl: readonly [number, number, number],
): [number, number, number] {
  const [th, ts, tl] = targetHsl;
  const refs = PET_REGION_REFS[species];
  const ref = region === 'accent' ? (refs.accent ?? refs.primary) : refs[region];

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

  return hslToRgb(th, outS, outL);
}

/** Deterministic cache key for any species + coat variant pair. */
export function nb3PetCacheKey(species: PetSpecies, variant: string | null | undefined): string {
  const coat = resolvePetCoat(species, variant);
  return `${species}|${coat.id}`;
}

/**
 * Pure RGBA buffer recolorer. Mutates `data` in place, preserving alpha on every pixel.
 * Returns immediately with zero mutations when the resolved coat is `isBaseArt: true`.
 */
export function recolorNb3PetPixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  species: PetSpecies,
  variant: string | null | undefined,
): Uint8ClampedArray {
  const coat = resolvePetCoat(species, variant);
  if (coat.isBaseArt) return data;

  const hasAccent = typeof coat.accentHex === 'string';
  const primaryHsl = hexToHsl(coat.primaryHex);
  const secondaryHsl = hexToHsl(coat.secondaryHex);
  const accentHsl = hasAccent ? hexToHsl(coat.accentHex!) : primaryHsl;

  const pixelCount = Math.min(width * height, Math.floor(data.length / 4));
  for (let i = 0; i < pixelCount; i++) {
    const idx = i * 4;
    // Preserve alpha verbatim — never modify transparent pixels or sprite anti-aliased alpha.
    if (data[idx + 3]! === 0) continue;
    const [h, s, l] = rgbToHsl(data[idx]!, data[idx + 1]!, data[idx + 2]!);
    const region = classifyNb3PetPixel(species, h, s, l, hasAccent);
    if (region === 'none') continue;
    const target =
      region === 'primary' ? primaryHsl : region === 'secondary' ? secondaryHsl : accentHsl;
    const [nr, ng, nb] = recolorPetSample(species, region, s, l, target);
    data[idx] = nr;
    data[idx + 1] = ng;
    data[idx + 2] = nb;
  }
  return data;
}

// --- LRU Caches -------------------------------------------------------------

const DEFAULT_SHEET_CACHE_LIMIT = 32;
const PREVIEW_CACHE_LIMIT = 48;

type CachedCanvas = HTMLCanvasElement | OffscreenCanvas;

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
 * Per-renderer LRU cache of immutable `512 × 512` recolored NB3 pet sprite sheets.
 * Keyed on `${species}|${canonicalCoatId}|src:${sourceId}` so each coat gets its own
 * dedicated offscreen canvas (Safari / iOS WebKit GPU flush safe) and `isBaseArt` coats
 * return `baseSheet` directly without allocation.
 */
export class Nb3PetSheetCache {
  private readonly entries = new Map<string, { source: SpriteImage; sheet: CachedCanvas }>();
  private readonly sourceIds = new WeakMap<object, number>();
  private nextSourceId = 1;
  private readonly canvasFactory: typeof createCanvas;
  private readonly maxEntries: number;

  constructor(options: { canvasFactory?: typeof createCanvas; maxEntries?: number } = {}) {
    this.canvasFactory = options.canvasFactory ?? createCanvas;
    this.maxEntries = options.maxEntries ?? DEFAULT_SHEET_CACHE_LIMIT;
  }

  private sourceId(source: SpriteImage): number {
    let id = this.sourceIds.get(source);
    if (id === undefined) {
      id = this.nextSourceId++;
      this.sourceIds.set(source, id);
    }
    return id;
  }

  getSheet(
    baseSheet: SpriteImage,
    species: PetSpecies,
    variant: string | null | undefined,
  ): SpriteImage {
    const coat = resolvePetCoat(species, variant);
    if (coat.isBaseArt) return baseSheet;

    const key = `${species}|${coat.id}|src:${this.sourceId(baseSheet)}`;
    const existing = this.entries.get(key);
    if (existing && existing.source === baseSheet) {
      setLru(this.entries, key, existing, this.maxEntries);
      return existing.sheet;
    }

    const width = PET_NB3_CELL_WIDTH * PET_NB3_SHEET_COLS;
    const height = PET_NB3_CELL_HEIGHT * PET_NB3_SHEET_ROWS;
    const canvas = this.canvasFactory(width, height);
    const ctx = getPixelContext(canvas);
    if (
      !canvas ||
      !ctx ||
      typeof ctx.getImageData !== 'function' ||
      typeof ctx.putImageData !== 'function'
    ) {
      return baseSheet;
    }

    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(baseSheet, 0, 0, width, height);

    try {
      const img = ctx.getImageData(0, 0, width, height);
      recolorNb3PetPixels(img.data, width, height, species, coat.id);
      ctx.putImageData(img, 0, 0);
    } catch {
      return baseSheet;
    }

    setLru(this.entries, key, { source: baseSheet, sheet: canvas }, this.maxEntries);
    return canvas;
  }

  clear(): void {
    this.entries.clear();
  }
}

// --- Preview 128x128 Data-URL Cache (for Nb3PetPreview) ---------------------

const petPreviewUrlCache = new Map<string, string>();
const petSheetPromiseCache = new Map<string, Promise<SpriteImage | null>>();
const petSheetLoadedCache = new Map<string, SpriteImage>();
let petCacheEpoch = 0;

function loadPetSheetByUrl(
  url: string,
  loader: ImageLoader = loadImage,
): Promise<SpriteImage | null> {
  const loaded = petSheetLoadedCache.get(url);
  if (loaded) return Promise.resolve(loaded);
  const existing = petSheetPromiseCache.get(url);
  if (existing) return existing;
  const epoch = petCacheEpoch;
  const pending = loader(url)
    .then((img) => {
      if (epoch !== petCacheEpoch) return null;
      if (!isValidPetNb3Sheet(img)) {
        if (petSheetPromiseCache.get(url) === pending) petSheetPromiseCache.delete(url);
        return null;
      }
      petSheetLoadedCache.set(url, img);
      return img;
    })
    .catch(() => {
      if (epoch === petCacheEpoch && petSheetPromiseCache.get(url) === pending) {
        petSheetPromiseCache.delete(url);
      }
      return null;
    });
  petSheetPromiseCache.set(url, pending);
  return pending;
}

function renderPetCellDataUrl(
  baseSheet: SpriteImage,
  species: PetSpecies,
  coatId: string,
  pose: Nb3PetPreviewPose,
): string | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = PET_NB3_CELL_WIDTH;
  canvas.height = PET_NB3_CELL_HEIGHT;
  const ctx = getPixelContext(canvas);
  if (!ctx || typeof ctx.getImageData !== 'function' || typeof ctx.putImageData !== 'function') {
    return null;
  }

  const col = pose === 'rest' ? PET_NB3_SHEET_COLS - 1 : 0;
  const sx = col * PET_NB3_CELL_WIDTH;

  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, PET_NB3_CELL_WIDTH, PET_NB3_CELL_HEIGHT);
  ctx.drawImage(
    baseSheet,
    sx,
    0,
    PET_NB3_CELL_WIDTH,
    PET_NB3_CELL_HEIGHT,
    0,
    0,
    PET_NB3_CELL_WIDTH,
    PET_NB3_CELL_HEIGHT,
  );

  try {
    const img = ctx.getImageData(0, 0, PET_NB3_CELL_WIDTH, PET_NB3_CELL_HEIGHT);
    recolorNb3PetPixels(img.data, PET_NB3_CELL_WIDTH, PET_NB3_CELL_HEIGHT, species, coatId);
    ctx.putImageData(img, 0, 0);
  } catch {
    return null;
  }

  try {
    const dataUrl = canvas.toDataURL('image/png');
    return dataUrl.startsWith('data:image/png') ? dataUrl : null;
  } catch {
    return null;
  }
}

/**
 * Synchronous preview cache peek for `Nb3PetPreview`.
 * Returns `null` for `isBaseArt` coats (so the raw PNG CSS crop renders directly)
 * or when the base species sheet has not finished decoding yet.
 */
export function peekNb3PetPreviewDataUrl(
  species: PetSpecies,
  variant: string | null | undefined,
  pose: Nb3PetPreviewPose = 'idle',
): string | null {
  const coat = resolvePetCoat(species, variant);
  if (coat.isBaseArt) return null;

  const key = `${species}|${coat.id}|${pose}`;
  const hit = petPreviewUrlCache.get(key);
  if (hit) {
    setLru(petPreviewUrlCache, key, hit, PREVIEW_CACHE_LIMIT);
    return hit;
  }

  const sheetUrl = resolvePetSheetUrl(species, coat.id);
  if (!sheetUrl) return null;
  const loadedSheet = petSheetLoadedCache.get(sheetUrl);
  if (!loadedSheet) return null;

  const dataUrl = renderPetCellDataUrl(loadedSheet, species, coat.id, pose);
  if (!dataUrl) return null;
  setLru(petPreviewUrlCache, key, dataUrl, PREVIEW_CACHE_LIMIT);
  return dataUrl;
}

/**
 * Loads the species base PNG sheet if needed and renders (or returns cached)
 * a `128 × 128` recolored PNG data URL for `Nb3PetPreview`.
 * Returns `null` for `isBaseArt` coats.
 */
export async function getNb3PetPreviewDataUrl(
  species: PetSpecies,
  variant: string | null | undefined,
  pose: Nb3PetPreviewPose = 'idle',
  loader: ImageLoader = loadImage,
): Promise<string | null> {
  const coat = resolvePetCoat(species, variant);
  if (coat.isBaseArt) return null;

  const key = `${species}|${coat.id}|${pose}`;
  const cached = petPreviewUrlCache.get(key);
  if (cached) {
    setLru(petPreviewUrlCache, key, cached, PREVIEW_CACHE_LIMIT);
    return cached;
  }

  const sheetUrl = resolvePetSheetUrl(species, coat.id);
  if (!sheetUrl) return null;

  const epoch = petCacheEpoch;
  const sheet = await loadPetSheetByUrl(sheetUrl, loader);
  if (!sheet) return null;

  const dataUrl = renderPetCellDataUrl(sheet, species, coat.id, pose);
  if (!dataUrl) return null;

  if (epoch === petCacheEpoch) {
    setLru(petPreviewUrlCache, key, dataUrl, PREVIEW_CACHE_LIMIT);
  }
  return dataUrl;
}

/** Clears the preview data-URL and decoded pet sheet caches (used by tests). */
export function clearNb3PetPreviewCache(): void {
  petCacheEpoch += 1;
  petPreviewUrlCache.clear();
  petSheetPromiseCache.clear();
  petSheetLoadedCache.clear();
}
