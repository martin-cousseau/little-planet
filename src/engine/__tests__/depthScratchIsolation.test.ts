import { describe, expect, it, vi } from 'vitest';
import { tileToWorldCenter, worldToScreen } from '../isoMath';
import { PET_DEFAULT_PALETTES, PET_NB3_CELL_WIDTH } from '../petSprites';
import { logical } from '../pixelBlock';
import { DEPTH_FOOT_BIAS, IsoRenderer } from '../renderer';
import type { OutfitConfig, PetEntity, PetSpecies, PlayerEntity, WorldSceneState } from '../types';

/** A depth map with a wall over its left half. Any other one is empty. */
const HALF_WALL_URL = 'half-wall.png';
/** A depth map simulating a mezzanine railing + overhead flag at a known foot row. */
const MEZZ_RAILING_URL = 'mezz-railing.png';
/** A depth map simulating a front wall far closer than the mezzanine railing. */
const FRONT_WALL_URL = 'front-wall.png';

/**
 * Creates a fake canvas factory whose getContext('2d') records imageData buffers
 * so we can assert that each actor drawn with 16-bit depth occlusion gets its own
 * distinct visible/occluded scratch canvases within a single renderFrame().
 *
 * Regression test for the iOS WebKit / Safari GPU-deferred drawImage bug where a
 * single shared scratch canvas caused every avatar in the frame to render as the
 * last-sorted actor (cloning outfits and mirroring walk animations).
 */
function makePixelCanvasFactory(mezzFootRow = 0) {
  let seq = 0;
  return (width: number, height: number) => {
    const id = ++seq;
    let pixels = new Uint8ClampedArray(width * height * 4);
    const ctx = {
      imageSmoothingEnabled: false,
      fillStyle: '',
      clearRect: () => {
        pixels = new Uint8ClampedArray(width * height * 4);
      },
      fillRect: (x: number, y: number, w: number, h: number) => {
        // Paint opaque pixels so drawActorWithDepth sees non-empty sprite data.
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
      drawImage: vi.fn((image: { src?: string }, _sx?: number, _sy?: number, _sw?: number, _sh?: number, dx?: number, dy?: number, dw?: number, dh?: number) => {
        if (image.src === HALF_WALL_URL) {
          // Depth lives in R and B. A wall in front of everyone fills the left half.
          for (let o = 0; o < pixels.length; o += 4) {
            const wall = (o / 4) % width < width / 2;
            pixels.set([wall ? 255 : 0, 0, 0, 255], o);
          }
        } else if (image.src === MEZZ_RAILING_URL) {
          // Railing pixels at D = floor(mezzFootRow) + 2 (within DEPTH_FOOT_BIAS) AND overhead flag G = 255.
          const d = Math.max(1, Math.floor(mezzFootRow) + 2);
          const r = (d >> 8) & 0xff;
          const b = d & 0xff;
          for (let o = 0; o < pixels.length; o += 4) {
            pixels.set([r, 255, b, 255], o);
          }
        } else if (image.src === FRONT_WALL_URL) {
          // Front wall far closer to camera: D = floor(mezzFootRow) + 40 (> DEPTH_FOOT_BIAS).
          const d = Math.max(1, Math.floor(mezzFootRow) + 40);
          const r = (d >> 8) & 0xff;
          const b = d & 0xff;
          for (let o = 0; o < pixels.length; o += 4) {
            pixels.set([r, 0, b, 255], o);
          }
        } else if (image.src?.startsWith('/assets/pets/') && dx !== undefined && dy !== undefined && dw !== undefined && dh !== undefined) {
          // Paint opaque pixels inside the NB3 pet sprite bounds so depth-compositing sees the pet.
          const x0 = Math.max(0, Math.floor(dx + dw * 0.25));
          const y0 = Math.max(0, Math.floor(dy + dh * 0.25));
          const x1 = Math.min(width, Math.ceil(dx + dw * 0.75));
          const y1 = Math.min(height, Math.ceil(dy + dh * 0.9));
          for (let py = y0; py < y1; py++) {
            for (let px = x0; px < x1; px++) {
              const o = (py * width + px) * 4;
              pixels[o] = 200;
              pixels[o + 1] = 150;
              pixels[o + 2] = 120;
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
      scale: vi.fn(),
      createLinearGradient: () => ({ addColorStop: vi.fn() }),
    };
    return {
      id,
      width,
      height,
      getContext: () => ctx,
    } as unknown as HTMLCanvasElement;
  };
}

const OUTFIT: OutfitConfig = {
  body: 'body_studio64_neutral', skin: 'warm-honey', pants: 'camel-chinos', shoes: 'atrium-loafers',
  top: 'denim-overshirt', hair: 'messy-crop', hat: null,
};

function makePet(
  id: string,
  species: PetSpecies,
  overrides: Partial<PetEntity> = {},
): PetEntity {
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
    facing: 'S',
    action: 'idle',
    animPhaseOffset: 0,
    ...overrides,
  };
}

describe('see-through silhouette', () => {
  const position = tileToWorldCenter(2, 2, 0);
  const actor = { id: 'actor', position, facing: 'S', action: 'idle', animPhaseOffset: 0 } as const;
  const player = (isLocal: boolean): PlayerEntity =>
    ({ ...actor, displayName: '', isLocal, velocity: { vx: 0, vy: 0 }, outfit: OUTFIT });
  const pet = makePet('actor', 'cat', { position });

  /** The distinct opacities of every scratch canvas drawn for the actor, and whether it casts a shadow. */
  async function draw(actors: Pick<WorldSceneState, 'players' | 'pets'>) {
    const opacities: number[][] = [];
    const ctx = {
      setTransform: vi.fn(), translate: vi.fn(), scale: vi.fn(), fillRect: vi.fn(), save: vi.fn(),
      restore: vi.fn(), rotate: vi.fn(), beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn(),
      createRadialGradient: () => ({ addColorStop: vi.fn() }),
      drawImage: vi.fn((image: HTMLCanvasElement) => {
        if (image.width !== 72 && image.width !== PET_NB3_CELL_WIDTH) return;
        const { data } = image.getContext('2d')!.getImageData(0, 0, image.width, image.height);
        opacities.push([...new Set(data.filter((_, i) => i % 4 === 3))].filter(Boolean));
      }),
    };
    const canvas = {
      clientWidth: 400, clientHeight: 300, getContext: () => ctx,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    } as unknown as HTMLCanvasElement;
    const renderer = new IsoRenderer(canvas, {
      hubId: 'silhouette', renderMode: 'shell_hybrid', gridWidth: 6, gridHeight: 6,
      floorHeightmap: [], stairs: [], furniture: [], cleanPlateUrl: 'plate.png', depthMapUrl: HALF_WALL_URL,
      plate: {
        width: 160, height: 160, originX: 79, originY: 20, scale: 1,
        building: { left: 0, top: 0, right: 160, bottom: 160 },
      },
      ...actors,
    }, {
      imageLoader: async (src) => ({ src, width: 160, height: 160 }) as HTMLImageElement,
      canvasFactory: makePixelCanvasFactory(),
    });
    renderer.renderFrame(0);
    await Promise.resolve();
    opacities.length = 0;
    ctx.fill.mockClear();
    renderer.renderFrame(16);
    renderer.destroy();
    return { opacities, shadows: ctx.fill.mock.calls.length };
  }

  it('shines through a wall for the local player only', async () => {
    const translucent = Math.round(255 * 0.35);
    expect(await draw({ players: [player(true)], pets: [] })).toEqual({ opacities: [[255], [translucent]], shadows: 1 });
  });

  it.each([
    ['the partner', { players: [player(false)], pets: [] }],
    ['a pet', { players: [], pets: [pet] }],
  ])('leaves the hidden part of %s out, shadow included', async (_, actors) => {
    expect(await draw(actors)).toEqual({ opacities: [[255]], shadows: 0 });
  });
});

describe('IsoRenderer depth scratch isolation & sleep Zzz', () => {
  it('uses distinct scratch canvases for local, partner, and multiple pets (including same species) and only draws silhouette for local', async () => {
    const drawImageCalls: Array<{ id?: number; width?: number; height?: number; getContext?: () => { getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray } } }> = [];
    const textCalls: string[] = [];
    const mainCtx = {
      imageSmoothingEnabled: true,
      setTransform: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      rotate: vi.fn(),
      drawImage: vi.fn((img: unknown) => {
        drawImageCalls.push(img as (typeof drawImageCalls)[number]);
      }),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      ellipse: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      strokeText: vi.fn((text: string) => textCalls.push(text)),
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
      hubId: 'depth-test-multi',
      renderMode: 'shell_hybrid',
      gridWidth: 6,
      gridHeight: 6,
      floorHeightmap: Array.from({ length: 6 }, () => Array(6).fill(0)),
      stairs: [],
      furniture: [],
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
      players: [
        {
          id: 'player-a',
          displayName: 'You',
          isLocal: true,
          position: tileToWorldCenter(2, 2, 0),
          velocity: { vx: 0, vy: 0 },
          action: 'walk',
          facing: 'SE',
          animPhaseOffset: 0,
          outfit: OUTFIT,
        },
        {
          id: 'player-b',
          displayName: 'Partner',
          isLocal: false,
          position: tileToWorldCenter(2, 2, 0),
          velocity: { vx: 0, vy: 0 },
          action: 'sleep',
          facing: 'SW',
          animPhaseOffset: 1.7,
          outfit: { ...OUTFIT, pants: 'pleated-skirt', hair: 'wavy-long' },
        },
      ],
      pets: [
        makePet('cat-1', 'cat', { position: tileToWorldCenter(2, 2, 0), routineState: 'nap', action: 'sleep' }),
        makePet('cat-2', 'cat', { position: tileToWorldCenter(2, 2, 0), variant: 'tuxedo' }),
        makePet('owl-1', 'owl', { position: tileToWorldCenter(2, 2, 0) }),
      ],
    };

    const imageLoader = vi.fn(async (src: string) => ({ src, width: 160, height: 160 }) as HTMLImageElement);
    const renderer = new IsoRenderer(canvas, scene, {
      imageLoader,
      canvasFactory: makePixelCanvasFactory(),
    });

    renderer.renderFrame(0);
    await Promise.resolve();
    drawImageCalls.length = 0;
    textCalls.length = 0;

    renderer.renderFrame(500);

    const playerScratches = drawImageCalls.filter((img) => img.id !== undefined && img.width === 72);
    const petScratches = drawImageCalls.filter((img) => img.id !== undefined && img.width === PET_NB3_CELL_WIDTH);

    // Local player draws visible + occluded (2); remote partner draws visible only (1) -> 3 player scratch draws.
    expect(playerScratches).toHaveLength(3);
    // Each of the 3 pets draws visible ONLY (never occluded silhouette) -> exactly 3 distinct 64x64 scratch canvases.
    expect(petScratches).toHaveLength(3);
    const allScratchIds = new Set([...playerScratches, ...petScratches].map((c) => c.id));
    expect(allScratchIds.size).toBe(6);

    // Verify ONLY ONE translucent silhouette canvas was drawn across the entire frame (local player only).
    const translucent = Math.round(255 * 0.35);
    const silhouetteDraws = [...playerScratches, ...petScratches].filter((img) => {
      const data = img.getContext!().getImageData(0, 0, img.width!, img.height!).data;
      return data.some((val, idx) => idx % 4 === 3 && val === translucent);
    });
    expect(silhouetteDraws).toHaveLength(1);
    expect(silhouetteDraws[0]!.width).toBe(72);

    // Sleeping partner & napping cat render floating Zzz letters.
    expect(textCalls.some((t) => t === 'z' || t === 'Z')).toBe(true);

    renderer.destroy();
  });

  it('does not self-clip a perched owl on mezzanine railing (depthBaseZ + overhead) while still occluding behind a closer front wall', async () => {
    const plate = {
      width: 600,
      height: 600,
      originX: 300,
      originY: 300,
      scale: 1,
      building: { left: 0, top: 0, right: 600, bottom: 600 },
    };
    const owlPos = { x: 15.76, y: 9.0, z: 7.3 };
    const depthBaseZ = 4.899;
    const depthRefPt = worldToScreen({ x: owlPos.x, y: owlPos.y, z: depthBaseZ }, logical);
    const mezzFootRow = depthRefPt.y + plate.originY;

    async function renderOwlWithDepth(depthMapUrl: string) {
      const drawnPetScratches: number[] = [];
      const ctx = {
        imageSmoothingEnabled: true,
        setTransform: vi.fn(),
        translate: vi.fn(),
        scale: vi.fn(),
        rotate: vi.fn(),
        drawImage: vi.fn((img: { id?: number; width?: number }) => {
          if (img.id !== undefined && img.width === PET_NB3_CELL_WIDTH) drawnPetScratches.push(img.id);
        }),
        fillRect: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        createRadialGradient: () => ({ addColorStop: vi.fn() }),
      };
      const canvas = {
        clientWidth: 600,
        clientHeight: 600,
        getContext: () => ctx,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      } as unknown as HTMLCanvasElement;

      const owl = makePet('mezz-owl', 'owl', {
        position: owlPos,
        groundZ: owlPos.z,
        arcOffsetZ: 0,
        depthBaseZ,
        isPerched: true,
        routineState: 'perch',
      });
      const renderer = new IsoRenderer(
        canvas,
        {
          hubId: `owl-depth-${depthMapUrl}`,
          renderMode: 'shell_hybrid',
          gridWidth: 24,
          gridHeight: 24,
          floorHeightmap: [],
          stairs: [],
          furniture: [],
          players: [],
          pets: [owl],
          cleanPlateUrl: 'plate.png',
          depthMapUrl,
          plate,
        },
        {
          imageLoader: async (src) => ({ src, width: plate.width, height: plate.height }) as HTMLImageElement,
          canvasFactory: makePixelCanvasFactory(mezzFootRow),
        },
      );
      renderer.renderFrame(0);
      await Promise.resolve();
      drawnPetScratches.length = 0;
      renderer.renderFrame(16);
      const anchor = renderer.getPetAnchors()[0]!;
      renderer.destroy();
      return { drawnCount: drawnPetScratches.length, visible: anchor.visible };
    }

    // Railing pixels at D = footRow(depthBaseZ) + 2 (<= DEPTH_FOOT_BIAS = 3) with overhead=1 must NOT occlude the perched owl (z=7.3 >= 3.5).
    expect(DEPTH_FOOT_BIAS).toBe(3);
    expect(await renderOwlWithDepth(MEZZ_RAILING_URL)).toEqual({ drawnCount: 1, visible: true });

    // Front wall at D = footRow(depthBaseZ) + 40 MUST completely occlude the perched owl with zero silhouette.
    expect(await renderOwlWithDepth(FRONT_WALL_URL)).toEqual({ drawnCount: 0, visible: false });
  });
});
