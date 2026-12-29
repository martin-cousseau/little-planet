/**
 * Typed Wardrobe Catalog v1 loader, schema validator, and lookup helpers.
 *
 * Schema mirrors `tools/art-pipeline/wardrobe/catalog.py` 100% so offline NB3
 * art-pipeline updates and runtime TypeScript rendering share one contract.
 */

import rawCatalog from './wardrobeCatalog.json';
import type { OutfitConfig } from '@/lib/realtime/interpolation';

export const WARDROBE_CATALOG_VERSION = 1 as const;

export const WARDROBE_COMPOSITE_ORDER = [
  'hairBase',
  'bottom',
  'top',
  'shoes',
  'hairFront',
  'accessory',
] as const;

export const WARDROBE_GROUPS = [
  'classic',
  'creative',
  'sportive',
  'it',
  'formal',
] as const;

export const WARDROBE_SLOTS = [
  'top',
  'bottom',
  'accessory',
  'shoes',
  'hair',
] as const;

export const WARDROBE_PRESENTATIONS = ['male', 'female'] as const;

export type CompositeLayer = (typeof WARDROBE_COMPOSITE_ORDER)[number];
export type WardrobeGroup = (typeof WARDROBE_GROUPS)[number];
export type WardrobeSlot = (typeof WARDROBE_SLOTS)[number];
export type WardrobePresentation = (typeof WARDROBE_PRESENTATIONS)[number];

export type PresentationSheetMap = Partial<Record<WardrobePresentation, string>>;

export interface WardrobeCatalogItem {
  id: string;
  slot: WardrobeSlot;
  label: string;
  presentations: WardrobePresentation[];
  group: WardrobeGroup;
  paletteHint: string;
  sheets: PresentationSheetMap;
  hairFrontSheets?: PresentationSheetMap;
  /** Masks of the bare skin painted in `sheets`, tinted with the selected skin tone. */
  skinMaskSheets?: PresentationSheetMap;
}

export interface WardrobeCatalogSet {
  id: string;
  label: string;
  group: WardrobeGroup;
  presentations: WardrobePresentation[];
  top: string;
  bottom: string;
  accessory: string;
}

export interface WardrobeCatalog {
  version: typeof WARDROBE_CATALOG_VERSION;
  compositeOrder: CompositeLayer[];
  groups: WardrobeGroup[];
  items: WardrobeCatalogItem[];
  sets: WardrobeCatalogSet[];
}

export type WardrobeCatalogValidationResult =
  | { ok: true; catalog: WardrobeCatalog }
  | { ok: false; errors: string[] };

export const WARDROBE_GROUP_LABELS: Readonly<Record<WardrobeGroup, string>> = {
  classic: 'Classic',
  creative: 'Creative',
  sportive: 'Sportive',
  it: 'IT',
  formal: 'Formal',
};

/** Optional secondary swatch accents for dual-tone fabric chips in the picker. */
const ITEM_ACCENT_HEX: Readonly<Record<string, string>> = {
  'top:sage-knit': '#467D6F',
  'top:cream-cardigan': '#CBBCA8',
  'top:terracotta-hoodie': '#9C513B',
  'top:espresso-tee': '#2F221E',
  'top:denim-overshirt': '#3D5770',
  'top:oat-turtleneck': '#B67B46',
  'bottom:charcoal-trousers': '#2A2524',
  'bottom:indigo-jeans': '#2F435E',
  'bottom:camel-chinos': '#8E6D49',
  'bottom:pleated-skirt': '#52363B',
  'bottom:olive-joggers': '#45523E',
  'accessory:coffee-cup': '#6F4E37',
  'accessory:scarf': '#D89B62',
  'accessory:pushed-up-retro-visor': '#E6A845',
  'accessory:striped-terry-headband': '#CE6D5C',
  'bottom:carpentry-paint-trousers': '#9E7250',
  'bottom:wrap-culotte-pants': '#D9A15C',
  'accessory:twin-lens-vintage-camera': '#B8B5AC',
  'accessory:back-slung-ukulele': '#68432F',
  'shoes:two-tone-saddle-boots': '#EDE3D2',
  'shoes:led-rim-high-tops': '#82C9AC',
  'top:velvet-wrap-dress': '#EFE5D3',
  'bottom:pressed-tuxedo-trousers': '#543647',
  'bottom:midi-pleated-skirt': '#EBDED0',
  'shoes:velvet-block-heels': '#DEB762',
  'shoes:cap-toe-oxfords': '#3B211B',
  'accessory:glowing-pocket-console': '#92C49A',
  'accessory:stickered-laptop-clutch': '#E0A854',
  'accessory:silk-evening-bowtie': '#4C1E2B',
  'accessory:amber-pixel-specs': '#D98E46',
  'accessory:pearl-studs-pendant': '#DDB55C',
};

const VALID_SKIN_TONE_IDS = new Set([
  'porcelain',
  'warm-ivory',
  'warm-honey',
  'golden-tan',
  'rich-caramel',
  'deep-espresso',
]);

const VALID_HAIR_COLOR_IDS = new Set([
  'espresso',
  'chestnut',
  'honey-blonde',
  'auburn',
  'midnight',
  'ash-sage',
]);

const DEFAULT_FALLBACK_OUTFIT: OutfitConfig = {
  skinTone: 'warm-ivory',
  hairStyle: 'soft-bob',
  hairColor: 'espresso',
  top: 'cream-cardigan',
  bottom: 'charcoal-trousers',
  accessory: 'none',
};

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
const ITEM_ID_RE = /^[a-z0-9][a-z0-9_-]*$/;

const TOP_LEVEL_KEYS = new Set(['version', 'compositeOrder', 'groups', 'items', 'sets']);
const ITEM_REQUIRED_KEYS = new Set([
  'id',
  'slot',
  'label',
  'presentations',
  'group',
  'paletteHint',
  'sheets',
]);
const ITEM_ALLOWED_KEYS = new Set([
  ...ITEM_REQUIRED_KEYS,
  'hairFrontSheets',
  'skinMaskSheets',
]);
/** Slots whose patches can show bare skin that has to be tinted. */
const SKIN_MASK_SLOTS: readonly WardrobeSlot[] = ['top', 'bottom'];
const SET_REQUIRED_KEYS = new Set([
  'id',
  'label',
  'group',
  'presentations',
  'top',
  'bottom',
  'accessory',
]);

const VALID_PRESENTATION_SET = new Set<string>(WARDROBE_PRESENTATIONS);
const VALID_GROUP_SET = new Set<string>(WARDROBE_GROUPS);
const VALID_SLOT_SET = new Set<string>(WARDROBE_SLOTS);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function arraysEqual(a: unknown, b: readonly string[]): boolean {
  if (!Array.isArray(a) || a.length !== b.length) return false;
  for (let i = 0; i < b.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function validatePresentations(
  value: unknown,
  ctx: string,
  errors: string[],
): WardrobePresentation[] {
  if (!Array.isArray(value) || value.length === 0) {
    errors.push(`${ctx}.presentations must be a non-empty list`);
    return [];
  }
  const seen: WardrobePresentation[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || !VALID_PRESENTATION_SET.has(entry)) {
      errors.push(
        `${ctx}.presentations contains invalid value ${JSON.stringify(entry)}; expected one of ${JSON.stringify(WARDROBE_PRESENTATIONS)}`,
      );
    } else if (seen.includes(entry as WardrobePresentation)) {
      errors.push(`${ctx}.presentations contains duplicate value ${JSON.stringify(entry)}`);
    } else {
      seen.push(entry as WardrobePresentation);
    }
  }
  return seen;
}

function validateSheetMap(
  value: unknown,
  ctx: string,
  allowedPresentations: readonly WardrobePresentation[],
  errors: string[],
): void {
  if (!isPlainObject(value)) {
    errors.push(`${ctx} must be an object mapping presentation -> path`);
    return;
  }
  for (const [pres, url] of Object.entries(value)) {
    if (!VALID_PRESENTATION_SET.has(pres)) {
      errors.push(`${ctx} has invalid presentation key ${JSON.stringify(pres)}`);
    } else if (
      allowedPresentations.length > 0 &&
      !allowedPresentations.includes(pres as WardrobePresentation)
    ) {
      errors.push(
        `${ctx} defines key ${JSON.stringify(pres)} which is not listed in item presentations`,
      );
    }
    if (typeof url !== 'string' || url.trim().length === 0) {
      errors.push(`${ctx}[${JSON.stringify(pres)}] must be a non-empty string`);
    }
  }
}

/**
 * Validates unknown JSON data against Wardrobe Catalog schema v1
 * (100% parity with `tools/art-pipeline/wardrobe/catalog.py`).
 */
export function validateWardrobeCatalog(
  data: unknown,
  options: { checkReferences?: boolean } = {},
): WardrobeCatalogValidationResult {
  const checkReferences = options.checkReferences ?? true;
  const errors: string[] = [];

  if (!isPlainObject(data)) {
    return { ok: false, errors: ['Catalog root must be a JSON object'] };
  }

  const rootKeys = Object.keys(data);
  const missingRoot = [...TOP_LEVEL_KEYS].filter((k) => !Object.hasOwn(data, k)).sort();
  const extraRoot = rootKeys.filter((k) => !TOP_LEVEL_KEYS.has(k)).sort();
  if (missingRoot.length > 0) {
    errors.push(`Missing top-level keys: ${JSON.stringify(missingRoot)}`);
  }
  if (extraRoot.length > 0) {
    errors.push(`Unexpected top-level keys: ${JSON.stringify(extraRoot)}`);
  }

  if (typeof data.version !== 'number' || data.version !== WARDROBE_CATALOG_VERSION) {
    errors.push(
      `version must be ${WARDROBE_CATALOG_VERSION}, got ${JSON.stringify(data.version)}`,
    );
  }

  if (!arraysEqual(data.compositeOrder, WARDROBE_COMPOSITE_ORDER)) {
    errors.push(
      `compositeOrder must be ${JSON.stringify(WARDROBE_COMPOSITE_ORDER)}, got ${JSON.stringify(data.compositeOrder)}`,
    );
  }

  if (!arraysEqual(data.groups, WARDROBE_GROUPS)) {
    errors.push(
      `groups must be ${JSON.stringify(WARDROBE_GROUPS)}, got ${JSON.stringify(data.groups)}`,
    );
  }

  const seenItemSlots = new Map<string, string>();
  if (!Array.isArray(data.items)) {
    errors.push('items must be a list');
  } else {
    data.items.forEach((item, idx) => {
      const ctx = `items[${idx}]`;
      if (!isPlainObject(item)) {
        errors.push(`${ctx} must be an object`);
        return;
      }

      const itemKeys = Object.keys(item);
      const missing = [...ITEM_REQUIRED_KEYS].filter((k) => !Object.hasOwn(item, k)).sort();
      const extra = itemKeys.filter((k) => !ITEM_ALLOWED_KEYS.has(k)).sort();
      if (missing.length > 0) {
        errors.push(`${ctx} missing required keys: ${JSON.stringify(missing)}`);
      }
      if (extra.length > 0) {
        errors.push(`${ctx} has unexpected keys: ${JSON.stringify(extra)}`);
      }

      const itemId = item.id;
      const slot = item.slot;
      if (typeof itemId !== 'string' || !ITEM_ID_RE.test(itemId)) {
        errors.push(`${ctx}.id must match ${ITEM_ID_RE.source}, got ${JSON.stringify(itemId)}`);
      } else if (seenItemSlots.has(itemId)) {
        errors.push(`Duplicate item id ${JSON.stringify(itemId)} at ${ctx}`);
      } else if (typeof slot === 'string') {
        seenItemSlots.set(itemId, slot);
      }

      if (typeof slot !== 'string' || !VALID_SLOT_SET.has(slot)) {
        errors.push(
          `${ctx}.slot must be one of ${JSON.stringify(WARDROBE_SLOTS)}, got ${JSON.stringify(slot)}`,
        );
      }

      if (typeof item.label !== 'string' || item.label.trim().length === 0) {
        errors.push(`${ctx}.label must be a non-empty string`);
      }

      const presentations = validatePresentations(item.presentations, ctx, errors);

      if (typeof item.group !== 'string' || !VALID_GROUP_SET.has(item.group)) {
        errors.push(
          `${ctx}.group must be one of ${JSON.stringify(WARDROBE_GROUPS)}, got ${JSON.stringify(item.group)}`,
        );
      }

      if (typeof item.paletteHint !== 'string' || !HEX_COLOR_RE.test(item.paletteHint)) {
        errors.push(
          `${ctx}.paletteHint must be a 6-digit hex color (#RRGGBB), got ${JSON.stringify(item.paletteHint)}`,
        );
      }

      validateSheetMap(item.sheets, `${ctx}.sheets`, presentations, errors);

      if (Object.hasOwn(item, 'hairFrontSheets')) {
        if (slot !== 'hair') {
          errors.push(`${ctx}.hairFrontSheets is only allowed when slot == 'hair'`);
        }
        validateSheetMap(item.hairFrontSheets, `${ctx}.hairFrontSheets`, presentations, errors);
      }

      if (Object.hasOwn(item, 'skinMaskSheets')) {
        if (!SKIN_MASK_SLOTS.includes(slot as WardrobeSlot)) {
          errors.push(
            `${ctx}.skinMaskSheets is only allowed when slot is one of ${JSON.stringify(SKIN_MASK_SLOTS)}`,
          );
        }
        validateSheetMap(item.skinMaskSheets, `${ctx}.skinMaskSheets`, presentations, errors);
        if (isPlainObject(item.sheets) && isPlainObject(item.skinMaskSheets)) {
          for (const presentation of Object.keys(item.skinMaskSheets).sort()) {
            if (!Object.hasOwn(item.sheets, presentation)) {
              errors.push(`${ctx}.skinMaskSheets['${presentation}'] has no matching sheet`);
            }
          }
        }
      }
    });
  }

  const seenSetIds = new Set<string>();
  if (!Array.isArray(data.sets)) {
    errors.push('sets must be a list');
  } else {
    data.sets.forEach((outfitSet, idx) => {
      const ctx = `sets[${idx}]`;
      if (!isPlainObject(outfitSet)) {
        errors.push(`${ctx} must be an object`);
        return;
      }

      const setKeys = Object.keys(outfitSet);
      const missing = [...SET_REQUIRED_KEYS].filter((k) => !Object.hasOwn(outfitSet, k)).sort();
      const extra = setKeys.filter((k) => !SET_REQUIRED_KEYS.has(k)).sort();
      if (missing.length > 0) {
        errors.push(`${ctx} missing required keys: ${JSON.stringify(missing)}`);
      }
      if (extra.length > 0) {
        errors.push(`${ctx} has unexpected keys: ${JSON.stringify(extra)}`);
      }

      const setId = outfitSet.id;
      if (typeof setId !== 'string' || !ITEM_ID_RE.test(setId)) {
        errors.push(`${ctx}.id must match ${ITEM_ID_RE.source}, got ${JSON.stringify(setId)}`);
      } else if (seenSetIds.has(setId)) {
        errors.push(`Duplicate set id ${JSON.stringify(setId)} at ${ctx}`);
      } else {
        seenSetIds.add(setId);
      }

      if (typeof outfitSet.label !== 'string' || outfitSet.label.trim().length === 0) {
        errors.push(`${ctx}.label must be a non-empty string`);
      }

      if (typeof outfitSet.group !== 'string' || !VALID_GROUP_SET.has(outfitSet.group)) {
        errors.push(
          `${ctx}.group must be one of ${JSON.stringify(WARDROBE_GROUPS)}, got ${JSON.stringify(outfitSet.group)}`,
        );
      }

      validatePresentations(outfitSet.presentations, ctx, errors);

      for (const refSlot of ['top', 'bottom', 'accessory'] as const) {
        const refId = outfitSet[refSlot];
        if (typeof refId !== 'string' || refId.trim().length === 0) {
          errors.push(`${ctx}.${refSlot} must be a non-empty string`);
          continue;
        }
        if (checkReferences && seenItemSlots.size > 0) {
          if (refSlot === 'accessory' && refId === 'none') continue;
          const actualSlot = seenItemSlots.get(refId);
          if (actualSlot === undefined) {
            errors.push(`${ctx}.${refSlot} references unknown item id ${JSON.stringify(refId)}`);
          } else if (actualSlot !== refSlot) {
            errors.push(
              `${ctx}.${refSlot} references item ${JSON.stringify(refId)} with slot ${JSON.stringify(actualSlot)}`,
            );
          }
        }
      }
    });
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, catalog: data as unknown as WardrobeCatalog };
}

const validatedDefault = validateWardrobeCatalog(rawCatalog);
if (!validatedDefault.ok) {
  throw new Error(
    `Invalid bundled wardrobeCatalog.json:\n  - ${validatedDefault.errors.join('\n  - ')}`,
  );
}

const DEFAULT_WARDROBE_CATALOG: WardrobeCatalog = validatedDefault.catalog;

/** Returns the validated bundled wardrobe catalog (schema v1). */
export function getWardrobeCatalog(): WardrobeCatalog {
  return DEFAULT_WARDROBE_CATALOG;
}

/** Returns optional dual-tone swatch accent hex for a catalog item, if defined. */
export function getCatalogItemAccentHex(slot: WardrobeSlot, id: string): string | undefined {
  return ITEM_ACCENT_HEX[`${slot}:${id}`];
}

/** Returns all items for a slot, optionally filtered by style group (`'all'` returns every group). */
/** True when a catalog item or set lists the given presentation. */
export function isAvailableForPresentation(
  entry: { presentations: readonly WardrobePresentation[] },
  presentation: WardrobePresentation,
): boolean {
  return entry.presentations.includes(presentation);
}

/**
 * Presentation an outfit renders as, matching `resolveNb3Presentation` in the engine:
 * an explicit presentation wins, otherwise a pleated skirt implies female and the
 * default is male.
 */
export function resolveOutfitPresentation(
  outfit: { presentation?: unknown; bottom?: unknown; pants?: unknown } | null | undefined,
): WardrobePresentation {
  if (outfit?.presentation === 'female') return 'female';
  if (outfit?.presentation === 'male') return 'male';
  const lower = outfit?.pants ?? outfit?.bottom;
  return lower === 'pleated-skirt' ? 'female' : 'male';
}

/**
 * Returns all items for a slot, optionally filtered by style group (`'all'` returns every group)
 * and by presentation (items whose `presentations` list excludes it are hidden).
 */
export function getCatalogItemsBySlot(
  slot: WardrobeSlot,
  group?: WardrobeGroup | 'all',
  catalog: WardrobeCatalog = DEFAULT_WARDROBE_CATALOG,
  presentation?: WardrobePresentation,
): WardrobeCatalogItem[] {
  return catalog.items.filter(
    (item) =>
      item.slot === slot &&
      (!group || group === 'all' || item.group === group) &&
      (!presentation || isAvailableForPresentation(item, presentation)),
  );
}

/** Returns all curated sets, optionally filtered by style group (`'all'` returns every group). */
export function getCatalogSets(
  group?: WardrobeGroup | 'all',
  catalog: WardrobeCatalog = DEFAULT_WARDROBE_CATALOG,
  presentation?: WardrobePresentation,
): WardrobeCatalogSet[] {
  return catalog.sets.filter(
    (set) =>
      (!group || group === 'all' || set.group === group) &&
      (!presentation || isAvailableForPresentation(set, presentation)),
  );
}

/** Finds a single catalog item by exact `(slot, id)`, or `null` if absent. */
export function getCatalogItem(
  slot: WardrobeSlot,
  id: string | null | undefined,
  catalog: WardrobeCatalog = DEFAULT_WARDROBE_CATALOG,
): WardrobeCatalogItem | null {
  if (typeof id !== 'string' || id.length === 0) return null;
  return catalog.items.find((item) => item.slot === slot && item.id === id) ?? null;
}

/**
 * Resolves the NB3 4x3 layer sheet URL for `(slot, id, presentation)`, or `null`
 * when the item is unknown or has no art sheet yet for that presentation.
 */
export function getLayerSheetUrl(
  slot: WardrobeSlot,
  id: string | null | undefined,
  presentation: WardrobePresentation,
  catalog: WardrobeCatalog = DEFAULT_WARDROBE_CATALOG,
): string | null {
  const item = getCatalogItem(slot, id, catalog);
  if (!item) return null;
  const url = Object.hasOwn(item.sheets, presentation) ? item.sheets[presentation] : undefined;
  return typeof url === 'string' && url.trim().length > 0 ? url : null;
}

/**
 * Resolves the optional `hairFront` alpha-matte sheet URL for `(hairStyleId, presentation)`,
 * or `null` if no front-hair matte is registered for that hairstyle + presentation.
 */
export function getHairFrontSheetUrl(
  hairStyleId: string | null | undefined,
  presentation: WardrobePresentation,
  catalog: WardrobeCatalog = DEFAULT_WARDROBE_CATALOG,
): string | null {
  const item = getCatalogItem('hair', hairStyleId, catalog);
  if (!item?.hairFrontSheets) return null;
  const url = Object.hasOwn(item.hairFrontSheets, presentation)
    ? item.hairFrontSheets[presentation]
    : undefined;
  return typeof url === 'string' && url.trim().length > 0 ? url : null;
}

/**
 * Resolves the skin mask that belongs to a garment's layer sheet, or `null` when the
 * garment shows no bare skin or has no sheet for the presentation.
 */
export function getSkinMaskSheetUrl(
  slot: 'top' | 'bottom',
  id: string | null | undefined,
  presentation: WardrobePresentation,
  catalog: WardrobeCatalog = DEFAULT_WARDROBE_CATALOG,
): string | null {
  if (!getLayerSheetUrl(slot, id, presentation, catalog)) return null;
  const masks = getCatalogItem(slot, id, catalog)?.skinMaskSheets;
  const url = masks && Object.hasOwn(masks, presentation) ? masks[presentation] : undefined;
  return typeof url === 'string' && url.trim().length > 0 ? url : null;
}

function isEquippable(
  slot: WardrobeSlot,
  id: string,
  presentation: WardrobePresentation,
  catalog: WardrobeCatalog,
): boolean {
  const item = getCatalogItem(slot, id, catalog);
  return item !== null && isAvailableForPresentation(item, presentation);
}

/**
 * Resolves one equipped slot id. Unknown ids, and ids whose catalog item is not
 * offered for `presentation` (for example a male-only jacket on a female avatar),
 * fall back to `fallbackId` when that is valid for the presentation, then to the
 * first item of the slot offered for it.
 */
function resolveValidSlotId(
  slot: WardrobeSlot,
  candidate: unknown,
  fallbackId: string,
  catalog: WardrobeCatalog,
  presentation: WardrobePresentation,
): string {
  if (typeof candidate === 'string') {
    if (slot === 'accessory' && candidate === 'none') return 'none';
    if (isEquippable(slot, candidate, presentation, catalog)) return candidate;
  }
  if (slot === 'accessory' && fallbackId === 'none') return 'none';
  if (isEquippable(slot, fallbackId, presentation, catalog)) return fallbackId;
  const first = getCatalogItemsBySlot(slot, undefined, catalog, presentation)[0];
  if (first) return first.id;
  return slot === 'accessory' ? 'none' : fallbackId;
}

/**
 * Validates an equipped outfit's item IDs (`hairStyle`, `top`, `bottom`, `accessory`)
 * plus `skinTone`, `hairColor`, and `presentation` against the catalog with safe fallbacks
 * so unknown or stale IDs never break rendering or UI pickers.
 */
export function validateEquippedOutfit(
  outfit: Partial<OutfitConfig> | null | undefined,
  fallback: OutfitConfig = DEFAULT_FALLBACK_OUTFIT,
  catalog: WardrobeCatalog = DEFAULT_WARDROBE_CATALOG,
): OutfitConfig {
  const source = (outfit ?? {}) as Partial<Record<keyof OutfitConfig, unknown>>;

  const rawSkin = Object.hasOwn(source, 'skinTone') ? source.skinTone : undefined;
  const skinTone =
    typeof rawSkin === 'string' && VALID_SKIN_TONE_IDS.has(rawSkin)
      ? rawSkin
      : VALID_SKIN_TONE_IDS.has(fallback.skinTone)
        ? fallback.skinTone
        : DEFAULT_FALLBACK_OUTFIT.skinTone;

  const rawHairColor = Object.hasOwn(source, 'hairColor') ? source.hairColor : undefined;
  const hairColor =
    typeof rawHairColor === 'string' && VALID_HAIR_COLOR_IDS.has(rawHairColor)
      ? rawHairColor
      : VALID_HAIR_COLOR_IDS.has(fallback.hairColor)
        ? fallback.hairColor
        : DEFAULT_FALLBACK_OUTFIT.hairColor;

  const rawPres = Object.hasOwn(source, 'presentation') ? source.presentation : undefined;
  const presentation: WardrobePresentation | undefined =
    rawPres === 'male' || rawPres === 'female'
      ? rawPres
      : fallback.presentation === 'male' || fallback.presentation === 'female'
        ? fallback.presentation
        : undefined;
  const presentationForItems =
    presentation ??
    resolveOutfitPresentation({
      bottom: Object.hasOwn(source, 'bottom') ? source.bottom : fallback.bottom,
    });

  const hairStyle = resolveValidSlotId(
    'hair',
    Object.hasOwn(source, 'hairStyle') ? source.hairStyle : undefined,
    fallback.hairStyle,
    catalog,
    presentationForItems,
  );
  const top = resolveValidSlotId(
    'top',
    Object.hasOwn(source, 'top') ? source.top : undefined,
    fallback.top,
    catalog,
    presentationForItems,
  );
  const bottom = resolveValidSlotId(
    'bottom',
    Object.hasOwn(source, 'bottom') ? source.bottom : undefined,
    fallback.bottom,
    catalog,
    presentationForItems,
  );
  const accessory = resolveValidSlotId(
    'accessory',
    Object.hasOwn(source, 'accessory') ? source.accessory : undefined,
    fallback.accessory,
    catalog,
    presentationForItems,
  );
  const shoes = resolveShoesId(
    Object.hasOwn(source, 'shoes') ? source.shoes : undefined,
    fallback.shoes,
    catalog,
    presentationForItems,
  );

  return {
    ...(presentation ? { presentation } : {}),
    skinTone,
    hairStyle,
    hairColor,
    top,
    bottom,
    accessory,
    // Left out for default footwear so outfits saved before the shoes slot
    // keep their previous shape and cache key.
    ...(shoes !== DEFAULT_SHOES_ID ? { shoes } : {}),
  };
}

/** Footwear id meaning the shoes already painted on the bottom. */
export const DEFAULT_SHOES_ID = 'none';

/**
 * Resolves the optional shoes slot. Unlike clothing slots, an unknown or
 * unavailable id falls back to the default footwear rather than to the first
 * catalog shoe, so a stale id never puts boots on an avatar by accident.
 */
function resolveShoesId(
  candidate: unknown,
  fallbackId: string | undefined,
  catalog: WardrobeCatalog,
  presentation: WardrobePresentation,
): string {
  if (candidate === DEFAULT_SHOES_ID) return DEFAULT_SHOES_ID;
  if (typeof candidate === 'string' && isEquippable('shoes', candidate, presentation, catalog)) {
    return candidate;
  }
  // A missing or stale id keeps the fallback footwear when that is still valid,
  // and otherwise returns to the footwear painted on the bottom.
  if (
    typeof fallbackId === 'string' &&
    fallbackId !== DEFAULT_SHOES_ID &&
    isEquippable('shoes', fallbackId, presentation, catalog)
  ) {
    return fallbackId;
  }
  return DEFAULT_SHOES_ID;
}
