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

async function load(url: string): Promise<Uint8ClampedArray> {
  const data = await sharp(readFileSync('public' + url)).ensureAlpha().raw().toBuffer();
  return new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
}

const ACCESSORIES = ['spiral-yoga-mat-roll', 'wood-tennis-racket', 'draped-gym-towel'] as const;

describe('sportive yoga mat, tennis racket and gym towel accessories', () => {
  for (const presentation of ['male', 'female'] as const) {
    it('offers the sportive accessories to the ' + presentation + ' presentation', () => {
      for (const id of ACCESSORIES) {
        const item = getCatalogItemsBySlot('accessory', 'sportive', undefined, presentation)
          .find((entry) => entry.id === id);
        expect(item?.presentations).toEqual(['male', 'female']);
        const outfit = { ...DEFAULT_OUTFIT, presentation, accessory: id };
        expect(validateEquippedOutfit(outfit).accessory).toBe(id);
        expect(resolveNb3OutfitLayerUrls(outfit, presentation).accessory).toBe(
          '/assets/characters/wardrobe/' + presentation + '_accessory_' + id + '_nb3_4x3.png',
        );
        expect(getLayerSheetUrl('accessory', id, presentation)).toBe(
          '/assets/characters/wardrobe/' + presentation + '_accessory_' + id + '_nb3_4x3.png',
        );
      }
    });

    for (const accessory of ACCESSORIES) {
      it('composites ' + accessory + ' over the base for ' + presentation, async () => {
        const hairStyle = presentation === 'female' ? 'wavy-long' : 'side-part';
        const outfit = { ...DEFAULT_OUTFIT, presentation, hairStyle, accessory };
        const urls = resolveNb3OutfitLayerUrls(outfit, presentation);
        expect(urls.accessory).toBeTruthy();
        const hairBase = await load(urls.hairBase!);
        const hairFrontUrl = getHairFrontSheetUrl(hairStyle, presentation);
        const hairFront = hairFrontUrl ? await load(hairFrontUrl) : null;
        const patch = await load(urls.accessory!);
        expect(patch.length).toBe(288 * 576 * 4);
        const result = compositeNb3LayerBuffers(
          { hairBase, hairFront, accessory: patch },
          288,
          576,
          resolveNb3RecolorPalette(outfit, presentation),
        );
        expect(result.appliedLayers).toContain('accessory');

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
        expect(opaque).toBeGreaterThan(1000);
        // Hair drawn in front of the shoulders may cover a few accessory pixels.
        expect(covered / opaque).toBeGreaterThan(0.6);
      });
    }
  }

  it('does not register the terry headband, which alters face pixels', () => {
    expect(getLayerSheetUrl('accessory', 'striped-terry-headband', 'male')).toBeNull();
    expect(getLayerSheetUrl('accessory', 'striped-terry-headband', 'female')).toBeNull();
  });
});
