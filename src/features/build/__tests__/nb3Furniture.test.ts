import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TILE_HEIGHT, TILE_WIDTH } from '@/engine/isoMath';
import { CATALOG, findCatalogItem, type Rotation } from '../catalog';
import { FurnitureSprite } from '../FurnitureSprite';
import {
  FURNITURE_SPRITE_SPECS,
  furnitureHitPath,
  furnitureSpriteLayout,
  variantFilter,
} from '../nb3Furniture';
import { rotatedSize } from '../placement';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const FURNITURE_DIR = path.resolve('public/assets/furniture');

function readPngHeader(filePath: string): { signature: Buffer; chunkType: string; width: number; height: number } {
  const bytes = readFileSync(filePath);
  expect(bytes.length).toBeGreaterThanOrEqual(24);
  return {
    signature: bytes.subarray(0, 8),
    chunkType: bytes.subarray(12, 16).toString('ascii'),
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}

describe('NB3 furniture sprite assets and specs', () => {
  it('maps every CATALOG item 1-to-1 to FURNITURE_SPRITE_SPECS and a valid PNG on disk', () => {
    const specKeys = Object.keys(FURNITURE_SPRITE_SPECS).sort();
    const catalogIds = CATALOG.map((item) => item.id).sort();
    expect(specKeys).toEqual(catalogIds);
    expect(specKeys).toHaveLength(24);

    for (const item of CATALOG) {
      const spec = FURNITURE_SPRITE_SPECS[item.id];
      expect(spec, `spec missing for ${item.id}`).toBeDefined();
      expect(spec!.src).toBe(`/assets/furniture/${item.id}.png`);
      expect(spec!.widthScale).toBeGreaterThan(0);
      expect(Number.isFinite(spec!.anchorYOffset)).toBe(true);

      const filePath = path.join(FURNITURE_DIR, `${item.id}.png`);
      expect(existsSync(filePath), `PNG missing on disk for ${item.id}`).toBe(true);

      const header = readPngHeader(filePath);
      expect(header.signature.equals(PNG_SIGNATURE)).toBe(true);
      expect(header.chunkType).toBe('IHDR');
      expect(header.width).toBeGreaterThan(0);
      expect(header.height).toBeGreaterThan(0);
      expect(spec!.nativeWidth).toBe(header.width);
      expect(spec!.nativeHeight).toBe(header.height);
    }
  });

  it('aligns non-square footprints cleanly around the rotated diamond center for every rotation', () => {
    const nonSquareIds = ['lp2_linen_sofa', 'lp2_striped_rug', 'lp2_low_bookshelf'] as const;

    for (const id of nonSquareIds) {
      const item = findCatalogItem(id)!;
      const spec = FURNITURE_SPRITE_SPECS[id]!;
      for (const rotation of [0, 1, 2, 3] as Rotation[]) {
        const { width: w, depth: d } = rotatedSize(item, rotation);
        const layout = furnitureSpriteLayout(item, rotation);
        const expectedDiamondW = (w + d) * (TILE_WIDTH / 2);
        const expectedDiamondH = (w + d) * (TILE_HEIGHT / 2);
        const expectedCenterX = (w - d) * (TILE_WIDTH / 4);

        expect(layout.diamondWidth).toBe(expectedDiamondW);
        expect(layout.diamondHeight).toBe(expectedDiamondH);
        expect(layout.width).toBeCloseTo(expectedDiamondW * spec.widthScale, 1);
        // The sprite's base vertex (not necessarily the box center) sits on the diamond center.
        const anchorX = spec.anchorX ?? 0.5;
        const effectiveAnchorX = rotation === 1 || rotation === 3 ? 1 - anchorX : anchorX;
        expect(layout.effectiveAnchorX).toBeCloseTo(effectiveAnchorX, 5);
        expect(layout.left + layout.effectiveAnchorX * layout.width).toBeCloseTo(expectedCenterX, 0);
        expect(layout.top + layout.height).toBeCloseTo(expectedDiamondH + spec.anchorYOffset, 0);
        expect(layout.flipped).toBe(rotation === 1 || rotation === 3);
      }
    }
  });


  it('keeps the mirrored base vertex on the footprint center at rotations 1 and 3', () => {
    const nonSquareIds = [
      'lp2_linen_sofa',
      'lp2_window_bench',
      'lp2_farmhouse_table',
      'lp2_writing_desk',
      'lp2_striped_rug',
      'lp2_low_bookshelf',
    ] as const;

    for (const id of nonSquareIds) {
      const item = findCatalogItem(id)!;
      const spec = FURNITURE_SPRITE_SPECS[id]!;
      const anchorX = spec.anchorX ?? 0.5;
      expect(anchorX, `${id} should be calibrated off-center`).not.toBeCloseTo(0.5, 2);

      const layouts = ([0, 1, 2, 3] as Rotation[]).map((rotation) => ({
        rotation,
        layout: furnitureSpriteLayout(item, rotation),
      }));

      for (const { rotation, layout } of layouts) {
        const { width: w, depth: d } = rotatedSize(item, rotation);
        const centerX = (w - d) * (TILE_WIDTH / 4);
        const mirrored = rotation === 1 || rotation === 3;
        expect(layout.flipped).toBe(mirrored);
        expect(layout.effectiveAnchorX).toBeCloseTo(mirrored ? 1 - anchorX : anchorX, 5);
        // Base vertex lands on the diamond center for every rotation.
        expect(layout.left + layout.effectiveAnchorX * layout.width).toBeCloseTo(centerX, 1);
      }

      // Mirrored rotations are symmetric around the sprite midline.
      expect(layouts[1]!.layout.effectiveAnchorX + layouts[0]!.layout.effectiveAnchorX).toBeCloseTo(1, 5);
      expect(layouts[3]!.layout.effectiveAnchorX + layouts[2]!.layout.effectiveAnchorX).toBeCloseTo(1, 5);
      expect(layouts[1]!.layout.effectiveAnchorX).toBeCloseTo(layouts[3]!.layout.effectiveAnchorX, 5);
    }
  });

  it('mirrors optional horizontal anchor offsets when flipped', () => {
    const vase = findCatalogItem('lp2_bud_vase')!;
    const rot0 = furnitureSpriteLayout(vase, 0);
    const rot1 = furnitureSpriteLayout(vase, 1);
    const center0 = rot0.left + rot0.width / 2;
    const center1 = rot1.left + rot1.width / 2;
    expect(center0).toBeLessThan(0);
    expect(center1).toBeCloseTo(-center0, 1);
  });
});

describe('FurnitureSprite rendering', () => {
  it('renders /assets/furniture/<id>.png in both world mode and icon (drawer) mode for every catalog item', () => {
    for (const item of CATALOG) {
      const expectedSrc = `/assets/furniture/${item.id}.png`;

      const worldHtml = renderToStaticMarkup(createElement(FurnitureSprite, { item }));
      expect(worldHtml).toContain('<img');
      expect(worldHtml).toContain(`src="${expectedSrc}"`);

      const iconHtml = renderToStaticMarkup(createElement(FurnitureSprite, { item, icon: true }));
      expect(iconHtml).toContain('<img');
      expect(iconHtml).toContain(`src="${expectedSrc}"`);
      expect(iconHtml).toContain('object-contain');
    }
  });

  it('mirrors horizontally with scaleX(-1) on rotations 1 and 3, and not on rotations 0 and 2', () => {
    const sofa = findCatalogItem('lp2_linen_sofa')!;

    for (const icon of [false, true]) {
      for (const rotation of [0, 2] as Rotation[]) {
        const html = renderToStaticMarkup(createElement(FurnitureSprite, { item: sofa, rotation, icon }));
        expect(html).not.toContain('scaleX(-1)');
      }
      for (const rotation of [1, 3] as Rotation[]) {
        const html = renderToStaticMarkup(createElement(FurnitureSprite, { item: sofa, rotation, icon }));
        expect(html).toContain('scaleX(-1)');
      }
    }
  });

  it('renders the default variant with no filter and every secondary variant with a CSS filter', () => {
    for (const item of CATALOG) {
      const defaultVariant = item.variants[0];
      expect(variantFilter(item, undefined)).toBeUndefined();
      expect(variantFilter(item, null)).toBeUndefined();
      expect(variantFilter(item, defaultVariant.id)).toBeUndefined();
      expect(variantFilter(item, 'unknown-variant')).toBeUndefined();

      const defaultWorldHtml = renderToStaticMarkup(
        createElement(FurnitureSprite, { item, variant: defaultVariant.id }),
      );
      expect(defaultWorldHtml).not.toContain('filter:');

      const omittedVariantHtml = renderToStaticMarkup(
        createElement(FurnitureSprite, { item }),
      );
      expect(omittedVariantHtml).not.toContain('filter:');

      for (const secondary of item.variants.slice(1)) {
        const cssFilter = variantFilter(item, secondary.id);
        expect(cssFilter, `expected filter for ${item.id}/${secondary.id}`).toBeTruthy();

        const secondaryWorldHtml = renderToStaticMarkup(
          createElement(FurnitureSprite, { item, variant: secondary.id }),
        );
        expect(secondaryWorldHtml).toContain(`filter:${cssFilter}`);

        const secondaryIconHtml = renderToStaticMarkup(
          createElement(FurnitureSprite, { item, variant: secondary.id, icon: true }),
        );
        expect(secondaryIconHtml).toContain(`filter:${cssFilter}`);
      }
    }
  });

  it('renders a pointer-capturing hit path only when hittable is true in world mode', () => {
    const sofa = findCatalogItem('lp2_linen_sofa')!;
    const rug = findCatalogItem('lp2_striped_rug')!;

    const passiveHtml = renderToStaticMarkup(createElement(FurnitureSprite, { item: sofa }));
    expect(passiveHtml).not.toContain('pointer-events="all"');

    const hittableSofaHtml = renderToStaticMarkup(
      createElement(FurnitureSprite, { item: sofa, hittable: true }),
    );
    expect(hittableSofaHtml).toContain('pointer-events="all"');
    expect(hittableSofaHtml).toContain(furnitureHitPath(sofa, 0));

    const hittableRugHtml = renderToStaticMarkup(
      createElement(FurnitureSprite, { item: rug, rotation: 1, hittable: true }),
    );
    expect(hittableRugHtml).toContain('pointer-events="all"');
    expect(hittableRugHtml).toContain(furnitureHitPath(rug, 1));
  });
});
