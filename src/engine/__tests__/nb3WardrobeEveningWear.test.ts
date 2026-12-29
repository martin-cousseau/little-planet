import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { drawDoll } from '@/hud/PaperDoll';
import {
  getCatalogItemsBySlot,
  getHairFrontSheetUrl,
  getLayerSheetUrl,
  validateEquippedOutfit,
} from '@/data/wardrobeCatalog';
import { BOTTOMS, SHOE_STYLES, TOPS } from '@/hud/paperDollArt';
import { fromEngineOutfit, parseEquipped, toEngineOutfit, toEquipped } from '@/lib/outfitAdapter';
import { DEFAULT_OUTFIT } from '@/store/worldStore';
import {
  compositeNb3LayerBuffers,
  resolveNb3BaseSheetUrl,
  resolveNb3OutfitLayerUrls,
  resolveNb3RecolorPalette,
} from '../nb3OutfitRecolor';

const ITEMS = [
  { id: 'pressed-tuxedo-trousers', slot: 'bottom', presentations: ['male'], label: 'Pressed Tuxedo Trousers' },
  { id: 'velvet-wrap-dress', slot: 'top', presentations: ['female'], label: 'Velvet Wrap Dress' },
  { id: 'midi-pleated-skirt', slot: 'bottom', presentations: ['female'], label: 'Midi Pleated Skirt' },
  { id: 'velvet-block-heels', slot: 'shoes', presentations: ['female'], label: 'Velvet Block Heels' },
] as const;

async function load(url: string): Promise<Uint8ClampedArray> {
  const data = await sharp(readFileSync('public' + url)).ensureAlpha().raw().toBuffer();
  return new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
}

describe('Formal evening wardrobe and male Short Curls', () => {
  for (const item of ITEMS) {
    for (const presentation of ['male', 'female'] as const) {
      if (!(item.presentations as readonly string[]).includes(presentation)) {
        it('does not offer ' + item.id + ' to ' + presentation, () => {
          expect(getLayerSheetUrl(item.slot, item.id, presentation)).toBeNull();
        });
        continue;
      }

      it('offers, saves and restores ' + item.id + ' for ' + presentation, () => {
        const entry = getCatalogItemsBySlot(item.slot, 'formal', undefined, presentation)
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
      const art = { top: TOPS, bottom: BOTTOMS, shoes: SHOE_STYLES }[item.slot][item.id];
      expect(art).toBeDefined();
      expect(art!.rows.trim().length).toBeGreaterThan(0);
      const before = drawDoll(DEFAULT_OUTFIT);
      const after = drawDoll({ ...DEFAULT_OUTFIT, [item.slot]: item.id });
      expect(Array.from(after)).not.toEqual(Array.from(before));
    });
  }
  it('offers, saves and restores male Short Curls', () => {
    const entry = getCatalogItemsBySlot('hair', 'classic', undefined, 'male')
      .find((candidate) => candidate.id === 'short-curly');
    expect(entry?.label).toBe('Short Curls');
    const outfit = { ...DEFAULT_OUTFIT, presentation: 'male' as const, hairStyle: 'short-curly' as const };
    const engine = toEngineOutfit(outfit);
    const urls = resolveNb3OutfitLayerUrls(engine, 'male');
    expect(validateEquippedOutfit(outfit).hairStyle).toBe('short-curly');
    expect(resolveNb3BaseSheetUrl('male', 'short-curly')).toBe(
      '/assets/characters/hair/male_short_curly_nb3_4x3.png',
    );
    expect(urls.hairBase).toBe('/assets/characters/hair/male_short_curly_nb3_4x3.png');
    expect(getHairFrontSheetUrl('short-curly', 'male')).toBe(
      '/assets/characters/wardrobe/hair-front/male_short_curly_nb3_4x3.png',
    );
    expect(urls.hairFront).toBe(getHairFrontSheetUrl('short-curly', 'male'));
    expect(resolveNb3BaseSheetUrl('female', 'short-curly')).toBe(
      '/assets/characters/hair/female_short_curly_nb3_4x3.png',
    );
    expect(parseEquipped(toEquipped(outfit)).hairStyle).toBe('short-curly');
    expect(fromEngineOutfit(engine).hairStyle).toBe('short-curly');
  });

  it('composites male Short Curls over formal clothing in every animation frame', async () => {
    const outfit = {
      ...DEFAULT_OUTFIT,
      presentation: 'male' as const,
      hairStyle: 'short-curly' as const,
      top: 'shawl-lapel-dinner-jacket',
      bottom: 'pressed-tuxedo-trousers',
    };
    const engine = toEngineOutfit(outfit);
    const urls = resolveNb3OutfitLayerUrls(engine, 'male');
    const [hairBase, hairFront, top, bottom, base] = await Promise.all([
      load(urls.hairBase),
      load(urls.hairFront!),
      load(urls.top!),
      load(urls.bottom!),
      load('/assets/characters/male_nb3_4x3.png'),
    ]);
    for (const path of [urls.hairBase, urls.hairFront!]) {
      const metadata = await sharp(readFileSync('public' + path)).metadata();
      expect([metadata.width, metadata.height]).toEqual([288, 576]);
    }
    const palette = resolveNb3RecolorPalette(engine, 'male');
    const result = compositeNb3LayerBuffers({ hairBase, hairFront, top, bottom }, 288, 576, palette);
    const fallback = compositeNb3LayerBuffers({ hairBase: base, top, bottom }, 288, 576, palette);
    expect(result.appliedLayers).toEqual(expect.arrayContaining(['hairBase', 'bottom', 'top', 'hairFront']));

    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 3; col++) {
        let changedHeadPixels = 0;
        for (let y = 0; y < 48; y++) {
          for (let x = 0; x < 96; x++) {
            const i = ((row * 144 + y) * 288 + col * 96 + x) * 4;
            if (
              result.data[i] !== fallback.data[i] ||
              result.data[i + 1] !== fallback.data[i + 1] ||
              result.data[i + 2] !== fallback.data[i + 2] ||
              result.data[i + 3] !== fallback.data[i + 3]
            ) {
              changedHeadPixels++;
            }
          }
        }
        expect(changedHeadPixels, 'frame ' + row + ',' + col).toBeGreaterThan(100);
      }
    }
  });
});
