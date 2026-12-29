import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getWardrobeCatalog,
  WARDROBE_COMPOSITE_ORDER,
  type WardrobeCatalog,
} from '@/data/wardrobeCatalog';
import { tileToWorldCenter } from '../isoMath';
import {
  clearNb3PreviewCache,
  compositeNb3LayerBuffers,
  DEFAULT_NB3_SHEET_CACHE_LIMIT,
  getNb3PreviewDataUrl,
  nb3OutfitCacheKey,
  Nb3OutfitSheetCache,
  peekNb3FallbackPreviewDataUrl,
  peekNb3PreviewDataUrl,
  resolveNb3OutfitLayerUrls,
  resolveNb3RecolorPalette,
} from '../nb3OutfitRecolor';
import {
  NB3_CELL_HEIGHT,
  NB3_CELL_WIDTH,
  NB3_FEMALE_SHEET_URL,
  NB3_MALE_SHEET_URL,
  NB3_SHEET_COLS,
  NB3_SHEET_ROWS,
  type SpriteImage,
} from '../paperDoll';
import { IsoRenderer } from '../renderer';
import type { OutfitConfig, WorldSceneState } from '../types';

const SHEET_W = NB3_CELL_WIDTH * NB3_SHEET_COLS;
const SHEET_H = NB3_CELL_HEIGHT * NB3_SHEET_ROWS;

function pxIndex(width: number, x: number, y: number): number {
  return (y * width + x) * 4;
}

function setPixel(
  buf: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
  rgba: readonly [number, number, number, number],
): void {
  const i = pxIndex(width, x, y);
  buf[i] = rgba[0];
  buf[i + 1] = rgba[1];
  buf[i + 2] = rgba[2];
  buf[i + 3] = rgba[3];
}

function getPixel(
  buf: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
): [number, number, number, number] {
  const i = pxIndex(width, x, y);
  return [buf[i]!, buf[i + 1]!, buf[i + 2]!, buf[i + 3]!];
}

/**
 * Builds a minimal 96x144 cell 0,0 buffer with synthetic NB3-classifiable pixels:
 *   - skin face at (48, 36)
 *   - crown hair at (48, 16)
 *   - long chest hair overlapping top at (35, 58)
 *   - top torso at (48, 65) and waist overlap at (48, 90)
 *   - bottom legs at (48, 105), waist overlap at (48, 90), and ankle overlap at (48, 125)
 *   - shoe at (48, 130)
 */
function makeSyntheticHairBaseCell(): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(NB3_CELL_WIDTH * NB3_CELL_HEIGHT * 4);
  // Male skin peach (H~24, S~0.66, L~0.76)
  setPixel(buf, NB3_CELL_WIDTH, 48, 36, [235, 185, 152, 255]);
  // Male brown hair (H~18, S~0.35, L~0.35)
  const brownHair: readonly [number, number, number, number] = [120, 78, 58, 255];
  setPixel(buf, NB3_CELL_WIDTH, 48, 16, brownHair);
  setPixel(buf, NB3_CELL_WIDTH, 35, 58, brownHair);
  // Male steel-blue overshirt top (H~210, S~0.28, L~0.46)
  const blueTop: readonly [number, number, number, number] = [85, 117, 150, 255];
  setPixel(buf, NB3_CELL_WIDTH, 48, 65, blueTop);
  setPixel(buf, NB3_CELL_WIDTH, 48, 90, blueTop);
  // Male khaki bottom (H~30, S~0.36, L~0.50)
  const khakiBottom: readonly [number, number, number, number] = [173, 128, 82, 255];
  setPixel(buf, NB3_CELL_WIDTH, 48, 105, khakiBottom);
  setPixel(buf, NB3_CELL_WIDTH, 48, 125, khakiBottom);
  // White shoe (classified as 'none')
  setPixel(buf, NB3_CELL_WIDTH, 48, 130, [235, 232, 228, 255]);
  return buf;
}

function makeLayerCatalog(overrides: {
  topUrl?: string;
  bottomUrl?: string;
  accessoryUrl?: string;
  hairFrontUrl?: string;
}): WardrobeCatalog {
  const base = structuredClone(getWardrobeCatalog());
  const top = base.items.find((i) => i.slot === 'top' && i.id === 'sage-knit')!;
  // The synthetic garments show no skin, so they have no skin masks either.
  delete top.skinMaskSheets;
  if (overrides.topUrl) top.sheets.male = overrides.topUrl;
  const bottom = base.items.find((i) => i.slot === 'bottom' && i.id === 'charcoal-trousers')!;
  delete bottom.skinMaskSheets;
  if (overrides.bottomUrl) bottom.sheets.male = overrides.bottomUrl;
  const acc = base.items.find((i) => i.slot === 'accessory' && i.id === 'beret')!;
  if (overrides.accessoryUrl) acc.sheets.male = overrides.accessoryUrl;
  const hair = base.items.find((i) => i.slot === 'hair' && i.id === 'wavy-long')!;
  if (overrides.hairFrontUrl) hair.hairFrontSheets = { male: overrides.hairFrontUrl };
  return base;
}

afterEach(() => {
  clearNb3PreviewCache();
  vi.unstubAllGlobals();
});

describe('NB3 layered compositor order, hair-front restoration & fallback', () => {
  it('applies all 6 layers in exact WARDROBE_COMPOSITE_ORDER and resolves overlaps deterministically', () => {
    expect(WARDROBE_COMPOSITE_ORDER).toEqual([
      'hairBase',
      'bottom',
      'top',
      'shoes',
      'hairFront',
      'accessory',
    ]);

    const hairBase = makeSyntheticHairBaseCell();
    const bottom = new Uint8ClampedArray(NB3_CELL_WIDTH * NB3_CELL_HEIGHT * 4);
    const top = new Uint8ClampedArray(NB3_CELL_WIDTH * NB3_CELL_HEIGHT * 4);
    const shoes = new Uint8ClampedArray(NB3_CELL_WIDTH * NB3_CELL_HEIGHT * 4);
    const hairFront = new Uint8ClampedArray(NB3_CELL_WIDTH * NB3_CELL_HEIGHT * 4);
    const accessory = new Uint8ClampedArray(NB3_CELL_WIDTH * NB3_CELL_HEIGHT * 4);

    const BOTTOM_RGBA: readonly [number, number, number, number] = [40, 60, 120, 255];
    const TOP_RGBA: readonly [number, number, number, number] = [190, 50, 70, 255];
    const SHOES_RGBA: readonly [number, number, number, number] = [30, 150, 90, 255];
    const ACC_RGBA: readonly [number, number, number, number] = [240, 200, 30, 255];

    // Bottom covers waist (48,90), leg (48,105), and ankle (48,125)
    setPixel(bottom, NB3_CELL_WIDTH, 48, 90, BOTTOM_RGBA);
    setPixel(bottom, NB3_CELL_WIDTH, 48, 105, BOTTOM_RGBA);
    setPixel(bottom, NB3_CELL_WIDTH, 48, 125, BOTTOM_RGBA);

    // Top covers chest hair overlap (35,58), torso (48,65), and waist overlap (48,90)
    setPixel(top, NB3_CELL_WIDTH, 35, 58, TOP_RGBA);
    setPixel(top, NB3_CELL_WIDTH, 48, 65, TOP_RGBA);
    setPixel(top, NB3_CELL_WIDTH, 48, 90, TOP_RGBA);

    // Shoes cover ankle overlap (48,125) and shoe (48,130)
    setPixel(shoes, NB3_CELL_WIDTH, 48, 125, SHOES_RGBA);
    setPixel(shoes, NB3_CELL_WIDTH, 48, 130, SHOES_RGBA);

    // hairFront alpha matte at chest hair overlap (35,58) — note raw RGB in matte is intentionally
    // un-recolored brown; compositor MUST take pixels from recolored hairBase!
    setPixel(hairFront, NB3_CELL_WIDTH, 35, 58, [120, 78, 58, 255]);

    // Accessory sits over crown (48,16) and also overlaps chest pixel (48,65)
    setPixel(accessory, NB3_CELL_WIDTH, 48, 16, ACC_RGBA);
    setPixel(accessory, NB3_CELL_WIDTH, 48, 65, ACC_RGBA);

    const palette = resolveNb3RecolorPalette({
      presentation: 'male',
      skinTone: 'deep-espresso',
      hairStyle: 'wavy-long',
      hairColor: 'honey-blonde',
      top: 'sage-knit',
      bottom: 'charcoal-trousers',
      accessory: 'beret',
    });

    const result = compositeNb3LayerBuffers(
      { hairBase, bottom, top, shoes, hairFront, accessory },
      NB3_CELL_WIDTH,
      NB3_CELL_HEIGHT,
      palette,
    );

    expect(result.appliedLayers).toEqual([
      'hairBase',
      'bottom',
      'top',
      'shoes',
      'hairFront',
      'accessory',
    ]);
    expect(result.usedProceduralAccessory).toBe(false);

    // 1. hairBase skin recolored to deep-espresso (darker than original [235,185,152])
    const skinOut = getPixel(result.data, NB3_CELL_WIDTH, 48, 36);
    expect(skinOut[0]).toBeLessThan(160);
    expect(skinOut[3]).toBe(255);

    // 2. bottom wins over hairBase at leg (48,105) with exact NB3 painted color (no recolor)
    expect(getPixel(result.data, NB3_CELL_WIDTH, 48, 105)).toEqual([...BOTTOM_RGBA]);

    // 3. top wins over bottom at waist overlap (48,90) with exact NB3 painted color
    expect(getPixel(result.data, NB3_CELL_WIDTH, 48, 90)).toEqual([...TOP_RGBA]);

    // 4. shoes win over bottom at ankle overlap (48,125) and shoe (48,130)
    expect(getPixel(result.data, NB3_CELL_WIDTH, 48, 125)).toEqual([...SHOES_RGBA]);
    expect(getPixel(result.data, NB3_CELL_WIDTH, 48, 130)).toEqual([...SHOES_RGBA]);

    // 5. hairFront restores RECOLORED honey-blonde hair over top at (35,58) — NOT red top, NOT un-recolored brown!
    const chestHairOut = getPixel(result.data, NB3_CELL_WIDTH, 35, 58);
    expect(chestHairOut).not.toEqual([...TOP_RGBA]);
    expect(chestHairOut).not.toEqual([120, 78, 58, 255]);
    // Honey-blonde (#C79B59) is much brighter/warmer than original brown [120,78,58]
    expect(chestHairOut[0]).toBeGreaterThan(150);
    expect(chestHairOut[1]).toBeGreaterThan(110);
    expect(chestHairOut[3]).toBe(255);

    // 6. accessory wins on top of hairBase crown (48,16) and top torso (48,65)
    expect(getPixel(result.data, NB3_CELL_WIDTH, 48, 16)).toEqual([...ACC_RGBA]);
    expect(getPixel(result.data, NB3_CELL_WIDTH, 48, 65)).toEqual([...ACC_RGBA]);
  });

  it('recolors top/bottom ONLY when their NB3 patch is missing and falls back to procedural accessories', () => {
    const hairBase = makeSyntheticHairBaseCell();
    const palette = resolveNb3RecolorPalette({
      presentation: 'male',
      skinTone: 'porcelain',
      hairStyle: 'soft-bob',
      hairColor: 'ash-sage',
      top: 'terracotta-hoodie',
      bottom: 'indigo-jeans',
      accessory: 'beret',
    });

    // Case A: No NB3 patches at all -> top & bottom both recolored, procedural accessory requested
    const fullFallback = compositeNb3LayerBuffers(
      { hairBase },
      NB3_CELL_WIDTH,
      NB3_CELL_HEIGHT,
      palette,
    );
    expect(fullFallback.appliedLayers).toEqual(['hairBase']);
    expect(fullFallback.usedProceduralAccessory).toBe(true);
    // Original blue top [85,117,150] was recolored toward terracotta (R > B)
    const fallbackTop = getPixel(fullFallback.data, NB3_CELL_WIDTH, 48, 65);
    expect(fallbackTop[0]).toBeGreaterThan(fallbackTop[2]);
    // Original khaki bottom [173,128,82] was recolored toward indigo (B > R)
    const fallbackBottom = getPixel(fullFallback.data, NB3_CELL_WIDTH, 48, 105);
    expect(fallbackBottom[2]).toBeGreaterThan(fallbackBottom[0]);

    // Case B: Top patch present (only on pixel 48,90), bottom absent -> top recolor skipped on hairBase (48,65 stays original blue), bottom STILL recolored!
    const partialTop = new Uint8ClampedArray(NB3_CELL_WIDTH * NB3_CELL_HEIGHT * 4);
    setPixel(partialTop, NB3_CELL_WIDTH, 48, 90, [10, 220, 30, 255]);
    const withTopOnly = compositeNb3LayerBuffers(
      { hairBase, top: partialTop },
      NB3_CELL_WIDTH,
      NB3_CELL_HEIGHT,
      palette,
    );
    expect(withTopOnly.appliedLayers).toEqual(['hairBase', 'top']);
    expect(withTopOnly.usedProceduralAccessory).toBe(true);
    // Uncovered hairBase top pixel (48,65) is erased because the NB3 top patch owns the top
    // region (erase-before-paste), so the painted garment can never show around the patch.
    expect(getPixel(withTopOnly.data, NB3_CELL_WIDTH, 48, 65)).toEqual([0, 0, 0, 0]);
    // Covered top pixel (48,90) shows exact NB3 top patch color
    expect(getPixel(withTopOnly.data, NB3_CELL_WIDTH, 48, 90)).toEqual([10, 220, 30, 255]);
    // Bottom still recolored to indigo because no bottom patch was supplied
    const stillRecoloredBottom = getPixel(withTopOnly.data, NB3_CELL_WIDTH, 48, 105);
    expect(stillRecoloredBottom[2]).toBeGreaterThan(stillRecoloredBottom[0]);
  });

  it('skips drawNb3Accessories when an NB3 accessory sheet is loaded in Nb3OutfitSheetCache', () => {
    const baseSheet = { src: 'base', width: SHEET_W, height: SHEET_H } as unknown as SpriteImage;
    const accSheet = { src: 'acc', width: SHEET_W, height: SHEET_H } as unknown as SpriteImage;

    const fillSpies: ReturnType<typeof vi.fn>[] = [];
    const canvasFactory = (width: number, height: number) => {
      const pixels = new Uint8ClampedArray(width * height * 4);
      const fill = vi.fn();
      fillSpies.push(fill);
      const noop = () => {};
      const ctx = {
        imageSmoothingEnabled: false,
        clearRect: () => pixels.fill(0),
        drawImage: (img: { src?: string }) => {
          if (img.src === 'base') {
            pixels.fill(0);
            setPixel(pixels, width, 48, 36, [235, 185, 152, 255]);
          } else if (img.src === 'acc') {
            pixels.fill(0);
            setPixel(pixels, width, 48, 16, [240, 200, 30, 255]);
          }
        },
        getImageData: () => ({ data: new Uint8ClampedArray(pixels), width, height }),
        putImageData: (img: { data: Uint8ClampedArray }) => pixels.set(img.data),
        save: noop,
        restore: noop,
        translate: noop,
        rotate: noop,
        beginPath: noop,
        moveTo: noop,
        lineTo: noop,
        ellipse: noop,
        stroke: noop,
        fill,
      };
      return { width, height, getContext: () => ctx } as unknown as HTMLCanvasElement;
    };

    const cache = new Nb3OutfitSheetCache({ canvasFactory });
    const outfit = { presentation: 'male' as const, accessory: 'beret' };

    // Without NB3 accessory layer -> procedural beret draws (ctx.fill called)
    cache.getSheet(baseSheet, outfit);
    const proceduralCalls = fillSpies.reduce((sum, fn) => sum + fn.mock.calls.length, 0);
    expect(proceduralCalls).toBeGreaterThan(0);

    // With NB3 accessory layer -> procedural beret is skipped
    fillSpies.length = 0;
    cache.getSheet(baseSheet, outfit, { accessory: accSheet });
    const layeredCalls = fillSpies.reduce((sum, fn) => sum + fn.mock.calls.length, 0);
    expect(layeredCalls).toBe(0);
  });
});

describe('NB3 offscreen cache keying & LRU capacity', () => {
  it('produces distinct cache keys for different top/bottom/accessory/shoes IDs even with identical palette hexes', () => {
    const sharedPalette = {
      skin: '#EFC9AC',
      hair: '#38251F',
      top: '#5B9E8D',
      pants: '#3B3635',
      accessory: '#8E4A49',
      hat: '#8E4A49',
    };
    const base = {
      presentation: 'female' as const,
      skinTone: 'warm-ivory',
      hairStyle: 'soft-bob',
      hairColor: 'espresso',
      top: 'sage-knit',
      bottom: 'charcoal-trousers',
      shoes: 'default-boots',
      accessory: 'scarf',
      palette: sharedPalette,
    };

    const diffTop = { ...base, top: 'creative-tunic' };
    const diffBottom = { ...base, bottom: 'formal-slacks' };
    const diffAccessory = { ...base, accessory: 'round-glasses' };
    const diffShoes = { ...base, shoes: 'sport-sneakers' };

    const keys = [
      nb3OutfitCacheKey(base),
      nb3OutfitCacheKey(diffTop),
      nb3OutfitCacheKey(diffBottom),
      nb3OutfitCacheKey(diffAccessory),
      nb3OutfitCacheKey(diffShoes),
    ];
    expect(new Set(keys).size).toBe(5);

    // Loaded layers also distinguish cache keys cleanly
    const withTopLoaded = nb3OutfitCacheKey(base, undefined, { top: 'top-sheet-v1' });
    const withTopAndBottom = nb3OutfitCacheKey(base, undefined, {
      top: 'top-sheet-v1',
      bottom: 'bottom-sheet-v1',
    });
    expect(withTopLoaded).not.toBe(nb3OutfitCacheKey(base));
    expect(withTopAndBottom).not.toBe(withTopLoaded);
  });

  it('hits cache for identical outfits, separates distinct item IDs with identical colors, and supports 32 entries', () => {
    expect(DEFAULT_NB3_SHEET_CACHE_LIMIT).toBeGreaterThanOrEqual(32);

    let allocs = 0;
    const canvasFactory = (width: number, height: number) => {
      const id = ++allocs;
      const pixels = new Uint8ClampedArray(width * height * 4);
      const ctx = {
        imageSmoothingEnabled: false,
        clearRect: () => pixels.fill(0),
        drawImage: () => {
          pixels[3] = 255;
        },
        getImageData: () => ({ data: new Uint8ClampedArray(pixels), width, height }),
        putImageData: (img: { data: Uint8ClampedArray }) => pixels.set(img.data),
      };
      return { id, width, height, getContext: () => ctx } as unknown as HTMLCanvasElement;
    };

    const cache = new Nb3OutfitSheetCache({ canvasFactory });
    const baseSheet = { src: 'base', width: SHEET_W, height: SHEET_H } as unknown as SpriteImage;
    const topSheet = { src: 'top-a', width: SHEET_W, height: SHEET_H } as unknown as SpriteImage;

    const outfitA = {
      presentation: 'male' as const,
      top: 'sage-knit',
      bottom: 'charcoal-trousers',
      accessory: 'none',
      palette: { top: '#5B9E8D', pants: '#3B3635' },
    };
    const outfitB = {
      ...outfitA,
      top: 'other-top-same-color',
    };

    const sheetA1 = cache.getSheet(baseSheet, outfitA);
    const sheetA2 = cache.getSheet(baseSheet, outfitA);
    expect(sheetA2).toBe(sheetA1); // Exact cache hit

    const sheetB = cache.getSheet(baseSheet, outfitB);
    expect(sheetB).not.toBe(sheetA1); // Distinct top ID -> distinct cached sheet

    // Adding a loaded top layer sheet invalidates/upgrades cleanly into a new entry
    const sheetALayered = cache.getSheet(baseSheet, outfitA, { top: topSheet });
    expect(sheetALayered).not.toBe(sheetA1);
    expect(cache.getSheet(baseSheet, outfitA, { top: topSheet })).toBe(sheetALayered);

    // Fill 32 distinct outfits and verify all 32 remain cached without eviction
    cache.clear();
    const sheets: SpriteImage[] = [];
    for (let i = 0; i < 32; i++) {
      sheets.push(
        cache.getSheet(baseSheet, {
          presentation: 'male',
          top: `top-${i}`,
          bottom: 'charcoal-trousers',
          accessory: 'none',
        }),
      );
    }
    expect(cache.size).toBe(32);
    expect(
      cache.getSheet(baseSheet, {
        presentation: 'male',
        top: 'top-0',
        bottom: 'charcoal-trousers',
        accessory: 'none',
      }),
    ).toBe(sheets[0]);
  });
});

describe('lazy-loading NB3 layers in IsoRenderer and getNb3PreviewDataUrl', () => {
  it('IsoRenderer lazy-loads catalog NB3 layers and upgrades automatically once loaded', async () => {
    const topUrl = '/assets/characters/wardrobe/male_top_sage-knit_nb3_4x3.png';
    const customCatalog = makeLayerCatalog({ topUrl });

    const baseSheet = { src: NB3_MALE_SHEET_URL, width: SHEET_W, height: SHEET_H } as unknown as SpriteImage;
    const topSheet = { src: topUrl, width: SHEET_W, height: SHEET_H } as unknown as SpriteImage;

    let resolveTop!: (img: SpriteImage) => void;
    const topPromise = new Promise<SpriteImage>((resolve) => {
      resolveTop = resolve;
    });

    const requestedUrls: string[] = [];
    const imageLoader = vi.fn((url: string) => {
      requestedUrls.push(url);
      if (url === topUrl) return topPromise;
      if (url === NB3_MALE_SHEET_URL || url === NB3_FEMALE_SHEET_URL) {
        return Promise.resolve(baseSheet);
      }
      return Promise.resolve({ src: url, width: 64, height: 64 } as unknown as HTMLImageElement);
    });

    const canvasFactory = (width: number, height: number) => {
      const pixels = new Uint8ClampedArray(width * height * 4);
      const ctx = {
        imageSmoothingEnabled: false,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        clearRect: () => pixels.fill(0),
        save: vi.fn(),
        restore: vi.fn(),
        translate: vi.fn(),
        scale: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        closePath: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        fillRect: vi.fn(),
        drawImage: vi.fn((img: { src?: string }) => {
          if (img.src === NB3_MALE_SHEET_URL) {
            setPixel(pixels, width, 48, 65, [85, 117, 150, 255]);
          } else if (img.src === topUrl) {
            setPixel(pixels, width, 48, 65, [210, 40, 90, 255]);
          }
        }),
        getImageData: () => ({ data: new Uint8ClampedArray(pixels), width, height }),
        putImageData: (img: { data: Uint8ClampedArray }) => pixels.set(img.data),
      };
      return {
        width,
        height,
        peekTopPixel: () => getPixel(pixels, width, 48, 65),
        getContext: () => ctx,
      } as unknown as HTMLCanvasElement;
    };

    const drawnSheets: Array<{
      width?: number;
      height?: number;
      peekTopPixel?: () => [number, number, number, number];
    }> = [];
    const mainCtx = {
      imageSmoothingEnabled: true,
      setTransform: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      drawImage: vi.fn(
        (img: {
          width?: number;
          height?: number;
          peekTopPixel?: () => [number, number, number, number];
        }) => {
          if (img.peekTopPixel && img.width === SHEET_W && img.height === SHEET_H) {
            drawnSheets.push(img);
          }
        },
      ),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      ellipse: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      fillStyle: '',
    };
    const canvas = {
      clientWidth: 400,
      clientHeight: 300,
      getContext: () => mainCtx,
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const outfit: OutfitConfig = {
      presentation: 'male',
      body: 'body_studio64_neutral',
      skin: 'warm-ivory',
      hair: 'messy-crop',
      top: 'sage-knit',
      pants: 'charcoal-trousers',
      shoes: 'atrium-loafers',
      hat: null,
    };
    const scene: WorldSceneState = {
      hubId: 'wardrobe-layers-test',
      gridWidth: 4,
      gridHeight: 4,
      floorHeightmap: Array.from({ length: 4 }, () => Array(4).fill(0)),
      stairs: [],
      furniture: [],
      pets: [],
      players: [
        {
          id: 'p1',
          displayName: 'You',
          isLocal: true,
          position: tileToWorldCenter(2, 2, 0),
          velocity: { vx: 0, vy: 0 },
          action: 'idle',
          facing: 'SE',
          animPhaseOffset: 0,
          outfit,
        },
      ],
    };

    const renderer = new IsoRenderer(canvas, scene, {
      imageLoader,
      canvasFactory,
      wardrobeCatalog: customCatalog,
    });
    await Promise.resolve();
    drawnSheets.length = 0;

    // Frame 1: top layer is pending -> lazy-load triggered and fallback recolored sheet rendered
    renderer.renderFrame(16);
    expect(requestedUrls).toContain(topUrl);
    expect(drawnSheets).toHaveLength(1);
    const frame1TopPixel = drawnSheets[0]!.peekTopPixel!();
    expect(frame1TopPixel).not.toEqual([210, 40, 90, 255]);

    // Frame 2: top layer resolves -> compositor upgrades automatically to NB3 top patch pixel!
    resolveTop(topSheet);
    await Promise.resolve();
    drawnSheets.length = 0;

    renderer.renderFrame(32);
    expect(drawnSheets).toHaveLength(1);
    expect(drawnSheets[0]!.peekTopPixel!()).toEqual([210, 40, 90, 255]);

    renderer.destroy();
  });

  it('IsoRenderer falls back cleanly to recolored hairBase when a catalog layer fails to load', async () => {
    const failingTopUrl = '/assets/characters/wardrobe/male_top_missing_nb3_4x3.png';
    const customCatalog = makeLayerCatalog({ topUrl: failingTopUrl });
    const baseSheet = { src: NB3_MALE_SHEET_URL, width: SHEET_W, height: SHEET_H } as unknown as SpriteImage;

    const imageLoader = vi.fn((url: string) => {
      if (url === failingTopUrl) return Promise.reject(new Error('404 not found'));
      if (url === NB3_MALE_SHEET_URL || url === NB3_FEMALE_SHEET_URL) {
        return Promise.resolve(baseSheet);
      }
      return Promise.resolve({ src: url, width: 64, height: 64 } as unknown as HTMLImageElement);
    });

    const canvasFactory = (width: number, height: number) => {
      const pixels = new Uint8ClampedArray(width * height * 4);
      const ctx = {
        imageSmoothingEnabled: false,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        clearRect: () => pixels.fill(0),
        save: vi.fn(),
        restore: vi.fn(),
        translate: vi.fn(),
        scale: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        closePath: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        fillRect: vi.fn(),
        drawImage: vi.fn((img: { src?: string }) => {
          if (img.src === NB3_MALE_SHEET_URL) {
            setPixel(pixels, width, 48, 65, [85, 117, 150, 255]);
          }
        }),
        getImageData: () => ({ data: new Uint8ClampedArray(pixels), width, height }),
        putImageData: (img: { data: Uint8ClampedArray }) => pixels.set(img.data),
      };
      return {
        width,
        height,
        peekTopPixel: () => getPixel(pixels, width, 48, 65),
        getContext: () => ctx,
      } as unknown as HTMLCanvasElement;
    };

    const drawnSheets: Array<{
      width?: number;
      height?: number;
      peekTopPixel?: () => [number, number, number, number];
    }> = [];
    const mainCtx = {
      imageSmoothingEnabled: true,
      setTransform: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      drawImage: vi.fn(
        (img: {
          width?: number;
          height?: number;
          peekTopPixel?: () => [number, number, number, number];
        }) => {
          if (img.peekTopPixel && img.width === SHEET_W && img.height === SHEET_H) {
            drawnSheets.push(img);
          }
        },
      ),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      ellipse: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      fillStyle: '',
    };
    const canvas = {
      clientWidth: 400,
      clientHeight: 300,
      getContext: () => mainCtx,
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const scene: WorldSceneState = {
      hubId: 'wardrobe-layers-fallback-test',
      gridWidth: 4,
      gridHeight: 4,
      floorHeightmap: Array.from({ length: 4 }, () => Array(4).fill(0)),
      stairs: [],
      furniture: [],
      pets: [],
      players: [
        {
          id: 'p1',
          displayName: 'You',
          isLocal: true,
          position: tileToWorldCenter(2, 2, 0),
          velocity: { vx: 0, vy: 0 },
          action: 'idle',
          facing: 'SE',
          animPhaseOffset: 0,
          outfit: {
            presentation: 'male',
            body: 'body_studio64_neutral',
            skin: 'warm-ivory',
            hair: 'messy-crop',
            top: 'sage-knit',
            pants: 'charcoal-trousers',
            shoes: 'atrium-loafers',
            hat: null,
          },
        },
      ],
    };

    const renderer = new IsoRenderer(canvas, scene, {
      imageLoader,
      canvasFactory,
      wardrobeCatalog: customCatalog,
    });
    await Promise.resolve();
    renderer.renderFrame(16);
    await Promise.resolve();
    drawnSheets.length = 0;

    // After the top sheet rejects, renderer still draws a valid recolored sheet (sage green G > R & G > B)
    renderer.renderFrame(32);
    expect(drawnSheets).toHaveLength(1);
    const recoloredTop = drawnSheets[0]!.peekTopPixel!();
    expect(recoloredTop[3]).toBe(255);
    expect(recoloredTop[1]).toBeGreaterThan(recoloredTop[0]);

    renderer.destroy();
  });

  it('getNb3PreviewDataUrl lazy-loads layers, falls back cleanly on layer failure without poisoning cache, and upgrades on retry', async () => {
    const topUrl = '/assets/characters/wardrobe/male_top_sage-knit_nb3_4x3.png';
    const hairFrontUrl = '/assets/characters/wardrobe/male_hair_front_wavy-long_nb3_4x3.png';
    const customCatalog = makeLayerCatalog({ topUrl, hairFrontUrl });

    const outfit = {
      presentation: 'male' as const,
      skinTone: 'warm-ivory',
      hairStyle: 'wavy-long',
      hairColor: 'honey-blonde',
      top: 'sage-knit',
      bottom: 'charcoal-trousers',
      accessory: 'none',
    };
    const urls = resolveNb3OutfitLayerUrls(outfit, 'male', customCatalog);
    expect(urls.top).toBe(topUrl);
    expect(urls.hairFront).toBe(hairFrontUrl);

    const renders: Uint8ClampedArray[] = [];
    vi.stubGlobal('document', {
      createElement: (tag: string) => {
        if (tag !== 'canvas') throw new Error(`Unexpected tag: ${tag}`);
        const pixels = new Uint8ClampedArray(NB3_CELL_WIDTH * NB3_CELL_HEIGHT * 4);
        const ctx = {
          imageSmoothingEnabled: false,
          clearRect: () => pixels.fill(0),
          drawImage: (img: { src?: string }) => {
            if (img.src === urls.hairBase) {
              pixels.set(makeSyntheticHairBaseCell());
            } else if (img.src === topUrl) {
              setPixel(pixels, NB3_CELL_WIDTH, 35, 58, [190, 50, 70, 255]);
              setPixel(pixels, NB3_CELL_WIDTH, 48, 65, [190, 50, 70, 255]);
            } else if (img.src === urls.bottom) {
              setPixel(pixels, NB3_CELL_WIDTH, 40, 105, [60, 60, 65, 255]);
            } else if (img.src === hairFrontUrl) {
              setPixel(pixels, NB3_CELL_WIDTH, 35, 58, [120, 78, 58, 255]);
            }
          },
          getImageData: () => ({ data: new Uint8ClampedArray(pixels), width: NB3_CELL_WIDTH, height: NB3_CELL_HEIGHT }),
          putImageData: (img: { data: Uint8ClampedArray }) => pixels.set(img.data),
        };
        return {
          width: NB3_CELL_WIDTH,
          height: NB3_CELL_HEIGHT,
          getContext: () => ctx,
          toDataURL: () => {
            const idx = renders.push(new Uint8ClampedArray(pixels)) - 1;
            return `data:image/png;base64,${idx}`;
          },
        };
      },
    });

    const mkSheet = (src: string) => ({ src, width: SHEET_W, height: SHEET_H }) as unknown as SpriteImage;

    // 1. Transient failure loading topUrl -> returns fallback render, does NOT cache under full key
    const failingTopLoader = vi.fn(async (url: string) => {
      if (url === topUrl) throw new Error('404 transient');
      return mkSheet(url);
    });
    const fallbackUrl = await getNb3PreviewDataUrl(outfit, 'male', failingTopLoader, {
      catalog: customCatalog,
    });
    expect(fallbackUrl).not.toBeNull();
    expect(peekNb3PreviewDataUrl(outfit, 'male', customCatalog)).toBeNull();
    // Hair base IS decoded, so fallback peek serves an immediate render while top is unloaded
    expect(peekNb3FallbackPreviewDataUrl(outfit, 'male', customCatalog)).not.toBeNull();

    // 2. Retry succeeds -> full layered composite rendered, hairFront preserved over top, and cached!
    const workingLoader = vi.fn(async (url: string) => mkSheet(url));
    const fullUrl = await getNb3PreviewDataUrl(outfit, 'male', workingLoader, {
      catalog: customCatalog,
    });
    expect(fullUrl).not.toBeNull();
    expect(fullUrl).not.toBe(fallbackUrl);
    expect(peekNb3PreviewDataUrl(outfit, 'male', customCatalog)).toBe(fullUrl);
    expect(peekNb3FallbackPreviewDataUrl(outfit, 'male', customCatalog)).toBeNull();

    const fullIdx = Number(/base64,(\d+)/.exec(fullUrl!)![1]);
    const finalPixels = renders[fullIdx]!;
    // Torso pixel (48,65) comes from NB3 top patch
    expect(getPixel(finalPixels, NB3_CELL_WIDTH, 48, 65)).toEqual([190, 50, 70, 255]);
    // Chest hair pixel (35,58) restored over top via hairFront matte in recolored honey-blonde!
    const hairPixel = getPixel(finalPixels, NB3_CELL_WIDTH, 35, 58);
    expect(hairPixel).not.toEqual([190, 50, 70, 255]);
    expect(hairPixel[0]).toBeGreaterThan(150);
  });

  it('getNb3PreviewDataUrl does not show a garment without its skin mask', async () => {
    const topUrl = '/assets/characters/wardrobe/male_top_sage-knit_nb3_4x3.png';
    const maskUrl = '/assets/characters/wardrobe/skin/male_top_sage-knit_nb3_4x3.png';
    const catalog = makeLayerCatalog({ topUrl });
    catalog.items.find((item) => item.id === 'sage-knit')!.skinMaskSheets = { male: maskUrl };
    const outfit = {
      presentation: 'male' as const,
      skinTone: 'deep-espresso',
      hairStyle: 'messy-crop',
      hairColor: 'espresso',
      top: 'sage-knit',
      bottom: 'charcoal-trousers',
      accessory: 'none',
    };
    const urls = resolveNb3OutfitLayerUrls(outfit, 'male', catalog);
    expect(urls.topSkin).toBe(maskUrl);

    const FABRIC = [60, 140, 120, 255] as const;
    const DONOR_HAND = [248, 196, 160, 255] as const;
    const renders: Uint8ClampedArray[] = [];
    vi.stubGlobal('document', {
      createElement: () => {
        const pixels = new Uint8ClampedArray(NB3_CELL_WIDTH * NB3_CELL_HEIGHT * 4);
        const ctx = {
          imageSmoothingEnabled: false,
          clearRect: () => pixels.fill(0),
          drawImage: (img: { src?: string }) => {
            if (img.src === urls.hairBase) pixels.set(makeSyntheticHairBaseCell());
            else if (img.src === topUrl) {
              setPixel(pixels, NB3_CELL_WIDTH, 48, 65, FABRIC);
              setPixel(pixels, NB3_CELL_WIDTH, 28, 95, DONOR_HAND);
            } else if (img.src === maskUrl) {
              setPixel(pixels, NB3_CELL_WIDTH, 28, 95, [255, 255, 255, 255]);
            } else setPixel(pixels, NB3_CELL_WIDTH, 40, 105, [60, 60, 65, 255]);
          },
          getImageData: () => ({ data: new Uint8ClampedArray(pixels) }),
          putImageData: (img: { data: Uint8ClampedArray }) => pixels.set(img.data),
        };
        return {
          getContext: () => ctx,
          toDataURL: () =>
            `data:image/png;base64,${renders.push(new Uint8ClampedArray(pixels)) - 1}`,
        };
      },
    });
    const rendered = (url: string | null) => renders[Number(url!.split(',')[1])]!;
    const sheet = (src: string) =>
      ({ src, width: SHEET_W, height: SHEET_H }) as unknown as SpriteImage;

    const withoutMask = await getNb3PreviewDataUrl(
      outfit,
      'male',
      async (url) => {
        if (url === maskUrl) throw new Error('404');
        return sheet(url);
      },
      { catalog },
    );
    const fallback = rendered(withoutMask);
    expect(getPixel(fallback, NB3_CELL_WIDTH, 48, 65)).not.toEqual([...FABRIC]);
    expect(getPixel(fallback, NB3_CELL_WIDTH, 28, 95)).not.toEqual([...DONOR_HAND]);
    expect(peekNb3PreviewDataUrl(outfit, 'male', catalog)).toBeNull();

    const complete = await getNb3PreviewDataUrl(outfit, 'male', async (url) => sheet(url), {
      catalog,
    });
    const dressed = rendered(complete);
    expect(getPixel(dressed, NB3_CELL_WIDTH, 48, 65)).toEqual([...FABRIC]);
    const hand = getPixel(dressed, NB3_CELL_WIDTH, 28, 95);
    expect(hand[0]).toBeLessThan(DONOR_HAND[0] - 60);
    expect(hand[3]).toBe(255);
  });
});
