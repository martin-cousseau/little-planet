import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  getCatalogItemsBySlot,
  getLayerSheetUrl,
  validateEquippedOutfit,
} from '@/data/wardrobeCatalog';
import { BOTTOMS } from '@/hud/paperDollArt';
import { parseEquipped, toEquipped } from '@/lib/outfitAdapter';
import { DEFAULT_OUTFIT } from '@/store/worldStore';
import {
  compositeNb3LayerBuffers,
  resolveNb3OutfitLayerUrls,
  resolveNb3RecolorPalette,
} from '../nb3OutfitRecolor';

const PANTS = ['utility-strap-cargos', 'contrast-stitch-tech-pants'] as const;

async function load(url: string): Promise<Uint8ClampedArray> {
  const data = await sharp(readFileSync('public' + url)).ensureAlpha().raw().toBuffer();
  return new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
}

describe('utility cargo and contrast-stitch tech pants', () => {
  for (const presentation of ['male', 'female'] as const) {
    for (const bottom of PANTS) {
      it('offers, saves and restores ' + bottom + ' for ' + presentation, () => {
        const item = getCatalogItemsBySlot('bottom', 'it', undefined, presentation)
          .find((entry) => entry.id === bottom);
        expect(item?.presentations).toEqual(['male', 'female']);
        const outfit = { ...DEFAULT_OUTFIT, presentation, bottom };
        expect(validateEquippedOutfit(outfit).bottom).toBe(bottom);
        expect(parseEquipped(toEquipped(outfit)).bottom).toBe(bottom);
        const url = '/assets/characters/wardrobe/' + presentation + '_bottom_' + bottom + '_nb3_4x3.png';
        expect(getLayerSheetUrl('bottom', bottom, presentation)).toBe(url);
        expect(resolveNb3OutfitLayerUrls(outfit, presentation).bottom).toBe(url);
      });

      it('draws ' + bottom + ' below the waist in every frame for ' + presentation, async () => {
        const base = await load('/assets/characters/' + presentation + '_nb3_4x3.png');
        const path = 'public/assets/characters/wardrobe/' + presentation + '_bottom_' + bottom + '_nb3_4x3.png';
        const metadata = await sharp(readFileSync(path)).metadata();
        expect([metadata.width, metadata.height]).toEqual([288, 576]);
        const patch = await load(getLayerSheetUrl('bottom', bottom, presentation)!);
        const outfit = { ...DEFAULT_OUTFIT, presentation, bottom };
        const result = compositeNb3LayerBuffers(
          { hairBase: base, bottom: patch },
          288,
          576,
          resolveNb3RecolorPalette(outfit, presentation),
        );
        expect(result.appliedLayers).toContain('bottom');

        for (let row = 0; row < 4; row++) {
          for (let col = 0; col < 3; col++) {
            let opaque = 0;
            let mismatched = 0;
            let aboveWaist = 0;
            for (let y = 0; y < 144; y++) {
              for (let x = 0; x < 96; x++) {
                const i = ((row * 144 + y) * 288 + col * 96 + x) * 4;
                if (patch[i + 3] === 0) continue;
                if (y < 80) aboveWaist++;
                if (patch[i + 3] !== 255) continue;
                opaque++;
                if (
                  result.data[i] !== patch[i] ||
                  result.data[i + 1] !== patch[i + 1] ||
                  result.data[i + 2] !== patch[i + 2]
                ) {
                  mismatched++;
                }
              }
            }
            const frame = 'frame ' + row + ',' + col;
            expect(aboveWaist, frame).toBe(0);
            expect(opaque, frame).toBeGreaterThan(500);
            expect(mismatched, frame).toBe(0);
          }
        }
      });
    }

    it('leaves accessories awaiting regeneration unregistered for ' + presentation, () => {
      expect(getLayerSheetUrl('accessory', 'pushed-up-retro-visor', presentation)).toBeNull();
      expect(getLayerSheetUrl('accessory', 'glowing-pocket-console', presentation)).toBeNull();
    });
  }

  it('gives each pair of pants its own paper-doll drawing', () => {
    for (const bottom of PANTS) {
      expect(BOTTOMS[bottom]?.rows.trim().length).toBeGreaterThan(0);
    }
    expect(BOTTOMS[PANTS[0]]!.rows).not.toBe(BOTTOMS[PANTS[1]]!.rows);
  });
});
