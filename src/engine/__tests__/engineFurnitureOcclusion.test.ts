import { describe, expect, it, vi } from 'vitest';
import {
  FURNITURE_NB3_PRELOAD_URLS,
  FURNITURE_SPRITE_SPECS,
  toEngineFurniture,
} from '@/features/build/nb3Furniture';
import { tileToWorldCenter } from '../isoMath';
import { PET_DEFAULT_PALETTES, PET_NB3_CELL_WIDTH } from '../petSprites';
import { IsoRenderer } from '../renderer';
import type { OutfitConfig, PetEntity, PlayerEntity, WorldSceneState } from '../types';

const HALF_WALL_URL = 'lit86-half-wall.png';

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
    depthBaseZ: 0,
    isPerched: false,
    subAnimPhase: 0,
    position: { x, y, z: 0 },
    facing: 'SE',
    action: 'idle',
    animPhaseOffset: 0,
  };
}

interface FakeCanvas {
  id: number;
  width: number;
  height: number;
  getContext: () => {
    getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray };
  };
}

function makePixelCanvasFactory(onScale?: (canvasId: number, sx: number, sy: number) => void) {
  let seq = 0;
  return (width: number, height: number) => {
    const id = ++seq;
    let pixels = new Uint8ClampedArray(width * height * 4);
    const ctx = {
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low' as ImageSmoothingQuality,
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      fillStyle: '',
      clearRect: () => {
        pixels = new Uint8ClampedArray(width * height * 4);
      },
      fillRect: (x: number, y: number, w: number, h: number) => {
        const x0 = Math.max(0, Math.floor(x));
        const y0 = Math.max(0, Math.floor(y));
        const x1 = Math.min(width, Math.ceil(x + w));
        const y1 = Math.min(height, Math.ceil(y + h));
        for (let py = y0; py < y1; py++) {
          for (let px = x0; px < x1; px++) {
            const o = (py * width + px) * 4;
            pixels[o] = 200;
            pixels[o + 1] = 150;
            pixels[o + 2] = 120;
            pixels[o + 3] = 255;
          }
        }
      },
      drawImage: vi.fn((image: { src?: string; getContext?: FakeCanvas['getContext']; width?: number; height?: number }) => {
        if (image.src === HALF_WALL_URL) {
          for (let o = 0; o < pixels.length; o += 4) {
            const wall = (o / 4) % width < width / 2;
            pixels.set([wall ? 255 : 0, 0, 0, 255], o);
          }
          return;
        }
        if (typeof image.getContext === 'function' && image.width && image.height) {
          const src = image.getContext().getImageData(0, 0, image.width, image.height).data;
          pixels = new Uint8ClampedArray(src.subarray(0, pixels.length));
          return;
        }
        if (image.src?.startsWith('/assets/furniture/') || image.src?.startsWith('/assets/pets/')) {
          // Fill solid non-neutral interior pixels so depth occlusion and variant tinting are verifiable.
          for (let py = Math.floor(height * 0.15); py < Math.ceil(height * 0.85); py++) {
            for (let px = Math.floor(width * 0.15); px < Math.ceil(width * 0.85); px++) {
              const o = (py * width + px) * 4;
              pixels[o] = 210;
              pixels[o + 1] = 160;
              pixels[o + 2] = 110;
              pixels[o + 3] = 255;
            }
          }
        }
      }),
      getImageData: () => ({ data: pixels, width, height }),
      createImageData: (w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4),
        width: w,
        height: h,
      }),
      putImageData: (img: { data: Uint8ClampedArray }) => {
        pixels = new Uint8ClampedArray(img.data);
      },
      save: vi.fn(),
      restore: vi.fn(),
      rotate: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn((sx: number, sy: number) => onScale?.(id, sx, sy)),
      createLinearGradient: () => ({ addColorStop: vi.fn() }),
    };
    return { id, width, height, getContext: () => ctx } as unknown as HTMLCanvasElement;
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

describe('LIT-86: engine-native placed furniture floor pass, Y-sorting, and 16-bit depth occlusion', () => {
  it('preloads all 24 NB3 furniture PNGs and draws layer "floor" rugs strictly BEFORE shadows, players, pets, and world furniture', async () => {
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
      renderMode: 'modular_grid',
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
    for (const url of FURNITURE_NB3_PRELOAD_URLS) {
      expect(loadedUrls).toContain(url);
    }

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
      renderMode: 'modular_grid',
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

  it('composites both floor rugs and world furniture through 16-bit depth occlusion with ZERO translucent silhouette and retains furn: scratches across frames', async () => {
    const drawnCanvases: FakeCanvas[] = [];
    const scaleCalls: Array<{ id: number; sx: number; sy: number }> = [];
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
      fill: vi.fn(),
      createRadialGradient: () => ({ addColorStop: vi.fn() }),
      drawImage: vi.fn((img: FakeCanvas) => {
        if (img.id !== undefined) drawnCanvases.push(img);
      }),
    };
    const canvas = {
      clientWidth: 600,
      clientHeight: 600,
      getContext: () => ctx,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const furniture = toEngineFurniture([
      // Floor rug straddling the half-wall depth boundary
      { id: 'rug-occ', catalog_item_id: 'lp2_round_rug', tile_x: 1, tile_y: 1, elevation: 0, rotation: 0, variant: 'oat' },
      // Rotated (mirrored, rot=1) and tinted (variant='sage') world sofa straddling the half-wall boundary
      { id: 'sofa-occ', catalog_item_id: 'lp2_linen_sofa', tile_x: 1, tile_y: 2, elevation: 0, rotation: 1, variant: 'sage' },
    ]);

    const plate = {
      width: 600,
      height: 600,
      originX: 300,
      originY: 120,
      scale: 1,
      building: { left: 0, top: 0, right: 600, bottom: 600 },
    };

    const renderer = new IsoRenderer(
      canvas,
      {
        hubId: 'lit86-depth',
        renderMode: 'shell_hybrid',
        gridWidth: 10,
        gridHeight: 10,
        floorHeightmap: [],
        stairs: [],
        furniture,
        players: [makePlayer('local', 2.5, 2.5, true)],
        pets: [makePet('cat', 2.5, 2.5)],
        cleanPlateUrl: 'plate.png',
        depthMapUrl: HALF_WALL_URL,
        plate,
      },
      {
        imageLoader: makeFakeImageLoader(),
        canvasFactory: makePixelCanvasFactory((id, sx, sy) => scaleCalls.push({ id, sx, sy })),
      },
    );

    renderer.renderFrame(0);
    await Promise.resolve();
    drawnCanvases.length = 0;

    // Frame 1: builds furn:rug-occ and furn:sofa-occ depth-clipped scratches.
    renderer.renderFrame(16);

    const rugSpec = FURNITURE_SPRITE_SPECS.lp2_round_rug!;
    const sofaSpec = FURNITURE_SPRITE_SPECS.lp2_linen_sofa!;
    const rugDraws = drawnCanvases.filter((c) => c.width === rugSpec.nativeWidth && c.height === rugSpec.nativeHeight);
    const sofaDraws = drawnCanvases.filter((c) => c.width === sofaSpec.nativeWidth && c.height === sofaSpec.nativeHeight);
    const petDraws = drawnCanvases.filter((c) => c.width === PET_NB3_CELL_WIDTH);

    // Exactly 1 visible draw each (NEVER a second translucent occluded-silhouette draw).
    expect(rugDraws).toHaveLength(1);
    expect(sofaDraws).toHaveLength(1);
    expect(petDraws).toHaveLength(1);

    const translucent = Math.round(255 * 0.35);
    for (const furnCanvas of [rugDraws[0]!, sofaDraws[0]!]) {
      const data = furnCanvas.getContext().getImageData(0, 0, furnCanvas.width, furnCanvas.height).data;
      const nonZeroAlphas = [...new Set(data.filter((_, i) => i % 4 === 3))].filter(Boolean);
      const zeroAlphaCount = data.filter((_, i) => i % 4 === 3 && data[i] === 0).length;
      // Occluded half was cleanly clipped to alpha 0, visible half stays at 255, ZERO translucent silhouette pixels.
      expect(nonZeroAlphas).toEqual([255]);
      expect(nonZeroAlphas).not.toContain(translucent);
      expect(zeroAlphaCount).toBeGreaterThan(0);
    }

    // Confirm rotation === 1 mirrored the sofa horizontally via scale(-1, 1) on its scratch canvas.
    expect(scaleCalls.some((c) => c.sx === -1 && c.sy === 1)).toBe(true);

    // Confirm the secondary 'sage' variant actually tinted the sofa RGB away from raw (210, 160, 110).
    const sofaPixels = sofaDraws[0]!.getContext().getImageData(0, 0, sofaSpec.nativeWidth, sofaSpec.nativeHeight).data;
    let sampledRgb: [number, number, number] | null = null;
    for (let o = 0; o < sofaPixels.length; o += 4) {
      if (sofaPixels[o + 3] === 255) {
        sampledRgb = [sofaPixels[o]!, sofaPixels[o + 1]!, sofaPixels[o + 2]!];
        break;
      }
    }
    expect(sampledRgb).not.toBeNull();
    expect(sampledRgb).not.toEqual([210, 160, 110]);

    // Frame 2: depthScratches cleanup must retain furn: keys (zero thrashing — exact same canvas IDs reused).
    const frame1RugId = rugDraws[0]!.id;
    const frame1SofaId = sofaDraws[0]!.id;
    drawnCanvases.length = 0;

    renderer.renderFrame(32);

    const frame2Rug = drawnCanvases.find((c) => c.width === rugSpec.nativeWidth && c.height === rugSpec.nativeHeight);
    const frame2Sofa = drawnCanvases.find((c) => c.width === sofaSpec.nativeWidth && c.height === sofaSpec.nativeHeight);
    expect(frame2Rug?.id).toBe(frame1RugId);
    expect(frame2Sofa?.id).toBe(frame1SofaId);

    // Sanity check tileToWorldCenter import used cleanly
    expect(tileToWorldCenter(1, 1).x).toBe(1.5);

    renderer.destroy();
  });
});
