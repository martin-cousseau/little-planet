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
import type { OutfitConfig, PlayerEntity, WorldSceneState } from '../types';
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

  it('accepts only sheets of the right size, and draws everybody from the sheet of their presentation', async () => {
    const sheet = { width: NB3_CELL_WIDTH * NB3_SHEET_COLS, height: NB3_CELL_HEIGHT * NB3_SHEET_ROWS };
    expect(isValidNb3Sheet({ width: 64, height: 64 } as HTMLImageElement)).toBe(false);
    expect(isValidNb3Sheet(sheet as HTMLImageElement)).toBe(true);

    const player = (isLocal: boolean, outfit: OutfitConfig): PlayerEntity => ({
      id: isLocal ? 'local' : 'partner', displayName: '', isLocal, position: tileToWorldCenter(isLocal ? 2 : 3, 2),
      velocity: { vx: 0, vy: 0 }, action: 'idle', facing: 'SE', animPhaseOffset: 0, outfit,
    });
    const scene: WorldSceneState = {
      hubId: 'nb3-sheets', gridWidth: 6, gridHeight: 6,
      floorHeightmap: Array.from({ length: 6 }, () => Array(6).fill(0)), stairs: [], furniture: [], pets: [],
      players: [
        player(true, { ...baseMaleOutfit, presentation: 'male', hair: null }),
        player(false, { ...baseMaleOutfit, presentation: 'female', hair: null }),
      ],
    };
    const drawImage = vi.fn<(image: { src?: string }, ...box: number[]) => void>();
    const context = {
      setTransform: vi.fn(), translate: vi.fn(), scale: vi.fn(), drawImage, fillRect: vi.fn(), save: vi.fn(),
      restore: vi.fn(), beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn(),
      createRadialGradient: () => ({ addColorStop: vi.fn() }),
    };
    const canvas = {
      clientWidth: 400, clientHeight: 300, getContext: () => context,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;
    const renderer = new IsoRenderer(canvas, scene, {
      imageLoader: async src => ({ src, ...sheet }) as HTMLImageElement,
    });
    renderer.renderFrame(0);
    await Promise.resolve();
    drawImage.mockClear();
    renderer.renderFrame(300);
    const people = drawImage.mock.calls.filter(([, , , width]) => width === NB3_CELL_WIDTH).map(([{ src }]) => src);
    expect(people).toEqual([NB3_MALE_SHEET_URL, NB3_FEMALE_SHEET_URL]);
    renderer.destroy();
  });
});
