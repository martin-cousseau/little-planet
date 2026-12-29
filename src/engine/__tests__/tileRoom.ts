import { vi } from 'vitest';
import { footprintToAABB, projectAABBToScreenBounds, tileToWorldCenter } from '../isoMath';
import type { SpriteImage } from '../paperDoll';
import { PET_DEFAULT_PALETTES } from '../petSprites';
import { logical } from '../pixelBlock';
import { IsoRenderer } from '../renderer';
import type {
  MapObjectPlacement, ModularWorldLayout, OutfitConfig, PetEntity, PetSpecies, PlayerEntity, WorldSceneState,
} from '../types';
import { createPixelCanvas, PixelCanvas, pixelImage } from './pixelCanvas';

/** A small room made of tiles, for tests that look at how it covers whoever is in it. */

export const FLOOR_URL = 'floor.webp';
export const WALL_URL = 'wall.webp';
/** Only its left half is there. The rest of the image is transparent. */
export const HALF_WALL_URL = 'half-wall.webp';
export const WALL_COLOR = [150, 20, 20, 255] as const;
export const FLOOR_COLOR = [40, 60, 120, 255] as const;
/** Behind `wallInFront`, which is centered on it on the screen. */
export const HIDDEN_TILE = tileToWorldCenter(2, 2, 0);

const SIZE = 8;

export function wallInFront(spriteUrl = WALL_URL): MapObjectPlacement {
  const aabb = footprintToAABB(4, 4, 0, { width: 3, depth: 3, height: 10 });
  const screenBounds = projectAABBToScreenBounds(aabb, logical);
  const { left, top, right, bottom } = screenBounds;
  return {
    id: 'wall', assetId: 'wall', spriteUrl, levelId: 'ground', layer: 'world', anchor: 'bottom_center',
    flipX: false, solid: true, shadow: 'none', aabb, pitch: 0, screenBounds,
    sprite: { left, top, width: right - left, height: bottom - top },
  };
}

export function tileRoom(objects: MapObjectPlacement[] = []): ModularWorldLayout {
  return {
    levels: [{
      id: 'ground', name: 'Ground', elevationM: 0, elevationSteps: 0, floorRenderLayer: 'base', shadeBelow: 0,
      tileRegions: [{ assetId: 'floor', spriteUrl: FLOOR_URL, x: 0, y: 0, width: SIZE, depth: SIZE, span: 4 }],
      inlays: [], platformFaces: [],
    }],
    stairs: [], slabs: [], objects, backdropColor: '#101010',
    bounds: { left: -SIZE * 32 - 4, right: SIZE * 32 + 4, top: -200, bottom: SIZE * 32 + 4 },
    requiredUrls: [FLOOR_URL, ...new Set(objects.map(object => object.spriteUrl))],
    underHeightmap: Array.from({ length: SIZE }, () => Array<number>(SIZE).fill(NaN)),
  };
}

export function roomScene(
  objects: MapObjectPlacement[], actors: Partial<Pick<WorldSceneState, 'players' | 'pets' | 'furniture'>> = {},
): WorldSceneState {
  return {
    hubId: 'room', gridWidth: SIZE, gridHeight: SIZE, modularLayout: tileRoom(objects),
    floorHeightmap: Array.from({ length: SIZE }, () => Array<number>(SIZE).fill(0)),
    stairs: [], furniture: [], players: [], pets: [], ...actors,
  };
}

export const FURNITURE_COLORS = { left: [210, 160, 110, 255], right: [120, 90, 60, 255] } as const;
export const PET_COLOR = [30, 200, 60, 255] as const;

/** Rooms, opaque sheets for people, and pets that leave a transparent margin in every cell. */
export async function loadPixelImage(src: string): Promise<SpriteImage> {
  if (src === FLOOR_URL) return pixelImage(src, 64, 32, () => FLOOR_COLOR);
  if (src === WALL_URL) return pixelImage(src, 64, 64, () => WALL_COLOR);
  if (src === HALF_WALL_URL) return pixelImage(src, 64, 64, x => (x < 32 ? WALL_COLOR : null));
  if (src.startsWith('/assets/pets/')) {
    return pixelImage(src, 512, 512, (x, y) => (x % 128 >= 32 && x % 128 < 96 && y % 128 >= 40 ? PET_COLOR : null));
  }
  if (src.startsWith('/assets/furniture/')) {
    return pixelImage(src, 256, 256, x => (x < 128 ? FURNITURE_COLORS.left : FURNITURE_COLORS.right));
  }
  throw new Error(`No image for ${src}`);
}

export const OUTFIT: OutfitConfig = {
  body: 'body_studio64_neutral', skin: 'warm-honey', pants: 'camel-chinos', shoes: 'atrium-loafers',
  top: 'denim-overshirt', hair: 'messy-crop', hat: null,
};

export function makePlayer(isLocal: boolean, overrides: Partial<PlayerEntity> = {}): PlayerEntity {
  return {
    id: isLocal ? 'local' : 'partner', displayName: '', isLocal, position: HIDDEN_TILE,
    velocity: { vx: 0, vy: 0 }, action: 'idle', facing: 'S', animPhaseOffset: 0, outfit: OUTFIT, ...overrides,
  };
}

export function makePet(species: PetSpecies, overrides: Partial<PetEntity> = {}): PetEntity {
  const position = overrides.position ?? HIDDEN_TILE;
  return {
    id: species, name: species, species, variant: 'classic', palette: PET_DEFAULT_PALETTES[species],
    mood: 'happy', routineState: 'idle', groundZ: position.z, arcOffsetZ: 0, isPerched: false, subAnimPhase: 0,
    position, facing: 'S', action: 'idle', animPhaseOffset: 0, ...overrides,
  };
}

/** Lets every image that is being loaded arrive. */
export const arrive = () => new Promise<void>(resolve => { setTimeout(resolve, 0); });

/** A renderer with real pixels, after the room has appeared and its cache is complete. */
export async function renderRoom(scene: WorldSceneState, options: ConstructorParameters<typeof IsoRenderer>[2] = {}) {
  vi.stubGlobal('matchMedia', undefined);
  const screen = new PixelCanvas(360, 320);
  const renderer = new IsoRenderer(screen.asCanvas(), scene, {
    imageLoader: loadPixelImage, canvasFactory: createPixelCanvas, ...options,
  });
  renderer.resize(360, 320, 1);
  await arrive();
  for (let frame = 0; frame < 10; frame++) renderer.renderFrame(frame * 16);
  return { renderer, screen };
}
