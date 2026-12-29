import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ATRIUM_SPAWNS, createAtriumWorld } from '@/engine/atriumWorld';
import type { WorldPoint } from '@/engine/isoMath';
import { furnitureKey, objectKey } from '@/engine/layout/ops';
import { resolveSunlitHub } from '@/engine/sunlitHubLevel';
import { isReachable, stepOut } from '@/engine/layout/reachability';
import { carriedBy, levelOf, positionOf, storedThings } from '../arrange';
import { previewOf, useBuildStore } from '../buildStore';
import { avatarGrid } from '../placement';
import { FakeDatabase, LIVE_SCOPE, mockLayoutBackend } from './layoutBackend';

vi.mock('server-only', () => ({}));

/** The original objects of the map, arranged through the store and saved by the real route. */

const SOFA = objectKey('sofa');
const DESK = objectKey('study_desk');
const LAMP = objectKey('desk_lamp');
const PAPERS = objectKey('desk_papers');
const CLOCK = objectKey('mantel_clock');
const COFFEE_TABLE = 'lp2_round_coffee_table';
/** On the ground floor, in front of the planter. */
const OPEN = { x: 20, y: 24 };

const store = useBuildStore.getState;
const world = () => createAtriumWorld(store().edits!);
const boxOf = (member: string) => resolveSunlitHub(store().edits!).layout.objects.find(({ id }) => id === member)?.aabb;
const station = (id: string) => world().stations.find((one) => one.id === id);
const at = (key: string) => positionOf(store().layout, key.slice(2));
/** Everything that says how the room is, apart from revisions. */
const arrangement = () => ({
  furniture: store().placements.map(({ id, tile_x, tile_y, elevation, rotation, level_id, host_key }) =>
    ({ id, tile_x, tile_y, elevation, rotation, level_id, host_key })),
  objects: resolveSunlitHub(store().edits!).layout.objects.map(({ id, aabb }) => ({ id, aabb })),
  stored: storedThings(store().layout).toSorted(),
});

function move(key: string, x: number, y: number, level = 'ground') {
  store().select(key);
  return store().moveSelectedTo(x, y, level);
}
function put(catalogId: string, x: number, y: number, level = 'ground') {
  store().selectCatalogItem(catalogId);
  return store().placeAt(x, y, level)!;
}
function takeOut(key: string, x: number, y: number, level = 'ground') {
  store().takeStored(key);
  store().aimAt(x, y, 'pointer', level);
  return store().confirm();
}
/** Moves something, and expects to be told why not. */
function refusal(act: () => boolean) {
  const before = arrangement();
  store().setNotice(null);
  const steps = store().undoStack.length;
  expect(act()).toBe(false);
  expect(store().undoStack).toHaveLength(steps);
  expect(arrangement()).toEqual(before);
  return store().notice;
}

let database: FakeDatabase;
beforeEach(async () => {
  store().reset();
  ({ database } = mockLayoutBackend());
  await store().hydrate(LIVE_SCOPE);
  store().enter();
});
afterEach(() => {
  store().reset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
/** Waits until everything is saved, and checks that the server agrees. */
async function saved() {
  const shown = arrangement();
  await store().refresh();
  expect(store().notice).toBeNull();
  expect(store().layout.objects.map(({ object_id }) => object_id).toSorted())
    .toEqual(database.objects.map(({ object_id }) => object_id).toSorted());
  expect(arrangement()).toEqual(shown);
}

describe('something that stands on the floor', () => {
  it('is moved, turned, stored and put back somewhere else', async () => {
    expect(move(SOFA, OPEN.x, OPEN.y)).toBe(true);
    expect(at(SOFA)).toEqual({ level_id: 'ground', pos_x: 20, pos_y: 24, rotation: 0, host_key: null });
    const straight = boxOf('sofa')!;
    expect(straight).toMatchObject({ zMin: 0 });

    expect(store().rotate()).toBe(true);
    expect(at(SOFA)!.rotation).toBe(1);
    const turned = boxOf('sofa')!;
    expect(turned.xMax - turned.xMin).toBeCloseTo(straight.yMax - straight.yMin, 6);
    expect(turned.yMax - turned.yMin).toBeCloseTo(straight.xMax - straight.xMin, 6);
    // Two facings, so the second turn is the first one again.
    expect(store().rotate()).toBe(true);
    expect(boxOf('sofa')).toEqual(straight);

    expect(store().storeSelected()).toBe(true);
    expect(store().selectedKey).toBeNull();
    expect(storedThings(store().layout)).toEqual([SOFA]);
    expect(boxOf('sofa')).toBeUndefined();
    expect(station('living_nook')).toBeUndefined();

    expect(takeOut(SOFA, 24, 27)).toBe(true);
    expect(storedThings(store().layout)).toEqual([]);
    expect(at(SOFA)).toMatchObject({ pos_x: 24, pos_y: 27, level_id: 'ground' });
    expect(station('living_nook')).toBeDefined();
    await saved();
    expect(database.commits).toHaveLength(5);
  });

  it('blocks the floor where it is now, and no longer where it was', () => {
    const { xMin, yMin } = boxOf('sofa')!;
    const old = { x: Math.floor(xMin) + 1, y: Math.floor(yMin) + 1 };
    expect(world().grid.tiles[old.y]![old.x]!.walkable).toBe(false);
    move(SOFA, OPEN.x, OPEN.y);
    const { grid } = world();
    expect(grid.tiles[old.y]![old.x]!.walkable).toBe(true);
    expect(grid.tiles[OPEN.y + 1]![OPEN.x + 1]!.walkable).toBe(false);
  });

  it('stays in storage until it is put down, and goes back there with Cancel', () => {
    store().select(SOFA);
    store().storeSelected();
    const steps = store().undoStack.length;
    store().takeStored(SOFA);
    store().aimAt(OPEN.x, OPEN.y, 'pointer', 'ground');
    expect(previewOf(store())).toMatchObject({ ok: true });
    expect(storedThings(store().layout)).toEqual([SOFA]);
    expect(store().stepBack()).toBe(true);
    expect(store()).toMatchObject({ moving: false, selectedKey: null });
    expect(storedThings(store().layout)).toEqual([SOFA]);
    expect(store().undoStack).toHaveLength(steps);
  });

  it('is only ever put away by Remove, never destroyed', async () => {
    store().select(SOFA);
    expect(store().removeSelected()).toBe(true);
    expect(storedThings(store().layout)).toEqual([SOFA]);
    await saved();
    expect(database.objects).toEqual([expect.objectContaining({ object_id: 'sofa', state: 'stored' })]);
    expect(database.deletedObjectIds).toEqual([]);
  });

  it('cannot be chosen if it belongs to the shell or edges', () => {
    for (const id of ['entrance_arch', 'shell_walls', 'loft_fascia', 'floor_edges', 'railing_east_0', 'lounge_platform']) {
      store().select(objectKey(id));
      expect(store().selectedKey).toBeNull();
    }
  });
});

describe('something that stands on a table', () => {
  it('moves by half tiles, and to another table of the map', async () => {
    const start = boxOf('desk_lamp')!;
    store().select(LAMP);
    expect(store().nudge(1, 0)).toBe(true);
    const { x } = store().aim!;
    store().nudge(1, 0);
    expect(store().aim!.x - x).toBe(0.5);
    store().stepBack();
    expect(boxOf('desk_lamp')).toEqual(start);

    expect(move(DESK, OPEN.x, OPEN.y)).toBe(true);
    // The clock leaves the mantelpiece for the desk.
    const top = boxOf('study_desk')!;
    store().select(CLOCK);
    store().startMoving();
    let fits = false;
    for (let x = 20; x < 25 && !fits; x += 0.5) for (let y = 24; y < 26 && !fits; y += 0.5) {
      store().aimAt(x, y, 'pointer', 'ground');
      fits = previewOf(store())!.ok;
    }
    expect(fits).toBe(true);
    expect(store().confirm()).toBe(true);
    expect(at(CLOCK)).toMatchObject({ host_key: DESK, level_id: 'ground' });
    expect(boxOf('mantel_clock')!.zMin).toBeCloseTo(boxOf('desk_lamp')!.zMin, 6);
    expect(boxOf('mantel_clock')!.xMin).toBeGreaterThanOrEqual(Math.floor(top.xMin));
    expect(carriedBy(store().layout, DESK).objects.toSorted()).toEqual(['desk_lamp', 'desk_papers', 'mantel_clock']);
    await saved();
  });

  it('stands on furniture from the catalog, and goes, turns and is put away along with it', async () => {
    const table = put(COFFEE_TABLE, OPEN.x, OPEN.y);
    const key = furnitureKey(table.id);
    expect(move(LAMP, OPEN.x, OPEN.y)).toBe(true);
    expect(at(LAMP)).toEqual({ level_id: 'ground', pos_x: 0, pos_y: 0, rotation: 0, host_key: key });
    expect(boxOf('desk_lamp')!.zMin).toBeCloseTo(0.95, 6);
    const before = boxOf('desk_lamp')!;

    expect(move(key, OPEN.x + 4, OPEN.y + 2)).toBe(true);
    expect(boxOf('desk_lamp')).toMatchObject({ zMin: before.zMin });
    expect(boxOf('desk_lamp')!.xMin).toBeCloseTo(before.xMin + 4, 6);
    expect(boxOf('desk_lamp')!.yMin).toBeCloseTo(before.yMin + 2, 6);
    expect(store().rotate()).toBe(true);
    expect(carriedBy(store().layout, key).objects).toEqual(['desk_lamp']);

    // It is not from the catalog, so it must not go with the table.
    expect(store().removeSelected()).toBe(true);
    expect(store().placements).toEqual([]);
    expect(storedThings(store().layout)).toEqual([LAMP]);
    await saved();
    store().undo();
    expect(at(LAMP)).toMatchObject({ host_key: key });
    await saved();
  });

  it('is stored and comes back on any table with room for it, but never on the floor', () => {
    store().select(LAMP);
    expect(store().storeSelected()).toBe(true);
    expect(storedThings(store().layout)).toEqual([LAMP]);
    store().takeStored(LAMP);
    store().aimAt(OPEN.x, OPEN.y, 'pointer', 'ground');
    expect(previewOf(store())).toMatchObject({ ok: false, reason: 'surface' });
    expect(refusal(() => store().moveSelectedTo(OPEN.x, OPEN.y, 'ground'))).toBe('This needs room on a table.');
    store().stepBack();

    const table = put(COFFEE_TABLE, OPEN.x, OPEN.y);
    expect(takeOut(LAMP, OPEN.x + 1, OPEN.y + 1)).toBe(true);
    expect(at(LAMP)).toMatchObject({ host_key: furnitureKey(table.id), pos_x: 2, pos_y: 2 });
  });
});

describe('a table with things on it', () => {
  it('takes them, its station and its perch along, in one edit', async () => {
    const [desk, lamp, papers] = ['study_desk', 'desk_lamp', 'desk_papers'].map((id) => boxOf(id)!);
    const goals = station('goals_desk')!;
    expect(goals.z).toBeGreaterThan(4);
    expect(move(DESK, OPEN.x, OPEN.y)).toBe(true);
    const now = boxOf('study_desk')!;
    const by = { x: now.xMin - desk!.xMin, y: now.yMin - desk!.yMin, z: now.zMin - desk!.zMin };
    for (const [id, box] of [['desk_lamp', lamp!], ['desk_papers', papers!]] as const) {
      const moved = boxOf(id)!;
      expect([moved.xMin - box.xMin, moved.yMin - box.yMin, moved.zMin - box.zMin])
        .toEqual([by.x, by.y, by.z].map((value) => expect.closeTo(value, 6)));
    }
    const there = station('goals_desk')!;
    expect(there.z).toBeCloseTo(0, 6);
    expect(Math.hypot(there.x - now.xMin, there.y - now.yMin)).toBeLessThan(6);
    expect(isReachable(world().grid, there)).toBe(true);
    await saved();
    expect(database.commits).toHaveLength(1);
    expect(store().undoStack).toHaveLength(1);
  });

  it('takes the places of pets along', () => {
    const perches = () => new Map(world().petAnchors.filter(({ kind }) => kind === 'perch').map((perch) => [perch.id, perch]));
    const before = perches().get('perch_mezz_bookshelf')!;
    const { xMin, yMin } = boxOf('mezz_bookshelf_1')!;
    expect(move(objectKey('mezz_bookshelf_1'), OPEN.x, OPEN.y)).toBe(true);
    const box = boxOf('mezz_bookshelf_1')!;
    const after = perches().get('perch_mezz_bookshelf')!;
    expect(after.x - before.x).toBeCloseTo(box.xMin - xMin, 6);
    expect(after.y - before.y).toBeCloseTo(box.yMin - yMin, 6);
    expect(after.z).toBeLessThan(before.z);
    store().storeSelected();
    expect(perches().has('perch_mezz_bookshelf')).toBe(false);
  });

  it('turns them along with it, and a second turn brings everything back', () => {
    move(DESK, OPEN.x, OPEN.y);
    const before = arrangement();
    expect(store().rotate()).toBe(true);
    const desk = boxOf('study_desk')!;
    for (const id of ['desk_lamp', 'desk_papers']) {
      const { xMin, xMax, yMin, yMax } = boxOf(id)!;
      expect(xMin >= desk.xMin - 0.01 && xMax <= desk.xMax + 0.01).toBe(true);
      expect(yMin >= desk.yMin - 0.01 && yMax <= desk.yMax + 0.01).toBe(true);
    }
    expect(store().rotate()).toBe(true);
    expect(arrangement()).toEqual(before);
  });

  it('is stored without leaving anything in the air, and comes back exactly as it was', async () => {
    // A lamp that was moved on the desk, papers that never were, and something from the catalog.
    const lamp = at(LAMP)!;
    expect(lamp.host_key).toBe(DESK);
    move(DESK, OPEN.x, OPEN.y);
    const book = ['lp2_book_stack', 'lp2_table_lamp'].map((id) => {
      for (let x = OPEN.x; x < OPEN.x + 5; x++) for (let y = OPEN.y; y < OPEN.y + 3; y++) {
        store().selectCatalogItem(id);
        store().aimAt(x, y, 'pointer', 'ground');
        if (previewOf(store())!.ok && previewOf(store())!.elevation > 0) return store().placeAt(x, y, 'ground');
      }
      return null;
    }).find((row) => row !== null);
    expect(book).toMatchObject({ host_key: DESK });
    const before = arrangement();

    store().select(DESK);
    expect(store().storeSelected()).toBe(true);
    for (const id of ['study_desk', 'desk_lamp', 'desk_papers']) expect(boxOf(id)).toBeUndefined();
    expect(storedThings(store().layout)).toContain(DESK);
    expect(storedThings(store().layout)).toContain(furnitureKey(book!.id));
    expect(station('goals_desk')).toBeUndefined();
    await saved();

    expect(store().undo()).toBe(true);
    expect(arrangement()).toEqual(before);
    expect([store().redo(), store().notice, store().redoStack.length]).toEqual([true, null, 0]);
    expect(store().undo()).toBe(true);
    expect(arrangement()).toEqual(before);
    await saved();
  });

  it('brings its own things along when it is taken out of storage', () => {
    store().select(DESK);
    store().storeSelected();
    expect(takeOut(DESK, OPEN.x, OPEN.y)).toBe(true);
    expect(carriedBy(store().layout, DESK).objects.toSorted()).toEqual(['desk_lamp', 'desk_papers']);
    expect(station('goals_desk')!.z).toBeCloseTo(0, 6);
  });

  it('keeps what was put somewhere else', () => {
    const table = put(COFFEE_TABLE, OPEN.x, OPEN.y);
    move(PAPERS, OPEN.x, OPEN.y);
    const { xMin } = boxOf('desk_papers')!;
    store().select(DESK);
    store().storeSelected();
    expect(boxOf('desk_papers')!.xMin).toBe(xMin);
    expect(at(PAPERS)!.host_key).toBe(furnitureKey(table.id));
  });
});

describe('below the loft', () => {
  it('stands on the lower of two floors, and on the upper one at the same tile', async () => {
    const tile = { x: 14, y: 14 };
    const { grid } = world();
    expect(grid.under?.[tile.y]?.[tile.x]).toBeTruthy();
    store().setLevel('ground');
    expect(move(objectKey('blue_planter'), tile.x, tile.y, 'ground')).toBe(true);
    expect(levelOf(store().layout, objectKey('blue_planter'))).toBe('ground');
    expect(boxOf('blue_planter')!.zMin).toBeCloseTo(0, 6);
    expect(world().grid.under![tile.y]![tile.x]!.walkable).toBe(false);
    expect(world().grid.tiles[tile.y]![tile.x]!.walkable).toBe(grid.tiles[tile.y]![tile.x]!.walkable);
    await saved();
  });
});

describe('what does not work', () => {
  it('is refused with a reason, and changes nothing', () => {
    expect(refusal(() => move(SOFA, 11, 18))).toBe('Nothing can stand on the stairs.');
    expect(refusal(() => move(SOFA, 90, 90))).toBe('That’s outside of the room.');
    put('lp2_linen_sofa', OPEN.x, OPEN.y);
    expect(refusal(() => move(SOFA, OPEN.x + 1, OPEN.y))).toBe('Something is already there.');
    expect(refusal(() => move(LAMP, 26, 27))).toBe('This needs room on a table.');
  });

  it('is said next to the item in hand, before it is put down', () => {
    store().select(SOFA);
    store().startMoving();
    store().aimAt(11, 18, 'pointer', 'ground');
    const preview = previewOf(store())!;
    expect(preview.ok).toBe(false);
    expect(preview.reason).toBe('stairs');
    expect(preview.cells.some(({ ok }) => !ok)).toBe(true);
    expect(store().confirm()).toBe(false);
    expect(store()).toMatchObject({ moving: true, undoStack: [] });
  });
});

describe('undo and redo', () => {
  it('go through any mix of original objects and furniture, one step at a time', async () => {
    const rooms = [arrangement()];
    const did = (ok: unknown) => {
      expect(ok).toBeTruthy();
      rooms.push(arrangement());
    };
    did(put(COFFEE_TABLE, OPEN.x, OPEN.y));
    const table = store().selectedKey!;
    did(move(LAMP, OPEN.x, OPEN.y));
    did(move(DESK, 24, 28));
    did(store().rotate());
    did(move(table, OPEN.x + 1, OPEN.y - 1));
    store().select(SOFA);
    did(store().storeSelected());
    store().select(table);
    did(store().storeSelected());
    did(takeOut(SOFA, 18, 24));
    store().select(DESK);
    did(store().storeSelected());

    for (const room of rooms.slice(0, -1).toReversed()) {
      expect(store().undo()).toBe(true);
      expect(arrangement()).toEqual(room);
    }
    expect(store().undo()).toBe(false);
    for (const room of rooms.slice(1)) {
      expect(store().redo()).toBe(true);
      expect(arrangement()).toEqual(room);
    }
    await saved();
    // Leaving with Cancel takes back all of it.
    store().cancel();
    expect(arrangement()).toEqual(rooms[0]);
    await saved();
    expect(database.objects.every(({ state }) => state === 'default')).toBe(true);
  });
});

describe('furniture in storage', () => {
  it('comes out where it was put, and goes back in with undo', async () => {
    const sofa = put('lp2_linen_sofa', OPEN.x, OPEN.y);
    const key = furnitureKey(sofa.id);
    const first = arrangement();
    store().storeSelected();
    const stored = arrangement();
    expect(takeOut(key, 24, 27)).toBe(true);
    const second = arrangement();
    expect(second.furniture).toMatchObject([{ tile_x: 24, tile_y: 27 }]);
    for (const room of [stored, first]) {
      expect(store().undo()).toBe(true);
      expect(arrangement()).toEqual(room);
    }
    for (const room of [stored, second]) {
      expect(store().redo()).toBe(true);
      expect(arrangement()).toEqual(room);
    }
    await saved();
  });

  it('is back in storage when its removal is taken back', async () => {
    const sofa = put('lp2_linen_sofa', OPEN.x, OPEN.y);
    const key = furnitureKey(sofa.id);
    store().storeSelected();
    store().takeStored(key);
    expect(store().removeSelected()).toBe(true);
    expect(store().layout.furniture).toEqual([]);
    expect(store().undo()).toBe(true);
    expect(storedThings(store().layout)).toEqual([key]);
    await saved();
    expect(database.furniture).toEqual([expect.objectContaining({ id: sofa.id, stored: true, host_key: null })]);
  });
});

describe('together with a partner', () => {
  it('lets go of what the partner has moved meanwhile', async () => {
    store().select(SOFA);
    store().startMoving();
    store().aimAt(OPEN.x, OPEN.y, 'pointer', 'ground');
    database.moveObject('sofa', 24, 27);
    await store().refresh();
    expect(store()).toMatchObject({ moving: false, notice: expect.stringContaining('Somebody else') });
    expect(at(SOFA)).toMatchObject({ pos_x: 24, pos_y: 27 });
  });

  it('keeps moves of two different objects', async () => {
    move(DESK, OPEN.x, OPEN.y);
    database.moveObject('blue_planter', 27, 28);
    await store().refresh();
    expect(store().notice).toBeNull();
    expect([at(DESK), at(objectKey('blue_planter'))]).toMatchObject([{ pos_x: 20, pos_y: 24 }, { pos_x: 27, pos_y: 28 }]);
  });

  it('never brings back what was deleted for good', async () => {
    move(SOFA, OPEN.x, OPEN.y);
    await saved();
    database.change((rows) => {
      database.objects = [];
      database.deletedObjectIds = ['sofa'];
      return rows;
    });
    // Not known here yet.
    store().select(SOFA);
    store().storeSelected();
    await store().refresh();
    expect(store().layout.deletedObjectIds).toEqual(['sofa']);
    expect(boxOf('sofa')).toBeUndefined();
    expect(storedThings(store().layout)).toEqual([]);
    store().undo();
    await store().refresh();
    expect(boxOf('sofa')).toBeUndefined();
    expect(database.objects).toEqual([]);
  });
});

describe('whoever stands where something is put', () => {
  it('has a way out onto open floor, on the same level', () => {
    const [spawn] = ATRIUM_SPAWNS;
    expect(move(SOFA, 18, 21)).toBe(true);
    const grid = avatarGrid(world().grid, store().placements);
    expect(isReachable(grid, spawn)).toBe(false);
    let position: WorldPoint = { ...spawn };
    for (let i = 0; i < 60 && !isReachable(grid, position); i++) {
      const next = stepOut(grid, position, 1 / 30)!.position;
      expect(Math.hypot(next.x - position.x, next.y - position.y)).toBeLessThan(0.3);
      position = next;
    }
    expect(isReachable(grid, position)).toBe(true);
    expect(position.z).toBe(spawn.z);
    expect(Math.hypot(position.x - spawn.x, position.y - spawn.y)).toBeLessThan(4);
  });
});
