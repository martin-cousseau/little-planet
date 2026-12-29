// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GLOBE_CAMERA } from '../camera';
import * as geographyModule from '../geography';
import { buildGeography } from '../geography';
import { GlobeRenderer } from '../GlobeRenderer';
import { createStarfield, renderStarfield } from '../starfield';
import { GLOBE_PALETTE, type GlobeScene } from '../types';

interface PaintLog {
  fills: string[];
  strokes: string[];
  clear: () => void;
}

function createMockCanvasContext(canvas: HTMLCanvasElement): {
  ctx: CanvasRenderingContext2D;
  paintLog: PaintLog;
} {
  const gradient = { addColorStop: vi.fn() } as unknown as CanvasGradient;
  const fills: string[] = [];
  const strokes: string[] = [];

  const ctx = {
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
    fill: vi.fn(() => {
      if (typeof ctx.fillStyle === 'string') {
        fills.push(ctx.fillStyle);
      }
    }),
    stroke: vi.fn(() => {
      if (typeof ctx.strokeStyle === 'string') {
        strokes.push(ctx.strokeStyle);
      }
    }),
    setLineDash: vi.fn(),
    fillText: vi.fn(),
    createRadialGradient: vi.fn(() => gradient),
    createLinearGradient: vi.fn(() => gradient),
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    fillStyle: '' as string | CanvasGradient | CanvasPattern,
    strokeStyle: '' as string | CanvasGradient | CanvasPattern,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '',
    textAlign: 'start',
    textBaseline: 'alphabetic',
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    paintLog: {
      fills,
      strokes,
      clear() {
        fills.length = 0;
        strokes.length = 0;
      },
    },
  };
}

function makeTestCanvas(width = 800, height = 600) {
  const canvas = document.createElement('canvas');
  const { ctx, paintLog } = createMockCanvasContext(canvas);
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
  return { canvas, ctx, paintLog };
}

function buildTwoCountryGeography() {
  return buildGeography(
    {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          id: '352',
          properties: { name: 'Synthetic Visited Land' },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [-18, -18],
                [-18, 18],
                [18, 18],
                [18, -18],
                [-18, -18],
              ],
            ],
          },
        },
        {
          type: 'Feature',
          id: '554',
          properties: { name: 'Synthetic Unvisited Neighbor' },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [24, -18],
                [24, 18],
                [52, 18],
                [52, -18],
                [24, -18],
              ],
            ],
          },
        },
      ],
    },
    '110m',
  );
}

function makePointer(
  type: string,
  init: {
    pointerId?: number;
    clientX: number;
    clientY: number;
    pointerType?: string;
    button?: number;
    buttons?: number;
  },
): PointerEvent {
  return new PointerEvent(type, {
    pointerId: init.pointerId ?? 1,
    clientX: init.clientX,
    clientY: init.clientY,
    pointerType: init.pointerType ?? 'mouse',
    button: init.button ?? 0,
    buttons: init.buttons ?? 0,
  });
}

function expectNoCountryHighlightPainted(paintLog: PaintLog) {
  expect(paintLog.fills).not.toContain(GLOBE_PALETTE.focusedCountry);
  expect(paintLog.fills).not.toContain(GLOBE_PALETTE.focusedUnvisitedCountry);
  expect(paintLog.strokes).not.toContain(GLOBE_PALETTE.focusedBorder);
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

describe('GlobeRenderer country highlighting during spin vs deliberate targeting at rest', () => {
  it('suppresses all country highlighting while auto-spinning while keeping visited base colouring', () => {
    const raf = installManualRaf();
    const { canvas, paintLog } = makeTestCanvas(800, 600);
    const onCountryFocus = vi.fn();
    const geo = buildTwoCountryGeography();

    const scene: GlobeScene = {
      visitedCountries: new Set(['IS']),
      plannedCountries: new Set(),
      markers: [],
      arcs: [],
      focusedCountryCode: null,
      selectedTripId: null,
    };

    const renderer = new GlobeRenderer(canvas, {
      camera: { centerLat: 0, centerLng: 0, zoom: 1 },
      reducedMotion: false,
      callbacks: { onCountryFocus, onMarkerSelect: vi.fn() },
    });
    renderer.resize(800, 600, 2);
    renderer.setGeography(geo);
    renderer.setScene(scene);
    renderer.start();

    paintLog.clear();

    // Advance well past old center-dwell intervals while auto-rotating across IS.
    for (let t = 50; t <= 2500; t += 50) {
      raf.flush(t);
    }

    // Mouse hover over the auto-spinning globe must not highlight either.
    canvas.dispatchEvent(makePointer('pointermove', { clientX: 400, clientY: 300, pointerType: 'mouse' }));
    raf.flush(2550);

    expect(renderer.getHighlightedCountryCode()).toBeNull();
    expect(onCountryFocus).not.toHaveBeenCalled();
    expectNoCountryHighlightPainted(paintLog);
    // Visited-country and unvisited-country data colouring remain intact.
    expect(paintLog.fills).toContain(GLOBE_PALETTE.visitedLand);
    expect(paintLog.fills).toContain(GLOBE_PALETTE.unvisitedLand);

    // Pausing auto-rotation stops the globe without spontaneously highlighting the center country.
    paintLog.clear();
    renderer.setAutoRotate(false);
    renderer.renderFrame(3000);
    expect(renderer.getHighlightedCountryCode()).toBeNull();
    expect(onCountryFocus).not.toHaveBeenCalled();
    expectNoCountryHighlightPainted(paintLog);

    renderer.destroy();
  });

  it('clears highlighting during drag and inertia, does not auto-restore at rest, and restores on deliberate desktop hover', () => {
    const raf = installManualRaf();
    let mockNow = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => mockNow);

    const { canvas, paintLog } = makeTestCanvas(800, 600);
    const onCountryFocus = vi.fn();
    const geo = buildTwoCountryGeography();

    const scene: GlobeScene = {
      visitedCountries: new Set(['IS']),
      plannedCountries: new Set(),
      markers: [],
      arcs: [],
      focusedCountryCode: null,
      selectedTripId: null,
    };

    const renderer = new GlobeRenderer(canvas, {
      camera: { centerLat: 0, centerLng: 0, zoom: 1 },
      reducedMotion: false,
      callbacks: { onCountryFocus, onMarkerSelect: vi.fn() },
    });
    renderer.resize(800, 600, 2);
    renderer.setGeography(geo);
    renderer.setScene(scene);
    renderer.setAutoRotate(false);
    renderer.start();

    // At rest, deliberate mouse hover over IS (center) highlights visited country IS once the coalesced frame flushes.
    paintLog.clear();
    canvas.dispatchEvent(makePointer('pointermove', { clientX: 400, clientY: 300, pointerType: 'mouse' }));
    raf.flush(1016);
    expect(renderer.getHighlightedCountryCode()).toBe('IS');
    expect(onCountryFocus).toHaveBeenCalledTimes(1);
    expect(onCountryFocus).toHaveBeenLastCalledWith('IS');
    expect(paintLog.fills).toContain(GLOBE_PALETTE.focusedCountry);
    expect(paintLog.strokes).toContain(GLOBE_PALETTE.focusedBorder);

    // Repeated mouse movement inside the same country emits zero extra React callbacks.
    canvas.dispatchEvent(makePointer('pointermove', { clientX: 402, clientY: 302, pointerType: 'mouse' }));
    raf.flush(1032);
    expect(onCountryFocus).toHaveBeenCalledTimes(1);

    // Start dragging -> highlight clears immediately and never paints during drag.
    paintLog.clear();
    mockNow = 1100;
    canvas.dispatchEvent(makePointer('pointerdown', { pointerId: 1, clientX: 400, clientY: 300, buttons: 1 }));
    mockNow = 1116;
    canvas.dispatchEvent(makePointer('pointermove', { pointerId: 1, clientX: 440, clientY: 300, buttons: 1 }));
    mockNow = 1132;
    canvas.dispatchEvent(makePointer('pointermove', { pointerId: 1, clientX: 495, clientY: 300, buttons: 1 }));

    expect(renderer.getHighlightedCountryCode()).toBeNull();
    expect(onCountryFocus).toHaveBeenLastCalledWith(null);
    expectNoCountryHighlightPainted(paintLog);

    // Release with flick velocity -> enters inertia; no highlighting throughout inertia,
    // even if the mouse moves across the globe during inertia.
    paintLog.clear();
    mockNow = 1140;
    canvas.dispatchEvent(makePointer('pointerup', { pointerId: 1, clientX: 495, clientY: 300, buttons: 0 }));

    let inertiaTicks = 0;
    for (let i = 0; i < 140; i += 1) {
      mockNow += 16;
      if (i === 3) {
        canvas.dispatchEvent(makePointer('pointermove', { clientX: 400, clientY: 300, pointerType: 'mouse' }));
      }
      if (raf.pendingCount() === 0) break;
      raf.flush(mockNow);
      inertiaTicks += 1;
    }

    expect(inertiaTicks).toBeGreaterThan(2);
    expect(renderer.getHighlightedCountryCode()).toBeNull();
    expectNoCountryHighlightPainted(paintLog);

    // Globe is now completely at rest after inertia settled: highlight must NOT auto-restore.
    paintLog.clear();
    mockNow += 1000;
    renderer.renderFrame(mockNow);
    expect(renderer.getHighlightedCountryCode()).toBeNull();
    expectNoCountryHighlightPainted(paintLog);

    // Re-center without animation so IS and NZ are at known screen points, still at rest, no auto-highlight.
    renderer.focusOn({ lat: 0, lng: 0 }, { animate: false, zoom: 1 });
    expect(renderer.getHighlightedCountryCode()).toBeNull();

    // Deliberate desktop hover over unvisited NZ (~38° east of prime meridian) highlights NZ.
    const { cx, cy, radius } = renderer.getViewport();
    const nzX = cx + radius * Math.sin((38 * Math.PI) / 180);
    paintLog.clear();
    canvas.dispatchEvent(makePointer('pointermove', { clientX: nzX, clientY: cy, pointerType: 'mouse' }));
    raf.flush(mockNow + 16);
    expect(renderer.getHighlightedCountryCode()).toBe('NZ');
    expect(onCountryFocus).toHaveBeenLastCalledWith('NZ');
    expect(paintLog.fills).toContain(GLOBE_PALETTE.focusedUnvisitedCountry);
    expect(paintLog.strokes).toContain(GLOBE_PALETTE.focusedBorder);

    // Leaving the canvas clears unlocked hover cleanly.
    paintLog.clear();
    canvas.dispatchEvent(new PointerEvent('pointerleave'));
    expect(renderer.getHighlightedCountryCode()).toBeNull();
    expect(onCountryFocus).toHaveBeenLastCalledWith(null);
    expectNoCountryHighlightPainted(paintLog);

    renderer.destroy();
  });

  it('supports touch tap selection during default auto-spin, ignores touch hover, and clears when auto-spin resumes', () => {
    const raf = installManualRaf();
    let mockNow = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => mockNow);

    const { canvas, paintLog } = makeTestCanvas(800, 600);
    const onCountryFocus = vi.fn();
    const geo = buildTwoCountryGeography();

    const scene: GlobeScene = {
      visitedCountries: new Set(['IS']),
      plannedCountries: new Set(),
      markers: [],
      arcs: [],
      focusedCountryCode: null,
      selectedTripId: null,
    };

    const renderer = new GlobeRenderer(canvas, {
      camera: { centerLat: 0, centerLng: 0, zoom: 1 },
      reducedMotion: false,
      callbacks: { onCountryFocus, onMarkerSelect: vi.fn() },
    });
    renderer.resize(800, 600, 2);
    renderer.setGeography(geo);
    renderer.setScene(scene);
    renderer.start();

    // Auto-spinning: zero highlight.
    mockNow = 1100;
    raf.flush(mockNow);
    expect(renderer.getHighlightedCountryCode()).toBeNull();

    // Deliberate touch tap on IS pauses auto-spin into settled-pause and selects IS.
    paintLog.clear();
    mockNow = 1200;
    canvas.dispatchEvent(
      makePointer('pointerdown', { pointerId: 10, clientX: 400, clientY: 300, pointerType: 'touch', buttons: 1 }),
    );
    mockNow = 1240;
    canvas.dispatchEvent(
      makePointer('pointerup', { pointerId: 10, clientX: 400, clientY: 300, pointerType: 'touch', buttons: 0 }),
    );

    expect(renderer.getHighlightedCountryCode()).toBe('IS');
    expect(onCountryFocus).toHaveBeenLastCalledWith('IS');
    expect(paintLog.fills).toContain(GLOBE_PALETTE.focusedCountry);
    expect(paintLog.strokes).toContain(GLOBE_PALETTE.focusedBorder);

    // Explicit tap selection remains pinned even if cursor moves away / leaves canvas
    // so users can interact with the country focus card.
    canvas.dispatchEvent(makePointer('pointermove', { clientX: 10, clientY: 10, pointerType: 'mouse' }));
    canvas.dispatchEvent(new PointerEvent('pointerleave'));
    expect(renderer.getHighlightedCountryCode()).toBe('IS');

    // Once settled-pause expires and auto-rotation resumes, highlight clears immediately.
    paintLog.clear();
    mockNow = 1240 + GLOBE_CAMERA.resumeDelayMs + 50;
    raf.flush(mockNow);
    expect(renderer.getHighlightedCountryCode()).toBeNull();
    expect(onCountryFocus).toHaveBeenLastCalledWith(null);
    expectNoCountryHighlightPainted(paintLog);

    // Pausing rotation into idle keeps highlight null; touch pointermove must never hover.
    renderer.setAutoRotate(false);
    canvas.dispatchEvent(makePointer('pointermove', { clientX: 400, clientY: 300, pointerType: 'touch' }));
    expect(renderer.getHighlightedCountryCode()).toBeNull();

    // Deliberate touch tap at rest selects IS again; tapping off-globe clears it.
    mockNow += 500;
    canvas.dispatchEvent(
      makePointer('pointerdown', { pointerId: 11, clientX: 400, clientY: 300, pointerType: 'touch', buttons: 1 }),
    );
    mockNow += 30;
    canvas.dispatchEvent(
      makePointer('pointerup', { pointerId: 11, clientX: 400, clientY: 300, pointerType: 'touch', buttons: 0 }),
    );
    expect(renderer.getHighlightedCountryCode()).toBe('IS');

    mockNow += 500;
    canvas.dispatchEvent(
      makePointer('pointerdown', { pointerId: 12, clientX: 10, clientY: 10, pointerType: 'touch', buttons: 1 }),
    );
    mockNow += 30;
    canvas.dispatchEvent(
      makePointer('pointerup', { pointerId: 12, clientX: 10, clientY: 10, pointerType: 'touch', buttons: 0 }),
    );
    expect(renderer.getHighlightedCountryCode()).toBeNull();
    expect(onCountryFocus).toHaveBeenLastCalledWith(null);

    renderer.destroy();
  });

  it('clears an active highlight immediately when toggling auto-rotate back on and does not restore on pause', () => {
    const raf = installManualRaf();
    const { canvas, paintLog } = makeTestCanvas(800, 600);
    const onCountryFocus = vi.fn();
    const geo = buildTwoCountryGeography();

    const renderer = new GlobeRenderer(canvas, {
      camera: { centerLat: 0, centerLng: 0, zoom: 1 },
      reducedMotion: false,
      callbacks: { onCountryFocus, onMarkerSelect: vi.fn() },
    });
    renderer.resize(800, 600, 2);
    renderer.setGeography(geo);
    renderer.setAutoRotate(false);
    renderer.start();

    // Hover IS at rest -> highlighted after coalesced hover frame.
    canvas.dispatchEvent(makePointer('pointermove', { clientX: 400, clientY: 300, pointerType: 'mouse' }));
    raf.flush(1016);
    expect(renderer.getHighlightedCountryCode()).toBe('IS');

    // Resume auto-rotate -> clears immediately.
    paintLog.clear();
    renderer.setAutoRotate(true);
    expect(renderer.getHighlightedCountryCode()).toBeNull();
    expect(onCountryFocus).toHaveBeenLastCalledWith(null);
    expectNoCountryHighlightPainted(paintLog);

    // Pause again -> stays cleared until deliberate targeting.
    paintLog.clear();
    renderer.setAutoRotate(false);
    renderer.renderFrame(2000);
    expect(renderer.getHighlightedCountryCode()).toBeNull();
    expectNoCountryHighlightPainted(paintLog);

    renderer.destroy();
  });

  it('hides highlights during programmatic animations and restores deliberate target on completion or reduced-motion snap', () => {
    const raf = installManualRaf();
    let mockNow = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => mockNow);

    const { canvas, paintLog } = makeTestCanvas(800, 600);
    const onCountryFocus = vi.fn();
    const geo = buildTwoCountryGeography();

    const scene: GlobeScene = {
      visitedCountries: new Set(['IS']),
      plannedCountries: new Set(),
      markers: [],
      arcs: [],
      focusedCountryCode: null,
      selectedTripId: null,
    };

    const renderer = new GlobeRenderer(canvas, {
      camera: { centerLat: 0, centerLng: 0, zoom: 1 },
      reducedMotion: false,
      callbacks: { onCountryFocus, onMarkerSelect: vi.fn() },
    });
    renderer.resize(800, 600, 2);
    renderer.setGeography(geo);
    renderer.setScene(scene);
    renderer.setAutoRotate(false);
    renderer.start();

    // 1. Select IS via tap -> IS is highlighted.
    mockNow = 1100;
    canvas.dispatchEvent(makePointer('pointerdown', { pointerId: 1, clientX: 400, clientY: 300, buttons: 1 }));
    mockNow = 1120;
    canvas.dispatchEvent(makePointer('pointerup', { pointerId: 1, clientX: 400, clientY: 300, buttons: 0 }));
    expect(renderer.getHighlightedCountryCode()).toBe('IS');
    expect(onCountryFocus).toHaveBeenLastCalledWith('IS');

    // 2. Choose NZ from stats/trip list -> programmatic animation hides previously selected IS immediately
    //    and keeps both canvas and HUD unhighlighted until the animation lands on NZ.
    paintLog.clear();
    mockNow = 1200;
    renderer.focusOn({ lat: 0, lng: 38 }, { animate: true, zoom: 1.35, countryCode: 'NZ' });
    expect(renderer.getHighlightedCountryCode()).toBeNull();
    expect(onCountryFocus).toHaveBeenLastCalledWith(null);
    expectNoCountryHighlightPainted(paintLog);

    // Mid-animation frame: still hidden.
    paintLog.clear();
    mockNow = 1500;
    raf.flush(mockNow);
    expect(renderer.getHighlightedCountryCode()).toBeNull();
    expectNoCountryHighlightPainted(paintLog);

    // Animation finishes (650ms duration): NZ highlights on canvas and notifies HUD.
    paintLog.clear();
    mockNow = 1900;
    raf.flush(mockNow);
    expect(renderer.getHighlightedCountryCode()).toBe('NZ');
    expect(onCountryFocus).toHaveBeenLastCalledWith('NZ');
    expect(paintLog.fills).toContain(GLOBE_PALETTE.focusedUnvisitedCountry);
    expect(paintLog.strokes).toContain(GLOBE_PALETTE.focusedBorder);

    // 3. Double-tap on NZ zooms smoothly: hides highlight while animating, restores NZ on completion.
    mockNow = 2000;
    canvas.dispatchEvent(makePointer('pointerdown', { pointerId: 2, clientX: 400, clientY: 300, buttons: 1 }));
    mockNow = 2020;
    canvas.dispatchEvent(makePointer('pointerup', { pointerId: 2, clientX: 400, clientY: 300, buttons: 0 }));
    paintLog.clear();
    mockNow = 2120;
    canvas.dispatchEvent(makePointer('pointerdown', { pointerId: 3, clientX: 400, clientY: 300, buttons: 1 }));
    mockNow = 2140;
    canvas.dispatchEvent(makePointer('pointerup', { pointerId: 3, clientX: 400, clientY: 300, buttons: 0 }));

    expect(renderer.getHighlightedCountryCode()).toBeNull();
    expect(onCountryFocus).toHaveBeenLastCalledWith(null);
    expectNoCountryHighlightPainted(paintLog);

    paintLog.clear();
    mockNow = 2850;
    raf.flush(mockNow);
    expect(renderer.getHighlightedCountryCode()).toBe('NZ');
    expect(onCountryFocus).toHaveBeenLastCalledWith('NZ');
    expect(paintLog.fills).toContain(GLOBE_PALETTE.focusedUnvisitedCountry);

    // 4. resetView() clears selection and stays unhighlighted both during and after animation.
    paintLog.clear();
    mockNow = 3000;
    renderer.resetView();
    expect(renderer.getHighlightedCountryCode()).toBeNull();
    expect(onCountryFocus).toHaveBeenLastCalledWith(null);
    expectNoCountryHighlightPainted(paintLog);

    paintLog.clear();
    mockNow = 3700;
    raf.flush(mockNow);
    expect(renderer.getHighlightedCountryCode()).toBeNull();
    expectNoCountryHighlightPainted(paintLog);

    // 5. Dragging mid-animation aborts the pending selection so settling does not highlight it.
    mockNow = 3800;
    renderer.focusOn({ lat: 0, lng: 0 }, { animate: true, zoom: 1.2, countryCode: 'IS' });
    expect(renderer.getHighlightedCountryCode()).toBeNull();
    mockNow = 3900;
    canvas.dispatchEvent(makePointer('pointerdown', { pointerId: 4, clientX: 400, clientY: 300, buttons: 1 }));
    mockNow = 3916;
    canvas.dispatchEvent(makePointer('pointermove', { pointerId: 4, clientX: 430, clientY: 300, buttons: 1 }));
    mockNow = 3950;
    canvas.dispatchEvent(makePointer('pointerup', { pointerId: 4, clientX: 430, clientY: 300, buttons: 0 }));
    paintLog.clear();
    mockNow = 4100;
    renderer.renderFrame(mockNow);
    expect(renderer.getHighlightedCountryCode()).toBeNull();
    expectNoCountryHighlightPainted(paintLog);

    // 6. Enabling reducedMotion mid-animation snaps camera to target and reveals the selected country immediately.
    paintLog.clear();
    mockNow = 4200;
    renderer.focusOn({ lat: 0, lng: 0 }, { animate: true, zoom: 1.35, countryCode: 'IS' });
    expect(renderer.getHighlightedCountryCode()).toBeNull();
    expectNoCountryHighlightPainted(paintLog);

    paintLog.clear();
    mockNow = 4400;
    renderer.setReducedMotion(true);
    expect(renderer.getHighlightedCountryCode()).toBe('IS');
    expect(onCountryFocus).toHaveBeenLastCalledWith('IS');
    expect(paintLog.fills).toContain(GLOBE_PALETTE.focusedCountry);
    expect(paintLog.strokes).toContain(GLOBE_PALETTE.focusedBorder);
    expect(raf.pendingCount()).toBe(0);

    renderer.destroy();
  });

  it('keeps HUD and canvas consistent when setScene passes a focused country while the globe is spinning', () => {
    installManualRaf();
    const { canvas, paintLog } = makeTestCanvas(800, 600);
    const onCountryFocus = vi.fn();
    const geo = buildTwoCountryGeography();

    const renderer = new GlobeRenderer(canvas, {
      camera: { centerLat: 0, centerLng: 0, zoom: 1 },
      reducedMotion: false,
      callbacks: { onCountryFocus, onMarkerSelect: vi.fn() },
    });
    renderer.resize(800, 600, 2);
    renderer.setGeography(geo);
    renderer.start();

    // Globe is already auto-spinning. An external scene update with focusedCountryCode: 'IS'
    // must draw zero highlight AND immediately notify onCountryFocus(null) so HUD stays consistent.
    paintLog.clear();
    renderer.setScene({
      visitedCountries: new Set(['IS']),
      plannedCountries: new Set(),
      markers: [],
      arcs: [],
      focusedCountryCode: 'IS',
      selectedTripId: null,
    });

    expect(renderer.getHighlightedCountryCode()).toBeNull();
    expectNoCountryHighlightPainted(paintLog);
    expect(onCountryFocus).toHaveBeenCalledWith(null);

    // Pausing rotation afterward must not restore the discarded external focus.
    paintLog.clear();
    renderer.setAutoRotate(false);
    renderer.renderFrame(1000);
    expect(renderer.getHighlightedCountryCode()).toBeNull();
    expectNoCountryHighlightPainted(paintLog);

    renderer.destroy();
  });

  it('coalesces rapid desktop hover moves to one per animation frame using the final pointer position', () => {
    const raf = installManualRaf();
    const { canvas } = makeTestCanvas(800, 600);
    const onCountryFocus = vi.fn();
    const geo = buildTwoCountryGeography();
    const countryAtPointSpy = vi.spyOn(geographyModule, 'countryAtPoint');

    const renderer = new GlobeRenderer(canvas, {
      camera: { centerLat: 0, centerLng: 0, zoom: 1 },
      reducedMotion: true,
      callbacks: { onCountryFocus, onMarkerSelect: vi.fn() },
    });
    renderer.resize(800, 600, 2);
    renderer.setGeography(geo);
    renderer.start();

    // Reduced motion idle: zero RAF running initially.
    expect(raf.pendingCount()).toBe(0);

    const { cx, cy, radius } = renderer.getViewport();
    const nzX = cx + radius * Math.sin((38 * Math.PI) / 180);

    // Burst of 4 pointermove events within a single frame: IS -> ocean -> IS -> NZ.
    canvas.dispatchEvent(makePointer('pointermove', { clientX: cx, clientY: cy, pointerType: 'mouse' }));
    canvas.dispatchEvent(makePointer('pointermove', { clientX: 10, clientY: 10, pointerType: 'mouse' }));
    canvas.dispatchEvent(makePointer('pointermove', { clientX: cx + 2, clientY: cy, pointerType: 'mouse' }));
    canvas.dispatchEvent(makePointer('pointermove', { clientX: nzX, clientY: cy, pointerType: 'mouse' }));

    // Coalesced into a single one-shot RAF; no synchronous hit-testing during pointermove burst.
    expect(raf.pendingCount()).toBe(1);
    expect(countryAtPointSpy).not.toHaveBeenCalled();

    // Flush the single hover frame -> evaluates once on the final position (NZ) and does not re-queue RAF.
    raf.flush(16);
    expect(countryAtPointSpy).toHaveBeenCalledTimes(1);
    expect(renderer.getHighlightedCountryCode()).toBe('NZ');
    expect(onCountryFocus).toHaveBeenCalledTimes(1);
    expect(onCountryFocus).toHaveBeenLastCalledWith('NZ');
    expect(raf.pendingCount()).toBe(0);

    // A queued hover move followed by pointerleave before the frame flushes cancels cleanly.
    countryAtPointSpy.mockClear();
    canvas.dispatchEvent(makePointer('pointermove', { clientX: cx, clientY: cy, pointerType: 'mouse' }));
    expect(raf.pendingCount()).toBe(1);
    canvas.dispatchEvent(new PointerEvent('pointerleave'));
    expect(raf.pendingCount()).toBe(0);
    expect(renderer.getHighlightedCountryCode()).toBeNull();
    expect(countryAtPointSpy).not.toHaveBeenCalled();

    renderer.destroy();
  });
});
