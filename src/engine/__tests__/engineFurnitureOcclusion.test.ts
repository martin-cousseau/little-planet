import { describe, expect, it, vi } from 'vitest';
import {
  FURNITURE_SPRITE_SPECS,
  toEngineFurniture,
} from '@/features/build/nb3Furniture';
import { PET_DEFAULT_PALETTES } from '../petSprites';
import { IsoRenderer } from '../renderer';
import type { OutfitConfig, PetEntity, PlayerEntity, WorldSceneState } from '../types';

const OUTFIT: OutfitConfig = {
  body: 'body_studio64_neutral',
  skin: 'warm-honey',
  pants: 'camel-chinos',
  shoes: 'atrium-loafers',
  top: 'denim-overshirt',
  hair: 'messy-crop',
  hat: null,
};

function makePlayer(id: string, x: number, y: number, isLocal = true): PlayerEntity {
  return {
    id,
    displayName: isLocal ? 'You' : 'Partner',
    isLocal,
    position: { x, y, z: 0 },
    velocity: { vx: 0, vy: 0 },
    action: 'idle',
    facing: 'SE',
    animPhaseOffset: 0,
    outfit: OUTFIT,
  };
}

function makePet(id: string, x: number, y: number): PetEntity {
  return {
    id,
    name: id,
    species: 'cat',
    variant: 'classic',
    palette: PET_DEFAULT_PALETTES.cat,
    mood: 'happy',
    routineState: 'idle',
    groundZ: 0,
    arcOffsetZ: 0,
    isPerched: false,
    subAnimPhase: 0,
    position: { x, y, z: 0 },
    facing: 'SE',
    action: 'idle',
    animPhaseOffset: 0,
  };
}

function makeDirectContext(events: Array<{ kind: string; src?: string; id?: number; width?: number; height?: number }>) {
  const ctx = {
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low' as ImageSmoothingQuality,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'miter',
    setTransform: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    rotate: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(() => events.push({ kind: 'shadow' })),
    createRadialGradient: () => ({ addColorStop: vi.fn() }),
    drawImage: vi.fn((img: { src?: string; id?: number; width?: number; height?: number }) => {
      events.push({ kind: 'image', src: img.src, id: img.id, width: img.width, height: img.height });
    }),
  };
  return ctx;
}

function makeFakeImageLoader() {
  return vi.fn(async (src: string) => {
    const spec = Object.values(FURNITURE_SPRITE_SPECS).find((s) => s.src === src);
    if (spec) return { src, width: spec.nativeWidth, height: spec.nativeHeight } as HTMLImageElement;
    if (src.startsWith('/assets/pets/')) return { src, width: 512, height: 512 } as HTMLImageElement;
    if (src.startsWith('/assets/characters/')) return { src, width: 288, height: 576 } as HTMLImageElement;
    return { src, width: 600, height: 600 } as HTMLImageElement;
  });
}

describe('LIT-86: engine-native placed furniture floor pass and Y-sorting', () => {
  it('loads only the placed furniture and pet PNGs and draws layer "floor" rugs strictly BEFORE shadows, players, pets, and world furniture', async () => {
    const events: Array<{ kind: string; src?: string; id?: number }> = [];
    const ctx = makeDirectContext(events);
    const canvas = {
      clientWidth: 800,
      clientHeight: 600,
      getContext: () => ctx,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const furniture = toEngineFurniture([
      { id: 'rug-1', catalog_item_id: 'lp2_round_rug', tile_x: 4, tile_y: 4, elevation: 0, rotation: 0, variant: 'oat' },
      { id: 'sofa-1', catalog_item_id: 'lp2_linen_sofa', tile_x: 4, tile_y: 4, elevation: 0, rotation: 0, variant: 'oat' },
    ]);

    const imageLoader = makeFakeImageLoader();
    const scene: WorldSceneState = {
      hubId: 'lit86-floor-pass',
      gridWidth: 12,
      gridHeight: 12,
      floorHeightmap: Array.from({ length: 12 }, () => Array(12).fill(0)),
      stairs: [],
      furniture,
      // Player & pet stand ON the rug (behind its front corner) — rug must STILL draw before them!
      players: [makePlayer('p1', 5.5, 5.5, true)],
      pets: [makePet('cat1', 5.2, 5.2)],
    };

    const renderer = new IsoRenderer(canvas, scene, { imageLoader });
    const loadedUrls = imageLoader.mock.calls.map(([u]) => u);
    expect(loadedUrls.filter((u) => u.startsWith('/assets/furniture/')).sort()).toEqual([
      '/assets/furniture/lp2_linen_sofa.png',
      '/assets/furniture/lp2_round_rug.png',
    ]);
    expect(loadedUrls.filter((u) => u.startsWith('/assets/pets/'))).toEqual(['/assets/pets/cat_nb3_4x4.png']);

    await Promise.resolve();
    events.length = 0;
    renderer.renderFrame(16);

    const rugIndex = events.findIndex((e) => e.src === '/assets/furniture/lp2_round_rug.png');
    const firstShadowIndex = events.findIndex((e) => e.kind === 'shadow');
    const sofaIndex = events.findIndex((e) => e.src === '/assets/furniture/lp2_linen_sofa.png');
    const playerIndex = events.findIndex((e) => e.src?.startsWith('/assets/characters/'));
    const petIndex = events.findIndex((e) => e.src === '/assets/pets/cat_nb3_4x4.png');

    expect(rugIndex).toBeGreaterThanOrEqual(0);
    expect(firstShadowIndex).toBeGreaterThan(rugIndex);
    expect(playerIndex).toBeGreaterThan(rugIndex);
    expect(petIndex).toBeGreaterThan(rugIndex);
    expect(sofaIndex).toBeGreaterThan(rugIndex);

    renderer.destroy();
  });

  it('Y-sorts layer "world" placed furniture relative to players, pets, and stacked props', async () => {
    const events: Array<{ kind: string; src?: string }> = [];
    const ctx = makeDirectContext(events);
    const canvas = {
      clientWidth: 800,
      clientHeight: 600,
      getContext: () => ctx,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const furniture = toEngineFurniture([
      // Sofa occupies x=[5..9], y=[5..7]
      { id: 'sofa', catalog_item_id: 'lp2_linen_sofa', tile_x: 5, tile_y: 5, elevation: 0, rotation: 0, variant: 'oat' },
      // Coffee table at x=[2..4], y=[5..7], with table lamp stacked on top at z=0.95
      { id: 'table', catalog_item_id: 'lp2_round_coffee_table', tile_x: 2, tile_y: 5, elevation: 0, rotation: 0, variant: 'oak' },
      { id: 'lamp', catalog_item_id: 'lp2_table_lamp', tile_x: 2, tile_y: 5, elevation: 0.95, rotation: 0, variant: 'oat' },
    ]);

    const baseScene: WorldSceneState = {
      hubId: 'lit86-ysort',
      gridWidth: 14,
      gridHeight: 14,
      floorHeightmap: Array.from({ length: 14 }, () => Array(14).fill(0)),
      stairs: [],
      furniture,
      // Local player stands BEHIND sofa (y=4.4); pet stands IN FRONT of sofa (y=7.6)
      players: [makePlayer('local', 7.0, 4.4, true)],
      pets: [makePet('front-cat', 7.0, 7.6)],
    };

    const renderer = new IsoRenderer(canvas, baseScene, { imageLoader: makeFakeImageLoader() });
    await Promise.resolve();
    events.length = 0;
    renderer.renderFrame(16);

    const playerBehindIdx = events.findIndex((e) => e.src?.startsWith('/assets/characters/'));
    const sofaIdx = events.findIndex((e) => e.src === '/assets/furniture/lp2_linen_sofa.png');
    const petFrontIdx = events.findIndex((e) => e.src === '/assets/pets/cat_nb3_4x4.png');
    const tableIdx = events.findIndex((e) => e.src === '/assets/furniture/lp2_round_coffee_table.png');
    const lampIdx = events.findIndex((e) => e.src === '/assets/furniture/lp2_table_lamp.png');

    // Back player draws BEFORE sofa; front pet draws AFTER sofa.
    expect(playerBehindIdx).toBeGreaterThanOrEqual(0);
    expect(sofaIdx).toBeGreaterThan(playerBehindIdx);
    expect(petFrontIdx).toBeGreaterThan(sofaIdx);
    // Stacked table lamp draws AFTER its supporting coffee table.
    expect(tableIdx).toBeGreaterThanOrEqual(0);
    expect(lampIdx).toBeGreaterThan(tableIdx);

    // Swap positions: pet BEHIND sofa (y=4.4), player IN FRONT of sofa (y=7.6).
    renderer.setScene({
      ...baseScene,
      players: [makePlayer('local', 7.0, 7.6, true)],
      pets: [makePet('back-cat', 7.0, 4.4)],
    });
    events.length = 0;
    renderer.renderFrame(32);

    const petBehindIdx = events.findIndex((e) => e.src === '/assets/pets/cat_nb3_4x4.png');
    const sofaIdx2 = events.findIndex((e) => e.src === '/assets/furniture/lp2_linen_sofa.png');
    const playerFrontIdx = events.findIndex((e) => e.src?.startsWith('/assets/characters/'));

    expect(petBehindIdx).toBeGreaterThanOrEqual(0);
    expect(sofaIdx2).toBeGreaterThan(petBehindIdx);
    expect(playerFrontIdx).toBeGreaterThan(sofaIdx2);

    renderer.destroy();
  });
});
