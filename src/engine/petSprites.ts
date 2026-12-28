import type { SpriteImage } from './paperDoll';
import type { Direction8, PetPalette, PetRoutineState, PetSpecies } from './types';

/** Standardized Gemini Nano Banana 3 4x4 pet sprite sheet geometry (128x128 cells = 512x512). */
export const PET_NB3_CELL_WIDTH = 128;
export const PET_NB3_CELL_HEIGHT = 128;
export const PET_NB3_SHEET_COLS = 4;
export const PET_NB3_SHEET_ROWS = 4;
export const PET_NB3_FOOT_X = 64;
export const PET_NB3_FOOT_Y = 116;
/** 2:1 isometric contact shadow ellipse aspect ratio. */
export const PET_SHADOW_ELLIPSE_RATIO = 0.5;

const PET_WALK_COLS = [0, 1, 0, 2] as const;

export interface PetSpriteSpec {
  species: PetSpecies;
  /** World pixels per 128px cell pixel (~56–80 world px tall vs 156 world px NB3 human avatars). */
  renderScale: number;
  /** Shadow semi-major radius in world pixels on the ground plane. */
  shadowRadiusX: number;
  /** Variant -> verified Gemini NB3 PNG URL (falls back to defaultSheetUrl when omitted). */
  sheets: Partial<Record<string, string>>;
  /** Default verified Gemini NB3 4x4 sheet URL for the species. */
  defaultSheetUrl: string | null;
}

export const PET_SPRITE_MANIFEST: Record<PetSpecies, PetSpriteSpec> = {
  cat:   { species: 'cat',   renderScale: 0.54, shadowRadiusX: 19, sheets: {}, defaultSheetUrl: '/assets/pets/cat_nb3_4x4.png' },
  dog:   { species: 'dog',   renderScale: 0.62, shadowRadiusX: 23, sheets: {}, defaultSheetUrl: '/assets/pets/dog_nb3_4x4.png' },
  shiba: { species: 'shiba', renderScale: 0.59, shadowRadiusX: 22, sheets: {}, defaultSheetUrl: '/assets/pets/shiba_nb3_4x4.png' },
  fox:   { species: 'fox',   renderScale: 0.57, shadowRadiusX: 21, sheets: {}, defaultSheetUrl: '/assets/pets/fox_nb3_4x4.png' },
  bunny: { species: 'bunny', renderScale: 0.48, shadowRadiusX: 16, sheets: {}, defaultSheetUrl: '/assets/pets/bunny_nb3_4x4.png' },
  owl:   { species: 'owl',   renderScale: 0.51, shadowRadiusX: 17, sheets: {}, defaultSheetUrl: '/assets/pets/owl_nb3_4x4.png' },
};

/** All default Gemini NB3 pet sprite sheet URLs to preload on scene load. */
export const PET_NB3_PRELOAD_URLS: readonly string[] = Object.values(PET_SPRITE_MANIFEST)
  .map((spec) => spec.defaultSheetUrl)
  .filter((url): url is string => url !== null);

/** Default classic coat palettes for pure engine rendering when no coat override is given. */
export const PET_DEFAULT_PALETTES: Record<PetSpecies, PetPalette> = {
  cat:   { fur: '#e8a765', shade: '#c98647', bib: '#fbecd4', accent: '#c67c3d' },
  dog:   { fur: '#e3b778', shade: '#c3945a', bib: '#fbeed8', accent: '#c08a4c' },
  bunny: { fur: '#efe2cd', shade: '#d3c1a6', bib: '#fffaf0', accent: '#dcc9ac' },
  fox:   { fur: '#dd7f4a', shade: '#b86236', bib: '#fdf0df', accent: '#5a3a30' },
  shiba: { fur: '#d9955a', shade: '#b87542', bib: '#fdf1de', accent: '#d9955a' },
  owl:   { fur: '#a97c58', shade: '#875f42', bib: '#f6e6cd', accent: '#c79a6e' },
};

/** Returns a verified Gemini NB3 PNG sheet URL if registered, or null so procedural fallback runs with zero 404s. */
export function resolvePetSheetUrl(species: PetSpecies, variant: string): string | null {
  const spec = PET_SPRITE_MANIFEST[species];
  return spec.sheets[variant] ?? spec.defaultSheetUrl ?? null;
}

/** Validates that a loaded image covers a complete 4x4 NB3 pet sprite sheet (512x512). */
export function isValidPetNb3Sheet(image: SpriteImage | null | undefined): image is SpriteImage {
  return (
    !!image &&
    image.width >= PET_NB3_CELL_WIDTH * PET_NB3_SHEET_COLS &&
    image.height >= PET_NB3_CELL_HEIGHT * PET_NB3_SHEET_ROWS
  );
}

/**
 * Resolves the 4x4 NB3 pet sheet cell (128x128 per cell) for an 8-direction facing and routine state:
 * - Row 0: Front-right (SE / E / S)
 * - Row 1: Front-left  (SW / W)
 * - Row 2: Back-left   (NW / N)
 * - Row 3: Back-right  (NE)
 * - Col 0: Idle / perched
 * - Col 1: Move A (stride A / owl wings up)
 * - Col 2: Move B (stride B / owl wings down)
 * - Col 3: Rest / special (curled nap / dying collapse / tucked perch rest)
 */
export function petNb3SheetCell(
  facing: Direction8,
  routineState: PetRoutineState,
  walkFrame: number,
  subAnimPhase: number,
): { row: number; col: number; x: number; y: number } {
  let row = 0;
  if (facing === 'SW' || facing === 'W') row = 1;
  else if (facing === 'NW' || facing === 'N') row = 2;
  else if (facing === 'NE') row = 3;

  let col = 0;
  if (routineState === 'nap' || routineState === 'dying') {
    col = 3;
  } else if (routineState === 'flutter') {
    const phase = ((subAnimPhase % 1) + 1) % 1;
    col = phase < 0.5 ? 1 : 2;
  } else if (
    routineState === 'walk' ||
    routineState === 'prowl' ||
    routineState === 'trot' ||
    routineState === 'hop' ||
    routineState === 'dart'
  ) {
    col = PET_WALK_COLS[((Math.floor(walkFrame) % 4) + 4) % 4]!;
  }

  return {
    row,
    col,
    x: col * PET_NB3_CELL_WIDTH,
    y: row * PET_NB3_CELL_HEIGHT,
  };
}
