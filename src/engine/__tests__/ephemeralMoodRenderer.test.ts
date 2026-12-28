import { afterEach, describe, expect, it, vi } from 'vitest';
import { tileToWorldCenter } from '../isoMath';
import { IsoRenderer } from '../renderer';
import type { OutfitConfig, PlayerEntity, WorldSceneState } from '../types';

const FULL_WALL_URL = 'full-wall-mood.png';

const OUTFIT: OutfitConfig = {
  body: 'body_studio64_neutral',
  skin: 'warm-honey',
  pants: 'camel-chinos',
  shoes: 'atrium-loafers',
  top: 'denim-overshirt',
  hair: 'messy-crop',
  hat: null,
};

function makePlayer(
  id: string,
  x: number,
  y: number,
  overrides: Partial<PlayerEntity> = {},
): PlayerEntity {
  return {
    id,
    displayName: overrides.isLocal ? 'You' : 'Partner',
    isLocal: overrides.isLocal ?? true,
    position: tileToWorldCenter(x, y, 0),
    velocity: { vx: 0, vy: 0 },
    action: 'idle',
    facing: 'SE',
    animPhaseOffset: 0,
    outfit: OUTFIT,
    ...overrides,
  };
}

function makeRendererHarness(scene: WorldSceneState, opts?: { withOccludingDepth?: boolean }) {
  const drawCalls: Array<{
    op: 'translate' | 'scale' | 'fillText' | 'drawImage' | 'arc';
    args: unknown[];
    alpha: number;
  }> = [];

  const ctx = {
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'high',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'center',
    textBaseline: 'middle',
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn((x: number, y: number) => {
      drawCalls.push({ op: 'translate', args: [x, y], alpha: ctx.globalAlpha });
    }),
    scale: vi.fn((sx: number, sy: number) => {
      drawCalls.push({ op: 'scale', args: [sx, sy], alpha: ctx.globalAlpha });
    }),
    beginPath: vi.fn(),
    arc: vi.fn((...args: unknown[]) => {
      drawCalls.push({ op: 'arc', args, alpha: ctx.globalAlpha });
    }),
    ellipse: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn((text: string, x: number, y: number) => {
      drawCalls.push({ op: 'fillText', args: [text, x, y], alpha: ctx.globalAlpha });
    }),
    drawImage: vi.fn((...args: unknown[]) => {
      drawCalls.push({ op: 'drawImage', args, alpha: ctx.globalAlpha });
    }),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
  };

  const canvas = {
    width: 640,
    height: 480,
    clientWidth: 640,
    clientHeight: 480,
    getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  } as unknown as HTMLCanvasElement;

  const canvasFactory = (width: number, height: number) => {
    let pixels = new Uint8ClampedArray(width * height * 4);
    const offCtx = {
      imageSmoothingEnabled: false,
      fillStyle: '',
      clearRect: () => {
        pixels = new Uint8ClampedArray(width * height * 4);
      },
      fillRect: (x: number, y: number, w: number, h: number) => {
        const x0 = Math.max(0, Math.floor(x));
        const y0 = Math.max(0, Math.floor(y));
        const x1 = Math.min(width, Math.ceil(x + w));
        const y1 = Math.min(height, Math.ceil(y + h));
        for (let py = y0; py < y1; py += 1) {
          for (let px = x0; px < x1; px += 1) {
            const o = (py * width + px) * 4;
            pixels[o] = 200;
            pixels[o + 1] = 150;
            pixels[o + 2] = 120;
            pixels[o + 3] = 255;
          }
        }
      },
      drawImage: vi.fn((image: { src?: string }) => {
        if (opts?.withOccludingDepth && image.src === FULL_WALL_URL) {
          for (let o = 0; o < pixels.length; o += 4) {
            pixels.set([255, 0, 255, 255], o);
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
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      createLinearGradient: () => ({ addColorStop: vi.fn() }),
    };
    return { width, height, getContext: () => offCtx } as unknown as HTMLCanvasElement;
  };

  const imageLoader = opts?.withOccludingDepth
    ? vi.fn(async (src: string) => ({ src, width: 64, height: 64 }) as HTMLImageElement)
    : undefined;

  const renderer = new IsoRenderer(canvas, scene, {
    canvasFactory,
    imageLoader,
  });

  return { renderer, ctx, drawCalls };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('IsoRenderer floating ephemeral mood pill', () => {
  it('draws floating mood badges for BOTH local player and partner and exposes 44x44 own hit-test only', () => {
    const local = makePlayer('user-a', 3, 3, {
      isLocal: true,
      ephemeralMood: { emoji: '☕', source: 'manual', kissStreak: 0, isSpicy: false },
    });
    const partner = makePlayer('user-b', 1, 1, {
      isLocal: false,
      ephemeralMood: { emoji: '🔞', source: 'kiss_streak', kissStreak: 10, isSpicy: true },
    });

    const scene: WorldSceneState = {
      hubId: 'test-room',
      renderMode: 'modular_grid',
      gridWidth: 6,
      gridHeight: 6,
      floorHeightmap: Array.from({ length: 6 }, () => Array(6).fill(0)),
      stairs: [],
      furniture: [],
      players: [local, partner],
      pets: [],
    };

    const { renderer, ctx, drawCalls } = makeRendererHarness(scene);
    renderer.renderFrame(1000);

    // Both emojis rendered (via fallback fillText when offscreen mock lacks fillText).
    const texts = drawCalls.filter((c) => c.op === 'fillText').map((c) => c.args[0]);
    expect(texts).toContain('☕');
    expect(texts).toContain('🔞');
    // Depth sort order: partner at (1,1) is behind local at (3,3), so partner badge draws first!
    expect(texts.indexOf('🔞')).toBeLessThan(texts.indexOf('☕'));

    // Crisp pixel smoothing state restored after drawing emoji badge.
    expect(ctx.imageSmoothingEnabled).toBe(false);

    // Own badge bounds exist and honor >= 44x44 CSS px touch target.
    const bounds = renderer.getOwnMoodBadgeBounds();
    expect(bounds).not.toBeNull();
    expect(bounds!.right - bounds!.left).toBeGreaterThanOrEqual(44);
    expect(bounds!.bottom - bounds!.top).toBeGreaterThanOrEqual(44);

    const center = {
      x: (bounds!.left + bounds!.right) / 2,
      y: (bounds!.top + bounds!.bottom) / 2,
    };
    expect(renderer.pickOwnMoodBadge(center)).toBe(true);
    expect(renderer.pickOwnMoodBadge({ x: 0, y: 0 })).toBe(false);

    renderer.destroy();
    expect(renderer.getOwnMoodBadgeBounds()).toBeNull();
  });

  it('shifts aside and shrinks when a speech bubble is active so it never collides with SpeechAnchor', () => {
    const local = makePlayer('user-a', 2, 2, {
      isLocal: true,
      ephemeralMood: { emoji: '🥰', source: 'kiss_streak', kissStreak: 3, isSpicy: false },
      hasActiveSpeechBubble: false,
    });
    const scene: WorldSceneState = {
      hubId: 'test-room',
      renderMode: 'modular_grid',
      gridWidth: 6,
      gridHeight: 6,
      floorHeightmap: Array.from({ length: 6 }, () => Array(6).fill(0)),
      stairs: [],
      furniture: [],
      players: [local],
      pets: [],
    };

    // Use reduced motion for deterministic zero-bob coordinates.
    vi.stubGlobal('window', {
      matchMedia: vi.fn(() => ({ matches: true })),
    });

    const { renderer, drawCalls } = makeRendererHarness(scene);
    renderer.renderFrame(1000);
    const defaultTranslate = drawCalls.filter((c) => c.op === 'translate').at(-1)!;
    const defaultScale = drawCalls.filter((c) => c.op === 'scale').at(-1)!;

    // Activate speech bubble -> badge shifts horizontally and shrinks to 0.76x below bubble tail.
    drawCalls.length = 0;
    local.hasActiveSpeechBubble = true;
    renderer.renderFrame(1500);
    const tuckedTranslate = drawCalls.filter((c) => c.op === 'translate').at(-1)!;
    const tuckedScale = drawCalls.filter((c) => c.op === 'scale').at(-1)!;

    expect(tuckedTranslate.args[0]).not.toBe(defaultTranslate.args[0]);
    expect(Number(tuckedTranslate.args[1])).toBeGreaterThan(Number(defaultTranslate.args[1]));
    expect(Number(tuckedScale.args[0])).toBeCloseTo(0.76, 2);
    expect(Number(defaultScale.args[0])).toBeCloseTo(1, 2);

    renderer.destroy();
  });

  it('respects prefers-reduced-motion: reduce (zero bob displacement across frames)', () => {
    vi.stubGlobal('window', {
      matchMedia: vi.fn(() => ({ matches: true })),
    });

    const local = makePlayer('user-a', 2, 2, {
      isLocal: true,
      ephemeralMood: { emoji: '☀️', source: 'manual', kissStreak: 0, isSpicy: false },
    });
    const scene: WorldSceneState = {
      hubId: 'test-room',
      renderMode: 'modular_grid',
      gridWidth: 6,
      gridHeight: 6,
      floorHeightmap: Array.from({ length: 6 }, () => Array(6).fill(0)),
      stairs: [],
      furniture: [],
      players: [local],
      pets: [],
    };

    const { renderer, drawCalls } = makeRendererHarness(scene);
    renderer.renderFrame(1000);
    const pos1 = drawCalls.filter((c) => c.op === 'translate').at(-1)!.args;
    drawCalls.length = 0;
    renderer.renderFrame(1800);
    const pos2 = drawCalls.filter((c) => c.op === 'translate').at(-1)!.args;

    expect(pos1).toEqual(pos2);
    renderer.destroy();
  });

  it('hides remote partner mood badge when fully occluded and dims local badge to 0.35', async () => {
    const local = makePlayer('user-a', 2, 2, {
      isLocal: true,
      ephemeralMood: { emoji: '☕', source: 'manual', kissStreak: 0, isSpicy: false },
    });
    const partner = makePlayer('user-b', 1, 1, {
      isLocal: false,
      ephemeralMood: { emoji: '💓', source: 'kiss_streak', kissStreak: 7, isSpicy: false },
    });

    const scene: WorldSceneState = {
      hubId: 'test-room',
      renderMode: 'shell_hybrid',
      cleanPlateUrl: 'plate.png',
      depthMapUrl: FULL_WALL_URL,
      plate: {
        width: 64,
        height: 64,
        originX: 32,
        originY: 32,
        scale: 4,
        building: { left: 0, top: 0, right: 64, bottom: 64 },
      },
      gridWidth: 6,
      gridHeight: 6,
      floorHeightmap: Array.from({ length: 6 }, () => Array(6).fill(0)),
      stairs: [],
      furniture: [],
      players: [local, partner],
      pets: [],
    };

    const { renderer, drawCalls } = makeRendererHarness(scene, { withOccludingDepth: true });
    // First frame kicks off image loading; flush microtasks then render with decoded depth map.
    renderer.renderFrame(0);
    await Promise.resolve();
    await Promise.resolve();
    drawCalls.length = 0;
    renderer.renderFrame(100);

    const textCalls = drawCalls.filter((c) => c.op === 'fillText');
    const localCall = textCalls.find((c) => c.args[0] === '☕');
    const partnerCall = textCalls.find((c) => c.args[0] === '💓');

    // Remote partner badge is hidden when occluded; local badge draws at 0.35 silhouette alpha.
    expect(partnerCall).toBeUndefined();
    expect(localCall).toBeDefined();
    expect(localCall!.alpha).toBeCloseTo(0.35, 2);

    renderer.destroy();
  });
});
