import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  getCatalogItemsBySlot,
  getHairFrontSheetUrl,
  getLayerSheetUrl,
  validateEquippedOutfit,
} from '@/data/wardrobeCatalog';
import { DEFAULT_OUTFIT } from '@/store/worldStore';
import {
  compositeNb3LayerBuffers,
  resolveNb3OutfitLayerUrls,
  resolveNb3RecolorPalette,
} from '../nb3OutfitRecolor';
import { getWardrobeCellRegion } from '../wardrobeRegionMask';

async function load(url: string): Promise<Uint8ClampedArray> {
  const data = await sharp(readFileSync('public' + url)).ensureAlpha().raw().toBuffer();
  return new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
}

describe('scarf and apron smock', () => {
  for (const presentation of ['male', 'female'] as const) {
    it('draws the scarf over every available top for ' + presentation, async () => {
      const hairStyle = presentation === 'female' ? 'wavy-long' : 'side-part';
      const hairBase = await load(
        '/assets/characters/hair/' + presentation + '_' + hairStyle.replace('-', '_') + '_nb3_4x3.png',
      );
      const hairFrontUrl = getHairFrontSheetUrl(hairStyle, presentation);
      const hairFront = hairFrontUrl ? await load(hairFrontUrl) : null;
      const scarfUrl = getLayerSheetUrl('accessory', 'scarf', presentation);
      expect(scarfUrl).toBeTruthy();
      const scarf = await load(scarfUrl!);
      const tops = getCatalogItemsBySlot('top', 'all', undefined, presentation);
      expect(tops.map((t) => t.id)).toContain('painters-apron-smock');

      for (const topItem of tops) {
        const outfit = {
          ...DEFAULT_OUTFIT,
          presentation,
          hairStyle,
          top: topItem.id,
          bottom: 'charcoal-trousers',
          accessory: 'scarf',
        };
        const urls = resolveNb3OutfitLayerUrls(outfit, presentation);
        expect(urls.accessory, topItem.id).toBe(scarfUrl);
        const top = urls.top ? await load(urls.top) : null;
        const result = compositeNb3LayerBuffers(
          { hairBase, top, hairFront, accessory: scarf },
          288,
          576,
          resolveNb3RecolorPalette(outfit, presentation),
        );
        expect(result.appliedLayers[result.appliedLayers.length - 1]).toBe('accessory');
        expect(result.usedProceduralAccessory).toBe(false);

        let mismatched = 0;
        for (let row = 0; row < 4; row++) {
          for (let col = 0; col < 3; col++) {
            const cell = getWardrobeCellRegion(presentation, row, col);
            let visible = 0;
            for (let y = 0; y < 144; y++) {
              for (let x = 0; x < 96; x++) {
                const i = ((row * 144 + y) * 288 + col * 96 + x) * 4;
                if (scarf[i + 3] === 0) continue;
                if (y < cell.neckY - 6 || y >= cell.waistY + 8) {
                  throw new Error('Scarf pixel outside the neck and chest');
                }
                if (scarf[i + 3] !== 255) continue;
                if (
                  result.data[i] === scarf[i] &&
                  result.data[i + 1] === scarf[i + 1] &&
                  result.data[i + 2] === scarf[i + 2] &&
                  result.data[i + 3] === 255
                ) visible++;
                else mismatched++;
              }
            }
            expect(visible, topItem.id + ' cell ' + row + ',' + col).toBeGreaterThan(0);
          }
        }
        expect(mismatched, topItem.id).toBe(0);
      }
    });

    it('offers the apron smock as a creative NB3 top for ' + presentation, async () => {
      const creative = getCatalogItemsBySlot('top', 'creative', undefined, presentation);
      const apron = creative.find((item) => item.id === 'painters-apron-smock');
      expect(apron?.presentations).toEqual(['male', 'female']);
      const outfit = {
        ...DEFAULT_OUTFIT,
        presentation,
        top: 'painters-apron-smock',
        bottom: 'charcoal-trousers',
        accessory: 'none',
      };
      expect(validateEquippedOutfit(outfit).top).toBe('painters-apron-smock');
      expect(resolveNb3OutfitLayerUrls(outfit, presentation).top).toBe(
        '/assets/characters/wardrobe/' + presentation + '_top_painters-apron-smock_nb3_4x3.png',
      );
    });
  }
});
