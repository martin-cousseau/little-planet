import { describe, expect, it } from 'vitest';
import {
  isValidPetNb3Sheet,
  PET_DEFAULT_PALETTES,
  PET_NB3_CELL_HEIGHT,
  PET_NB3_CELL_WIDTH,
  PET_NB3_FOOT_X,
  PET_NB3_FOOT_Y,
  PET_NB3_SHEET_COLS,
  PET_NB3_SHEET_ROWS,
  PET_SPRITE_MANIFEST,
  petNb3SheetCell,
  resolvePetSheetUrl,
} from '../petSprites';
import type { Direction8, PetRoutineState, PetSpecies } from '../types';

const ALL_SPECIES: PetSpecies[] = ['cat', 'dog', 'bunny', 'fox', 'shiba', 'owl'];
const ALL_DIRS: Direction8[] = ['S', 'SE', 'E', 'NE', 'N', 'NW', 'W', 'SW'];
const ALL_ROUTINES: PetRoutineState[] = [
  'idle', 'walk', 'prowl', 'trot', 'nap', 'groom', 'hop',
  'twitch', 'flutter', 'perch', 'greet', 'dart', 'loved', 'dying',
];

describe('quad_pet_64 sprite manifest & cell mapping', () => {
  it('defines manifest entries and default palettes for all 6 species with null sheet URLs by default', () => {
    expect([PET_NB3_CELL_WIDTH, PET_NB3_CELL_HEIGHT, PET_NB3_SHEET_COLS, PET_NB3_SHEET_ROWS]).toEqual([64, 64, 4, 4]);
    expect([PET_NB3_FOOT_X, PET_NB3_FOOT_Y]).toEqual([32, 58]);

    for (const species of ALL_SPECIES) {
      const spec = PET_SPRITE_MANIFEST[species];
      expect(spec.species).toBe(species);
      expect(spec.renderScale).toBeGreaterThan(0.8);
      expect(spec.shadowRadiusX).toBeGreaterThan(10);
      // Pending NB3 sheets resolve to null so IsoRenderer never triggers 404 requests.
      expect(resolvePetSheetUrl(species, 'classic')).toBeNull();
      expect(resolvePetSheetUrl(species, 'unknown-variant')).toBeNull();

      const palette = PET_DEFAULT_PALETTES[species];
      expect(palette.fur).toMatch(/^#[0-9a-f]{6}$/i);
      expect(palette.shade).toMatch(/^#[0-9a-f]{6}$/i);
      expect(palette.bib).toMatch(/^#[0-9a-f]{6}$/i);
      expect(palette.accent).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it('validates 256x256 quad_pet_64 sprite sheet dimensions', () => {
    expect(isValidPetNb3Sheet(null)).toBe(false);
    expect(isValidPetNb3Sheet(undefined)).toBe(false);
    expect(isValidPetNb3Sheet({ width: 128, height: 128 } as HTMLImageElement)).toBe(false);
    expect(isValidPetNb3Sheet({ width: 256, height: 192 } as HTMLImageElement)).toBe(false);
    expect(isValidPetNb3Sheet({ width: 256, height: 256 } as HTMLImageElement)).toBe(true);
    expect(isValidPetNb3Sheet({ width: 512, height: 512 } as HTMLImageElement)).toBe(true);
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

  it('maps every routine state to the right pose column and pixel bounds', () => {
    // Rest / dying -> column 3
    expect(petNb3SheetCell('SE', 'nap', 1, 0.2)).toEqual({ row: 0, col: 3, x: 192, y: 0 });
    expect(petNb3SheetCell('SW', 'dying', 2, 0.8)).toEqual({ row: 1, col: 3, x: 192, y: 64 });

    // Owl flutter alternates wings-up (1) and wings-down (2) on subAnimPhase
    expect(petNb3SheetCell('NE', 'flutter', 0, 0.25)).toEqual({ row: 3, col: 1, x: 64, y: 192 });
    expect(petNb3SheetCell('NE', 'flutter', 0, 0.75)).toEqual({ row: 3, col: 2, x: 128, y: 192 });

    // Locomotion states cycle [0, 1, 0, 2]
    for (const moveState of ['walk', 'prowl', 'trot', 'hop', 'dart'] as const) {
      expect([0, 1, 2, 3].map((f) => petNb3SheetCell('SE', moveState, f, 0).col)).toEqual([0, 1, 0, 2]);
      expect(petNb3SheetCell('NW', moveState, -1, 0).col).toBe(2);
    }

    // Stationary non-nap states stay on column 0
    for (const stillState of ['idle', 'groom', 'twitch', 'perch', 'greet', 'loved'] as const) {
      expect(petNb3SheetCell('SW', stillState, 2, 0.5).col).toBe(0);
    }

    // All 8 directions x all routines stay strictly inside the 256x256 sheet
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
});
