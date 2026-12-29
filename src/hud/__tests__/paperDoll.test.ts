import { describe, expect, it } from 'vitest';
import type { OutfitConfig } from '@/lib/realtime/interpolation';
import { WARDROBE_CATALOG } from '@/store/worldStore';
import { drawDoll } from '../PaperDoll';
import {
  ACCESSORIES,
  BODY,
  BOTTOMS,
  DOLL_HEIGHT,
  DOLL_WIDTH,
  HAIR,
  SHADOW,
  SHOES,
  SHOE_STYLES,
  TOPS,
} from '../paperDollArt';

const OUTFIT: OutfitConfig = {
  skinTone: 'warm-ivory',
  hairStyle: 'soft-bob',
  hairColor: 'espresso',
  top: 'sage-knit',
  bottom: 'charcoal-trousers',
  accessory: 'none',
};

const PARTS = [
  ['skinTone', WARDROBE_CATALOG.skinTones],
  ['hairStyle', WARDROBE_CATALOG.hairStyles],
  ['hairColor', WARDROBE_CATALOG.hairColors],
  ['top', WARDROBE_CATALOG.tops],
  ['bottom', WARDROBE_CATALOG.bottoms],
  ['accessory', WARDROBE_CATALOG.accessories],
  ['shoes', [{ id: 'none' }, ...WARDROBE_CATALOG.shoes]],
] as const;

function picture(outfit: OutfitConfig) {
  return drawDoll(outfit).join();
}

describe('paper doll', () => {
  it.each(PARTS)('shows every choice of %s differently', (part, items) => {
    const pictures = items.map((item) => picture({ ...OUTFIT, [part]: item.id }));
    expect(new Set(pictures).size).toBe(items.length);
  });

  it('has a drawing for everything in the catalog', () => {
    const ids = (items: { id: string }[]) => items.map((item) => item.id).sort();
    expect(Object.keys(HAIR).sort()).toEqual(ids(WARDROBE_CATALOG.hairStyles));
    expect(Object.keys(TOPS).sort()).toEqual(ids(WARDROBE_CATALOG.tops));
    expect(Object.keys(BOTTOMS).sort()).toEqual(ids(WARDROBE_CATALOG.bottoms));
    expect(['none', ...Object.keys(ACCESSORIES)].sort()).toEqual(
      ids(WARDROBE_CATALOG.accessories),
    );
    expect(Object.keys(SHOE_STYLES).sort()).toEqual(ids(WARDROBE_CATALOG.shoes));
  });

  it('keeps every drawing on the grid', () => {
    const drawings = [SHADOW, BODY, SHOES].concat(
      ...[HAIR, TOPS, BOTTOMS, ACCESSORIES, SHOE_STYLES].map((group) => Object.values(group)),
    );
    for (const { x, y, rows } of drawings) {
      const lines = rows.trim().split('\n');
      expect(rows.trim()).toMatch(/^[0-6CDEFghijBkswvepqrnyzL_.\n]+$/);
      expect(y + lines.length).toBeLessThanOrEqual(DOLL_HEIGHT);
      expect(x + Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(DOLL_WIDTH);
    }
  });

  it('falls back to the first swatch for an outfit it does not know', () => {
    const unknown = { ...OUTFIT, top: 'from-a-newer-version', hairStyle: '', skinTone: '' };
    expect(picture(unknown)).toBe(
      picture({ ...OUTFIT, top: 'sage-knit', hairStyle: 'soft-bob', skinTone: 'porcelain' }),
    );
  });
});
