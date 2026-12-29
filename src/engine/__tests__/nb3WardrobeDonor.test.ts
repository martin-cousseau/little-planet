import { existsSync, readFileSync } from 'node:fs';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  getCatalogItem,
  getCatalogItemsBySlot,
  getLayerSheetUrl,
  getSkinMaskSheetUrl,
} from '@/data/wardrobeCatalog';
import {
  compositeNb3LayerBuffers,
  resolveNb3OutfitLayerUrls,
  resolveNb3RecolorPalette,
  rgbToHsl,
  type Nb3LayerBuffers,
} from '../nb3OutfitRecolor';
import { getWardrobeCellRegion, getWardrobeHeadMask } from '../wardrobeRegionMask';

/**
 * Garments and accessories are cut from a donor character with light skin and brown hair.
 * These tests check that nothing of that character is left on an avatar.
 */

const SHEET_W = 288;
const SHEET_H = 576;
const CELL_W = 96;
const CELL_H = 144;
const PRESENTATIONS = ['female', 'male'] as const;
const HAIR_STYLES = getCatalogItemsBySlot('hair', 'all').map((item) => item.id);
/** Styles that end above the shoulders in both presentations. */
const SHORT_STYLES = ['messy-crop', 'high-bun', 'curly-puff'];
const GARMENTS = (['top', 'bottom'] as const).flatMap((slot) =>
  getCatalogItemsBySlot(slot, 'all').flatMap((item) =>
    PRESENTATIONS.filter((presentation) => getLayerSheetUrl(slot, item.id, presentation)).map(
      (presentation) => ({ slot, id: item.id, presentation }),
    ),
  ),
);

type Presentation = (typeof PRESENTATIONS)[number];
interface Outfit {
  presentation: Presentation;
  hairStyle: string;
  hairColor: string;
  skinTone: string;
  top: string;
  bottom: string;
  accessory: string;
}

/** The outfit of the bug report. */
const REPORTED: Outfit = {
  presentation: 'female',
  hairStyle: 'curly-puff',
  hairColor: 'ash-sage',
  skinTone: 'deep-espresso',
  top: 'sage-knit',
  bottom: 'indigo-jeans',
  accessory: 'none',
};

const sheets = new Map<string, Promise<Uint8ClampedArray>>();

function load(url: string): Promise<Uint8ClampedArray> {
  let sheet = sheets.get(url);
  if (!sheet) {
    sheet = sharp(readFileSync('public' + url))
      .ensureAlpha()
      .raw()
      .toBuffer()
      .then((data) => new Uint8ClampedArray(data));
    sheets.set(url, sheet);
  }
  return sheet;
}

async function compose(outfit: Outfit): Promise<Uint8ClampedArray> {
  const urls = resolveNb3OutfitLayerUrls(outfit, outfit.presentation);
  const optional = (url: string | null) => (url ? load(url) : null);
  const buffers: Nb3LayerBuffers = {
    hairBase: await load(urls.hairBase),
    bottom: await optional(urls.bottom),
    bottomSkin: await optional(urls.bottomSkin),
    top: await optional(urls.top),
    topSkin: await optional(urls.topSkin),
    hairFront: await optional(urls.hairFront),
    accessory: await optional(urls.accessory),
  };
  return compositeNb3LayerBuffers(buffers, SHEET_W, SHEET_H, resolveNb3RecolorPalette(outfit)).data;
}

interface Pixel {
  /** Byte offset in a sheet buffer. */
  i: number;
  x: number;
  y: number;
  row: number;
  col: number;
}

function* sheetPixels(): Generator<Pixel> {
  for (let i = 0; i < SHEET_W * SHEET_H; i++) {
    const sheetX = i % SHEET_W;
    const sheetY = Math.floor(i / SHEET_W);
    yield {
      i: i * 4,
      x: sheetX % CELL_W,
      y: sheetY % CELL_H,
      row: Math.floor(sheetY / CELL_H),
      col: Math.floor(sheetX / CELL_W),
    };
  }
}
const PIXELS = [...sheetPixels()];

/** Counts matching pixels in each of the 12 cells and returns the largest count. */
function worstCell(matches: (pixel: Pixel) => boolean): number {
  const counts = new Array<number>(12).fill(0);
  for (const pixel of PIXELS) if (matches(pixel)) counts[pixel.row * 3 + pixel.col]!++;
  return Math.max(...counts);
}

const differs = (a: Uint8ClampedArray, b: Uint8ClampedArray, i: number) =>
  a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3];

const hslAt = (data: Uint8ClampedArray, i: number) =>
  rgbToHsl(data[i]!, data[i + 1]!, data[i + 2]!);

/** The donor's lit skin. No skin tone darker than the donor's produces it. */
function isDonorSkin(data: Uint8ClampedArray, i: number): boolean {
  const [h, s, l] = hslAt(data, i);
  return data[i + 3]! > 0 && h >= 8 && h <= 32 && s >= 0.45 && l >= 0.6;
}

/** The donor's brown hair. */
function isDonorHair(data: Uint8ClampedArray, i: number): boolean {
  const [h, s, l] = hslAt(data, i);
  return data[i + 3]! > 0 && (h >= 340 || h <= 20) && s >= 0.3 && s <= 0.7 && l >= 0.2 && l <= 0.5;
}

/** Hair and face down to the rows where a collar may start. */
function isFace(presentation: Presentation, { y, row, col }: Pixel): boolean {
  const cell = getWardrobeCellRegion(presentation, row, col);
  return y < cell.neckY - cell.overlapPx;
}

/** Chin and neck in the rows shared with collars. */
function isNeck(presentation: Presentation, pixel: Pixel): boolean {
  const cell = getWardrobeCellRegion(presentation, pixel.row, pixel.col);
  if (isFace(presentation, pixel) || pixel.y >= cell.neckY) return false;
  return getWardrobeHeadMask(cell)[pixel.y * CELL_W + pixel.x] === 1;
}

describe.each(PRESENTATIONS)('%s avatar without donor remains', (presentation) => {
  describe.each(HAIR_STYLES)('%s', (hairStyle) => {
    const outfit: Outfit = { ...REPORTED, presentation, hairStyle };
    let dressed: Uint8ClampedArray;
    beforeAll(async () => {
      dressed = await compose(outfit);
    });

    it('keeps the face whatever top is worn', async () => {
      const undressed = await compose({ ...outfit, top: 'none', bottom: 'none' });
      for (const top of ['sage-knit', 'espresso-tee', 'cream-cardigan']) {
        const other = top === outfit.top ? dressed : await compose({ ...outfit, top });
        const changed = (part: typeof isFace) =>
          worstCell((pixel) => part(presentation, pixel) && differs(other, undressed, pixel.i));
        // Without a patch, the recolored cardigan of the base sheet starts one pixel higher.
        expect(changed(isFace), top).toBeLessThanOrEqual(1);
        expect(changed(isNeck), top).toBeLessThanOrEqual(14);
      }
    });

    it('shows no light skin on a deep skin tone', () => {
      const light = worstCell((pixel) => {
        const { shoeTopY } = getWardrobeCellRegion(presentation, pixel.row, pixel.col);
        return pixel.y < shoeTopY - 2 && isDonorSkin(dressed, pixel.i);
      });
      expect(light).toBeLessThanOrEqual(8);
    });
  });

  it.each(SHORT_STYLES)('%s leaves no hair on the shoulders', async (hairStyle) => {
    const outfit: Outfit = { ...REPORTED, presentation, hairStyle };
    const [sage, blonde] = await Promise.all([
      compose(outfit),
      compose({ ...outfit, hairColor: 'honey-blonde' }),
    ]);
    const colored = worstCell((pixel) => {
      const { neckY } = getWardrobeCellRegion(presentation, pixel.row, pixel.col);
      return pixel.y >= neckY + 5 && differs(sage, blonde, pixel.i);
    });
    expect(colored).toBe(0);
  });

  it('draws only the frame of the glasses on the face', async () => {
    const outfit: Outfit = { ...REPORTED, presentation };
    const bare = await compose(outfit);
    const glasses = await compose({ ...outfit, accessory: 'round-glasses' });
    for (const pixel of PIXELS) {
      if (pixel.row >= 2 || !differs(bare, glasses, pixel.i)) continue;
      const [h] = hslAt(glasses, pixel.i);
      // Skin, eyes and brows are redder than the metal.
      expect(h, JSON.stringify(pixel)).toBeGreaterThan(19);
      expect(h, JSON.stringify(pixel)).toBeLessThanOrEqual(60);
    }
    expect(
      worstCell((pixel) => pixel.row < 2 && differs(bare, glasses, pixel.i)),
    ).toBeLessThanOrEqual(90);
  });
});

describe('hair of a hair sheet seen from the front', () => {
  it.each(PRESENTATIONS.flatMap((presentation) => HAIR_STYLES.map((id) => ({ presentation, id }))))(
    '$presentation $id follows the hair color behind the cheek and in the walk frames',
    async ({ presentation, id }) => {
      const outfit = { ...REPORTED, presentation, hairStyle: id };
      const hairBase = await load(resolveNb3OutfitLayerUrls(outfit, presentation).hairBase);
      const recolor = (hairColor: string) =>
        compositeNb3LayerBuffers(
          { hairBase },
          SHEET_W,
          SHEET_H,
          resolveNb3RecolorPalette({ ...outfit, hairColor }),
        ).data;
      const sage = recolor('ash-sage');
      const blonde = recolor('honey-blonde');
      const isUntinted = ({ i }: Pixel) => isDonorHair(hairBase, i) && !differs(sage, blonde, i);

      const behindCheek = worstCell((pixel) => {
        const { x, y, row, col } = pixel;
        if (row > 1) return false;
        const { headSpans } = getWardrobeCellRegion(presentation, row, col);
        const spans = headSpans.filter(([spanY]) => spanY === y);
        // One pixel of slack for the contour of the cheek.
        const isBeyond =
          row === 0
            ? spans.every(([, , lastX]) => x > lastX! + 1)
            : spans.every(([, firstX]) => x < firstX! - 1);
        return spans.length > 0 && isBeyond && isUntinted(pixel);
      });
      expect(behindCheek).toBeLessThanOrEqual(6);

      const untintedFringe = (frame: number) =>
        PIXELS.filter((pixel) => {
          const { x, y, row, col } = pixel;
          if (row > 1 || col !== frame) return false;
          const [dx, dy] = getWardrobeCellRegion(presentation, row, col).headShift;
          const isFringe = y - dy! >= 24 && y - dy! < 33 && x - dx! >= 34 && x - dx! <= 62;
          return isFringe && isUntinted(pixel);
        }).length;
      expect(untintedFringe(2)).toBeLessThanOrEqual(untintedFringe(0) + 10);
    },
  );
});

describe('skin of a hair sheet seen from behind', () => {
  // Soft skin pixels that miss the tint show up as light dots on a deep skin tone.
  it.each(PRESENTATIONS.flatMap((presentation) => HAIR_STYLES.map((id) => ({ presentation, id }))))(
    '$presentation $id leaves no light dots around the ear and cheek',
    async ({ presentation, id }) => {
      const outfit = { ...REPORTED, presentation, hairStyle: id };
      const source = await load(resolveNb3OutfitLayerUrls(outfit, presentation).hairBase);
      const palette = resolveNb3RecolorPalette(outfit);
      const { data } = compositeNb3LayerBuffers({ hairBase: source }, SHEET_W, SHEET_H, palette);
      const dots = worstCell(({ i, row, y }) => {
        const isHead = row >= 2 && y >= 8 && y < 50 && source[i + 3]! >= 100;
        const lightest = Math.max(source[i]!, source[i + 1]!, source[i + 2]!);
        return isHead && lightest > 150 && !differs(source, data, i);
      });
      expect(dots).toBeLessThanOrEqual(7);
    },
  );
});

describe('garment patches without donor remains', () => {
  it.each(GARMENTS)('$presentation $id follows the skin tone', async ({ slot, id, presentation }) => {
    const patch = await load(getLayerSheetUrl(slot, id, presentation)!);
    const maskUrl = getSkinMaskSheetUrl(slot, id, presentation);
    expect(maskUrl, 'every garment shows hands, a neck or legs').not.toBeNull();
    const mask = await load(maskUrl!);

    const base: Outfit = { ...REPORTED, presentation, top: 'none', bottom: 'none', [slot]: id };
    const light = await compose({ ...base, skinTone: 'porcelain' });
    const deep = await compose(base);
    let idleSkin = 0;
    let unchanged = 0;
    let outside = 0;
    let lit = 0;
    for (const { i, row, col } of PIXELS) {
      if (mask[i + 3] === 0) continue;
      if (patch[i + 3] === 0) outside++;
      if (row === 0 && col === 0) idleSkin++;
      if (patch[i + 3] !== 255 || hslAt(patch, i)[2] < 0.45) continue;
      // Hair falling over the garment covers its skin in both.
      lit++;
      if (hslAt(light, i)[2] <= hslAt(deep, i)[2]) unchanged++;
    }
    expect(outside).toBe(0);
    // The preview draws the idle cell and takes a blank mask for an undecoded image.
    expect(idleSkin).toBeGreaterThan(0);
    expect(unchanged).toBeLessThanOrEqual(lit * 0.01);
  });

  it.each(GARMENTS.filter(({ slot }) => slot === 'top'))(
    '$presentation $id does not cover the face',
    async ({ slot, id, presentation }) => {
      const patch = await load(getLayerSheetUrl(slot, id, presentation)!);
      const covered = (part: typeof isFace) =>
        worstCell((pixel) => part(presentation, pixel) && patch[pixel.i + 3]! > 0);
      expect(covered(isFace)).toBe(0);
      // Collars stand higher at the back of the neck than under the chin.
      expect(covered((p, pixel) => pixel.row < 2 && isNeck(p, pixel))).toBeLessThanOrEqual(12);
      expect(covered(isNeck)).toBeLessThanOrEqual(24);
    },
  );

  // Garments without any brown of their own.
  it.each([
    'sage-knit',
    'circuit-print-hoodie',
    'denim-overshirt',
    'folk-braided-jacket',
    'terminal-quarter-zip',
  ])('female %s has no donor hair on its shoulders', async (id) => {
    const patch = await load(getLayerSheetUrl('top', id, 'female')!);
    const mask = await load(getSkinMaskSheetUrl('top', id, 'female')!);
    const brown = worstCell((pixel) => {
      const { neckY } = getWardrobeCellRegion('female', pixel.row, pixel.col);
      if (pixel.y < neckY - 2 || pixel.y >= neckY + 24 || mask[pixel.i + 3] !== 0) return false;
      return isDonorHair(patch, pixel.i);
    });
    expect(brown).toBeLessThanOrEqual(8);
  });

  it('keeps brown fabric', async () => {
    const patch = await load(getLayerSheetUrl('top', 'espresso-tee', 'female')!);
    const mask = await load(getSkinMaskSheetUrl('top', 'espresso-tee', 'female')!);
    for (let cell = 0; cell < 12; cell++) {
      const fabric = PIXELS.filter(
        ({ i, row, col }) => row * 3 + col === cell && isDonorHair(patch, i) && mask[i + 3] === 0,
      );
      expect(fabric.length).toBeGreaterThan(500);
    }
  });

  it('declares skin masks only for garments, next to an existing sheet', () => {
    for (const { slot, id, presentation } of GARMENTS) {
      const url = getSkinMaskSheetUrl(slot, id, presentation)!;
      expect(existsSync('public' + url), url).toBe(true);
    }
    for (const slot of ['hair', 'shoes', 'accessory'] as const) {
      for (const { id } of getCatalogItemsBySlot(slot, 'all')) {
        expect(getCatalogItem(slot, id)?.skinMaskSheets, id).toBeUndefined();
      }
    }
  });
});
