import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  getCatalogItemsBySlot,
  getLayerSheetUrl,
  validateEquippedOutfit,
} from '@/data/wardrobeCatalog';
import { DEFAULT_OUTFIT } from '@/store/worldStore';
import {
  compositeNb3LayerBuffers,
  resolveNb3OutfitLayerUrls,
  resolveNb3RecolorPalette,
} from '../nb3OutfitRecolor';

async function load(url: string): Promise<Uint8ClampedArray> {
  const data = await sharp(readFileSync('public' + url)).ensureAlpha().raw().toBuffer();
  return new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
}

const TOPS = ['patchwork-artist-cardi', 'folk-braided-jacket'] as const;

describe('creative patchwork cardi and folk braided jacket', () => {
  for (const presentation of ['male', 'female'] as const) {
    it('offers both tops to the ' + presentation + ' presentation', () => {
      for (const id of TOPS) {
        const item = getCatalogItemsBySlot('top', 'creative', undefined, presentation)
          .find((entry) => entry.id === id);
        expect(item?.presentations).toEqual(['male', 'female']);
        const outfit = { ...DEFAULT_OUTFIT, presentation, top: id };
        expect(validateEquippedOutfit(outfit).top).toBe(id);
        expect(resolveNb3OutfitLayerUrls(outfit, presentation).top).toBe(
          '/assets/characters/wardrobe/' + presentation + '_top_' + id + '_nb3_4x3.png',
        );
        expect(getLayerSheetUrl('top', id, presentation)).toBe(
          '/assets/characters/wardrobe/' + presentation + '_top_' + id + '_nb3_4x3.png',
        );
      }
    });

    for (const top of TOPS) {
      it('composites ' + top + ' over the base for ' + presentation, async () => {
        const hairStyle = presentation === 'female' ? 'wavy-long' : 'side-part';
        const outfit = { ...DEFAULT_OUTFIT, presentation, hairStyle, top };
        const urls = resolveNb3OutfitLayerUrls(outfit, presentation);
        expect(urls.top).toBeTruthy();
        expect(urls.hairBase).toBeTruthy();
        const hairBase = await load(urls.hairBase!);
        const patch = await load(urls.top!);
        expect(patch.length).toBe(288 * 576 * 4);
        const result = compositeNb3LayerBuffers(
          { hairBase, top: patch },
          288,
          576,
          resolveNb3RecolorPalette(outfit, presentation),
        );
        expect(result.appliedLayers).toContain('top');

        let opaque = 0;
        let covered = 0;
        for (let i = 0; i < patch.length; i += 4) {
          if (patch[i + 3] !== 255) continue;
          opaque++;
          if (
            result.data[i] === patch[i] &&
            result.data[i + 1] === patch[i + 1] &&
            result.data[i + 2] === patch[i + 2]
          ) {
            covered++;
          }
        }
        expect(opaque).toBeGreaterThan(500);
        // Hair in front of the shoulders may cover a few garment pixels.
        expect(covered / opaque).toBeGreaterThan(0.9);
      });
    }
  }

  it('registers the cleaned manuscript satchel sheets', () => {
    expect(getLayerSheetUrl('accessory', 'manuscript-satchel', 'male')).toBe(
      '/assets/characters/wardrobe/male_accessory_manuscript-satchel_nb3_4x3.png',
    );
    expect(getLayerSheetUrl('accessory', 'manuscript-satchel', 'female')).toBe(
      '/assets/characters/wardrobe/female_accessory_manuscript-satchel_nb3_4x3.png',
    );
  });
});
