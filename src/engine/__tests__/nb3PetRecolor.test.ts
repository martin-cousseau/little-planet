import { readFileSync } from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tileToWorldCenter } from '../isoMath';
import { rgbToHsl } from '../nb3OutfitRecolor';
import {
  classifyNb3PetPixel,
  clearNb3PetPreviewCache,
  getNb3PetPreviewDataUrl,
  nb3PetCacheKey,
  Nb3PetSheetCache,
  peekNb3PetPreviewDataUrl,
  recolorNb3PetPixels,
} from '../nb3PetRecolor';
import {
  canonicalPetVariant,
  defaultPetCoat,
  PET_PALETTES,
  resolvePetCoat,
  resolvePetCoatStrict,
} from '../petPalettes';
import {
  PET_DEFAULT_PALETTES,
  PET_NB3_CELL_HEIGHT,
  PET_NB3_CELL_WIDTH,
  PET_NB3_SHEET_COLS,
  PET_NB3_SHEET_ROWS,
  resolvePetSheetUrl,
} from '../petSprites';
import { IsoRenderer } from '../renderer';
import type { PetEntity, PetSpecies, WorldSceneState } from '../types';

const ALL_SPECIES: readonly PetSpecies[] = ['cat', 'dog', 'shiba', 'owl', 'bunny', 'fox'];
const SHEET_W = PET_NB3_CELL_WIDTH * PET_NB3_SHEET_COLS;
const SHEET_H = PET_NB3_CELL_HEIGHT * PET_NB3_SHEET_ROWS;

interface DecodedPng {
  width: number;
  height: number;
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
  return { width, height, data };
}

function loadSpeciesPng(species: PetSpecies): DecodedPng {
  const url = resolvePetSheetUrl(species, 'classic')!;
  const diskPath = path.resolve(process.cwd(), 'public', url.replace(/^\/+/, ''));
  return decodePng(diskPath);
}

/** Extracts cell (col=0, row=0) as a contiguous 128x128 RGBA buffer. */
function extractCell00(sheet: DecodedPng): Uint8ClampedArray {
  const out = new Uint8ClampedArray(PET_NB3_CELL_WIDTH * PET_NB3_CELL_HEIGHT * 4);
  for (let y = 0; y < PET_NB3_CELL_HEIGHT; y++) {
    const srcStart = y * sheet.width * 4;
    const dstStart = y * PET_NB3_CELL_WIDTH * 4;
    out.set(sheet.data.subarray(srcStart, srcStart + PET_NB3_CELL_WIDTH * 4), dstStart);
  }
  return out;
}

function makeFakeSheetCanvasFactory() {
  let nextId = 0;
  return (width: number, height: number) => {
    const id = ++nextId;
    let pixels = new Uint8ClampedArray(width * height * 4);
    const ctx = {
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      imageSmoothingEnabled: false,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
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
      clearRect: () => {
        pixels = new Uint8ClampedArray(width * height * 4);
      },
      drawImage: (source: { pixels?: Uint8ClampedArray }) => {
        if (source.pixels) {
          pixels.set(source.pixels.subarray(0, pixels.length));
        } else {
          // Seed recognizable ginger cat coat pixels so recolor mutates them noticeably.
          for (let i = 0; i < pixels.length; i += 4) {
            pixels[i] = 228;
            pixels[i + 1] = 163;
            pixels[i + 2] = 89;
            pixels[i + 3] = 255;
          }
        }
      },
      getImageData: () => ({ data: new Uint8ClampedArray(pixels), width, height }),
      putImageData: (img: { data: Uint8ClampedArray }) => {
        pixels = new Uint8ClampedArray(img.data);
      },
    };
    return { id, width, height, getContext: () => ctx } as unknown as HTMLCanvasElement;
  };
}

afterEach(() => {
  clearNb3PetPreviewCache();
  vi.unstubAllGlobals();
});

describe('species-specific pet palette catalog and legacy alias mapping', () => {
  it('defines 32 curated coats across all 6 species with exactly one isBaseArt default at index 0', () => {
    let totalCoats = 0;
    for (const species of ALL_SPECIES) {
      const coats = PET_PALETTES[species];
      totalCoats += coats.length;
      expect(coats.length).toBeGreaterThanOrEqual(5);
      expect(coats[0].isBaseArt).toBe(true);
      expect(coats.filter((c) => c.isBaseArt)).toHaveLength(1);
      expect(defaultPetCoat(species)).toBe(coats[0]);
      expect(PET_DEFAULT_PALETTES[species]).toEqual(coats[0].procedural);

      const ids = new Set<string>();
      for (const coat of coats) {
        expect(coat.id.length).toBeGreaterThanOrEqual(1);
        expect(coat.id.length).toBeLessThanOrEqual(40);
        expect(coat.id).toMatch(/^[a-z0-9-]+$/);
        expect(ids.has(coat.id)).toBe(false);
        ids.add(coat.id);
        expect(coat.swatchHex).toMatch(/^#[0-9a-f]{6}$/);
        expect(coat.swatchSecondaryHex).toMatch(/^#[0-9a-f]{6}$/);
        expect(coat.primaryHex).toMatch(/^#[0-9a-f]{6}$/);
        expect(coat.secondaryHex).toMatch(/^#[0-9a-f]{6}$/);
        if (coat.accentHex) expect(coat.accentHex).toMatch(/^#[0-9a-f]{6}$/);
      }
    }
    expect(totalCoats).toBe(32);
  });

  it('maps every legacy variant slug and legacy hex to the exact species canonical coat ID', () => {
    const cases: readonly [PetSpecies, string, string][] = [
      // Cat
      ['cat', 'classic', 'ginger-marmalade'],
      ['cat', 'marmalade', 'ginger-marmalade'],
      ['cat', '#E8A765', 'ginger-marmalade'],
      ['cat', 'tuxedo', 'tuxedo-ink'],
      ['cat', '  #4c4a55 ', 'tuxedo-ink'],
      ['cat', 'snow', 'cream-siamese'],
      ['cat', '#f4ede2', 'cream-siamese'],
      ['cat', 'smoke', 'silver-tabby'],
      ['cat', '#9aa3a8', 'silver-tabby'],
      ['cat', 'calico', 'warm-calico'],
      ['cat', '#593a2e', 'espresso'],
      // Dog
      ['dog', 'classic', 'golden-honey'],
      ['dog', '#e3b778', 'golden-honey'],
      ['dog', 'chocolate', 'warm-chocolate'],
      ['dog', '#8b5e45', 'warm-chocolate'],
      ['dog', 'spotted', 'biscuit-cream'],
      ['dog', '#f3ece1', 'biscuit-cream'],
      ['dog', 'midnight', 'midnight-black'],
      ['dog', 'cinnamon', 'cinnamon-coat'],
      ['dog', 'silver', 'ash-merle'],
      ['dog', '#a9adb3', 'ash-merle'],
      // Shiba
      ['shiba', 'classic', 'red-sesame'],
      ['shiba', '#d9955a', 'red-sesame'],
      ['shiba', 'cream', 'cream-ivory'],
      ['shiba', '#f0dfc3', 'cream-ivory'],
      ['shiba', 'black-tan', 'black-and-tan'],
      ['shiba', '#4a4347', 'black-and-tan'],
      ['shiba', 'sesame', 'roasted-sesame'],
      ['shiba', '#a8764f', 'roasted-sesame'],
      ['shiba', 'apricot', 'honey-apricot'],
      // Owl
      ['owl', 'classic', 'tawny-bark'],
      ['owl', '#a97c58', 'tawny-bark'],
      ['owl', 'snowy', 'snowy-frost'],
      ['owl', '#f1eee8', 'snowy-frost'],
      ['owl', 'barn', 'barn-cream'],
      ['owl', '#d9a768', 'barn-cream'],
      ['owl', 'dusk', 'dusk-slate'],
      ['owl', '#78808f', 'dusk-slate'],
      ['owl', 'amber', 'golden-amber'],
      // Bunny
      ['bunny', 'classic', 'oat-cream'],
      ['bunny', '#efe2cd', 'oat-cream'],
      ['bunny', '#f8e9d0', 'oat-cream'],
      ['bunny', 'cocoa', 'warm-cinnamon'],
      ['bunny', '#a87c5f', 'warm-cinnamon'],
      ['bunny', 'snow', 'snow-white'],
      ['bunny', '#fbf7f0', 'snow-white'],
      ['bunny', 'charcoal', 'dutch-charcoal'],
      ['bunny', 'cloud', 'soft-lavender-grey'],
      ['bunny', '#c4cbd1', 'soft-lavender-grey'],
      // Fox
      ['fox', 'classic', 'autumn-red'],
      ['fox', '#dd7f4a', 'autumn-red'],
      ['fox', 'arctic', 'arctic-snow'],
      ['fox', '#eef0f0', 'arctic-snow'],
      ['fox', 'silver', 'silver-dusk'],
      ['fox', '#6d717b', 'silver-dusk'],
      ['fox', 'sand', 'amber-sand'],
      ['fox', '#ecca97', 'amber-sand'],
      ['fox', 'espresso', 'espresso-cross'],
    ];

    for (const [species, raw, expected] of cases) {
      expect(resolvePetCoatStrict(species, raw)?.id).toBe(expected);
      expect(resolvePetCoat(species, raw).id).toBe(expected);
      expect(canonicalPetVariant(species, raw)).toBe(expected);
    }
  });

  it('rejects cross-species, unknown, and prototype-key IDs strictly while falling back safely in resolvePetCoat', () => {
    expect(resolvePetCoatStrict('fox', 'tuxedo')).toBeNull();
    expect(resolvePetCoatStrict('fox', 'tuxedo-ink')).toBeNull();
    expect(resolvePetCoatStrict('cat', 'arctic')).toBeNull();
    expect(resolvePetCoatStrict('dog', 'snowy')).toBeNull();
    expect(resolvePetCoatStrict('owl', 'black-tan')).toBeNull();
    expect(resolvePetCoatStrict('bunny', 'sesame')).toBeNull();

    for (const bad of [undefined, null, '', '   ', 'unknown-coat', '__proto__', 'constructor', 'toString']) {
      for (const species of ALL_SPECIES) {
        expect(resolvePetCoatStrict(species, bad)).toBeNull();
        expect(resolvePetCoat(species, bad)).toBe(defaultPetCoat(species));
      }
    }
  });
});

describe('real NB3 PNG pixel recoloring across all 6 species and all 32 coats', () => {
  for (const species of ALL_SPECIES) {
    it(`recolors real ${species}_nb3_4x4.png cleanly for every coat while keeping base art identical and preserving alpha & anatomy`, () => {
      const png = loadSpeciesPng(species);
      expect(png.width).toBe(SHEET_W);
      expect(png.height).toBe(SHEET_H);

      const baseCell = extractCell00(png);
      const coats = PET_PALETTES[species];
      const cellDigests = new Set<string>();

      for (const coat of coats) {
        const cellCopy = new Uint8ClampedArray(baseCell);
        recolorNb3PetPixels(cellCopy, PET_NB3_CELL_WIDTH, PET_NB3_CELL_HEIGHT, species, coat.id);

        if (coat.isBaseArt) {
          // Base-art default coat MUST be bit-for-bit identical (zero pixel changes).
          expect(cellCopy).toEqual(baseCell);
          // Full-sheet check too for base art.
          const fullCopy = new Uint8ClampedArray(png.data);
          recolorNb3PetPixels(fullCopy, png.width, png.height, species, coat.id);
          expect(fullCopy).toEqual(png.data);
          cellDigests.add(Buffer.from(cellCopy).toString('base64'));
          continue;
        }

        const hasAccent = typeof coat.accentHex === 'string';
        let changedPx = 0;
        let totalL1Delta = 0;
        let protectedPx = 0;
        let protectedMutated = 0;
        let darkOutlinePx = 0;
        let darkOutlineMutated = 0;
        let pinkEarOrNosePx = 0;
        let pinkEarOrNoseMutated = 0;
        let owlAmberPx = 0;
        let owlAmberMutated = 0;

        for (let i = 0; i < baseCell.length; i += 4) {
          const r0 = baseCell[i]!;
          const g0 = baseCell[i + 1]!;
          const b0 = baseCell[i + 2]!;
          const a0 = baseCell[i + 3]!;
          const r1 = cellCopy[i]!;
          const g1 = cellCopy[i + 1]!;
          const b1 = cellCopy[i + 2]!;
          const a1 = cellCopy[i + 3]!;

          // Alpha MUST be bit-for-bit identical on every pixel (opaque, AA edge, and transparent).
          expect(a1).toBe(a0);
          if (a0 === 0) continue;

          const l1 = Math.abs(r1 - r0) + Math.abs(g1 - g0) + Math.abs(b1 - b0);
          const [h, s, l] = rgbToHsl(r0, g0, b0);
          const region = classifyNb3PetPixel(species, h, s, l, hasAccent);

          if (region === 'none') {
            protectedPx++;
            if (l1 > 0) protectedMutated++;
          } else if (l1 > 0) {
            changedPx++;
            totalL1Delta += l1;
          }

          // Explicitly verify dark outlines / pupils stay untouched across all species.
          if (l < 0.20) {
            darkOutlinePx++;
            if (l1 > 0) darkOutlineMutated++;
          }
          // Explicitly verify pink inner ears / noses stay untouched on cat and bunny.
          if (
            (species === 'cat' && (h >= 335 || h <= 16) && l >= 0.50 && s >= 0.28) ||
            (species === 'bunny' && (h >= 335 || h <= 16.5) && l >= 0.56 && s >= 0.36)
          ) {
            pinkEarOrNosePx++;
            if (l1 > 0) pinkEarOrNoseMutated++;
          }
          // Explicitly verify owl amber eyes, beak, and talons stay untouched.
          if (species === 'owl' && h >= 26 && h <= 56 && s >= 0.62 && l >= 0.35 && l <= 0.73) {
            owlAmberPx++;
            if (l1 > 0) owlAmberMutated++;
          }
        }

        const meanDelta = changedPx > 0 ? totalL1Delta / changedPx : 0;
        const minDelta = species === 'bunny' && coat.id === 'snow-white' ? 12 : 40;

        expect(changedPx, `${species}/${coat.id} changed pixels`).toBeGreaterThanOrEqual(2500);
        expect(meanDelta, `${species}/${coat.id} mean L1 delta`).toBeGreaterThanOrEqual(minDelta);
        expect(protectedPx, `${species}/${coat.id} has protected pixels`).toBeGreaterThan(200);
        expect(protectedMutated, `${species}/${coat.id} protected pixels mutated`).toBe(0);
        expect(darkOutlinePx, `${species}/${coat.id} dark outline pixels`).toBeGreaterThan(20);
        expect(darkOutlineMutated, `${species}/${coat.id} dark outline mutated`).toBe(0);

        if (species === 'cat' || species === 'bunny') {
          expect(pinkEarOrNosePx, `${species}/${coat.id} pink ear/nose pixels`).toBeGreaterThan(15);
          expect(pinkEarOrNoseMutated, `${species}/${coat.id} pink ear/nose mutated`).toBe(0);
        }
        if (species === 'owl') {
          expect(owlAmberPx, `owl/${coat.id} amber eye/beak/talon pixels`).toBeGreaterThan(15);
          expect(owlAmberMutated, `owl/${coat.id} amber pixels mutated`).toBe(0);
        }

        cellDigests.add(Buffer.from(cellCopy).toString('base64'));
      }

      // Every coat within the species produces a visually distinct pixel buffer.
      expect(cellDigests.size).toBe(coats.length);

      // Verify full-sheet alpha integrity on one non-default coat per species.
      const nonDefault = coats[1]!;
      const fullCopy = new Uint8ClampedArray(png.data);
      recolorNb3PetPixels(fullCopy, png.width, png.height, species, nonDefault.id);
      for (let i = 3; i < png.data.length; i += 4) {
        expect(fullCopy[i]).toBe(png.data[i]);
      }
    });
  }
});

describe('Nb3PetSheetCache, IsoRenderer wiring, and preview data-URL cache', () => {
  it('short-circuits base-art coats, caches recolored canvases by canonical key, and respects LRU limit', () => {
    const cache = new Nb3PetSheetCache({
      canvasFactory: makeFakeSheetCanvasFactory(),
      maxEntries: 2,
    });
    const baseSheet = { src: '/assets/pets/cat_nb3_4x4.png', width: SHEET_W, height: SHEET_H } as HTMLImageElement;

    // Base-art default & legacy 'classic' return baseSheet directly (zero canvas allocation).
    expect(cache.getSheet(baseSheet, 'cat', 'ginger-marmalade')).toBe(baseSheet);
    expect(cache.getSheet(baseSheet, 'cat', 'classic')).toBe(baseSheet);
    expect(nb3PetCacheKey('cat', 'classic')).toBe('cat|ginger-marmalade');
    expect(nb3PetCacheKey('cat', 'tuxedo')).toBe('cat|tuxedo-ink');

    // Non-default coat allocates a recolored offscreen canvas and shares cache hits across alias/canonical.
    const tuxedoA = cache.getSheet(baseSheet, 'cat', 'tuxedo-ink');
    const tuxedoB = cache.getSheet(baseSheet, 'cat', 'tuxedo');
    expect(tuxedoA).not.toBe(baseSheet);
    expect(tuxedoA).toBe(tuxedoB);

    // Distinct coat gets its own immutable canvas.
    const silver = cache.getSheet(baseSheet, 'cat', 'silver-tabby');
    expect(silver).not.toBe(baseSheet);
    expect(silver).not.toBe(tuxedoA);

    // Adding a 3rd coat evicts the oldest (tuxedo-ink) under maxEntries=2.
    const espresso = cache.getSheet(baseSheet, 'cat', 'espresso');
    expect(espresso).not.toBe(silver);
    const tuxedoRecreated = cache.getSheet(baseSheet, 'cat', 'tuxedo-ink');
    expect(tuxedoRecreated).not.toBe(tuxedoA);

    cache.clear();
    expect(cache.getSheet(baseSheet, 'cat', 'espresso')).not.toBe(espresso);
  });

  it('draws base sheet for default coat and recolored sheet canvases for non-default coats in IsoRenderer', async () => {
    const drawnImages: unknown[] = [];
    const ctx = {
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low' as ImageSmoothingQuality,
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      setTransform: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      rotate: vi.fn(),
      drawImage: vi.fn((img: unknown) => {
        drawnImages.push(img);
      }),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      fillStyle: '',
    };
    const canvas = {
      clientWidth: 400,
      clientHeight: 300,
      getContext: () => ctx,
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const baseCatImg = { src: '/assets/pets/cat_nb3_4x4.png', width: SHEET_W, height: SHEET_H } as HTMLImageElement;

    const makePet = (id: string, variant: string, x: number): PetEntity => ({
      id,
      name: id,
      species: 'cat',
      variant,
      palette: PET_DEFAULT_PALETTES.cat,
      mood: 'happy',
      routineState: 'idle',
      groundZ: 0,
      arcOffsetZ: 0,
      depthBaseZ: 0,
      isPerched: false,
      subAnimPhase: 0,
      facing: 'SE',
      action: 'idle',
      position: tileToWorldCenter(x, 2, 0),
      animPhaseOffset: 0,
    });

    const defaultPet = makePet('cat-default', 'ginger-marmalade', 2);
    const tuxedoPet = makePet('cat-tuxedo', 'tuxedo-ink', 3);

    const scene: WorldSceneState = {
      hubId: 'pet-recolor-test',
      renderMode: 'modular_grid',
      gridWidth: 6,
      gridHeight: 6,
      floorHeightmap: Array.from({ length: 6 }, () => Array(6).fill(0)),
      stairs: [],
      furniture: [],
      players: [],
      pets: [defaultPet, tuxedoPet],
    };

    const renderer = new IsoRenderer(canvas, scene, {
      imageLoader: async (src) =>
        src === '/assets/pets/cat_nb3_4x4.png'
          ? baseCatImg
          : ({ src, width: SHEET_W, height: SHEET_H } as HTMLImageElement),
      canvasFactory: makeFakeSheetCanvasFactory(),
    });

    await Promise.resolve();
    drawnImages.length = 0;
    renderer.renderFrame(16);

    const petSheetDraws = (): unknown[] =>
      drawnImages.filter(
        (img) =>
          img === baseCatImg ||
          (typeof img === 'object' &&
            img !== null &&
            (img as { width?: number }).width === SHEET_W &&
            (img as { height?: number }).height === SHEET_H),
      );

    // One draw uses the unmodified base PNG (default coat), the other uses a recolored offscreen canvas.
    const firstFramePets = petSheetDraws();
    expect(firstFramePets).toHaveLength(2);
    expect(firstFramePets).toContain(baseCatImg);
    const recoloredCanvas = firstFramePets.find((img) => img !== baseCatImg) as { id?: number } | undefined;
    expect(recoloredCanvas?.id).toBeTypeOf('number');

    // Updating the default pet's variant to another non-default coat swaps its sheet live on the next frame!
    defaultPet.variant = 'silver-tabby';
    drawnImages.length = 0;
    renderer.renderFrame(32);

    const secondFramePets = petSheetDraws();
    expect(secondFramePets).toHaveLength(2);
    expect(secondFramePets).not.toContain(baseCatImg);
    expect(secondFramePets[0]).not.toBe(secondFramePets[1]);
    expect(secondFramePets).toContain(recoloredCanvas);

    renderer.destroy();
  });

  it('produces cached recolored preview data URLs for non-default coats and returns null for base-art coats', async () => {
    const png = loadSpeciesPng('cat');
    const baseCell = extractCell00(png);

    // Stub document.createElement('canvas') in Node so renderPetCellDataUrl runs real pixel recolor.
    let lastPutData: Uint8ClampedArray | null = null;
    vi.stubGlobal('document', {
      createElement: () => {
        let buf = new Uint8ClampedArray(PET_NB3_CELL_WIDTH * PET_NB3_CELL_HEIGHT * 4);
        const fakeCtx = {
          globalAlpha: 1,
          globalCompositeOperation: 'source-over',
          imageSmoothingEnabled: false,
          clearRect: () => {
            buf = new Uint8ClampedArray(PET_NB3_CELL_WIDTH * PET_NB3_CELL_HEIGHT * 4);
          },
          drawImage: (_img: unknown, sx: number) => {
            // Copy requested column from real decoded cat PNG (col 0 = idle, col 3 = rest).
            for (let y = 0; y < PET_NB3_CELL_HEIGHT; y++) {
              const srcRow = (y * png.width + sx) * 4;
              const dstRow = y * PET_NB3_CELL_WIDTH * 4;
              buf.set(png.data.subarray(srcRow, srcRow + PET_NB3_CELL_WIDTH * 4), dstRow);
            }
          },
          getImageData: () => ({ data: new Uint8ClampedArray(buf), width: PET_NB3_CELL_WIDTH, height: PET_NB3_CELL_HEIGHT }),
          putImageData: (img: { data: Uint8ClampedArray }) => {
            buf = new Uint8ClampedArray(img.data);
            lastPutData = buf;
          },
        };
        return {
          width: PET_NB3_CELL_WIDTH,
          height: PET_NB3_CELL_HEIGHT,
          getContext: () => fakeCtx,
          toDataURL: () => `data:image/png;base64,${Buffer.from(buf.subarray(0, 64)).toString('base64')}`,
        };
      },
    });

    const loader = vi.fn(async () => ({ width: SHEET_W, height: SHEET_H }) as HTMLImageElement);

    // Base-art default coat returns null (uses raw PNG CSS crop directly).
    expect(peekNb3PetPreviewDataUrl('cat', 'ginger-marmalade', 'idle')).toBeNull();
    expect(await getNb3PetPreviewDataUrl('cat', 'classic', 'idle', loader)).toBeNull();
    expect(loader).not.toHaveBeenCalled();

    // Non-default coat loads once, recolors real pixels, and caches synchronously for peek().
    const idleUrl = await getNb3PetPreviewDataUrl('cat', 'tuxedo-ink', 'idle', loader);
    expect(idleUrl).toMatch(/^data:image\/png;base64,/);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(lastPutData).not.toBeNull();
    expect(lastPutData).not.toEqual(baseCell);

    // Synchronous peek hits both cached alias and freshly rendered 'rest' pose without re-loading PNG.
    expect(peekNb3PetPreviewDataUrl('cat', 'tuxedo', 'idle')).toBe(idleUrl);
    const restUrl = peekNb3PetPreviewDataUrl('cat', 'tuxedo-ink', 'rest');
    expect(restUrl).toMatch(/^data:image\/png;base64,/);
    expect(loader).toHaveBeenCalledTimes(1);
  });
});
