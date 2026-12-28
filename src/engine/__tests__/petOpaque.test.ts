import { describe, expect, it, vi } from 'vitest';
import { tileToWorldCenter } from '../isoMath';
import { PET_DEFAULT_PALETTES, PET_NB3_CELL_WIDTH, PET_NB3_SHEET_COLS, PET_NB3_SHEET_ROWS } from '../petSprites';
import { IsoRenderer } from '../renderer';
import type { OutfitConfig, PetDeathStage, PetEntity, PetSpecies, PlayerEntity, WorldSceneState } from '../types';

const HALF_WALL_URL = 'lit87-half-wall.png';
const FULL_WALL_URL = 'lit87-full-wall.png';

const OUTFIT: OutfitConfig = {
  body: 'body_studio64_neutral',
  skin: 'warm-honey',
  pants: 'camel-chinos',
  shoes: 'atrium-loafers',
  top: 'denim-overshirt',
  hair: 'messy-crop',
  hat: null,
};

function makePet(id: string, species: PetSpecies, overrides: Partial<PetEntity> = {}): PetEntity {
  const pos = overrides.position ?? tileToWorldCenter(2, 2, 0);
  return {
    id,
    name: id,
    species,
    variant: 'classic',
    palette: PET_DEFAULT_PALETTES[species],
    mood: 'happy',
    routineState: 'idle',
    groundZ: overrides.groundZ ?? pos.z,
    arcOffsetZ: overrides.arcOffsetZ ?? 0,
    depthBaseZ: overrides.depthBaseZ ?? pos.z,
    isPerched: overrides.isPerched ?? false,
    subAnimPhase: 0,
    position: pos,
    facing: 'SE',
    action: 'idle',
    animPhaseOffset: 0,
    ...overrides,
  };
}

function makePlayer(id: string, isLocal: boolean, position = tileToWorldCenter(2, 2, 0)): PlayerEntity {
  return {
    id,
    displayName: isLocal ? 'You' : 'Partner',
    isLocal,
    position,
    velocity: { vx: 0, vy: 0 },
    action: 'idle',
    facing: 'SE',
    animPhaseOffset: 0,
    outfit: OUTFIT,
  };
}

interface RecordedDraw {
  image: {
    id?: number;
    src?: string;
    width?: number;
    height?: number;
    getContext?: () => { getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray } };
  };
  globalAlpha: number;
  globalCompositeOperation: string;
  alphas: number[];
}

function makePixelCanvasFactory(onActorDraw?: (rec: { src?: string; globalAlpha: number; composite: string }) => void) {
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
            pixels[o] = 210;
            pixels[o + 1] = 155;
            pixels[o + 2] = 110;
            pixels[o + 3] = Math.round(255 * ctx.globalAlpha);
          }
        }
      },
      drawImage: vi.fn((
        image: { src?: string },
        _sx?: number,
        _sy?: number,
        _sw?: number,
        _sh?: number,
        dx?: number,
        dy?: number,
        dw?: number,
        dh?: number,
      ) => {
        onActorDraw?.({
          src: image.src,
          globalAlpha: ctx.globalAlpha,
          composite: ctx.globalCompositeOperation,
        });
        if (image.src === HALF_WALL_URL) {
          for (let o = 0; o < pixels.length; o += 4) {
            const wall = (o / 4) % width < width / 2;
            pixels.set([wall ? 255 : 0, 0, 0, 255], o);
          }
        } else if (image.src === FULL_WALL_URL) {
          for (let o = 0; o < pixels.length; o += 4) {
            pixels.set([255, 0, 255, 255], o);
          }
        } else if (
          image.src?.startsWith('/assets/pets/') &&
          dx !== undefined &&
          dy !== undefined &&
          dw !== undefined &&
          dh !== undefined
        ) {
          // Paint opaque pet body pixels modulated by ctx.globalAlpha so leaks surface in output pixels.
          const outAlpha = Math.round(255 * ctx.globalAlpha);
          const x0 = Math.max(0, Math.floor(dx + dw * 0.2));
          const y0 = Math.max(0, Math.floor(dy + dh * 0.2));
          const x1 = Math.min(width, Math.ceil(dx + dw * 0.8));
          const y1 = Math.min(height, Math.ceil(dy + dh * 0.9));
          for (let py = y0; py < y1; py++) {
            for (let px = x0; px < x1; px++) {
              const o = (py * width + px) * 4;
              pixels[o] = 225;
              pixels[o + 1] = 165;
              pixels[o + 2] = 95;
              pixels[o + 3] = outAlpha;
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
      scale: vi.fn(),
      createLinearGradient: () => ({ addColorStop: vi.fn() }),
    };
    return { id, width, height, getContext: () => ctx } as unknown as HTMLCanvasElement;
  };
}

function makeMainContext(recorded: RecordedDraw[]) {
  const stack: Array<{ globalAlpha: number; globalCompositeOperation: string }> = [];
  const ctx = {
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low' as ImageSmoothingQuality,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '',
    strokeStyle: '',
    font: '',
    lineWidth: 1,
    lineJoin: 'miter',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    setTransform: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    rotate: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    strokeText: vi.fn(),
    fillText: vi.fn(),
    createRadialGradient: () => ({ addColorStop: vi.fn() }),
    save: vi.fn(() => {
      stack.push({
        globalAlpha: ctx.globalAlpha,
        globalCompositeOperation: ctx.globalCompositeOperation,
      });
    }),
    restore: vi.fn(() => {
      const prev = stack.pop();
      if (prev) {
        ctx.globalAlpha = prev.globalAlpha;
        ctx.globalCompositeOperation = prev.globalCompositeOperation;
      }
    }),
    drawImage: vi.fn((image: RecordedDraw['image']) => {
      let alphas: number[] = [];
      if (typeof image.getContext === 'function' && image.width && image.height) {
        const data = image.getContext().getImageData(0, 0, image.width, image.height).data;
        alphas = [...new Set(data.filter((_, idx) => idx % 4 === 3))].filter(Boolean);
      }
      recorded.push({
        image,
        globalAlpha: ctx.globalAlpha,
        globalCompositeOperation: ctx.globalCompositeOperation,
        alphas,
      });
    }),
  };
  return ctx;
}

describe('LIT-87: living pets must NEVER render transparent or see-through', () => {
  it('draws pets behind an occluding depth-map wall with globalAlpha strictly 1 and ZERO silhouette while local player keeps its silhouette', async () => {
    const recorded: RecordedDraw[] = [];
    const actorDraws: Array<{ src?: string; globalAlpha: number; composite: string }> = [];
    const ctx = makeMainContext(recorded);
    const canvas = {
      clientWidth: 400,
      clientHeight: 300,
      getContext: () => ctx,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const pet = makePet('miso-cat', 'cat');
    const localPlayer = makePlayer('local-1', true);
    const partner = makePlayer('partner-1', false);

    const scene: WorldSceneState = {
      hubId: 'lit87-wall',
      renderMode: 'shell_hybrid',
      gridWidth: 6,
      gridHeight: 6,
      floorHeightmap: [],
      stairs: [],
      furniture: [],
      players: [localPlayer, partner],
      pets: [pet],
      cleanPlateUrl: 'plate.png',
      depthMapUrl: HALF_WALL_URL,
      plate: {
        width: 160,
        height: 160,
        originX: 79,
        originY: 20,
        scale: 1,
        building: { left: 0, top: 0, right: 160, bottom: 160 },
      },
    };

    const renderer = new IsoRenderer(canvas, scene, {
      imageLoader: async (src) => {
        if (src.startsWith('/assets/pets/')) {
          return {
            src,
            width: PET_NB3_CELL_WIDTH * PET_NB3_SHEET_COLS,
            height: PET_NB3_CELL_WIDTH * PET_NB3_SHEET_ROWS,
          } as HTMLImageElement;
        }
        return { src, width: 160, height: 160 } as HTMLImageElement;
      },
      canvasFactory: makePixelCanvasFactory((rec) => actorDraws.push(rec)),
    });

    renderer.renderFrame(0);
    await Promise.resolve();
    recorded.length = 0;
    actorDraws.length = 0;

    renderer.renderFrame(16);

    const petMainDraws = recorded.filter((d) => d.image.id !== undefined && d.image.width === PET_NB3_CELL_WIDTH);
    const playerMainDraws = recorded.filter((d) => d.image.id !== undefined && d.image.width === 72);
    const petActorDraws = actorDraws.filter((d) => d.src?.startsWith('/assets/pets/'));

    // 1. Pet sprite drawImage on actor scratch & main canvas uses strictly globalAlpha === 1 & source-over.
    expect(petActorDraws).toHaveLength(1);
    expect(petActorDraws[0]).toMatchObject({ globalAlpha: 1, composite: 'source-over' });
    expect(petMainDraws).toHaveLength(1);
    expect(petMainDraws[0]!.globalAlpha).toBe(1);
    expect(petMainDraws[0]!.globalCompositeOperation).toBe('source-over');

    // 2. Living pet pixels composited to main canvas keep full source alpha (255) — NEVER translucent silhouette.
    const translucent = Math.round(255 * 0.35);
    expect(petMainDraws[0]!.alphas).toEqual([255]);
    expect(petMainDraws.some((d) => d.alphas.includes(translucent))).toBe(false);

    // 3. Local player STILL gets visible (255) + translucent silhouette (89); partner gets visible (255) only.
    expect(playerMainDraws).toHaveLength(3);
    expect(playerMainDraws.filter((d) => d.alphas.includes(translucent))).toHaveLength(1);

    renderer.destroy();
  });

  it('never draws a translucent silhouette for a pet even if isLocal is adversarially set on the entity, and clips fully behind a solid wall', async () => {
    const recorded: RecordedDraw[] = [];
    const ctx = makeMainContext(recorded);
    const canvas = {
      clientWidth: 400,
      clientHeight: 300,
      getContext: () => ctx,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;

    const spoofedPet = Object.assign(makePet('spoof-dog', 'dog'), { isLocal: true }) as unknown as PetEntity;

    const renderer = new IsoRenderer(
      canvas,
      {
        hubId: 'lit87-full-wall',
        renderMode: 'shell_hybrid',
        gridWidth: 6,
        gridHeight: 6,
        floorHeightmap: [],
        stairs: [],
        furniture: [],
        players: [],
        pets: [spoofedPet],
        cleanPlateUrl: 'plate.png',
        depthMapUrl: FULL_WALL_URL,
        plate: {
          width: 160,
          height: 160,
          originX: 79,
          originY: 20,
          scale: 1,
          building: { left: 0, top: 0, right: 160, bottom: 160 },
        },
      },
      {
        imageLoader: async (src) => {
          if (src.startsWith('/assets/pets/')) {
            return { src, width: 512, height: 512 } as HTMLImageElement;
          }
          return { src, width: 160, height: 160 } as HTMLImageElement;
        },
        canvasFactory: makePixelCanvasFactory(),
      },
    );

    renderer.renderFrame(0);
    await Promise.resolve();
    recorded.length = 0;

    renderer.renderFrame(16);

    const petDraws = recorded.filter((d) => d.image.id !== undefined && d.image.width === PET_NB3_CELL_WIDTH);
    // Cleanly clipped (0 draws), NEVER a translucent ghost behind a solid wall.
    expect(petDraws).toHaveLength(0);
    renderer.destroy();
  });

  it('keeps living pets strictly opaque (globalAlpha === 1, source alpha 255) even when ctx had a leaked globalAlpha < 1 or stale deathStage beforehand', async () => {
    // Test BOTH depth-map composited path AND direct fallback path (no depth map),
    // with a mock whose restore() does NOT restore globalAlpha (simulating an unrecovered shadow/overlay leak).
    for (const withDepthMap of [true, false]) {
      const recorded: RecordedDraw[] = [];
      const ctx = {
        imageSmoothingEnabled: false,
        imageSmoothingQuality: 'low' as ImageSmoothingQuality,
        globalAlpha: 0.25,
        globalCompositeOperation: 'multiply',
        fillStyle: '',
        strokeStyle: '',
        setTransform: vi.fn(),
        translate: vi.fn(),
        scale: vi.fn(),
        rotate: vi.fn(),
        clearRect: vi.fn(),
        fillRect: vi.fn(),
        beginPath: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        createRadialGradient: () => ({ addColorStop: vi.fn() }),
        // Deliberately no-op save/restore so drawPetShadow's globalAlpha assignment leaks into the body draw if unguarded!
        save: vi.fn(),
        restore: vi.fn(),
        drawImage: vi.fn((image: RecordedDraw['image']) => {
          let alphas: number[] = [];
          if (typeof image.getContext === 'function' && image.width && image.height) {
            const data = image.getContext().getImageData(0, 0, image.width, image.height).data;
            alphas = [...new Set(data.filter((_, idx) => idx % 4 === 3))].filter(Boolean);
          }
          recorded.push({
            image,
            globalAlpha: ctx.globalAlpha,
            globalCompositeOperation: ctx.globalCompositeOperation,
            alphas,
          });
        }),
      };
      const canvas = {
        clientWidth: 400,
        clientHeight: 300,
        getContext: () => ctx,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      } as unknown as HTMLCanvasElement;

      const livingPet = makePet('leaky-bunny', 'bunny', {
        arcOffsetZ: 0.4, // forces drawPetShadow to set globalAlpha < 1 right before the pet body draw!
        deathStage: 'invalid-stale' as unknown as PetDeathStage,
      });

      const renderer = new IsoRenderer(
        canvas,
        {
          hubId: `lit87-leak-${withDepthMap}`,
          renderMode: withDepthMap ? 'shell_hybrid' : 'modular_grid',
          gridWidth: 6,
          gridHeight: 6,
          floorHeightmap: Array.from({ length: 6 }, () => Array(6).fill(0)),
          stairs: [],
          furniture: [],
          players: [],
          pets: [livingPet],
          cleanPlateUrl: withDepthMap ? 'plate.png' : undefined,
          depthMapUrl: withDepthMap ? HALF_WALL_URL : undefined,
          plate: withDepthMap
            ? {
                width: 160,
                height: 160,
                originX: 79,
                originY: 20,
                scale: 1,
                building: { left: 0, top: 0, right: 160, bottom: 160 },
              }
            : undefined,
        },
        {
          imageLoader: async (src) => {
            if (src.startsWith('/assets/pets/')) {
              return { src, width: 512, height: 512 } as HTMLImageElement;
            }
            return { src, width: 160, height: 160 } as HTMLImageElement;
          },
          canvasFactory: makePixelCanvasFactory(),
        },
      );

      renderer.renderFrame(0);
      await Promise.resolve();
      recorded.length = 0;

      // Poison ctx right before the frame too.
      ctx.globalAlpha = 0.2;
      ctx.globalCompositeOperation = 'screen';
      renderer.renderFrame(16);

      const petDraws = withDepthMap
        ? recorded.filter((d) => d.image.id !== undefined && d.image.width === PET_NB3_CELL_WIDTH)
        : recorded.filter((d) => d.image.src === '/assets/pets/bunny_nb3_4x4.png');

      expect(petDraws).toHaveLength(1);
      expect(petDraws[0]!.globalAlpha).toBe(1);
      expect(petDraws[0]!.globalCompositeOperation).toBe('source-over');
      if (withDepthMap) {
        expect(petDraws[0]!.alphas).toEqual([255]);
      }

      renderer.destroy();
    }
  });
});
