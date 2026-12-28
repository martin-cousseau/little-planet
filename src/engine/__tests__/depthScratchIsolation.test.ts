import { describe, expect, it, vi } from 'vitest';
import { tileToWorldCenter } from '../isoMath';
import { IsoRenderer } from '../renderer';
import type { OutfitConfig, PetEntity, PlayerEntity, WorldSceneState } from '../types';

/** A depth map with a wall over its left half. Any other one is empty. */
const HALF_WALL_URL = 'half-wall.png';

/**
 * Creates a fake canvas factory whose getContext('2d') records imageData buffers
 * so we can assert that each actor drawn with 16-bit depth occlusion gets its own
 * distinct visible/occluded scratch canvases within a single renderFrame().
 *
 * Regression test for the iOS WebKit / Safari GPU-deferred drawImage bug where a
 * single shared scratch canvas caused every avatar in the frame to render as the
 * last-sorted actor (cloning outfits and mirroring walk animations).
 */
function makePixelCanvasFactory() {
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
      drawImage: vi.fn((image: { src?: string }) => {
        if (image.src !== HALF_WALL_URL) return;
        // Depth lives in R and B. A wall in front of everyone fills the left half.
        for (let o = 0; o < pixels.length; o += 4) {
          const wall = (o / 4) % width < width / 2;
          pixels.set([wall ? 255 : 0, 0, 0, 255], o);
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

describe('see-through silhouette', () => {
  const position = tileToWorldCenter(2, 2, 0);
  const actor = { id: 'actor', position, facing: 'S', action: 'idle', animPhaseOffset: 0 } as const;
  const player = (isLocal: boolean): PlayerEntity =>
    ({ ...actor, displayName: '', isLocal, velocity: { vx: 0, vy: 0 }, outfit: OUTFIT });
  const pet: PetEntity = { ...actor, name: '', species: 'cat', palette: {} };

  /** The distinct opacities of every canvas drawn for the actor, and whether it casts a shadow. */
  async function draw(actors: Pick<WorldSceneState, 'players' | 'pets'>) {
    const opacities: number[][] = [];
    const ctx = {
      setTransform: vi.fn(), translate: vi.fn(), scale: vi.fn(), fillRect: vi.fn(), save: vi.fn(),
      restore: vi.fn(), beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn(),
      createRadialGradient: () => ({ addColorStop: vi.fn() }),
      drawImage: vi.fn((image: HTMLCanvasElement) => {
        if (image.width !== 72) return;
        const { data } = image.getContext('2d')!.getImageData(0, 0, 72, 72);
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
        width: 128, height: 128, originX: 63, originY: 20, scale: 1,
        building: { left: 0, top: 0, right: 128, bottom: 128 },
      },
      ...actors,
    }, {
      imageLoader: async (src) => ({ src, width: 128, height: 128 }) as HTMLImageElement,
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
  it('uses distinct visible scratch canvases for local and partner actors in the same frame', async () => {
    const drawImageCalls: unknown[] = [];
    const textCalls: string[] = [];
    const mainCtx = {
      imageSmoothingEnabled: true,
      setTransform: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      drawImage: vi.fn((img: unknown) => {
        drawImageCalls.push(img);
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
      hubId: 'depth-test',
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
          id: 'player-a',
          displayName: 'You',
          isLocal: true,
          position: tileToWorldCenter(2, 2, 0),
          velocity: { vx: 0, vy: 0 },
          action: 'walk',
          facing: 'SE',
          animPhaseOffset: 0,
          outfit: {
            body: 'body_studio64_neutral',
            skin: 'warm-honey',
            pants: 'camel-chinos',
            shoes: 'atrium-loafers',
            top: 'denim-overshirt',
            hair: 'messy-crop',
            hat: 'beret',
          },
        },
        {
          id: 'player-b',
          displayName: 'Partner',
          isLocal: false,
          position: tileToWorldCenter(3, 3, 0),
          velocity: { vx: 0, vy: 0 },
          action: 'sleep',
          facing: 'SW',
          animPhaseOffset: 1.7,
          outfit: {
            body: 'body_studio64_neutral',
            skin: 'warm-ivory',
            pants: 'pleated-skirt',
            shoes: 'atrium-loafers',
            top: 'cream-cardigan',
            hair: 'wavy-long',
            hat: null,
          },
        },
      ],
    };

    const imageLoader = vi.fn(async (src: string) => ({ src, width: 64, height: 64 }) as HTMLImageElement);
    const renderer = new IsoRenderer(canvas, scene, {
      imageLoader,
      canvasFactory: makePixelCanvasFactory(),
    });

    renderer.renderFrame(0);
    await Promise.resolve();
    drawImageCalls.length = 0;
    textCalls.length = 0;

    renderer.renderFrame(500);

    // Filter out the plate drawImage call; remaining canvas draws are actor depth scratch canvases.
    const scratchDraws = drawImageCalls.filter(
      (img): img is { id: number; width: number; height: number } =>
        typeof img === 'object' && img !== null && 'id' in img && 'width' in img && (img as unknown as { width: number }).width === 72,
    );
    expect(scratchDraws.length).toBeGreaterThanOrEqual(2);
    const uniqueScratchIds = new Set(scratchDraws.map((c) => c.id));
    expect(uniqueScratchIds.size).toBe(scratchDraws.length);

    // Sleeping partner renders floating Zzz letters.
    expect(textCalls.some((t) => t === 'z' || t === 'Z')).toBe(true);

    renderer.destroy();
  });
});
