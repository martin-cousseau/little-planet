import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  clearFemaleSkirtFlare,
  compositeNb3LayerBuffers,
  resolveNb3OutfitLayerUrls,
  resolveNb3RecolorPalette,
} from '../nb3OutfitRecolor';
import { getWardrobeCellRegion } from '../wardrobeRegionMask';

async function load(url: string): Promise<Uint8ClampedArray> {
  const data = await sharp(readFileSync('public' + url)).ensureAlpha().raw().toBuffer();
  return new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
}

const at = (row: number, col: number, x: number, y: number) =>
  ((row * 144 + y) * 288 + col * 96 + x) * 4;

describe('redesigned female bottoms', () => {
  it('removes the base skirt flare beside the hands and preserves the hands', async () => {
    const base = await load('/assets/characters/female_nb3_4x3.png');
    const out = new Uint8ClampedArray(base);
    clearFemaleSkirtFlare(out, base, 288, 576);

    // Walking frame where the skirt flares into both outer hand columns.
    for (const [x, y] of [[33, 100], [66, 100], [67, 100]]) {
      const i = at(1, 1, x!, y!);
      expect(base[i + 3]).toBeGreaterThan(0);
      expect(out[i + 3]).toBe(0);
    }
    // Skin of the left hand in the same frame.
    const hand = at(1, 1, 25, 94);
    expect(base[hand + 3]).toBe(255);
    expect(out.slice(hand, hand + 4)).toEqual(base.slice(hand, hand + 4));

    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 3; col++) {
        const cell = getWardrobeCellRegion('female', row, col);
        for (let y = 0; y < 144; y++) {
          for (let x = cell.leftArmMaxX + 1; x < cell.rightArmMinX; x++) {
            const i = at(row, col, x, y);
            if (out[i + 3] !== base[i + 3]) throw new Error('Central body pixel was changed');
          }
        }
      }
    }
  });

  for (const presentation of ['male', 'female'] as const) {
    it('keeps saved bottom ids and draws the replacement shoes for ' + presentation, async () => {
      const base = await load('/assets/characters/' + presentation + '_nb3_4x3.png');
      for (const id of ['charcoal-trousers', 'camel-chinos', 'pleated-skirt']) {
        const outfit = {
          presentation,
          skinTone: 'warm-ivory',
          hairStyle: 'soft-bob',
          hairColor: 'espresso',
          top: 'espresso-tee',
          bottom: id,
          accessory: 'none',
        };
        const url = '/assets/characters/wardrobe/' + presentation + '_bottom_' + id + '_nb3_4x3.png';
        expect(resolveNb3OutfitLayerUrls(outfit, presentation).bottom).toBe(url);
        const bottom = await load(url);
        const result = compositeNb3LayerBuffers(
          { hairBase: base, bottom },
          288,
          576,
          resolveNb3RecolorPalette(outfit, presentation),
        );
        let checked = 0;
        let mismatched = 0;
        for (let row = 0; row < 4; row++) {
          for (let col = 0; col < 3; col++) {
            for (let y = getWardrobeCellRegion(presentation, row, col).shoeTopY + 3; y < 144; y++) {
              for (let x = 0; x < 96; x++) {
                const i = at(row, col, x, y);
                if (bottom[i + 3] !== 255) continue;
                checked++;
                if (
                  result.data[i] !== bottom[i] ||
                  result.data[i + 1] !== bottom[i + 1] ||
                  result.data[i + 2] !== bottom[i + 2]
                ) mismatched++;
              }
            }
          }
        }
        expect(checked, id).toBeGreaterThan(500);
        expect(mismatched, id).toBe(0);
      }
    });
  }
});
