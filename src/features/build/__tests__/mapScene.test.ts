import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SUNLIT_LAYOUT } from '@/engine/layout/definitions';
import { furnitureKey, objectKey } from '@/engine/layout/ops';
import { furnitureSpriteId } from '@/engine/layout/resolve';
import { resolveSunlitHub } from '@/engine/sunlitHubLevel';
import { isArrangeable, levelOf } from '../arrange';
import { useBuildStore } from '../buildStore';
import { heldOf } from '../held';
import { mapScene } from '../mapScene';
import { selectables } from '../selectable';

/** What the canvas shows of the room while it is being arranged, and what of it can be selected. */

const store = useBuildStore.getState;
const room = () => resolveSunlitHub(store().edits ?? undefined).layout;
const scene = () => mapScene(store(), room());
const shown = () => scene().modularLayout!.objects.map(({ id }) => id);
const targets = () => new Map(selectables(store().layout, store().placements, store().homeLevel).map((one) => [one.key, one]));
const LOFT = 'mezzanine';

beforeEach(async () => {
  store().reset();
  await store().hydrate({ spaceId: null, userId: null, worldId: null });
  store().enter();
});
afterEach(() => { store().reset(); });

function put(id: string, x: number, y: number) {
  store().selectCatalogItem(id);
  const row = store().placeAt(x, y, 'ground')!;
  store().select(null);
  return row;
}
function hold(key: string, x: number, y: number, level: string) {
  store().select(key);
  store().startMoving();
  store().aimAt(x, y, 'pointer', level);
}

describe('the map', () => {
  it('is left alone outside of build mode', () => {
    store().done();
    const layout = room();
    expect(mapScene(store(), layout).modularLayout).toBe(layout);
    expect(scene().faded.size).toBe(0);
  });

  it('is the same object on every frame, also while something is dragged across one tile', () => {
    put('lp2_linen_sofa', 20, 24);
    hold(objectKey('study_desk'), 24, 28, 'ground');
    const layout = room();
    const first = mapScene(store(), layout);
    const next = mapScene({ ...store() }, layout);
    for (const field of ['modularLayout', 'furniture', 'faded'] as const) expect(next[field]).toBe(first[field]);
  });

  it('does not show what is in hand a second time, nor anything that is carried along', () => {
    const table = put('lp2_round_coffee_table', 20, 24);
    const lamp = put('lp2_table_lamp', 20, 24);
    store().select(objectKey('desk_papers'));
    expect(store().moveSelectedTo(21, 25, 'ground')).toBe(true);
    expect(shown()).toEqual(expect.arrayContaining(['study_desk', 'desk_lamp', 'desk_papers']));

    hold(objectKey('study_desk'), 24, 28, 'ground');
    expect(shown()).not.toContain('study_desk');
    expect(shown()).not.toContain('desk_lamp');
    expect(shown()).toContain('desk_papers');
    expect(heldOf(store())!.objects.map(({ id }) => id).toSorted()).toEqual(['desk_lamp', 'study_desk']);

    hold(furnitureKey(table.id), 24, 28, 'ground');
    expect(shown()).toContain('study_desk');
    expect(shown()).not.toContain('desk_papers');
    expect(scene().furniture).toEqual([]);
    const held = heldOf(store())!;
    expect(held.furniture.map(({ id }) => id).toSorted()).toEqual([table.id, lamp.id].toSorted());
    expect(held.objects.map(({ id }) => id)).toEqual(['desk_papers']);

    store().stepBack();
    expect(scene().furniture).toHaveLength(2);
    expect(heldOf(store())).toBeNull();
  });

  it('knows the images of what comes out of storage', () => {
    store().select(objectKey('sofa'));
    store().storeSelected();
    const url = resolveSunlitHub().layout.objects.find(({ id }) => id === 'sofa')!.spriteUrl;
    expect(room().requiredUrls).not.toContain(url);
    store().takeStored(objectKey('sofa'));
    expect(scene().modularLayout!.requiredUrls).toContain(url);
  });

  it('omits lifted animated props and carried animated children from the map while keeping them on the held preview', () => {
    expect(scene().modularLayout!.objects.find(o => o.id === 'fireplace')?.animation?.kind).toBe('flicker');
    expect(scene().modularLayout!.objects.find(o => o.id === 'mantel_candles')?.animation?.kind).toBe('flicker');

    hold(objectKey('fireplace'), 22, 26, 'ground');
    expect(shown()).not.toContain('fireplace');
    expect(shown()).not.toContain('mantel_candles');
    const heldIds = heldOf(store())!.objects.map(({ id }) => id);
    expect(heldIds).toContain('fireplace');
    expect(heldIds).toContain('mantel_candles');

    store().stepBack();
    expect(scene().modularLayout!.objects.find(o => o.id === 'fireplace')?.animation?.kind).toBe('flicker');
    expect(scene().modularLayout!.objects.find(o => o.id === 'mantel_candles')?.animation?.kind).toBe('flicker');
  });
});

describe('what one can see through', () => {
  it('is the loft while a floor below it is arranged, and nothing from up there', () => {
    const loft = room().slabs.filter(({ levelId }) => levelId === LOFT).map(({ id }) => id);
    expect(loft.length).toBeGreaterThan(0);
    const { faded } = scene();
    for (const id of [...loft, 'study_desk', 'desk_lamp', 'mezz_bookshelf_1']) expect(faded.has(id)).toBe(true);
    for (const id of ['sofa', 'espresso_counter', 'counter_long', 'atrium_tree']) expect(faded.has(id)).toBe(false);
    store().setLevel(LOFT);
    expect(scene().faded.size).toBe(0);
    store().setLevel('lounge');
    expect(scene().faded).toEqual(faded);
  });

  it('is also what stands in front of the place in hand, and is solid again once that moves on', () => {
    const tree = put('lp2_olive_tree', 23, 27);
    const stool = put('lp2_rattan_stool', 28, 30);
    const id = furnitureSpriteId(tree.id);
    hold(furnitureKey(stool.id), 22, 26, 'ground');
    expect(scene().faded.has(id)).toBe(true);
    store().aimAt(28, 32, 'pointer', 'ground');
    expect(scene().faded.has(id)).toBe(false);
  });
});

describe('what can be selected', () => {
  it('is every object of the map that stands on something, by its name, and all furniture', () => {
    const sofa = put('lp2_linen_sofa', 20, 24);
    const all = targets();
    const objects = SUNLIT_LAYOUT.assemblies.filter(isArrangeable);
    expect([...all.keys()].toSorted())
      .toEqual([furnitureKey(sofa.id), ...objects.map(({ id }) => objectKey(id))].toSorted());
    for (const { id, label } of objects) expect(all.get(objectKey(id))!.label).toBe(label);
    for (const { bounds, hit } of all.values()) {
      expect(bounds.right - bounds.left).toBeGreaterThan(0);
      expect(hit).toMatch(/^M/);
    }
    expect(all.get(objectKey('desk_lamp'))!.small).toBe(true);
    expect(all.get(objectKey('study_desk'))!.small).toBe(false);
  });

  it('lets a tap through what is on the loft, for as long as a floor below is arranged', () => {
    const through = () => [...targets().values()].filter(({ throughDeck }) => throughDeck).map(({ key }) => key);
    const onLoft = [...targets().keys()].filter((key) => levelOf(store().layout, key) === LOFT);
    expect(onLoft).toEqual(expect.arrayContaining(['study_desk', 'desk_lamp'].map(objectKey)));
    expect(onLoft).not.toContain(objectKey('sofa'));
    for (const level of ['terrace', 'ground', 'lounge']) {
      store().setLevel(level);
      expect(through()).toEqual(onLoft);
    }
    store().setLevel(LOFT);
    expect(through()).toEqual([]);
    // A lamp comes before the desk that it stands on.
    expect(targets().get(objectKey('desk_lamp'))!.zIndex).toBeGreaterThan(targets().get(objectKey('study_desk'))!.zIndex);
  });

  it('is no longer there once it is in storage', () => {
    store().select(objectKey('study_desk'));
    store().storeSelected();
    for (const id of ['study_desk', 'desk_lamp', 'desk_papers']) expect(targets().has(objectKey(id))).toBe(false);
  });
});
