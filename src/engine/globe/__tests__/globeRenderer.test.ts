// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildGeography } from '../geography';
import { GlobeRenderer } from '../GlobeRenderer';
import { createStarfield, renderStarfield } from '../starfield';
import type { GlobeScene } from '../types';

function createMockCanvasContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const gradient = { addColorStop: vi.fn() } as unknown as CanvasGradient;
  return {
    canvas,
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arc: vi.fn(),
    clip: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    setLineDash: vi.fn(),
    fillText: vi.fn(),
    createRadialGradient: vi.fn(() => gradient),
    createLinearGradient: vi.fn(() => gradient),
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '',
    textAlign: 'start',
    textBaseline: 'alphabetic',
  } as unknown as CanvasRenderingContext2D;
}

function makeTestCanvas(width = 800, height = 600) {
  const canvas = document.createElement('canvas');
  const ctx = createMockCanvasContext(canvas);
  vi.spyOn(canvas, 'getContext').mockReturnValue(ctx);
  vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    width,
    height,
    right: width,
    bottom: height,
    toJSON: () => ({}),
  } as DOMRect);
  return { canvas, ctx };
}

function installManualRaf() {
  let nextId = 0;
  const scheduled = new Map<number, FrameRequestCallback>();

  const rafSpy = vi.fn((cb: FrameRequestCallback) => {
    const id = ++nextId;
    scheduled.set(id, cb);
    return id;
  });
  const cafSpy = vi.fn((id: number) => {
    scheduled.delete(id);
  });

  vi.stubGlobal('requestAnimationFrame', rafSpy);
  vi.stubGlobal('cancelAnimationFrame', cafSpy);

  return {
    rafSpy,
    cafSpy,
    pendingCount: () => scheduled.size,
    flush(nowMs: number) {
      const entries = [...scheduled.entries()];
      scheduled.clear();
      for (const [, cb] of entries) {
        cb(nowMs);
      }
    },
  };
}

function setDocumentVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  });
  document.dispatchEvent(new Event('visibilitychange'));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setDocumentVisibility('visible');
});

describe('GlobeRenderer lifecycle, DPR, visibility, reduced motion, and engine purity', () => {
  it('enforces pure TypeScript engine boundary (no React, Zustand, Supabase, or app HTTP imports)', () => {
    const engineDir = path.resolve(process.cwd(), 'src/engine/globe');
    const files = readdirSync(engineDir).filter((name) => name.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(9);

    const forbidden = [
      /from\s+['"]react['"]/,
      /from\s+['"]zustand/,
      /from\s+['"]@supabase/,
      /from\s+['"]@\/lib\/supabase/,
      /from\s+['"]@\/store/,
      /\/api\//,
    ];

    for (const file of files) {
      const source = readFileSync(path.join(engineDir, file), 'utf8');
      for (const pattern of forbidden) {
        expect(source, `${file} must not match ${pattern}`).not.toMatch(pattern);
      }
    }
  });

  it('sizes backing store with pixel-budgeted DPR and resizes cleanly', () => {
    const { canvas, ctx } = makeTestCanvas(800, 600);
    const renderer = new GlobeRenderer(canvas, {
      callbacks: { onCountryFocus: vi.fn(), onMarkerSelect: vi.fn() },
    });

    renderer.resize(800, 600, 2);
    expect(canvas.width).toBe(1600);
    expect(canvas.height).toBe(1200);
    expect(ctx.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, 0, 0);

    // Compact portrait high-DPR stays within 3M pixel budget.
    renderer.resize(402, 874, 3);
    expect(canvas.width * canvas.height).toBeLessThanOrEqual(3_050_000);
    expect(renderer.getViewport().cx).toBe(201);
    expect(renderer.getViewport().cy).toBe(437);

    renderer.destroy();
  });

  it('owns RAF lifecycle cleanly, stops on hidden visibility, and runs zero RAF under reduced motion', () => {
    const raf = installManualRaf();
    const { canvas } = makeTestCanvas(800, 600);

    const renderer = new GlobeRenderer(canvas, {
      callbacks: { onCountryFocus: vi.fn(), onMarkerSelect: vi.fn() },
      reducedMotion: false,
    });
    renderer.resize(800, 600, 2);
    renderer.start();

    expect(raf.pendingCount()).toBe(1);
    const lngStart = renderer.getCamera().centerLng;
    raf.flush(100);
    raf.flush(150);
    expect(renderer.getCamera().centerLng).not.toBe(lngStart);

    // Hiding document cancels RAF immediately -> zero frames while hidden.
    setDocumentVisibility('hidden');
    expect(raf.pendingCount()).toBe(0);
    expect(raf.cafSpy).toHaveBeenCalled();

    // Returning to visible resumes animation.
    setDocumentVisibility('visible');
    expect(raf.pendingCount()).toBe(1);

    // Enabling reduced motion cancels continuous RAF.
    renderer.setReducedMotion(true);
    expect(raf.pendingCount()).toBe(0);

    renderer.stop();
    renderer.destroy();
  });

  it('starts with zero continuous RAF frames when initialized with reducedMotion: true', () => {
    const raf = installManualRaf();
    const { canvas } = makeTestCanvas(800, 600);

    const renderer = new GlobeRenderer(canvas, {
      callbacks: { onCountryFocus: vi.fn(), onMarkerSelect: vi.fn() },
      reducedMotion: true,
    });
    renderer.resize(800, 600, 2);
    renderer.start();

    expect(raf.rafSpy).not.toHaveBeenCalled();
    expect(raf.pendingCount()).toBe(0);

    renderer.destroy();
  });

  it('is safe under React Strict Mode remounts and idempotent destroy()', () => {
    const raf = installManualRaf();
    const { canvas } = makeTestCanvas(800, 600);
    const removeSpy = vi.spyOn(canvas, 'removeEventListener');

    // Simulate Strict Mode mount -> destroy -> remount -> destroy.
    const first = new GlobeRenderer(canvas, {
      callbacks: { onCountryFocus: vi.fn(), onMarkerSelect: vi.fn() },
    });
    first.resize(800, 600, 2);
    first.start();
    expect(raf.pendingCount()).toBe(1);

    first.destroy();
    expect(raf.pendingCount()).toBe(0);
    // Second destroy call is strictly idempotent.
    expect(() => first.destroy()).not.toThrow();
    const removedCountAfterFirst = removeSpy.mock.calls.length;
    expect(removedCountAfterFirst).toBeGreaterThan(0);

    // Calling methods after destroy is a safe no-op.
    expect(() => first.resize(400, 400, 1)).not.toThrow();
    expect(() => first.renderFrame(999)).not.toThrow();
    expect(raf.pendingCount()).toBe(0);

    const second = new GlobeRenderer(canvas, {
      callbacks: { onCountryFocus: vi.fn(), onMarkerSelect: vi.fn() },
    });
    second.resize(800, 600, 2);
    second.start();
    expect(raf.pendingCount()).toBe(1);
    second.destroy();
    expect(raf.pendingCount()).toBe(0);
  });

  it('handles marker tap selection, country tap focus, and keyboard navigation', () => {
    installManualRaf();
    const { canvas } = makeTestCanvas(800, 600);
    const onCountryFocus = vi.fn();
    const onMarkerSelect = vi.fn();

    const syntheticGeo = buildGeography(
      {
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            id: '352',
            properties: { name: 'Synthetic Land' },
            geometry: {
              type: 'Polygon',
              coordinates: [
                [
                  [-20, -20],
                  [-20, 20],
                  [20, 20],
                  [20, -20],
                  [-20, -20],
                ],
              ],
            },
          },
        ],
      },
      '110m',
    );

    const scene: GlobeScene = {
      visitedCountries: new Set(['IS']),
      plannedCountries: new Set(['NZ']),
      markers: [
        {
          id: 'trip-center',
          position: { lat: 0, lng: 0 },
          countryCode: 'IS',
          status: 'active',
          archived: false,
        },
      ],
      arcs: [
        {
          id: 'arc-1',
          fromId: 'trip-center',
          toId: 'trip-east',
          from: { lat: 0, lng: 0 },
          to: { lat: 10, lng: 25 },
          planned: false,
        },
      ],
      focusedCountryCode: null,
      selectedTripId: null,
    };

    const renderer = new GlobeRenderer(canvas, {
      camera: { centerLat: 0, centerLng: 0, zoom: 1 },
      reducedMotion: true,
      callbacks: { onCountryFocus, onMarkerSelect },
    });
    renderer.resize(800, 600, 2);
    renderer.setGeography(syntheticGeo);
    renderer.setScene(scene);
    renderer.start();

    // Tap directly on the center marker -> triggers onMarkerSelect.
    canvas.dispatchEvent(
      new PointerEvent('pointerdown', { pointerId: 1, clientX: 400, clientY: 300, button: 0 }),
    );
    canvas.dispatchEvent(
      new PointerEvent('pointerup', { pointerId: 1, clientX: 400, clientY: 300, button: 0 }),
    );
    expect(onMarkerSelect).toHaveBeenCalledWith(['trip-center']);

    // Tap on the synthetic country away from the marker -> locks country focus.
    canvas.dispatchEvent(
      new PointerEvent('pointerdown', { pointerId: 2, clientX: 440, clientY: 300, button: 0 }),
    );
    canvas.dispatchEvent(
      new PointerEvent('pointerup', { pointerId: 2, clientX: 440, clientY: 300, button: 0 }),
    );
    expect(onCountryFocus).toHaveBeenCalledWith('IS');

    // Keyboard '+' zooms in and 'ArrowRight' nudges longitude.
    const zoomBefore = renderer.getCamera().zoom;
    canvas.dispatchEvent(new KeyboardEvent('keydown', { key: '+' }));
    expect(renderer.getCamera().zoom).toBeGreaterThan(zoomBefore);

    const lngBefore = renderer.getCamera().centerLng;
    canvas.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(renderer.getCamera().centerLng).not.toBe(lngBefore);

    renderer.destroy();
  });

  it('generates deterministic starfields and renders to Canvas2D cleanly', () => {
    const a = createStarfield(1200, 800, 42);
    const b = createStarfield(1200, 800, 42);
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThanOrEqual(280);
    expect(a.length).toBeLessThanOrEqual(2200);

    const { canvas, ctx } = makeTestCanvas(1200, 800);
    canvas.width = 2400;
    canvas.height = 1600;
    expect(() => renderStarfield(ctx, a, 2, 1000, true)).not.toThrow();
    expect(ctx.arc).toHaveBeenCalled();
  });
});
