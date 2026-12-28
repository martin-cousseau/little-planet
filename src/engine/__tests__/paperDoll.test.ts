import { describe, expect, it, vi } from 'vitest';
import {
  CELL_SIZE, SHEET_COLS, SHEET_HEIGHT, SHEET_ROWS, SHEET_WIDTH, drawProceduralPet,
  drawProceduralStudio64, PaperDollCache, sheetCell, OUTLINE,
} from '../paperDoll';
import type { OutfitConfig } from '../types';

const outfit: OutfitConfig = {
  body: 'body.png', skin: '#ffdac6', pants: 'pants.png', shoes: 'shoes.png',
  top: 'top.png', hair: 'hair.png', hat: 'hat.png',
};

function setup() {
  const drawImage = vi.fn();
  const ctx = { drawImage, imageSmoothingEnabled: true };
  const canvasFactory = vi.fn(() => ({ getContext: () => ctx }) as unknown as HTMLCanvasElement);
  const imageLoader = vi.fn(async (src: string) => ({ src }) as HTMLImageElement);
  const cache = new PaperDollCache({ canvasFactory, imageLoader });
  return { canvasFactory, imageLoader, cache, ctx };
}

describe('studio_64 sheets', () => {
  it('resolves idle, walk and front/back pose cells within the 56-cell layout', () => {
    expect([CELL_SIZE, SHEET_COLS * SHEET_ROWS, SHEET_WIDTH, SHEET_HEIGHT]).toEqual([64, 56, 512, 448]);
    expect(sheetCell('S', 'idle')).toEqual({ x: 0, y: 0 });
    expect(sheetCell('SW', 'walk', 3)).toEqual({ x: 448, y: 256 });
    expect(sheetCell('SW', 'walk', 4)).toEqual(sheetCell('SW', 'walk', 0));
    expect(sheetCell('SE', 'wave').y).toBe(320);
    expect(sheetCell('NW', 'wave').y).toBe(384);
  });

  it('shares in-flight work, composites in order and invalidates by outfit and palette', async () => {
    const { cache, ctx, canvasFactory } = setup();
    expect(cache.getSheet(outfit)).toBeNull();
    const sheet = await cache.load({ ...outfit });
    expect(sheet).not.toBeNull();
    expect(cache.getSheet(outfit)).toBe(sheet);
    expect(canvasFactory).toHaveBeenCalledExactlyOnceWith(512, 448);
    expect(ctx.imageSmoothingEnabled).toBe(false);
    expect(ctx.drawImage.mock.calls.map(([img]) => img.src))
      .toEqual(['body.png', 'pants.png', 'shoes.png', 'top.png', 'hair.png', 'hat.png']);
    expect(await cache.load({ ...outfit, hat: null })).not.toBe(sheet);
    const recolored = { ...outfit, palette: { top: '#abcdef', pants: '#001122' } };
    const alt = await cache.load(recolored);
    expect(alt).not.toBe(sheet);
    expect(cache.getSheet({ ...outfit, palette: { pants: '#001122', top: '#abcdef' } })).toBe(alt);
    cache.invalidate(outfit);
    expect(await cache.load(outfit)).not.toBe(sheet);
    cache.clear();
    expect(cache.getSheet(outfit)).toBeNull();
  });

  it('falls back cleanly with no DOM, no sheet URLs or failed layers', async () => {
    expect(await new PaperDollCache().load(outfit)).toBeNull();
    const { cache, imageLoader } = setup();
    expect(await cache.load({ ...outfit, body: 'neutral' })).toBeNull();
    imageLoader.mockRejectedValueOnce(new Error('missing'));
    expect(await cache.load(outfit)).toBeNull();
    cache.invalidate(outfit);
    expect(await cache.load(outfit)).not.toBeNull();
  });
});

function recorder() {
  const pixels: { color: string; coords: number[] }[] = [];
  const ctx = {
    fillStyle: '',
    fillRect(...coords: number[]) { pixels.push({ color: String(ctx.fillStyle), coords }); },
  } as unknown as CanvasRenderingContext2D;
  return { pixels, ctx };
}

describe('procedural companions', () => {
  it('draws plum outlines, two jewel eyes, palette overrides and integer rectangles', () => {
    for (const isBlinking of [false, true]) {
      const { pixels, ctx } = recorder();
      drawProceduralStudio64(ctx, 10.1, 10.5, 64, {
        outfit: { ...outfit, palette: { top: '#135724' } },
        facing: 'S', action: 'walk', walkFrame: 1, breathOffsetPx: 1, isBlinking,
      });
      expect(pixels.some(p => p.color === '#135724')).toBe(true);
      expect(pixels.every(p => p.coords.every(Number.isInteger))).toBe(true);
      const eyes = pixels.filter(p => p.color === OUTLINE && p.coords[2] === 2 && p.coords[3] === 3);
      expect(eyes).toHaveLength(isBlinking ? 0 : 2);
    }
  });

  it.each(['cat', 'dog', 'bunny', 'fox', 'shiba'] as const)('draws a blinking %s', species => {
    const { pixels, ctx } = recorder();
    drawProceduralPet(ctx, 32, 64, 64, {
      id: 'pet', name: '', species, palette: {}, facing: 'S', action: 'idle',
      position: { x: 0, y: 0, z: 0 }, animPhaseOffset: 0,
    }, { walkFrameIndex: 0, breathOffsetPx: 0, isBlinking: true });
    expect(pixels.some(p => p.color === OUTLINE && p.coords[2] === 2 && p.coords[3] === 1)).toBe(true);
    expect(pixels.every(p => p.coords.every(Number.isInteger))).toBe(true);
  });
});
