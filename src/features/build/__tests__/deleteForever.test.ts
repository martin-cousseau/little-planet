import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAtriumWorld } from '@/engine/atriumWorld';
import { findAssembly } from '@/engine/layout/definitions';
import { furnitureKey, objectKey } from '@/engine/layout/ops';
import { resolveSunlitHub } from '@/engine/sunlitHubLevel';
import { deletionOf, isArrangeable, levelOf, positionOf, storedThings } from '../arrange';
import { useBuildStore } from '../buildStore';
import { CATALOG } from '../catalog';
import { FakeDatabase, LIVE_SCOPE, mockLayoutBackend, placed, testId, WORLD } from './layoutBackend';

vi.mock('server-only', () => ({}));

/** Deleting objects of the original map for good, through the store and the real route. */

const SOFA = objectKey('sofa');
const DESK = objectKey('study_desk');
const LAMP = objectKey('desk_lamp');
const PAPERS = objectKey('desk_papers');
const CLOCK = objectKey('mantel_clock');
const PLANTER = objectKey('blue_planter');
/** On the ground floor, in front of the planter. */
const OPEN = { x: 20, y: 24 };

const store = useBuildStore.getState;
const world = () => createAtriumWorld(store().edits!);
const isOnMap = (key: string) => {
  const members = new Set(findAssembly(key.slice(2))!.members);
  return resolveSunlitHub(store().edits!).layout.objects.some(({ id }) => members.has(id));
};
const at = (key: string) => positionOf(store().layout, key.slice(2));
const stored = () => storedThings(store().layout).toSorted();

function move(key: string, x: number, y: number) {
  store().select(key);
  return store().moveSelectedTo(x, y, 'ground');
}
function put(catalogId: string, x: number, y: number) {
  store().selectCatalogItem(catalogId);
  const { id } = store().placeAt(x, y, 'ground')!;
  store().select(null);
  return furnitureKey(id);
}
/** Opens the dialog and waits until it can be confirmed. */
async function ask(key: string) {
  expect(store().askToDelete(key)).toBe(true);
  await vi.waitFor(() => expect(store().deletion!.status).not.toBe('checking'));
}
async function erase(key: string) {
  await ask(key);
  expect(await store().confirmDeletion()).toBe(true);
}
/** The realtime channel has announced what the partner did. */
async function hear() {
  store().catchUp(WORLD, database.revision);
  await store().refresh();
}
const expectGone = (key: string) => {
  expect(isOnMap(key)).toBe(false);
  expect(stored()).not.toContain(key);
  expect(store().layout.objects.map(({ object_id }) => objectKey(object_id))).not.toContain(key);
  expect(database.objects.map(({ object_id }) => objectKey(object_id))).not.toContain(key);
};

let backend: ReturnType<typeof mockLayoutBackend>;
let database: FakeDatabase;
beforeEach(async () => {
  store().reset();
  backend = mockLayoutBackend();
  ({ database } = backend);
  await store().hydrate(LIVE_SCOPE);
  store().enter();
});
afterEach(() => {
  store().reset();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('the question', () => {
  it('is only asked about what can be deleted', () => {
    const table = put('lp2_round_coffee_table', OPEN.x, OPEN.y);
    for (const key of [table, 'a:main_staircase', 'a:lounge_steps', 'a:entrance_arch', 'a:shell_walls', 'a:railing_east_0', 'a:spaceship', 'u:x']) {
      expect(store().askToDelete(key), key).toBe(false);
    }
    expect(store().deletion).toBeNull();
    store().done();
    expect(store().askToDelete(SOFA)).toBe(false);
  });

  it('changes nothing by itself, and nothing when it is cancelled', async () => {
    move(SOFA, OPEN.x, OPEN.y);
    await store().refresh();
    const { layout, undoStack } = store();
    await ask(SOFA);
    expect(store().deletion).toMatchObject({ status: 'ready', told: { revision: 1, childKeys: [] } });
    store().cancelDeletion();
    expect(store()).toMatchObject({ deletion: null, layout, undoStack, selectedKey: SOFA });
    expect(await store().confirmDeletion()).toBe(false);
    expect(database.deletions).toEqual([]);
    expect(database.revision).toBe(1);
  });

  it('waits for the last move to be saved, so that it is about what is there now', async () => {
    move(DESK, OPEN.x, OPEN.y);
    store().askToDelete(DESK);
    expect(store().deletion).toMatchObject({ status: 'checking', told: { revision: 0 } });
    expect(await store().confirmDeletion()).toBe(false);
    await vi.waitFor(() => expect(store().deletion).toMatchObject({ status: 'ready', problem: null, told: { revision: 1 } }));
    expect(await store().confirmDeletion()).toBe(true);
    expectGone(DESK);
  });

  it('puts back what is in hand', async () => {
    store().select(SOFA);
    store().startMoving();
    await ask(DESK);
    expect(store()).toMatchObject({ moving: false, deletion: { objectId: 'study_desk' } });
  });

  it('counts everything that belongs to the object, also while that is in storage', () => {
    const vase = placed({ id: testId(1), host_key: DESK, host_x: 0, host_y: 0 });
    const layout = { furniture: [vase], objects: [], deletedObjectIds: [] };
    expect(deletionOf(layout, 'study_desk')).toEqual({ revision: 0, childKeys: [LAMP, PAPERS, `u:${vase.id}`] });
    const away = { object_id: 'study_desk', revision: 4, state: 'stored' as const };
    expect(deletionOf({ ...layout, furniture: [], objects: [away, { object_id: 'desk_lamp', revision: 5, state: 'stored' }] }, 'study_desk'))
      .toEqual({ revision: 4, childKeys: [PAPERS] });
    expect(deletionOf({ ...layout, deletedObjectIds: ['study_desk'] }, 'study_desk')).toBeNull();
  });
});

describe('deleting', () => {
  it('takes away the object, its station and its collision, and keeps what stood on it', async () => {
    const lamp = 'lp2_table_lamp';
    const table = put('lp2_round_coffee_table', OPEN.x, OPEN.y);
    move(CLOCK, OPEN.x, OPEN.y);
    store().select(null);
    const top = resolveSunlitHub(store().edits!).layout.objects.find(({ id }) => id === findAssembly('study_desk')!.members[0])!.aabb;
    const tile = { x: Math.floor(top.xMin) + 1, y: Math.floor(top.yMin) + 1 };
    expect(world().grid.tiles[tile.y]![tile.x]!.walkable).toBe(false);
    expect(world().stations.map(({ id }) => id)).toContain('goals_desk');
    // Somewhere on the desk, next to its lamp and papers.
    const spots = [0, 1, 2, 3, 4, 5].flatMap((dx) => [0, 1, 2].map((dy) => ({ x: Math.floor(top.xMin) + dx, y: Math.floor(top.yMin) + dy })));
    store().selectCatalogItem(lamp);
    const placedLamp = spots.reduce<ReturnType<typeof put> | null>((found, { x, y }) => {
      const row = found ? null : store().placeAt(x, y, 'mezzanine');
      if (!row) return found;
      if (row.host_key === DESK) return furnitureKey(row.id);
      store().undo();
      store().selectCatalogItem(lamp);
      return null;
    }, null);
    expect(placedLamp).not.toBeNull();
    store().select(null);

    await ask(DESK);
    expect(store().deletion!.told.childKeys).toEqual([LAMP, PAPERS, placedLamp!]);
    expect(isOnMap(DESK)).toBe(true);
    const answer = store().confirmDeletion();
    // Not before the server says so.
    expect(isOnMap(DESK)).toBe(true);
    expect(await answer).toBe(true);

    expectGone(DESK);
    expect(store()).toMatchObject({ deletion: null, selectedKey: null, notice: '“Study desk” is gone for good.' });
    expect(stored()).toEqual([LAMP, PAPERS, placedLamp].toSorted());
    expect(levelOf(store().layout, table)).toBe('ground');
    expect(world().grid.tiles[tile.y]![tile.x]!.walkable).toBe(true);
    expect(world().stations.map(({ id }) => id)).not.toContain('goals_desk');
  });

  it('takes the perches and the spots of pets along', async () => {
    const { perches, spots } = findAssembly('bookshelf_right')!;
    const anchors = () => world().petAnchors!.map(({ id }) => id);
    expect(anchors()).toEqual(expect.arrayContaining([...perches, ...spots]));
    await erase(objectKey('bookshelf_right'));
    for (const id of [...perches, ...spots]) expect(anchors()).not.toContain(id);
  });

  it('works out of storage, and brings out what was hidden along with it', async () => {
    store().select(DESK);
    store().storeSelected();
    expect(stored()).toEqual([DESK]);
    await erase(DESK);
    expect(stored()).toEqual([LAMP, PAPERS]);
    expectGone(DESK);
  });

  it('is sent once, however often the button is pressed', async () => {
    await ask(SOFA);
    const answers = await Promise.all([store().confirmDeletion(), store().confirmDeletion(), store().confirmDeletion()]);
    expect(answers).toEqual([true, false, false]);
    expect(database.deletions).toHaveLength(1);
  });

  it('cannot be cancelled or swapped for storing once it is on its way', async () => {
    await ask(SOFA);
    const answer = store().confirmDeletion();
    store().cancelDeletion();
    expect(store().storeInstead()).toBe(false);
    expect(store().deletion!.status).toBe('deleting');
    expect(await answer).toBe(true);
  });

  it('is never in the catalog', () => {
    expect(CATALOG.some(({ id }) => findAssembly(id) !== undefined)).toBe(false);
  });

  it('can be replaced with storing, which can be undone', async () => {
    await ask(DESK);
    expect(store().storeInstead()).toBe(true);
    expect(stored()).toEqual([DESK]);
    store().undo();
    expect(isOnMap(DESK)).toBe(true);
    await store().refresh();
    expect(database.deletions).toEqual([]);
    expect(database.deletedObjectIds).toEqual([]);
  });
});

describe('when the partner is around', () => {
  it('asks again with what is true now, and does not delete blindly', async () => {
    await ask(DESK);
    // Nothing has been announced yet.
    database.moveObject('study_desk', OPEN.x, OPEN.y);
    expect(await store().confirmDeletion()).toBe(false);
    expect(store().deletion).toMatchObject({
      status: 'ready', problem: expect.stringContaining('Nothing was deleted'), told: { revision: 1 },
    });
    expect(store().deletion!.round).toBeGreaterThan(0);
    expect(database.deletedObjectIds).toEqual([]);
    expect(at(DESK)).toMatchObject({ pos_x: OPEN.x, pos_y: OPEN.y });
    expect(await store().confirmDeletion()).toBe(true);
    expect(database.deletions.map((body) => body.p_expected_object_revision)).toEqual([0, 1]);
    expect(database.deletions[0]!.p_mutation_id).not.toBe(database.deletions[1]!.p_mutation_id);
  });

  it('refreshes an open question when something is put on the object', async () => {
    await ask(DESK);
    database.change((rows, layout_revision) => [...rows, placed({ id: testId(5), host_key: DESK, host_x: 0, host_y: 0, layout_revision })]);
    await hear();
    expect(store().deletion).toMatchObject({
      status: 'ready', round: 1, problem: expect.any(String), told: { childKeys: [LAMP, PAPERS, `u:${testId(5)}`] },
    });
  });

  it('leaves an open question alone when something else changes', async () => {
    await ask(DESK);
    const { deletion } = store();
    database.moveObject('blue_planter', 27, 28);
    await hear();
    expect(store().deletion).toBe(deletion);
  });

  it('closes the question when the partner has answered it already', async () => {
    await ask(SOFA);
    database.deleteObject('sofa');
    await hear();
    expect(store()).toMatchObject({ deletion: null, notice: '“Cream sofa” was just deleted forever.' });
    expectGone(SOFA);
  });

  it('succeeds for both when they delete the same thing at once', async () => {
    await ask(SOFA);
    database.deleteObject('sofa');
    expect(await store().confirmDeletion()).toBe(true);
    expect(database.deletedObjectIds).toEqual(['sofa']);
    expect(store().notice).toBe('“Cream sofa” is gone for good.');
  });

  it('lets go of what they are dragging, at once and with a word about it', async () => {
    move(SOFA, OPEN.x, OPEN.y);
    await store().refresh();
    store().startMoving();
    store().setDragging(true);
    store().aimAt(24, 27, 'pointer', 'ground');
    database.deleteObject('sofa');
    await hear();
    expect(store()).toMatchObject({
      moving: false, dragging: false, aim: null, selectedKey: null, notice: '“Cream sofa” was just deleted forever.',
    });
    expectGone(SOFA);
    // The finger is still on the screen.
    store().aimAt(25, 28, 'pointer', 'ground');
    expect(store().confirm()).toBe(false);
    await store().refresh();
    expect(database.commits).toHaveLength(1);
  });

  it('lets go of what they have only selected, or are taking out of storage', async () => {
    store().select(SOFA);
    database.deleteObject('sofa');
    await hear();
    expect(store()).toMatchObject({ selectedKey: null, notice: expect.stringContaining('deleted forever') });

    store().select(PLANTER);
    store().storeSelected();
    await store().refresh();
    store().takeStored(PLANTER);
    database.deleteObject('blue_planter');
    await hear();
    expect(store()).toMatchObject({ moving: false, selectedKey: null });
    expectGone(PLANTER);
  });

  it('leaves alone what else they are holding, and says nothing', async () => {
    store().select(PLANTER);
    store().startMoving();
    database.deleteObject('sofa');
    await hear();
    expect(store()).toMatchObject({ moving: true, selectedKey: PLANTER, notice: null });
  });
});

describe.each(['here', 'by the partner'])('undo and redo after something was deleted %s', (where) => {
  const remove = async (key: string) => {
    if (where === 'here') return erase(key);
    database.deleteObject(key.slice(2));
    await hear();
  };

  it('forget every step about it, and still know all others', async () => {
    move(SOFA, OPEN.x, OPEN.y);
    move(PLANTER, 27, 28);
    move(SOFA, 24, 24);
    const before = at(PLANTER);
    await store().refresh();
    await remove(SOFA);
    expect(store()).toMatchObject({ undoStack: { length: 1 }, redoStack: [] });
    expect(store().undo()).toBe(true);
    expect(at(PLANTER)).not.toEqual(before);
    expect(store().redo()).toBe(true);
    expect(at(PLANTER)).toEqual(before);
    expect(store().redo()).toBe(false);
    store().undo();
    expect(store().undo()).toBe(false);
    await store().refresh();
    expect(store().notice ?? '').not.toMatch(/couldn’t|wasn’t/);
    expectGone(SOFA);
  });

  it('forget what was undone before, too', async () => {
    move(PLANTER, 27, 28);
    move(SOFA, OPEN.x, OPEN.y);
    store().undo();
    store().undo();
    await store().refresh();
    expect(store().redoStack).toHaveLength(2);
    await remove(SOFA);
    expect(store().redoStack).toHaveLength(1);
    expect(store().redo()).toBe(true);
    expect(at(PLANTER)).toMatchObject({ pos_x: 27, pos_y: 28 });
    expect(store().redo()).toBe(false);
    expectGone(SOFA);
  });

  it('never put anything back on it', async () => {
    const table = put('lp2_round_coffee_table', OPEN.x, OPEN.y);
    move(LAMP, OPEN.x, OPEN.y);
    await store().refresh();
    expect(at(LAMP)!.host_key).toBe(table);
    await remove(DESK);
    // The way back for the lamp would have been onto the desk. The table can still go.
    expect(store().undoStack).toHaveLength(1);
    expect(at(LAMP)!.host_key).toBe(table);
    expect(stored()).toEqual([PAPERS]);
  });

  it('do not revive it with everything undone at once', async () => {
    move(SOFA, OPEN.x, OPEN.y);
    move(PLANTER, 27, 28);
    store().select(SOFA);
    store().storeSelected();
    await store().refresh();
    await remove(SOFA);
    store().cancel();
    await store().refresh();
    expectGone(SOFA);
    expect(at(PLANTER)).not.toMatchObject({ pos_x: 27, pos_y: 28 });
    expect(database.deletedObjectIds).toEqual(['sofa']);
  });
});

describe('without a connection', () => {
  it('is not offered, not sent and not kept for later', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    store().askToDelete(SOFA);
    expect(store().deletion!.status).toBe('offline');
    expect(await store().confirmDeletion()).toBe(false);
    vi.stubGlobal('navigator', { onLine: true });
    await store().recheckDeletion();
    expect(store().deletion!.status).toBe('ready');
    await store().refresh();
    expect(database.deletions).toEqual([]);
    expect(isOnMap(SOFA)).toBe(true);
  });

  it('is not sent when the connection goes away between the question and the answer', async () => {
    await ask(SOFA);
    vi.stubGlobal('navigator', { onLine: false });
    expect(await store().confirmDeletion()).toBe(false);
    expect(store().deletion).toMatchObject({ status: 'offline', problem: null });
    expect(database.deletions).toEqual([]);
  });

  it('is tried once, and does not go out later by itself', async () => {
    await ask(SOFA);
    vi.useFakeTimers();
    let tries = 0;
    backend.intercept = async (_, __, method) => {
      if (method === 'DELETE') tries += 1;
      throw new TypeError('connection lost');
    };
    const answer = store().confirmDeletion();
    await vi.runAllTimersAsync();
    expect(await answer).toBe(false);
    expect(store().deletion).toMatchObject({ status: 'offline', problem: expect.stringContaining('may or may not') });
    backend.intercept = (route) => route();
    store().cancelDeletion();
    await store().refresh();
    await vi.runAllTimersAsync();
    expect(tries).toBe(1);
    expect(database.deletions).toEqual([]);
    expect(isOnMap(SOFA)).toBe(true);
  });

  it('finds out what has happened when only the answer was lost', async () => {
    await ask(SOFA);
    backend.intercept = async (route, _, method) => {
      const response = await route();
      if (method === 'DELETE') throw new TypeError('answer lost');
      return response;
    };
    expect(await store().confirmDeletion()).toBe(true);
    expect(database.deletions).toHaveLength(1);
    expect(store().deletion).toBeNull();
    expectGone(SOFA);
  });

  it('says so in the local preview, where storing still works', async () => {
    store().reset();
    await store().hydrate({ spaceId: null, userId: null, worldId: null });
    store().enter();
    store().askToDelete(SOFA);
    expect(store().deletion!.status).toBe('preview');
    expect(await store().confirmDeletion()).toBe(false);
    expect(store().storeInstead()).toBe(true);
    expect(stored()).toEqual([SOFA]);
  });

  it('notices a server without Supabase, and never crashes over it', async () => {
    store().reset();
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    await store().hydrate(LIVE_SCOPE);
    store().enter();
    await ask(SOFA);
    expect(store().deletion!.status).toBe('preview');
  });

  it('says why the server has refused, and leaves the room as it is', async () => {
    await ask(SOFA);
    database.before = (name) => {
      if (name === 'delete_layout_object_permanently') throw new Error('LAYOUT_OBJECT_LOCKED');
    };
    expect(await store().confirmDeletion()).toBe(false);
    expect(store().deletion).toMatchObject({ status: 'ready', problem: expect.stringContaining('belongs to the building') });
    expect(isOnMap(SOFA)).toBe(true);
  });

  it('leaves the next player alone', async () => {
    await ask(SOFA);
    const answer = store().confirmDeletion();
    store().reset();
    await answer;
    expect(store()).toMatchObject({ deletion: null, notice: null, edits: null });
  });
});

describe('it never comes back', () => {
  it('after a reload, a reconnect and a stale snapshot', async () => {
    move(SOFA, OPEN.x, OPEN.y);
    await store().refresh();
    const stale = structuredClone(database.snapshot(null));
    await erase(SOFA);
    // An answer from before arrives late.
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) =>
      (String(url).endsWith('/rpc/get_world_layout') ? Response.json(stale) : real(url, init)));
    await store().refresh();
    expectGone(SOFA);
    vi.stubGlobal('fetch', real);
    await store().hydrate(LIVE_SCOPE);
    expectGone(SOFA);
    store().reset();
    expect(store().edits).toBeNull();
    await store().hydrate(LIVE_SCOPE);
    expectGone(SOFA);
  });

  it('through an edit that was made before the news arrived', async () => {
    database.deleteObject('sofa');
    move(SOFA, OPEN.x, OPEN.y);
    await store().refresh();
    expectGone(SOFA);
    expect(database.commits).toEqual([]);
    expect(store()).toMatchObject({ undoStack: [], notice: 'That has been deleted forever.' });
  });

  it('in a new world of the space, where what came with it waits in storage', async () => {
    database.deletedObjectIds = ['study_desk'];
    database.revision += 1;
    await store().refresh();
    expect(database.objects).toEqual([]);
    expectGone(DESK);
    expect(stored()).toEqual([LAMP, PAPERS]);
    const table = put('lp2_round_coffee_table', OPEN.x, OPEN.y);
    store().takeStored(LAMP);
    store().aimAt(OPEN.x, OPEN.y, 'pointer', 'ground');
    expect(store().confirm()).toBe(true);
    await store().refresh();
    expect(store().notice).toBeNull();
    expect(at(LAMP)!.host_key).toBe(table);
    expect(stored()).toEqual([PAPERS]);
  });

  it('whatever two players do', async () => {
    let seed = 161;
    const roll = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const keys = [SOFA, DESK, LAMP, PLANTER, CLOCK, objectKey('coffee_table'), objectKey('armchair'), objectKey('side_table')];
    for (const key of keys) expect(isArrangeable(findAssembly(key.slice(2))!)).toBe(true);
    let everSeen: string[] = [];
    for (let i = 0; i < 160; i++) {
      const key = keys[roll(keys.length)]!;
      switch (roll(8)) {
        case 0: case 1: move(key, 16 + roll(14), 22 + roll(8)); break;
        case 2: store().select(key); store().storeSelected(); break;
        case 3: store().undo(); break;
        case 4: store().redo(); break;
        case 5: store().takeStored(key); store().aimAt(16 + roll(14), 22 + roll(8), 'pointer', 'ground'); store().confirm(); break;
        case 6:
          if (i % 5 === 0 && !database.deletedObjectIds.includes(key.slice(2))) database.deleteObject(key.slice(2));
          break;
        default:
          if (i % 7 === 0 && store().askToDelete(key)) {
            await vi.waitFor(() => expect(store().deletion?.status).not.toBe('checking'));
            await store().confirmDeletion();
            store().cancelDeletion();
          } else await hear();
      }
      everSeen = [...new Set([...everSeen, ...store().layout.deletedObjectIds])];
      for (const id of everSeen) {
        expect(isOnMap(objectKey(id))).toBe(false);
        expect(stored()).not.toContain(objectKey(id));
      }
    }
    store().cancel();
    await hear();
    expect(everSeen.length).toBeGreaterThan(3);
    for (const id of database.deletedObjectIds) expectGone(objectKey(id));
    // Whatever was not deleted is on the map, in storage, or on something that is in storage.
    for (const { id, host } of keys.map((key) => findAssembly(key.slice(2))!).filter(({ id }) => !database.deletedObjectIds.includes(id))) {
      const key = objectKey(id);
      expect(isOnMap(key) || stored().includes(key) || (host !== undefined && stored().includes(objectKey(host))), id).toBe(true);
    }
  });
});
