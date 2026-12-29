/**
 * Three shapes describe the same clothes:
 *   - wardrobe `OutfitConfig`: catalog ids, used by the store, HUD and Realtime
 *   - engine `OutfitConfig`: paper-doll slots plus colors, used by IsoRenderer
 *   - `wardrobe_state.equipped`: untrusted JSON that either partner can write
 */
import type { OutfitConfig as EngineOutfit } from '@/engine/types';
import type { OutfitConfig } from '@/lib/realtime/interpolation';
import type { Json, WardrobeState } from '@/lib/supabase/client';
import { getCatalogItem } from '@/data/wardrobeCatalog';
import { DEFAULT_OUTFIT, WARDROBE_CATALOG, type WardrobeSwatchItem } from '@/store/worldStore';

type Equipped = WardrobeState['equipped'];

type WardrobeSlot = 'skinTone' | 'hairStyle' | 'hairColor' | 'top' | 'bottom' | 'accessory';

const SLOTS: Record<WardrobeSlot, WardrobeSwatchItem[]> = {
  skinTone: WARDROBE_CATALOG.skinTones,
  hairStyle: WARDROBE_CATALOG.hairStyles,
  hairColor: WARDROBE_CATALOG.hairColors,
  top: WARDROBE_CATALOG.tops,
  bottom: WARDROBE_CATALOG.bottoms,
  accessory: WARDROBE_CATALOG.accessories,
};
const SLOT_NAMES = Object.keys(SLOTS) as WardrobeSlot[];

const BODY = 'body_studio64_neutral';
/** Engine shoe id used when the outfit wears the footwear painted on its bottom. */
const SHOES = 'atrium-loafers';
const SHOE_COLOR = '#6b4636';
/** Wardrobe shoe id meaning the footwear painted on the bottom. */
const DEFAULT_SHOES = 'none';

function isCatalogShoes(id: unknown): id is string {
  return typeof id === 'string' && id !== DEFAULT_SHOES && getCatalogItem('shoes', id) !== null;
}

function has(slot: WardrobeSlot, id: unknown): id is string {
  return SLOTS[slot].some((item) => item.id === id);
}

function hex(slot: WardrobeSlot, id: string): string {
  const items = SLOTS[slot];
  return (items.find((item) => item.id === id) ?? items[0]!).hex;
}

function parsePresentation(raw: unknown): 'female' | 'male' | undefined {
  return raw === 'female' || raw === 'male' ? raw : undefined;
}

/** Keeps every known catalog id and fills the rest from `fallback`. Never throws. */
export function parseEquipped(raw: unknown, fallback: OutfitConfig = DEFAULT_OUTFIT): OutfitConfig {
  const source = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const outfit: OutfitConfig = { ...fallback };
  for (const slot of SLOT_NAMES) {
    // Own properties only, so that a key such as __proto__ cannot supply values.
    const value = Object.hasOwn(source, slot) ? source[slot] : undefined;
    if (has(slot, value)) outfit[slot] = value;
  }
  const rawPres = Object.hasOwn(source, 'presentation')
    ? source.presentation
    : Object.hasOwn(source, 'gender')
      ? source.gender
      : undefined;
  const presentation = parsePresentation(rawPres);
  if (presentation) outfit.presentation = presentation;
  const rawShoes = Object.hasOwn(source, 'shoes') ? source.shoes : undefined;
  if (rawShoes === DEFAULT_SHOES || isCatalogShoes(rawShoes)) {
    outfit.shoes = rawShoes;
  } else if (rawShoes !== undefined) {
    // Unknown shoe ids fall back to the default footwear, never to another shoe.
    outfit.shoes = DEFAULT_SHOES;
  }
  return outfit;
}

/** The JSON to save. Keys this version does not know, such as `body`, are kept. */
export function toEquipped(outfit: OutfitConfig, previous: Equipped = {}): Equipped {
  const next: Record<string, Json> = { ...previous };
  for (const slot of SLOT_NAMES) next[slot] = outfit[slot];
  if (outfit.presentation) next.presentation = outfit.presentation;
  if (outfit.shoes !== undefined) next.shoes = outfit.shoes;
  return next;
}

const engineOutfits = new WeakMap<OutfitConfig, EngineOutfit>();

/** Memoized per outfit object, because the render loop asks on every frame. */
export function toEngineOutfit(outfit: OutfitConfig): EngineOutfit {
  const cached = engineOutfits.get(outfit);
  if (cached) return cached;
  const beret = outfit.accessory === 'beret';
  const accent = hex('accessory', outfit.accessory);
  const engine: EngineOutfit = {
    ...(outfit.presentation ? { presentation: outfit.presentation } : {}),
    body: BODY,
    skin: outfit.skinTone,
    hair: outfit.hairStyle,
    top: outfit.top,
    pants: outfit.bottom,
    shoes: isCatalogShoes(outfit.shoes) ? outfit.shoes : SHOES,
    hat: beret ? 'beret' : null,
    accessory: beret || outfit.accessory === 'none' ? null : outfit.accessory,
    palette: {
      skin: hex('skinTone', outfit.skinTone),
      hair: hex('hairColor', outfit.hairColor),
      top: hex('top', outfit.top),
      pants: hex('bottom', outfit.bottom),
      shoes: isCatalogShoes(outfit.shoes)
        ? (getCatalogItem('shoes', outfit.shoes)?.paletteHint ?? SHOE_COLOR)
        : SHOE_COLOR,
      hat: accent,
      accessory: accent,
    },
  };
  engineOutfits.set(outfit, engine);
  return engine;
}

/** Inverse of toEngineOutfit. Slots that hold no catalog id use `fallback`. */
export function fromEngineOutfit(
  engine: EngineOutfit,
  fallback: OutfitConfig = DEFAULT_OUTFIT,
): OutfitConfig {
  const hair = engine.palette?.hair?.toLowerCase();
  return parseEquipped(
    {
      presentation: engine.presentation,
      skinTone: engine.skin,
      hairStyle: engine.hair,
      hairColor: SLOTS.hairColor.find((item) => item.hex.toLowerCase() === hair)?.id,
      top: engine.top,
      bottom: engine.pants,
      accessory: engine.hat ?? engine.accessory ?? 'none',
      ...(isCatalogShoes(engine.shoes) ? { shoes: engine.shoes } : {}),
    },
    fallback,
  );
}
