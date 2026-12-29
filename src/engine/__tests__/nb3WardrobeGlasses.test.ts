import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import {
  compositeNb3LayerBuffers,
  resolveNb3RecolorPalette,
  type Nb3LayerBuffers,
} from '../nb3OutfitRecolor';

const SHEET_W = 288;
const SHEET_H = 576;
const CELL_W = 96;
const CELL_H = 144;

async function loadRgba(path: string): Promise<Uint8ClampedArray> {
  const { data, info } = await sharp(readFileSync(path))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  expect(info.width).toBe(SHEET_W);
  expect(info.height).toBe(SHEET_H);
  return new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
}

function hairSheet(presentation: 'male' | 'female'): string {
  return presentation === 'female'
    ? 'public/assets/characters/female_nb3_4x3.png'
    : 'public/assets/characters/male_nb3_4x3.png';
}

function palette(presentation: 'male' | 'female', accessory: string) {
  return resolveNb3RecolorPalette({
    presentation,
    skinTone: 'warm-ivory',
    hairStyle: 'soft-bob',
    hairColor: 'espresso',
    top: 'espresso-tee',
    bottom: 'indigo-jeans',
    accessory,
  });
}

/** Pixels inside one cell whose RGBA differs between two full-sheet buffers. */
function changedInCell(
  a: Uint8ClampedArray,
  b: Uint8ClampedArray,
  row: number,
  col: number,
): Array<{ x: number; y: number }> {
  const changed: Array<{ x: number; y: number }> = [];
  for (let y = 0; y < CELL_H; y++) {
    for (let x = 0; x < CELL_W; x++) {
      const i = ((row * CELL_H + y) * SHEET_W + col * CELL_W + x) * 4;
      if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) {
        changed.push({ x, y });
      }
    }
  }
  return changed;
}

describe('NB3 round glasses accessory layer', () => {
  for (const presentation of ['male', 'female'] as const) {
    it(`draws the ${presentation} glasses patch on both front rows, over tee and jeans`, async () => {
      const hairBase = await loadRgba(hairSheet(presentation));
      const top = await loadRgba(
        `public/assets/characters/wardrobe/${presentation}_top_espresso-tee_nb3_4x3.png`,
      );
      const bottom = await loadRgba(
        `public/assets/characters/wardrobe/${presentation}_bottom_indigo-jeans_nb3_4x3.png`,
      );
      const accessory = await loadRgba(
        `public/assets/characters/wardrobe/${presentation}_accessory_round-glasses_nb3_4x3.png`,
      );
      const hairFrontPath = `public/assets/characters/wardrobe/hair-front/${presentation}_soft_bob_nb3_4x3.png`;
      const hairFront = await loadRgba(hairFrontPath);

      const without: Nb3LayerBuffers = { hairBase, top, bottom, hairFront, accessory: null };
      const withGlasses: Nb3LayerBuffers = { ...without, accessory };
      const base = compositeNb3LayerBuffers(without, SHEET_W, SHEET_H, palette(presentation, 'none'));
      const dressed = compositeNb3LayerBuffers(
        withGlasses,
        SHEET_W,
        SHEET_H,
        palette(presentation, 'round-glasses'),
      );
      expect(dressed.appliedLayers).toContain('accessory');
      expect(dressed.appliedLayers[dressed.appliedLayers.length - 1]).toBe('accessory');
      expect(dressed.usedProceduralAccessory).toBe(false);

      // Rows 0 and 1 are the front-facing views; the glasses must land on the face.
      for (const row of [0, 1]) {
        for (let col = 0; col < 3; col++) {
          const changed = changedInCell(base.data, dressed.data, row, col);
          // Two rims, the bridge and a temple. The lenses are clear: the patch used to redraw
          // the donor's eyes and skin behind them, which hid the avatar's own.
          expect(changed.length).toBeGreaterThanOrEqual(60);
          expect(changed.length).toBeLessThanOrEqual(90);
          for (const { y } of changed) {
            expect(y).toBeGreaterThanOrEqual(20);
            expect(y).toBeLessThanOrEqual(60);
          }
          // Every changed pixel takes the glasses patch colour where the patch is opaque.
          let opaqueMatches = 0;
          for (const { x, y } of changed) {
            const i = ((row * CELL_H + y) * SHEET_W + col * CELL_W + x) * 4;
            if (accessory[i + 3] === 255) {
              expect([dressed.data[i], dressed.data[i + 1], dressed.data[i + 2]]).toEqual([
                accessory[i],
                accessory[i + 1],
                accessory[i + 2],
              ]);
              opaqueMatches++;
            }
          }
          expect(opaqueMatches).toBeGreaterThanOrEqual(60);
        }
      }
    });
  }
});
