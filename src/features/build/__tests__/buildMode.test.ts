import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAtriumWorld } from '@/engine/atriumWorld';
import { worldToScreen, screenToWorld } from '@/engine/isoMath';
import { mockProxy, SCOPE } from '../../shared/__tests__/server';
import { deriveCamera } from '../../shared/worldView';
import { useBuildStore } from '../buildStore';
import { CATALOG, CATALOG_CATEGORIES, findCatalogItem, type Rotation } from '../catalog';
import { furnitureArt } from '../furnitureArt';
import {
  checkPlacement, depthOrder, originForTile, pickPlacementTile, settlePlacements, withFurniture, type Placed,
} from '../placement';

const { grid } = createAtriumWorld();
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
  store().setGrid(grid);
  store().enter();
});
afterEach(() => vi.unstubAllGlobals());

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
    expect(store()).toMatchObject({ placements: [placed], selectedPlacementId: placed.id, selectedCatalogItemId: null });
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
    expect(checkPlacement(grid, [], findCatalogItem('lp2_rattan_stool')!, 32, 10, 0).ok).toBe(true);
    expect(checkPlacement(grid, [], sofa, 32, 10, 0)).toEqual({ ok: false, reason: 'blocked' });
  });

  it('refuses the stairs and the step of the lounge', () => {
    expect(checkPlacement(grid, [], findCatalogItem('lp2_rattan_stool')!, 12, 19, 0)).toEqual({ ok: false, reason: 'uneven' });
  });

  it('never stands on a blocked tile, anywhere in the hub', () => {
    const sofa = findCatalogItem(SOFA)!;
    let fits = 0;
    for (let y = -2; y < grid.height + 2; y++) {
      for (let x = -2; x < grid.width + 2; x++) {
        if (!checkPlacement(grid, [], sofa, x, y, 1).ok) continue;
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

  it('turns a quarter at a time, and all the way round', () => {
    place(SOFA);
    for (const expected of [1, 2, 3, 0]) {
      expect(store().rotate()).toBe(true);
      expect(only().rotation).toBe(expected);
    }
  });

  it('skips the turns that do not fit', () => {
    // Two rows of floor: long items only fit lengthwise.
    const corridor = { ...grid, tiles: grid.tiles.map((row, y) =>
      row.map((tile) => (y === 24 || y === 25 ? tile : { ...tile, walkable: false }))) };
    store().setGrid(corridor);
    place(SOFA);
    expect(store().rotate()).toBe(true);
    expect(only().rotation).toBe(2);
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
    expect(store()).toMatchObject({ placements: [], selectedPlacementId: null });
    expect(store().removeSelected()).toBe(false);
  });

  it('leaves nothing floating: a table with a lamp on it stays', () => {
    const table = place(TABLE)!;
    place(LAMP);
    store().selectPlacement(table.id);
    expect(store().removeSelected()).toBe(false);
    expect(store().rotate()).toBe(false);
    expect(store().moveSelectedTo(26, 24)).toBe(false);
    expect(store().placements).toHaveLength(2);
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
    store().selectPlacement(before[0]!.id);
    store().rotate();
    place(TABLE, 26, 26);
    store().cancel();
    expect(store()).toMatchObject({ placements: before, buildModeActive: false, undoStack: [] });
  });

  it('steps back from moving, to selected, to nothing', () => {
    place(SOFA);
    store().startMoving();
    expect([store().stepBack(), store().moving]).toEqual([true, false]);
    expect([store().stepBack(), store().selectedPlacementId]).toEqual([true, null]);
    expect(store().stepBack()).toBe(false);
  });
});

describe('saving', () => {
  it('sends each change in order, as the signed-in player', async () => {
    const calls = mockProxy();
    await store().hydrate(SCOPE);
    place(SOFA);
    store().rotate();
    store().removeSelected();
    await store().refresh();
    expect(calls.map((call) => call.method)).toEqual(['select', 'insert', 'update', 'delete', 'select']);
    expect(calls[1]!.values).toMatchObject({ space_id: 'space', world_id: 'world', placed_by: 'me', tile_x: 20 });
    expect(calls[2]!.values).toEqual({ rotation: 1, elevation: expect.any(Number) });
  });

  it('takes a change back that could not be saved', async () => {
    mockProxy((call) => {
      if (call.method === 'insert') throw 500;
    });
    await store().hydrate(SCOPE);
    place(SOFA);
    expect(store().placements).toHaveLength(1);
    await vi.waitFor(() => expect(store().placements).toEqual([]));
    expect(store().notice).toContain('wasn’t saved');
  });

  it('loads what is known, and leaves the seeded props of the old atrium alone', async () => {
    mockProxy((call) => call.method === 'select'
      ? [{ id: 'a', catalog_item_id: SOFA, tile_x: 20, tile_y: 24, elevation: 0, rotation: 0 },
        { id: 'b', catalog_item_id: 'espresso_counter_oak', tile_x: 4, tile_y: 14, elevation: 0, rotation: 0 }]
      : undefined);
    await store().hydrate(SCOPE);
    expect(store().placements.map((row) => row.id)).toEqual(['a']);
  });
});

describe('settling on a floor that has changed', () => {
  const row = (id: string, catalog_item_id: string, elevation: number, at = OPEN, rotation: Rotation = 0): Placed =>
    ({ id, catalog_item_id, tile_x: at.x, tile_y: at.y, elevation, rotation });
  const heights = (rows: readonly Placed[]) => Object.fromEntries(rows.map(({ id, elevation }) => [id, elevation]));
  const LOUNGE = { x: 12, y: 30 };
  /** Inside the back wall, where nothing can be placed any more. */
  const WALL = { x: 20, y: 0 };

  it('puts items on the floor, and small things on the table below them', () => {
    const rows = [
      row('lamp', LAMP, 1.64), row('table', TABLE, 0.69), row('sofa', SOFA, 0, LOUNGE), row('alone', LAMP, 0.3, { x: 26, y: 26 }),
    ];
    const settled = settlePlacements(grid, rows);
    expect(heights(settled)).toEqual({ lamp: 0.95, table: 0, sofa: 0.69, alone: 0 });
    expect(heights(settlePlacements(grid, [...rows].reverse()))).toEqual(heights(settled));
    expect(rows[1]!.elevation).toBe(0.69);
  });

  it('keeps a lamp on its table when only one of them was saved on the new floor', () => {
    for (const [lamp, table] of [[0.95, 0.69], [1.64, 0]] as const) {
      expect(heights(settlePlacements(grid, [row('lamp', LAMP, lamp), row('table', TABLE, table)])))
        .toEqual({ lamp: 0.95, table: 0 });
    }
  });

  it('changes nothing the second time, and nothing that was placed here', () => {
    const settled = settlePlacements(grid, [row('lamp', LAMP, 3), row('table', TABLE, 2)]);
    expect(settlePlacements(grid, settled)).toBe(settled);
    place(TABLE);
    place(LAMP);
    place(SOFA, LOUNGE.x, LOUNGE.y);
    expect(store().placements).toHaveLength(3);
    expect(settlePlacements(grid, store().placements)).toBe(store().placements);
  });

  it('happens on load, whichever of the floor and the furniture comes first, and is never saved', async () => {
    const saved = [row('sofa', SOFA, 0, LOUNGE), row('table', TABLE, 0.69)];
    const calls = mockProxy((call) => (call.method === 'select' ? saved : undefined));
    await store().hydrate(SCOPE);
    expect(heights(store().placements)).toEqual({ sofa: 0.69, table: 0 });
    await store().refresh();
    expect(heights(store().placements)).toEqual({ sofa: 0.69, table: 0 });

    store().reset();
    useBuildStore.setState({ grid: null });
    await store().hydrate(SCOPE);
    expect(heights(store().placements)).toEqual({ sofa: 0, table: 0.69 });
    store().setGrid(grid);
    expect(heights(store().placements)).toEqual({ sofa: 0.69, table: 0 });
    expect(calls.map((call) => call.method)).toEqual(['select', 'select', 'select']);
  });

  it('leaves items in a blocked spot where they are, to be selected and moved', async () => {
    const calls = mockProxy((call) => (call.method === 'select' ? [row('stuck', SOFA, 0, WALL)] : undefined));
    await store().hydrate(SCOPE);
    expect(checkPlacement(grid, [], findCatalogItem(SOFA)!, WALL.x, WALL.y, 0)).toMatchObject({ ok: false });
    expect(only()).toMatchObject({ tile_x: WALL.x, tile_y: WALL.y });
    store().selectPlacement('stuck');
    store().startMoving();
    expect(store().moveSelectedTo(OPEN.x, OPEN.y)).toBe(true);
    expect(only()).toMatchObject({ tile_x: OPEN.x, tile_y: OPEN.y, elevation: 0 });
    await vi.waitFor(() => expect(calls.at(-1)).toMatchObject({ method: 'update' }));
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

  it('aims at a table top for small things, and at the floor for the rest', () => {
    const table = place(TABLE)!;
    const top = worldToScreen({ x: 20.5, y: 24.5, z: table.elevation + 0.95 }, camera);
    const behind = { x: 19, y: 23 };
    const pick = (id: string) => pickPlacementTile(top, camera, behind, store().placements, findCatalogItem(id)!);
    expect(pick(LAMP)).toEqual({ x: 20, y: 24 });
    expect(pick('lp2_rattan_stool')).toBe(behind);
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
