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

const TOPS = [
  'racing-stripe-track-top',
  'numbered-cycling-jersey',
  'cable-trim-tennis-pullover',
] as const;
const BOTTOMS = ['side-snap-track-pants', 'striped-rugby-shorts'] as const;

describe('sportive track, cycling, tennis and rugby wardrobe',
  () => {
    for (const presentation of ['male', 'female'] as const) {
      it('offers the sportive tops and bottoms to the ' + presentation + ' presentation', () => {
        for (const id of TOPS) {
          const item = getCatalogItemsBySlot('top', 'sportive', undefined, presentation)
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
        for (const id of BOTTOMS) {
          const item = getCatalogItemsBySlot('bottom', 'sportive', undefined, presentation)
            .find((entry) => entry.id === id);
          expect(item?.presentations).toEqual(['male', 'female']);
          const outfit = { ...DEFAULT_OUTFIT, presentation, bottom: id };
          expect(validateEquippedOutfit(outfit).bottom).toBe(id);
          expect(resolveNb3OutfitLayerUrls(outfit, presentation).bottom).toBe(
            '/assets/characters/wardrobe/' + presentation + '_bottom_' + id + '_nb3_4x3.png',
          );
          expect(getLayerSheetUrl('bottom', id, presentation)).toBe(
            '/assets/characters/wardrobe/' + presentation + '_bottom_' + id + '_nb3_4x3.png',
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

      for (const bottom of BOTTOMS) {
        it('composites ' + bottom + ' over the base for ' + presentation, async () => {
          const hairStyle = presentation === 'female' ? 'wavy-long' : 'side-part';
          const outfit = { ...DEFAULT_OUTFIT, presentation, hairStyle, bottom };
          const urls = resolveNb3OutfitLayerUrls(outfit, presentation);
          expect(urls.bottom).toBeTruthy();
          expect(urls.hairBase).toBeTruthy();
          const hairBase = await load(urls.hairBase!);
          const patch = await load(urls.bottom!);
          expect(patch.length).toBe(288 * 576 * 4);
          const result = compositeNb3LayerBuffers(
            { hairBase, bottom: patch },
            288,
            576,
            resolveNb3RecolorPalette(outfit, presentation),
          );
          expect(result.appliedLayers).toContain('bottom');

          let opaque = 0;
          for (let i = 0; i < patch.length; i += 4) {
            if (patch[i + 3] === 255) opaque++;
          }
          expect(opaque).toBeGreaterThan(500);
        });
      }
    }

    it('registers the cleaned espresso cup sheets and the female painter palette', () => {
      expect(getLayerSheetUrl('accessory', 'coffee-cup', 'male')).toBe(
        '/assets/characters/wardrobe/male_accessory_coffee-cup_nb3_4x3.png',
      );
      expect(getLayerSheetUrl('accessory', 'coffee-cup', 'female')).toBe(
        '/assets/characters/wardrobe/female_accessory_coffee-cup_nb3_4x3.png',
      );
      expect(getLayerSheetUrl('accessory', 'painters-thumb-palette', 'female')).toBe(
        '/assets/characters/wardrobe/female_accessory_painters-thumb-palette_nb3_4x3.png',
      );
    });
  },
);
