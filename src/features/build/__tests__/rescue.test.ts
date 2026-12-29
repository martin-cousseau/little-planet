import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { furnitureKey, objectKey, type ObjectOverride } from '@/engine/layout/ops';
import { NO_EDITS } from '@/engine/layout/resolve';
import { checkObjectSpot } from '@/engine/layout/validate';
import type { WalkTile } from '@/engine/types';
import { BUILD_LEVELS, fitsNear, floorTile, nearestFit } from '../buildGrid';
import { useBuildStore } from '../buildStore';
import { findCatalogItem, type Rotation } from '../catalog';
import { planLayoutOps, type LayoutContents } from '../layoutCommit';
import { toRequestOps, type LayoutPlacement } from '../layoutContracts';
import { isDeck, layoutRoom, levelElevation, levelIdAt } from '../layoutWorld';
import { checkPlacement, checkStanding } from '../placement';
import { rescueOf, stuckThings } from '../rescue';
import { FakeDatabase, LIVE_SCOPE, mockLayoutBackend, placed, testId } from './layoutBackend';

vi.mock('server-only', () => ({}));

const SOFA = 'lp2_linen_sofa';
const STOOL = 'lp2_rattan_stool';
const TABLE = 'lp2_round_coffee_table';
const LAMP = 'lp2_table_lamp';
const TREE = 'lp2_olive_tree';
const RUG = 'lp2_striped_rug';

const room = layoutRoom(NO_EDITS);
const { grid } = room;
const emptyLayout = (furniture: LayoutPlacement[] = [], objects: ObjectOverride[] = []): LayoutContents =>
  ({ furniture, objects, deletedObjectIds: [] });

const underTiles = grid.under!.flat().filter((tile): tile is WalkTile => tile?.walkable === true);

function fillLevels(levels: readonly string[], startId = 500): LayoutPlacement[] {
  const rows: LayoutPlacement[] = [];
  let next = startId;
  for (const level of levels) {
    const elevation = levelElevation(level);
    for (let y = 0; y < grid.height; y++) {
      for (let x = 0; x < grid.width; x++) {
        const tile = floorTile(grid, { x, y }, level);
        if (!tile?.walkable) continue;
        rows.push(placed({
          id: testId(next++), catalog_item_id: STOOL, tile_x: x, tile_y: y, elevation, level_id: level,
        }));
      }
    }
  }
  return rows;
}

describe('stuckThings detection', () => {
  it('reports nothing on the default room', () => {
    expect(stuckThings(emptyLayout(), [])).toEqual([]);
  });

  it('reports one case for every stuck reason on furniture', () => {
    const stool = findCatalogItem(STOOL)!;
    const sofa = findCatalogItem(SOFA)!;
    const tree = findCatalogItem(TREE)!;

    // Verify each chosen coordinate actually fails with the expected reason.
    expect(checkStanding(room, [], stool, 44, 10, 0, 'ground')).toMatchObject({ ok: false, reason: 'outside' });
    expect(checkStanding(room, [], stool, 12, 19, 0, 'ground')).toMatchObject({ ok: false, reason: 'stairs' });
    expect(checkStanding(room, [], stool, 20, 0, 0, 'ground')).toMatchObject({ ok: false, reason: 'blocked' });
    expect(checkStanding(room, [], sofa, 7, 23, 0, 'lounge')).toMatchObject({ ok: false, reason: 'uneven' });
    expect(checkStanding(room, [], tree, 12, 13, 0, 'ground')).toMatchObject({ ok: false, reason: 'headroom' });

    const items = [
      placed({ id: testId(1), catalog_item_id: STOOL, tile_x: 44, tile_y: 10, level_id: 'ground' }),
      placed({ id: testId(2), catalog_item_id: STOOL, tile_x: 12, tile_y: 19, level_id: 'ground' }),
      placed({ id: testId(3), catalog_item_id: STOOL, tile_x: 20, tile_y: 0, level_id: 'ground' }),
      placed({ id: testId(4), catalog_item_id: SOFA, tile_x: 7, tile_y: 23, elevation: 0.69, level_id: 'lounge' }),
      placed({ id: testId(5), catalog_item_id: TREE, tile_x: 12, tile_y: 13, level_id: 'ground' }),
    ];
    const stuck = stuckThings(emptyLayout(items), items);
    expect(stuck).toEqual([
      { key: furnitureKey(testId(3)), problem: 'blocked' },
      { key: furnitureKey(testId(1)), problem: 'outside' },
      { key: furnitureKey(testId(5)), problem: 'headroom' },
      { key: furnitureKey(testId(2)), problem: 'stairs' },
      { key: furnitureKey(testId(4)), problem: 'uneven' },
    ]);
  });

  it('ignores landing, cutoff, overlapping furniture, stored items and unknown catalog ids', () => {
    const stool = findCatalogItem(STOOL)!;
    // Find a tile on any level that fails specifically with 'cutoff' (garden path / narrow gap).
    let cutoffSpot: { x: number; y: number; level: string } | undefined;
    outer: for (const { id } of BUILD_LEVELS) {
      for (let y = 0; y < grid.height; y++) {
        for (let x = 0; x < grid.width; x++) {
          const check = checkPlacement(room, [], stool, x, y, 0, id);
          if (!check.ok && check.reason === 'cutoff') {
            cutoffSpot = { x, y, level: id };
            break outer;
          }
        }
      }
    }
    expect(cutoffSpot).toBeDefined();
    expect(checkPlacement(room, [], stool, 12, 23, 0, 'ground')).toMatchObject({ ok: false, reason: 'landing' });

    const furniture = [
      // Stair landing
      placed({ id: testId(1), catalog_item_id: STOOL, tile_x: 12, tile_y: 23, level_id: 'ground' }),
      // Cutoff tile
      placed({
        id: testId(2), catalog_item_id: STOOL, tile_x: cutoffSpot!.x, tile_y: cutoffSpot!.y,
        elevation: levelElevation(cutoffSpot!.level), level_id: cutoffSpot!.level,
      }),
      // Two overlapping stools on open floor
      placed({ id: testId(3), catalog_item_id: STOOL, tile_x: 20, tile_y: 24, level_id: 'ground' }),
      placed({ id: testId(4), catalog_item_id: STOOL, tile_x: 20, tile_y: 24, level_id: 'ground' }),
      // Stored item in a wall
      placed({ id: testId(5), catalog_item_id: STOOL, tile_x: 20, tile_y: 0, level_id: 'ground', stored: true }),
      // Unknown catalog id in a wall
      placed({ id: testId(6), catalog_item_id: 'espresso_counter_oak', tile_x: 20, tile_y: 0, level_id: 'ground' }),
    ];
    expect(stuckThings(emptyLayout(furniture), furniture)).toEqual([]);
  });

  it('judges an item below the loft and one above it on the same tile separately, also with null level_id', () => {
    // (12, 13): open on both ground and loft; tall tree fails headroom below, fits on loft (and null -> loft).
    const treeBelow = placed({ id: testId(1), catalog_item_id: TREE, tile_x: 12, tile_y: 13, level_id: 'ground' });
    const treeAbove = placed({ id: testId(2), catalog_item_id: TREE, tile_x: 12, tile_y: 13, elevation: 4.9, level_id: 'mezzanine' });
    const treeLegacy = placed({ id: testId(3), catalog_item_id: TREE, tile_x: 12, tile_y: 13, elevation: 4.9, level_id: null });
    expect(stuckThings(emptyLayout([treeBelow, treeAbove, treeLegacy]), [treeBelow, treeAbove, treeLegacy]))
      .toEqual([{ key: furnitureKey(testId(1)), problem: 'headroom' }]);

    // Find a tile blocked on the loft (e.g. loft furniture) but open below on ground.
    const loftBlockedGroundOpen = underTiles.find(({ x, y }) => !grid.tiles[y]![x]!.walkable)!;
    expect(loftBlockedGroundOpen).toBeDefined();
    const below = placed({
      id: testId(4), catalog_item_id: STOOL, tile_x: loftBlockedGroundOpen.x, tile_y: loftBlockedGroundOpen.y, level_id: 'ground',
    });
    const above = placed({
      id: testId(5), catalog_item_id: STOOL, tile_x: loftBlockedGroundOpen.x, tile_y: loftBlockedGroundOpen.y,
      elevation: 4.9, level_id: 'mezzanine',
    });
    const legacy = placed({
      id: testId(6), catalog_item_id: STOOL, tile_x: loftBlockedGroundOpen.x, tile_y: loftBlockedGroundOpen.y,
      elevation: 4.9, level_id: null,
    });
    const stuck = stuckThings(emptyLayout([below, above, legacy]), [below, above, legacy]);
    expect(stuck).toEqual([
      { key: furnitureKey(testId(5)), problem: 'blocked' },
      { key: furnitureKey(testId(6)), problem: 'blocked' },
    ]);
  });

  it('reports a stuck table, but not the lamp standing on it', () => {
    const table = placed({ id: testId(1), catalog_item_id: TABLE, tile_x: 20, tile_y: 0, level_id: 'ground' });
    const lamp = placed({
      id: testId(2), catalog_item_id: LAMP, tile_x: 20, tile_y: 0, elevation: 0.95, level_id: 'ground',
      host_key: furnitureKey(table.id), host_x: 0, host_y: 0,
    });
    const legacyLamp = placed({
      id: testId(3), catalog_item_id: LAMP, tile_x: 21, tile_y: 0, elevation: 0.95, level_id: null,
    });
    // Both lamps stand on the table (one explicit host, one legacy row on the same inferred level).
    const legacyTable = { ...table, level_id: null };
    expect(stuckThings(emptyLayout([table, lamp]), [table, lamp]))
      .toEqual([{ key: furnitureKey(table.id), problem: 'blocked' }]);
    expect(stuckThings(emptyLayout([legacyTable, legacyLamp]), [legacyTable, legacyLamp]))
      .toEqual([{ key: furnitureKey(legacyTable.id), problem: 'blocked' }]);
  });

  it('reports each of the 6 tall map objects placed below the loft', () => {
    const tallIds = [
      'bookshelf_left', 'bookshelf_right', 'mezz_bookshelf_0', 'mezz_bookshelf_1', 'fireplace', 'floor_lamp',
    ] as const;
    for (const id of tallIds) {
      const spot = underTiles.find(({ x, y }) =>
        checkObjectSpot(NO_EDITS, id, { level_id: 'ground', pos_x: x, pos_y: y, rotation: 0, host_key: null })?.problem === 'headroom');
      expect(spot, id).toBeDefined();
      const override: ObjectOverride = {
        object_id: id, state: 'placed', revision: 1, level_id: 'ground',
        pos_x: spot!.x, pos_y: spot!.y, rotation: 0, host_key: null,
      };
      expect(stuckThings(emptyLayout([], [override]), [])).toEqual([{ key: objectKey(id), problem: 'headroom' }]);
    }
  });
});

describe('rescueOf search', () => {
  it('finds a planLayoutOps-valid rescue for every single-tile blocked spot on the room grid', () => {
    const stool = findCatalogItem(STOOL)!;
    let checked = 0;
    for (let y = 0; y < grid.height; y++) {
      for (let x = 0; x < grid.width; x++) {
        const level = levelIdAt(grid.tiles[y]![x]!.elevation);
        if (checkStanding(room, [], stool, x, y, 0, level).ok) continue;
        checked++;
        const row = placed({ id: testId(1), catalog_item_id: STOOL, tile_x: x, tile_y: y, level_id: level });
        const layout = emptyLayout([row]);
        const found = rescueOf(layout, furnitureKey(row.id));
        expect(found, `${x},${y} (${level})`).not.toBeNull();
        expect(planLayoutOps(layout, toRequestOps(found!.ops)).ok, `${x},${y}`).toBe(true);
      }
    }
    expect(checked).toBeGreaterThan(200);
  }, 20_000);

  it('picks the closest floor near the terrace instead of moving 22 tiles along the terrace', () => {
    const stool = findCatalogItem(STOOL)!;
    // (22, 34) is on the entrance steps beside the terrace: staying on terrace requires ~19-22 tiles
    // to clear the 1-tile-wide garden path, while ground is right next to it.
    const same = nearestFit(room, [], stool, 0, { x: 22, y: 34 }, 'terrace');
    expect(same).not.toBeNull();
    expect(Math.hypot(same!.x - 22, same!.y - 34)).toBeGreaterThan(15);

    const row = placed({
      id: testId(1), catalog_item_id: STOOL, tile_x: 22, tile_y: 34,
      elevation: levelElevation('terrace'), level_id: 'terrace',
    });
    const found = rescueOf(emptyLayout([row]), furnitureKey(row.id))!;
    expect(found).not.toBeNull();
    expect(found.level).toBe('ground');
    expect(Math.hypot(found.origin.x - 22, found.origin.y - 34)).toBeLessThan(3);
    expect(planLayoutOps(emptyLayout([row]), toRequestOps(found.ops)).ok).toBe(true);
  });

  it('keeps a tall item below the loft on the ground if there is room, and goes up only if lower levels are full', () => {
    const tree = placed({ id: testId(1), catalog_item_id: TREE, tile_x: 12, tile_y: 13, level_id: 'ground' });
    const withRoom = rescueOf(emptyLayout([tree]), furnitureKey(tree.id))!;
    expect(withRoom).not.toBeNull();
    expect(isDeck(withRoom.level)).toBe(false);
    expect(planLayoutOps(emptyLayout([tree]), toRequestOps(withRoom.ops)).ok).toBe(true);

    const lowerFull = [tree, ...fillLevels(['terrace', 'ground', 'lounge'])];
    const noLower = rescueOf(emptyLayout(lowerFull), furnitureKey(tree.id))!;
    expect(noLower).not.toBeNull();
    expect(noLower.level).toBe('mezzanine');
    expect(planLayoutOps(emptyLayout(lowerFull), toRequestOps(noLower.ops)).ok).toBe(true);

    // Same for a tall map object below the loft.
    const spot = underTiles.find(({ x, y }) =>
      checkObjectSpot(NO_EDITS, 'bookshelf_left', { level_id: 'ground', pos_x: x, pos_y: y, rotation: 0, host_key: null })?.problem === 'headroom')!;
    const shelf: ObjectOverride = {
      object_id: 'bookshelf_left', state: 'placed', revision: 1, level_id: 'ground',
      pos_x: spot.x, pos_y: spot.y, rotation: 0, host_key: null,
    };
    const shelfGround = rescueOf(emptyLayout([], [shelf]), objectKey('bookshelf_left'))!;
    expect(shelfGround).not.toBeNull();
    expect(isDeck(shelfGround.level)).toBe(false);
    expect(planLayoutOps(emptyLayout([], [shelf]), toRequestOps(shelfGround.ops)).ok).toBe(true);
  });

  it('turns an item only when nothing fits unturned, and returns null in a full room', () => {
    const sofa = placed({ id: testId(1), catalog_item_id: SOFA, tile_x: 20, tile_y: 0, rotation: 0, level_id: 'ground' });
    // Leave a 2×4 vertical pocket open at (20, 24) on ground while filling every other lower tile:
    // rotation 0 (4×2) cannot fit, rotation 1 (2×4) fits.
    const pocket = new Set<string>();
    for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 2; dx++) pocket.add(`${20 + dx},${24 + dy}`);
    const filledLower = fillLevels(['terrace', 'ground', 'lounge']).filter(
      (row) => !(row.level_id === 'ground' && pocket.has(`${row.tile_x},${row.tile_y}`)),
    );
    const layoutTurned = emptyLayout([sofa, ...filledLower]);
    const turned = rescueOf(layoutTurned, furnitureKey(sofa.id))!;
    expect(turned).not.toBeNull();
    expect(turned).toMatchObject({ origin: { x: 20, y: 24 }, rotation: 1, level: 'ground' });
    expect(planLayoutOps(layoutTurned, toRequestOps(turned.ops)).ok).toBe(true);

    // When an unturned spot exists on the same side (even further away), do not turn it.
    const horiz = new Set<string>();
    for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 4; dx++) horiz.add(`${24 + dx},${26 + dy}`);
    const withUnturned = filledLower.filter((row) => !(row.level_id === 'ground' && horiz.has(`${row.tile_x},${row.tile_y}`)));
    const keptFacing = rescueOf(emptyLayout([sofa, ...withUnturned]), furnitureKey(sofa.id))!;
    expect(keptFacing).not.toBeNull();
    expect(keptFacing.rotation).toBe(0);

    // Completely full room across all 4 floors returns null.
    const allFull = [sofa, ...fillLevels(['terrace', 'ground', 'lounge', 'mezzanine'])];
    expect(rescueOf(emptyLayout(allFull), furnitureKey(sofa.id))).toBeNull();
  });

  it('carries a lamp along with a stuck table, and nearestFit matches the first result of fitsNear', () => {
    const table = placed({ id: testId(1), catalog_item_id: TABLE, tile_x: 20, tile_y: 0, level_id: 'ground' });
    const lamp = placed({
      id: testId(2), catalog_item_id: LAMP, tile_x: 21, tile_y: 0, elevation: 0.95, level_id: 'ground',
      host_key: furnitureKey(table.id), host_x: 2, host_y: 0,
    });
    const layout = emptyLayout([table, lamp]);
    const found = rescueOf(layout, furnitureKey(table.id))!;
    expect(found).not.toBeNull();
    expect(found.ops).toHaveLength(2);
    const plan = planLayoutOps(layout, toRequestOps(found.ops));
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      const lampGeom = plan.geometry[1]!;
      expect(lampGeom.host_key).toBe(furnitureKey(table.id));
      expect(lampGeom.elevation).toBeCloseTo(levelElevation(found.level) + 0.95, 2);
    }

    for (const id of [SOFA, STOOL, TABLE, RUG]) {
      const item = findCatalogItem(id)!;
      for (const rotation of [0, 1] as Rotation[]) {
        for (const level of ['ground', 'lounge', 'mezzanine']) {
          const from = { x: 10, y: 12 };
          expect(nearestFit(room, [], item, rotation, from, level))
            .toEqual(fitsNear(room, [], item, rotation, from, level).next().value ?? null);
        }
      }
    }
  });
});

describe('undoing stuck edits', () => {
  const store = useBuildStore.getState;
  let backend: ReturnType<typeof mockLayoutBackend>;
  let database: FakeDatabase;
  const sentBodies: unknown[] = [];

  beforeEach(() => {
    sentBodies.length = 0;
    backend = mockLayoutBackend();
    ({ database } = backend);
    const orig = backend.intercept;
    backend.intercept = async (route, body, method) => {
      if (body.action === 'commit') sentBodies.push(structuredClone(body));
      return orig(route, body, method);
    };
    store().reset();
    store().enter();
  });
  afterEach(() => {
    store().reset();
    vi.unstubAllGlobals();
  });

  const settled = () => store().refresh();
  const saved = (id: string) => database.furniture.find((row) => row.id === id);

  it('round-trips rescue, undo, redo, undo keeping position, rotation, null level_id and host intact', async () => {
    const legacyTable = placed({ id: testId(1), catalog_item_id: TABLE, tile_x: 20, tile_y: 0, rotation: 0, level_id: null });
    const legacyLamp = placed({
      id: testId(2), catalog_item_id: LAMP, tile_x: 21, tile_y: 0, elevation: 0.95, rotation: 0, level_id: null,
      host_key: furnitureKey(legacyTable.id), host_x: 2, host_y: 0,
    });
    database.furniture = [legacyTable, legacyLamp];
    await store().hydrate(LIVE_SCOPE);

    const key = furnitureKey(legacyTable.id);
    expect(store().rescue(key)).toBe(true);
    await settled();
    const afterRescueTable = saved(legacyTable.id)!;
    const afterRescueLamp = saved(legacyLamp.id)!;
    expect(afterRescueTable.tile_y).toBeGreaterThan(0);
    expect(afterRescueLamp.host_key).toBe(key);

    // Undo puts both back in the wall with level_id: null and the lamp still hosted on the table.
    expect(store().undo()).toBe(true);
    await settled();
    expect(saved(legacyTable.id)).toMatchObject({ tile_x: 20, tile_y: 0, rotation: 0, level_id: null, host_key: null });
    expect(saved(legacyLamp.id)).toMatchObject({ tile_x: 21, tile_y: 0, rotation: 0, level_id: null, host_key: key });

    // Redo goes back to the rescued spot (and sends NO restore flag!).
    sentBodies.length = 0;
    expect(store().redo()).toBe(true);
    await settled();
    expect(saved(legacyTable.id)).toMatchObject({
      tile_x: afterRescueTable.tile_x, tile_y: afterRescueTable.tile_y, rotation: afterRescueTable.rotation, level_id: afterRescueTable.level_id,
    });
    expect(saved(legacyLamp.id)).toMatchObject({
      tile_x: afterRescueLamp.tile_x, tile_y: afterRescueLamp.tile_y, host_key: key,
    });
    expect(JSON.stringify(sentBodies)).not.toContain('"restore"');

    // Second undo restores the stuck spot again cleanly.
    expect(store().undo()).toBe(true);
    await settled();
    expect(saved(legacyTable.id)).toMatchObject({ tile_x: 20, tile_y: 0, rotation: 0, level_id: null });
    expect(saved(legacyLamp.id)).toMatchObject({ tile_x: 21, tile_y: 0, level_id: null, host_key: key });
  });

  it('supports undo for moving by hand, storing, removing, map objects and cancel()', async () => {
    const spot = underTiles.find(({ x, y }) =>
      checkObjectSpot(NO_EDITS, 'bookshelf_left', { level_id: 'ground', pos_x: x, pos_y: y, rotation: 0, host_key: null })?.problem === 'headroom')!;
    const stuckSofa = placed({ id: testId(1), catalog_item_id: SOFA, tile_x: 20, tile_y: 0, rotation: 0, level_id: null });
    database.furniture = [stuckSofa];
    database.objects = [{
      object_id: 'bookshelf_left', state: 'placed', revision: 1, level_id: 'ground',
      pos_x: spot.x, pos_y: spot.y, rotation: 0, host_key: null,
    }];
    await store().hydrate(LIVE_SCOPE);

    const sofaKey = furnitureKey(stuckSofa.id);
    const shelfKey = objectKey('bookshelf_left');

    // Move by hand -> undo
    store().select(sofaKey);
    expect(store().moveSelectedTo(20, 24, 'ground')).toBe(true);
    await settled();
    expect(store().undo()).toBe(true);
    await settled();
    expect(saved(stuckSofa.id)).toMatchObject({ tile_x: 20, tile_y: 0, level_id: null, stored: false });

    // Store -> undo
    store().select(sofaKey);
    expect(store().storeSelected()).toBe(true);
    await settled();
    expect(saved(stuckSofa.id)!.stored).toBe(true);
    expect(store().undo()).toBe(true);
    await settled();
    expect(saved(stuckSofa.id)).toMatchObject({ tile_x: 20, tile_y: 0, level_id: null, stored: false });

    // Remove -> undo
    store().select(sofaKey);
    expect(store().removeSelected()).toBe(true);
    await settled();
    expect(saved(stuckSofa.id)).toBeUndefined();
    expect(store().undo()).toBe(true);
    await settled();
    expect(saved(stuckSofa.id)).toMatchObject({ tile_x: 20, tile_y: 0, level_id: null, stored: false });

    // Rescue map object -> undo -> redo -> cancel()
    expect(store().rescue(shelfKey)).toBe(true);
    await settled();
    expect(store().undo()).toBe(true);
    await settled();
    expect(database.objects.find(({ object_id }) => object_id === 'bookshelf_left'))
      .toMatchObject({ state: 'placed', pos_x: spot.x, pos_y: spot.y, level_id: 'ground' });

    // Make multiple changes and cancel() all of them.
    expect(store().rescue(sofaKey)).toBe(true);
    expect(store().rescue(shelfKey)).toBe(true);
    await settled();
    store().cancel();
    await settled();
    expect(saved(stuckSofa.id)).toMatchObject({ tile_x: 20, tile_y: 0, level_id: null });
    expect(database.objects.find(({ object_id }) => object_id === 'bookshelf_left'))
      .toMatchObject({ state: 'placed', pos_x: spot.x, pos_y: spot.y, level_id: 'ground' });
  });

  it('refuses undo with a message if something else stands in the old spot by now', async () => {
    const tree = placed({ id: testId(1), catalog_item_id: TREE, tile_x: 12, tile_y: 13, level_id: 'ground' });
    database.furniture = [tree];
    await store().hydrate(LIVE_SCOPE);

    expect(store().rescue(furnitureKey(tree.id))).toBe(true);
    await settled();
    // Place a valid low stool in the spot the tree just left.
    database.change((rows, layout_revision) => [
      ...rows, placed({ id: testId(2), catalog_item_id: STOOL, tile_x: 12, tile_y: 13, level_id: 'ground', layout_revision }),
    ]);
    await settled();

    expect(store().undo()).toBe(false);
    expect(store().notice).toBe('One step couldn’t be undone. Something is already there.');
    expect(saved(tree.id)!.tile_x).not.toBe(12);
  });

  it('never attaches restore to a normal edit and does nothing outside build mode or for unstuck items', async () => {
    const sofa = placed({ id: testId(1), catalog_item_id: SOFA, tile_x: 20, tile_y: 24, level_id: 'ground' });
    database.furniture = [sofa];
    await store().hydrate(LIVE_SCOPE);

    const key = furnitureKey(sofa.id);
    // Not stuck -> rescue does nothing.
    expect(store().rescue(key)).toBe(false);
    expect(database.commits).toEqual([]);

    // Normal move + undo + redo never send restore.
    store().select(key);
    expect(store().moveSelectedTo(20, 27, 'ground')).toBe(true);
    expect(store().undo()).toBe(true);
    expect(store().redo()).toBe(true);
    await settled();
    expect(sentBodies.length).toBe(3);
    expect(JSON.stringify(sentBodies)).not.toContain('"restore"');

    // Outside build mode -> rescue does nothing even for a stuck item.
    database.furniture = [placed({ id: testId(2), catalog_item_id: STOOL, tile_x: 20, tile_y: 0, level_id: 'ground' })];
    await settled();
    store().done();
    expect(store().rescue(furnitureKey(testId(2)))).toBe(false);
  });
});
