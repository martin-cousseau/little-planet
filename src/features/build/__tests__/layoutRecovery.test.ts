import { describe, expect, it } from 'vitest';
import { SUNLIT_LAYOUT } from '@/engine/layout/definitions';
import { applyOps, type LayoutOp, type ObjectOverride } from '@/engine/layout/ops';
import { homePosition, reachesEveryLevel } from '@/engine/layout/validate';
import { platformKey, type Platforms } from '@/engine/layout/structure';
import { arrangeLevel, resolveWalkGrid } from '@/engine/sunlitHubLevel';
import { CATALOG } from '../catalog';
import { planLayoutOps, withGeometry, type LayoutContents } from '../layoutCommit';
import { toRequestOps, type LayoutPlacement } from '../layoutContracts';
import { findLayoutFault, recoverLayout } from '../layoutRecovery';
import { layoutEdits } from '../layoutWorld';
import { placed, testId } from './fakeDatabase';

const layoutOf = (contents: Partial<LayoutContents> = {}): LayoutContents =>
  ({ furniture: [], objects: [], deletedObjectIds: [], platforms: {}, ...contents });
const at = (object_id: string, level_id: string, pos_x: number, pos_y: number, more: object = {}): ObjectOverride =>
  ({ object_id, state: 'placed', revision: 1, level_id, pos_x, pos_y, rotation: 0, host_key: null, ...more });
const cells = (value: 'lounge' | 'ground', points: readonly (readonly [number, number])[], revision = 1): Platforms =>
  Object.fromEntries(points.map(([x, y]) => [platformKey(x, y), { value, revision }]));
const stool = (index: number, tile_x: number, tile_y: number, more: Partial<LayoutPlacement> = {}) =>
  placed({ id: testId(index), catalog_item_id: 'lp2_rattan_stool', level_id: 'ground', tile_x, tile_y, ...more });
const stairs = (pos_x: number, pos_y: number, revision = 1) => at('main_staircase', 'ground', pos_x, pos_y, { rotation: 1, revision });

/** What was mended, by what it now says. */
function mendedOf(layout: LayoutContents) {
  const { layout: mended, repair } = recoverLayout(layout);
  expect(findLayoutFault(mended)).toBeNull();
  expect(reachesEveryLevel(resolveWalkGrid(layoutEdits(mended)))).toBe(true);
  // Saving the repair gives exactly the room that has been shown.
  const revision = 99;
  const saved = repair.reduce<LayoutContents>((room, op) => {
    switch (op.op) {
      case 'platform.set': return { ...room, platforms: { ...room.platforms,
        ...Object.fromEntries(Object.entries(op.changes).map(([key, value]) => [key, { value, revision }])) } };
      case 'furniture.update': return { ...room, furniture: room.furniture.map((row) =>
        (row.id === op.id ? { ...row, stored: true, host_key: null, host_x: null, host_y: null } : row)) };
      case 'object.default':
      case 'object.store': return { ...room, objects: room.objects.map((row) =>
        (row.object_id === op.object_id ? { object_id: row.object_id, revision, state: op.op === 'object.store' ? 'stored' : 'default' } : row)) };
      default: throw new Error(`A repair never does ${op.op}`);
    }
  }, layout);
  const shape = ({ objects, furniture, platforms = {} }: LayoutContents) => ({
    objects: objects.map(({ object_id, state }) => [object_id, state]),
    furniture, platforms: Object.entries(platforms).map(([key, { value }]) => [key, value]),
  });
  expect(shape(saved)).toEqual(shape(mended));
  return { mended, repair };
}

describe('a stored layout that does not hold together', () => {
  it('leaves a sound layout exactly as it is', () => {
    const layout = layoutOf({
      objects: [stairs(16, 4), at('lounge_steps', 'lounge', 17, 25)],
      platforms: cells('lounge', [[16, 25], [16, 26], [16, 27]]),
      furniture: [stool(1, 22, 22)],
    });
    const recovered = recoverLayout(layout);
    expect(recovered.layout).toBe(layout);
    expect(recovered.repair).toEqual([]);
  });

  it.each([
    ['a mounted frame on the open floor', at('bar_frame', 'ground', 20, 22), 'mount'],
    ['a railing away from its edge', at('railing_south_0', 'ground', 20, 22), 'unknown'],
    ['a small thing on nothing', at('mantel_clock', 'ground', 20, 22), 'surface'],
    ['a small thing on a host that is not there', at('mantel_clock', 'ground', 0, 0, { host_key: 'a:entrance_arch' }), 'surface'],
    ['a part of the building', at('shell_walls', 'ground', 20, 22), 'unknown'],
    ['an object that this map does not have', at('spaceship', 'ground', 20, 22), 'unknown'],
    ['a column outside of the loft', at('column_0', 'ground', 22, 22), 'unknown'],
    ['a sofa on a level that does not exist', at('sofa', 'attic', 20, 22), 'outside'],
  ])('puts back only %s', (_, row, problem) => {
    const chair = stool(1, 22, 26);
    const armchair = at('armchair', 'ground', 24, 22);
    const layout = layoutOf({ objects: [armchair, row], furniture: [chair] });
    expect(findLayoutFault(layout)).toEqual({ keys: [`a:${row.object_id}`], problem });
    const { mended } = mendedOf(layout);
    expect(mended.furniture).toEqual([chair]);
    expect(mended.objects).toEqual([armchair, { object_id: row.object_id, revision: 1, state: 'default' }]);
  });

  it('puts back an unhosted clock above lowered floor, and keeps the floor lowered', () => {
    const platforms = cells('ground', [[8, 22]]);
    const { mended } = mendedOf(layoutOf({ platforms, objects: [at('mantel_clock', 'lounge', 8, 22)] }));
    expect(mended.objects).toEqual([expect.objectContaining({ object_id: 'mantel_clock', state: 'default' })]);
    expect(mended.platforms).toEqual(platforms);
  });

  it('raises the platform again below what stands on it by default', () => {
    const { mended, repair } = mendedOf(layoutOf({ platforms: cells('ground', [[7, 25]]), furniture: [stool(1, 22, 22)] }));
    expect(mended.platforms).toEqual({ 'p:7:25': { value: null, revision: 1 } });
    expect(repair).toEqual([{ op: 'platform.set', changes: { 'p:7:25': null } }]);
  });

  it('needs enough platform behind the steps', () => {
    const objects = [at('lounge_steps', 'lounge', 17, 25)];
    const two = layoutOf({ objects, platforms: cells('lounge', [[16, 25], [16, 26]]) });
    expect(mendedOf(two).mended.objects[0]!.state).toBe('default');
    expect(findLayoutFault(layoutOf({ objects, platforms: cells('lounge', [[16, 25], [16, 26], [16, 27]]) }))).toBeNull();
  });

  it.each(['main_staircase', 'lounge_steps', 'lounge_platform'])('never leaves %s in storage', (object_id) => {
    const { repair } = mendedOf(layoutOf({ objects: [{ object_id, revision: 1, state: 'stored' }] }));
    expect(repair).toEqual([{ op: 'object.default', object_id }]);
  });

  it('moves the stairs back when their foot is in a planter, and leaves the rest of the room', () => {
    const sofa = at('sofa', 'ground', 24, 26);
    const { mended } = mendedOf(layoutOf({ objects: [stairs(16, 6, 2), sofa], furniture: [stool(1, 22, 22)] }));
    expect(mended.objects).toEqual([{ object_id: 'main_staircase', revision: 2, state: 'default' }, sofa]);
    expect(mended.furniture[0]!.stored).toBe(false);
  });

  it('keeps the stairs and the platform apart, since one may be fine without the other', () => {
    const extension = {
      objects: [at('lounge_steps', 'lounge', 17, 25)], platforms: cells('lounge', [[16, 25], [16, 26], [16, 27]]),
    };
    const badStairs = mendedOf(layoutOf({ ...extension, objects: [...extension.objects, stairs(16, 6, 2)] }));
    expect(badStairs.repair).toEqual([{ op: 'object.default', object_id: 'main_staircase' }]);
    const badPlatform = mendedOf(layoutOf({ objects: [stairs(16, 4)], platforms: cells('ground', [[7, 25]], 2) }));
    expect(badPlatform.mended.objects[0]!.state).toBe('placed');
    expect(badPlatform.repair).toEqual([{ op: 'platform.set', changes: { 'p:7:25': null } }]);
  });

  describe('lets the latest change give way', () => {
    const onStairs = (layout_revision: number) => stool(1, 18, 6, { layout_revision });

    it('when an old tab puts furniture onto stairs that were moved before', () => {
      const { mended, repair } = mendedOf(layoutOf({ objects: [stairs(16, 4, 5)], furniture: [onStairs(6), stool(2, 22, 22)] }));
      expect(mended.objects[0]!.state).toBe('placed');
      expect(repair).toEqual([{ op: 'furniture.update', id: testId(1), stored: true }]);
    });

    it('when stairs are moved onto furniture that stood there before', () => {
      const { mended, repair } = mendedOf(layoutOf({ objects: [stairs(16, 4, 5)], furniture: [onStairs(4)] }));
      expect(mended.furniture[0]!.stored).toBe(false);
      expect(repair).toEqual([{ op: 'object.default', object_id: 'main_staircase' }]);
    });
  });

  it('stores furniture that stood on a part of the platform that is gone, and nothing else', () => {
    const platforms = { ...cells('lounge', [[9, 22], [9, 23], [9, 24]], 2), ...cells('ground', [[7, 25]], 3) };
    const furniture = [stool(1, 9, 23, { level_id: 'lounge', layout_revision: 2 }), stool(2, 22, 22)];
    const { mended } = mendedOf(layoutOf({ platforms, furniture }));
    expect(mended.furniture.map(({ stored }) => stored)).toEqual([true, false]);
  });

  it('never moves furniture that was already oddly placed before floors could change', () => {
    // On the stairs, inside of the sofa, above the ground, and around a part of the floor.
    const furniture = [stool(1, 12, 19), stool(2, 7, 26, { level_id: 'lounge' }), stool(3, 22, 22, { level_id: 'mezzanine' })];
    for (let x = 19; x <= 25; x++) {
      for (let y = 23; y <= 29; y++) {
        if (x === 19 || x === 25 || y === 23 || y === 29) furniture.push(stool(furniture.length + 1, x, y));
      }
    }
    const layout = layoutOf({ objects: [stairs(16, 4)], furniture });
    expect(recoverLayout(layout).layout).toBe(layout);
  });

  it('sends an object to storage if its own place is taken or its host is gone', () => {
    const armchair = { ...homePosition('sofa')!, object_id: 'armchair', revision: 1, state: 'placed' } as const;
    const taken = mendedOf(layoutOf({ objects: [armchair, at('sofa', 'attic', 20, 22, { revision: 2 })] }));
    expect(taken.repair).toEqual([{ op: 'object.store', object_id: 'sofa' }]);
    expect(taken.mended.objects[0]).toBe(armchair);
    const orphan = mendedOf(layoutOf({ deletedObjectIds: ['fireplace'], objects: [at('mantel_clock', 'lounge', 8, 22)] }));
    expect(orphan.repair).toEqual([{ op: 'object.store', object_id: 'mantel_clock' }]);
  });

  it('never brings back what was deleted forever', () => {
    const deletedObjectIds = ['column_0', 'fireplace', 'railing_south_0', 'sofa'];
    const { mended } = mendedOf(layoutOf({ deletedObjectIds, objects: [stairs(16, 6), at('bar_frame', 'ground', 20, 22)] }));
    expect(mended.deletedObjectIds).toEqual(deletedObjectIds);
    expect(mended.objects.some(({ object_id }) => deletedObjectIds.includes(object_id))).toBe(false);
    const { segments, props } = arrangeLevel(layoutEdits(mended));
    const gone = SUNLIT_LAYOUT.assemblies.filter(({ id }) => deletedObjectIds.includes(id)).flatMap(({ members }) => members);
    expect([...segments, ...props].filter(({ id }) => gone.includes(id))).toEqual([]);
  });

  it('holds for the default map, whatever was deleted from it, so that a reset always goes through', () => {
    const deletable = SUNLIT_LAYOUT.assemblies.filter((assembly) => assembly.deletable).map(({ id }) => id);
    for (const deletedObjectIds of [deletable, ...deletable.map((id) => [id])]) {
      const objects = SUNLIT_LAYOUT.assemblies.flatMap(({ id, movable, host }): ObjectOverride[] =>
        (movable && !deletedObjectIds.includes(id)
          ? [{ object_id: id, revision: 1, state: host && deletedObjectIds.includes(host) ? 'stored' : 'default' }] : []));
      expect(findLayoutFault(layoutOf({ deletedObjectIds, objects }))).toBeNull();
    }
  });
});

describe('any sequence of edits', () => {
  /** Always the same numbers, so that a failure can be repeated. */
  function dice(seed: number) {
    let state = seed;
    const next = () => (state = (state * 1_664_525 + 1_013_904_223) >>> 0) / 2 ** 32;
    const int = (from: number, to: number) => from + Math.floor(next() * (to - from + 1));
    return { int, chance: (share: number) => next() < share, pick: <T>(list: readonly T[]) => list[int(0, list.length - 1)]! };
  }
  type Dice = ReturnType<typeof dice>;
  type Op = LayoutOp<LayoutPlacement>;
  const LEVELS = ['ground', 'lounge', 'mezzanine'];

  function anyEdit({ int, chance, pick }: Dice, index: number): Op[] {
    const level_id = pick(LEVELS);
    const spot = { level_id, pos_x: int(1, 30), pos_y: int(1, 32), rotation: int(0, 1) as 0 | 1, host_key: null };
    if (chance(0.3)) {
      const item = pick(CATALOG);
      return [{ kind: 'furniture.insert', item: placed({
        id: testId(index), catalog_item_id: item.id, variant: item.variants[0]!.id,
        tile_x: spot.pos_x, tile_y: spot.pos_y, rotation: spot.rotation, level_id,
      }) }];
    }
    if (chance(0.3)) {
      const value = pick(['lounge', 'ground', null] as const);
      const [x, y] = [int(1, 17), int(17, 30)];
      return Array.from({ length: int(1, 9) }, (_, i): Op =>
        ({ kind: 'platform.set', key: platformKey(x + (i % 3), y + Math.floor(i / 3)), value, baseRevision: 0 }));
    }
    if (chance(0.3)) {
      return [{ kind: 'object.set', objectId: 'main_staircase', baseRevision: 0, position:
        { ...(chance(0.5) ? { pos_x: 16, pos_y: int(1, 12), rotation: 1 } : { pos_x: int(1, 11), pos_y: 17, rotation: 0 }),
          level_id: 'ground', host_key: null } }];
    }
    const { id: objectId, deletable } = pick(SUNLIT_LAYOUT.assemblies.filter(({ movable }) => movable));
    if (deletable && chance(0.3)) return [{ kind: 'object.store', objectId, baseRevision: 0 }];
    if (chance(0.2)) return [{ kind: 'object.default', objectId, baseRevision: 0 }];
    return [{ kind: 'object.set', objectId, baseRevision: 0, position: spot }];
  }

  const stamp = (layout: LayoutContents, ops: readonly Op[], revision: number): LayoutContents => {
    const next = applyOps({ revision, ...layout }, ops);
    return {
      ...next,
      objects: next.objects.map((row) => (layout.objects.includes(row) ? row : { ...row, revision })),
      furniture: next.furniture.map((row) => (layout.furniture.includes(row) ? row : { ...row, layout_revision: revision })),
      platforms: Object.fromEntries(Object.entries(next.platforms ?? {}).map(([key, cell]) =>
        [key, layout.platforms?.[key] === cell ? cell : { ...cell, revision }])),
    };
  };

  it.each([1, 2, 3])('that was allowed leaves a room without a fault (%i)', (seed) => {
    const roll = dice(seed * 7919);
    let layout = layoutOf();
    let accepted = 0;
    for (let i = 1; i <= 150; i++) {
      const ops = anyEdit(roll, i);
      const plan = planLayoutOps(layout, toRequestOps(ops));
      if (!plan.ok) continue;
      accepted++;
      layout = stamp(layout, withGeometry(ops, plan.geometry), i);
      expect(findLayoutFault(layout), JSON.stringify(ops)).toBeNull();
    }
    expect(accepted).toBeGreaterThan(20);
  });

  it.each([1, 2, 3])('that nobody has checked can still be mended (%i)', (seed) => {
    const roll = dice(seed * 104_729);
    for (let room = 0; room < 12; room++) {
      let layout = layoutOf({
        deletedObjectIds: SUNLIT_LAYOUT.assemblies.filter(({ deletable }) => deletable && roll.chance(0.1)).map(({ id }) => id),
      });
      for (let i = 1; i <= 12; i++) {
        const ops = anyEdit(roll, i).filter((op) => !('objectId' in op) || !layout.deletedObjectIds.includes(op.objectId));
        layout = stamp(layout, ops, roll.int(1, 20));
      }
      expect(mendedOf(layout).mended.deletedObjectIds).toEqual(layout.deletedObjectIds);
    }
  });
});
