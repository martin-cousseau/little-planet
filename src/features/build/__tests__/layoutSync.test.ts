import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { furnitureKey } from '@/engine/layout/ops';
import { NO_EDITS } from '@/engine/layout/resolve';
import { previewOf, rescueFor, stuckIn, useBuildStore } from '../buildStore';
import { findCatalogItem } from '../catalog';
import { draftPlacement, standAt, visibleFurniture } from '../layoutCommit';
import type { LayoutPlacement } from '../layoutContracts';
import { LayoutSync } from '../layoutSync';
import { layoutRoom } from '../layoutWorld';
import { stuckThings } from '../rescue';
import { FakeDatabase, LIVE_SCOPE, mockLayoutBackend, placed, testId, WORLD } from './layoutBackend';

vi.mock('server-only', () => ({}));

const SOFA = 'lp2_linen_sofa';
const TABLE = 'lp2_round_coffee_table';
const LAMP = 'lp2_table_lamp';
const STOOL = 'lp2_rattan_stool';
const MINE = testId(1);
const THEIRS = testId(2);

const store = useBuildStore.getState;
const row = (id: string) => store().placements.find((placement) => placement.id === id);
const saved = (id: string) => database.furniture.find((placement) => placement.id === id);
/** As if the page had just been opened. */
function open() {
  store().reset();
  store().enter();
}
/** Everything that was sent has been answered. */
const settled = () => store().refresh();
function place(id: string, x: number, y: number) {
  store().selectCatalogItem(id);
  return store().placeAt(x, y);
}
function recolor(id: string, variant: string) {
  store().select(furnitureKey(id));
  store().setVariant(variant);
}

let backend: ReturnType<typeof mockLayoutBackend>;
let database: FakeDatabase;
beforeEach(async () => {
  backend = mockLayoutBackend();
  ({ database } = backend);
  database.furniture = [placed({ id: MINE }), placed({ id: THEIRS, tile_x: 26, tile_y: 24 })];
  open();
  await store().hydrate(LIVE_SCOPE);
});
afterEach(() => {
  store().reset();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('saving', () => {
  it('sends each change in order, on top of the one before', async () => {
    const { id } = place(SOFA, 20, 28)!;
    store().rotate();
    store().setVariant('clay');
    store().removeSelected();
    expect(row(id)).toBeUndefined();
    await settled();
    expect(database.commits.map((body) => (body.p_ops as { op: string }[]).map(({ op }) => op)))
      .toEqual([['furniture.insert'], ['furniture.update'], ['furniture.update'], ['furniture.delete']]);
    expect(database.revision).toBe(4);
    expect(store()).toMatchObject({ notice: null, placements: database.furniture });
  });

  it('keeps what stands below the loft there, next to what is above it', async () => {
    const above = placed({
      id: testId(3), catalog_item_id: STOOL, level_id: 'mezzanine', tile_x: 12, tile_y: 13, elevation: 4.9,
    });
    database.furniture = [above];
    open();
    await store().hydrate(LIVE_SCOPE);
    store().setLevel('ground');
    store().selectCatalogItem(SOFA);
    const { id } = store().placeAt(12, 13, 'ground')!;
    store().select(furnitureKey(id));
    // Drag, drop and turn it, right below the other one.
    store().startMoving();
    store().aimAt(11, 13, 'pointer', 'ground');
    expect(previewOf(store())).toMatchObject({ ok: true });
    expect(store().confirm()).toBe(true);
    store().select(furnitureKey(id));
    expect(store().rotate()).toBe(true);
    await settled();
    const before = saved(id);
    expect(before).toMatchObject({ level_id: 'ground', tile_x: 11 });

    open();
    await store().hydrate(LIVE_SCOPE);
    expect(row(id)).toEqual(before);
    expect(row(above.id)).toEqual(above);
    expect(store()).toMatchObject({ notice: null });
  });

  it('keeps the ids and places of what is already there', async () => {
    expect(store().placements).toEqual(database.furniture);
    recolor(MINE, 'sage');
    await settled();
    expect(saved(MINE)).toEqual({ ...placed({ id: MINE }), variant: 'sage', layout_revision: 1 });
  });

  it('applies an edit once when its answer is lost', async () => {
    vi.useFakeTimers();
    let answers = 0;
    backend.intercept = async (route, body) => {
      const response = await route();
      if (body.action === 'commit' && ++answers === 1) throw new TypeError('connection lost');
      return response;
    };
    const { id } = place(SOFA, 20, 28)!;
    await vi.runAllTimersAsync();
    expect(answers).toBe(2);
    expect(database.commits).toHaveLength(1);
    expect(row(id)).toEqual(saved(id));
    expect(store()).toMatchObject({ notice: null, undoStack: [{}] });
  });

  it('goes back to what was last confirmed when there is no connection', async () => {
    vi.useFakeTimers();
    backend.intercept = async () => { throw new TypeError('offline'); };
    place(SOFA, 20, 28);
    recolor(MINE, 'sage');
    expect(store().placements).toHaveLength(3);
    await vi.runAllTimersAsync();
    expect(store().placements).toEqual(database.furniture);
    expect(store().notice).toContain('wasn’t saved');
    expect(store().undoStack).toEqual([]);
    expect(database.calls.filter(({ name }) => name === 'apply_world_layout_ops')).toEqual([]);
  });

  it('takes back only what depends on an edit that failed', async () => {
    // The partner has just put something where the table is about to go.
    database.change((rows, layout_revision) =>
      [...rows, placed({ id: testId(3), tile_x: 20, tile_y: 28, layout_revision })]);
    const table = place(TABLE, 20, 28)!;
    const lamp = place(LAMP, 20, 28)!;
    expect(lamp.host_key).toBe(`u:${table.id}`);
    recolor(MINE, 'sage');
    await settled();
    expect(database.furniture.map(({ id }) => id)).toEqual([MINE, THEIRS, testId(3)]);
    expect(saved(MINE)!.variant).toBe('sage');
    expect(store().placements).toEqual(database.furniture);
    expect(store().notice).toBe('That change wasn’t saved. Something is already there.');
    expect(store().undoStack).toHaveLength(1);
  });

  it('stays in memory where there is no Supabase', async () => {
    open();
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    await store().hydrate(LIVE_SCOPE);
    const { id } = place(SOFA, 20, 28)!;
    await settled();
    expect(store()).toMatchObject({ placements: [{ id }], notice: null });
  });
});

describe('two players', () => {
  it('see each other’s changes without a reload', async () => {
    const added = placed({ id: testId(3), tile_x: 20, tile_y: 28 });
    database.change((rows, layout_revision) => [...rows, { ...added, layout_revision }]);
    store().catchUp(WORLD, database.revision);
    await vi.waitFor(() => expect(row(added.id)).toBeDefined());

    database.change((rows, layout_revision) =>
      rows.map((item) => (item.id === added.id ? { ...item, tile_x: 21, variant: 'clay', layout_revision } : item)));
    store().catchUp(WORLD, database.revision);
    await vi.waitFor(() => expect(row(added.id)).toMatchObject({ tile_x: 21, variant: 'clay' }));

    store().select(furnitureKey(added.id));
    database.change((rows) => rows.filter(({ id }) => id !== added.id));
    store().catchUp(WORLD, database.revision);
    await vi.waitFor(() => expect(row(added.id)).toBeUndefined());
    expect(store().selectedKey).toBeNull();
  });

  it('ask for nothing when they hear of their own edit, an old one, or another world', async () => {
    recolor(MINE, 'sage');
    store().catchUp(WORLD, 1);
    store().catchUp(WORLD, 0);
    store().catchUp(testId(99), 50);
    await vi.waitFor(() => expect(row(MINE)!.layout_revision).toBe(1));
    // One to load, and one inside of the commit.
    expect(database.calls.map(({ name }) => name))
      .toEqual(['get_world_layout', 'get_world_layout', 'apply_world_layout_ops']);
  });

  it('keep both edits to different things', async () => {
    database.recolor(THEIRS, 'clay');
    recolor(MINE, 'sage');
    await settled();
    expect(store().placements.map(({ variant }) => variant)).toEqual(['sage', 'clay']);
    expect(store()).toMatchObject({ notice: null, placements: database.furniture });
  });

  it('have one winner for the same thing, and the other one is told', async () => {
    database.recolor(MINE, 'clay');
    recolor(MINE, 'sage');
    store().setVariant('oat');
    await settled();
    expect(saved(MINE)!.variant).toBe('clay');
    expect(store().placements).toEqual(database.furniture);
    expect(store().notice).toContain('Somebody else changed that first');
    expect(store().undoStack).toEqual([]);
  });

  it('do not disturb an edit that is still on its way', async () => {
    const { id } = place(SOFA, 20, 28)!;
    database.recolor(THEIRS, 'clay');
    store().catchUp(WORLD, 1);
    expect(row(id)).toBeDefined();
    await settled();
    expect(row(THEIRS)!.variant).toBe('clay');
    expect(row(id)).toEqual(saved(id));
  });
});

describe('undo', () => {
  it('skips what the partner has changed since, and takes back the rest', async () => {
    recolor(MINE, 'sage');
    recolor(THEIRS, 'sage');
    await settled();
    database.recolor(THEIRS, 'clay');
    await settled();
    expect(store().undoStack).toHaveLength(1);
    store().cancel();
    await settled();
    expect(database.furniture.map(({ variant }) => variant)).toEqual(['oat', 'clay']);
    expect(store().placements).toEqual(database.furniture);
  });

  it('does not bring back an item that the partner has removed', async () => {
    recolor(MINE, 'sage');
    await settled();
    database.change((rows) => rows.filter(({ id }) => id !== MINE));
    await settled();
    expect(store().undo()).toBe(false);
    expect(row(MINE)).toBeUndefined();
  });

  it('does not bring back an item that both have removed', async () => {
    store().select(furnitureKey(MINE));
    database.change((rows) => rows.filter(({ id }) => id !== MINE));
    store().removeSelected();
    await settled();
    expect(store()).toMatchObject({ notice: null, undoStack: [] });
    expect(store().undo()).toBe(false);
    expect(saved(MINE)).toBeUndefined();
  });

  it('brings a removed item back under its own id, also before it was gone from the server', async () => {
    store().select(furnitureKey(MINE));
    store().removeSelected();
    store().undo();
    await settled();
    expect(saved(MINE)).toMatchObject({ tile_x: 20, tile_y: 24, variant: 'oat' });
    expect(store().placements).toEqual(database.furniture);
  });

  it('says why a step does not fit any more', async () => {
    store().select(furnitureKey(MINE));
    store().moveSelectedTo(20, 28);
    await settled();
    database.change((rows, layout_revision) =>
      [...rows, placed({ id: testId(3), tile_x: 20, tile_y: 24, layout_revision })]);
    await settled();
    expect(store().undo()).toBe(false);
    expect(store().notice).toBe('One step couldn’t be undone. Something is already there.');
    expect(row(MINE)).toMatchObject({ tile_y: 28 });
  });
});

describe('redo', () => {
  it('repeats what was undone, step by step, and saves every step', async () => {
    store().select(furnitureKey(MINE));
    store().moveSelectedTo(20, 28);
    store().setVariant('clay');
    store().removeSelected();
    await settled();
    for (let i = 0; i < 3; i++) expect(store().undo()).toBe(true);
    await settled();
    expect(saved(MINE)).toMatchObject({ tile_y: 24, variant: 'oat' });
    expect(store()).toMatchObject({ undoStack: [], redoStack: { length: 3 } });

    expect(store().redo()).toBe(true);
    await settled();
    expect(saved(MINE)).toMatchObject({ tile_y: 28, variant: 'oat' });
    expect(store().redo()).toBe(true);
    await settled();
    expect(saved(MINE)).toMatchObject({ tile_y: 28, variant: 'clay' });
    expect(store().redo()).toBe(true);
    await settled();
    expect(saved(MINE)).toBeUndefined();
    expect(store().redo()).toBe(false);
    expect(database.commits).toHaveLength(9);

    // And all the way back again.
    while (store().undo());
    await settled();
    expect(saved(MINE)).toMatchObject({ tile_x: 20, tile_y: 24, variant: 'oat' });
    expect(store().placements).toEqual(database.furniture);
  });

  it('brings a new item back under the same id, also before the server has answered', async () => {
    const { id } = place(SOFA, 20, 28)!;
    store().undo();
    store().redo();
    await settled();
    expect(saved(id)).toMatchObject({ tile_x: 20, tile_y: 28 });
    expect(store().placements).toEqual(database.furniture);
  });

  it('skips what the partner has changed since, and repeats the rest', async () => {
    recolor(THEIRS, 'sage');
    recolor(MINE, 'sage');
    store().undo();
    store().undo();
    await settled();
    expect(store().redoStack).toHaveLength(2);
    database.recolor(THEIRS, 'clay');
    await settled();
    expect(store().redoStack).toHaveLength(1);
    expect(store().redo()).toBe(true);
    expect(store().redo()).toBe(false);
    await settled();
    expect(database.furniture.map(({ variant }) => variant)).toEqual(['sage', 'clay']);
    expect(store().placements).toEqual(database.furniture);
  });

  it('does not bring back an item that the partner has removed', async () => {
    recolor(MINE, 'sage');
    store().undo();
    await settled();
    database.change((rows) => rows.filter(({ id }) => id !== MINE));
    await settled();
    expect(store().redo()).toBe(false);
    expect(saved(MINE)).toBeUndefined();
  });

  it('loses to a partner who was faster, and says so', async () => {
    recolor(MINE, 'sage');
    store().undo();
    await settled();
    // Nobody has told this browser yet.
    database.recolor(MINE, 'clay');
    store().redo();
    await settled();
    expect(saved(MINE)!.variant).toBe('clay');
    expect(store().placements).toEqual(database.furniture);
    expect(store()).toMatchObject({ undoStack: [], redoStack: [] });
    expect(store().notice).toContain('Somebody else changed that first');
  });

  it('says why a step does not fit any more', async () => {
    store().select(furnitureKey(MINE));
    store().moveSelectedTo(20, 28);
    store().undo();
    await settled();
    database.change((rows, layout_revision) =>
      [...rows, placed({ id: testId(3), tile_x: 20, tile_y: 28, layout_revision })]);
    await settled();
    expect(store().redo()).toBe(false);
    expect(store().notice).toBe('One step couldn’t be redone. Something is already there.');
    expect(row(MINE)).toMatchObject({ tile_y: 24 });
  });

  it('is over with the next change', async () => {
    recolor(MINE, 'sage');
    store().undo();
    recolor(THEIRS, 'sage');
    expect(store().redoStack).toEqual([]);
    expect(store().redo()).toBe(false);
  });
});

describe('an item in hand', () => {
  it('is saved only when it is put down, in one step', async () => {
    store().select(furnitureKey(MINE));
    store().startMoving();
    store().rotate();
    store().nudge(0, 1);
    store().nudge(0, 1);
    await settled();
    expect(database.commits).toEqual([]);
    expect(store().confirm()).toBe(true);
    await settled();
    expect(database.commits).toHaveLength(1);
    expect(saved(MINE)).toMatchObject({ rotation: 1 });
    expect(store().undoStack).toHaveLength(1);
  });

  it('is let go of when the partner changes it meanwhile', async () => {
    store().select(furnitureKey(MINE));
    store().startMoving();
    store().aimAt(20, 28, 'pointer');
    database.change((rows, layout_revision) =>
      rows.map((item) => (item.id === MINE ? { ...item, tile_y: 26, layout_revision } : item)));
    await settled();
    expect(store()).toMatchObject({ moving: false, aim: null });
    expect(store().notice).toContain('Somebody else');
    expect(store().confirm()).toBe(false);
    expect(saved(MINE)).toMatchObject({ tile_y: 26 });
  });

  it('stays in hand when the partner changes something else, and is checked against it', async () => {
    store().select(furnitureKey(MINE));
    store().startMoving();
    store().aimAt(20, 28, 'pointer');
    expect(previewOf(store())!.ok).toBe(true);
    database.change((rows, layout_revision) =>
      rows.map((item) => (item.id === THEIRS ? { ...item, tile_x: 20, tile_y: 28, layout_revision } : item)));
    await settled();
    expect(store().moving).toBe(true);
    expect(previewOf(store())).toMatchObject({ ok: false, reason: 'occupied' });
    expect(store().confirm()).toBe(false);
  });

  it('is gone when the partner has removed it', async () => {
    store().select(furnitureKey(MINE));
    store().startMoving();
    database.change((rows) => rows.filter(({ id }) => id !== MINE));
    await settled();
    expect(store()).toMatchObject({ moving: false, aim: null, selectedKey: null });
  });

  it('is not disturbed by the partner while it is new', async () => {
    store().selectCatalogItem(TABLE);
    store().aimAt(20, 28, 'pointer');
    database.recolor(THEIRS, 'clay');
    await settled();
    expect(store()).toMatchObject({ selectedCatalogItemId: TABLE, aim: { x: 20, y: 28 } });
  });
});

describe('the room itself', () => {
  it('is not known before the snapshot, and says why it could not be loaded', async () => {
    vi.useFakeTimers();
    database.moveObject('sofa', 20, 28);
    store().reset();
    expect(store()).toMatchObject({ edits: null, loadError: null });
    const online = backend.intercept;
    backend.intercept = async () => { throw new TypeError('offline'); };
    void store().hydrate(LIVE_SCOPE);
    expect(store().edits).toBeNull();
    await vi.runAllTimersAsync();
    expect(store().edits).toBeNull();
    expect(store().loadError).toContain('couldn’t load your room');

    backend.intercept = online;
    const retried = store().refresh();
    expect(store()).toMatchObject({ edits: null, loadError: null });
    await vi.runAllTimersAsync();
    await retried;
    expect(store()).toMatchObject({
      loadError: null, edits: { objects: [{ object_id: 'sofa', pos_x: 20, pos_y: 28 }], deletedObjectIds: [] },
    });
  });

  it('is there as soon as the partner’s next change arrives, even if the first snapshot failed', async () => {
    vi.useFakeTimers();
    store().reset();
    const online = backend.intercept;
    backend.intercept = async () => { throw new TypeError('offline'); };
    void store().hydrate(LIVE_SCOPE);
    await vi.runAllTimersAsync();
    backend.intercept = online;
    database.moveObject('sofa', 20, 28);
    store().catchUp(WORLD, database.revision);
    await vi.runAllTimersAsync();
    expect(store()).toMatchObject({ loadError: null, edits: { objects: [{ object_id: 'sofa' }] } });
  });

  it('stays what it was if a later refresh fails', async () => {
    vi.useFakeTimers();
    const { edits } = store();
    expect(edits).toBe(NO_EDITS);
    backend.intercept = async () => { throw new TypeError('offline'); };
    void store().refresh();
    await vi.runAllTimersAsync();
    expect(store()).toMatchObject({ loadError: null });
    expect(store().edits).toBe(edits);
  });

  it('stays the same object until something in it changes', async () => {
    database.moveObject('sofa', 20, 28);
    await settled();
    const { edits } = store();
    expect(edits!.objects).toHaveLength(1);
    recolor(MINE, 'sage');
    await settled();
    expect(store().edits).toBe(edits);
    database.moveObject('sofa', 21, 28);
    await settled();
    expect(store().edits).not.toBe(edits);
  });

  it('is the default one where there is no Supabase, and without a world', async () => {
    store().reset();
    await store().hydrate({ spaceId: null, userId: null, worldId: null });
    expect(store().edits).toBe(NO_EDITS);
    store().reset();
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    await store().hydrate(LIVE_SCOPE);
    expect(store()).toMatchObject({ loadError: null });
    expect(store().edits).toBe(NO_EDITS);
  });

  it('says where furniture fits, in the browser and on the server', async () => {
    // The planter in the middle of the room has made way for a sofa, which nobody has told this browser.
    database.moveObject('sofa', 20, 28);
    database.deletedObjectIds = ['atrium_planter'];
    expect(place(TABLE, 21, 28)).not.toBeNull();
    await settled();
    expect(store().notice).toContain('That change wasn’t saved');
    expect(database.furniture).toHaveLength(2);

    expect(place(SOFA, 21, 28)).toBeNull();
    const { id } = place(SOFA, 21, 12)!;
    await settled();
    expect(saved(id)).toMatchObject({ tile_x: 21, tile_y: 12 });
  });
});

describe('loading', () => {
  it('changes nothing before the layout has arrived, and tries again on the next tap', async () => {
    vi.useFakeTimers();
    open();
    const online = backend.intercept;
    backend.intercept = async () => { throw new TypeError('offline'); };
    void store().hydrate(LIVE_SCOPE);
    await vi.runAllTimersAsync();
    expect(store().notice).toContain('couldn’t be loaded');
    backend.intercept = online;
    expect(place(SOFA, 20, 28)).toBeNull();
    expect(store().notice).toContain('still loading');
    await vi.runAllTimersAsync();
    expect(store().placements).toHaveLength(2);
    expect(place(SOFA, 20, 28)).not.toBeNull();
  });

  it('never shows one player what belongs to the one before', async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const online = backend.intercept;
    backend.intercept = async (route) => {
      const response = await route();
      await gate;
      return response;
    };
    const stale = store().refresh();
    store().reset();
    backend.intercept = online;
    release();
    await stale;
    expect(store().placements).toEqual([]);
  });

  it('keeps the same list when nothing has changed', async () => {
    const before = store().placements;
    await store().refresh();
    expect(store().placements).toBe(before);
  });
});

describe('any mix of edits by two players on a bad connection', () => {
  it('ends with the same room for everybody, and nothing applied twice', async () => {
    vi.useFakeTimers();
    let seed = 7;
    const roll = (below: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * below);
    };
    const online = backend.intercept;
    backend.intercept = async (route) => {
      const luck = roll(10);
      if (luck === 0) throw new TypeError('not sent');
      const response = await route();
      if (luck === 1) throw new TypeError('answer lost');
      return response;
    };
    const quiet = { onChange() {}, onDeleted() {}, onForeignChange() {}, onReset() {}, onDrop() {}, onProblem() {}, onUnavailable() {} };
    const players = [new LayoutSync(WORLD, quiet), new LayoutSync(WORLD, quiet)];
    const refreshAll = () => Promise.all(players.map((player) => player.refresh()));
    let loading = refreshAll();
    await vi.runAllTimersAsync();
    await loading;

    const items = [SOFA, TABLE, LAMP].map((id) => findCatalogItem(id)!);
    let next = 1000;
    for (let turn = 0; turn < 300; turn++) {
      const player = players[roll(2)]!;
      if (!player.ready) await player.refresh();
      const furniture = visibleFurniture(player.layout.furniture);
      const target: LayoutPlacement | undefined = furniture[roll(furniture.length + 1)];
      const item = target ? findCatalogItem(target.catalog_item_id)! : items[roll(3)]!;
      const others = furniture.filter((one) => one !== target);
      const standing = standAt(layoutRoom(NO_EDITS), others, item, 18 + roll(10), 23 + roll(8), 0);
      const base = target && { id: target.id, baseRevision: target.layout_revision };
      if (!base) {
        if (standing.ok) {
          player.commit([{ kind: 'furniture.insert', item: draftPlacement({
            id: testId(next++), catalog_item_id: item.id, variant: item.variants[0].id, ...standing.geometry }) }]);
        }
      } else if (roll(4) === 0) player.commit([{ kind: 'furniture.delete', ...base }]);
      else if (roll(2) === 0) {
        player.commit([{ kind: 'furniture.update', ...base, patch: { variant: item.variants[roll(3)]!.id } }]);
      } else if (standing.ok) player.commit([{ kind: 'furniture.update', ...base, patch: standing.geometry }]);
      if (roll(3) === 0) await vi.advanceTimersByTimeAsync(roll(3000));
    }
    await vi.runAllTimersAsync();
    backend.intercept = online;
    loading = refreshAll();
    await vi.runAllTimersAsync();
    await loading;

    expect(database.revision).toBeGreaterThan(60);
    expect(database.receipts.size).toBe(database.revision);
    for (const player of players) expect(player.layout.furniture).toEqual(database.furniture);
    // Nobody has ever been let through onto a spot that was taken.
    for (const placement of database.furniture) {
      const { tile_x, tile_y, rotation, elevation, host_key } = placement;
      expect(standAt(
        layoutRoom(NO_EDITS),
        database.furniture.filter(({ id, host_key: host }) => id !== placement.id && host !== `u:${placement.id}`),
        findCatalogItem(placement.catalog_item_id)!, tile_x, tile_y, rotation,
      )).toMatchObject({ ok: true, geometry: { elevation, host_key } });
    }
  });
});

describe('reset reconciliation', () => {
  it('uses the receipt after all reset responses are lost, preserving later partner edits', async () => {
    recolor(MINE, 'sage');
    await settled();
    vi.useFakeTimers();
    const attempts: unknown[] = [];
    backend.intercept = async (route, body) => {
      const response = await route();
      if (body.action !== 'reset') return response;
      attempts.push(body.mutationId);
      if (attempts.length === 1) database.moveObject('armchair', 24, 28);
      throw new TypeError('response lost');
    };
    expect(store().askToReset()).toBe(true);
    const result = store().confirmReset();
    await vi.runAllTimersAsync();
    expect(await result).toBe(true);
    expect(attempts).toHaveLength(3);
    expect(new Set(attempts).size).toBe(1);
    expect(database.calls.at(-1)).toMatchObject({ name: 'get_world_layout', body: { p_mutation_id: attempts[0] } });
    expect(database.revision).toBe(3);
    expect(store().layout.objects).toContainEqual(expect.objectContaining({ object_id: 'armchair', state: 'placed' }));
    expect(store()).toMatchObject({ resetPrompt: null, undoStack: [], redoStack: [] });
  });

  it('clears unrelated history, catalog drags and obsolete questions on a remote reset', async () => {
    const reset = async () => {
      database.call('reset_world_layout', { p_mutation_id: testId(800 + database.revision) });
      await settled();
    };
    recolor(MINE, 'sage');
    recolor(THEIRS, 'sage');
    await settled();
    expect(store().undo()).toBe(true);
    await settled();
    expect(store().undoStack.length).toBe(1);
    expect(store().redoStack.length).toBe(1);
    store().selectCatalogItem(SOFA);
    await reset();
    expect(store()).toMatchObject({ selectedCatalogItemId: null, moving: false, undoStack: [], redoStack: [] });
    expect(store().askToDelete('a:armchair')).toBe(true);
    await settled();
    await reset();
    expect(store().deletion).toBeNull();
    expect(store().askToReset()).toBe(true);
    await reset();
    expect(store().resetPrompt).toBeNull();
  });
});

describe('rescuing stuck items across partners (LIT-169)', () => {
  const STUCK_ID = testId(31);
  const STUCK_KEY = furnitureKey(STUCK_ID);

  it('lets the first player win when both rescue the same stuck item, and tells the other', async () => {
    database.furniture = [placed({ id: STUCK_ID, catalog_item_id: STOOL, tile_x: 20, tile_y: 0, level_id: 'ground' })];
    open();
    await store().hydrate(LIVE_SCOPE);
    expect(stuckIn(store())).toEqual([{ key: STUCK_KEY, problem: 'blocked' }]);

    // Partner rescues the same item first before our commit reaches the server.
    database.change((rows, layout_revision) =>
      rows.map((item) => (item.id === STUCK_ID ? { ...item, tile_x: 20, tile_y: 2, level_id: 'ground', layout_revision } : item)));

    expect(store().rescue(STUCK_KEY)).toBe(true);
    await settled();
    expect(saved(STUCK_ID)).toMatchObject({ tile_x: 20, tile_y: 2 });
    expect(stuckIn(store())).toEqual([]);
    expect(store().notice).toContain('Somebody else changed that first');
    expect(store().undoStack).toEqual([]);
  });

  it('takes back a rescue whose spot was just taken and offers the next free spot', async () => {
    database.furniture = [placed({ id: STUCK_ID, catalog_item_id: STOOL, tile_x: 20, tile_y: 0, level_id: 'ground' })];
    open();
    await store().hydrate(LIVE_SCOPE);

    store().select(STUCK_KEY);
    const first = rescueFor(store())!;
    expect(first).not.toBeNull();

    // Partner puts another stool on the exact destination spot before our rescue arrives.
    database.change((rows, layout_revision) => [
      ...rows, placed({
        id: testId(32), catalog_item_id: STOOL, tile_x: first.origin.x, tile_y: first.origin.y,
        level_id: first.level, layout_revision,
      }),
    ]);

    expect(store().rescue(STUCK_KEY)).toBe(true);
    await settled();
    expect(store().notice).toBe('That change wasn’t saved. Something is already there.');
    expect(saved(STUCK_ID)).toMatchObject({ tile_x: 20, tile_y: 0 });
    expect(stuckIn(store())).toEqual([{ key: STUCK_KEY, problem: 'blocked' }]);

    // Offered again with a new free spot, which now commits cleanly.
    store().select(STUCK_KEY);
    const second = rescueFor(store())!;
    expect(second).not.toBeNull();
    expect(second.origin).not.toEqual(first.origin);
    expect(store().rescue(STUCK_KEY)).toBe(true);
    await settled();
    expect(stuckIn(store())).toEqual([]);
    expect(saved(STUCK_ID)).toMatchObject({ tile_x: second.origin.x, tile_y: second.origin.y });
  });

  it('clears the stuck list and drops stale undo steps when the partner moves the item', async () => {
    database.furniture = [placed({ id: STUCK_ID, catalog_item_id: STOOL, tile_x: 20, tile_y: 0, level_id: 'ground' })];
    open();
    await store().hydrate(LIVE_SCOPE);
    recolor(STUCK_ID, 'sage');
    await settled();
    expect(store().undoStack).toHaveLength(1);
    expect(stuckIn(store())).toEqual([{ key: STUCK_KEY, problem: 'blocked' }]);

    database.change((rows, layout_revision) =>
      rows.map((item) => (item.id === STUCK_ID ? { ...item, tile_x: 20, tile_y: 24, level_id: 'ground', layout_revision } : item)));
    store().catchUp(WORLD, database.revision);
    await vi.waitFor(() => expect(stuckIn(store())).toEqual([]));
    expect(store().undoStack).toEqual([]);
  });

  it('handles offline rollback and local preview rescues like any other edit', async () => {
    vi.useFakeTimers();
    database.furniture = [placed({ id: STUCK_ID, catalog_item_id: STOOL, tile_x: 20, tile_y: 0, level_id: 'ground' })];
    open();
    await store().hydrate(LIVE_SCOPE);
    const online = backend.intercept;
    backend.intercept = async () => { throw new TypeError('offline'); };

    expect(store().rescue(STUCK_KEY)).toBe(true);
    expect(stuckIn(store())).toEqual([]);
    await vi.runAllTimersAsync();
    expect(stuckIn(store())).toEqual([{ key: STUCK_KEY, problem: 'blocked' }]);
    expect(store().notice).toContain('wasn’t saved');

    // Local preview (no Supabase) rescues locally in memory and supports undo.
    backend.intercept = online;
    vi.useRealTimers();
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    expect(store().rescue(STUCK_KEY)).toBe(true);
    await settled();
    expect(stuckIn(store())).toEqual([]);
    expect(store().undo()).toBe(true);
    await settled();
    expect(stuckIn(store())).toEqual([{ key: STUCK_KEY, problem: 'blocked' }]);
    expect(store().notice).toBeNull();
  });

  it('recomputes the stuck list when an object is put back or a platform changes below an item', async () => {
    // Store the lounge sofa first, then place a stool where the sofa stands by default (6, 25 on lounge).
    database.objects = [{ object_id: 'sofa', state: 'stored', revision: 1 }];
    database.furniture = [placed({ id: STUCK_ID, catalog_item_id: STOOL, tile_x: 6, tile_y: 25, elevation: 0.69, level_id: 'lounge' })];
    open();
    await store().hydrate(LIVE_SCOPE);
    expect(stuckIn(store())).toEqual([]);

    // Put the sofa back to its default spot -> the stool there is immediately marked stuck.
    database.objects = [{ object_id: 'sofa', state: 'default', revision: ++database.revision }];
    await settled();
    expect(stuckIn(store())).toEqual([{ key: STUCK_KEY, problem: 'blocked' }]);

    // Changing the platform below an item immediately marks it uneven in stuckThings.
    const onLounge = placed({ id: STUCK_ID, catalog_item_id: STOOL, tile_x: 8, tile_y: 20, elevation: 0.69, level_id: 'lounge' });
    expect(stuckThings({ furniture: [onLounge], objects: [], deletedObjectIds: [], platforms: {} }, [onLounge])).toEqual([]);
    expect(stuckThings({
      furniture: [onLounge], objects: [], deletedObjectIds: [],
      platforms: { 'p:8:20': { value: 'ground', revision: 1 } },
    }, [onLounge])).toEqual([{ key: STUCK_KEY, problem: 'uneven' }]);
  });
});
