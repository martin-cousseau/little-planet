import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  getCatalogItemsBySlot,
  getLayerSheetUrl,
  validateEquippedOutfit,
} from '@/data/wardrobeCatalog';
import { SHOE_STYLES, TOPS } from '@/hud/paperDollArt';
import { fromEngineOutfit, parseEquipped, toEngineOutfit, toEquipped } from '@/lib/outfitAdapter';
import { DEFAULT_OUTFIT } from '@/store/worldStore';
import {
  compositeNb3LayerBuffers,
  resolveNb3OutfitLayerUrls,
  resolveNb3RecolorPalette,
} from '../nb3OutfitRecolor';

const ITEMS = [
  { id: 'led-rim-high-tops', slot: 'shoes', group: 'it', label: 'LED-Rim High-Tops', presentations: ['male', 'female'] },
  { id: 'shawl-lapel-dinner-jacket', slot: 'top', group: 'formal', label: 'Shawl-Lapel Dinner Jacket', presentations: ['male'] },
  { id: 'waistcoat-cuffed-shirt', slot: 'top', group: 'formal', label: 'Waistcoat & Cuffed Shirt', presentations: ['male'] },
] as const;

async function load(url: string): Promise<Uint8ClampedArray> {
  const data = await sharp(readFileSync('public' + url)).ensureAlpha().raw().toBuffer();
  return new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
}

describe('LED-rim high-tops and formal tops', () => {
  for (const item of ITEMS) {
    for (const presentation of ['male', 'female'] as const) {
      if (!(item.presentations as readonly string[]).includes(presentation)) {
        it('does not offer ' + item.id + ' to ' + presentation, () => {
          expect(getLayerSheetUrl(item.slot, item.id, presentation)).toBeNull();
        });
        continue;
      }

      it('offers, saves and restores ' + item.id + ' for ' + presentation, () => {
        const entry = getCatalogItemsBySlot(item.slot, item.group, undefined, presentation)
          .find((candidate) => candidate.id === item.id);
        expect(entry?.presentations).toEqual(item.presentations);
        expect(entry?.label).toBe(item.label);

        const outfit = { ...DEFAULT_OUTFIT, presentation, [item.slot]: item.id };
        expect(validateEquippedOutfit(outfit)[item.slot]).toBe(item.id);
        const engine = toEngineOutfit(outfit);
        const url = '/assets/characters/wardrobe/' + presentation + '_' + item.slot + '_' + item.id + '_nb3_4x3.png';
        expect(getLayerSheetUrl(item.slot, item.id, presentation)).toBe(url);
        expect(resolveNb3OutfitLayerUrls(engine, presentation)[item.slot]).toBe(url);
        expect(parseEquipped(toEquipped(outfit))[item.slot]).toBe(item.id);
        expect(fromEngineOutfit(engine)[item.slot]).toBe(item.id);
      });

      it('draws ' + item.id + ' in every animation frame for ' + presentation, async () => {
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
        let shoesAboveAnkle = 0;
        let topsAboveNeck = 0;
        for (let row = 0; row < 4; row++) {
          for (let col = 0; col < 3; col++) {
            let framePixels = 0;
            for (let y = 0; y < 144; y++) {
              for (let x = 0; x < 96; x++) {
                const i = ((row * 144 + y) * 288 + col * 96 + x) * 4;
                if (patch[i + 3] === 0) continue;
                framePixels++;
                if (item.slot === 'shoes' && y < 110) shoesAboveAnkle++;
                if (item.slot === 'top' && y < 46) topsAboveNeck++;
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
            expect(framePixels, 'frame ' + row + ',' + col).toBeGreaterThan(100);
          }
        }
        expect(shoesAboveAnkle).toBe(0);
        expect(topsAboveNeck).toBe(0);
        expect(visible / opaque).toBeGreaterThan(0.9);
      });
    }

    it('has distinct paper-doll artwork for ' + item.id, () => {
      const art = item.slot === 'shoes' ? SHOE_STYLES[item.id] : TOPS[item.id];
      expect(art).toBeDefined();
      expect(art!.rows.trim().length).toBeGreaterThan(0);
      const siblings = item.slot === 'top'
        ? ITEMS.filter((other) => other.slot === 'top' && other.id !== item.id)
        : [];
      for (const sibling of siblings) {
        expect(TOPS[sibling.id]?.rows).not.toBe(art!.rows);
      }
    });
  }
});
