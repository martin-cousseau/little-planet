import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { getWardrobeCatalog, validateEquippedOutfit } from '@/data/wardrobeCatalog';
import { parseEquipped, toEngineOutfit } from '@/lib/outfitAdapter';
import { DEFAULT_OUTFIT } from '@/store/worldStore';
import {
  classifyNb3Pixel,
  compositeNb3LayerBuffers,
  resolveNb3OutfitLayerUrls,
  resolveNb3RecolorPalette,
  rgbToHsl,
} from '../nb3OutfitRecolor';
import { getWardrobeCellRegion } from '../wardrobeRegionMask';

async function load(url: string): Promise<Uint8ClampedArray> {
  const data = await sharp(readFileSync('public' + url)).ensureAlpha().raw().toBuffer();
  return new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength);
}

const REDESIGNS = ['sage-knit', 'cream-cardigan', 'terracotta-hoodie', 'denim-overshirt'];

describe('redesigned existing wardrobe items', () => {
  for (const presentation of ['male', 'female'] as const) {
    it('replaces the legacy recolor under the saved id for ' + presentation, async () => {
      const base = await load('/assets/characters/' + presentation + '_nb3_4x3.png');
      for (const id of REDESIGNS) {
        const saved = parseEquipped(
          { ...DEFAULT_OUTFIT, presentation, top: id, bottom: 'charcoal-trousers', accessory: 'none' },
          DEFAULT_OUTFIT,
        );
        expect(validateEquippedOutfit(saved).top).toBe(id);
        const entries = getWardrobeCatalog().items.filter((item) => item.id === id);
        expect(entries).toHaveLength(1);

        const engine = toEngineOutfit(saved);
        const url = '/assets/characters/wardrobe/' + presentation + '_top_' + id + '_nb3_4x3.png';
        expect(resolveNb3OutfitLayerUrls(engine, presentation).top).toBe(url);
        expect(resolveNb3OutfitLayerUrls(saved, presentation).top).toBe(url);

        const top = await load(url);
        const result = compositeNb3LayerBuffers(
          { hairBase: base, top },
          288,
          576,
          resolveNb3RecolorPalette(engine, presentation),
        );
        expect(result.appliedLayers).toContain('top');

        let checked = 0;
        let mismatched = 0;
        let legacyRemnants = 0;
        for (let row = 0; row < 4; row++) {
          for (let col = 0; col < 3; col++) {
            const cell = getWardrobeCellRegion(presentation, row, col);
            const start = cell.waistY + Math.floor(cell.overlapPx / 2);
            for (let y = cell.neckY; y < start + 9; y++) {
              for (let x = 0; x < 96; x++) {
                const i = ((row * 144 + y) * 288 + col * 96 + x) * 4;
                if (top[i + 3] === 255) {
                  checked++;
                  if (
                    result.data[i] !== top[i] ||
                    result.data[i + 1] !== top[i + 1] ||
                    result.data[i + 2] !== top[i + 2]
                  ) mismatched++;
                } else if (top[i + 3] === 0 && y >= start && base[i + 3]! > 0) {
                  const hsl = rgbToHsl(base[i]!, base[i + 1]!, base[i + 2]!);
                  if (
                    classifyNb3Pixel(presentation, x, y, row, hsl[0], hsl[1], hsl[2]) === 'top' &&
                    result.data[i + 3] !== 0
                  ) {
                    const out = rgbToHsl(result.data[i]!, result.data[i + 1]!, result.data[i + 2]!);
                    const same =
                      result.data[i] === base[i] &&
                      result.data[i + 1] === base[i + 1] &&
                      result.data[i + 2] === base[i + 2];
                    if (same && classifyNb3Pixel(presentation, x, y, row, out[0], out[1], out[2]) === 'top') {
                      legacyRemnants++;
                    }
                  }
                }
              }
            }
          }
        }
        expect(checked).toBeGreaterThan(1000);
        expect(mismatched, id + ' patch pixels').toBe(0);
        expect(legacyRemnants, id + ' legacy top remnants').toBe(0);
      }
    });
  }
});
