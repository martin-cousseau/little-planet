import { describe, expect, it, vi } from 'vitest';
import { tileToWorldCenter } from '../isoMath';
import {
  isValidNb3Sheet,
  NB3_CELL_HEIGHT,
  NB3_CELL_WIDTH,
  NB3_FEMALE_SHEET_URL,
  NB3_MALE_SHEET_URL,
  NB3_SHEET_COLS,
  NB3_SHEET_ROWS,
  nb3SheetCell,
  nb3SheetUrl,
  resolveNb3Presentation,
} from '../paperDoll';
import { IsoRenderer } from '../renderer';
import type { OutfitConfig, WorldSceneState } from '../types';
import { parseEquipped, toEngineOutfit, toEquipped } from '@/lib/outfitAdapter';

const baseMaleOutfit: OutfitConfig = {
  body: 'body_studio64_neutral',
  skin: 'warm-honey',
  pants: 'camel-chinos',
  shoes: 'atrium-loafers',
  top: 'denim-overshirt',
  hair: 'messy-crop',
  hat: null,
};

describe('NB3 4x3 character sprite selection & mapping', () => {
  it('selects female sheet for explicit female presentation or female outfit slots, and male otherwise', () => {
    expect(resolveNb3Presentation(baseMaleOutfit)).toBe('male');
    expect(nb3SheetUrl(baseMaleOutfit)).toBe(NB3_MALE_SHEET_URL);

    expect(resolveNb3Presentation({ ...baseMaleOutfit, presentation: 'female' })).toBe('female');
    expect(nb3SheetUrl({ ...baseMaleOutfit, presentation: 'female' })).toBe(NB3_FEMALE_SHEET_URL);

    expect(resolveNb3Presentation({ ...baseMaleOutfit, pants: 'pleated-skirt' })).toBe('female');
    // Wavy-long hair alone never switches a male or unset avatar to female.
    expect(resolveNb3Presentation({ ...baseMaleOutfit, hair: 'wavy-long' })).toBe('male');
    expect(resolveNb3Presentation({ ...baseMaleOutfit, presentation: 'female', hair: 'wavy-long' })).toBe('female');
    // Explicit male presentation takes precedence over outfit slot heuristics.
    expect(resolveNb3Presentation({ ...baseMaleOutfit, presentation: 'male', pants: 'pleated-skirt' })).toBe('male');
    expect(resolveNb3Presentation({ ...baseMaleOutfit, presentation: 'male', hair: 'wavy-long' })).toBe('male');
  });

  it('maps all 8 directions to the verified 4x3 NB3 rows and cycles walk frames 0 -> 1 -> 0 -> 2', () => {
    expect(nb3SheetCell('SE', 'idle', 0)).toEqual({ row: 0, col: 0, x: 0, y: 0 });
    expect(nb3SheetCell('E', 'idle', 0).row).toBe(0);
    expect(nb3SheetCell('S', 'idle', 0).row).toBe(0);
    expect(nb3SheetCell('SW', 'idle', 0).row).toBe(1);
    expect(nb3SheetCell('W', 'idle', 0).row).toBe(1);
    expect(nb3SheetCell('NW', 'idle', 0).row).toBe(2);
    expect(nb3SheetCell('N', 'idle', 0).row).toBe(2);
    expect(nb3SheetCell('NE', 'idle', 0).row).toBe(3);

    expect([0, 1, 2, 3].map((f) => nb3SheetCell('SE', 'walk', f).col)).toEqual([0, 1, 0, 2]);
    expect(nb3SheetCell('SW', 'walk', 1)).toEqual({
      row: 1,
      col: 1,
      x: NB3_CELL_WIDTH,
      y: NB3_CELL_HEIGHT,
    });
    expect(nb3SheetCell('NE', 'sleep', 2)).toEqual({
      row: 3,
      col: 0,
      x: 0,
      y: 3 * NB3_CELL_HEIGHT,
    });
  });

  it('round-trips presentation/gender cleanly through outfitAdapter', () => {
    const parsedFromGender = parseEquipped({ gender: 'female', hairStyle: 'wavy-long', bottom: 'pleated-skirt' });
    expect(parsedFromGender.presentation).toBe('female');
    const engine = toEngineOutfit(parsedFromGender);
    expect(engine.presentation).toBe('female');
    expect(nb3SheetUrl(engine)).toBe(NB3_FEMALE_SHEET_URL);

    const saved = toEquipped(parsedFromGender, { custom_key: 'keep' });
    expect(saved.presentation).toBe('female');
    expect(saved.custom_key).toBe('keep');
  });

  it('validates NB3 sheet dimensions and isolates 96x144 depth scratches per actor', async () => {
    expect(isValidNb3Sheet({ width: 64, height: 64 } as HTMLImageElement)).toBe(false);
    expect(
      isValidNb3Sheet({
        width: NB3_CELL_WIDTH * NB3_SHEET_COLS,
        height: NB3_CELL_HEIGHT * NB3_SHEET_ROWS,
      } as HTMLImageElement),
    ).toBe(true);

    let seq = 0;
    const canvasFactory = (width: number, height: number) => {
      const id = ++seq;
      let pixels = new Uint8ClampedArray(width * height * 4);
      const ctx = {
        imageSmoothingEnabled: false,
        fillStyle: '',
        clearRect: () => {
          pixels = new Uint8ClampedArray(width * height * 4);
        },
        drawImage: vi.fn((_img: unknown, _sx: number, _sy: number, _sw: number, _sh: number, dx: number, dy: number, dw: number, dh: number) => {
          const x0 = Math.max(0, Math.floor(dx));
          const y0 = Math.max(0, Math.floor(dy));
          const x1 = Math.min(width, Math.ceil(dx + dw));
          const y1 = Math.min(height, Math.ceil(dy + dh));
          for (let py = y0; py < y1; py++) {
            for (let px = x0; px < x1; px++) {
              const o = (py * width + px) * 4;
              pixels[o] = 180;
              pixels[o + 1] = 140;
              pixels[o + 2] = 110;
              pixels[o + 3] = 255;
            }
          }
        }),
        getImageData: () => ({ data: pixels, width, height }),
        createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
        putImageData: (img: { data: Uint8ClampedArray }) => {
          pixels = new Uint8ClampedArray(img.data);
        },
        fillRect: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        translate: vi.fn(),
        scale: vi.fn(),
        createLinearGradient: () => ({ addColorStop: vi.fn() }),
      };
      return { id, width, height, getContext: () => ctx } as unknown as HTMLCanvasElement;
    };

    const drawCalls: Array<{ id?: number; width?: number; height?: number }> = [];
    const mainCtx = {
      imageSmoothingEnabled: true,
      setTransform: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      drawImage: vi.fn((img: { id?: number; width?: number; height?: number }) => drawCalls.push(img)),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      ellipse: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      strokeText: vi.fn(),
      fillText: vi.fn(),
      createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      font: '',
      lineWidth: 1,
      lineJoin: 'miter',
      textAlign: 'start',
      textBaseline: 'alphabetic',
    };
    const canvas = {
      clientWidth: 400,
      clientHeight: 300,
      getContext: () => mainCtx,
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const scene: WorldSceneState = {
      hubId: 'nb3-depth-test',
      renderMode: 'shell_hybrid',
      gridWidth: 6,
      gridHeight: 6,
      floorHeightmap: Array.from({ length: 6 }, () => Array(6).fill(0)),
      stairs: [],
      furniture: [],
      pets: [],
      cleanPlateUrl: 'plate.png',
      depthMapUrl: 'depth.png',
      plate: {
        width: 128,
        height: 128,
        originX: 64,
        originY: 64,
        scale: 1,
        building: { left: 0, top: 0, right: 128, bottom: 128 },
      },
      players: [
        {
          id: 'p-male',
          displayName: 'You',
          isLocal: true,
          position: tileToWorldCenter(2, 2, 0),
          velocity: { vx: 0, vy: 0 },
          action: 'walk',
          facing: 'SE',
          animPhaseOffset: 0,
          outfit: { ...baseMaleOutfit, presentation: 'male' },
        },
        {
          id: 'p-female',
          displayName: 'Partner',
          isLocal: false,
          position: tileToWorldCenter(3, 3, 0),
          velocity: { vx: 0, vy: 0 },
          action: 'idle',
          facing: 'SW',
          animPhaseOffset: 0.5,
          outfit: { ...baseMaleOutfit, presentation: 'female', pants: 'pleated-skirt', hair: 'wavy-long' },
        },
      ],
    };

    const imageLoader = vi.fn(async (src: string) => {
      if (src === NB3_MALE_SHEET_URL || src === NB3_FEMALE_SHEET_URL) {
        return { src, width: NB3_CELL_WIDTH * NB3_SHEET_COLS, height: NB3_CELL_HEIGHT * NB3_SHEET_ROWS } as unknown as HTMLImageElement;
      }
      return { src, width: 64, height: 64 } as unknown as HTMLImageElement;
    });

    const renderer = new IsoRenderer(canvas, scene, { imageLoader, canvasFactory });
    renderer.renderFrame(0);
    await Promise.resolve();
    drawCalls.length = 0;

    renderer.renderFrame(300);

    const nb3Scratches = drawCalls.filter(
      (img) => img.id !== undefined && img.width === NB3_CELL_WIDTH && img.height === NB3_CELL_HEIGHT,
    );
    expect(nb3Scratches.length).toBe(2);
    expect(new Set(nb3Scratches.map((s) => s.id)).size).toBe(2);

    renderer.destroy();
  });
});
