import { describe, expect, it, vi } from 'vitest';
import { tileToWorldCenter } from '../isoMath';
import { IsoRenderer } from '../renderer';
import type { WorldSceneState } from '../types';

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
      drawImage: vi.fn(),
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
