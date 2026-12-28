import { sortRenderables } from './depthSort';
import type { PixelContext } from './paperDoll';
import { block, projected } from './pixelBlock';
import type { AABB3D, FurniturePlacement, RenderableItem } from './types';

/** x, y, z, width, depth, height, color. In tiles from the unrotated corner. */
type Part = [number, number, number, number, number, number, string];

const WOOD = '#b9794d';
const WOOD_LIGHT = '#d9a06c';
const WOOD_DARK = '#7d4c37';
const BRASS = '#dca54b';
const GLOW = '#ffe0a0';
const CREAM = '#fff0d6';
const LEAF = '#6f9f6c';
const LEAF_LIGHT = '#8dbb7c';
const POT = '#c9775a';
const BOOKS = ['#c46d53', '#5b9e8d', '#e3b566', '#6c7ea3', '#eadfca', '#8e4a49'];

function legs(w: number, d: number, h: number, color: string, inset = 0.1): Part[] {
  const t = 0.12;
  return [inset, w - inset - t].flatMap(x =>
    [inset, d - inset - t].map((y): Part => [x, y, 0, t, t, h, color]));
}

function table(w: number, d: number, h: number, color: string): Part[] {
  return [...legs(w, d, h - 0.14, WOOD_DARK, 0.2), [0.05, 0.05, h - 0.14, w - 0.1, d - 0.1, 0.14, color]];
}

function seat(w: number, d: number, h: number, color: string): Part[] {
  const cushion = '#fff1d833';
  return [
    [0.05, 0.05, 0, w - 0.1, 0.25, h, color],
    [0.05, 0.3, 0, 0.18, d - 0.4, 0.65, color],
    [w - 0.23, 0.3, 0, 0.18, d - 0.4, 0.65, color],
    [0.23, 0.3, 0, w - 0.46, d - 0.35, 0.42, color],
    [0.28, 0.34, 0.42, w - 0.56, d - 0.45, 0.04, cushion],
  ];
}

function shelf(w: number, d: number, h: number, color: string): Part[] {
  const parts: Part[] = [[0, 0.1, 0, w, 0.2, h, WOOD_DARK]];
  const rows = Math.max(2, Math.floor(h / 0.65));
  for (let row = 0; row < rows; row++) {
    const z = row * (h - 0.1) / rows;
    parts.push([0, 0.3, z, w, 0.4, 0.1, color]);
    for (let i = 0; i < Math.floor(w / 0.2) - 1; i++) {
      if ((i * 5 + row * 3) % 7 === 0) continue;
      parts.push([0.14 + i * 0.2, 0.32, z + 0.1, 0.16, 0.28, 0.32 + (i + row) % 3 * 0.05,
        BOOKS[(i * 2 + row) % BOOKS.length]!]);
    }
  }
  parts.push([0, 0.1, h - 0.1, w, Math.min(d, 1) - 0.3, 0.1, color]);
  return parts;
}

function plant(h: number): Part[] {
  return [
    [0.28, 0.28, 0, 0.44, 0.44, 0.4, POT],
    [0.44, 0.44, 0.4, 0.12, 0.12, h * 0.3, WOOD_DARK],
    [0.16, 0.16, h * 0.42, 0.68, 0.68, h * 0.24, LEAF],
    [0.06, 0.3, h * 0.66, 0.6, 0.5, h * 0.14, LEAF_LIGHT],
    [0.28, 0.2, h * 0.8, 0.44, 0.44, h * 0.2, LEAF],
  ];
}

type Builder = (w: number, d: number, h: number, color: string) => Part[];

const BUILDERS: Record<string, Builder> = {
  espresso_counter_oak: (w, d, h, c) => [
    [0.05, 0.05, 0, w - 0.1, d - 0.15, h - 0.12, c],
    ...Array.from({ length: Math.round(w * 2) }, (_, i): Part =>
      [0.12 + i * 0.5, d - 0.1, 0.15, 0.34, 0.05, h - 0.42, '#4f8d80']),
    [0, 0, h - 0.12, w, d, 0.12, CREAM],
  ],
  espresso_machine_mint: (_w, _d, h) => [
    [0.12, 0.2, 0, 0.76, 0.6, 0.12, '#6f6a66'],
    [0.12, 0.2, 0.12, 0.76, 0.28, h - 0.3, '#8fc7b2'],
    [0.12, 0.2, h - 0.3, 0.76, 0.6, 0.2, '#a8dac6'],
    [0.28, 0.56, h - 0.45, 0.1, 0.1, 0.15, '#57504d'],
    [0.6, 0.56, h - 0.45, 0.1, 0.1, 0.15, '#57504d'],
    [0.26, 0.54, 0.12, 0.16, 0.16, 0.14, CREAM],
    [0.2, 0.3, h - 0.1, 0.2, 0.2, 0.1, CREAM],
    [0.5, 0.3, h - 0.1, 0.2, 0.2, 0.1, CREAM],
  ],
  pastry_display_case: (w, d, h, c) => [
    [0.05, 0.05, 0, w - 0.1, d - 0.1, 0.5, c],
    ...[0.2, 0.6, 1, 1.4].map((x, i): Part =>
      [x, 0.45, 0.5, 0.26, 0.26, 0.16, ['#e0a258', '#c46d53', '#f1c9a5', '#8a5a3c'][i]!]),
    [0.08, 0.08, 0.5, w - 0.16, d - 0.16, h - 0.6, '#d6eee842'],
    [0.05, 0.05, h - 0.1, w - 0.1, d - 0.1, 0.1, CREAM],
  ],
  bar_stool_oak: (_w, _d, h, c) => [
    ...legs(1, 1, h - 0.14, WOOD_DARK, 0.26),
    [0.2, 0.2, h - 0.14, 0.6, 0.6, 0.14, c],
  ],
  back_bar_shelf: shelf,
  curved_bookshelf_oak: shelf,
  study_table_oval: (w, d, h, c) => [
    ...legs(w, d, h - 0.14, WOOD_DARK, 0.35),
    [0.25, 0, h - 0.14, w - 0.5, d, 0.14, c],
    [0, 0.25, h - 0.14, 0.25, d - 0.5, 0.14, c],
    [w - 0.25, 0.25, h - 0.14, 0.25, d - 0.5, 0.14, c],
  ],
  cafe_table_round: (_w, _d, h, c) => [
    [0.3, 0.3, 0, 0.4, 0.4, 0.08, WOOD_DARK],
    [0.44, 0.44, 0.08, 0.12, 0.12, h - 0.2, WOOD_DARK],
    [0.06, 0.06, h - 0.12, 0.88, 0.88, 0.12, c],
  ],
  leather_diary_table: (w, d, h, c) => [
    ...table(w, d, h - 0.1, c),
    [0.25, 0.3, h - 0.1, 0.4, 0.3, 0.1, '#8e4a49'],
  ],
  study_chair_oak: (_w, _d, h, c) => [
    ...legs(1, 1, 0.42, WOOD_DARK, 0.18),
    [0.15, 0.15, 0.42, 0.7, 0.7, 0.1, c],
    [0.15, 0.15, 0.52, 0.7, 0.12, h - 0.52, c],
  ],
  slatted_booth_sofa: seat,
  armchair_plush: seat,
  window_seat: (w, d, h, c) => [
    [0, 0, 0, w, d - 0.05, h - 0.16, WOOD],
    ...Array.from({ length: Math.round(w) }, (_, i): Part => [i + 0.04, 0.04, h - 0.16, 0.92, d - 0.12, 0.16, c]),
    [0.1, 0.1, h, 0.5, 0.2, 0.3, '#e3b566'],
    [w - 0.6, 0.1, h, 0.5, 0.2, 0.3, '#c46d53'],
  ],
  brass_desk_lamp: (_w, _d, h) => [
    [0.35, 0.35, 0, 0.3, 0.3, 0.06, BRASS],
    [0.46, 0.46, 0.06, 0.08, 0.08, h - 0.3, BRASS],
    [0.28, 0.28, h - 0.24, 0.44, 0.44, 0.24, GLOW],
  ],
  floor_lamp_warm: (_w, _d, h) => [
    [0.32, 0.32, 0, 0.36, 0.36, 0.08, WOOD_DARK],
    [0.46, 0.46, 0.08, 0.08, 0.08, h - 0.5, BRASS],
    [0.22, 0.22, h - 0.45, 0.56, 0.56, 0.4, GLOW],
    [0.32, 0.32, h - 0.05, 0.36, 0.36, 0.05, CREAM],
  ],
  ceramic_coffee_mug: () => [
    [0.38, 0.38, 0, 0.24, 0.24, 0.2, CREAM],
    [0.42, 0.42, 0.2, 0.16, 0.16, 0.02, '#6f4e37'],
  ],
  open_laptop: () => [
    [0.2, 0.25, 0, 0.6, 0.06, 0.4, '#5d5f6e'],
    [0.24, 0.31, 0.04, 0.52, 0.02, 0.32, '#a9d8d2'],
    [0.2, 0.33, 0, 0.6, 0.36, 0.05, '#a7a5ad'],
  ],
  wall_corkboard: (w, _d, h) => [
    ...legs(w, 0.4, 0.5, WOOD_DARK, 0.1),
    [0, 0.2, 0.4, w, 0.1, h - 0.4, WOOD],
    [0.08, 0.3, 0.48, w - 0.16, 0.04, h - 0.56, '#d8aa75'],
    ...[[0.2, 0.9], [0.65, 0.65], [1.1, 0.95], [1.5, 0.6]].map(([x, z], i): Part =>
      [x!, 0.34, z!, 0.28, 0.02, 0.26, ['#fff0a8', '#f2b8a8', '#bfe0cf', '#fff6e4'][i]!]),
  ],
  pet_cushion_bed: (w, d, h) => [
    [0.06, 0.06, 0, w - 0.12, d - 0.12, h - 0.15, '#c99668'],
    [0.2, 0.2, h - 0.15, w - 0.4, d - 0.4, 0.08, '#f4ddc0'],
  ],
  vintage_travel_suitcase: (w, _d, h) => [
    [0.08, 0.3, 0, w - 0.16, 0.45, h - 0.12, '#a9603f'],
    [0.25, 0.75, 0, 0.1, 0.03, h - 0.12, '#e0b26b'],
    [0.65, 0.75, 0, 0.1, 0.03, h - 0.12, '#e0b26b'],
    [0.35, 0.46, h - 0.12, 0.3, 0.1, 0.12, WOOD_DARK],
  ],
  gym_locker_mat: (_w, _d, h) => [
    [0.05, 0.1, 0, 0.6, 0.65, h, WOOD_LIGHT],
    [0.12, 0.75, 0.15, 0.46, 0.03, h - 0.3, '#8eb8a5'],
    [0.7, 0.35, 0, 0.25, 0.25, 1, '#8b79a8'],
  ],
  arched_brass_mirror: (_w, _d, h) => [
    [0.1, 0.3, 0, 0.8, 0.12, h - 0.25, BRASS],
    [0.22, 0.3, h - 0.25, 0.56, 0.12, 0.25, BRASS],
    [0.2, 0.42, 0.15, 0.6, 0.03, h - 0.45, '#cfe6e4'],
  ],
  potted_fern: (_w, _d, h) => plant(h),
  courtyard_tree: (_w, _d, h) => [
    [0.05, 0.05, 0, 0.9, 0.9, 0.45, WOOD],
    [0.4, 0.4, 0.45, 0.2, 0.2, h * 0.4, WOOD_DARK],
    [0, 0, h * 0.45, 1, 1, h * 0.28, LEAF],
    [0.12, 0.12, h * 0.73, 0.76, 0.76, h * 0.17, LEAF_LIGHT],
    [0.3, 0.3, h * 0.9, 0.4, 0.4, h * 0.1, LEAF],
  ],
  planter_box: (w, d, h) => [
    [0.1, 0.05, 0, w - 0.2, d - 0.1, 0.45, WOOD],
    ...Array.from({ length: Math.round(d * 2) }, (_, i): Part =>
      [0.18, 0.12 + i * 0.48, 0.45, w - 0.36, 0.38, h - 0.45 - (i % 2) * 0.15, i % 2 ? LEAF_LIGHT : LEAF]),
  ],
  railing_oak: (w, d, h) => [
    ...Array.from({ length: Math.floor(w * 2) + 1 }, (_, i): Part =>
      [Math.min(i * 0.5, w - 0.08), 0, 0, 0.08, d, h - 0.1, WOOD_LIGHT]),
    [0, 0, h - 0.1, w, d, 0.1, WOOD],
  ],
  wall_plaster: (w, d, h, c) => [
    [0, 0, 0, w, d, 0.3, WOOD],
    [0, 0, 0.3, w, d, h - 0.4, c],
    [0, 0, h - 0.1, w, d, 0.1, WOOD_DARK],
  ],
  window_tall: (w, d, h) => {
    const half = d / 2;
    const pw = (w - 0.3) / 2;
    const ph = (h - 0.3) / 2;
    return [
      [0, 0, 0, w, half, h, CREAM],
      ...[0, 1].flatMap(col => [0, 1].map((row): Part =>
        [0.1 + col * (pw + 0.1), half, 0.1 + row * (ph + 0.1), pw, half, ph, row ? '#ffdfa8' : '#f7c795'])),
    ];
  },
};

function rotate([x, y, z, w, d, h]: Part, rotation: FurniturePlacement['rotation'], width: number, depth: number) {
  const [left, top, across, along] = rotation === 90 ? [depth - y - d, x, d, w]
    : rotation === 180 ? [width - x - w, depth - y - d, w, d]
      : rotation === 270 ? [y, width - x - w, d, w] : [x, y, w, d];
  return { xMin: left, xMax: left + across, yMin: top, yMax: top + along, zMin: z, zMax: z + h };
}

/** Stacked translucent pixel ellipses, wider than tall like every ground circle. */
function drawGlow(ctx: PixelContext, box: AABB3D) {
  const center = projected((box.xMin + box.xMax) / 2, (box.yMin + box.yMax) / 2, box.zMin);
  // Largest ellipse that stays inside the footprint's diamond.
  const size = (box.xMax - box.xMin) * 8 * Math.SQRT1_2;
  ctx.fillStyle = '#ffd98018';
  for (const scale of [1, 0.75, 0.5]) {
    const ry = Math.round(size * scale);
    for (let row = -ry; row < ry; row++) {
      const half = Math.round(ry * Math.sqrt(1 - ((row + 0.5) / ry) ** 2)) * 2;
      ctx.fillRect(center.x - half, center.y + row, half * 2, 1);
    }
  }
}

/** Draws a placement in logical pixels. An unknown catalog id gets a plain box. */
export function drawProceduralFurniture(ctx: PixelContext, item: FurniturePlacement, box: AABB3D) {
  if (item.catalogId === 'lamp_glow') return drawGlow(ctx, box);
  const color = item.color ?? '#cc9268';
  const parts = BUILDERS[item.catalogId]?.(item.width, item.depth, item.height, color);
  if (!parts) return block(ctx, box, color);
  const items = parts.map((part, i): RenderableItem => {
    const local = rotate(part, item.rotation, item.width, item.depth);
    return {
      id: String(i).padStart(3, '0'), kind: 'furniture', meta: { color: part[6] },
      aabb: {
        xMin: box.xMin + local.xMin, xMax: box.xMin + local.xMax,
        yMin: box.yMin + local.yMin, yMax: box.yMin + local.yMax,
        zMin: box.zMin + local.zMin, zMax: box.zMin + local.zMax,
      },
    };
  });
  for (const part of sortRenderables(items)) block(ctx, part.aabb, String(part.meta!.color));
}
