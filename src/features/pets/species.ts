import { PET_PALETTES, resolvePetCoat } from '@/engine/petPalettes';
import type { PetMood, PetSpecies } from '@/lib/supabase/client';

/**
 * The six species as pixel art in code. Each is a few layers of letters, colored
 * by its coat, and comes out as one SVG path per color. Drawn facing right.
 */

export interface PetCoat {
  id: string;
  label: string;
  base: string;
  /** Far legs and wing tips. */
  shade: string;
  /** Muzzle, belly and paws. */
  light: string;
  /** Stripes, ears or tips, depending on the species. */
  accent: string;
  /** Primary swatch pill hex for the coat selector UI. */
  swatchHex: string;
  /** Secondary diagonal-split swatch pill hex for the coat selector UI. */
  swatchSecondaryHex: string;
  /** True when this coat matches the unmodified base NB3 sprite sheet. */
  isBaseArt: boolean;
}

/** rest: curled up. The two walk poses alternate. */
export type PetPose = 'idle' | 'happy' | 'rest' | 'walk-a' | 'walk-b';

interface Layer {
  x: number;
  y: number;
  /** b base, s shade, l light, a accent, p pink, n nose, k beak, e eye. A dot is empty. */
  rows: readonly string[];
}

export interface PetSpeciesInfo {
  id: PetSpecies;
  label: string;
  /** Suggested when adopting. */
  names: readonly [string, ...string[]];
  coats: readonly [PetCoat, ...PetCoat[]];
  tail?: Layer;
  body: Layer;
  head: Layer;
  /** Left column and top row of each eye on the canvas. Every eye is 1 × 2. */
  eyes: readonly [number, number][];
}

export const PET_CANVAS = { width: 25, height: 20 };

const BODY: Layer = {
  x: 4, y: 10,
  rows: [
    '..bbbbbbbbb..',
    '.bbbbbbbbbbb.',
    'bbbbbbbbbbbbb',
    'bbbbbbbbbbbll',
    'bbbbbbbbbblll',
    '.bbbbbbbbbll.',
  ],
};

function coatsFor(species: PetSpecies): readonly [PetCoat, ...PetCoat[]] {
  const mapped = PET_PALETTES[species].map(
    (spec): PetCoat => ({
      id: spec.id,
      label: spec.label,
      base: spec.procedural.fur,
      shade: spec.procedural.shade,
      light: spec.procedural.bib,
      accent: spec.procedural.accent,
      swatchHex: spec.swatchHex,
      swatchSecondaryHex: spec.swatchSecondaryHex,
      isBaseArt: spec.isBaseArt,
    }),
  );
  return mapped as [PetCoat, ...PetCoat[]];
}

export const PET_SPECIES: readonly PetSpeciesInfo[] = [
  {
    id: 'cat', label: 'Cat', names: ['Miso', 'Clementine', 'Pebble'],
    coats: coatsFor('cat'),
    tail: { x: 1, y: 5, rows: ['.bb.', 'ba..', 'bb..', 'ba..', 'bbb.', '.bbb', '..bb'] },
    body: {
      ...BODY,
      rows: [
        '..babbabbbb..',
        '.bbabbabbbbb.',
        'bbbabbabbbbbb',
        'bbbbbbbbbbbll',
        'bbbbbbbbbblll',
        '.bbbbbbbbbll.',
      ],
    },
    head: {
      x: 12, y: 3,
      rows: [
        'b........b',
        'bb......bb',
        'bpbbaabbpb',
        'bbbbaabbbb',
        'bbbbbbbbbb',
        'bbbebbbbeb',
        'bbbebnnbeb',
        'bbpllllllp',
        '.bbllllll.',
      ],
    },
    eyes: [[15, 8], [20, 8]],
  },
  {
    id: 'dog', label: 'Dog', names: ['Biscuit', 'Waffles', 'Juno'],
    coats: coatsFor('dog'),
    tail: { x: 1, y: 7, rows: ['bb...', 'bbb..', '.bbb.', '..bbb'] },
    body: BODY,
    head: {
      x: 11, y: 3,
      rows: [
        '...bbbbbb...',
        '.abbbbbbbba.',
        'aabbbbbbbbaa',
        'aabbbbbbbbaa',
        'aabbebbbbeaa',
        'aabbebbbbeaa',
        'aabbblnnllaa',
        '.a.bllllll..',
        '....bllpl...',
      ],
    },
    eyes: [[15, 7], [20, 7]],
  },
  {
    id: 'bunny', label: 'Bunny', names: ['Mochi', 'Clover', 'Dandelion'],
    coats: coatsFor('bunny'),
    tail: { x: 2, y: 11, rows: ['.ll', 'lll', 'lll', '.l.'] },
    body: BODY,
    head: {
      x: 12, y: 1,
      rows: [
        '..bb...bb.',
        '.bpb..bpb.',
        '.bpb..bpb.',
        '.bpb..bpb.',
        '.bbb..bbb.',
        '.bbbbbbbb.',
        'bbbbbbbbbb',
        'bbbebbbbeb',
        'bbbebppbeb',
        'bbpllllllp',
        '.bbllllll.',
      ],
    },
    eyes: [[15, 8], [20, 8]],
  },
  {
    id: 'fox', label: 'Fox', names: ['Maple', 'Ember', 'Saffron'],
    coats: coatsFor('fox'),
    tail: {
      x: 0, y: 7,
      rows: ['.ll...', 'llbb..', 'lbbbb.', 'bbbbbb', '.bbbbb', '..bbbb', '...bbb'],
    },
    body: BODY,
    head: {
      x: 12, y: 2,
      rows: [
        'a........a',
        'ab......ba',
        'bpb....bpb',
        'bppbbbbppb',
        'bbbbbbbbbb',
        'bbbbbbbbbb',
        'lbbebbbbeb',
        'llbebbbbel',
        'llllllnnll',
        '.llllllll.',
      ],
    },
    eyes: [[15, 8], [20, 8]],
  },
  {
    id: 'shiba', label: 'Shiba', names: ['Yuzu', 'Tofu', 'Hana'],
    coats: coatsFor('shiba'),
    tail: { x: 2, y: 6, rows: ['.bbb.', 'blllb', 'blbbb', '.bbbb', '..bb.'] },
    body: BODY,
    head: {
      x: 12, y: 3,
      rows: [
        '.a......a.',
        'bbb....bbb',
        'bpbbbbbbpb',
        'bbbbbbbbbb',
        'bbblbbbblb',
        'bbbebbbbeb',
        'bllelnnlel',
        'blllllllll',
        '.bllllll..',
      ],
    },
    eyes: [[15, 8], [20, 8]],
  },
  {
    id: 'owl', label: 'Owl', names: ['Juniper', 'Sage', 'Hoot'],
    coats: coatsFor('owl'),
    body: {
      x: 6, y: 9,
      rows: [
        'sbbllllllbbs',
        'ssblalalalbs',
        'sslallalllss',
        'ssblalalalss',
        'ssbllllllbss',
        '.sbllllllbs.',
        '..bbbbbbbb..',
      ],
    },
    head: {
      x: 6, y: 1,
      rows: [
        'b..........b',
        'bb........bb',
        'bbbbbbbbbbbb',
        'bblllbblllbb',
        'bllellllellb',
        'bllellllellb',
        'bblllkklllbb',
        '.bbllkkllbb.',
      ],
    },
    eyes: [[9, 5], [14, 5]],
  },
];

const byId = new Map(PET_SPECIES.map((info) => [info.id, info]));

export function speciesInfo(id: PetSpecies): PetSpeciesInfo {
  return byId.get(id) ?? PET_SPECIES[0]!;
}

/** Resolves canonical IDs, species-scoped legacy aliases, and legacy hexes, falling back to default. */
export function findCoat(species: PetSpecies, variant: string): PetCoat {
  const resolved = resolvePetCoat(species, variant);
  const { coats } = speciesInfo(species);
  return coats.find((option) => option.id === resolved.id) ?? coats[0];
}

export const MOOD_LABELS: Record<PetMood, string> = {
  happy: 'Happy',
  playful: 'Playful',
  sleepy: 'Sleepy',
  curious: 'Curious',
  loved: 'Feeling loved',
};

const INK = '#33262a';

function mixWithInk(hex: string): string {
  const ink = [0x33, 0x26, 0x2a];
  return `#${[1, 3, 5]
    .map((at, i) => {
      const value = parseInt(hex.slice(at, at + 2), 16);
      return Math.round(value * 0.42 + ink[i]! * 0.58).toString(16).padStart(2, '0');
    })
    .join('')}`;
}

export interface PetPath {
  fill: string;
  d: string;
}

const cache = new Map<string, PetPath[]>();

/** One path per color on the PET_CANVAS, facing right. */
export function petSprite(species: PetSpecies, variant: string, pose: PetPose): PetPath[] {
  const info = speciesInfo(species);
  const palette = findCoat(species, variant);
  const key = `${info.id}/${palette.id}/${pose}`;
  const known = cache.get(key);
  if (known) return known;

  const { width, height } = PET_CANVAS;
  const canvas: (string | null)[] = new Array(width * height).fill(null);
  const outline = mixWithInk(palette.shade);
  const colors: Record<string, string> = {
    b: palette.base, s: palette.shade, l: palette.light, a: palette.accent,
    p: '#eba394', n: INK, k: '#e2a24a', e: INK,
  };
  const put = (x: number, y: number, fill: string) => {
    if (x >= 0 && y >= 0 && x < width && y < height) canvas[y * width + x] = fill;
  };
  /** Paints a layer with a line around it, which also sets it off from the one behind. */
  const paint = ({ x, y, rows }: Layer) => {
    const filled = (cx: number, cy: number) => (rows[cy]?.[cx] ?? '.') !== '.';
    for (let cy = -1; cy <= rows.length; cy++) {
      for (let cx = -1; cx <= rows[0]!.length; cx++) {
        const letter = rows[cy]?.[cx] ?? '.';
        if (letter !== '.') put(x + cx, y + cy, colors[letter]!);
        else if (filled(cx - 1, cy) || filled(cx + 1, cy) || filled(cx, cy - 1) || filled(cx, cy + 1)) {
          put(x + cx, y + cy, outline);
        }
      }
    }
  };

  const isOwl = info.id === 'owl';
  // Lying down, the legs disappear under the body.
  const drop = pose === 'rest' ? (isOwl ? 2 : 3) : 0;
  const lowered = (layer: Layer): Layer => ({ ...layer, y: layer.y + drop });

  if (info.tail) paint(lowered(info.tail));
  if (isOwl) {
    if (pose !== 'rest') {
      const [left, right] = pose === 'walk-a' ? [-1, 0] : pose === 'walk-b' ? [0, -1] : [0, 0];
      paint({ x: 8, y: 16 + left, rows: ['kkk'] });
      paint({ x: 13, y: 16 + right, rows: ['kkk'] });
    }
  } else if (pose !== 'rest') {
    const stride = pose === 'walk-a' ? 1 : pose === 'walk-b' ? -1 : 0;
    const leg = (x: number, lift: number, near: boolean) =>
      paint({ x, y: 14 - lift, rows: near ? ['bb', 'bb', 'bb', 'll'] : ['ss', 'ss', 'ss', 'ss'] });
    leg(7 - stride * 2, stride < 0 ? 1 : 0, false);
    leg(14 + stride, stride > 0 ? 1 : 0, false);
    leg(5 + stride, stride > 0 ? 1 : 0, true);
    leg(12 - stride, stride < 0 ? 1 : 0, true);
  }
  paint(lowered(info.body));
  paint(lowered(info.head));

  if (pose === 'happy' || pose === 'rest') {
    for (const [ex, top] of info.eyes) {
      const ey = top + drop;
      const around = canvas[ey * width + ex - 1] ?? palette.base;
      put(ex, ey, around);
      put(ex, ey + 1, around);
      // A row above the nose, or the lids and the nose would run into one line.
      if (pose === 'rest') for (const dx of [-1, 0, 1]) put(ex + dx, ey, INK);
      else {
        put(ex, ey - 1, INK);
        put(ex - 1, ey, INK);
        put(ex + 1, ey, INK);
      }
    }
  }

  const runs = new Map<string, string>();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const fill = canvas[y * width + x];
      if (!fill) continue;
      const from = x;
      while (x + 1 < width && canvas[y * width + x + 1] === fill) x++;
      const length = x + 1 - from;
      runs.set(fill, `${runs.get(fill) ?? ''}M${from} ${y}h${length}v1h-${length}z`);
    }
  }
  const paths = [...runs].map(([fill, d]) => ({ fill, d }));
  cache.set(key, paths);
  return paths;
}
