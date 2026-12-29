import { describe, expect, it, vi } from 'vitest';
import { FURNITURE_SPRITE_SPECS, toEngineFurniture } from '@/features/build/nb3Furniture';
import {
  buildFurnitureDrawable, furnitureShadowGeometry, paintFurniture, paintFurnitureSprite,
  resolveFurnitureSpriteUrl, type FurnitureTintEntry,
} from '../furnitureArt';
import { worldToScreen } from '../isoMath';
import type { PixelContext, SpriteImage } from '../paperDoll';
import { logical } from '../pixelBlock';
import type { FurniturePlacement } from '../types';
import { createPixelCanvas, PixelCanvas, pixelImage } from './pixelCanvas';

const LEFT_COLOR = [210, 140, 90, 255] as const;
const RIGHT_COLOR = [90, 130, 190, 255] as const;

function makeTwoToneSprite(src: string, w = 256, h = 256): SpriteImage {
  return pixelImage(src, w, h, (x) => (x < w / 2 ? LEFT_COLOR : RIGHT_COLOR));
}

describe('furnitureArt', () => {
  it('computes paintBounds covering both the sprite and ground/tabletop shadows, without altering screenBounds', () => {
    const [table] = toEngineFurniture([{
      id: 'table', catalog_item_id: 'lp2_round_coffee_table', tile_x: 3, tile_y: 4, elevation: 0, rotation: 0, variant: 'oak',
    }]);
    const [lamp] = toEngineFurniture([{
      id: 'lamp', catalog_item_id: 'lp2_table_lamp', tile_x: 3, tile_y: 4, elevation: 0.95, rotation: 0, variant: 'oat',
    }]);
    const [rug] = toEngineFurniture([{
      id: 'rug', catalog_item_id: 'lp2_round_rug', tile_x: 2, tile_y: 2, elevation: 0, rotation: 0, variant: 'oat',
    }]);
    const tints = new Map<string, FurnitureTintEntry>();
    const lookup = (url?: string) => (url ? makeTwoToneSprite(url) : null);

    const tableDraw = buildFurnitureDrawable(table!, lookup, tints, createPixelCanvas);
    const lampDraw = buildFurnitureDrawable(lamp!, lookup, tints, createPixelCanvas);
    const rugDraw = buildFurnitureDrawable(rug!, lookup, tints, createPixelCanvas);

    // Ground world item shadow expands paintBounds beyond screenBounds or covers it
    const tableOrigin = worldToScreen({ x: table!.x, y: table!.y, z: table!.z }, logical);
    const tableShadow = furnitureShadowGeometry(
      tableOrigin, tableDraw.layout!.footprintWidth, tableDraw.layout!.footprintDepth, false,
    );
    expect(tableShadow.lineWidth).toBe(7);
    expect(tableShadow.alpha).toBe(0.14);
    expect(tableDraw.paintBounds.left).toBeLessThanOrEqual(Math.min(tableDraw.screenBounds.left, tableShadow.bounds.left));
    expect(tableDraw.paintBounds.right).toBeGreaterThanOrEqual(Math.max(tableDraw.screenBounds.right, tableShadow.bounds.right));
    expect(tableDraw.paintBounds.top).toBeLessThanOrEqual(Math.min(tableDraw.screenBounds.top, tableShadow.bounds.top));
    expect(tableDraw.paintBounds.bottom).toBeGreaterThanOrEqual(Math.max(tableDraw.screenBounds.bottom, tableShadow.bounds.bottom));

    // Tabletop stackable shadow uses narrower inset and lineWidth=5
    const lampOrigin = worldToScreen({ x: lamp!.x, y: lamp!.y, z: lamp!.z }, logical);
    const lampShadow = furnitureShadowGeometry(
      lampOrigin, lampDraw.layout!.footprintWidth, lampDraw.layout!.footprintDepth, true,
    );
    expect(lampShadow.lineWidth).toBe(5);
    expect(lampShadow.alpha).toBe(0.11);
    expect(lampDraw.paintBounds.bottom).toBeGreaterThanOrEqual(lampShadow.bounds.bottom);

    // Floor decals have no contact shadow, so paintBounds equals screenBounds
    expect(rugDraw.layer).toBe('floor_decal');
    expect(rugDraw.paintBounds).toEqual(rugDraw.screenBounds);
  });

  it('paints mirrored sprites on rotations 90 and 270 and draws shadows only via paintFurniture', () => {
    const [unmirrored] = toEngineFurniture([{
      id: 't0', catalog_item_id: 'lp2_round_coffee_table', tile_x: 0, tile_y: 0, elevation: 0, rotation: 0, variant: 'oak',
    }]);
    const [mirrored] = toEngineFurniture([{
      id: 't1', catalog_item_id: 'lp2_round_coffee_table', tile_x: 0, tile_y: 0, elevation: 0, rotation: 1, variant: 'oak',
    }]);
    const tints = new Map<string, FurnitureTintEntry>();
    const sprite = makeTwoToneSprite(unmirrored!.spriteUrl!);
    const d0 = buildFurnitureDrawable(unmirrored!, () => sprite, tints, createPixelCanvas);
    const d1 = buildFurnitureDrawable(mirrored!, () => sprite, tints, createPixelCanvas);

    const renderTo = (drawable: typeof d0, withShadow: boolean) => {
      const canvas = new PixelCanvas(260, 260);
      const ctx = canvas.getContext() as unknown as PixelContext;
      ctx.setTransform(1, 0, 0, 1, 130, 130);
      if (withShadow) paintFurniture(ctx, drawable, false);
      else paintFurnitureSprite(ctx, drawable, false);
      return canvas;
    };

    const c0 = renderTo(d0, false);
    const c1 = renderTo(d1, false);
    const midY = Math.round(130 + (d0.screenBounds.top + d0.screenBounds.bottom) / 2);
    const midX = Math.round(130 + (d0.screenBounds.left + d0.screenBounds.right) / 2);
    expect(c0.at(midX - 10, midY)).toEqual([...LEFT_COLOR]);
    expect(c0.at(midX + 10, midY)).toEqual([...RIGHT_COLOR]);
    expect(c1.at(midX - 10, midY)).toEqual([...RIGHT_COLOR]);
    expect(c1.at(midX + 10, midY)).toEqual([...LEFT_COLOR]);

    // Shadow paints extra translucent pixels where the sprite is transparent (or extends past sprite bottom)
    const transparentBottom = pixelImage(unmirrored!.spriteUrl!, 256, 256, (x, y) =>
      y < 140 ? (x < 128 ? LEFT_COLOR : RIGHT_COLOR) : null,
    );
    const dShadow = buildFurnitureDrawable(unmirrored!, () => transparentBottom, tints, createPixelCanvas);
    const spriteOnly = renderTo(dShadow, false);
    const withShadow = renderTo(dShadow, true);
    let extraShadowPixels = 0;
    for (let i = 0; i < withShadow.pixels.length; i += 4) {
      if (spriteOnly.pixels[i + 3] === 0 && withShadow.pixels[i + 3]! > 0) extraShadowPixels++;
    }
    expect(extraShadowPixels).toBeGreaterThan(0);
  });

  it('caches variant tints, recomputes when raw source replaces, and caches CSS fallback without repolling failing readback', () => {
    const [walnut] = toEngineFurniture([{
      id: 't', catalog_item_id: 'lp2_round_coffee_table', tile_x: 1, tile_y: 1, elevation: 0, rotation: 0, variant: 'walnut',
    }]);
    const tints = new Map<string, FurnitureTintEntry>();
    const img1 = makeTwoToneSprite(walnut!.spriteUrl!);
    const img2 = makeTwoToneSprite(walnut!.spriteUrl!);
    const factory = vi.fn(createPixelCanvas);

    const first = buildFurnitureDrawable(walnut!, () => img1, tints, factory);
    const second = buildFurnitureDrawable(walnut!, () => img1, tints, factory);
    expect(first.sprite).toBe(second.sprite);
    expect(first.sprite).not.toBe(img1);
    expect(first.cssFilter).toBeUndefined();
    expect(factory).toHaveBeenCalledTimes(1);

    // Replacing raw source invalidates cached tint
    const third = buildFurnitureDrawable(walnut!, () => img2, tints, factory);
    expect(third.sprite).not.toBe(first.sprite);
    expect(factory).toHaveBeenCalledTimes(2);

    // Failing getImageData caches CSS filter fallback and never repolls on subsequent builds
    const failingTints = new Map<string, FurnitureTintEntry>();
    const throwingFactory = vi.fn((width: number, height: number) => ({
      width,
      height,
      getContext: () => ({
        save: vi.fn(),
        restore: vi.fn(),
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        getImageData: vi.fn(() => { throw new Error('tainted'); }),
        putImageData: vi.fn(),
      }),
    }) as unknown as HTMLCanvasElement);

    const fallback1 = buildFurnitureDrawable(walnut!, () => img1, failingTints, throwingFactory);
    const fallback2 = buildFurnitureDrawable(walnut!, () => img1, failingTints, throwingFactory);
    expect(fallback1.sprite).toBe(img1);
    expect(fallback1.cssFilter).toContain('brightness(');
    expect(fallback2.cssFilter).toBe(fallback1.cssFilter);
    expect(throwingFactory).toHaveBeenCalledTimes(1);
  });

  it('handles raw non-catalog sprites and plain-grid fallback blocks without mutating input entities', () => {
    const rawPlacement: FurniturePlacement = {
      id: 'custom-1',
      catalogId: 'custom_prop',
      x: 2,
      y: 2,
      z: 0,
      width: 1,
      depth: 1,
      height: 1,
      rotation: 0,
      color: '#aa6633',
      layer: 'overlay',
    };
    const tints = new Map<string, FurnitureTintEntry>();
    const missing = buildFurnitureDrawable(rawPlacement, () => null, tints, createPixelCanvas);
    rawPlacement.x = 99; // Mutate caller's object after building
    expect(missing.entity.x).toBe(2);
    expect(missing.layer).toBe('overlay');

    // Missing sprite draws nothing in modular rooms, and draws a colored block on plain grids
    const modularCanvas = new PixelCanvas(160, 160);
    const mCtx = modularCanvas.getContext() as unknown as PixelContext;
    mCtx.setTransform(1, 0, 0, 1, 80, 80);
    paintFurniture(mCtx, missing, false);
    expect(modularCanvas.pixels.some((v) => v !== 0)).toBe(false);

    const gridCanvas = new PixelCanvas(160, 160);
    const gCtx = gridCanvas.getContext() as unknown as PixelContext;
    gCtx.setTransform(1, 0, 0, 1, 80, 80);
    paintFurniture(gCtx, missing, true);
    expect(gridCanvas.pixels.some((v) => v !== 0)).toBe(true);

    // Raw sprite with no catalog spec draws directly at rounded screenBounds
    const rawImg = pixelImage('custom.png', 20, 20, () => [12, 34, 56, 255]);
    const rawDraw = buildFurnitureDrawable({ ...rawPlacement, x: 0, y: 0 }, () => rawImg, tints, createPixelCanvas);
    const rawCanvas = new PixelCanvas(160, 160);
    const rCtx = rawCanvas.getContext() as unknown as PixelContext;
    rCtx.setTransform(1, 0, 0, 1, 80, 80);
    paintFurniture(rCtx, rawDraw, false);
    const sampleX = Math.round(80 + rawDraw.screenBounds.left + 10);
    const sampleY = Math.round(80 + rawDraw.screenBounds.top + 10);
    expect(rawCanvas.at(sampleX, sampleY)).toEqual([12, 34, 56, 255]);
  });

  it('resolves furniture sprite URLs preferring explicit overrides over catalog specs', () => {
    expect(resolveFurnitureSpriteUrl({ catalogId: 'lp2_linen_sofa' })).toBe('/assets/furniture/lp2_linen_sofa.png');
    expect(resolveFurnitureSpriteUrl({ catalogId: 'lp2_linen_sofa', spriteUrl: '/custom/sofa.png' })).toBe('/custom/sofa.png');
    expect(resolveFurnitureSpriteUrl({ catalogId: 'unknown_custom', spriteUrl: '/custom/prop.png' })).toBe('/custom/prop.png');
    expect(resolveFurnitureSpriteUrl({ catalogId: 'unknown_custom' })).toBeUndefined();
    expect(resolveFurnitureSpriteUrl({ catalogId: 'lp2_linen_sofa', spriteUrl: '' })).toBe('');
  });

  it('requests the same rear view for a rotated placement as its drawable when no URL is supplied', () => {
    const catalogId = 'lp2_linen_sofa';
    const original = FURNITURE_SPRITE_SPECS[catalogId]!;
    const rearSrc = '/assets/furniture/test_rear.webp';
    const [sofa] = toEngineFurniture([{
      id: 'sofa', catalog_item_id: catalogId, tile_x: 0, tile_y: 0, elevation: 0, rotation: 0, variant: 'oat',
    }]);
    // The catalog supports rear views even when the current asset set has none.
    Object.assign(FURNITURE_SPRITE_SPECS, { [catalogId]: { ...original, rearSrc } });
    try {
      for (const rotation of [0, 90, 180, 270] as const) {
        const prop = { ...sofa!, rotation, spriteUrl: undefined };
        const expected = rotation >= 180 ? rearSrc : original.src;
        expect(resolveFurnitureSpriteUrl(prop)).toBe(expected);
        const item = buildFurnitureDrawable(prop, () => undefined, new Map());
        expect(item.spriteUrl).toBe(expected);
        expect(item.layout?.flipped).toBe(rotation === 90 || rotation === 270);
      }
    } finally {
      Object.assign(FURNITURE_SPRITE_SPECS, { [catalogId]: original });
    }
  });
});
