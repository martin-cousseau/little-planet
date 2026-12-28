import type { PetPalette, PetSpecies } from './types';

/**
 * Single source of truth for species-specific Sunlit Conservatory pet coat palettes.
 *
 * Each species defines 5–6 curated coats with exactly one `isBaseArt: true` default coat
 * at index 0 matching the unmodified Gemini Nano Banana 3 (NB3) sprite sheet art.
 * Legacy variant slugs (including SQL default `'classic'`) and legacy hex values are
 * mapped per species via `aliases`.
 */
export interface PetCoatSpec {
  readonly id: string;
  readonly label: string;
  /** True for the single coat per species that matches the base NB3 PNG art verbatim. */
  readonly isBaseArt: boolean;
  /** Primary swatch pill color shown in the coat picker. */
  readonly swatchHex: string;
  /** Secondary diagonal-split swatch pill color shown in the coat picker. */
  readonly swatchSecondaryHex: string;
  /** Target primary coat color for NB3 luminance-preserving Canvas2D recoloring. */
  readonly primaryHex: string;
  /** Target secondary coat color (chest/muzzle/paws/urajiro/facial disc/tail tip). */
  readonly secondaryHex: string;
  /** Optional target accent color (fox dark stockings/ear-backs, cat tabby stripe contrast). */
  readonly accentHex?: string;
  /** Four-color palette for the procedural Canvas2D fallback and legacy SVG PetSprite. */
  readonly procedural: PetPalette;
  /** Species-scoped legacy slugs & hex strings resolved case-insensitively to this coat. */
  readonly aliases?: readonly string[];
}

export const PET_PALETTES: Readonly<Record<PetSpecies, readonly [PetCoatSpec, ...PetCoatSpec[]]>> = {
  cat: [
    {
      id: 'ginger-marmalade',
      label: 'Ginger Marmalade',
      isBaseArt: true,
      swatchHex: '#e4a359',
      swatchSecondaryHex: '#fae4c1',
      primaryHex: '#e4a359',
      secondaryHex: '#fae4c1',
      procedural: { fur: '#e4a359', shade: '#c97941', bib: '#fae4c1', accent: '#b6643a' },
      aliases: ['classic', 'marmalade', '#e8a765', '#e4a359'],
    },
    {
      id: 'tuxedo-ink',
      label: 'Tuxedo Ink',
      isBaseArt: false,
      swatchHex: '#3a3842',
      swatchSecondaryHex: '#f5efe6',
      primaryHex: '#3a3842',
      secondaryHex: '#f5efe6',
      procedural: { fur: '#3a3842', shade: '#28262e', bib: '#f5efe6', accent: '#3a3842' },
      aliases: ['tuxedo', '#4c4a55', '#3a3842'],
    },
    {
      id: 'cream-siamese',
      label: 'Cream Siamese',
      isBaseArt: false,
      swatchHex: '#ece0cb',
      swatchSecondaryHex: '#7a5d4d',
      primaryHex: '#ece0cb',
      secondaryHex: '#faf3e6',
      accentHex: '#7a5d4d',
      procedural: { fur: '#ece0cb', shade: '#d3c1a8', bib: '#faf3e6', accent: '#7a5d4d' },
      aliases: ['snow', 'siamese', '#f4ede2', '#ece0cb'],
    },
    {
      id: 'silver-tabby',
      label: 'Silver Tabby',
      isBaseArt: false,
      swatchHex: '#9ba3ab',
      swatchSecondaryHex: '#eef1f3',
      primaryHex: '#9ba3ab',
      secondaryHex: '#eef1f3',
      procedural: { fur: '#9ba3ab', shade: '#7b858d', bib: '#eef1f3', accent: '#6d767f' },
      aliases: ['smoke', 'smoke-tabby', '#9aa3a8', '#9ba3ab'],
    },
    {
      id: 'warm-calico',
      label: 'Warm Calico',
      isBaseArt: false,
      swatchHex: '#f0dfc6',
      swatchSecondaryHex: '#c66534',
      primaryHex: '#f0dfc6',
      secondaryHex: '#fcf6ec',
      accentHex: '#c66534',
      procedural: { fur: '#f0dfc6', shade: '#d6bfa0', bib: '#fcf6ec', accent: '#c66534' },
      aliases: ['calico', '#f0dfc6'],
    },
    {
      id: 'espresso',
      label: 'Espresso',
      isBaseArt: false,
      swatchHex: '#593a2e',
      swatchSecondaryHex: '#dfc9b2',
      primaryHex: '#593a2e',
      secondaryHex: '#dfc9b2',
      procedural: { fur: '#593a2e', shade: '#412920', bib: '#dfc9b2', accent: '#3d251d' },
      aliases: ['#593a2e'],
    },
  ],
  dog: [
    {
      id: 'golden-honey',
      label: 'Golden Honey',
      isBaseArt: true,
      swatchHex: '#ecbc7c',
      swatchSecondaryHex: '#f6d8aa',
      primaryHex: '#ecbc7c',
      secondaryHex: '#f6d8aa',
      procedural: { fur: '#ecbc7c', shade: '#cd8752', bib: '#f6d8aa', accent: '#c08a4c' },
      aliases: ['classic', 'golden', '#e3b778', '#ecbc7c'],
    },
    {
      id: 'warm-chocolate',
      label: 'Warm Chocolate',
      isBaseArt: false,
      swatchHex: '#7c4f38',
      swatchSecondaryHex: '#b98d6d',
      primaryHex: '#7c4f38',
      secondaryHex: '#b98d6d',
      procedural: { fur: '#7c4f38', shade: '#5d3927', bib: '#b98d6d', accent: '#5a3524' },
      aliases: ['chocolate', '#8b5e45', '#7c4f38'],
    },
    {
      id: 'biscuit-cream',
      label: 'Biscuit Cream',
      isBaseArt: false,
      swatchHex: '#efe0c6',
      swatchSecondaryHex: '#fbf4e6',
      primaryHex: '#efe0c6',
      secondaryHex: '#fbf4e6',
      procedural: { fur: '#efe0c6', shade: '#d4c1a3', bib: '#fbf4e6', accent: '#c6b08f' },
      aliases: ['spotted', 'biscuit', '#f3ece1', '#efe0c6'],
    },
    {
      id: 'midnight-black',
      label: 'Midnight Black',
      isBaseArt: false,
      swatchHex: '#37363e',
      swatchSecondaryHex: '#5c5a66',
      primaryHex: '#37363e',
      secondaryHex: '#5c5a66',
      procedural: { fur: '#37363e', shade: '#26252b', bib: '#5c5a66', accent: '#2f2e36' },
      aliases: ['midnight', 'black', '#37363e'],
    },
    {
      id: 'cinnamon-coat',
      label: 'Cinnamon Coat',
      isBaseArt: false,
      swatchHex: '#c66e43',
      swatchSecondaryHex: '#e6b48b',
      primaryHex: '#c66e43',
      secondaryHex: '#e6b48b',
      procedural: { fur: '#c66e43', shade: '#9e512e', bib: '#e6b48b', accent: '#964927' },
      aliases: ['cinnamon', '#c66e43'],
    },
    {
      id: 'ash-merle',
      label: 'Ash Merle',
      isBaseArt: false,
      swatchHex: '#979ea6',
      swatchSecondaryHex: '#e4e8ec',
      primaryHex: '#979ea6',
      secondaryHex: '#e4e8ec',
      procedural: { fur: '#979ea6', shade: '#767d86', bib: '#e4e8ec', accent: '#6d747d' },
      aliases: ['silver', 'merle', '#a9adb3', '#979ea6'],
    },
  ],
  shiba: [
    {
      id: 'red-sesame',
      label: 'Red Sesame',
      isBaseArt: true,
      swatchHex: '#e19452',
      swatchSecondaryHex: '#fae4bf',
      primaryHex: '#e19452',
      secondaryHex: '#fae4bf',
      procedural: { fur: '#e19452', shade: '#cd7443', bib: '#fae4bf', accent: '#d98948' },
      aliases: ['classic', '#d9955a', '#e19452'],
    },
    {
      id: 'cream-ivory',
      label: 'Cream Ivory',
      isBaseArt: false,
      swatchHex: '#ede0c8',
      swatchSecondaryHex: '#fcf6ec',
      primaryHex: '#ede0c8',
      secondaryHex: '#fcf6ec',
      procedural: { fur: '#ede0c8', shade: '#d4c2a3', bib: '#fcf6ec', accent: '#dcc9ab' },
      aliases: ['cream', '#f0dfc3', '#ede0c8'],
    },
    {
      id: 'black-and-tan',
      label: 'Black & Tan',
      isBaseArt: false,
      swatchHex: '#3b373d',
      swatchSecondaryHex: '#e5bc8e',
      primaryHex: '#3b373d',
      secondaryHex: '#e5bc8e',
      procedural: { fur: '#3b373d', shade: '#28252a', bib: '#e5bc8e', accent: '#c58a54' },
      aliases: ['black-tan', '#4a4347', '#3b373d'],
    },
    {
      id: 'roasted-sesame',
      label: 'Roasted Sesame',
      isBaseArt: false,
      swatchHex: '#9c6644',
      swatchSecondaryHex: '#f0e1ca',
      primaryHex: '#9c6644',
      secondaryHex: '#f0e1ca',
      procedural: { fur: '#9c6644', shade: '#7b4d31', bib: '#f0e1ca', accent: '#75482e' },
      aliases: ['sesame', 'dark-sesame', '#a8764f', '#9c6644'],
    },
    {
      id: 'honey-apricot',
      label: 'Honey Apricot',
      isBaseArt: false,
      swatchHex: '#ebb56b',
      swatchSecondaryHex: '#fdf0d8',
      primaryHex: '#ebb56b',
      secondaryHex: '#fdf0d8',
      procedural: { fur: '#ebb56b', shade: '#cc944d', bib: '#fdf0d8', accent: '#d89f54' },
      aliases: ['apricot', 'honey', '#ebb56b'],
    },
  ],
  owl: [
    {
      id: 'tawny-bark',
      label: 'Tawny Bark',
      isBaseArt: true,
      swatchHex: '#bb774a',
      swatchSecondaryHex: '#edd7b3',
      primaryHex: '#bb774a',
      secondaryHex: '#edd7b3',
      procedural: { fur: '#bb774a', shade: '#95593d', bib: '#edd7b3', accent: '#c79a6e' },
      aliases: ['classic', 'tawny', '#a97c58', '#bb774a'],
    },
    {
      id: 'snowy-frost',
      label: 'Snowy Frost',
      isBaseArt: false,
      swatchHex: '#e4e2dc',
      swatchSecondaryHex: '#fbf9f5',
      primaryHex: '#e4e2dc',
      secondaryHex: '#fbf9f5',
      procedural: { fur: '#e4e2dc', shade: '#c5c1b8', bib: '#fbf9f5', accent: '#b9b4aa' },
      aliases: ['snowy', '#f1eee8', '#e4e2dc'],
    },
    {
      id: 'barn-cream',
      label: 'Barn Cream',
      isBaseArt: false,
      swatchHex: '#d6a164',
      swatchSecondaryHex: '#fcf2e2',
      primaryHex: '#d6a164',
      secondaryHex: '#fcf2e2',
      procedural: { fur: '#d6a164', shade: '#b58046', bib: '#fcf2e2', accent: '#d9b17d' },
      aliases: ['barn', '#d9a768', '#d6a164'],
    },
    {
      id: 'dusk-slate',
      label: 'Dusk Slate',
      isBaseArt: false,
      swatchHex: '#6d7688',
      swatchSecondaryHex: '#e4e7ed',
      primaryHex: '#6d7688',
      secondaryHex: '#e4e7ed',
      procedural: { fur: '#6d7688', shade: '#525a6a', bib: '#e4e7ed', accent: '#8e97a8' },
      aliases: ['dusk', '#78808f', '#6d7688'],
    },
    {
      id: 'golden-amber',
      label: 'Golden Amber',
      isBaseArt: false,
      swatchHex: '#d48a3b',
      swatchSecondaryHex: '#f8e5c2',
      primaryHex: '#d48a3b',
      secondaryHex: '#f8e5c2',
      procedural: { fur: '#d48a3b', shade: '#ad6b28', bib: '#f8e5c2', accent: '#dfa154' },
      aliases: ['amber', 'golden', '#d48a3b'],
    },
  ],
  bunny: [
    {
      id: 'oat-cream',
      label: 'Oat Cream',
      isBaseArt: true,
      swatchHex: '#f4e4c8',
      swatchSecondaryHex: '#fff8ec',
      primaryHex: '#f4e4c8',
      secondaryHex: '#fff8ec',
      procedural: { fur: '#f4e4c8', shade: '#d4b89c', bib: '#fff8ec', accent: '#dec8ab' },
      aliases: ['classic', 'cream', '#efe2cd', '#f8e9d0', '#f4e4c8'],
    },
    {
      id: 'warm-cinnamon',
      label: 'Warm Cinnamon',
      isBaseArt: false,
      swatchHex: '#b67d5b',
      swatchSecondaryHex: '#f2dfca',
      primaryHex: '#b67d5b',
      secondaryHex: '#f2dfca',
      procedural: { fur: '#b67d5b', shade: '#925f43', bib: '#f2dfca', accent: '#9a674a' },
      aliases: ['cocoa', 'cinnamon', '#a87c5f', '#b67d5b'],
    },
    {
      id: 'snow-white',
      label: 'Snow White',
      isBaseArt: false,
      swatchHex: '#f5f4f0',
      swatchSecondaryHex: '#ffffff',
      primaryHex: '#f5f4f0',
      secondaryHex: '#ffffff',
      procedural: { fur: '#f5f4f0', shade: '#d8d5ce', bib: '#ffffff', accent: '#e5e2db' },
      aliases: ['snow', '#fbf7f0', '#f5f4f0'],
    },
    {
      id: 'dutch-charcoal',
      label: 'Dutch Charcoal',
      isBaseArt: false,
      swatchHex: '#4d4b54',
      swatchSecondaryHex: '#f5f3ef',
      primaryHex: '#4d4b54',
      secondaryHex: '#f5f3ef',
      procedural: { fur: '#4d4b54', shade: '#36343c', bib: '#f5f3ef', accent: '#3d3b43' },
      aliases: ['charcoal', 'dutch', '#4d4b54'],
    },
    {
      id: 'soft-lavender-grey',
      label: 'Soft Lavender-Grey',
      isBaseArt: false,
      swatchHex: '#b2aebc',
      swatchSecondaryHex: '#f3f1f7',
      primaryHex: '#b2aebc',
      secondaryHex: '#f3f1f7',
      procedural: { fur: '#b2aebc', shade: '#908c9b', bib: '#f3f1f7', accent: '#9d98a8' },
      aliases: ['cloud', 'lavender', '#c4cbd1', '#b2aebc'],
    },
  ],
  fox: [
    {
      id: 'autumn-red',
      label: 'Autumn Red',
      isBaseArt: true,
      swatchHex: '#e37e3f',
      swatchSecondaryHex: '#f7e4ca',
      primaryHex: '#e37e3f',
      secondaryHex: '#f7e4ca',
      accentHex: '#5b2923',
      procedural: { fur: '#e37e3f', shade: '#c65f36', bib: '#f7e4ca', accent: '#5b2923' },
      aliases: ['classic', 'red', '#dd7f4a', '#e37e3f'],
    },
    {
      id: 'arctic-snow',
      label: 'Arctic Snow',
      isBaseArt: false,
      swatchHex: '#eaecef',
      swatchSecondaryHex: '#fafbfd',
      primaryHex: '#eaecef',
      secondaryHex: '#fafbfd',
      accentHex: '#b0bac2',
      procedural: { fur: '#eaecef', shade: '#cbd1d7', bib: '#fafbfd', accent: '#b0bac2' },
      aliases: ['arctic', '#eef0f0', '#eaecef'],
    },
    {
      id: 'silver-dusk',
      label: 'Silver Dusk',
      isBaseArt: false,
      swatchHex: '#676b78',
      swatchSecondaryHex: '#e8e9ec',
      primaryHex: '#676b78',
      secondaryHex: '#e8e9ec',
      accentHex: '#32343d',
      procedural: { fur: '#676b78', shade: '#4c505c', bib: '#e8e9ec', accent: '#32343d' },
      aliases: ['silver', '#6d717b', '#676b78'],
    },
    {
      id: 'amber-sand',
      label: 'Amber Sand',
      isBaseArt: false,
      swatchHex: '#e8c184',
      swatchSecondaryHex: '#fff4e0',
      primaryHex: '#e8c184',
      secondaryHex: '#fff4e0',
      accentHex: '#a3794f',
      procedural: { fur: '#e8c184', shade: '#c99f62', bib: '#fff4e0', accent: '#a3794f' },
      aliases: ['sand', 'fennec', '#ecca97', '#e8c184'],
    },
    {
      id: 'espresso-cross',
      label: 'Espresso Cross',
      isBaseArt: false,
      swatchHex: '#6b4332',
      swatchSecondaryHex: '#ebd7c0',
      primaryHex: '#6b4332',
      secondaryHex: '#ebd7c0',
      accentHex: '#2f1d19',
      procedural: { fur: '#6b4332', shade: '#4e2f22', bib: '#ebd7c0', accent: '#2f1d19' },
      aliases: ['espresso', 'cross', '#6b4332'],
    },
  ],
};

const LOOKUP_BY_SPECIES: ReadonlyMap<PetSpecies, ReadonlyMap<string, PetCoatSpec>> = new Map(
  (Object.entries(PET_PALETTES) as [PetSpecies, readonly [PetCoatSpec, ...PetCoatSpec[]]][]).map(
    ([species, coats]) => {
      const map = new Map<string, PetCoatSpec>();
      for (const coat of coats) {
        map.set(coat.id.toLowerCase(), coat);
        if (coat.aliases) {
          for (const alias of coat.aliases) {
            const key = alias.trim().toLowerCase();
            if (key.length > 0 && !map.has(key)) {
              map.set(key, coat);
            }
          }
        }
      }
      return [species, map] as const;
    },
  ),
);

/** Returns the species' base-art default coat (index 0, `isBaseArt: true`). */
export function defaultPetCoat(species: PetSpecies): PetCoatSpec {
  const coats = PET_PALETTES[species] ?? PET_PALETTES.cat;
  return coats[0];
}

/**
 * Strictly resolves a canonical ID or species-scoped legacy alias/hex to a `PetCoatSpec`.
 * Returns `null` for empty, unknown, or cross-species values (e.g. fox + `'tuxedo'`).
 */
export function resolvePetCoatStrict(
  species: PetSpecies,
  variant: string | null | undefined,
): PetCoatSpec | null {
  if (typeof variant !== 'string') return null;
  const key = variant.trim().toLowerCase();
  if (key.length === 0) return null;
  const speciesMap = LOOKUP_BY_SPECIES.get(species);
  if (!speciesMap) return null;
  return speciesMap.get(key) ?? null;
}

/** Resolves any stored/incoming variant for a species, falling back to its base-art default. */
export function resolvePetCoat(
  species: PetSpecies,
  variant: string | null | undefined,
): PetCoatSpec {
  return resolvePetCoatStrict(species, variant) ?? defaultPetCoat(species);
}

/** Canonical coat ID for persistence, Realtime sync, and cache keys. */
export function canonicalPetVariant(
  species: PetSpecies,
  variant: string | null | undefined,
): string {
  return resolvePetCoat(species, variant).id;
}
