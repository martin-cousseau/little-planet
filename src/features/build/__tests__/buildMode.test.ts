import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAtriumWorld } from '@/engine/atriumWorld';
import { worldToScreen, screenToWorld } from '@/engine/isoMath';
import { furnitureKey } from '@/engine/layout/ops';
import type { WalkGrid } from '@/engine/pathfinding';
import { deriveCamera } from '../../shared/worldView';
import type { LayoutPlacement } from '../layoutContracts';
import { FakeDatabase, LIVE_SCOPE, mockLayoutBackend, placed, testId } from './layoutBackend';
import { useBuildStore } from '../buildStore';
import { CATALOG, CATALOG_CATEGORIES, findCatalogItem, type Rotation } from '../catalog';
import { furnitureArt } from '../furnitureArt';
import {
  avatarGrid, checkPlacement, depthOrder, furnitureTops, originForTile, pickTabletop, settlePlacements, withFurniture, type Placed,
} from '../placement';

vi.mock('server-only', () => ({}));

const { grid } = createAtriumWorld();
const room = { grid };
const SOFA = 'lp2_linen_sofa';
const TABLE = 'lp2_round_coffee_table';
const LAMP = 'lp2_table_lamp';
/** Open floor in front of the tree planter. */
const OPEN = { x: 20, y: 24 };

const store = useBuildStore.getState;
const only = () => store().placements[0]!;
function place(id: string, x = OPEN.x, y = OPEN.y) {
  store().selectCatalogItem(id);
  return store().placeAt(x, y);
}

beforeEach(() => {
  store().reset();
  store().enter();
});

describe('catalog', () => {
  it('fills every category with unique items', () => {
    expect(new Set(CATALOG.map((item) => item.id)).size).toBe(CATALOG.length);
    for (const { id } of CATALOG_CATEGORIES) {
      expect(CATALOG.filter((item) => item.category === id).length).toBeGreaterThanOrEqual(4);
    }
  });

  it('shares no id with the props that the first migration seeded', () => {
    const manifest = JSON.parse(readFileSync(path.resolve('tools/art-pipeline/manifest.json'), 'utf8')) as {
      furniture: { id: string }[];
    };
    for (const { id } of manifest.furniture) expect(findCatalogItem(id)).toBeUndefined();
  });

  it.each(CATALOG.map((item) => [item.id, item] as const))('%s draws in every color and rotation', (_id, item) => {
    const { width, depth, height } = item.footprint;
    expect(Number.isInteger(width) && Number.isInteger(depth) && height > 0).toBe(true);
    expect(item.id.length).toBeLessThanOrEqual(80);
    expect(new Set(item.variants.map(({ id }) => id)).size).toBe(item.variants.length);
    expect(item.variants.length).toBeGreaterThanOrEqual(3);
    for (const variant of item.variants) {
      for (const rotation of [0, 1, 2, 3] as Rotation[]) {
        const { shapes, bounds } = furnitureArt(item, variant, rotation);
        expect(shapes.length).toBeGreaterThan(0);
        expect(bounds.width * bounds.height).toBeGreaterThan(0);
        for (const { d, fill } of shapes) {
          expect(d).toMatch(/^M[-\d. LAQZM]+$/);
          expect(fill).toMatch(/^#[0-9a-f]{6}$/);
        }
      }
    }
  });
});

describe('placing', () => {
  it('puts an item on open floor and selects it', () => {
    const placed = place(SOFA)!;
    expect(placed).toMatchObject({ catalog_item_id: SOFA, tile_x: 20, tile_y: 24, rotation: 0, variant: 'oat' });
    expect(store()).toMatchObject({ placements: [placed], selectedKey: furnitureKey(placed.id), selectedCatalogItemId: null });
  });

  it('refuses walls, the planter and the outside', () => {
    // Column 22 of row 12 is the tree planter.
    for (const [x, y] of [[22, 12], [0, 0], [-1, 5], [60, 60]] as const) {
      expect(place('lp2_rattan_stool', x, y)).toBeNull();
      expect(store().notice).toBeTruthy();
    }
    expect(store().placements).toEqual([]);
  });

  it('checks every tile of the footprint, not only the first', () => {
    const sofa = findCatalogItem(SOFA)!;
    // Column 31 is the last open one in row 10, and a wall comes after it.
    expect(checkPlacement(room, [], findCatalogItem('lp2_rattan_stool')!, 32, 10, 0).ok).toBe(true);
    expect(checkPlacement(room, [], sofa, 32, 10, 0)).toMatchObject({ ok: false, reason: 'blocked' });
  });

  it('refuses the stairs', () => {
    expect(checkPlacement(room, [], findCatalogItem('lp2_rattan_stool')!, 12, 19, 0)).toMatchObject({ ok: false, reason: 'stairs' });
  });

  it('never stands on a blocked tile, anywhere in the hub', () => {
    const sofa = findCatalogItem(SOFA)!;
    let fits = 0;
    for (let y = -2; y < grid.height + 2; y++) {
      for (let x = -2; x < grid.width + 2; x++) {
        if (!checkPlacement(room, [], sofa, x, y, 1).ok) continue;
        fits++;
        for (let dy = 0; dy < 4; dy++) for (let dx = 0; dx < 2; dx++) {
          expect(grid.tiles[y + dy]![x + dx]!.walkable).toBe(true);
        }
      }
    }
    expect(fits).toBeGreaterThan(100);
  });

  it('keeps furniture apart, and lets rugs go under it', () => {
    place(SOFA);
    expect(place('lp2_rattan_stool', 21, 25)).toBeNull();
    expect(place('lp2_round_rug', 20, 24)).not.toBeNull();
    expect(place('lp2_striped_rug', 21, 25)).toBeNull();
  });

  it('stands small things on tables, one per tile', () => {
    const table = place(TABLE)!;
    expect(place(LAMP)!.elevation).toBeCloseTo(table.elevation + 0.95, 5);
    expect(place('lp2_book_stack')).toBeNull();
    expect(place('lp2_book_stack', 21, 24)).not.toBeNull();
  });

  it('works on the mezzanine, at its own height', () => {
    expect(place('lp2_rattan_stool', 8, 5)!.elevation).toBeCloseTo(4.9, 5);
  });

  it('does nothing outside of build mode', () => {
    store().done();
    expect(place(SOFA)).toBeNull();
  });
});

describe('arranging', () => {
  it('moves to open tiles only', () => {
    place(SOFA);
    store().startMoving();
    expect(store().moveSelectedTo(22, 12)).toBe(false);
    expect(only()).toMatchObject({ tile_x: 20, tile_y: 24 });
    // Overlapping its own old place is fine.
    expect(store().moveSelectedTo(21, 24)).toBe(true);
    expect(only()).toMatchObject({ tile_x: 21, tile_y: 24 });
    expect(store().moving).toBe(false);
  });

  it('offers only the two facings that look different, until rear views exist', () => {
    place(SOFA);
    for (const expected of [1, 0, 1]) {
      expect(store().rotate()).toBe(true);
      expect(only().rotation).toBe(expected);
    }
  });

  it('refuses a turn that does not fit', () => {
    place(SOFA);
    // Two rows of floor are left between them: long items only fit lengthwise.
    for (const x of [18, 22]) {
      expect(place(SOFA, x, 22)).not.toBeNull();
      expect(place(SOFA, x, 26)).not.toBeNull();
    }
    store().select(furnitureKey(only().id));
    expect(store().rotate()).toBe(false);
    expect(store().notice).toBeTruthy();
    expect(only().rotation).toBe(0);
  });

  it('turns and recolors an item before it is placed', () => {
    store().selectCatalogItem(SOFA);
    store().rotate();
    store().setVariant('sage');
    expect(store().placeAt(OPEN.x, OPEN.y)).toMatchObject({ rotation: 1, variant: 'sage' });
  });

  it('removes the selected item', () => {
    place(SOFA);
    expect(store().removeSelected()).toBe(true);
    expect(store()).toMatchObject({ placements: [], selectedKey: null });
    expect(store().removeSelected()).toBe(false);
  });

  it('leaves nothing floating: a lamp goes where its table goes, and waits in storage once that is gone', () => {
    const table = place(TABLE)!;
    const lamp = place(LAMP, 21, 24)!;
    const lampNow = () => store().layout.furniture.find(({ id }) => id === lamp.id)!;
    store().select(furnitureKey(table.id));
    expect(store().moveSelectedTo(26, 24)).toBe(true);
    expect(lampNow()).toMatchObject({ tile_x: 27, tile_y: 24, host_key: furnitureKey(table.id), elevation: 0.95 });
    expect(store().rotate()).toBe(true);
    expect(lampNow()).toMatchObject({ tile_x: 26, tile_y: 25, rotation: 1 });
    expect(store().removeSelected()).toBe(true);
    expect(store().placements).toEqual([]);
    expect(lampNow()).toMatchObject({ stored: true, host_key: null });
    store().undo();
    expect(store().placements).toHaveLength(2);
    expect(lampNow()).toMatchObject({ tile_x: 26, tile_y: 25, host_key: furnitureKey(table.id), stored: false });
  });
});

describe('undo and cancel', () => {
  it('takes changes back one at a time, newest first', () => {
    const { id } = place(SOFA)!;
    store().rotate();
    store().moveSelectedTo(22, 24);
    store().setVariant('clay');
    store().removeSelected();

    store().undo();
    expect(only()).toMatchObject({ id, tile_x: 22, rotation: 1, variant: 'clay' });
    store().undo();
    expect(only().variant).toBe('oat');
    store().undo();
    expect(only()).toMatchObject({ tile_x: 20, rotation: 1 });
    store().undo();
    expect(only().rotation).toBe(0);
    store().undo();
    expect(store().placements).toEqual([]);
    expect(store().undo()).toBe(false);
  });

  it('cancel restores how it was when build mode was opened', () => {
    place(SOFA);
    store().done();
    const before = store().placements;
    store().enter();
    store().select(furnitureKey(before[0]!.id));
    store().rotate();
    place(TABLE, 26, 26);
    store().cancel();
    expect(store()).toMatchObject({ placements: before, buildModeActive: false, undoStack: [] });
  });

  it('steps back from moving, to selected, to nothing', () => {
    place(SOFA);
    store().startMoving();
    expect([store().stepBack(), store().moving]).toEqual([true, false]);
    expect([store().stepBack(), store().selectedKey]).toEqual([true, null]);
    expect(store().stepBack()).toBe(false);
  });
});

describe('settling on a floor that has changed', () => {
  const row = (id: string, catalog_item_id: string, elevation: number, at = OPEN, rotation: Rotation = 0): Placed =>
    ({ id, catalog_item_id, tile_x: at.x, tile_y: at.y, elevation, rotation });
  const heights = (rows: readonly Placed[]) => Object.fromEntries(rows.map(({ id, elevation }) => [id, elevation]));
  const LOUNGE = { x: 11, y: 30 };
  /** Inside the back wall, where nothing can be placed any more. */
  const WALL = { x: 20, y: 0 };

  it('puts items on the floor, and small things on the table below them', () => {
    const rows = [
      row('lamp', LAMP, 1.64), row('table', TABLE, 0.69), row('sofa', SOFA, 0, LOUNGE), row('alone', LAMP, 0.3, { x: 26, y: 26 }),
    ];
    const settled = settlePlacements(room, rows);
    expect(heights(settled)).toEqual({ lamp: 0.95, table: 0, sofa: 0.69, alone: 0 });
    expect(heights(settlePlacements(room, [...rows].reverse()))).toEqual(heights(settled));
    expect(rows[1]!.elevation).toBe(0.69);
  });

  it('keeps a lamp on its table when only one of them was saved on the new floor', () => {
    for (const [lamp, table] of [[0.95, 0.69], [1.64, 0]] as const) {
      expect(heights(settlePlacements(room, [row('lamp', LAMP, lamp), row('table', TABLE, table)])))
        .toEqual({ lamp: 0.95, table: 0 });
    }
  });

  it('changes nothing the second time, and nothing that was placed here', () => {
    const settled = settlePlacements(room, [row('lamp', LAMP, 3), row('table', TABLE, 2)]);
    expect(settlePlacements(room, settled)).toBe(settled);
    place(TABLE);
    place(LAMP);
    place(SOFA, LOUNGE.x, LOUNGE.y);
    expect(store().placements).toHaveLength(3);
    expect(settlePlacements(room, store().placements)).toBe(store().placements);
  });

  /** Saved rows, as the shared layout stores them. */
  const saved = (id: number, catalog_item_id: string, elevation: number, at = OPEN) =>
    placed({ id: testId(id), catalog_item_id, tile_x: at.x, tile_y: at.y, elevation });
  const savedHeights = (rows: readonly LayoutPlacement[]) =>
    Object.fromEntries(rows.map(({ id, elevation }) => [id, elevation]));
  const NAMES: Record<string, string> = { [testId(1)]: 'sofa', [testId(2)]: 'table' };
  const byName = (rows: readonly LayoutPlacement[]) =>
    Object.fromEntries(rows.map(({ id, elevation }) => [NAMES[id], elevation]));

  let database: FakeDatabase;
  beforeEach(() => {
    ({ database } = mockLayoutBackend());
  });
  afterEach(() => {
    store().reset();
    vi.unstubAllGlobals();
  });

  it('happens on load, and is never saved', async () => {
    database.furniture = [saved(1, SOFA, 0, LOUNGE), saved(2, TABLE, 0.69)];
    await store().hydrate(LIVE_SCOPE);
    expect(byName(store().placements)).toEqual({ sofa: 0.69, table: 0 });
    await store().refresh();
    expect(byName(store().placements)).toEqual({ sofa: 0.69, table: 0 });
    expect(database.calls.every(({ name }) => name === 'get_world_layout')).toBe(true);
    expect(savedHeights(database.furniture)).toEqual({ [testId(1)]: 0, [testId(2)]: 0.69 });
  });

  it('leaves items in a blocked spot where they are, to be selected and moved', async () => {
    database.furniture = [saved(3, SOFA, 0, WALL)];
    await store().hydrate(LIVE_SCOPE);
    expect(checkPlacement(room, [], findCatalogItem(SOFA)!, WALL.x, WALL.y, 0)).toMatchObject({ ok: false });
    expect(only()).toMatchObject({ tile_x: WALL.x, tile_y: WALL.y });
    store().select(furnitureKey(testId(3)));
    store().startMoving();
    expect(store().moveSelectedTo(OPEN.x, OPEN.y)).toBe(true);
    expect(only()).toMatchObject({ tile_x: OPEN.x, tile_y: OPEN.y, elevation: 0 });
    await vi.waitFor(() =>
      expect(database.calls.some(({ name }) => name === 'apply_world_layout_ops')).toBe(true));
  });
});

describe('projection', () => {
  const camera = { originX: 312.5, originY: -87.25, zoom: 0.6137 };
  const view = { screenToWorld: (screen: { x: number; y: number }, z = 0) => screenToWorld(screen, camera, z) };

  it('derives the exact camera from two probes', () => {
    const derived = deriveCamera(view);
    expect(derived.originX).toBeCloseTo(camera.originX, 8);
    expect(derived.originY).toBeCloseTo(camera.originY, 8);
    expect(derived.zoom).toBeCloseTo(camera.zoom, 10);
  });

  it('centers an item on the tapped tile', () => {
    expect(originForTile(findCatalogItem(SOFA)!, 0, { x: 10, y: 10 })).toEqual({ x: 9, y: 10 });
    expect(originForTile(findCatalogItem(SOFA)!, 1, { x: 10, y: 10 })).toEqual({ x: 10, y: 9 });
  });

  it('finds the table top below the pointer', () => {
    const table = place(TABLE)!;
    const tops = furnitureTops(store().placements);
    const on = (x: number, y: number) =>
      pickTabletop(worldToScreen({ x, y, z: table.elevation + 0.95 }, camera), camera, tops);
    const found = on(20.5, 24.5)!;
    expect(found.top.key).toBe(furnitureKey(table.id));
    expect([found.x, found.y]).toEqual([expect.closeTo(20.5, 6), expect.closeTo(24.5, 6)]);
    expect(on(19.5, 24.5)).toBeNull();
  });

  it('draws a pet in front of or behind a sofa, and always over a rug', () => {
    const sofa = place(SOFA)!;
    const rug = place('lp2_round_rug', 20, 26)!;
    const depth = depthOrder(store().placements);
    expect(depth.at(21, 26.5, 0)).toBeGreaterThan(depth.of(sofa.id));
    expect(depth.at(21, 23.5, 0)).toBeLessThan(depth.of(sofa.id));
    expect(depth.at(22, 28, 0)).toBeGreaterThan(depth.of(rug.id));
  });

  it('blocks furniture for pets without touching the grid of the avatars', () => {
    place(SOFA);
    place('lp2_round_rug', 20, 26);
    const floor = withFurniture(grid, store().placements);
    expect(floor.tiles[24]![20]!.walkable).toBe(false);
    expect(floor.tiles[27]![21]!.walkable).toBe(true);
    expect(grid.tiles[24]![20]!.walkable).toBe(true);
  });
});

describe('walking around furniture', () => {
  const sofa = (id: string, tile_x: number, tile_y: number, level_id: string | null): Placed =>
    ({ id, catalog_item_id: SOFA, tile_x, tile_y, elevation: 0, rotation: 0, level_id });
  const isOpen = (floor: WalkGrid, x: number, y: number) => floor.tiles[y]![x]!.walkable;

  it('is for what was placed in a shared layout. Older rows stay where they are, and passable', () => {
    const rows = [sofa('old', 20, 24, null), sofa('new', 20, 28, 'ground')];
    const people = avatarGrid(grid, rows);
    expect([isOpen(people, 20, 24), isOpen(people, 20, 28)]).toEqual([true, false]);
    // Pets have always walked around everything.
    const pets = withFurniture(grid, rows);
    expect([isOpen(pets, 20, 24), isOpen(pets, 20, 28)]).toEqual([false, false]);
    expect(avatarGrid(grid, rows)).toBe(people);
    expect(avatarGrid(grid, [rows[0]!])).toBe(grid);
  });

  it('never locks anybody in, not even if the room has changed around it', () => {
    // A single row of floor, and a sofa in the middle of it.
    const corridor = { ...grid, under: undefined, tiles: grid.tiles.map((tiles, y) =>
      tiles.map((tile) => (y === 24 ? tile : { ...tile, walkable: false }))) };
    expect(isOpen(avatarGrid(corridor, [sofa('across', 24, 24, 'ground')]), 24, 24)).toBe(true);
  });
});
