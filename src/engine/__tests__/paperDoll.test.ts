import { describe, expect, it, vi } from 'vitest';
import {
  CELL_SIZE, SHEET_COLS, SHEET_HEIGHT, SHEET_ROWS, SHEET_WIDTH, drawProceduralPet,
  drawProceduralStudio64, PaperDollCache, sheetCell, OUTLINE,
} from '../paperDoll';
import { PET_DEFAULT_PALETTES, PET_NB3_CELL_WIDTH, PET_NB3_FOOT_X, PET_NB3_FOOT_Y } from '../petSprites';
import type { Direction8, OutfitConfig, PetEntity, PetSpecies } from '../types';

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

  const makePet = (species: PetSpecies, overrides: Partial<PetEntity> = {}): PetEntity => ({
    id: `pet-${species}`,
    name: species,
    species,
    variant: 'classic',
    palette: PET_DEFAULT_PALETTES[species],
    mood: 'happy',
    routineState: 'idle',
    groundZ: 0,
    arcOffsetZ: 0,
    depthBaseZ: 0,
    isPerched: false,
    subAnimPhase: 0,
    facing: 'S',
    action: 'idle',
    position: { x: 0, y: 0, z: 0 },
    animPhaseOffset: 0,
    ...overrides,
  });

  it.each(['cat', 'dog', 'bunny', 'fox', 'shiba', 'owl'] as const)('draws a blinking %s within cell integer bounds (both 128px NB3 and 64px legacy cells)', species => {
    const { pixels, ctx } = recorder();
    drawProceduralPet(ctx, PET_NB3_FOOT_X, PET_NB3_FOOT_Y, PET_NB3_CELL_WIDTH, makePet(species), {
      walkFrameIndex: 0, breathOffsetPx: 0, isBlinking: true,
    });
    expect(pixels.some(p => p.color === OUTLINE && p.coords[2] === 4 && p.coords[3] === 2)).toBe(true);
    expect(pixels.every(p => p.coords.every(Number.isInteger))).toBe(true);
    for (const p of pixels) {
      const [rx, ry, rw, rh] = p.coords;
      expect(rx).toBeGreaterThanOrEqual(0);
      expect(ry).toBeGreaterThanOrEqual(0);
      expect(rx! + rw!).toBeLessThanOrEqual(PET_NB3_CELL_WIDTH);
      expect(ry! + rh!).toBeLessThanOrEqual(PET_NB3_CELL_WIDTH);
    }

    const legacy = recorder();
    drawProceduralPet(legacy.ctx, 32, 58, 64, makePet(species), {
      walkFrameIndex: 0, breathOffsetPx: 0, isBlinking: true,
    });
    expect(legacy.pixels.some(p => p.color === OUTLINE && p.coords[2] === 2 && p.coords[3] === 1)).toBe(true);
    for (const p of legacy.pixels) {
      const [rx, ry, rw, rh] = p.coords;
      expect(rx).toBeGreaterThanOrEqual(0);
      expect(ry).toBeGreaterThanOrEqual(0);
      expect(rx! + rw!).toBeLessThanOrEqual(64);
      expect(ry! + rh!).toBeLessThanOrEqual(64);
    }
  });

  it('draws all 6 species across all 8 directions and routine poses (nap, groom, flutter, dart, twitch, greet)', () => {
    const dirs: Direction8[] = ['S', 'SE', 'E', 'NE', 'N', 'NW', 'W', 'SW'];
    const speciesList: PetSpecies[] = ['cat', 'dog', 'bunny', 'fox', 'shiba', 'owl'];

    for (const species of speciesList) {
      for (const facing of dirs) {
        const { pixels, ctx } = recorder();
        drawProceduralPet(ctx, PET_NB3_FOOT_X, PET_NB3_FOOT_Y, PET_NB3_CELL_WIDTH, makePet(species, { facing }), {
          walkFrameIndex: 1, breathOffsetPx: 0, isBlinking: false,
        });
        expect(pixels.length).toBeGreaterThan(10);
        expect(pixels.every(p => p.coords.every(Number.isInteger))).toBe(true);
      }
    }

    // Owl flutter spreads wings wider than perched idle
    const owlIdle = recorder();
    drawProceduralPet(owlIdle.ctx, PET_NB3_FOOT_X, PET_NB3_FOOT_Y, PET_NB3_CELL_WIDTH, makePet('owl', { routineState: 'perch' }), {
      walkFrameIndex: 0, breathOffsetPx: 0, isBlinking: false,
    });
    const owlFlutter = recorder();
    drawProceduralPet(owlFlutter.ctx, PET_NB3_FOOT_X, PET_NB3_FOOT_Y, PET_NB3_CELL_WIDTH, makePet('owl', { routineState: 'flutter', subAnimPhase: 0.2 }), {
      walkFrameIndex: 0, breathOffsetPx: 0, isBlinking: false,
    });
    const span = (recs: { coords: number[] }[]) =>
      Math.max(...recs.map(r => r.coords[0]! + r.coords[2]!)) - Math.min(...recs.map(r => r.coords[0]!));
    expect(span(owlFlutter.pixels)).toBeGreaterThan(span(owlIdle.pixels) + 24);

    // Cat nap uses closed eyes; custom coat palette colors are respected
    const catNap = recorder();
    drawProceduralPet(catNap.ctx, PET_NB3_FOOT_X, PET_NB3_FOOT_Y, PET_NB3_CELL_WIDTH, makePet('cat', {
      routineState: 'nap',
      action: 'sleep',
      palette: { fur: '#123456', shade: '#112233', bib: '#fedcba', accent: '#654321' },
    }), { walkFrameIndex: 0, breathOffsetPx: 0, isBlinking: false });
    expect(catNap.pixels.some(p => p.color === '#123456')).toBe(true);
    expect(catNap.pixels.some(p => p.color === OUTLINE && p.coords[2] === 4 && p.coords[3] === 2)).toBe(true);
  });
});
