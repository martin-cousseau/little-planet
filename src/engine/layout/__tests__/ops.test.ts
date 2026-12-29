import { describe, expect, it } from 'vitest';
import {
  applyOps, changedKeys, invertOps, newlyDeleted, opKey, rebaseOps, revisionOf, withBaseRevision,
  type FurnitureItem, type FurniturePatch, type LayoutOp, type LayoutState, type ObjectPosition,
} from '../ops';

const item = (id: string, patch: Partial<FurnitureItem> = {}): FurnitureItem => ({
  id, catalog_item_id: 'chair', variant: 'oat', stored: false, layout_revision: 1,
  tile_x: 1, tile_y: 2, elevation: 0, rotation: 0, level_id: 'ground', host_key: null, host_x: null, host_y: null,
  ...patch,
});
const position: ObjectPosition = { level_id: 'ground', pos_x: 4, pos_y: 5, rotation: 1, host_key: null };
const state = (patch: Partial<LayoutState> = {}): LayoutState => ({
  revision: 5, furniture: [item('a'), item('b', { layout_revision: 3 })],
  objects: [{ object_id: 'sofa', revision: 4, state: 'placed', ...position }], deletedObjectIds: ['desk'], ...patch,
});

describe('applyOps', () => {
  it('applies every kind without touching what it was given', () => {
    const before = state();
    const copy = structuredClone(before);
    const after = applyOps(before, [
      { kind: 'furniture.insert', item: item('c') },
      { kind: 'furniture.update', id: 'a', baseRevision: 1, patch: { variant: 'sage' } },
      { kind: 'furniture.delete', id: 'b', baseRevision: 3 },
      { kind: 'object.store', objectId: 'sofa', baseRevision: 4 },
      { kind: 'object.set', objectId: 'lamp', baseRevision: 0, position },
    ]);
    expect(before).toEqual(copy);
    expect(after.furniture.map(({ id, variant }) => [id, variant])).toEqual([['a', 'sage'], ['c', 'oat']]);
    expect(after.objects).toEqual([
      { object_id: 'sofa', revision: 4, state: 'stored' },
      { object_id: 'lamp', revision: 0, state: 'placed', ...position },
    ]);
  });

  it('never brings back what is gone, nor adds anything twice', () => {
    const before = state();
    expect(applyOps(before, [
      { kind: 'furniture.insert', item: item('a', { variant: 'clay' }) },
      { kind: 'furniture.update', id: 'gone', baseRevision: 1, patch: { variant: 'clay' } },
      { kind: 'object.set', objectId: 'desk', baseRevision: 0, position },
      { kind: 'object.default', objectId: 'desk', baseRevision: 0 },
    ])).toEqual(before);
  });
});

describe('invertOps', () => {
  /** Deterministic, so that a failure can be repeated. */
  function random(seed: number) {
    return (below: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * below);
    };
  }
  const sorted = ({ furniture, objects }: LayoutState) => ({
    furniture: [...furniture].sort((a, b) => a.id.localeCompare(b.id)),
    // An object that was never touched and one that was put back are the same thing.
    objects: objects.filter((object) => object.state !== 'default').sort((a, b) => a.object_id.localeCompare(b.object_id)),
  });

  it('leads back exactly, for any sequence of edits', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const roll = random(seed);
      const before = state();
      const ops = Array.from({ length: 1 + roll(12) }, (_, i): LayoutOp => {
        const id = ['a', 'b', 'c', 'd'][roll(4)]!;
        const objectId = ['sofa', 'lamp', 'desk'][roll(3)]!;
        switch (roll(7)) {
          case 0: return { kind: 'furniture.insert', item: item(id, { tile_x: i }) };
          case 1: return { kind: 'furniture.update', id, baseRevision: 1, patch: { tile_x: roll(60), rotation: 2 } };
          case 2: return { kind: 'furniture.delete', id, baseRevision: 1 };
          case 3: return { kind: 'object.set', objectId, baseRevision: 0, position: { ...position, pos_x: roll(60) } };
          case 4: return { kind: 'object.store', objectId, baseRevision: 0 };
          case 5: return { kind: 'furniture.update', id, baseRevision: 1, patch: { stored: true } };
          default: return { kind: 'object.default', objectId, baseRevision: 0 };
        }
      });
      const after = applyOps(before, ops);
      expect(sorted(applyOps(after, invertOps(before, ops))), `seed ${seed}`).toEqual(sorted(before));
      expect(after.deletedObjectIds).toEqual(['desk']);
      expect(after.objects.some(({ object_id }) => object_id === 'desk')).toBe(false);
    }
  });

  it('puts something back into storage without a place, and back onto the map with all of it', () => {
    const update = (patch: FurniturePatch): LayoutOp => ({ kind: 'furniture.update', id: 'a', baseRevision: 1, patch });
    const away = state({ furniture: [item('a', { stored: true })] });
    expect(invertOps(away, [update({ stored: false, tile_x: 9, tile_y: 9, rotation: 1, level_id: 'lounge' })]))
      .toEqual([update({ stored: true })]);
    const { tile_x, tile_y, elevation, rotation, level_id, host_key, host_x, host_y } = item('a');
    expect(invertOps(state(), [update({ stored: true })]))
      .toEqual([update({ stored: false, tile_x, tile_y, elevation, rotation, level_id, host_key, host_x, host_y })]);
  });

  it('only restores the fields that were changed', () => {
    expect(invertOps(state(), [{ kind: 'furniture.update', id: 'a', baseRevision: 1, patch: { variant: 'clay' } }]))
      .toEqual([{ kind: 'furniture.update', id: 'a', baseRevision: 1, patch: { variant: 'oat' } }]);
  });
});

describe('rebaseOps', () => {
  const recolor = (id: string, baseRevision: number): LayoutOp =>
    ({ kind: 'furniture.update', id, baseRevision, patch: { variant: 'sage' } });

  it('lets edits to different things all survive', () => {
    const ops = [recolor('a', 1), { kind: 'object.store', objectId: 'lamp', baseRevision: 0 } as const];
    expect(rebaseOps(state(), ops)).toEqual({ ops, conflicts: [], deletedObjectIds: [] });
  });

  it('reports what somebody else changed, removed or added first', () => {
    expect(rebaseOps(state(), [
      recolor('b', 2), recolor('gone', 1), { kind: 'furniture.insert', item: item('a') },
      { kind: 'object.store', objectId: 'sofa', baseRevision: 0 }, recolor('a', 1),
    ]).conflicts).toEqual(['u:b', 'u:gone', 'u:a', 'a:sofa']);
  });

  it('counts removing something that is already gone as done', () => {
    expect(rebaseOps(state(), [{ kind: 'furniture.delete', id: 'gone', baseRevision: 1 }]))
      .toEqual({ ops: [], conflicts: [], deletedObjectIds: [] });
  });

  it('never carries over an edit to an object that was deleted forever', () => {
    for (const kind of ['object.store', 'object.default'] as const) {
      expect(rebaseOps(state(), [{ kind, objectId: 'desk', baseRevision: 0 }]).deletedObjectIds).toEqual(['desk']);
    }
  });

  it('follows an item that is added and edited in the same commit', () => {
    expect(rebaseOps(state(), [{ kind: 'furniture.insert', item: item('c') }, recolor('c', 0)]).conflicts).toEqual([]);
  });
});

describe('base revisions', () => {
  it('come from the state, and are written into what touches the key', () => {
    expect(['u:b', 'u:gone', 'a:sofa', 'a:lamp'].map((key) => revisionOf(state(), key))).toEqual([3, null, 4, 0]);
    const ops: LayoutOp[] = [
      { kind: 'furniture.insert', item: item('c') },
      { kind: 'furniture.delete', id: 'b', baseRevision: 1 },
      { kind: 'object.store', objectId: 'sofa', baseRevision: 0 },
    ];
    const moved = withBaseRevision(ops, (key) => (key === 'u:b' ? 9 : null));
    expect(moved.map(opKey)).toEqual(['u:c', 'u:b', 'a:sofa']);
    expect(moved).toEqual([ops[0], { ...ops[1], baseRevision: 9 }, ops[2]]);
  });
});

describe('what has changed between two confirmed layouts', () => {
  it('names an object that was deleted forever, even if nobody ever edited it', () => {
    const before = state();
    const after = state({ revision: 6, deletedObjectIds: ['desk', 'lamp'] });
    expect(newlyDeleted(before, after)).toEqual(['lamp']);
    expect([...changedKeys(before, after)]).toEqual(['a:lamp']);
    expect(newlyDeleted(after, after)).toEqual([]);
    expect([...changedKeys(after, after)]).toEqual([]);
  });
});
