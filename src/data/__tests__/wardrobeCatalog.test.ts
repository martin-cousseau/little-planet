import { describe, expect, it } from 'vitest';
import {
  getCatalogItem,
  getCatalogItemsBySlot,
  getCatalogSets,
  getHairFrontSheetUrl,
  getLayerSheetUrl,
  getWardrobeCatalog,
  validateEquippedOutfit,
  isAvailableForPresentation,
  resolveOutfitPresentation,
  validateWardrobeCatalog,
  WARDROBE_CATALOG_VERSION,
  WARDROBE_COMPOSITE_ORDER,
  WARDROBE_GROUPS,
  type WardrobeCatalog,
} from '../wardrobeCatalog';
import { resolveNb3BaseSheetUrl } from '@/engine/nb3OutfitRecolor';

function makeValidCatalog(overrides: Partial<WardrobeCatalog> = {}): WardrobeCatalog {
  return {
    version: WARDROBE_CATALOG_VERSION,
    compositeOrder: [...WARDROBE_COMPOSITE_ORDER],
    groups: [...WARDROBE_GROUPS],
    items: [
      {
        id: 'soft-bob',
        slot: 'hair',
        label: 'Soft Bob',
        presentations: ['male', 'female'],
        group: 'classic',
        paletteHint: '#4B322A',
        sheets: {
          female: '/assets/characters/female_nb3_4x3.png',
          male: '/assets/characters/hair/male_soft_bob_nb3_4x3.png',
        },
        hairFrontSheets: {
          female: '/assets/characters/wardrobe/female_hair_front_soft-bob_nb3_4x3.png',
        },
      },
      {
        id: 'sage-knit',
        slot: 'top',
        label: 'Sage Knit',
        presentations: ['male', 'female'],
        group: 'classic',
        paletteHint: '#5B9E8D',
        sheets: {},
      },
      {
        id: 'studio-blazer',
        slot: 'top',
        label: 'Studio Blazer',
        presentations: ['male', 'female'],
        group: 'formal',
        paletteHint: '#2D3442',
        sheets: {
          female: '/assets/characters/wardrobe/female_top_studio-blazer_nb3_4x3.png',
        },
      },
      {
        id: 'charcoal-trousers',
        slot: 'bottom',
        label: 'Charcoal Trousers',
        presentations: ['male', 'female'],
        group: 'classic',
        paletteHint: '#3B3635',
        sheets: {},
      },
      {
        id: 'track-shorts',
        slot: 'bottom',
        label: 'Track Shorts',
        presentations: ['male', 'female'],
        group: 'sportive',
        paletteHint: '#3E5C4E',
        sheets: {},
      },
      {
        id: 'round-glasses',
        slot: 'accessory',
        label: 'Round Glasses',
        presentations: ['male', 'female'],
        group: 'it',
        paletteHint: '#D89B62',
        sheets: {},
      },
    ],
    sets: [
      {
        id: 'classic-day',
        label: 'Classic Day',
        group: 'classic',
        presentations: ['male', 'female'],
        top: 'sage-knit',
        bottom: 'charcoal-trousers',
        accessory: 'none',
      },
      {
        id: 'formal-evening',
        label: 'Formal Evening',
        group: 'formal',
        presentations: ['female'],
        top: 'studio-blazer',
        bottom: 'charcoal-trousers',
        accessory: 'round-glasses',
      },
    ],
    ...overrides,
  };
}

describe('wardrobeCatalog schema v1 validation', () => {
  it('validates the bundled wardrobeCatalog.json against schema v1', () => {
    const catalog = getWardrobeCatalog();
    const res = validateWardrobeCatalog(catalog);
    expect(res.ok).toBe(true);
    expect(catalog.version).toBe(1);
    expect(catalog.compositeOrder).toEqual([
      'hairBase',
      'bottom',
      'top',
      'shoes',
      'hairFront',
      'accessory',
    ]);
    expect(catalog.groups).toEqual(['classic', 'creative', 'sportive', 'it', 'formal']);
    expect(catalog.items.length).toBeGreaterThanOrEqual(24);
    expect(catalog.sets.length).toBeGreaterThanOrEqual(4);
  });

  it('rejects non-object roots, missing/extra keys, wrong version, compositeOrder, and groups', () => {
    expect(validateWardrobeCatalog(null).ok).toBe(false);
    expect(validateWardrobeCatalog([]).ok).toBe(false);
    expect(validateWardrobeCatalog('catalog').ok).toBe(false);

    const badRoot = {
      ...makeValidCatalog(),
      version: 2,
      compositeOrder: ['top', 'bottom'],
      groups: ['classic'],
      unexpected: true,
    };
    const res = validateWardrobeCatalog(badRoot);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.includes('Unexpected top-level keys'))).toBe(true);
      expect(res.errors.some((e) => e.includes('version'))).toBe(true);
      expect(res.errors.some((e) => e.includes('compositeOrder'))).toBe(true);
      expect(res.errors.some((e) => e.includes('groups'))).toBe(true);
    }

    // Boolean version must be rejected just like Python's isinstance(version, bool)
    const boolVer = validateWardrobeCatalog({ ...makeValidCatalog(), version: true });
    expect(boolVer.ok).toBe(false);
  });

  it('rejects invalid items (slot, group, hex, presentations, sheets, hairFrontSheets, duplicates)', () => {
    const bad = makeValidCatalog();
    bad.items.push(
      {
        id: 'Bad ID!',
        slot: 'cape' as 'top',
        label: '   ',
        presentations: ['female', 'female'],
        group: 'punk' as 'classic',
        paletteHint: '123456',
        sheets: { male: '' },
        hairFrontSheets: { female: '/assets/x.png' },
      },
      {
        id: 'sage-knit', // duplicate id
        slot: 'top',
        label: 'Duplicate Top',
        presentations: ['male'],
        group: 'classic',
        paletteHint: '#5B9E8D',
        sheets: {},
      },
    );

    const res = validateWardrobeCatalog(bad);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.includes('.id must match'))).toBe(true);
      expect(res.errors.some((e) => e.includes('.slot must be one of'))).toBe(true);
      expect(res.errors.some((e) => e.includes('.label must be a non-empty string'))).toBe(true);
      expect(res.errors.some((e) => e.includes('duplicate value'))).toBe(true);
      expect(res.errors.some((e) => e.includes('.group must be one of'))).toBe(true);
      expect(res.errors.some((e) => e.includes('.paletteHint'))).toBe(true);
      expect(res.errors.some((e) => e.includes('not listed in item presentations'))).toBe(true);
      expect(res.errors.some((e) => e.includes('hairFrontSheets is only allowed'))).toBe(true);
      expect(res.errors.some((e) => e.includes('Duplicate item id'))).toBe(true);
    }
  });

  it('rejects invalid sets (extra keys, duplicate id, unknown or mismatched slot references)', () => {
    const bad = makeValidCatalog();
    (bad.sets as unknown as Array<Record<string, unknown>>).push(
      {
        id: 'broken-set',
        label: 'Broken Set',
        group: 'classic',
        presentations: ['female'],
        top: 'charcoal-trousers', // wrong slot (bottom)
        bottom: 'does-not-exist',
        accessory: 'none',
        description: 'extra key forbidden by schema v1',
      },
      {
        id: 'classic-day', // duplicate set id
        label: 'Duplicate Set',
        group: 'classic',
        presentations: ['male'],
        top: 'sage-knit',
        bottom: 'charcoal-trousers',
        accessory: 'none',
      },
    );

    const res = validateWardrobeCatalog(bad);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.includes('unexpected keys'))).toBe(true);
      expect(res.errors.some((e) => e.includes('with slot "bottom"'))).toBe(true);
      expect(res.errors.some((e) => e.includes('unknown item id "does-not-exist"'))).toBe(true);
      expect(res.errors.some((e) => e.includes('Duplicate set id'))).toBe(true);
    }
  });
});

describe('wardrobeCatalog lookup, group filtering & Short Curls (LIT-151)', () => {
  it('supports item/set lookups, group filtering, and layer/hairFront URL resolution', () => {
    const custom = makeValidCatalog();
    expect(getCatalogItemsBySlot('top', 'all', custom).map((i) => i.id)).toEqual([
      'sage-knit',
      'studio-blazer',
    ]);
    expect(getCatalogItemsBySlot('top', 'formal', custom).map((i) => i.id)).toEqual([
      'studio-blazer',
    ]);
    expect(getCatalogItemsBySlot('top', 'creative', custom)).toEqual([]);
    expect(getCatalogItemsBySlot('bottom', 'sportive', custom).map((i) => i.id)).toEqual([
      'track-shorts',
    ]);
    expect(getCatalogItemsBySlot('accessory', 'it', custom).map((i) => i.id)).toEqual([
      'round-glasses',
    ]);

    expect(getCatalogSets('all', custom).map((s) => s.id)).toEqual([
      'classic-day',
      'formal-evening',
    ]);
    expect(getCatalogSets('formal', custom).map((s) => s.id)).toEqual(['formal-evening']);
    expect(getCatalogSets('creative', custom)).toEqual([]);

    expect(getCatalogItem('top', 'studio-blazer', custom)?.label).toBe('Studio Blazer');
    expect(getCatalogItem('bottom', 'studio-blazer', custom)).toBeNull();
    expect(getCatalogItem('top', null, custom)).toBeNull();

    expect(getLayerSheetUrl('top', 'studio-blazer', 'female', custom)).toBe(
      '/assets/characters/wardrobe/female_top_studio-blazer_nb3_4x3.png',
    );
    expect(getLayerSheetUrl('top', 'studio-blazer', 'male', custom)).toBeNull();
    expect(getLayerSheetUrl('top', 'sage-knit', 'female', custom)).toBeNull();

    expect(getHairFrontSheetUrl('soft-bob', 'female', custom)).toBe(
      '/assets/characters/wardrobe/female_hair_front_soft-bob_nb3_4x3.png',
    );
    expect(getHairFrontSheetUrl('soft-bob', 'male', custom)).toBeNull();
  });

  it('includes Short Curls (LIT-151) with dedicated sheets for both presentations', () => {
    const shortCurly = getCatalogItem('hair', 'short-curly');
    expect(shortCurly).not.toBeNull();
    expect(shortCurly).toMatchObject({
      id: 'short-curly',
      slot: 'hair',
      label: 'Short Curls',
      presentations: ['male', 'female'],
      group: 'classic',
    });
    expect(getLayerSheetUrl('hair', 'short-curly', 'female')).toBe(
      '/assets/characters/hair/female_short_curly_nb3_4x3.png',
    );
    expect(getLayerSheetUrl('hair', 'short-curly', 'male')).toBe(
      '/assets/characters/hair/male_short_curly_nb3_4x3.png',
    );
    expect(resolveNb3BaseSheetUrl('female', 'short-curly')).toBe(
      '/assets/characters/hair/female_short_curly_nb3_4x3.png',
    );
    expect(resolveNb3BaseSheetUrl('male', 'short-curly')).toBe(
      '/assets/characters/hair/male_short_curly_nb3_4x3.png',
    );
  });

  it('validates equipped outfit IDs against the catalog with safe fallbacks', () => {
    const valid = validateEquippedOutfit({
      presentation: 'female',
      skinTone: 'warm-honey',
      hairStyle: 'short-curly',
      hairColor: 'auburn',
      top: 'sage-knit',
      bottom: 'pleated-skirt',
      accessory: 'beret',
    });
    expect(valid).toEqual({
      presentation: 'female',
      skinTone: 'warm-honey',
      hairStyle: 'short-curly',
      hairColor: 'auburn',
      top: 'sage-knit',
      bottom: 'pleated-skirt',
      accessory: 'beret',
    });

    const sanitized = validateEquippedOutfit({
      skinTone: 'alien-green',
      hairStyle: 'nonexistent-hair',
      hairColor: 'ultraviolet',
      top: 'indigo-jeans', // wrong slot (bottom)
      bottom: 'jetpack',
      accessory: '__proto__',
    });
    expect(sanitized).toEqual({
      skinTone: 'warm-ivory',
      hairStyle: 'soft-bob',
      hairColor: 'espresso',
      top: 'cream-cardigan',
      bottom: 'charcoal-trousers',
      accessory: 'none',
    });
    expect('presentation' in sanitized).toBe(false);
  });

  describe('presentation availability', () => {
    it('lists formal pilots only for their presentation', () => {
      expect(getCatalogItem('top', 'dinner-jacket')?.presentations).toEqual(['male']);
      expect(getCatalogItem('top', 'blazer')?.presentations).toEqual(['female']);
      const maleTops = getCatalogItemsBySlot('top', undefined, undefined, 'male').map((i) => i.id);
      const femaleTops = getCatalogItemsBySlot('top', undefined, undefined, 'female').map((i) => i.id);
      expect(maleTops).toContain('dinner-jacket');
      expect(maleTops).not.toContain('blazer');
      expect(femaleTops).toContain('blazer');
      expect(femaleTops).not.toContain('dinner-jacket');
      expect(getCatalogItemsBySlot('top', 'formal', undefined, 'female').map((i) => i.id)).toEqual([
        'blazer',
        'velvet-wrap-dress',
      ]);
    });

    it('filters sets by presentation', () => {
      expect(getCatalogSets(undefined, undefined, 'male')).toHaveLength(getCatalogSets().length);
      expect(isAvailableForPresentation({ presentations: ['male'] }, 'female')).toBe(false);
      expect(resolveOutfitPresentation({ bottom: 'pleated-skirt' })).toBe('female');
      expect(resolveOutfitPresentation({})).toBe('male');
    });

    it('falls back when a presentation-specific top is equipped on the other presentation', () => {
      const female = validateEquippedOutfit({
        presentation: 'female',
        skinTone: 'warm-ivory',
        hairStyle: 'soft-bob',
        hairColor: 'espresso',
        top: 'dinner-jacket',
        bottom: 'charcoal-trousers',
        accessory: 'none',
      });
      expect(female.top).toBe('cream-cardigan');
      expect(female.presentation).toBe('female');

      const male = validateEquippedOutfit({
        presentation: 'male',
        skinTone: 'warm-ivory',
        hairStyle: 'soft-bob',
        hairColor: 'espresso',
        top: 'blazer',
        bottom: 'charcoal-trousers',
        accessory: 'none',
      });
      expect(male.top).toBe('cream-cardigan');

      const kept = validateEquippedOutfit({
        presentation: 'male',
        skinTone: 'warm-ivory',
        hairStyle: 'soft-bob',
        hairColor: 'espresso',
        top: 'dinner-jacket',
        bottom: 'charcoal-trousers',
        accessory: 'none',
      });
      expect(kept.top).toBe('dinner-jacket');
    });

    it('uses the skirt heuristic when presentation is omitted', () => {
      const inferred = validateEquippedOutfit({
        skinTone: 'warm-ivory',
        hairStyle: 'soft-bob',
        hairColor: 'espresso',
        top: 'dinner-jacket',
        bottom: 'pleated-skirt',
        accessory: 'none',
      });
      expect(inferred.top).toBe('cream-cardigan');
      expect('presentation' in inferred).toBe(false);
    });
  });
});
