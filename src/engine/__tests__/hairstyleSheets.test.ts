import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tileToWorldCenter } from '../isoMath';
import {
  classifyNb3Pixel,
  clearNb3PreviewCache,
  drawNb3Accessories,
  getNb3PreviewDataUrl,
  NB3_HAIR_STYLES,
  nb3OutfitCacheKey,
  Nb3OutfitSheetCache,
  peekNb3FallbackPreviewDataUrl,
  peekNb3PreviewDataUrl,
  recolorNb3Pixels,
  resolveNb3BaseSheetUrl,
  resolveNb3RecolorPalette,
  rgbToHsl,
} from '../nb3OutfitRecolor';
import {
  NB3_CELL_HEIGHT,
  NB3_CELL_WIDTH,
  NB3_FEMALE_SHEET_URL,
  NB3_MALE_SHEET_URL,
  NB3_SHEET_COLS,
  NB3_SHEET_ROWS,
  resolveNb3Presentation,
  type PixelContext,
  type SpriteImage,
} from '../paperDoll';
import { IsoRenderer } from '../renderer';
import type { AvatarPresentation, OutfitConfig, WorldSceneState } from '../types';
import { WARDROBE_CATALOG } from '@/store/worldStore';

const EXPECTED_WIDTH = NB3_CELL_WIDTH * NB3_SHEET_COLS;
const EXPECTED_HEIGHT = NB3_CELL_HEIGHT * NB3_SHEET_ROWS;

interface DecodedPng {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  data: Uint8ClampedArray;
}

/** Pure-Node 8-bit PNG decoder (IHDR + zlib IDAT + all 5 scanline filters). */
function decodePng(filePath: string): DecodedPng {
  const buf = readFileSync(filePath);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!buf.subarray(0, 8).equals(sig)) {
    throw new Error(`Invalid PNG signature: ${filePath}`);
  }

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks: Buffer[] = [];
  let offset = 8;

  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const payload = buf.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = payload.readUInt32BE(0);
      height = payload.readUInt32BE(4);
      bitDepth = payload[8]!;
      colorType = payload[9]!;
    } else if (type === 'IDAT') {
      idatChunks.push(payload);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }

  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 4;
  const raw = inflateSync(Buffer.concat(idatChunks));
  const stride = width * bpp;
  const recon = new Uint8Array(height * stride);

  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const srcStart = y * (stride + 1) + 1;
    const dstStart = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[srcStart + x]!;
      const a = x >= bpp ? recon[dstStart + x - bpp]! : 0;
      const b = y > 0 ? recon[dstStart - stride + x]! : 0;
      const c = x >= bpp && y > 0 ? recon[dstStart - stride + x - bpp]! : 0;
      let out = val;
      if (filter === 1) out = (val + a) & 255;
      else if (filter === 2) out = (val + b) & 255;
      else if (filter === 3) out = (val + ((a + b) >> 1)) & 255;
      else if (filter === 4) out = (val + paeth(a, b, c)) & 255;
      recon[dstStart + x] = out;
    }
  }

  const data = new Uint8ClampedArray(width * height * 4);
  if (bpp === 4) {
    data.set(recon);
  } else {
    for (let i = 0; i < width * height; i++) {
      data[i * 4] = recon[i * 3]!;
      data[i * 4 + 1] = recon[i * 3 + 1]!;
      data[i * 4 + 2] = recon[i * 3 + 2]!;
      data[i * 4 + 3] = 255;
    }
  }

  return { width, height, bitDepth, colorType, data };
}

function publicFilePath(url: string): string {
  return path.resolve(process.cwd(), 'public', url.replace(/^\/+/, ''));
}

afterEach(() => {
  clearNb3PreviewCache();
  vi.unstubAllGlobals();
});

describe('NB3 hairstyle sheet resolution & asset validation', () => {
  const presentations: readonly AvatarPresentation[] = ['female', 'male'];

  it('resolves all 7 hair styles × both presentations to 13 existing PNG files (2 base + 11 hair sheets, male short-curly falls back to male base)', () => {
    const catalogStyleIds = WARDROBE_CATALOG.hairStyles.map((item) => item.id);
    expect([...NB3_HAIR_STYLES]).toEqual(catalogStyleIds);
    expect(NB3_HAIR_STYLES).toHaveLength(7);

    const resolvedUrls = new Set<string>();
    let baseCount = 0;
    let hairSubdirCount = 0;

    for (const presentation of presentations) {
      for (const hairStyle of NB3_HAIR_STYLES) {
        const url = resolveNb3BaseSheetUrl(presentation, hairStyle);
        resolvedUrls.add(url);

        if (presentation === 'female' && hairStyle === 'soft-bob') {
          expect(url).toBe(NB3_FEMALE_SHEET_URL);
          baseCount += 1;
        } else if (
          presentation === 'male' &&
          (hairStyle === 'messy-crop' || hairStyle === 'short-curly')
        ) {
          expect(url).toBe(NB3_MALE_SHEET_URL);
          baseCount += 1;
        } else {
          expect(url).toBe(
            `/assets/characters/hair/${presentation}_${hairStyle.replaceAll('-', '_')}_nb3_4x3.png`,
          );
          hairSubdirCount += 1;
        }

        const diskPath = publicFilePath(url);
        expect(existsSync(diskPath), `Missing hairstyle PNG on disk: ${diskPath}`).toBe(true);
      }
    }

    expect(resolvedUrls.size).toBe(13);
    expect(baseCount).toBe(3);
    expect(hairSubdirCount).toBe(11);
  });

  it('falls back to the presentation base sheet for missing, unknown, or prototype-key hair styles', () => {
    for (const bad of [undefined, null, '', 'unknown-style', '__proto__', 'constructor', 'toString']) {
      expect(resolveNb3BaseSheetUrl('female', bad)).toBe(NB3_FEMALE_SHEET_URL);
      expect(resolveNb3BaseSheetUrl('male', bad)).toBe(NB3_MALE_SHEET_URL);
    }
  });

  const allSheetCases: Array<{ presentation: AvatarPresentation; hairStyle: string; url: string }> = [];
  for (const presentation of presentations) {
    for (const hairStyle of NB3_HAIR_STYLES) {
      allSheetCases.push({
        presentation,
        hairStyle,
        url: resolveNb3BaseSheetUrl(presentation, hairStyle),
      });
    }
  }

  it.each(allSheetCases)(
    'validates $presentation / $hairStyle PNG ($url) is 288x576 RGBA with 0 magenta fringe pixels and clean recoloring',
    ({ presentation, hairStyle, url }) => {
      const png = decodePng(publicFilePath(url));
      expect(png.width).toBe(EXPECTED_WIDTH);
      expect(png.height).toBe(EXPECTED_HEIGHT);
      expect(png.bitDepth).toBe(8);
      expect(png.colorType).toBe(6); // RGBA

      let magentaFringe = 0;
      const counts = { skin: 0, hair: 0, top: 0, bottom: 0, none: 0 };

      for (let py = 0; py < png.height; py++) {
        const row = Math.floor(py / NB3_CELL_HEIGHT);
        const ly = py % NB3_CELL_HEIGHT;
        for (let px = 0; px < png.width; px++) {
          const i = (py * png.width + px) * 4;
          const r = png.data[i]!;
          const g = png.data[i + 1]!;
          const b = png.data[i + 2]!;
          const a = png.data[i + 3]!;
          if (a === 0) continue;

          if (a > 20 && r > 200 && g < 80 && b > 200) {
            magentaFringe += 1;
          }

          const [h, s, l] = rgbToHsl(r, g, b);
          counts[classifyNb3Pixel(presentation, px % NB3_CELL_WIDTH, ly, row, h, s, l)] += 1;
        }
      }

      expect(magentaFringe).toBe(0);
      expect(counts.skin).toBeGreaterThan(2500);
      expect(counts.hair).toBeGreaterThan(6000);
      expect(counts.top).toBeGreaterThan(8000);
      expect(counts.bottom).toBeGreaterThan(6000);

      // Recoloring hair, skin, top, and bottom works cleanly while preserving alpha and dark outlines.
      const paletteA = resolveNb3RecolorPalette({
        presentation,
        skinTone: 'porcelain',
        hairStyle,
        hairColor: 'espresso',
        top: 'sage-knit',
        bottom: 'charcoal-trousers',
        accessory: 'none',
      });
      const paletteB = resolveNb3RecolorPalette({
        presentation,
        skinTone: 'deep-espresso',
        hairStyle,
        hairColor: 'honey-blonde',
        top: 'terracotta-hoodie',
        bottom: 'indigo-jeans',
        accessory: 'none',
      });

      const bufA = new Uint8ClampedArray(png.data);
      const bufB = new Uint8ClampedArray(png.data);
      recolorNb3Pixels(bufA, png.width, png.height, paletteA);
      recolorNb3Pixels(bufB, png.width, png.height, paletteB);

      let changedPixels = 0;
      let alphaDiffs = 0;
      let outlineDiffs = 0;
      for (let i = 0; i < png.data.length; i += 4) {
        if (bufA[i + 3] !== png.data[i + 3] || bufB[i + 3] !== png.data[i + 3]) {
          alphaDiffs += 1;
        }
        const diff =
          Math.abs(bufA[i]! - bufB[i]!) +
          Math.abs(bufA[i + 1]! - bufB[i + 1]!) +
          Math.abs(bufA[i + 2]! - bufB[i + 2]!);
        if (diff > 20) changedPixels += 1;

        if (png.data[i + 3]! === 255) {
          const [, , l] = rgbToHsl(png.data[i]!, png.data[i + 1]!, png.data[i + 2]!);
          if (l < 0.16 && diff > 0) outlineDiffs += 1;
        }
      }

      expect(changedPixels).toBeGreaterThan(20_000);
      expect(alphaDiffs).toBe(0);
      expect(outlineDiffs).toBe(0);
    },
  );
});

describe('NB3 hairstyle cache keys, presentation inference & accessories', () => {
  it('produces distinct nb3OutfitCacheKey values for all 7 hair styles × 6 hair colors', () => {
    const hairColors = WARDROBE_CATALOG.hairColors.map((item) => item.id);
    expect(hairColors).toHaveLength(6);

    const allKeys = new Set<string>();
    for (const presentation of ['female', 'male'] as const) {
      const presKeys = new Set<string>();
      for (const hairStyle of NB3_HAIR_STYLES) {
        for (const hairColor of hairColors) {
          const key = nb3OutfitCacheKey({
            presentation,
            skinTone: 'warm-ivory',
            hairStyle,
            hairColor,
            top: 'sage-knit',
            bottom: 'charcoal-trousers',
            accessory: 'none',
          });
          presKeys.add(key);
          allKeys.add(key);
        }
      }
      expect(presKeys.size).toBe(NB3_HAIR_STYLES.length * hairColors.length);
    }
    expect(allKeys.size).toBe(2 * NB3_HAIR_STYLES.length * hairColors.length);
  });

  it('does not switch male or unset presentation to female because of wavy-long hair', () => {
    expect(resolveNb3Presentation({ hair: 'wavy-long' })).toBe('male');
    expect(resolveNb3Presentation({ hairStyle: 'wavy-long' })).toBe('male');
    expect(resolveNb3Presentation({ hairStyle: 'wavy-long', bottom: 'charcoal-trousers' })).toBe('male');
    expect(resolveNb3Presentation({ presentation: 'male', hair: 'wavy-long' })).toBe('male');
    expect(resolveNb3Presentation({ presentation: 'male', hairStyle: 'wavy-long', bottom: 'pleated-skirt' })).toBe('male');

    // Explicit female presentation and pleated-skirt inference remain intact.
    for (const hairStyle of NB3_HAIR_STYLES) {
      expect(resolveNb3Presentation({ presentation: 'female', hairStyle })).toBe('female');
      expect(resolveNb3Presentation({ presentation: 'male', hairStyle })).toBe('male');
    }
    expect(resolveNb3Presentation({ bottom: 'pleated-skirt', hairStyle: 'messy-crop' })).toBe('female');
    expect(resolveNb3Presentation({ pants: 'pleated-skirt', hair: 'soft-bob' })).toBe('female');
  });

  it('removes the synthetic high-bun overlay while keeping accessory overlays active', () => {
    const makeSpyCtx = () => {
      const ctx = {
        save: vi.fn(),
        restore: vi.fn(),
        translate: vi.fn(),
        rotate: vi.fn(),
        beginPath: vi.fn(),
        closePath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        quadraticCurveTo: vi.fn(),
        arc: vi.fn(),
        ellipse: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        fillRect: vi.fn(),
        imageSmoothingEnabled: false,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
      };
      return ctx;
    };

    const bunCtx = makeSpyCtx();
    drawNb3Accessories(
      bunCtx as unknown as PixelContext,
      resolveNb3RecolorPalette({
        presentation: 'female',
        hairStyle: 'high-bun',
        accessory: 'none',
      }),
      1,
      1,
    );
    expect(bunCtx.ellipse).not.toHaveBeenCalled();
    expect(bunCtx.fill).not.toHaveBeenCalled();
    expect(bunCtx.stroke).not.toHaveBeenCalled();

    for (const accessory of ['round-glasses', 'headset', 'beret', 'scarf', 'coffee-cup']) {
      const accCtx = makeSpyCtx();
      drawNb3Accessories(
        accCtx as unknown as PixelContext,
        resolveNb3RecolorPalette({
          presentation: 'male',
          hairStyle: 'high-bun',
          accessory,
        }),
        1,
        1,
      );
      expect(
        accCtx.fill.mock.calls.length + accCtx.stroke.mock.calls.length,
        `Expected accessory "${accessory}" to draw`,
      ).toBeGreaterThan(0);
    }
  });
});

describe('NB3 hairstyle caching, graceful fallback, and async upgrade', () => {
  function makeMockSheet(tag: string): SpriteImage {
    return {
      src: tag,
      width: EXPECTED_WIDTH,
      height: EXPECTED_HEIGHT,
    } as unknown as HTMLImageElement;
  }

  it('keys Nb3OutfitSheetCache on source sheet identity so a fallback render is never stuck', () => {
    let canvasSeq = 0;
    const canvasFactory = (width: number, height: number) => {
      const id = ++canvasSeq;
      let drawnSrc = '';
      const pixels = new Uint8ClampedArray(width * height * 4);
      const ctx = {
        imageSmoothingEnabled: false,
        clearRect: vi.fn(),
        drawImage: vi.fn((img: { src?: string }) => {
          drawnSrc = img.src ?? '';
          pixels.fill(255);
        }),
        getImageData: () => ({ data: pixels, width, height }),
        putImageData: vi.fn(),
      };
      return {
        id,
        width,
        height,
        getDrawnSrc: () => drawnSrc,
        getContext: () => ctx,
      } as unknown as HTMLCanvasElement;
    };

    const cache = new Nb3OutfitSheetCache({ canvasFactory });
    const outfit: OutfitConfig = {
      presentation: 'male',
      body: 'body_studio64_neutral',
      skin: 'warm-ivory',
      hair: 'wavy-long',
      top: 'sage-knit',
      pants: 'charcoal-trousers',
      shoes: 'atrium-loafers',
      hat: null,
    };

    const fallbackSheet = makeMockSheet(NB3_MALE_SHEET_URL);
    const wavySheet = makeMockSheet('/assets/characters/hair/male_wavy_long_nb3_4x3.png');

    const first = cache.getSheet(fallbackSheet, outfit) as unknown as {
      id: number;
      getDrawnSrc: () => string;
    };
    const firstCached = cache.getSheet(fallbackSheet, outfit) as unknown as { id: number };
    expect(firstCached.id).toBe(first.id);
    expect(first.getDrawnSrc()).toBe(NB3_MALE_SHEET_URL);

    // Once the real hairstyle sheet loads, Nb3OutfitSheetCache must render from it instead of reusing the fallback.
    const upgraded = cache.getSheet(wavySheet, outfit) as unknown as {
      id: number;
      getDrawnSrc: () => string;
    };
    expect(upgraded.id).not.toBe(first.id);
    expect(upgraded.getDrawnSrc()).toBe('/assets/characters/hair/male_wavy_long_nb3_4x3.png');
  });

  it('does not cache an in-world sheet that drew nothing, and recovers on the next frame', () => {
    let drawable = false;
    const fill = vi.fn();
    const canvasFactory = (width: number, height: number) => {
      const pixels = new Uint8ClampedArray(width * height * 4);
      const noop = () => {};
      const ctx = {
        clearRect: noop, save: noop, restore: noop, translate: noop, rotate: noop,
        beginPath: noop, moveTo: noop, lineTo: noop, ellipse: noop, stroke: noop, fill,
        drawImage: () => { if (drawable) pixels.fill(255); },
        getImageData: () => ({ data: pixels, width, height }),
        putImageData: noop,
      };
      return { width, height, getContext: () => ctx } as unknown as HTMLCanvasElement;
    };
    const cache = new Nb3OutfitSheetCache({ canvasFactory });
    const sheet = makeMockSheet(NB3_MALE_SHEET_URL);
    const outfit = { presentation: 'male' as const, accessory: 'beret' };

    expect(cache.getSheet(sheet, outfit)).toBe(sheet);
    expect(fill).not.toHaveBeenCalled();

    drawable = true;
    const recolored = cache.getSheet(sheet, outfit);
    expect(recolored).not.toBe(sheet);
    expect(fill).toHaveBeenCalled();
    expect(cache.getSheet(sheet, outfit)).toBe(recolored);
  });

  it('IsoRenderer falls back to the base sheet while loading a hairstyle sheet and upgrades on the next frame', async () => {
    const baseSheet = makeMockSheet(NB3_MALE_SHEET_URL);
    const hairUrl = '/assets/characters/hair/male_wavy_long_nb3_4x3.png';
    const hairSheet = makeMockSheet(hairUrl);

    let resolveHair!: (img: SpriteImage) => void;
    const hairPromise = new Promise<SpriteImage>((resolve) => {
      resolveHair = resolve;
    });

    const requestedUrls: string[] = [];
    const imageLoader = vi.fn((url: string) => {
      requestedUrls.push(url);
      if (url === hairUrl) return hairPromise;
      if (url === NB3_MALE_SHEET_URL) return Promise.resolve(baseSheet);
      return Promise.resolve({ src: url, width: 64, height: 64 } as unknown as HTMLImageElement);
    });

    const drawnSources: string[] = [];
    const canvasFactory = (width: number, height: number) => {
      let sourceTag = '';
      const pixels = new Uint8ClampedArray(width * height * 4);
      const ctx = {
        imageSmoothingEnabled: false,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        clearRect: vi.fn(),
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
          sourceTag = img.src ?? '';
          pixels.fill(255);
        }),
        getImageData: () => ({ data: pixels, width, height }),
        putImageData: vi.fn(),
      };
      return {
        get sourceTag() {
          return sourceTag;
        },
        width,
        height,
        getContext: () => ctx,
      } as unknown as HTMLCanvasElement;
    };

    const mainCtx = {
      imageSmoothingEnabled: true,
      setTransform: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      drawImage: vi.fn((img: { sourceTag?: string; src?: string }) => {
        if (img.sourceTag) drawnSources.push(img.sourceTag);
      }),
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
      hubId: 'hairstyle-upgrade-test',
      renderMode: 'modular_grid',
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
            hair: 'wavy-long',
            top: 'sage-knit',
            pants: 'charcoal-trousers',
            shoes: 'atrium-loafers',
            hat: null,
          },
        },
      ],
    };

    const renderer = new IsoRenderer(canvas, scene, { imageLoader, canvasFactory });
    // Let the preloaded base sheet settle while the hairstyle sheet stays pending.
    await Promise.resolve();
    drawnSources.length = 0;

    renderer.renderFrame(16);
    expect(requestedUrls).toContain(hairUrl);
    expect(drawnSources).toEqual([NB3_MALE_SHEET_URL]);

    // Resolve the hairstyle sheet and verify the very next frame upgrades automatically.
    resolveHair(hairSheet);
    await Promise.resolve();
    drawnSources.length = 0;

    renderer.renderFrame(32);
    expect(drawnSources).toEqual([hairUrl]);

    renderer.destroy();
  });

  it('does not cache fallback base-sheet preview under hairstyle key and upgrades once hairstyle sheet loads', async () => {
    vi.stubGlobal('document', {
      createElement: (tag: string) => {
        if (tag !== 'canvas') throw new Error(`Unexpected tag: ${tag}`);
        let drawnSrc = '';
        const pixels = new Uint8ClampedArray(NB3_CELL_WIDTH * NB3_CELL_HEIGHT * 4);
        const ctx = {
          imageSmoothingEnabled: false,
          clearRect: vi.fn(),
          drawImage: vi.fn((img: { src?: string }) => {
            drawnSrc = img.src ?? '';
            pixels.fill(255);
          }),
          getImageData: () => ({ data: pixels, width: NB3_CELL_WIDTH, height: NB3_CELL_HEIGHT }),
          putImageData: vi.fn(),
        };
        return {
          width: NB3_CELL_WIDTH,
          height: NB3_CELL_HEIGHT,
          getContext: () => ctx,
          toDataURL: () => `data:image/png;base64,${Buffer.from(drawnSrc).toString('base64')}`,
        };
      },
    });

    const outfit = {
      presentation: 'male' as const,
      skinTone: 'warm-ivory',
      hairStyle: 'high-bun',
      hairColor: 'chestnut',
      top: 'sage-knit',
      bottom: 'charcoal-trousers',
      accessory: 'none',
    };
    const highBunUrl = resolveNb3BaseSheetUrl('male', 'high-bun');
    const baseSheet = makeMockSheet(NB3_MALE_SHEET_URL);
    const highBunSheet = makeMockSheet(highBunUrl);

    // 1. If the hairstyle sheet fails transiently, fallback renders from the base sheet
    //    but MUST NOT be cached under the high-bun outfit key.
    const failingHairLoader = vi.fn(async (url: string) => {
      if (url === highBunUrl) throw new Error('network hiccup');
      return baseSheet;
    });

    const fallbackUrl = await getNb3PreviewDataUrl(outfit, 'male', failingHairLoader);
    expect(fallbackUrl).toBe(
      `data:image/png;base64,${Buffer.from(NB3_MALE_SHEET_URL).toString('base64')}`,
    );
    expect(peekNb3PreviewDataUrl(outfit, 'male')).toBeNull();
    // Base sheet is already decoded, so temporary fallback peek works while hairstyle is missing.
    expect(peekNb3FallbackPreviewDataUrl(outfit, 'male')).toBe(fallbackUrl);

    // 2. Once the hairstyle sheet succeeds, preview renders from the real sheet and caches it.
    const workingLoader = vi.fn(async (url: string) => {
      if (url === highBunUrl) return highBunSheet;
      return baseSheet;
    });

    const realUrl = await getNb3PreviewDataUrl(outfit, 'male', workingLoader);
    expect(realUrl).toBe(`data:image/png;base64,${Buffer.from(highBunUrl).toString('base64')}`);
    expect(realUrl).not.toBe(fallbackUrl);
    expect(peekNb3PreviewDataUrl(outfit, 'male')).toBe(realUrl);
    expect(peekNb3FallbackPreviewDataUrl(outfit, 'male')).toBeNull();
  });
});
