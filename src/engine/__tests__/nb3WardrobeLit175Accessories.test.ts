import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  getCatalogItem,
  getCatalogItemsBySlot,
  getLayerSheetUrl,
  validateEquippedOutfit,
} from '@/data/wardrobeCatalog';
import { drawDoll } from '@/hud/PaperDoll';
import { ACCESSORIES } from '@/hud/paperDollArt';
import { fromEngineOutfit, parseEquipped, toEngineOutfit, toEquipped } from '@/lib/outfitAdapter';
import { DEFAULT_OUTFIT } from '@/store/worldStore';
import {
  compositeNb3LayerBuffers,
  resolveNb3OutfitLayerUrls,
  resolveNb3RecolorPalette,
} from '../nb3OutfitRecolor';

const ITEMS = [
  {
    id: 'amber-pixel-specs',
    slot: 'accessory',
    group: 'it',
    label: 'Amber Pixel Specs',
    presentations: ['male', 'female'],
    minFrontFramePixels: 90,
    minBackFramePixels: 18,
    maxY: 50,
  },
  {
    id: 'pearl-studs-pendant',
    slot: 'accessory',
    group: 'formal',
    label: 'Pearl Studs & Pendant',
    presentations: ['female'],
    minFrontFramePixels: 70,
    minBackFramePixels: 14,
    maxY: 80,
  },
] as const;

async function load(url: string): Promise<Uint8ClampedArray> {
  const data = await sharp(readFileSync('public' + url)).ensureAlpha().raw().toBuffer();
  return new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
}

describe('LIT-175 thin accessories and eyewear (male and female amber specs, pearl studs & pendant)', () => {
  for (const item of ITEMS) {
    it('declares no skinMaskSheets for ' + item.id, () => {
      const catalogEntry = getCatalogItem('accessory', item.id);
      expect(catalogEntry).not.toBeNull();
      expect(catalogEntry?.skinMaskSheets).toBeUndefined();
    });

    for (const presentation of ['male', 'female'] as const) {
      if (!(item.presentations as readonly string[]).includes(presentation)) {
        it('does not offer ' + item.id + ' to ' + presentation, () => {
          expect(getLayerSheetUrl(item.slot, item.id, presentation)).toBeNull();
          const list = getCatalogItemsBySlot(item.slot, item.group, undefined, presentation);
          expect(list.find((candidate) => candidate.id === item.id)).toBeUndefined();
        });
        continue;
      }

      it('offers, saves and restores ' + item.id + ' for ' + presentation, () => {
        const entry = getCatalogItemsBySlot(item.slot, item.group, undefined, presentation).find(
          (candidate) => candidate.id === item.id,
        );
        expect(entry?.presentations).toEqual(item.presentations);
        expect(entry?.label).toBe(item.label);

        const outfit = { ...DEFAULT_OUTFIT, presentation, [item.slot]: item.id };
        expect(validateEquippedOutfit(outfit)[item.slot]).toBe(item.id);
        const engine = toEngineOutfit(outfit);
        const url =
          '/assets/characters/wardrobe/' +
          presentation +
          '_' +
          item.slot +
          '_' +
          item.id +
          '_nb3_4x3.png';
        expect(getLayerSheetUrl(item.slot, item.id, presentation)).toBe(url);
        expect(resolveNb3OutfitLayerUrls(engine, presentation)[item.slot]).toBe(url);
        expect(parseEquipped(toEquipped(outfit))[item.slot]).toBe(item.id);
        expect(fromEngineOutfit(engine)[item.slot]).toBe(item.id);
      });

      it('draws clean ' + item.id + ' with no body noise in every frame for ' + presentation, async () => {
        const outfit = { ...DEFAULT_OUTFIT, presentation, [item.slot]: item.id };
        const engine = toEngineOutfit(outfit);
        const urls = resolveNb3OutfitLayerUrls(engine, presentation);
        const path = urls[item.slot]!;
        const metadata = await sharp(readFileSync('public' + path)).metadata();
        expect([metadata.width, metadata.height]).toEqual([288, 576]);
        const patch = await load(path);
        const result = compositeNb3LayerBuffers(
          { hairBase: await load(urls.hairBase!), [item.slot]: patch },
          288,
          576,
          resolveNb3RecolorPalette(engine, presentation),
        );
        expect(result.appliedLayers).toContain(item.slot);

        let opaque = 0;
        let visible = 0;
        for (let row = 0; row < 4; row++) {
          for (let col = 0; col < 3; col++) {
            let framePixels = 0;
            let lowestY = -1;
            for (let y = 0; y < 144; y++) {
              for (let x = 0; x < 96; x++) {
                const i = ((row * 144 + y) * 288 + col * 96 + x) * 4;
                if (patch[i + 3] === 0) continue;
                framePixels++;
                if (y > lowestY) lowestY = y;
                if (patch[i + 3] !== 255) continue;
                opaque++;
                if (
                  result.data[i] === patch[i] &&
                  result.data[i + 1] === patch[i + 1] &&
                  result.data[i + 2] === patch[i + 2]
                ) {
                  visible++;
                }
              }
            }
            const frame = 'frame ' + row + ',' + col;
            const minPx = row < 2 ? item.minFrontFramePixels : item.minBackFramePixels;
            expect(framePixels, frame).toBeGreaterThanOrEqual(minPx);
            expect(lowestY, frame).toBeLessThanOrEqual(item.maxY);
          }
        }
        expect(visible / opaque).toBeGreaterThan(0.95);
      });
    }

    it('has distinct paper-doll artwork for ' + item.id, () => {
      const art = ACCESSORIES[item.id];
      expect(art).toBeDefined();
      expect(art!.rows.trim().length).toBeGreaterThan(0);
      for (const [id, other] of Object.entries(ACCESSORIES)) {
        if (id !== item.id) expect(other.rows).not.toBe(art!.rows);
      }
      const before = drawDoll({ ...DEFAULT_OUTFIT, accessory: 'none' });
      const after = drawDoll({ ...DEFAULT_OUTFIT, accessory: item.id });
      expect(Array.from(after)).not.toEqual(Array.from(before));
    });
  }
});
