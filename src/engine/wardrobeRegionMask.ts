/**
 * Per-cell body-region masks for NB3 wardrobe layers.
 *
 * The offline pipeline (`tools/art-pipeline/wardrobe/regions.py`) cuts every top,
 * bottom and shoe patch with these masks. The runtime rebuilds the same masks from
 * `wardrobeRegions.json` (generated from `regions.json`) so it can erase the body
 * region a patch owns before pasting the patch. A test keeps both files in sync and
 * checks that the TypeScript masks match the Python masks pixel for pixel.
 */

import regionsData from '@/data/wardrobeRegions.json';

export type WardrobeRegionPresentation = 'male' | 'female';
export type WardrobeRegionSlot = 'top' | 'bottom' | 'shoes';

export interface WardrobeCellRegion {
  row: number;
  col: number;
  neckY: number;
  waistY: number;
  handBottomY: number;
  leftArmMaxX: number;
  rightArmMinX: number;
  shoeTopY: number;
  footY: number;
  overlapPx: number;
  /** `[dx, dy]` the walk cycle moves the head from its place in the idle frame. */
  headShift: number[];
  /**
   * `[y, firstX, lastX]` runs of the chin, jaw and neck. The hair sheet always paints
   * them, so a top neither erases nor covers them.
   */
  headSpans: number[][];
}

export const WARDROBE_CELL_WIDTH = 96;
export const WARDROBE_CELL_HEIGHT = 144;
export const WARDROBE_SHEET_COLS = 3;
export const WARDROBE_SHEET_ROWS = 4;

const REGIONS = regionsData as {
  presentations: Record<WardrobeRegionPresentation, WardrobeCellRegion[]>;
};

export function getWardrobeCellRegion(
  presentation: WardrobeRegionPresentation,
  row: number,
  col: number,
): WardrobeCellRegion {
  // Cells are stored in row-major order; this runs for every pixel of a sheet.
  const cell = REGIONS.presentations[presentation][row * WARDROBE_SHEET_COLS + col];
  if (cell?.row !== row || cell.col !== col) {
    throw new Error(`Missing wardrobe region for ${presentation} cell (${row}, ${col})`);
  }
  return cell;
}

/**
 * Boolean mask (row-major, `WARDROBE_CELL_HEIGHT * WARDROBE_CELL_WIDTH`) of the body
 * region owned by `slot` in one cell. Mirrors `build_cell_region_mask` in regions.py.
 */
export function buildWardrobeCellRegionMask(
  cell: WardrobeCellRegion,
  slot: WardrobeRegionSlot,
  options: { overWaist?: number; extendBelow?: number } = {},
): Uint8Array {
  const overlap = Math.max(0, cell.overlapPx);
  const topOver = Math.floor(overlap / 2);
  const botOver = overlap - topOver;
  const overWaist = Math.max(0, options.overWaist ?? 0);
  const extendBelow = Math.max(0, options.extendBelow ?? 0);
  const mask = new Uint8Array(WARDROBE_CELL_HEIGHT * WARDROBE_CELL_WIDTH);

  for (let y = 0; y < WARDROBE_CELL_HEIGHT; y++) {
    for (let x = 0; x < WARDROBE_CELL_WIDTH; x++) {
      let inside = false;
      if (slot === 'top') {
        const yStart = Math.max(0, cell.neckY - overlap);
        const yEnd = Math.min(WARDROBE_CELL_HEIGHT, cell.waistY + topOver + extendBelow);
        const torso = y >= yStart && y < yEnd;
        const armYEnd = Math.min(WARDROBE_CELL_HEIGHT - 1, cell.handBottomY + topOver);
        const outerHands =
          y >= yStart &&
          y <= armYEnd &&
          (x <= cell.leftArmMaxX + topOver || x >= cell.rightArmMinX - topOver);
        inside = torso || outerHands;
      } else if (slot === 'bottom') {
        const yStart = Math.max(
          Math.max(0, cell.neckY - overlap),
          cell.waistY - botOver - overWaist,
        );
        const yEnd = Math.min(WARDROBE_CELL_HEIGHT, cell.footY + 2);
        const baseBand = y >= yStart && y < yEnd;
        const outerHandExcluded =
          y <= cell.handBottomY && (x <= cell.leftArmMaxX || x >= cell.rightArmMinX);
        inside = baseBand && !outerHandExcluded;
      } else {
        const yStart = Math.max(0, cell.shoeTopY - overlap);
        const yEnd = Math.min(WARDROBE_CELL_HEIGHT, cell.footY + 2);
        inside = y >= yStart && y < yEnd;
      }
      if (inside) mask[y * WARDROBE_CELL_WIDTH + x] = 1;
    }
  }
  return mask;
}

const headMaskCache = new WeakMap<WardrobeCellRegion, Uint8Array>();

/** Chin, jaw and neck pixels of one cell, row-major like the region masks. */
export function getWardrobeHeadMask(cell: WardrobeCellRegion): Uint8Array {
  const cached = headMaskCache.get(cell);
  if (cached) return cached;
  const mask = new Uint8Array(WARDROBE_CELL_HEIGHT * WARDROBE_CELL_WIDTH);
  for (const [y, firstX, lastX] of cell.headSpans) {
    const start = y! * WARDROBE_CELL_WIDTH;
    mask.fill(1, start + firstX!, start + lastX! + 1);
  }
  headMaskCache.set(cell, mask);
  return mask;
}

const sheetMaskCache = new Map<string, Uint8Array>();

/**
 * Mask of the pixels a loaded patch replaces, for a whole buffer. This is the region
 * the patch was cut with, except that a top leaves the chin and neck alone.
 * `width`/`height` select the layout: the full 3x4 sheet (288x576) or the single
 * front-right idle cell (96x144) used by the preview.
 */
export function getWardrobeSheetRegionMask(
  presentation: WardrobeRegionPresentation,
  slot: WardrobeRegionSlot,
  width: number,
  height: number,
): Uint8Array | null {
  const fullSheet =
    width === WARDROBE_CELL_WIDTH * WARDROBE_SHEET_COLS &&
    height === WARDROBE_CELL_HEIGHT * WARDROBE_SHEET_ROWS;
  const singleCell = width === WARDROBE_CELL_WIDTH && height === WARDROBE_CELL_HEIGHT;
  if (!fullSheet && !singleCell) return null;

  const key = `${presentation}|${slot}|${width}x${height}`;
  const cached = sheetMaskCache.get(key);
  if (cached) return cached;

  const mask = new Uint8Array(width * height);
  const rows = fullSheet ? WARDROBE_SHEET_ROWS : 1;
  const cols = fullSheet ? WARDROBE_SHEET_COLS : 1;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const cell = getWardrobeCellRegion(presentation, row, col);
      const cellMask = buildWardrobeCellRegionMask(cell, slot);
      if (slot === 'top') {
        const head = getWardrobeHeadMask(cell);
        for (let i = 0; i < cellMask.length; i++) if (head[i] === 1) cellMask[i] = 0;
      }
      for (let y = 0; y < WARDROBE_CELL_HEIGHT; y++) {
        const dstRow = (row * WARDROBE_CELL_HEIGHT + y) * width + col * WARDROBE_CELL_WIDTH;
        mask.set(cellMask.subarray(y * WARDROBE_CELL_WIDTH, (y + 1) * WARDROBE_CELL_WIDTH), dstRow);
      }
    }
  }
  sheetMaskCache.set(key, mask);
  return mask;
}
