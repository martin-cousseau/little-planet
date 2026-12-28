import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { tileToWorldCenter } from '../isoMath';
import {
  isValidPetNb3Sheet,
  PET_DEFAULT_PALETTES,
  PET_NB3_CELL_HEIGHT,
  PET_NB3_CELL_WIDTH,
  PET_NB3_FOOT_X,
  PET_NB3_FOOT_Y,
  PET_NB3_PRELOAD_URLS,
  PET_NB3_SHEET_COLS,
  PET_NB3_SHEET_ROWS,
  PET_SPRITE_MANIFEST,
  petNb3SheetCell,
  resolvePetSheetUrl,
} from '../petSprites';
import { IsoRenderer } from '../renderer';
import type { Direction8, PetEntity, PetRoutineState, PetSpecies, WorldSceneState } from '../types';

const ALL_SPECIES: PetSpecies[] = ['cat', 'dog', 'bunny', 'fox', 'shiba', 'owl'];
const ALL_DIRS: Direction8[] = ['S', 'SE', 'E', 'NE', 'N', 'NW', 'W', 'SW'];
const ALL_ROUTINES: PetRoutineState[] = [
  'idle', 'walk', 'prowl', 'trot', 'nap', 'groom', 'hop',
  'twitch', 'flutter', 'perch', 'greet', 'dart', 'loved', 'dying',
];

const EXPECTED_SCALES: Record<PetSpecies, number> = {
  cat: 0.54,
  dog: 0.62,
  shiba: 0.59,
  fox: 0.57,
  bunny: 0.48,
  owl: 0.51,
};

describe('NB3 128px 4x4 pet sprite manifest & cell mapping', () => {
  it('defines 128x128 cell geometry, halved renderScales, default palettes, and verified sheet URLs for all 6 species', () => {
    expect([PET_NB3_CELL_WIDTH, PET_NB3_CELL_HEIGHT, PET_NB3_SHEET_COLS, PET_NB3_SHEET_ROWS]).toEqual([128, 128, 4, 4]);
    expect([PET_NB3_FOOT_X, PET_NB3_FOOT_Y]).toEqual([64, 116]);
    expect(PET_NB3_PRELOAD_URLS).toHaveLength(ALL_SPECIES.length);

    for (const species of ALL_SPECIES) {
      const spec = PET_SPRITE_MANIFEST[species];
      const expectedUrl = `/assets/pets/${species}_nb3_4x4.png`;
      expect(spec.species).toBe(species);
      expect(spec.renderScale).toBeCloseTo(EXPECTED_SCALES[species], 5);
      // World cell height stays ~56-80 world px (identical to prior 64px cell * 2x scale).
      const worldCellHeight = PET_NB3_CELL_HEIGHT * spec.renderScale;
      expect(worldCellHeight).toBeGreaterThanOrEqual(56);
      expect(worldCellHeight).toBeLessThanOrEqual(82);
      expect(spec.shadowRadiusX).toBeGreaterThan(10);
      expect(spec.defaultSheetUrl).toBe(expectedUrl);
      expect(resolvePetSheetUrl(species, 'classic')).toBe(expectedUrl);
      expect(resolvePetSheetUrl(species, 'unknown-variant')).toBe(expectedUrl);
      expect(PET_NB3_PRELOAD_URLS).toContain(expectedUrl);

      const palette = PET_DEFAULT_PALETTES[species];
      expect(palette.fur).toMatch(/^#[0-9a-f]{6}$/i);
      expect(palette.shade).toMatch(/^#[0-9a-f]{6}$/i);
      expect(palette.bib).toMatch(/^#[0-9a-f]{6}$/i);
      expect(palette.accent).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it('validates 512x512 NB3 4x4 pet sprite sheet dimensions', () => {
    expect(isValidPetNb3Sheet(null)).toBe(false);
    expect(isValidPetNb3Sheet(undefined)).toBe(false);
    expect(isValidPetNb3Sheet({ width: 128, height: 128 } as HTMLImageElement)).toBe(false);
    expect(isValidPetNb3Sheet({ width: 256, height: 256 } as HTMLImageElement)).toBe(false);
    expect(isValidPetNb3Sheet({ width: 512, height: 384 } as HTMLImageElement)).toBe(false);
    expect(isValidPetNb3Sheet({ width: 512, height: 512 } as HTMLImageElement)).toBe(true);
    expect(isValidPetNb3Sheet({ width: 1024, height: 1024 } as HTMLImageElement)).toBe(true);
  });

  it('maps all 8 directions to the 4 diagonal rows cleanly', () => {
    expect(petNb3SheetCell('SE', 'idle', 0, 0).row).toBe(0);
    expect(petNb3SheetCell('E', 'idle', 0, 0).row).toBe(0);
    expect(petNb3SheetCell('S', 'idle', 0, 0).row).toBe(0);
    expect(petNb3SheetCell('SW', 'idle', 0, 0).row).toBe(1);
    expect(petNb3SheetCell('W', 'idle', 0, 0).row).toBe(1);
    expect(petNb3SheetCell('NW', 'idle', 0, 0).row).toBe(2);
    expect(petNb3SheetCell('N', 'idle', 0, 0).row).toBe(2);
    expect(petNb3SheetCell('NE', 'idle', 0, 0).row).toBe(3);
  });

  it('maps every routine state to the right pose column and 128px cell bounds', () => {
    // Rest / dying -> column 3
    expect(petNb3SheetCell('SE', 'nap', 1, 0.2)).toEqual({ row: 0, col: 3, x: 384, y: 0 });
    expect(petNb3SheetCell('SW', 'dying', 2, 0.8)).toEqual({ row: 1, col: 3, x: 384, y: 128 });

    // Owl flutter alternates wings-up (1) and wings-down (2) on subAnimPhase
    expect(petNb3SheetCell('NE', 'flutter', 0, 0.25)).toEqual({ row: 3, col: 1, x: 128, y: 384 });
    expect(petNb3SheetCell('NE', 'flutter', 0, 0.75)).toEqual({ row: 3, col: 2, x: 256, y: 384 });

    // Locomotion states cycle [0, 1, 0, 2]
    for (const moveState of ['walk', 'prowl', 'trot', 'hop', 'dart'] as const) {
      expect([0, 1, 2, 3].map((f) => petNb3SheetCell('SE', moveState, f, 0).col)).toEqual([0, 1, 0, 2]);
      expect(petNb3SheetCell('NW', moveState, -1, 0).col).toBe(2);
    }

    // Stationary non-nap states stay on column 0
    for (const stillState of ['idle', 'groom', 'twitch', 'perch', 'greet', 'loved'] as const) {
      expect(petNb3SheetCell('SW', stillState, 2, 0.5).col).toBe(0);
    }

    // All 8 directions x all routines stay strictly inside the 512x512 sheet
    for (const dir of ALL_DIRS) {
      for (const routine of ALL_ROUTINES) {
        const cell = petNb3SheetCell(dir, routine, 1, 0.6);
        expect(cell.row).toBeGreaterThanOrEqual(0);
        expect(cell.row).toBeLessThan(PET_NB3_SHEET_ROWS);
        expect(cell.col).toBeGreaterThanOrEqual(0);
        expect(cell.col).toBeLessThan(PET_NB3_SHEET_COLS);
        expect(cell.x).toBe(cell.col * PET_NB3_CELL_WIDTH);
        expect(cell.y).toBe(cell.row * PET_NB3_CELL_HEIGHT);
      }
    }
  });

  it('verifies all 6 NB3 pet PNG assets exist on disk with valid PNG headers and 512x512 RGBA IHDR', () => {
    const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    for (const species of ALL_SPECIES) {
      const sheetUrl = resolvePetSheetUrl(species, 'classic');
      expect(sheetUrl).toBe(`/assets/pets/${species}_nb3_4x4.png`);

      const assetPath = path.resolve(process.cwd(), 'public', sheetUrl!.replace(/^\/+/, ''));
      expect(existsSync(assetPath)).toBe(true);

      const bytes = readFileSync(assetPath);
      expect(bytes.length).toBeGreaterThan(24);
      expect(bytes.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true);
      expect(bytes.subarray(12, 16).toString('ascii')).toBe('IHDR');
      const width = bytes.readUInt32BE(16);
      const height = bytes.readUInt32BE(20);
      const colorType = bytes.readUInt8(25);
      expect(width).toBe(PET_NB3_CELL_WIDTH * PET_NB3_SHEET_COLS);
      expect(height).toBe(PET_NB3_CELL_HEIGHT * PET_NB3_SHEET_ROWS);
      expect(width).toBe(512);
      expect(height).toBe(512);
      // Color type 6 = Truecolour with alpha (RGBA)
      expect(colorType).toBe(6);
    }
  });

  it('preloads all 6 pet sheets on IsoRenderer load and uses smooth high-quality downscaling for NB3 pets', async () => {
    const smoothingStates: Array<{ enabled: boolean; quality?: ImageSmoothingQuality }> = [];
    const ctx = {
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low' as ImageSmoothingQuality,
      setTransform: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      rotate: vi.fn(),
      drawImage: vi.fn((img: { src?: string }) => {
        if (img.src?.startsWith('/assets/pets/')) {
          smoothingStates.push({
            enabled: ctx.imageSmoothingEnabled,
            quality: ctx.imageSmoothingQuality,
          });
        }
      }),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      fillStyle: '',
    };
    const canvas = {
      clientWidth: 400,
      clientHeight: 300,
      getContext: () => ctx,
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const pet: PetEntity = {
      id: 'pet-cat',
      name: 'Miso',
      species: 'cat',
      variant: 'classic',
      palette: PET_DEFAULT_PALETTES.cat,
      mood: 'happy',
      routineState: 'idle',
      groundZ: 0,
      arcOffsetZ: 0,
      depthBaseZ: 0,
      isPerched: false,
      subAnimPhase: 0,
      facing: 'SE',
      action: 'idle',
      position: tileToWorldCenter(2, 2, 0),
      animPhaseOffset: 0,
    };
    const scene: WorldSceneState = {
      hubId: 'pet-smooth-test',
      renderMode: 'modular_grid',
      gridWidth: 6,
      gridHeight: 6,
      floorHeightmap: Array.from({ length: 6 }, () => Array(6).fill(0)),
      stairs: [],
      furniture: [],
      players: [],
      pets: [pet],
    };

    const imageLoader = vi.fn(async (src: string) => ({ src, width: 512, height: 512 }) as HTMLImageElement);
    const renderer = new IsoRenderer(canvas, scene, { imageLoader });

    // Every species' NB3 sheet is preloaded immediately during loadScene().
    const loadedUrls = imageLoader.mock.calls.map(([url]) => url);
    for (const species of ALL_SPECIES) {
      expect(loadedUrls).toContain(`/assets/pets/${species}_nb3_4x4.png`);
    }

    await Promise.resolve();
    renderer.renderFrame(16);

    expect(smoothingStates).toEqual([{ enabled: true, quality: 'high' }]);
    // Context smoothing state is cleanly restored after drawing the NB3 pet.
    expect(ctx.imageSmoothingEnabled).toBe(false);
    renderer.destroy();
  });
});
