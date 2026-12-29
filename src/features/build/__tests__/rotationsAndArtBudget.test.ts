// @vitest-environment happy-dom
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SUNLIT_LAYOUT } from '@/engine/layout/definitions';
import { objectKey } from '@/engine/layout/ops';
import { resolveSunlitHub } from '@/engine/sunlitHubLevel';
import { button, mount } from '@/features/shared/__tests__/dom';
import { BuildActionCard } from '../BuildActionCard';
import { nextFacing } from '../buildGrid';
import { canRotateItem, distinctFacingsOf, mapItem } from '../buildItem';
import { useBuildStore } from '../buildStore';
import { CATALOG } from '../catalog';
import { heldOf, heldSprites } from '../held';
import {
  FURNITURE_SPRITE_SPECS, furnitureSpriteLayout, FURNITURE_NB3_PRELOAD_URLS, toEngineFurniture,
} from '../nb3Furniture';

const store = useBuildStore.getState;

describe('rotations: distinct legal facings only', () => {
  beforeEach(async () => {
    store().reset();
    await store().hydrate({ spaceId: null, userId: null, worldId: null });
    store().enter();
  });
  afterEach(() => {
    store().reset();
    document.body.innerHTML = '';
  });

  it('disables Rotate and refuses no-op turns for 1-facing assemblies like bar_frame', async () => {
    const barFrame = mapItem('bar_frame')!;
    expect(distinctFacingsOf(barFrame)).toEqual([0]);
    expect(canRotateItem(barFrame)).toBe(false);
    expect(nextFacing(0, barFrame)).toBe(0);

    const card = await mount(createElement(BuildActionCard));
    try {
      await act(async () => { store().select(objectKey('bar_frame')); });
      const rotateBtn = button('Rotate')!;
      expect(rotateBtn.disabled).toBe(true);
      expect(store().rotate()).toBe(false);

      // In hand as well, bar_frame cannot rotate.
      await act(async () => { store().startMoving(); });
      expect(button('Rotate')!.disabled).toBe(true);
      expect(store().rotate()).toBe(false);
      expect(store().rotation).toBe(0);
    } finally {
      await card.unmount();
    }
  });

  it('never offers no-op turns for assemblies declared with 4 rotations when no rear art exists', () => {
    for (const id of ['pendant_0', 'bar_stool_0', 'round_table', 'floor_lamp', 'mantel_candles']) {
      const item = mapItem(id)!;
      const facings = distinctFacingsOf(item);
      expect(facings).toEqual([0, 1]);
      expect(nextFacing(0, item)).toBe(1);
      expect(nextFacing(1, item)).toBe(0);
      // Even if a stored row somehow held rotation 2 or 3, nextFacing advances to a distinct visual facing.
      expect(nextFacing(2, item)).toBe(1);
      expect(nextFacing(3, item)).toBe(0);
    }
  });

  it.each(['sofa', 'armchair', 'study_desk', 'desk_chair', 'side_chair', 'round_chair_a', 'round_chair_b', 'square_chair_a', 'square_chair_b'])(
    'uses distinct preloaded map art for each held and placed facing of %s', (id) => {
      const item = mapItem(id)!;
      const visuals = new Set<string>();
      for (const rotation of distinctFacingsOf(item)) {
        const { layout } = resolveSunlitHub({
          objects: [{
            object_id: id, revision: 1, state: 'placed', level_id: 'ground',
            pos_x: 20, pos_y: 24, rotation, host_key: null,
          }],
          deletedObjectIds: [],
        });
        const { spriteUrl, flipX } = layout.objects.find((object) => object.id === id)!;
        expect(layout.requiredUrls).toContain(spriteUrl);
        expect(existsSync(join(process.cwd(), 'public', spriteUrl))).toBe(true);
        const ghost = heldSprites(store().layout, item, null, rotation, objectKey(id));
        expect(ghost.objects.find((object) => object.id === id)).toMatchObject({ spriteUrl, flipX });
        visuals.add(JSON.stringify([spriteUrl, flipX]));
      }
      expect(visuals.size).toBe(distinctFacingsOf(item).length);
    },
  );

  it('renders square_chair_b (item_77_bistro_chair_red_rear.webp) accurately on placed map and drag ghost at both facings', () => {
    const key = objectKey('square_chair_b');
    store().select(key);
    store().startMoving();
    store().aimAt(20, 24, 'pointer', 'ground');

    const ghost0 = heldOf(store())!;
    expect(ghost0.objects).toHaveLength(1);
    expect(ghost0.objects[0]!.spriteUrl).toBe('/assets/hubs/sunlit/item_77_bistro_chair_red_rear.webp');
    expect(ghost0.objects[0]!.flipX).toBe(false);

    expect(store().rotate()).toBe(true);
    expect(store().rotation).toBe(1);
    const ghost1 = heldOf(store())!;
    expect(ghost1.objects[0]!.spriteUrl).toBe('/assets/hubs/sunlit/item_77_bistro_chair_red_rear.webp');
    expect(ghost1.objects[0]!.flipX).toBe(true);

    // Commit and verify the placed map matches the drag ghost exactly.
    expect(store().confirm()).toBe(true);
    const hub = resolveSunlitHub(store().edits!);
    const placedChair = hub.layout.objects.find((o) => o.id === 'square_chair_b')!;
    expect(placedChair.spriteUrl).toBe('/assets/hubs/sunlit/item_77_bistro_chair_red_rear.webp');
    expect(placedChair.flipX).toBe(true);
  });

  it('preloads each production facing and agrees on placed and held sprites', () => {
    for (const item of CATALOG) {
      const spec = FURNITURE_SPRITE_SPECS[item.id]!;
      const facings = distinctFacingsOf(item);
      const visuals = new Set<string>();
      store().selectCatalogItem(item.id);
      store().aimAt(20, 24, 'pointer', 'ground');
      for (const rotation of facings) {
        const src = rotation >= 2 ? spec.rearSrc : spec.src;
        expect(existsSync(join(process.cwd(), 'public', src!))).toBe(true);
        expect(FURNITURE_NB3_PRELOAD_URLS).toContain(src);
        const layout = furnitureSpriteLayout(item, rotation);
        expect(layout).toMatchObject({ src, flipped: rotation % 2 === 1 });
        visuals.add(JSON.stringify([src, layout.flipped]));
        const [placed] = toEngineFurniture([{
          id: item.id, catalog_item_id: item.id, tile_x: 20, tile_y: 24, elevation: 0, rotation, variant: item.variants[0]!.id,
        }]);
        expect(placed!.spriteUrl).toBe(src);
        expect(heldOf(store())!.furniture[0]).toMatchObject({ spriteUrl: src, rotation: rotation * 90 });
        store().rotate();
      }
      expect(visuals.size).toBe(facings.length);
    }
  });

  it('ensures every movable assembly and catalog item only exposes distinct legal facings', () => {
    for (const item of CATALOG) {
      const facings = distinctFacingsOf(item);
      expect(facings.length).toBeGreaterThanOrEqual(1);
      expect(new Set(facings).size).toBe(facings.length);
    }
    for (const assembly of SUNLIT_LAYOUT.assemblies) {
      if (!assembly.movable || !assembly.deletable) continue;
      const item = mapItem(assembly.id);
      if (!item) continue;
      const facings = distinctFacingsOf(item);
      expect(facings.length).toBeGreaterThanOrEqual(1);
      expect(facings.every((r) => assembly.rotations.includes(r))).toBe(true);
    }
  });
});

describe('art payload budget', () => {
  const MAX_COMBINED_BYTES = 8_000_000;
  const sunlitDir = join(process.cwd(), 'public/assets/hubs/sunlit');
  const furnitureDir = join(process.cwd(), 'public/assets/furniture');

  function listFiles(dir: string): { name: string; bytes: number }[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const name = join(dir, entry.name);
      return entry.isDirectory() ? listFiles(name) : [{ name, bytes: statSync(name).size }];
    });
  }

  it('keeps all sunlit hub map art in WebP format and combined map + furniture art under 8 MB', () => {
    const hubFiles = listFiles(sunlitDir);
    const furnitureFiles = listFiles(furnitureDir);

    expect(hubFiles.length).toBeGreaterThan(0);
    expect(furnitureFiles.length).toBeGreaterThan(0);

    for (const file of hubFiles) {
      const header = readFileSync(file.name).subarray(0, 12);
      expect(header.toString('latin1', 0, 4)).toBe('RIFF');
      expect(header.toString('latin1', 8, 12)).toBe('WEBP');
      expect(extname(file.name).toLowerCase()).toBe('.webp');
    }

    const totalBytes = [...hubFiles, ...furnitureFiles].reduce((sum, file) => sum + file.bytes, 0);
    expect(totalBytes).toBeLessThan(MAX_COMBINED_BYTES);
  });
});
