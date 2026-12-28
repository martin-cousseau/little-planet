import { describe, expect, it } from 'vitest';
import { fromEngineOutfit, parseEquipped, toEngineOutfit, toEquipped } from '@/lib/outfitAdapter';
import { DEFAULT_OUTFIT, DEFAULT_PARTNER_OUTFIT, WARDROBE_CATALOG } from '@/store/worldStore';

describe('parseEquipped', () => {
  it.each([null, undefined, 'knit', 7, [], {}, { body: 'body_studio64_neutral', outfit: 'outfit_atrium_knit' }])(
    'falls back to the defaults for %j',
    (raw) => {
      expect(parseEquipped(raw)).toEqual(DEFAULT_OUTFIT);
      expect(parseEquipped(raw, DEFAULT_PARTNER_OUTFIT)).toEqual(DEFAULT_PARTNER_OUTFIT);
    },
  );

  it('keeps known ids and replaces unknown or mistyped ones slot by slot', () => {
    const raw = { top: 'denim-overshirt', bottom: 'jetpack', accessory: { id: 'beret' }, hairStyle: null };
    expect(parseEquipped(raw)).toEqual({ ...DEFAULT_OUTFIT, top: 'denim-overshirt' });
    // An id is only valid in its own slot.
    expect(parseEquipped({ top: 'indigo-jeans' }).top).toBe(DEFAULT_OUTFIT.top);
  });

  it('ignores inherited values and never shares the fallback object', () => {
    expect(parseEquipped(JSON.parse('{"__proto__": {"top": "denim-overshirt"}}'))).toEqual(DEFAULT_OUTFIT);
    expect(parseEquipped(Object.create({ top: 'denim-overshirt' }))).toEqual(DEFAULT_OUTFIT);
    expect(parseEquipped({})).not.toBe(DEFAULT_OUTFIT);
  });
});

describe('toEquipped', () => {
  it('round-trips and keeps keys that belong to other features', () => {
    const saved = toEquipped(DEFAULT_PARTNER_OUTFIT, { body: 'body_studio64_neutral', top: 'sage-knit' });
    expect(saved).toMatchObject({ body: 'body_studio64_neutral', top: 'cream-cardigan' });
    expect(parseEquipped(JSON.parse(JSON.stringify(saved)))).toEqual(DEFAULT_PARTNER_OUTFIT);
  });
});

describe('engine outfits', () => {
  it('colors every slot from the catalog and memoizes per outfit object', () => {
    const engine = toEngineOutfit(DEFAULT_OUTFIT);
    expect(engine).toMatchObject({ skin: 'warm-ivory', pants: 'charcoal-trousers', hat: null, accessory: 'round-glasses' });
    expect(engine.palette).toMatchObject({ skin: '#EFC9AC', hair: '#38251F', top: '#5B9E8D', pants: '#3B3635' });
    expect(toEngineOutfit(DEFAULT_OUTFIT)).toBe(engine);
    expect(toEngineOutfit({ ...DEFAULT_OUTFIT })).not.toBe(engine);
  });

  it('wears a beret as a hat and nothing for none', () => {
    const beret = toEngineOutfit({ ...DEFAULT_OUTFIT, accessory: 'beret' });
    expect([beret.hat, beret.accessory, beret.palette?.hat]).toEqual(['beret', null, '#8E4A49']);
    const none = toEngineOutfit({ ...DEFAULT_OUTFIT, accessory: 'none' });
    expect([none.hat, none.accessory]).toEqual([null, null]);
  });

  it('maps every catalog item there and back', () => {
    const slots = {
      skinTone: WARDROBE_CATALOG.skinTones, hairStyle: WARDROBE_CATALOG.hairStyles,
      hairColor: WARDROBE_CATALOG.hairColors, top: WARDROBE_CATALOG.tops,
      bottom: WARDROBE_CATALOG.bottoms, accessory: WARDROBE_CATALOG.accessories,
    };
    for (const [slot, items] of Object.entries(slots)) {
      for (const { id } of items) {
        const outfit = { ...DEFAULT_OUTFIT, [slot]: id };
        expect(fromEngineOutfit(toEngineOutfit(outfit), DEFAULT_PARTNER_OUTFIT)).toEqual(outfit);
      }
    }
  });
});
