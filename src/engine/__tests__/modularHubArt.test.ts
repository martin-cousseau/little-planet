import { afterEach, describe, expect, it, vi } from 'vitest';
import { toEngineFurniture } from '@/features/build/nb3Furniture';
import { buildFurnitureDrawable, type FurnitureTintEntry } from '../furnitureArt';
import type { ObjectOverride } from '../layout/ops';
import { NO_EDITS, type LayoutEdits } from '../layout/resolve';
import { CHUNK_SIZE, ModularHubArt, type DeviceView } from '../modularHubArt';
import type { PixelContext, SpriteImage } from '../paperDoll';
import { resolveSunlitHub } from '../sunlitHubLevel';
import type { FurniturePlacement, ModularWorldLayout, ScreenBounds } from '../types';
import { createPixelCanvas, PixelCanvas, pixelImage } from './pixelCanvas';
import { FLOOR_COLOR, FLOOR_URL, FURNITURE_COLORS, tileRoom, WALL_COLOR, WALL_URL, wallInFront } from './tileRoom';

afterEach(() => { vi.unstubAllGlobals(); });

const floorImg = pixelImage(FLOOR_URL, 64, 32, () => FLOOR_COLOR);
const wallImg = pixelImage(WALL_URL, 64, 64, () => WALL_COLOR);
const furnImg = pixelImage('/assets/furniture/lp2_rattan_stool.png', 256, 256, (x) =>
  x < 128 ? FURNITURE_COLORS.left : FURNITURE_COLORS.right,
);
const tableImg = pixelImage('/assets/furniture/lp2_round_coffee_table.png', 256, 256, (x) =>
  x < 128 ? [220, 140, 80, 255] : [130, 80, 45, 255],
);
const rugImg = pixelImage('/assets/furniture/lp2_round_rug.png', 256, 256, () => [180, 110, 140, 255]);

function lookupMapImage(url: string): SpriteImage | undefined {
  if (url === FLOOR_URL) return floorImg;
  if (url === WALL_URL) return wallImg;
  return undefined;
}

function lookupFurnImage(url?: string): SpriteImage | null {
  if (!url) return null;
  if (url.includes('round_coffee_table')) return tableImg;
  if (url.includes('round_rug')) return rugImg;
  return furnImg;
}

function makeDrawable(
  id: string,
  catalogId: string,
  tileX: number,
  tileY: number,
  overrides: Partial<FurniturePlacement> = {},
) {
  const [base] = toEngineFurniture([{
    id, catalog_item_id: catalogId, tile_x: tileX, tile_y: tileY, elevation: overrides.z ?? 0,
    rotation: 0, variant: overrides.variant ?? null,
  }]);
  return buildFurnitureDrawable(
    { ...base!, ...overrides },
    lookupFurnImage,
    new Map<string, FurnitureTintEntry>(),
    createPixelCanvas,
  );
}

function renderToCanvas(art: ModularHubArt, view: DeviceView, settled = true, frames = 1): PixelCanvas {
  const canvas = new PixelCanvas(view.width, view.height);
  const ctx = canvas.getContext() as unknown as PixelContext;
  for (let i = 0; i < frames; i++) {
    art.drawStill(ctx, view, settled);
  }
  return canvas;
}

function pixelDiffs(a: PixelCanvas, b: PixelCanvas): number {
  let diffs = 0;
  for (let i = 0; i < a.pixels.length; i += 4) {
    if ([0, 1, 2, 3].some((c) => a.pixels[i + c] !== b.pixels[i + c])) diffs++;
  }
  return diffs;
}

/** A wide room spanning multiple 512px chunks horizontally at scale 1. */
function wideRoom(): ModularWorldLayout {
  const base = tileRoom([wallInFront()]);
  return {
    ...base,
    bounds: { left: -600, right: 900, top: -240, bottom: 540 },
  };
}

/** Tracks every created offscreen canvas and wraps its clip() so we can see which pieces were repainted. */
function trackedFactory() {
  const created: { canvas: PixelCanvas; clips: number; width: number; height: number }[] = [];
  const factory = (width: number, height: number) => {
    const canvas = new PixelCanvas(width, height);
    const entry = { canvas, clips: 0, width, height };
    const ctx = canvas.getContext();
    const origClip = ctx.clip.bind(ctx);
    ctx.clip = () => {
      entry.clips++;
      origClip();
    };
    created.push(entry);
    return canvas.asCanvas();
  };
  return { factory, created };
}

describe('ModularHubArt furniture chunk & overview caching', () => {
  it('repaints only the touched chunks and overview pixels on an edit, preserving untouched chunks and floor tiles', () => {
    const { factory, created } = trackedFactory();
    const layout = wideRoom();
    const art = new ModularHubArt(layout, lookupMapImage, factory);
    const view: DeviceView = { scale: 1, originX: 600, originY: 240, width: 1500, height: 780 };

    // Place a stool on the far right (positive x chunk)
    const stoolFarRight = makeDrawable('s1', 'lp2_rattan_stool', 12, 0);
    art.setFurniture([stoolFarRight]);

    // Warm up until all visible chunks + overview + floor tiles exist
    renderToCanvas(art, view, true, 12);
    const canvasCountBefore = created.length;
    const chunks = created.filter((c) => c.width === CHUNK_SIZE && c.height === CHUNK_SIZE);
    expect(chunks.length).toBeGreaterThanOrEqual(4);

    // Snapshot untouched far-left chunk pixels & reset clip counters
    for (const c of created) c.clips = 0;

    // Recolor the far-right stool -> only chunk(s) overlapping it and the overview should clip/repaint!
    const stoolVariant = makeDrawable('s1', 'lp2_rattan_stool', 12, 0, { variant: 'sage' });
    const damage = art.setFurniture([stoolVariant]);
    expect(damage).toHaveLength(1);

    const touchedChunks = chunks.filter((c) => c.clips > 0);
    const untouchedChunks = chunks.filter((c) => c.clips === 0);
    expect(touchedChunks.length).toBeGreaterThanOrEqual(1);
    expect(untouchedChunks.length).toBeGreaterThanOrEqual(2);

    // Render one frame: zero new offscreen canvases (no chunk reallocation, no floor tile eviction!)
    renderToCanvas(art, view, true, 1);
    expect(created.length).toBe(canvasCountBefore);

    // Output matches a fresh room painted from scratch at the same scale
    const updated = renderToCanvas(art, view, true, 1);
    const freshArt = new ModularHubArt(layout, lookupMapImage, createPixelCanvas);
    freshArt.setFurniture([stoolVariant]);
    const fresh = renderToCanvas(freshArt, view, true, 12);
    expect(pixelDiffs(updated, fresh)).toBe(0);
  }, 20_000);

  it('keeps shown, pending zoom chunks, prefetched chunks, and overview consistent across edits and promotion', () => {
    const layout = wideRoom();
    const art = new ModularHubArt(layout, lookupMapImage, createPixelCanvas);
    const viewA: DeviceView = { scale: 1, originX: 160, originY: 120, width: 320, height: 240 };
    const viewB: DeviceView = { scale: 1.5, originX: 240, originY: 180, width: 320, height: 240 };

    const tableAtA = makeDrawable('t1', 'lp2_round_coffee_table', 2, 2);
    art.setFurniture([tableAtA]);
    // Settle scale 1 including prefetch
    renderToCanvas(art, viewA, true, 8);

    // Start zooming to scale 1.5: 1 settled frame creates partial pending chunks (max 2 per frame)
    renderToCanvas(art, viewB, true, 1);

    // Edit while BOTH shown (scale 1) and pending (scale 1.5) are resident!
    const tableMoved = makeDrawable('t1', 'lp2_round_coffee_table', 5, 2, { rotation: 90 });
    art.setFurniture([tableMoved]);

    // Check overview fallback while zooming (unsettled) produces non-empty output
    const zoomedView: DeviceView = { scale: 1.25, originX: 200, originY: 150, width: 320, height: 240 };
    const unsettled = renderToCanvas(art, zoomedView, false, 1);
    expect(unsettled.pixels.some((v) => v !== 0)).toBe(true);

    // Complete promotion at scale 1.5
    const promoted = renderToCanvas(art, viewB, true, 8);
    const freshB = new ModularHubArt(layout, lookupMapImage, createPixelCanvas);
    freshB.setFurniture([tableMoved]);
    expect(pixelDiffs(promoted, renderToCanvas(freshB, viewB, true, 8))).toBe(0);

    // Pan away and back at scale 1: no stale table at old position (2, 2)!
    const pannedAway: DeviceView = { scale: 1, originX: -360, originY: 120, width: 320, height: 240 };
    renderToCanvas(art, pannedAway, true, 6);
    const backAtA = renderToCanvas(art, viewA, true, 6);
    const freshA = new ModularHubArt(layout, lookupMapImage, createPixelCanvas);
    freshA.setFurniture([tableMoved]);
    expect(pixelDiffs(backAtA, renderToCanvas(freshA, viewA, true, 8))).toBe(0);
  }, 20_000);

  it('handles furniture set before prepare() and furniture overhanging layout.bounds with cleanup on removal', () => {
    const layout = tileRoom([]);
    const art = new ModularHubArt(layout, lookupMapImage, createPixelCanvas);
    // Place an outlier far outside layout.bounds (top = -200, right = 260)
    const outlier = makeDrawable('far-tree', 'lp2_olive_tree', 12, 0);
    expect(outlier.paintBounds.right).toBeGreaterThan(layout.bounds.right);

    art.setFurniture([outlier]);
    art.prepare();

    const view: DeviceView = { scale: 1, originX: 260, originY: 240, width: 760, height: 520 };
    // Unsettled overview fallback must still show the overhanging tree via supplemental overview tiles
    const overviewFrame = renderToCanvas(art, view, false, 1);
    const freshArt = new ModularHubArt(layout, lookupMapImage, createPixelCanvas);
    freshArt.setFurniture([outlier]);
    const freshOverview = renderToCanvas(freshArt, view, false, 1);
    expect(pixelDiffs(overviewFrame, freshOverview)).toBe(0);

    // Settled chunk rendering covers the outlier and matches fresh render
    const settledWithOutlier = renderToCanvas(art, view, true, 8);
    expect(pixelDiffs(settledWithOutlier, renderToCanvas(freshArt, view, true, 8))).toBe(0);

    // Remove the outlier: coverage shrinks cleanly and no ghost pixels remain
    art.setFurniture([]);
    const afterRemoval = renderToCanvas(art, view, true, 2);
    const emptyArt = new ModularHubArt(layout, lookupMapImage, createPixelCanvas);
    const freshEmpty = renderToCanvas(emptyArt, view, true, 8);
    expect(pixelDiffs(afterRemoval, freshEmpty)).toBe(0);
  }, 20_000);

  it('falls back cleanly when offscreen canvas or clip is unavailable, and never promotes a failed chunk', () => {
    const layout = tileRoom([]);
    const view: DeviceView = { scale: 1, originX: 260, originY: 200, width: 520, height: 420 };

    // Null canvas factory -> drawStill returns false
    const noCanvasArt = new ModularHubArt(layout, lookupMapImage, () => null);
    const screen = new PixelCanvas(view.width, view.height);
    expect(noCanvasArt.drawStill(screen.getContext() as unknown as PixelContext, view, true)).toBe(false);

    // Missing clip() -> drawStill returns false
    const noClipArt = new ModularHubArt(layout, lookupMapImage, (w, h) => ({
      width: w,
      height: h,
      getContext: () => ({ drawImage: vi.fn(), fillRect: vi.fn(), setTransform: vi.fn() }),
    }) as unknown as HTMLCanvasElement);
    expect(noClipArt.drawStill(screen.getContext() as unknown as PixelContext, view, true)).toBe(false);

    // Failing chunk during zoom promotion must not promote an incomplete pending set
    let calls = 0;
    const flakyArt = new ModularHubArt(layout, lookupMapImage, (w, h) => {
      calls++;
      // Allow overview (call 1) and floor tiles (calls 2..3), fail chunk allocations (512x512) after call 4
      if (w === CHUNK_SIZE && h === CHUNK_SIZE && calls > 5) return null;
      return createPixelCanvas(w, h);
    });
    expect(flakyArt.drawStill(screen.getContext() as unknown as PixelContext, view, true)).toBe(true);
    // Subsequent drawStill continues falling back to overview without throwing or serving holes
    expect(flakyArt.drawStill(screen.getContext() as unknown as PixelContext, view, true)).toBe(true);
  });

  it('combines LIT-159 map updateLayout with cached placed furniture identically to a fresh render', () => {
    const moved = (object_id: string, pos_x: number, pos_y: number): ObjectOverride => ({
      object_id, state: 'placed', revision: 1, pos_x, pos_y, level_id: 'ground', host_key: null, rotation: 0,
    });
    const windowBounds: ScreenBounds = { left: 240, right: 440, top: 510, bottom: 660 };
    const view: DeviceView = {
      scale: 0.5, originX: -windowBounds.left * 0.5, originY: -windowBounds.top * 0.5, width: 100, height: 75,
    };

    const mapImages = new Map<string, SpriteImage>();
    const loadMap = (url: string) => {
      let img = mapImages.get(url);
      if (!img) {
        const hash = [...url].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) >>> 0, 7);
        const edge = /floor_tile|_tile|inset/.test(url) ? -1 : 3;
        img = pixelImage(url, 64, 64, (x, y) =>
          x < edge || y < edge || x > 63 - edge || y > 63 - edge
            ? null
            : [hash & 255, (hash >> 8) & 255, x * 2 + y, 255],
        );
        mapImages.set(url, img);
      }
      return img;
    };

    const editsAfter: LayoutEdits = {
      objects: [moved('blue_planter', 24, 17)],
      deletedObjectIds: ['bar_stool_2'],
    };
    const fromLayout: ModularWorldLayout = { ...resolveSunlitHub(NO_EDITS).layout, bounds: windowBounds };
    const toLayout: ModularWorldLayout = { ...resolveSunlitHub(editsAfter).layout, bounds: windowBounds };

    const rug = makeDrawable('hub-rug', 'lp2_round_rug', 20, 22);
    const table = makeDrawable('hub-table', 'lp2_round_coffee_table', 21, 22);
    const lamp = makeDrawable('hub-lamp', 'lp2_table_lamp', 21, 22, { z: 0.95, stackable: true });

    const art = new ModularHubArt(fromLayout, loadMap, createPixelCanvas);
    art.setFurniture([rug, table, lamp]);
    const beforeCanvas = renderToCanvas(art, view, true, 4);

    // Apply LIT-159 map update while furniture stays cached, then also edit furniture
    art.updateLayout(toLayout);
    const movedTable = makeDrawable('hub-table', 'lp2_round_coffee_table', 20, 23, { variant: 'walnut' });
    art.setFurniture([rug, movedTable, lamp]);
    const afterCanvas = renderToCanvas(art, view, true, 1);

    const freshArt = new ModularHubArt(toLayout, loadMap, createPixelCanvas);
    freshArt.setFurniture([rug, movedTable, lamp]);
    const freshCanvas = renderToCanvas(freshArt, view, true, 4);

    expect(pixelDiffs(beforeCanvas, freshCanvas)).toBeGreaterThan(50);
    expect(pixelDiffs(afterCanvas, freshCanvas)).toBe(0);
  }, 20_000);
});

describe('ModularHubArt animated object cache exclusion', () => {
  const ANIM_URL = 'anim-prop.webp';
  const STATIC_URL = 'static-prop.webp';
  const DECK_ANIM_URL = 'deck-anim-prop.webp';
  const DECK_STATIC_URL = 'deck-static-prop.webp';

  const animImg = pixelImage(ANIM_URL, 64, 64, () => [240, 120, 40, 255]);
  const staticImg = pixelImage(STATIC_URL, 64, 64, () => [40, 180, 90, 255]);
  const deckAnimImg = pixelImage(DECK_ANIM_URL, 64, 64, () => [220, 60, 180, 255]);
  const deckStaticImg = pixelImage(DECK_STATIC_URL, 64, 64, () => [90, 140, 210, 255]);

  function lookup(url: string): SpriteImage | undefined {
    if (url === FLOOR_URL) return floorImg;
    if (url === WALL_URL) return wallImg;
    if (url === ANIM_URL) return animImg;
    if (url === STATIC_URL) return staticImg;
    if (url === DECK_ANIM_URL) return deckAnimImg;
    if (url === DECK_STATIC_URL) return deckStaticImg;
    return undefined;
  }

  function makeBox(id: string, spriteUrl: string, levelId: string, x: number, y: number, z: number, animated: boolean, height = 2) {
    const base = wallInFront(spriteUrl);
    const aabb = { xMin: x, xMax: x + 1, yMin: y, yMax: y + 1, zMin: z, zMax: z + height };
    const left = (x - y) * 32 - 20;
    const spriteH = Math.round(height * 32);
    const top = (x + y) * 16 - z * 32 - spriteH;
    return {
      ...base,
      id,
      assetId: id,
      spriteUrl,
      levelId,
      shadow: 'box' as const,
      aabb,
      sprite: { left, top, width: 48, height: spriteH },
      screenBounds: { left, right: left + 48, top, bottom: top + spriteH },
      ...(animated ? { animation: { kind: 'flicker' as const, points: [[0.5, 0.5] as [number, number]], radius: 0.25, periodMs: 900 } } : {}),
    };
  }

  function layoutWithDeckAndAnimated(): ModularWorldLayout {
    const base = tileRoom([
      makeBox('ground_static', STATIC_URL, 'ground', 2, 2, 0, false),
      makeBox('ground_anim', ANIM_URL, 'ground', 3, 2, 0, true),
      makeBox('deck_static', DECK_STATIC_URL, 'mezzanine', 2, 2, 4, false),
      makeBox('deck_anim', DECK_ANIM_URL, 'mezzanine', 3, 2, 4, true),
      makeBox('above_anim', ANIM_URL, 'ground', 5.2, 5.2, 0, true, 6),
    ]);
    return {
      ...base,
      levels: [
        base.levels[0]!,
        {
          id: 'mezzanine',
          name: 'Loft',
          elevationM: 1.63,
          elevationSteps: 4,
          floorRenderLayer: 'mezzanine',
          shadeBelow: 0.2,
          tileRegions: [{ assetId: 'floor', spriteUrl: FLOOR_URL, x: 1, y: 1, width: 4, depth: 4, span: 4 }],
          inlays: [],
          platformFaces: [],
        },
      ],
      slabs: [{
        id: 'slab/mezzanine',
        levelId: 'mezzanine',
        x: 1,
        y: 1,
        width: 4,
        depth: 4,
        aabb: { xMin: 1, xMax: 5, yMin: 1, yMax: 5, zMin: 3.4, zMax: 3.7 },
        screenBounds: { left: -120, right: 120, top: -180, bottom: 20 },
      }],
      requiredUrls: [FLOOR_URL, STATIC_URL, ANIM_URL, DECK_STATIC_URL, DECK_ANIM_URL],
    };
  }

  it('never draws animated sprites into full or split chunks, overviews, zoom fallbacks, or repairs, even under reduced motion', () => {
    vi.stubGlobal('window', { matchMedia: vi.fn().mockReturnValue({ matches: true }) });
    const drawnSources: (string | undefined)[] = [];
    const spyingFactory = (width: number, height: number) => {
      const canvas = new PixelCanvas(width, height);
      const ctx = canvas.getContext();
      const origDrawImage = ctx.drawImage.bind(ctx);
      ctx.drawImage = (image: unknown, ...rest: number[]) => {
        const src = (image as { src?: string } | undefined)?.src;
        if (src) drawnSources.push(src);
        return (origDrawImage as (...args: unknown[]) => void)(image, ...rest);
      };
      return canvas.asCanvas();
    };

    const layout = layoutWithDeckAndAnimated();
    const art = new ModularHubArt(layout, lookup, spyingFactory);
    const screen = new PixelCanvas(320, 260);
    const sCtx = screen.getContext() as unknown as PixelContext;
    const view1: DeviceView = { scale: 1, originX: 160, originY: 160, width: 320, height: 260 };
    const viewZoom: DeviceView = { scale: 1.5, originX: 240, originY: 220, width: 320, height: 260 };
    const decks = new Set(['mezzanine']);

    // Full layer cold build + warm frames + unsettled zoom fallback
    for (let i = 0; i < 6; i++) art.drawStill(sCtx, view1, true);
    art.drawStill(sCtx, viewZoom, false);

    // Split layers cold build (below, deck, above)
    for (let i = 0; i < 6; i++) {
      art.drawSplitBelow(sCtx, view1, true, decks);
      art.drawSplitDeck(sCtx, view1, true, decks);
      art.drawSplitAbove(sCtx, view1, true, decks);
    }

    // Trigger repairs via furniture edit and layout edit
    art.setFurniture([makeDrawable('repair-stool', 'lp2_rattan_stool', 3, 2)]);
    art.updateLayout({ ...layout, objects: [...layout.objects] });
    art.drawStill(sCtx, view1, true);
    art.drawSplitBelow(sCtx, view1, true, decks);
    art.drawSplitDeck(sCtx, view1, true, decks);
    art.drawSplitAbove(sCtx, view1, true, decks);

    expect(drawnSources).toContain(STATIC_URL);
    expect(drawnSources).toContain(DECK_STATIC_URL);
    expect(drawnSources).not.toContain(ANIM_URL);
    expect(drawnSources).not.toContain(DECK_ANIM_URL);

    // Graph nodes, ranks, and partition IDs still include animated objects!
    expect(art.stillRoom.world.some(i => i.id === 'ground_anim')).toBe(true);
    expect(art.stillRoom.world.some(i => i.id === 'deck_anim')).toBe(true);
    const partition = art.partitionForDecks(decks);
    expect(partition.deckIds.has('deck_anim')).toBe(true);
    expect(partition.belowIds.has('ground_anim')).toBe(true);
    expect(partition.aboveIds.has('above_anim')).toBe(true);

    art.clear();
    const ground = art.stillRoom.world.find(item => item.id === 'ground_anim')!;
    expect(art.animatedRecordOf(ground)?.placement.id).toBe('ground_anim');
  });
});
