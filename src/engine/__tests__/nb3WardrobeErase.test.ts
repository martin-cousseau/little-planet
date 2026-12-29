import { describe, expect, it } from 'vitest';
import regionsData from '@/data/wardrobeRegions.json';
import { readFileSync } from 'node:fs';
import {
  buildWardrobeCellRegionMask,
  getWardrobeSheetRegionMask,
  WARDROBE_CELL_HEIGHT,
  WARDROBE_CELL_WIDTH,
} from '../wardrobeRegionMask';
import {
  compositeNb3LayerBuffers,
  eraseWardrobeRegion,
  resolveNb3RecolorPalette,
} from '../nb3OutfitRecolor';

const CELL_W = WARDROBE_CELL_WIDTH;
const CELL_H = WARDROBE_CELL_HEIGHT;
const SHEET_W = CELL_W * 3;
const SHEET_H = CELL_H * 4;

type Rgba = readonly [number, number, number, number];

function setPixel(buf: Uint8ClampedArray, width: number, x: number, y: number, rgba: Rgba): void {
  const i = (y * width + x) * 4;
  buf[i] = rgba[0];
  buf[i + 1] = rgba[1];
  buf[i + 2] = rgba[2];
  buf[i + 3] = rgba[3];
}

function getPixel(buf: Uint8ClampedArray, width: number, x: number, y: number): number[] {
  const i = (y * width + x) * 4;
  return [buf[i]!, buf[i + 1]!, buf[i + 2]!, buf[i + 3]!];
}

const SKIRT: Rgba = [110, 76, 82, 255];
const JEANS: Rgba = [65, 89, 122, 255];
const OVERSHIRT_HEM: Rgba = [83, 115, 145, 255];
const TEE: Rgba = [68, 50, 44, 255];
const HAIR: Rgba = [90, 61, 49, 255];

function palette(presentation: 'male' | 'female') {
  return resolveNb3RecolorPalette({
    presentation,
    skinTone: 'warm-ivory',
    hairStyle: 'soft-bob',
    hairColor: 'espresso',
    top: 'espresso-tee',
    bottom: 'indigo-jeans',
    accessory: 'none',
  });
}

describe('wardrobe region masks', () => {
  it('stays in sync with the offline pipeline regions.json', () => {
    const tool = JSON.parse(
      readFileSync('tools/art-pipeline/wardrobe/regions.json', 'utf8'),
    ) as {
      presentations: Record<string, { cells: Record<string, unknown>[] }>;
    };
    for (const presentation of ['male', 'female'] as const) {
      const runtime = regionsData.presentations[presentation];
      const offline = tool.presentations[presentation]!.cells;
      expect(runtime).toHaveLength(12);
      for (const cell of runtime) {
        const match = offline.find((c) => c.row === cell.row && c.col === cell.col)!;
        for (const key of [
          'neckY',
          'waistY',
          'handBottomY',
          'leftArmMaxX',
          'rightArmMinX',
          'shoeTopY',
          'footY',
          'overlapPx',
        ] as const) {
          expect(cell[key]).toBe(match[key]);
        }
      }
    }
  });

  it('covers the bottom band across the full cell width and keeps the head out of both regions', () => {
    const bottom = getWardrobeSheetRegionMask('female', 'bottom', CELL_W, CELL_H)!;
    const top = getWardrobeSheetRegionMask('female', 'top', CELL_W, CELL_H)!;
    // Skirt flare pixels near the cell edges are inside the bottom region.
    expect(bottom[105 * CELL_W + 24]).toBe(1);
    expect(bottom[105 * CELL_W + 70]).toBe(1);
    // Face stays untouched.
    expect(bottom[36 * CELL_W + 48]).toBe(0);
    expect(top[36 * CELL_W + 48]).toBe(0);
    expect(top[65 * CELL_W + 48]).toBe(1);
  });

  it('builds full-sheet masks per cell and rejects unknown buffer sizes', () => {
    const sheet = getWardrobeSheetRegionMask('male', 'bottom', SHEET_W, SHEET_H)!;
    expect(sheet).toHaveLength(SHEET_W * SHEET_H);
    const cell = getWardrobeSheetRegionMask('male', 'bottom', CELL_W, CELL_H)!;
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 3; col++) {
        const cellMask = buildWardrobeCellRegionMask(
          regionsData.presentations.male.find((c) => c.row === row && c.col === col)!,
          'bottom',
        );
        for (let y = 0; y < CELL_H; y++) {
          for (let x = 0; x < CELL_W; x++) {
            expect(sheet[(row * CELL_H + y) * SHEET_W + col * CELL_W + x]).toBe(
              cellMask[y * CELL_W + x],
            );
          }
        }
      }
    }
    expect(getWardrobeSheetRegionMask('male', 'top', 50, 50)).toBeNull();
  });
});

describe('erase-before-paste for NB3 top and bottom layers', () => {
  it('removes a flared skirt beside narrower jeans (female bottom)', () => {
    const hairBase = new Uint8ClampedArray(CELL_W * CELL_H * 4);
    // Painted pleated skirt flares out to x=24 and x=70 at y=105.
    for (let x = 24; x <= 70; x++) setPixel(hairBase, CELL_W, x, 105, SKIRT);
    const bottom = new Uint8ClampedArray(CELL_W * CELL_H * 4);
    // Jeans only cover the legs, x=36..58.
    for (let x = 36; x <= 58; x++) setPixel(bottom, CELL_W, x, 105, JEANS);

    const result = compositeNb3LayerBuffers(
      { hairBase, bottom },
      CELL_W,
      CELL_H,
      palette('female'),
    );
    expect(getPixel(result.data, CELL_W, 26, 105)).toEqual([0, 0, 0, 0]);
    expect(getPixel(result.data, CELL_W, 69, 105)).toEqual([0, 0, 0, 0]);
    expect(getPixel(result.data, CELL_W, 48, 105)).toEqual([...JEANS]);
    expect(result.appliedLayers).toEqual(['hairBase', 'bottom']);
  });

  it('removes a longer painted hem below a shorter tee (top)', () => {
    const hairBase = new Uint8ClampedArray(CELL_W * CELL_H * 4);
    setPixel(hairBase, CELL_W, 48, 65, OVERSHIRT_HEM);
    setPixel(hairBase, CELL_W, 30, 90, OVERSHIRT_HEM);
    const top = new Uint8ClampedArray(CELL_W * CELL_H * 4);
    setPixel(top, CELL_W, 48, 65, TEE);

    const result = compositeNb3LayerBuffers({ hairBase, top }, CELL_W, CELL_H, palette('male'));
    expect(getPixel(result.data, CELL_W, 48, 65)).toEqual([...TEE]);
    expect(getPixel(result.data, CELL_W, 30, 90)).toEqual([0, 0, 0, 0]);
  });

  it('lets the bottom patch fill the waist overlap that the top region erases', () => {
    const hairBase = new Uint8ClampedArray(CELL_W * CELL_H * 4);
    setPixel(hairBase, CELL_W, 48, 86, SKIRT);
    const bottom = new Uint8ClampedArray(CELL_W * CELL_H * 4);
    setPixel(bottom, CELL_W, 48, 86, JEANS);
    const top = new Uint8ClampedArray(CELL_W * CELL_H * 4);
    setPixel(top, CELL_W, 48, 70, TEE);

    const result = compositeNb3LayerBuffers(
      { hairBase, bottom, top },
      CELL_W,
      CELL_H,
      palette('female'),
    );
    expect(getPixel(result.data, CELL_W, 48, 86)).toEqual([...JEANS]);
  });

  it('restores front hair over an erased top region through the hairFront matte', () => {
    const hairBase = new Uint8ClampedArray(CELL_W * CELL_H * 4);
    setPixel(hairBase, CELL_W, 35, 58, HAIR);
    const top = new Uint8ClampedArray(CELL_W * CELL_H * 4);
    setPixel(top, CELL_W, 35, 58, TEE);
    const hairFront = new Uint8ClampedArray(CELL_W * CELL_H * 4);
    setPixel(hairFront, CELL_W, 35, 58, [255, 255, 255, 255]);

    const result = compositeNb3LayerBuffers(
      { hairBase, top, hairFront },
      CELL_W,
      CELL_H,
      palette('female'),
    );
    const px = getPixel(result.data, CELL_W, 35, 58);
    expect(px[3]).toBe(255);
    expect(px).not.toEqual([...TEE]);
  });

  it('does not erase anything when no NB3 top or bottom patch is present', () => {
    const hairBase = new Uint8ClampedArray(CELL_W * CELL_H * 4);
    for (let x = 24; x <= 70; x++) setPixel(hairBase, CELL_W, x, 105, SKIRT);
    const result = compositeNb3LayerBuffers({ hairBase }, CELL_W, CELL_H, palette('female'));
    expect(getPixel(result.data, CELL_W, 26, 105)[3]).toBe(255);
  });

  it('eraseWardrobeRegion reports when the buffer size has no mask', () => {
    const buf = new Uint8ClampedArray(10 * 10 * 4).fill(255);
    expect(eraseWardrobeRegion(buf, 10, 10, 'male', 'bottom')).toBe(false);
    expect(buf[3]).toBe(255);
  });
});
