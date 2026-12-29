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

const ITEMS = [
  { id: 'coffee-cup', group: 'classic', presentations: ['male', 'female'] },
  { id: 'painters-thumb-palette', group: 'creative', presentations: ['male'] },
  { id: 'manuscript-satchel', group: 'creative', presentations: ['male', 'female'] },
] as const;

describe('held and hip accessories cleaned by held extraction', () => {
  for (const item of ITEMS) {
    for (const presentation of item.presentations) {
      it('offers ' + item.id + ' to the ' + presentation + ' presentation', () => {
        const entry = getCatalogItemsBySlot('accessory', item.group, undefined, presentation)
          .find((candidate) => candidate.id === item.id);
        expect(entry?.presentations).toEqual([...item.presentations]);
        const outfit = { ...DEFAULT_OUTFIT, presentation, accessory: item.id };
        expect(validateEquippedOutfit(outfit).accessory).toBe(item.id);
        expect(resolveNb3OutfitLayerUrls(outfit, presentation).accessory).toBe(
          '/assets/characters/wardrobe/' + presentation + '_accessory_' + item.id + '_nb3_4x3.png',
        );
      });

      it('composites ' + item.id + ' over the base for ' + presentation, async () => {
        const hairStyle = presentation === 'female' ? 'wavy-long' : 'side-part';
        const outfit = { ...DEFAULT_OUTFIT, presentation, hairStyle, accessory: item.id };
        const urls = resolveNb3OutfitLayerUrls(outfit, presentation);
        expect(urls.accessory).toBeTruthy();
        const hairBase = await load(urls.hairBase!);
        const patch = await load(urls.accessory!);
        expect(patch.length).toBe(288 * 576 * 4);
        const result = compositeNb3LayerBuffers(
          { hairBase, accessory: patch },
          288,
          576,
          resolveNb3RecolorPalette(outfit, presentation),
        );
        expect(result.appliedLayers).toContain('accessory');

        let opaque = 0;
        for (let i = 0; i < patch.length; i += 4) {
          if (patch[i + 3] === 255) opaque++;
        }
        expect(opaque).toBeGreaterThan(800);
      });
    }
  }

  it('does not register the female painter palette or the terry headband', () => {
    expect(getLayerSheetUrl('accessory', 'painters-thumb-palette', 'female')).toBeNull();
    expect(getLayerSheetUrl('accessory', 'striped-terry-headband', 'male')).toBeNull();
    expect(getLayerSheetUrl('accessory', 'striped-terry-headband', 'female')).toBeNull();
  });
});
