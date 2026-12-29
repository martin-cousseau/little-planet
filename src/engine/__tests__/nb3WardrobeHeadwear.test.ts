import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  getCatalogItemsBySlot,
  getLayerSheetUrl,
  validateEquippedOutfit,
} from '@/data/wardrobeCatalog';
import { drawDoll } from '@/hud/PaperDoll';
import { ACCESSORIES, DOLL_WIDTH } from '@/hud/paperDollArt';
import { parseEquipped, toEquipped } from '@/lib/outfitAdapter';
import { DEFAULT_OUTFIT } from '@/store/worldStore';
import {
  compositeNb3LayerBuffers,
  resolveNb3OutfitLayerUrls,
  resolveNb3RecolorPalette,
} from '../nb3OutfitRecolor';

const HEADWEAR = [
  { id: 'pushed-up-retro-visor', group: 'it', label: 'Pushed-Up Retro Visor' },
  { id: 'striped-terry-headband', group: 'sportive', label: 'Striped Terry Headband' },
] as const;

async function load(url: string): Promise<Uint8ClampedArray> {
  const data = await sharp(readFileSync('public' + url)).ensureAlpha().raw().toBuffer();
  return new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
}

describe('wardrobe headwear', () => {
  for (const headwear of HEADWEAR) {
    for (const presentation of ['male', 'female'] as const) {
      it('offers, saves and restores ' + headwear.id + ' for ' + presentation, () => {
        const item = getCatalogItemsBySlot('accessory', headwear.group, undefined, presentation)
          .find((entry) => entry.id === headwear.id);
        expect(item?.label).toBe(headwear.label);
        expect(item?.presentations).toEqual(['male', 'female']);
        const outfit = { ...DEFAULT_OUTFIT, presentation, accessory: headwear.id };
        expect(validateEquippedOutfit(outfit).accessory).toBe(headwear.id);
        expect(parseEquipped(toEquipped(outfit)).accessory).toBe(headwear.id);
        const url = '/assets/characters/wardrobe/' + presentation + '_accessory_' + headwear.id + '_nb3_4x3.png';
        expect(getLayerSheetUrl('accessory', headwear.id, presentation)).toBe(url);
        expect(resolveNb3OutfitLayerUrls(outfit, presentation).accessory).toBe(url);
      });

      it('draws ' + headwear.id + ' on the head in every frame for ' + presentation, async () => {
        const outfit = { ...DEFAULT_OUTFIT, presentation, accessory: headwear.id };
        const urls = resolveNb3OutfitLayerUrls(outfit, presentation);
        expect(urls.accessory).toBeTruthy();
        const base = await load(urls.hairBase!);
        const path = 'public' + urls.accessory;
        const metadata = await sharp(readFileSync(path)).metadata();
        expect([metadata.width, metadata.height]).toEqual([288, 576]);
        const patch = await load(urls.accessory!);
        const result = compositeNb3LayerBuffers(
          { hairBase: base, accessory: patch },
          288,
          576,
          resolveNb3RecolorPalette(outfit, presentation),
        );
        expect(result.appliedLayers).toContain('accessory');

        for (let row = 0; row < 4; row++) {
          for (let col = 0; col < 3; col++) {
            let opaque = 0;
            let outsideHead = 0;
            let mismatched = 0;
            for (let y = 0; y < 144; y++) {
              for (let x = 0; x < 96; x++) {
                const i = ((row * 144 + y) * 288 + col * 96 + x) * 4;
                if (patch[i + 3] === 0) continue;
                if (y > 55) outsideHead++;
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
            expect(outsideHead, frame).toBe(0);
            expect(opaque, frame).toBeGreaterThan(150);
            expect(mismatched, frame).toBe(0);
          }
        }
      });
    }

    it('draws ' + headwear.id + ' above the eyes on the paper doll', () => {
      expect(ACCESSORIES[headwear.id]).toBeDefined();
      for (const hairStyle of ['messy-crop', 'soft-bob', 'wavy-long']) {
        const doll = {
          skinTone: 'warm-ivory',
          hairStyle,
          hairColor: 'espresso',
          top: 'sage-knit',
          bottom: 'charcoal-trousers',
          accessory: 'none',
        };
        const plain = drawDoll(doll);
        const worn = drawDoll({ ...doll, accessory: headwear.id });
        let changed = 0;
        for (let i = 0; i < plain.length; i += 4) {
          const different = [0, 1, 2, 3].some((channel) => plain[i + channel] !== worn[i + channel]);
          if (!different) continue;
          changed++;
          expect(Math.floor(i / 4 / DOLL_WIDTH)).toBeLessThan(22);
        }
        expect(changed, hairStyle).toBeGreaterThan(40);
      }
    });
  }

  it('gives the visor and the headband distinct paper-doll drawings', () => {
    expect(ACCESSORIES[HEADWEAR[0].id]!.rows).not.toBe(ACCESSORIES[HEADWEAR[1].id]!.rows);
  });
});
