import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useBuildStore } from '../buildStore';
import { findCatalogItem } from '../catalog';
import { draftPlacement, standAt, visibleFurniture } from '../layoutCommit';
import type { LayoutPlacement } from '../layoutContracts';
import { LayoutSync } from '../layoutSync';
import { layoutGrid } from '../layoutWorld';
import { FakeDatabase, LIVE_SCOPE, mockLayoutBackend, placed, testId, WORLD } from './layoutBackend';

vi.mock('server-only', () => ({}));

const SOFA = 'lp2_linen_sofa';
const TABLE = 'lp2_round_coffee_table';
const LAMP = 'lp2_table_lamp';
const MINE = testId(1);
const THEIRS = testId(2);

const store = useBuildStore.getState;
const row = (id: string) => store().placements.find((placement) => placement.id === id);
const saved = (id: string) => database.furniture.find((placement) => placement.id === id);
/** As if the page had just been opened. */
function open() {
  store().reset();
  store().setGrid(layoutGrid());
  store().enter();
}
/** Everything that was sent has been answered. */
const settled = () => store().refresh();
function place(id: string, x: number, y: number) {
  store().selectCatalogItem(id);
  return store().placeAt(x, y);
}
function recolor(id: string, variant: string) {
  store().selectPlacement(id);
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

    store().selectPlacement(added.id);
    database.change((rows) => rows.filter(({ id }) => id !== added.id));
    store().catchUp(WORLD, database.revision);
    await vi.waitFor(() => expect(row(added.id)).toBeUndefined());
    expect(store().selectedPlacementId).toBeNull();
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
    store().selectPlacement(MINE);
    database.change((rows) => rows.filter(({ id }) => id !== MINE));
    store().removeSelected();
    await settled();
    expect(store()).toMatchObject({ notice: null, undoStack: [] });
    expect(store().undo()).toBe(false);
    expect(saved(MINE)).toBeUndefined();
  });

  it('brings a removed item back under its own id, also before it was gone from the server', async () => {
    store().selectPlacement(MINE);
    store().removeSelected();
    store().undo();
    await settled();
    expect(saved(MINE)).toMatchObject({ tile_x: 20, tile_y: 24, variant: 'oat' });
    expect(store().placements).toEqual(database.furniture);
  });

  it('says why a step does not fit any more', async () => {
    store().selectPlacement(MINE);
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
    const quiet = { onChange() {}, onForeignChange() {}, onDrop() {}, onProblem() {} };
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
      const standing = standAt(layoutGrid(), furniture, item, 18 + roll(10), 23 + roll(8), 0, target?.id);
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
        layoutGrid(), database.furniture.filter(({ host_key: host }) => host !== `u:${placement.id}`),
        findCatalogItem(placement.catalog_item_id)!, tile_x, tile_y, rotation, placement.id,
      )).toMatchObject({ ok: true, geometry: { elevation, host_key } });
    }
  });
});
