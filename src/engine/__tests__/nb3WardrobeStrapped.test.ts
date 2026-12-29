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

const ACCESSORIES = ['twin-lens-vintage-camera', 'back-slung-ukulele'] as const;
const BOTTOMS = ['carpentry-paint-trousers', 'wrap-culotte-pants'] as const;

describe('creative trousers and strapped accessories', () => {
  for (const presentation of ['male', 'female'] as const) {
    it('offers both trousers and accessories to the ' + presentation + ' presentation', () => {
      for (const id of BOTTOMS) {
        const item = getCatalogItemsBySlot('bottom', 'creative', undefined, presentation)
          .find((entry) => entry.id === id);
        expect(item?.presentations).toEqual(['male', 'female']);
        const outfit = { ...DEFAULT_OUTFIT, presentation, bottom: id, accessory: 'none' };
        expect(validateEquippedOutfit(outfit).bottom).toBe(id);
        expect(resolveNb3OutfitLayerUrls(outfit, presentation).bottom).toBe(
          '/assets/characters/wardrobe/' + presentation + '_bottom_' + id + '_nb3_4x3.png',
        );
      }
      for (const id of ACCESSORIES) {
        const item = getCatalogItemsBySlot('accessory', 'creative', undefined, presentation)
          .find((entry) => entry.id === id);
        expect(item?.presentations).toEqual(['male', 'female']);
        const outfit = { ...DEFAULT_OUTFIT, presentation, accessory: id };
        expect(validateEquippedOutfit(outfit).accessory).toBe(id);
        expect(resolveNb3OutfitLayerUrls(outfit, presentation).accessory).toBe(
          '/assets/characters/wardrobe/' + presentation + '_accessory_' + id + '_nb3_4x3.png',
        );
      }
    });

    for (const accessory of ACCESSORIES) {
      it('layers ' + accessory + ' over every top for ' + presentation, async () => {
        const hairStyle = presentation === 'female' ? 'wavy-long' : 'side-part';
        const hairBase = await load(
          '/assets/characters/hair/' + presentation + '_' + hairStyle.replace('-', '_') + '_nb3_4x3.png',
        );
        const hairFrontUrl = getHairFrontSheetUrl(hairStyle, presentation);
        const hairFront = hairFrontUrl ? await load(hairFrontUrl) : null;
        const url = getLayerSheetUrl('accessory', accessory, presentation);
        expect(url).toBeTruthy();
        const patch = await load(url!);
        expect(patch.length).toBe(288 * 576 * 4);
        const tops = getCatalogItemsBySlot('top', 'all', undefined, presentation);
        expect(tops.length).toBeGreaterThan(0);

        for (const topItem of tops) {
          const outfit = {
            ...DEFAULT_OUTFIT,
            presentation,
            hairStyle,
            top: topItem.id,
            bottom: 'wrap-culotte-pants',
            accessory,
          };
          const urls = resolveNb3OutfitLayerUrls(outfit, presentation);
          expect(urls.accessory, topItem.id).toBe(url);
          const top = urls.top ? await load(urls.top) : null;
          const result = compositeNb3LayerBuffers(
            { hairBase, top, hairFront, accessory: patch },
            288,
            576,
            resolveNb3RecolorPalette(outfit, presentation),
          );
          expect(result.appliedLayers[result.appliedLayers.length - 1]).toBe('accessory');
          expect(result.usedProceduralAccessory).toBe(false);

          let mismatched = 0;
          let outside = 0;
          for (let row = 0; row < 4; row++) {
            for (let col = 0; col < 3; col++) {
              const cell = getWardrobeCellRegion(presentation, row, col);
              let visible = 0;
              let lowerVisible = 0;
              for (let y = 0; y < 144; y++) {
                for (let x = 0; x < 96; x++) {
                  const i = ((row * 144 + y) * 288 + col * 96 + x) * 4;
                  if (patch[i + 3] === 0) continue;
                  const isCamera = accessory === 'twin-lens-vintage-camera';
                  const minY = cell.neckY - (isCamera ? 6 : 23);
                  const maxY = cell.waistY + (isCamera ? 8 : 14);
                  if (y < minY || y >= maxY) outside++;
                  if (patch[i + 3] !== 255) continue;
                  if (
                    result.data[i] === patch[i] &&
                    result.data[i + 1] === patch[i + 1] &&
                    result.data[i + 2] === patch[i + 2] &&
                    result.data[i + 3] === 255
                  ) {
                    visible++;
                    if (y >= cell.neckY + 15) lowerVisible++;
                  } else {
                    mismatched++;
                  }
                }
              }
              const label = topItem.id + ' cell ' + row + ',' + col;
              if (accessory === 'twin-lens-vintage-camera' && row >= 2) {
                // Only the neck strap can be visible from behind. The male sheet shows none:
                // what it drew there was the donor's light neck.
                if (presentation === 'male') expect(visible, label).toBe(0);
                else expect(visible, label).toBeGreaterThan(0);
                expect(lowerVisible, label).toBe(0);
              } else {
                // Camera bodies, front straps, and back-facing instruments cover the torso.
                expect(visible, label).toBeGreaterThan(0);
                expect(lowerVisible, label).toBeGreaterThan(20);
              }
            }
          }
          expect(outside, topItem.id).toBe(0);
          expect(mismatched, topItem.id).toBe(0);
        }
      });
    }
  }
});
