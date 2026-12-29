import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GROUND, LOFT, openHub, playerAt } from '@/engine/__tests__/hubView';
import { worldToScreen } from '@/engine/isoMath';
import { SUNLIT_LAYOUT } from '@/engine/layout/definitions';
import { furnitureKey, objectKey, type ObjectOverride } from '@/engine/layout/ops';
import { NO_EDITS } from '@/engine/layout/resolve';
import { checkObjectSpot, homePosition, outlineOf } from '@/engine/layout/validate';
import type { IsoRenderer } from '@/engine/renderer';
import type { WalkTile, WorldSceneState } from '@/engine/types';
import { levelOf } from '../arrange';
import { aimAtPoint, floorAt, levelForTile, nearestFit, previewPlacement } from '../buildGrid';
import { aimViewOf, keyNear } from '../buildPointer';
import { useBuildStore } from '../buildStore';
import { CATALOG, findCatalogItem } from '../catalog';
import { planLayoutOps, type LayoutContents } from '../layoutCommit';
import { findLayoutFault, recoverLayout } from '../layoutRecovery';
import { layoutRoom, levelIdAt } from '../layoutWorld';
import { placed, testId } from './fakeDatabase';

const room = layoutRoom(NO_EDITS);
const { grid } = room;
const STOOL = findCatalogItem('lp2_rattan_stool')!;
const TREE = findCatalogItem('lp2_olive_tree')!;
const store = useBuildStore.getState;
/** The open floor below the loft. */
const lower = grid.under!.flat().filter((tile): tile is WalkTile => tile?.walkable === true);

describe('with the real view of the room', () => {
  let view: IsoRenderer;
  let scene: WorldSceneState;
  beforeEach(async () => {
    // The player stands on the loft. What counts is the floor that is being arranged.
    ({ renderer: view, scene } = await openHub([playerAt({ x: 12.5, y: 13.5, z: LOFT })]));
    store().reset();
  });
  afterEach(() => {
    view.destroy();
    store().reset();
  });
  const screenOf = ({ x, y }: { x: number; y: number }, z: number) =>
    worldToScreen({ x: x + 0.5, y: y + 0.5, z }, view.camera);
  const aim = (tile: { x: number; y: number }, z: number, level: string) =>
    aimAtPoint(screenOf(tile, z), aimViewOf(view), room, [], STOOL, 0, level);

  it('an item in hand goes to the floor that is being arranged', () => {
    const exact = lower.filter(({ x, y }) => {
      const aimed = aim({ x, y }, GROUND, 'ground');
      expect(aimed.level).not.toBe('mezzanine');
      return aimed.level === 'ground' && aimed.origin.x === x && aimed.origin.y === y;
    });
    // The lounge hides the others.
    expect(exact).toHaveLength(227);
    // Neither the loft nor the top of its stairs is in the way of a floor below, whichever is arranged.
    for (const level of ['terrace', 'ground', 'lounge']) {
      expect(aim({ x: 8, y: 14 }, GROUND, level)).toEqual({ origin: { x: 8, y: 14 }, level: 'ground' });
    }
    expect(aim({ x: 12, y: 13 }, LOFT, 'mezzanine')).toEqual({ origin: { x: 12, y: 13 }, level: 'mezzanine' });
  });

  it('there is no floor to aim at where only the loft is seen', () => {
    const corner = screenOf({ x: 1, y: 1 }, LOFT);
    expect(floorAt(aimViewOf(view), grid, corner, 'ground')).toBeNull();
    expect(floorAt(aimViewOf(view), grid, corner, 'mezzanine')).toMatchObject({ x: 1, y: 1 });
  });

  it('a finger next to something small on the loft means the floor below, until the loft is chosen', () => {
    store().enter('ground');
    const key = objectKey('desk_lamp');
    store().setLevel('mezzanine');
    const spot = SUNLIT_LAYOUT.assemblies.find(({ id }) => id === 'desk_lamp')!.members[0]!;
    const { aabb } = scene.modularLayout!.objects.find(({ id }) => id === spot)!;
    const middle = worldToScreen({
      x: (aabb.xMin + aabb.xMax) / 2, y: (aabb.yMin + aabb.yMax) / 2, z: (aabb.zMin + aabb.zMax) / 2,
    }, view.camera);
    expect(keyNear(view, middle, null)).toBe(key);
    store().setLevel('ground');
    expect(keyNear(view, middle, null)).not.toBe(key);
  });
});

describe('moving over the edge of a floor', () => {
  it('stays below the loft for whatever comes from below it', () => {
    // The lounge ends where the loft begins.
    for (let x = 1; x <= 8; x++) expect(levelForTile(grid, { x, y: 16 }, 'lounge'), `${x}`).toBe('ground');
    expect(levelForTile(grid, { x: 5, y: 17 }, 'mezzanine')).toBe('lounge');
    expect(levelForTile(grid, { x: 5, y: 16 }, 'mezzanine')).toBe('mezzanine');
  });

  it('is what the arrow keys do', () => {
    store().reset();
    store().enter('lounge');
    store().selectCatalogItem(STOOL.id);
    store().aimAt(5, 17, 'key', 'lounge');
    store().nudge(0, -1);
    expect(store()).toMatchObject({ aim: { x: 5, y: 16 }, level: 'ground' });
    store().reset();
  });
});

describe('headroom', () => {
  const tall = [
    ...CATALOG.filter(({ layer, footprint }) => layer === 'world' && footprint.height > 4.299),
  ];
  const objects = SUNLIT_LAYOUT.assemblies.filter(({ id, placement, movable, deletable }) =>
    placement === 'floor' && movable && deletable && (outlineOf(id, 0)?.solid ?? false));
  const fits = (id: string, x: number, y: number, level_id = 'ground') =>
    checkObjectSpot(NO_EDITS, id, { level_id, pos_x: x, pos_y: y, rotation: 0, host_key: null })?.problem ?? null;

  it('keeps furniture that would reach into the loft from standing below it', () => {
    expect(tall.map(({ id }) => id)).toEqual([TREE.id]);
    const preview = (x: number, y: number, level: string) => previewPlacement(room, [], TREE, { x, y }, 0, level);
    expect(preview(12, 13, 'ground')).toMatchObject({ ok: false, reason: 'headroom', cells: [{ ok: false }] });
    expect(preview(12, 13, 'mezzanine').ok).toBe(true);
    expect(preview(20, 24, 'ground').ok).toBe(true);
    // What is lower fits on the same tile.
    expect(previewPlacement(room, [], STOOL, { x: 12, y: 13 }, 0, 'ground').ok).toBe(true);
    const spot = nearestFit(room, [], TREE, 0, { x: 12, y: 13 }, 'ground')!;
    expect(grid.under![spot.y]![spot.x]).toBeUndefined();
  });

  it('is the same rule for objects of the map, whatever they are', () => {
    const refused = objects.filter(({ id }) => lower.some(({ x, y }) => fits(id, x, y) === 'headroom')).map(({ id }) => id);
    expect(refused).toEqual(expect.arrayContaining(
      ['bookshelf_left', 'bookshelf_right', 'mezz_bookshelf_0', 'mezz_bookshelf_1', 'fireplace', 'floor_lamp']));
    for (const { id } of objects) {
      const below = lower.filter(({ x, y }) => fits(id, x, y) === null);
      if (refused.includes(id)) {
        // Only its own place is left, in case that is below the loft.
        const home = homePosition(id)!;
        for (const { x, y } of below) expect([id, x, y]).toEqual([id, home.pos_x, home.pos_y]);
        expect(grid.tiles.flat().some(({ x, y, elevation }) => fits(id, x, y, levelIdAt(elevation)) === null), id).toBe(true);
      } else {
        expect(outlineOf(id, 0)!.height, id).toBeLessThanOrEqual(4.3);
      }
    }
  });

  it('never moves what the default room has', () => {
    for (const { id } of objects) {
      const home = homePosition(id);
      if (home) expect(checkObjectSpot(NO_EDITS, id, home), id).toBeNull();
    }
  });

  it('leaves saved rooms as they are, and does not get in the way of other changes', () => {
    const shelf: ObjectOverride = {
      object_id: 'mezz_bookshelf_0', state: 'placed', revision: 3,
      ...lower.map(({ x, y }) => ({ level_id: 'ground', pos_x: x, pos_y: y, rotation: 0 as const, host_key: null }))
        .find(({ pos_x, pos_y }) => fits('mezz_bookshelf_0', pos_x, pos_y) === 'headroom')!,
    };
    const tree = placed({
      id: testId(1), catalog_item_id: TREE.id, level_id: 'ground', tile_x: 13, tile_y: 12, layout_revision: 2,
    });
    const layout: LayoutContents = { furniture: [tree], objects: [shelf], deletedObjectIds: [], platforms: {} };
    expect(findLayoutFault(layout)).toBeNull();
    expect(recoverLayout(layout)).toEqual({ layout, repair: [] });
    const sofa = { kind: 'object.set' as const, objectId: 'sofa', baseRevision: 0,
      position: { level_id: 'ground', pos_x: 20, pos_y: 24, rotation: 0 as const, host_key: null } };
    expect(planLayoutOps(layout, [sofa]).ok).toBe(true);
    // Moving it to another spot down there is a new placement.
    expect(planLayoutOps(layout, [{
      kind: 'furniture.update', id: tree.id, baseRevision: 2, patch: { tile_x: 12, tile_y: 13, level_id: 'ground' },
    }])).toEqual({ ok: false, key: furnitureKey(tree.id), reason: 'headroom' });
  });
});

it('something new does not land on the loft, nor does it move what is up there', () => {
  store().reset();
  store().enter('mezzanine');
  store().selectCatalogItem(STOOL.id);
  const above = store().placeAt(12, 13, 'mezzanine')!;
  store().setLevel('ground');
  store().selectCatalogItem(STOOL.id);
  const below = store().placeAt(12, 13, 'ground')!;
  expect([above.level_id, below.level_id]).toEqual(['mezzanine', 'ground']);
  store().select(furnitureKey(below.id));
  expect(store().moveSelectedTo(12, 12)).toBe(true);
  expect(levelOf(store().layout, furnitureKey(below.id))).toBe('ground');
  expect(store().placements.find(({ id }) => id === above.id)).toEqual(above);
  store().reset();
});
