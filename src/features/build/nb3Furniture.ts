import { ELEVATION_STEP_PX, footprintToAABB, TILE_HEIGHT, TILE_WIDTH, worldToScreen } from '@/engine/isoMath';
import type { AABB3D, FurniturePlacement, ScreenBounds } from '@/engine/types';
import type { WorldPlacement } from '@/lib/supabase/client';
import { findCatalogItem, findVariant, type CatalogItem, type Rotation } from './catalog';
import { boxPath, footprintPath, WORLD_PIXELS } from './furnitureArt';
import { hostSpriteId, rotatedSize } from './placement';

/**
 * Calibration spec for a Gemini Nano Banana 3 furniture sprite under
 * `public/assets/furniture/<catalog_id>.png`.
 *
 * Sprites were mirrored at extraction so rotation 0 faces the lower left (+y),
 * matching the catalog footprint orientation.
 */
export interface FurnitureSpriteSpec {
  readonly src: `/assets/furniture/${string}.png`;
  /** Optional distinct rear-view sprite rendered on rotations 2 and 3 (3 is horizontally mirrored). */
  readonly rearSrc?: `/assets/furniture/${string}.${'png' | 'webp'}`;
  /** Exact PNG pixel width on disk, used for synchronous aspect-ratio layout. */
  readonly nativeWidth: number;
  /** Exact PNG pixel height on disk, used for synchronous aspect-ratio layout. */
  readonly nativeHeight: number;
  /** Multiplier applied to the rotated footprint diamond width ((w + d) * 32 world px). */
  readonly widthScale: number;
  /**
   * World-pixel vertical offset from the front corner of the footprint diamond
   * (`y = (w + d) * 16`). Negative lifts the base toward the tile center (round
   * pots and stackable props); positive shifts down to vertically center flat rugs.
   */
  readonly anchorYOffset: number;
  /**
   * Optional world-pixel horizontal offset at rotations 0 & 2 to center an
   * asymmetric base on its tile (negated when horizontally mirrored at 1 & 3).
   */
  readonly anchorXOffset?: number;
  /**
   * Horizontal fraction (0..1) of the unmirrored sprite width where the
   * front-bottom vertex of the base sits. Defaults to 0.5 (sprite center).
   * Non-square sprites are often drawn with that vertex off-center, so when the
   * sprite is mirrored (`scaleX(-1)`) on rotations 1 and 3 the fraction becomes
   * `1 - anchorX`, keeping the base centered on the footprint diamond.
   */
  readonly anchorX?: number;
}

export const FURNITURE_SPRITE_SPECS: Readonly<Record<string, FurnitureSpriteSpec>> = {
  // --- Full-footprint items (widthScale 1.05–1.15) --------------------------
  lp2_linen_sofa: {
    src: '/assets/furniture/lp2_linen_sofa.png',
    nativeWidth: 256,
    nativeHeight: 219,
    widthScale: 1.08,
    anchorYOffset: 0,
    anchorX: 0.666,
  },
  lp2_reading_armchair: {
    src: '/assets/furniture/lp2_reading_armchair.png',
    nativeWidth: 215,
    nativeHeight: 256,
    widthScale: 1.08,
    anchorYOffset: 0,
  },
  lp2_window_bench: {
    src: '/assets/furniture/lp2_window_bench.png',
    nativeWidth: 256,
    nativeHeight: 217,
    widthScale: 1.1,
    anchorYOffset: 0,
    anchorX: 0.719,
  },
  lp2_rattan_stool: {
    src: '/assets/furniture/lp2_rattan_stool.png',
    nativeWidth: 199,
    nativeHeight: 256,
    widthScale: 1.06,
    anchorYOffset: 0,
  },
  lp2_floor_cushion: {
    src: '/assets/furniture/lp2_floor_cushion.png',
    nativeWidth: 256,
    nativeHeight: 214,
    widthScale: 1.12,
    anchorYOffset: 0,
  },
  lp2_round_coffee_table: {
    src: '/assets/furniture/lp2_round_coffee_table.png',
    nativeWidth: 256,
    nativeHeight: 228,
    widthScale: 1.08,
    anchorYOffset: 0,
  },
  lp2_farmhouse_table: {
    src: '/assets/furniture/lp2_farmhouse_table.png',
    nativeWidth: 256,
    nativeHeight: 206,
    widthScale: 1.12,
    anchorYOffset: -2,
    anchorX: 0.645,
  },
  lp2_side_table: {
    src: '/assets/furniture/lp2_side_table.png',
    nativeWidth: 195,
    nativeHeight: 256,
    widthScale: 1.08,
    anchorYOffset: -2,
  },
  lp2_writing_desk: {
    src: '/assets/furniture/lp2_writing_desk.png',
    nativeWidth: 256,
    nativeHeight: 253,
    widthScale: 1.08,
    anchorYOffset: -2,
    anchorX: 0.659,
  },
  lp2_round_rug: {
    src: '/assets/furniture/lp2_round_rug.png',
    nativeWidth: 256,
    nativeHeight: 148,
    widthScale: 1.05,
    anchorYOffset: 14,
  },
  lp2_striped_rug: {
    src: '/assets/furniture/lp2_striped_rug.png',
    nativeWidth: 256,
    nativeHeight: 134,
    widthScale: 1.08,
    anchorYOffset: 8,
    anchorX: 0.635,
  },
  lp2_low_bookshelf: {
    src: '/assets/furniture/lp2_low_bookshelf.png',
    nativeWidth: 227,
    nativeHeight: 256,
    widthScale: 1.1,
    anchorYOffset: 0,
    anchorX: 0.734,
  },

  // --- Overhanging & base-anchored items ------------------------------------
  lp2_monstera: {
    src: '/assets/furniture/lp2_monstera.png',
    nativeWidth: 188,
    nativeHeight: 256,
    widthScale: 1.6,
    anchorYOffset: -5,
  },
  lp2_olive_tree: {
    src: '/assets/furniture/lp2_olive_tree.png',
    nativeWidth: 167,
    nativeHeight: 256,
    widthScale: 1.7,
    anchorYOffset: -5,
  },
  lp2_snake_plant: {
    src: '/assets/furniture/lp2_snake_plant.png',
    nativeWidth: 140,
    nativeHeight: 256,
    widthScale: 1.15,
    anchorYOffset: -5,
  },
  lp2_fern_stand: {
    src: '/assets/furniture/lp2_fern_stand.png',
    nativeWidth: 202,
    nativeHeight: 256,
    widthScale: 1.5,
    anchorYOffset: -2,
  },
  lp2_succulent: {
    src: '/assets/furniture/lp2_succulent.png',
    nativeWidth: 167,
    nativeHeight: 227,
    widthScale: 0.68,
    anchorYOffset: -8,
  },
  lp2_floor_lamp: {
    src: '/assets/furniture/lp2_floor_lamp.png',
    nativeWidth: 102,
    nativeHeight: 256,
    widthScale: 1.05,
    anchorYOffset: -5,
  },
  lp2_table_lamp: {
    src: '/assets/furniture/lp2_table_lamp.png',
    nativeWidth: 166,
    nativeHeight: 256,
    widthScale: 0.85,
    anchorYOffset: -7,
  },
  lp2_paper_lantern: {
    src: '/assets/furniture/lp2_paper_lantern.png',
    nativeWidth: 163,
    nativeHeight: 256,
    widthScale: 1.05,
    anchorYOffset: -1,
  },
  lp2_candle_trio: {
    src: '/assets/furniture/lp2_candle_trio.png',
    nativeWidth: 256,
    nativeHeight: 229,
    widthScale: 0.9,
    anchorYOffset: -5,
  },
  lp2_book_stack: {
    src: '/assets/furniture/lp2_book_stack.png',
    nativeWidth: 256,
    nativeHeight: 231,
    widthScale: 0.85,
    anchorYOffset: -5,
  },
  lp2_bud_vase: {
    src: '/assets/furniture/lp2_bud_vase.png',
    nativeWidth: 158,
    nativeHeight: 256,
    widthScale: 0.72,
    anchorYOffset: -8,
    anchorXOffset: -6,
  },
  lp2_record_player: {
    src: '/assets/furniture/lp2_record_player.png',
    nativeWidth: 241,
    nativeHeight: 256,
    widthScale: 0.96,
    anchorYOffset: -4,
  },
};

export interface FurnitureSpriteLayout {
  spec: FurnitureSpriteSpec;
  /** Resolved sprite URL for this rotation (uses `spec.rearSrc` on rotations 2 & 3 when present). */
  src: string;
  /** True when rendering `spec.rearSrc` on rotations 2 & 3. */
  rear: boolean;
  /** Top-left x of the sprite box in world pixels relative to the footprint's back corner. */
  left: number;
  /** Top-left y of the sprite box in world pixels relative to the footprint's back corner. */
  top: number;
  /** On-screen sprite width in world pixels. */
  width: number;
  /** On-screen sprite height in world pixels. */
  height: number;
  /** True on rotations 1 and 3, where the sprite is mirrored horizontally via scaleX(-1). */
  flipped: boolean;
  /** Rotated footprint width in tiles. */
  footprintWidth: number;
  /** Rotated footprint depth in tiles. */
  footprintDepth: number;
  /** Rotated footprint diamond width in world pixels: (w + d) * 32. */
  diamondWidth: number;
  /** Rotated footprint diamond height in world pixels: (w + d) * 16. */
  diamondHeight: number;
  /**
   * Horizontal fraction of the displayed sprite width (after mirroring) that
   * lands on the footprint diamond's horizontal center.
   */
  effectiveAnchorX: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

function isMirroredRotation(rotation: Rotation): boolean {
  return rotation === 1 || rotation === 3;
}

export function getFurnitureSpriteSpec(catalogId: string): FurnitureSpriteSpec {
  const spec = FURNITURE_SPRITE_SPECS[catalogId];
  if (!spec) {
    throw new Error(`Missing NB3 furniture sprite spec for "${catalogId}"`);
  }
  return spec;
}

/** Distinct legal rotations for a catalog item (4 when a distinct rear view exists, otherwise 2). */
export function catalogDistinctFacings(catalogId: string): readonly Rotation[] {
  const spec = FURNITURE_SPRITE_SPECS[catalogId];
  return spec?.rearSrc && spec.rearSrc !== spec.src ? [0, 1, 2, 3] : [0, 1];
}

/** Sprite URL for a catalog item at a given rotation (uses `rearSrc` on rotations 2 & 3 when available). */
export function furnitureSpriteUrl(catalogId: string, rotation: Rotation = 0): string | undefined {
  const spec = FURNITURE_SPRITE_SPECS[catalogId];
  if (!spec) return undefined;
  return rotation >= 2 && spec.rearSrc ? spec.rearSrc : spec.src;
}

/**
 * Computes the world-pixel box of a furniture sprite relative to the footprint's
 * back corner `(0, 0)`.
 *
 * The rotated footprint diamond `(w, d)` spans `x ∈ [-d*32, +w*32]` and
 * `y ∈ [0, (w+d)*16]`, centered horizontally at `centerX = (w - d) * 16` with
 * width `(w + d) * 32`. Mirroring horizontally (`scaleX(-1)`) around `centerX`
 * maps every non-square corner cleanly onto the rotated diamond.
 */
export function furnitureSpriteLayout(
  item: CatalogItem,
  rotation: Rotation = 0,
): FurnitureSpriteLayout {
  const spec = getFurnitureSpriteSpec(item.id);
  const { width: footprintWidth, depth: footprintDepth } = rotatedSize(item, rotation);
  const diamondWidth = (footprintWidth + footprintDepth) * (TILE_WIDTH / 2);
  const diamondHeight = (footprintWidth + footprintDepth) * (TILE_HEIGHT / 2);
  const centerX = (footprintWidth - footprintDepth) * (TILE_WIDTH / 4);
  const flipped = isMirroredRotation(rotation);
  const rear = rotation >= 2 && Boolean(spec.rearSrc);
  const src = rear ? spec.rearSrc! : spec.src;

  const width = diamondWidth * spec.widthScale;
  const height = width * (spec.nativeHeight / spec.nativeWidth);
  const anchorX = spec.anchorX ?? 0.5;
  const effectiveAnchorX = flipped ? 1 - anchorX : anchorX;
  const anchorXShift = (spec.anchorXOffset ?? 0) * (flipped ? -1 : 1);

  const left = centerX - effectiveAnchorX * width + anchorXShift;
  const bottom = diamondHeight + spec.anchorYOffset;
  const top = bottom - height;

  return {
    spec,
    src,
    rear,
    left: round2(left),
    top: round2(top),
    width: round2(width),
    height: round2(height),
    flipped,
    footprintWidth,
    footprintDepth,
    diamondWidth,
    diamondHeight,
    effectiveAnchorX,
  };
}

/**
 * SVG path (in world pixels around the back corner) used as the pointer hit
 * region when a placed item is selectable in Build Mode.
 *
 * - Floor rugs use their exact isometric diamond so empty bounding-box corners
 *   do not intercept taps.
 * - Multi-tile world items use the 6-vertex isometric bounding prism silhouette.
 * - Compact 1×1 world items combine the footprint diamond with an inset sprite
 *   box so overhanging foliage, shades, and tabletop props are easy to tap.
 */
export function furnitureHitPath(item: CatalogItem, rotation: Rotation = 0): string {
  const layout = furnitureSpriteLayout(item, rotation);
  const { footprintWidth: w, footprintDepth: d } = layout;

  if (item.layer === 'floor') {
    return footprintPath(w, d, 0);
  }

  if (w > 1 || d > 1) {
    const risePx = Math.max(
      item.footprint.height * ELEVATION_STEP_PX,
      layout.height - layout.diamondHeight,
    );
    return boxPath({ xMin: 0, xMax: w, yMin: 0, yMax: d, zMin: 0, zMax: risePx / ELEVATION_STEP_PX });
  }

  const insetX = layout.width * 0.06;
  const insetY = layout.height * 0.04;
  const x0 = round2(layout.left + insetX);
  const y0 = round2(layout.top + insetY);
  const x1 = round2(layout.left + layout.width - insetX);
  const y1 = round2(layout.top + layout.height - insetY);
  return `${footprintPath(w, d, 0)}M${x0} ${y0}L${x1} ${y0}L${x1} ${y1}L${x0} ${y1}Z`;
}

function hexToHsl(hex: string): [h: number, s: number, l: number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;

  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);

  let h = 0;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;

  return [h * 60, s, l];
}

function shortestHueDelta(fromDeg: number, toDeg: number): number {
  return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** All Gemini NB3 furniture sprite URLs (including any rear views) for background warm-up and manifest coverage. */
export const FURNITURE_NB3_PRELOAD_URLS: readonly string[] = Object.values(FURNITURE_SPRITE_SPECS).flatMap(
  (spec) => (spec.rearSrc ? [spec.src, spec.rearSrc] : [spec.src]),
);

const ROTATION_DEGREES: Record<Rotation, 0 | 90 | 180 | 270> = {
  0: 0,
  1: 90,
  2: 180,
  3: 270,
};

/**
 * Converts persisted Build Mode `WorldPlacement` rows into engine-native
 * `FurniturePlacement` entries rendered directly inside `IsoRenderer`.
 */
export function toEngineFurniture(
  placements: readonly (Pick<
    WorldPlacement,
    'id' | 'catalog_item_id' | 'tile_x' | 'tile_y' | 'elevation' | 'rotation' | 'variant'
  > & { host_key?: string | null })[],
): FurniturePlacement[] {
  const result: FurniturePlacement[] = [];
  for (const row of placements) {
    const item = findCatalogItem(row.catalog_item_id);
    if (!item) continue;
    result.push({
      id: row.id,
      parentId: hostSpriteId(row.host_key),
      catalogId: item.id,
      x: row.tile_x,
      y: row.tile_y,
      z: row.elevation,
      width: item.footprint.width,
      depth: item.footprint.depth,
      height: item.footprint.height,
      rotation: ROTATION_DEGREES[row.rotation] ?? 0,
      variant: row.variant ?? null,
      stackable: item.stackable,
      walkable: item.layer === 'floor',
      stackableSurfaceZ: item.surface !== undefined ? row.elevation + item.surface : undefined,
      spriteUrl: furnitureSpriteUrl(item.id, row.rotation),
      layer: item.layer === 'floor' ? 'floor_decal' : 'world',
    });
  }
  return result;
}

export const furnitureBox = (prop: FurniturePlacement): AABB3D =>
  footprintToAABB(prop.x, prop.y, prop.z, prop, prop.rotation);

/** Where the sprite of a piece of furniture is seen, in world pixels. */
export function furnitureSpriteBounds({ catalogId, x, y, z, rotation }: FurniturePlacement): ScreenBounds {
  const { left, top, width, height } =
    furnitureSpriteLayout(findCatalogItem(catalogId)!, (rotation / 90) as Rotation);
  const origin = worldToScreen({ x, y, z }, WORLD_PIXELS);
  return {
    left: origin.x + left, right: origin.x + left + width, top: origin.y + top, bottom: origin.y + top + height,
  };
}

export interface VariantColorAdjust {
  hueRotateDeg: number;
  saturate: number;
  brightness: number;
}

/**
 * Returns `null` (no tint, authentic NB3 colors) for the default variant
 * (first in `item.variants`, or omitted/null/unknown), and numeric HSL-derived
 * filter parameters for secondary variants so CSS and Canvas2D stay identical.
 */
export function variantColorAdjust(
  item: CatalogItem,
  variantId?: string | null,
): VariantColorAdjust | null {
  const base = item.variants[0];
  const chosen = findVariant(item, variantId);
  if (chosen.id === base.id) return null;

  // Compare whichever swatch channel changed (striped rug keeps identical `main` and varies `accent`).
  const useMain = chosen.main.toLowerCase() !== base.main.toLowerCase();
  const [bh, bs, bl] = hexToHsl(useMain ? base.main : base.accent);
  const [th, ts, tl] = hexToHsl(useMain ? chosen.main : chosen.accent);

  const rawDh = shortestHueDelta(bh, th);
  const chromaWeight = Math.min(1, Math.max(bs, ts) / 0.35);
  const hueRotateDeg = Math.round(clamp(rawDh * 0.42 * chromaWeight, -45, 45));

  const dl = tl - bl;
  const brightness = Math.round(clamp(1 + dl * 0.65, 0.8, 1.16) * 100) / 100;

  const ds = ts - bs;
  const paleWash = tl > 0.84 && ts < 0.48 ? 0.1 : 0;
  let saturate =
    Math.round(clamp(1 + ds * 0.55 - Math.max(0, dl) * 0.35 - paleWash, 0.68, 1.24) * 100) / 100;

  if (hueRotateDeg === 0 && saturate === 1 && brightness === 1) {
    saturate = 1.08;
  }

  return { hueRotateDeg, saturate, brightness };
}

/**
 * Returns `undefined` (no CSS filter, authentic NB3 colors) for the default
 * variant (first in `item.variants`, or omitted/null/unknown), and a subtle
 * palette-derived CSS filter for secondary variants.
 */
export function variantFilter(
  item: CatalogItem,
  variantId?: string | null,
): string | undefined {
  const adjust = variantColorAdjust(item, variantId);
  if (!adjust) return undefined;
  const parts: string[] = [];
  if (adjust.hueRotateDeg !== 0) parts.push(`hue-rotate(${adjust.hueRotateDeg}deg)`);
  if (adjust.saturate !== 1) parts.push(`saturate(${adjust.saturate})`);
  if (adjust.brightness !== 1) parts.push(`brightness(${adjust.brightness})`);
  return parts.join(' ');
}
