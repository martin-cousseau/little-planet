/**
 * Everything that can be placed in build mode.
 *
 * Furniture is described as a handful of solids in tile space and drawn as flat
 * SVG through the same 2:1 projection as the world. One description therefore
 * gives the icon, all four rotations and every color, and always fits its tiles.
 */

export type CatalogCategory = 'seating' | 'tables' | 'plants' | 'lighting' | 'decor';
export type Rotation = 0 | 1 | 2 | 3;

export const CATALOG_CATEGORIES: { id: CatalogCategory; label: string }[] = [
  { id: 'seating', label: 'Seating' },
  { id: 'tables', label: 'Tables' },
  { id: 'plants', label: 'Plants' },
  { id: 'lighting', label: 'Lighting' },
  { id: 'decor', label: 'Decor' },
];

/**
 * x and y are in tiles from the back corner of the unrotated footprint, z is in
 * elevation steps. The front of an item faces +y, the lower left of the screen.
 */
export type Solid =
  | { kind: 'box'; x: number; y: number; z: number; w: number; d: number; h: number; fill: string }
  /** x and y are the middle. `top` is the upper radius, for pots and lampshades. */
  | { kind: 'cylinder'; x: number; y: number; z: number; r: number; top?: number; h: number; fill: string }
  | { kind: 'ball'; x: number; y: number; z: number; r: number; fill: string }
  /** A blade from its root towards (dx, dy, dz), `wide` world pixels across. */
  | { kind: 'leaf'; x: number; y: number; z: number; dx: number; dy: number; dz: number; wide: number; fill: string }
  | { kind: 'glow'; x: number; y: number; z: number; r: number; fill: string };

export interface VariantPalette {
  id: string;
  label: string;
  /** The color that the item is known by. Shown on the swatch. */
  main: string;
  accent: string;
}

export interface CatalogItem {
  /** Stored in world_placements.catalog_item_id. Never rename one. */
  id: string;
  label: string;
  category: CatalogCategory;
  /** In half-metre tiles, unrotated. Height is in elevation steps. */
  footprint: { width: number; depth: number; height: number };
  /** Rugs lie on the floor, under everything else. */
  layer: 'floor' | 'world';
  /** Height of a top that small things can stand on. */
  surface?: number;
  /** Small enough to stand on a `surface`. */
  stackable?: boolean;
  variants: readonly [VariantPalette, ...VariantPalette[]];
  solids: (palette: VariantPalette) => Solid[];
}

const OAK = '#c79a68';
const WALNUT = '#7d573f';
const BRASS = '#c9a15a';
const SOIL = '#5a4234';

const variant = (id: string, label: string, main: string, accent: string): VariantPalette => ({
  id, label, main, accent,
});

const box = (x: number, y: number, z: number, w: number, d: number, h: number, fill: string): Solid => ({
  kind: 'box', x, y, z, w, d, h, fill,
});
const cylinder = (
  x: number, y: number, z: number, r: number, h: number, fill: string, top?: number,
): Solid => ({ kind: 'cylinder', x, y, z, r, h, fill, top });
const ball = (x: number, y: number, z: number, r: number, fill: string): Solid => ({
  kind: 'ball', x, y, z, r, fill,
});
const glow = (x: number, y: number, z: number, r: number): Solid => ({
  kind: 'glow', x, y, z, r, fill: '#ffdf9e',
});

/** Four legs under a w × d top. */
function legs(w: number, d: number, h: number, fill: string, size = 0.14, inset = 0.08): Solid[] {
  const far = (length: number) => length - inset - size;
  return [[inset, inset], [far(w), inset], [inset, far(d)], [far(w), far(d)]].map(([x, y]) =>
    box(x!, y!, 0, size, size, h, fill));
}

/** Leaves in a ring, all rooted at the middle of a one-tile pot. */
function rosette(
  count: number, z: number, reach: number, rise: number, wide: number, fills: readonly string[],
  turn = 0,
): Solid[] {
  return Array.from({ length: count }, (_, i) => {
    const angle = turn + (i / count) * Math.PI * 2;
    return {
      kind: 'leaf', x: 0.5, y: 0.5, z, wide, fill: fills[i % fills.length]!,
      dx: Math.cos(angle) * reach, dy: Math.sin(angle) * reach, dz: rise * (i % 2 ? 1 : 0.82),
    };
  });
}

const LINENS = [
  variant('oat', 'Oat', '#e6d8c1', '#5b9e8d'),
  variant('sage', 'Sage', '#8fb0a1', '#f1e6d2'),
  variant('clay', 'Clay', '#c98a6c', '#f1e6d2'),
] as const;
const WOODS = [
  variant('oak', 'Honey oak', OAK, '#f3ece0'),
  variant('walnut', 'Walnut', WALNUT, '#e6d8c1'),
  variant('white', 'Whitewash', '#ece3d4', OAK),
] as const;
const POTS = [
  variant('terracotta', 'Terracotta', '#c5795a', '#6f9f6b'),
  variant('cream', 'Cream', '#eee4d3', '#5f9471'),
  variant('ocean', 'Ocean glaze', '#5f8ea0', '#79a66c'),
] as const;

export const CATALOG: readonly CatalogItem[] = [
  // --- Seating --------------------------------------------------------------
  {
    id: 'lp2_linen_sofa', label: 'Linen sofa', category: 'seating', layer: 'world',
    footprint: { width: 4, depth: 2, height: 2 }, variants: LINENS,
    solids: ({ main, accent }) => [
      ...legs(4, 2, 0.2, WALNUT, 0.18),
      box(0, 0, 0.2, 4, 2, 0.55, main),
      box(0, 0, 0.75, 4, 0.5, 1.2, main),
      box(0, 0.5, 0.75, 0.4, 1.5, 0.5, main),
      box(3.6, 0.5, 0.75, 0.4, 1.5, 0.5, main),
      box(0.42, 0.52, 0.75, 1.56, 1.46, 0.28, main),
      box(2.02, 0.52, 0.75, 1.56, 1.46, 0.28, main),
      box(0.5, 0.55, 1.03, 0.8, 0.28, 0.65, accent),
    ],
  },
  {
    id: 'lp2_reading_armchair', label: 'Reading chair', category: 'seating', layer: 'world',
    footprint: { width: 2, depth: 2, height: 2.3 }, variants: LINENS,
    solids: ({ main, accent }) => [
      ...legs(2, 2, 0.25, WALNUT, 0.18),
      box(0, 0, 0.25, 2, 1.9, 0.5, main),
      box(0, 0, 0.75, 2, 0.45, 1.5, main),
      box(0, 0.45, 0.75, 0.35, 1.45, 0.5, main),
      box(1.65, 0.45, 0.75, 0.35, 1.45, 0.5, main),
      box(0.37, 0.47, 0.75, 1.26, 1.4, 0.28, accent),
    ],
  },
  {
    id: 'lp2_window_bench', label: 'Window bench', category: 'seating', layer: 'world',
    footprint: { width: 3, depth: 1, height: 1.2 }, variants: LINENS,
    solids: ({ main, accent }) => [
      ...legs(3, 1, 0.8, OAK),
      box(0, 0, 0.8, 3, 1, 0.12, OAK),
      box(0.06, 0.06, 0.92, 2.88, 0.88, 0.22, main),
      box(0.2, 0.15, 1.14, 0.6, 0.3, 0.45, accent),
    ],
  },
  {
    id: 'lp2_rattan_stool', label: 'Rattan stool', category: 'seating', layer: 'world',
    footprint: { width: 1, depth: 1, height: 1.1 }, variants: LINENS,
    solids: ({ main }) => [
      cylinder(0.5, 0.5, 0, 0.32, 0.85, '#cfa873', 0.38),
      cylinder(0.5, 0.5, 0.85, 0.42, 0.2, main),
    ],
  },
  {
    id: 'lp2_floor_cushion', label: 'Floor cushions', category: 'seating', layer: 'world',
    footprint: { width: 1, depth: 1, height: 0.55 }, variants: LINENS,
    solids: ({ main, accent }) => [
      cylinder(0.5, 0.5, 0, 0.46, 0.26, accent),
      cylinder(0.5, 0.5, 0.26, 0.42, 0.24, main),
    ],
  },
  // --- Tables ---------------------------------------------------------------
  {
    id: 'lp2_round_coffee_table', label: 'Coffee table', category: 'tables', layer: 'world',
    footprint: { width: 2, depth: 2, height: 0.95 }, surface: 0.95, variants: WOODS,
    solids: ({ main, accent }) => [
      cylinder(1, 1, 0, 0.5, 0.12, main),
      cylinder(1, 1, 0.12, 0.2, 0.68, main),
      cylinder(1, 1, 0.8, 0.94, 0.15, main),
      cylinder(1, 1, 0.95, 0.8, 0.005, accent),
    ],
  },
  {
    id: 'lp2_farmhouse_table', label: 'Long table', category: 'tables', layer: 'world',
    footprint: { width: 4, depth: 2, height: 1.8 }, surface: 1.8, variants: WOODS,
    solids: ({ main, accent }) => [
      ...legs(4, 2, 1.62, main, 0.2),
      box(0, 0, 1.62, 4, 2, 0.18, main),
      box(1.3, 0.02, 1.8, 1.4, 1.96, 0.01, accent),
    ],
  },
  {
    id: 'lp2_side_table', label: 'Side table', category: 'tables', layer: 'world',
    footprint: { width: 1, depth: 1, height: 1.25 }, surface: 1.25, variants: WOODS,
    solids: ({ main }) => [
      cylinder(0.5, 0.5, 0, 0.28, 0.08, BRASS),
      cylinder(0.5, 0.5, 0.08, 0.05, 1.05, BRASS),
      cylinder(0.5, 0.5, 1.13, 0.46, 0.12, main),
    ],
  },
  {
    id: 'lp2_writing_desk', label: 'Writing desk', category: 'tables', layer: 'world',
    footprint: { width: 3, depth: 2, height: 1.8 }, surface: 1.8, variants: WOODS,
    solids: ({ main, accent }) => [
      ...legs(3, 2, 1.65, main, 0.16),
      box(1.9, 0.1, 0.75, 0.95, 1.7, 0.9, main),
      box(2, 1.8, 0.85, 0.75, 0.03, 0.32, accent),
      box(2, 1.8, 1.25, 0.75, 0.03, 0.32, accent),
      box(0, 0, 1.65, 3, 2, 0.15, main),
    ],
  },
  // --- Plants ---------------------------------------------------------------
  {
    id: 'lp2_monstera', label: 'Monstera', category: 'plants', layer: 'world',
    footprint: { width: 1, depth: 1, height: 2.8 }, variants: POTS,
    solids: ({ main, accent }) => [
      cylinder(0.5, 0.5, 0, 0.28, 0.75, main, 0.38),
      cylinder(0.5, 0.5, 0.75, 0.32, 0.01, SOIL),
      ...rosette(7, 0.75, 0.75, 1.15, 17, [accent, '#4f8560'], 0.4),
      ...rosette(4, 0.8, 0.35, 1.9, 16, ['#7fb082', accent], 1),
    ],
  },
  {
    id: 'lp2_olive_tree', label: 'Olive tree', category: 'plants', layer: 'world',
    footprint: { width: 1, depth: 1, height: 4.4 }, variants: POTS,
    solids: ({ main, accent }) => [
      cylinder(0.5, 0.5, 0, 0.32, 0.8, main, 0.42),
      cylinder(0.5, 0.5, 0.8, 0.36, 0.01, SOIL),
      cylinder(0.5, 0.5, 0.81, 0.07, 1.6, '#8a6b52', 0.05),
      ball(0.36, 0.3, 3.1, 0.42, '#6d9474'),
      ball(0.72, 0.4, 2.85, 0.4, accent),
      ball(0.38, 0.74, 2.8, 0.4, accent),
      ball(0.55, 0.55, 3.55, 0.42, '#93b88c'),
    ],
  },
  {
    id: 'lp2_snake_plant', label: 'Snake plant', category: 'plants', layer: 'world',
    footprint: { width: 1, depth: 1, height: 2.4 }, variants: POTS,
    solids: ({ main, accent }) => [
      cylinder(0.5, 0.5, 0, 0.3, 0.6, main, 0.34),
      cylinder(0.5, 0.5, 0.6, 0.29, 0.01, SOIL),
      ...rosette(6, 0.6, 0.28, 1.75, 8, [accent, '#4f8560', '#9bbf7f'], 0.3),
    ],
  },
  {
    id: 'lp2_fern_stand', label: 'Fern on a stand', category: 'plants', layer: 'world',
    footprint: { width: 1, depth: 1, height: 2.6 }, variants: POTS,
    solids: ({ main, accent }) => [
      ...legs(1, 1, 1, OAK, 0.1, 0.18),
      box(0.18, 0.18, 0.9, 0.64, 0.64, 0.1, OAK),
      cylinder(0.5, 0.5, 1, 0.24, 0.5, main, 0.32),
      ...rosette(11, 1.5, 0.95, 0.35, 8, [accent, '#7fb082'], 0.2),
      ...rosette(7, 1.5, 0.55, 0.95, 8, ['#93b88c', accent], 0.6),
    ],
  },
  {
    id: 'lp2_succulent', label: 'Succulent', category: 'plants', layer: 'world', stackable: true,
    footprint: { width: 1, depth: 1, height: 0.7 }, variants: POTS,
    solids: ({ main, accent }) => [
      cylinder(0.5, 0.5, 0, 0.16, 0.32, main, 0.22),
      ...rosette(8, 0.32, 0.27, 0.24, 7, [accent, '#93b88c'], 0.2),
      ...rosette(5, 0.34, 0.13, 0.38, 6, ['#a9cba0'], 0.5),
    ],
  },
  // --- Lighting -------------------------------------------------------------
  {
    id: 'lp2_floor_lamp', label: 'Floor lamp', category: 'lighting', layer: 'world',
    footprint: { width: 1, depth: 1, height: 3.9 }, variants: LINENS,
    solids: ({ main }) => [
      cylinder(0.5, 0.5, 0, 0.3, 0.08, BRASS),
      cylinder(0.5, 0.5, 0.08, 0.035, 2.9, BRASS),
      glow(0.5, 0.5, 3.3, 1.1),
      cylinder(0.5, 0.5, 2.9, 0.42, 0.85, main, 0.27),
    ],
  },
  {
    id: 'lp2_table_lamp', label: 'Table lamp', category: 'lighting', layer: 'world', stackable: true,
    footprint: { width: 1, depth: 1, height: 1.4 }, variants: LINENS,
    solids: ({ main, accent }) => [
      cylinder(0.5, 0.5, 0, 0.15, 0.6, accent, 0.09),
      glow(0.5, 0.5, 0.95, 0.75),
      cylinder(0.5, 0.5, 0.6, 0.28, 0.55, main, 0.18),
    ],
  },
  {
    id: 'lp2_paper_lantern', label: 'Paper lantern', category: 'lighting', layer: 'world',
    footprint: { width: 1, depth: 1, height: 1.7 },
    variants: [
      variant('rice', 'Rice paper', '#f8ecd2', WALNUT),
      variant('peach', 'Peach', '#f2c9a4', WALNUT),
      variant('mint', 'Mint', '#cfe3d2', OAK),
    ],
    solids: ({ main, accent }) => [
      glow(0.5, 0.5, 0.85, 1),
      box(0.18, 0.18, 0, 0.64, 0.64, 0.1, accent),
      box(0.23, 0.23, 0.1, 0.54, 0.54, 1.35, main),
      box(0.18, 0.18, 1.45, 0.64, 0.64, 0.1, accent),
    ],
  },
  {
    id: 'lp2_candle_trio', label: 'Candles', category: 'lighting', layer: 'world', stackable: true,
    footprint: { width: 1, depth: 1, height: 0.8 },
    variants: [
      variant('ivory', 'Ivory', '#f6ecdd', BRASS),
      variant('honey', 'Honey', '#e3b36f', WALNUT),
      variant('sage', 'Sage', '#a9c4b4', BRASS),
    ],
    solids: ({ main, accent }) => [
      cylinder(0.5, 0.5, 0, 0.36, 0.05, accent),
      cylinder(0.38, 0.38, 0.05, 0.09, 0.6, main),
      cylinder(0.66, 0.42, 0.05, 0.09, 0.4, main),
      cylinder(0.46, 0.68, 0.05, 0.09, 0.25, main),
      ball(0.38, 0.38, 0.75, 0.05, '#ffc861'),
      ball(0.66, 0.42, 0.55, 0.05, '#ffc861'),
      ball(0.46, 0.68, 0.4, 0.05, '#ffc861'),
      glow(0.5, 0.5, 0.55, 0.5),
    ],
  },
  // --- Decor ----------------------------------------------------------------
  {
    id: 'lp2_round_rug', label: 'Round rug', category: 'decor', layer: 'floor',
    footprint: { width: 4, depth: 4, height: 0.03 }, variants: LINENS,
    solids: ({ main, accent }) => [
      cylinder(2, 2, 0, 1.96, 0.02, accent),
      cylinder(2, 2, 0.02, 1.7, 0.005, main),
      cylinder(2, 2, 0.025, 0.9, 0.003, accent),
      cylinder(2, 2, 0.028, 0.76, 0.002, main),
    ],
  },
  {
    id: 'lp2_striped_rug', label: 'Striped rug', category: 'decor', layer: 'floor',
    footprint: { width: 5, depth: 3, height: 0.03 },
    variants: [
      variant('coast', 'Coast', '#f1e8d8', '#6f97a6'),
      variant('sage', 'Sage', '#f1e8d8', '#7fa593'),
      variant('clay', 'Clay', '#f1e8d8', '#c98a6c'),
    ],
    solids: ({ main, accent }) => [
      box(0.05, 0.05, 0, 4.9, 2.9, 0.02, main),
      ...[0.35, 1.25, 2.15, 3.05, 3.95].map((x) => box(x, 0.05, 0.02, 0.45, 2.9, 0.004, accent)),
    ],
  },
  {
    id: 'lp2_low_bookshelf', label: 'Low bookshelf', category: 'decor', layer: 'world',
    footprint: { width: 3, depth: 1, height: 2 }, surface: 2, variants: WOODS,
    solids: ({ main, accent }) => [
      box(0, 0, 0, 3, 0.8, 0.12, main),
      box(0, 0, 0.12, 3, 0.15, 1.76, main),
      box(0, 0.15, 0.12, 0.12, 0.65, 1.76, main),
      box(2.88, 0.15, 0.12, 0.12, 0.65, 1.76, main),
      ...['#5b9e8d', accent, '#c98a6c', '#6f97a6', '#d8b26a', '#8a6b78', accent, '#5b9e8d', '#c98a6c']
        .map((fill, i) => box(0.2 + i * 0.29, 0.2, 0.12, 0.22, 0.5, 0.55 + (i % 3) * 0.08, fill)),
      box(0.12, 0.15, 0.95, 2.76, 0.65, 0.08, main),
      ...['#d8b26a', '#6f97a6', '#5b9e8d', accent, '#8a6b78', '#c98a6c']
        .map((fill, i) => box(0.2 + i * 0.29, 0.2, 1.03, 0.22, 0.5, 0.55 + (i % 2) * 0.1, fill)),
      box(0, 0, 1.88, 3, 0.8, 0.12, main),
    ],
  },
  {
    id: 'lp2_book_stack', label: 'Book stack', category: 'decor', layer: 'world', stackable: true,
    footprint: { width: 1, depth: 1, height: 0.45 },
    variants: [
      variant('coast', 'Coast', '#6f97a6', '#f1e6d2'),
      variant('garden', 'Garden', '#7fa593', '#d8b26a'),
      variant('dusk', 'Dusk', '#8a6b78', '#e0b08c'),
    ],
    solids: ({ main, accent }) => [
      box(0.18, 0.25, 0, 0.66, 0.5, 0.14, main),
      box(0.22, 0.22, 0.14, 0.58, 0.5, 0.13, accent),
      box(0.26, 0.28, 0.27, 0.5, 0.42, 0.13, '#c98a6c'),
    ],
  },
  {
    id: 'lp2_bud_vase', label: 'Bud vase', category: 'decor', layer: 'world', stackable: true,
    footprint: { width: 1, depth: 1, height: 1.2 }, variants: [
      variant('blush', 'Blush', '#eee4d3', '#dd9a8a'),
      variant('lemon', 'Lemon', '#8fb0a1', '#e8c468'),
      variant('lilac', 'Lilac', '#6f97a6', '#b3a0c4'),
    ],
    solids: ({ main, accent }) => [
      cylinder(0.5, 0.5, 0, 0.16, 0.3, main, 0.17),
      cylinder(0.5, 0.5, 0.3, 0.17, 0.2, main, 0.07),
      ...rosette(3, 0.5, 0.2, 0.5, 4, ['#7fa36f'], 0.5),
      ball(0.6, 0.63, 0.98, 0.09, accent),
      ball(0.34, 0.5, 1.02, 0.09, accent),
      ball(0.54, 0.36, 1.1, 0.09, accent),
    ],
  },
  {
    id: 'lp2_record_player', label: 'Record player', category: 'decor', layer: 'world', stackable: true,
    footprint: { width: 1, depth: 1, height: 0.5 }, variants: WOODS,
    solids: ({ main, accent }) => [
      box(0.08, 0.12, 0, 0.84, 0.76, 0.25, main),
      cylinder(0.46, 0.5, 0.25, 0.3, 0.03, '#2f2a2a'),
      cylinder(0.46, 0.5, 0.28, 0.1, 0.01, accent),
      box(0.8, 0.2, 0.25, 0.05, 0.45, 0.06, BRASS),
    ],
  },
];

const byId = new Map(CATALOG.map((item) => [item.id, item]));

export function findCatalogItem(id: string | null | undefined): CatalogItem | undefined {
  return id ? byId.get(id) : undefined;
}

/** Falls back to the first color, should a stored one no longer exist. */
export function findVariant(item: CatalogItem, id: string | null | undefined): VariantPalette {
  return item.variants.find((option) => option.id === id) ?? item.variants[0];
}
