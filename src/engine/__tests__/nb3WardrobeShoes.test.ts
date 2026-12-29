import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  getCatalogItemsBySlot,
  getLayerSheetUrl,
  validateEquippedOutfit,
} from '@/data/wardrobeCatalog';
import { parseEquipped, toEngineOutfit, toEquipped, fromEngineOutfit } from '@/lib/outfitAdapter';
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

const BOOTS = 'two-tone-saddle-boots';

describe('two-tone saddle boots shoes slot', () => {
  for (const presentation of ['male', 'female'] as const) {
    it('offers the boots to the ' + presentation + ' presentation', () => {
      const item = getCatalogItemsBySlot('shoes', 'creative', undefined, presentation)
        .find((entry) => entry.id === BOOTS);
      expect(item?.presentations).toEqual(['male', 'female']);
      expect(getLayerSheetUrl('shoes', BOOTS, presentation)).toBe(
        '/assets/characters/wardrobe/' + presentation + '_shoes_' + BOOTS + '_nb3_4x3.png',
      );
    });

    it('keeps default footwear until boots are chosen for ' + presentation, () => {
      const base = { ...DEFAULT_OUTFIT, presentation };
      expect(validateEquippedOutfit(base).shoes).toBeUndefined();
      expect(toEngineOutfit(base).shoes).toBe('atrium-loafers');
      expect(resolveNb3OutfitLayerUrls(toEngineOutfit(base), presentation).shoes).toBeNull();

      const booted = { ...base, shoes: BOOTS };
      expect(validateEquippedOutfit(booted).shoes).toBe(BOOTS);
      expect(toEngineOutfit(booted).shoes).toBe(BOOTS);
      expect(resolveNb3OutfitLayerUrls(toEngineOutfit(booted), presentation).shoes).toBe(
        '/assets/characters/wardrobe/' + presentation + '_shoes_' + BOOTS + '_nb3_4x3.png',
      );
    });

    it('round-trips boots through saved equipped JSON for ' + presentation, () => {
      const booted = { ...DEFAULT_OUTFIT, presentation, shoes: BOOTS };
      const saved = toEquipped(booted, { body: 'kept' });
      expect(saved).toMatchObject({ shoes: BOOTS, body: 'kept' });
      expect(parseEquipped(saved).shoes).toBe(BOOTS);
      expect(fromEngineOutfit(toEngineOutfit(booted)).shoes).toBe(BOOTS);

      const cleared = toEquipped({ ...booted, shoes: 'none' }, saved);
      expect(cleared.shoes).toBe('none');
      expect(parseEquipped(cleared).shoes).toBe('none');
      expect(parseEquipped({ ...saved, shoes: 'not-a-shoe' }).shoes).toBe('none');
    });

    it('draws boots over the bottom and under the top for ' + presentation, async () => {
      const outfit = {
        ...DEFAULT_OUTFIT,
        presentation,
        bottom: presentation === 'female' ? 'pleated-skirt' : 'charcoal-trousers',
        shoes: BOOTS,
      };
      const engine = toEngineOutfit(outfit);
      const urls = resolveNb3OutfitLayerUrls(engine, presentation);
      const hairBase = await load(urls.hairBase!);
      const bottom = urls.bottom ? await load(urls.bottom) : null;
      const top = urls.top ? await load(urls.top) : null;
      const shoes = await load(urls.shoes!);
      const result = compositeNb3LayerBuffers(
        { hairBase, bottom, top, shoes },
        288,
        576,
        resolveNb3RecolorPalette(engine, presentation),
      );
      expect(result.appliedLayers).toContain('shoes');
      const shoesIndex = result.appliedLayers.indexOf('shoes');
      if (result.appliedLayers.includes('bottom')) {
        expect(shoesIndex).toBeGreaterThan(result.appliedLayers.indexOf('bottom'));
      }

      let opaque = 0;
      let visible = 0;
      let aboveAnkle = 0;
      for (let row = 0; row < 4; row++) {
        for (let col = 0; col < 3; col++) {
          for (let y = 0; y < 144; y++) {
            for (let x = 0; x < 96; x++) {
              const i = ((row * 144 + y) * 288 + col * 96 + x) * 4;
              if (shoes[i + 3] === 0) continue;
              if (y < 110) aboveAnkle++;
              if (shoes[i + 3] !== 255) continue;
              opaque++;
              if (
                result.data[i] === shoes[i] &&
                result.data[i + 1] === shoes[i + 1] &&
                result.data[i + 2] === shoes[i + 2]
              ) {
                visible++;
              }
            }
          }
        }
      }
      expect(aboveAnkle).toBe(0);
      expect(opaque).toBeGreaterThan(200);
      expect(visible / opaque).toBeGreaterThan(0.95);
    });
  }

  it('does not equip boots when the saved shoes id is unknown', () => {
    expect(validateEquippedOutfit({ ...DEFAULT_OUTFIT, shoes: 'missing-boots' }).shoes).toBeUndefined();
  });
});
