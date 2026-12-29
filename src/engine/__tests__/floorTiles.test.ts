import { describe, expect, it } from 'vitest';
import { projectAABBToScreenBounds } from '../isoMath';
import { MAX_FLOOR_TILES, ModularHubArt, type DeviceOrigin } from '../modularHubArt';
import type { PixelContext, SpriteImage } from '../paperDoll';
import { logical } from '../pixelBlock';
import type { ModularLevelDef, ModularWorldLayout, ScreenBounds } from '../types';
import { PixelCanvas, pixelImage } from './pixelCanvas';

/** Canvas pixels per world pixel in a floor tile. Drawn at this scale, a tile is copied pixel by pixel. */
const SCALE = 1.5;
const SIZE = 12;
const DECK = 3;

/** Every pixel has a color of its own, so that a shift by a single one shows. */
const pattern = pixelImage('pattern.webp', 128, 64, (x, y) => [x * 2, y * 4, (x * 7 + y * 13) % 256, 255]);

function level(id: string, z: number, size: number, extra: Partial<ModularLevelDef>): ModularLevelDef {
  return {
    id, name: id, elevationM: z, elevationSteps: z, floorRenderLayer: 'base', shadeBelow: 0,
    tileRegions: [{ assetId: 'pattern', spriteUrl: 'pattern.webp', x: 0, y: 0, width: size, depth: size, span: 2 }],
    inlays: [{ color: '#886644', points: [[1, 1], [size - 1, 1], [size - 1, size - 1]] }],
    platformFaces: [{ id: `${id}-face`, axis: 'x', tileX: 0, tileY: size, length: size, drop: 0.5, color: '#332211' }],
    ...extra,
  };
}

const deckBox = { xMin: 0, xMax: 6, yMin: 0, yMax: 6, zMin: DECK - 0.1, zMax: DECK };
const layout: ModularWorldLayout = {
  levels: [level('ground', 0, SIZE, {}), level('deck', DECK, 6, { floorRenderLayer: 'mezzanine', shadeBelow: 0.4 })],
  stairs: [], objects: [], backdropColor: '#101010', requiredUrls: ['pattern.webp'], underHeightmap: [],
  slabs: [{
    id: 'deck-slab', levelId: 'deck', x: 0, y: 0, width: 6, depth: 6,
    aabb: deckBox, screenBounds: projectAABBToScreenBounds(deckBox, logical),
  }],
  bounds: { left: -SIZE * 32, right: SIZE * 32, top: -DECK * 32, bottom: SIZE * 32 + 16 },
};

/** Reports the canvases it makes. */
function makeArt(offscreen = true) {
  const canvases: PixelCanvas[] = [];
  const art = new ModularHubArt(layout, () => pattern as SpriteImage, (width, height) => {
    if (!offscreen) return null;
    const canvas = new PixelCanvas(width, height);
    canvases.push(canvas);
    return canvas.asCanvas();
  });
  return { art, canvases };
}

const { left, right, top, bottom } = layout.bounds;
const origin: DeviceOrigin = { scale: SCALE, originX: -left * SCALE, originY: -top * SCALE };

/** A canvas for the whole room, and the areas of it that were asked for painted on it. */
function paint(art: ModularHubArt, areas: ScreenBounds[]) {
  const canvas = new PixelCanvas((right - left) * SCALE, (bottom - top) * SCALE);
  const ctx = canvas.getContext() as unknown as PixelContext;
  for (const area of areas) {
    ctx.setTransform(SCALE, 0, 0, SCALE, origin.originX, origin.originY);
    art.drawBase(ctx, origin, [area]);
  }
  ctx.setTransform(SCALE, 0, 0, SCALE, origin.originX, origin.originY);
  for (const item of art.items) art.draw(ctx, item, origin, areas);
  return canvas;
}

function differences(a: PixelCanvas, b: PixelCanvas) {
  let count = 0;
  a.pixels.forEach((value, i) => { if (value !== b.pixels[i]) count++; });
  return count;
}

describe('Floor tiles', () => {
  // Without offscreen canvases, the floor is painted in one piece.
  const whole = paint(makeArt(false).art, [layout.bounds]);

  it('add up to exactly the floor that is painted in one piece', () => {
    const { art, canvases } = makeArt();
    const tiled = paint(art, [layout.bounds]);
    expect(canvases.length).toBeGreaterThan(6);
    expect(new Set(whole.pixels).size).toBeGreaterThan(100);
    expect(differences(tiled, whole)).toBe(0);
  });

  it('come out the same in any order', () => {
    const middle = { x: (left + right) / 2, y: (top + bottom) / 2 };
    const quarters: ScreenBounds[] = [
      { left: middle.x, right, top: middle.y, bottom }, { left, right: middle.x, top, bottom: middle.y },
      { left, right: middle.x, top: middle.y, bottom }, { left: middle.x, right, top, bottom: middle.y },
    ];
    expect(differences(paint(makeArt().art, quarters), whole)).toBe(0);
  });

  it('are painted only where they are needed, and only once', () => {
    const { art, canvases } = makeArt();
    const corner = { left: left + 10, right: left + 20, top: top + 10, bottom: top + 20 };
    const ctx = new PixelCanvas(8, 8).getContext() as unknown as PixelContext;
    art.drawBase(ctx, origin, [corner]);
    art.drawBase(ctx, origin, [corner]);
    expect(canvases).toHaveLength(1);
    expect(Math.max(canvases[0]!.width, canvases[0]!.height)).toBeLessThanOrEqual(512);
  });
});

describe('The floor tile cache', () => {
  /** A floor of far more tiles than are kept. Nothing is painted, only counted. */
  function hugeFloor() {
    const side = 512 / SCALE;
    let made = 0;
    const huge = { ...layout, levels: [], slabs: [], bounds: { left: 0, right: side * 100, top: 0, bottom: side / 2 } };
    const art = new ModularHubArt(huge, () => undefined, (width, height) => {
      made++;
      return new PixelCanvas(Math.min(width, 1), Math.min(height, 1)).asCanvas();
    });
    const ctx = new PixelCanvas(1, 1).getContext() as unknown as PixelContext;
    const show = (tile: number) =>
      art.drawBase(ctx, origin, [{ left: side * tile + 10, right: side * tile + 20, top: 10, bottom: 20 }]);
    return { show, made: () => made };
  }

  it('drops the tile that was used least recently', () => {
    const { show, made } = hugeFloor();
    for (let tile = 0; tile < MAX_FLOOR_TILES; tile++) show(tile);
    show(0);
    expect(made()).toBe(MAX_FLOOR_TILES);
    // This one takes the place of tile 1, because tile 0 was just used again.
    show(MAX_FLOOR_TILES);
    show(0);
    expect(made()).toBe(MAX_FLOOR_TILES + 1);
    show(1);
    expect(made()).toBe(MAX_FLOOR_TILES + 2);
  });
});
