import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screenToWorld, worldToScreen, type CameraState, type ScreenPoint } from '@/engine/isoMath';
import { NO_EDITS } from '@/engine/layout/resolve';
import {
  aimAtPoint, BUILD_LEVELS, furnitureTiles, levelForTile, levelTiles, nearestFit, nextFacing, previewPlacement,
  tilePath, tilesPath, turnedOrigin,
} from '../buildGrid';
import { BUILD_ZOOM, edgePanSpeed, frameWorld, MIN_TILE_PX, panBy, tilesTooSmall } from '../buildCamera';
import { previewOf, useBuildStore } from '../buildStore';
import { CATALOG, findCatalogItem, type Rotation } from '../catalog';
import { standAt } from '../layoutCommit';
import { layoutRoom } from '../layoutWorld';

const room = layoutRoom(NO_EDITS);
const { grid } = room;
const item = (id: string) => findCatalogItem(id)!;
const SOFA = item('lp2_linen_sofa');
const STOOL = item('lp2_rattan_stool');
const LAMP = item('lp2_table_lamp');
const store = useBuildStore.getState;
const preview = (x: number, y: number, level = 'ground', what = STOOL, rotation: Rotation = 0) =>
  previewPlacement(room, store().placements, what, { x, y }, rotation, level);
const has = (tiles: readonly ScreenPoint[], x: number, y: number) => tiles.some((tile) => tile.x === x && tile.y === y);

beforeEach(() => {
  store().reset();
  store().enter();
});

describe('why an item does not fit', () => {
  it('says it in a few words, and marks the tiles that are in the way', () => {
    expect(preview(20, 24)).toMatchObject({ ok: true, reason: null, elevation: 0, cells: [{ x: 20, y: 24, ok: true }] });
    expect(preview(-1, 24)).toMatchObject({ ok: false, reason: 'outside' });
    expect(preview(60, 60)).toMatchObject({ ok: false, reason: 'outside' });
    expect(preview(22, 12)).toMatchObject({ ok: false, reason: 'blocked' });
    expect(preview(12, 19)).toMatchObject({ ok: false, reason: 'stairs' });
    // There are two floors at this tile, and either of them can be meant.
    expect(preview(14, 14)).toMatchObject({ ok: true, elevation: 0 });
    expect(preview(14, 14, 'mezzanine')).toMatchObject({ ok: true, elevation: 4.9 });

    const wall = preview(32, 10, 'ground', SOFA);
    expect(wall.reason).toBe('blocked');
    expect(wall.cells).toHaveLength(8);
    expect(wall.cells.filter(({ ok }) => !ok).length).toBeGreaterThan(0);
    expect(wall.cells.filter(({ ok }) => ok).length).toBeGreaterThan(0);
  });

  it('marks exactly the tiles that other furniture takes', () => {
    store().selectCatalogItem(SOFA.id);
    store().placeAt(20, 24);
    const check = preview(22, 25, 'ground', SOFA);
    expect(check.reason).toBe('occupied');
    expect(check.cells.filter(({ ok }) => !ok)).toMatchObject([{ x: 22, y: 25 }, { x: 23, y: 25 }]);
  });

  it('always agrees with the rule that the server applies', () => {
    store().selectCatalogItem(SOFA.id);
    store().placeAt(20, 24);
    for (const what of [SOFA, STOOL]) {
      for (let y = -2; y < grid.height + 2; y++) {
        for (let x = -2; x < grid.width + 2; x++) {
          for (const { id } of BUILD_LEVELS) {
            const standing = standAt(room, store().placements, what, x, y, 0, id);
            const check = preview(x, y, id, what);
            if (check.ok) expect(standing).toMatchObject({ ok: true, geometry: { elevation: check.elevation, level_id: id } });
            else expect(standing).toEqual({ ok: false, reason: check.reason });
          }
        }
      }
    }
  }, 15_000);

  it('is worked out again only for another tile, rotation, level or room', () => {
    store().selectCatalogItem(SOFA.id);
    store().aimAt(20, 24, 'pointer');
    const first = previewOf(store());
    const changed = vi.fn();
    const stop = useBuildStore.subscribe(changed);
    store().aimAt(20, 24, 'pointer');
    stop();
    expect(changed).not.toHaveBeenCalled();
    store().setNotice('Something else');
    store().setVariant('clay');
    expect(previewOf(store())).toBe(first);
    store().aimAt(21, 24, 'pointer');
    const second = previewOf(store());
    expect(second).not.toBe(first);
    store().rotate();
    expect(previewOf(store())).not.toBe(second);
  });
});

describe('levels', () => {
  it('are the four floors, from the lowest to the highest', () => {
    expect(BUILD_LEVELS.map(({ label }) => label)).toEqual(['Terrace', 'Ground', 'Lounge', 'Loft']);
  });

  it('sort every tile into what it is good for', () => {
    const ground = levelTiles(grid, 'ground');
    expect(has(ground.open, 20, 24)).toBe(true);
    expect(has(ground.blocked, 19, 10)).toBe(true);
    expect(has(ground.stairs, 12, 20)).toBe(true);
    // At the foot of the main stairs, of the lounge steps, and inside of the entrance.
    expect(has(ground.landings, 12, 23)).toBe(true);
    expect(has(ground.landings, 17, 30)).toBe(true);
    expect(has(ground.landings, 23, 33)).toBe(true);
    expect(has(levelTiles(grid, 'mezzanine').landings, 12, 16)).toBe(true);
    expect(has(levelTiles(grid, 'lounge').landings, 15, 30)).toBe(true);
    expect(has(levelTiles(grid, 'terrace').landings, 23, 35)).toBe(true);
    expect(levelTiles(grid, 'terrace').stairs).toHaveLength(4);
    for (const { id } of BUILD_LEVELS) {
      const { open, landings, blocked, stairs } = levelTiles(grid, id);
      const all = [...open, ...landings, ...blocked, ...stairs].map(({ x, y }) => `${x},${y}`);
      expect(new Set(all).size).toBe(all.length);
      // The garden path is a single tile wide, so whatever stands on it is in the way.
      for (const { x, y } of open) expect([null, 'cutoff']).toContain(preview(x, y, id).reason);
      for (const { x, y } of landings) expect(preview(x, y, id).reason).toBe('landing');
      for (const { x, y } of [...blocked, ...stairs]) expect(preview(x, y, id).ok).toBe(false);
    }
  });

  it('follow the floor, and stay below the loft until it ends', () => {
    expect(levelForTile(grid, { x: 20, y: 24 }, 'mezzanine')).toBe('ground');
    expect(levelForTile(grid, { x: 5, y: 30 }, 'ground')).toBe('lounge');
    expect(levelForTile(grid, { x: 14, y: 14 }, 'ground')).toBe('ground');
    expect(levelForTile(grid, { x: 14, y: 14 }, 'mezzanine')).toBe('mezzanine');
  });

  it('take the item in hand along to a spot where it fits', () => {
    store().selectCatalogItem(SOFA.id);
    store().aimAt(20, 24, 'pointer');
    for (const id of ['mezzanine', 'lounge', 'ground']) {
      store().setLevel(id);
      expect(store().level).toBe(id);
      expect(previewOf(store())!.ok).toBe(true);
    }
  });

  it('mark furniture as taken, but not a table for a lamp', () => {
    store().selectCatalogItem('lp2_round_coffee_table');
    store().placeAt(20, 24);
    expect(furnitureTiles(store().placements, 'ground')).toHaveLength(4);
    expect(furnitureTiles(store().placements, 'lounge')).toEqual([]);
    expect(furnitureTiles(store().placements, 'ground', LAMP)).toEqual([]);
  });
});

it('finds the closest spot that is free', () => {
  store().selectCatalogItem(SOFA.id);
  store().placeAt(20, 24);
  const spot = nearestFit(room, store().placements, SOFA, 0, { x: 21, y: 24 }, 'ground')!;
  expect(preview(spot.x, spot.y, 'ground', SOFA).ok).toBe(true);
  expect(Math.hypot(spot.x - 20, spot.y - 24)).toBeLessThanOrEqual(2);
  const closed = { ...grid, under: undefined, tiles: grid.tiles.map((row) => row.map((tile) => ({ ...tile, walkable: false }))) };
  expect(nearestFit({ grid: closed }, [], SOFA, 0, { x: 21, y: 24 }, 'ground')).toBeNull();
});

it.each(CATALOG.map((entry) => [entry.id, entry] as const))('%s turns back to where it was', (_id, entry) => {
  const start = { x: 10, y: 10 };
  const turned = turnedOrigin(entry, start, 0, 1);
  expect(turnedOrigin(entry, turned, 1, 0)).toEqual(start);
  expect([0, 1, 2, 3].map((rotation) => nextFacing(rotation as Rotation))).toEqual([1, 0, 1, 0]);
});

describe('the camera', () => {
  /** Zooms like the renderer: the pivot stays where it is. */
  function fakeView(start: CameraState) {
    let camera = start;
    return {
      get camera() { return camera; },
      screenToWorld: (screen: ScreenPoint, z = 0) => screenToWorld(screen, camera, z),
      pickTile: () => null,
      pickPet: () => null,
      setZoom(value: number, pivot: ScreenPoint = { x: 0, y: 0 }) {
        const k = value / camera.zoom;
        camera = {
          zoom: value,
          originX: pivot.x + (camera.originX - pivot.x) * k,
          originY: pivot.y + (camera.originY - pivot.y) * k,
        };
      },
    };
  }
  const zooms = [0.14, 0.3, 0.55, 0.625, 1, 1.7, 3];

  it.each(zooms)('keeps tiles and footprints on the map at zoom %d', (zoom) => {
    const camera = { originX: 217.5, originY: -83.25, zoom };
    for (const [x, y, z] of [[20, 24, 0], [5, 30, 0.686], [8, 5, 4.899], [43, 10, -0.367]] as const) {
      // The path is in world pixels, and `.lp-world` moves it with this very transform.
      const [first, ...others] = tilePath({ x, y }, z).slice(1, -1).split('L').map((pair) => {
        const [px, py] = pair.split(' ').map(Number);
        return { x: camera.originX + px! * zoom, y: camera.originY + py! * zoom };
      });
      const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([dx, dy]) =>
        worldToScreen({ x: x + dx!, y: y + dy!, z }, camera));
      [first!, ...others].forEach((point, index) => {
        // The path is rounded to a tenth of a world pixel.
        expect(Math.abs(point.x - corners[index]!.x)).toBeLessThanOrEqual(0.051 * zoom);
        expect(Math.abs(point.y - corners[index]!.y)).toBeLessThanOrEqual(0.051 * zoom);
      });
    }
  });

  it.each(zooms)('aims at the tile under the pointer at zoom %d', (zoom) => {
    const camera = { originX: 217.5, originY: -83.25, zoom };
    for (const rotation of [0, 1] as const) {
      const size = rotation ? { w: 2, d: 4 } : { w: 4, d: 2 };
      const middle = worldToScreen({ x: 20 + size.w / 2, y: 24 + size.d / 2, z: 0 }, camera);
      const view = { camera, pickTile: () => ({ x: 20, y: 24, z: 0 }) };
      expect(aimAtPoint(middle, view, room, [], SOFA, rotation, 'lounge'))
        .toEqual({ origin: { x: 20, y: 24 }, level: 'ground' });
    }
  });

  it('follows the slope of the stairs', () => {
    const [top, , bottom] = tilesPath(grid, [{ x: 12, y: 17 }], 'ground', 0).slice(1, -1).split('L')
      .map((pair) => Number(pair.split(' ')[1]));
    expect(bottom! - top!).toBeCloseTo(32 + (4.899 - 4.083) * 32, 0);
  });

  it.each(zooms)('moves without a visible zoom at %d', (zoom) => {
    const view = fakeView({ originX: 100, originY: 50, zoom });
    panBy(view, 37, -12);
    expect(view.camera.originX).toBeCloseTo(137, 1);
    expect(view.camera.originY).toBeCloseTo(38, 1);
    expect(view.camera.zoom).toBeCloseTo(zoom, 4);
    expect(view.camera.zoom).toBeLessThanOrEqual(3);
  });

  describe('near an edge of the screen', () => {
    const MIDDLE = { x: 640, y: 400 };
    const speed = (x: number, y: number, from = MIDDLE) => edgePanSpeed({ x, y }, from, 1280, 800);
    const onDesktop = () => vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
    afterEach(() => { vi.unstubAllGlobals(); });

    it('moves the map away from it, faster the closer it gets, and not at all elsewhere', () => {
      onDesktop();
      expect(speed(700, 300)).toEqual({ x: 0, y: 0 });
      expect(speed(10, 400).x).toBeGreaterThan(0);
      expect(speed(640, 10).y).toBeGreaterThan(0);
      expect(speed(640, 790).y).toBeLessThan(0);
      const [near, nearer, there] = [50, 20, 0].map((x) => speed(x, 400).x);
      expect(near).toBeGreaterThan(0);
      expect(nearer).toBeGreaterThan(near!);
      expect(there).toBeGreaterThan(nearer!);
      // Past the edge it does not get any faster.
      expect(speed(-300, 400).x).toBe(there);
      const corner = speed(0, 0);
      expect(corner.x > 0 && corner.y > 0).toBe(true);
    });

    it('counts the palette next to the map as its edge', () => {
      onDesktop();
      expect(speed(1280 - 330, 400).x).toBeLessThan(0);
      expect(speed(1280 - 420, 400).x).toBe(0);
      vi.unstubAllGlobals();
      // On a phone it folds away, and the map goes all the way.
      expect(edgePanSpeed({ x: 380, y: 400 }, { x: 200, y: 400 }, 390, 844).x).toBeLessThan(0);
      expect(edgePanSpeed({ x: 300, y: 400 }, { x: 200, y: 400 }, 390, 844).x).toBe(0);
    });

    it('waits until something that was picked up there is moved towards it', () => {
      onDesktop();
      const from = { x: 30, y: 400 };
      expect(speed(30, 400, from)).toEqual({ x: 0, y: 0 });
      expect(speed(45, 400, from).x).toBe(0);
      expect(speed(20, 400, from).x).toBeGreaterThan(0);
    });
  });

  it('brings a place into view with tiles that a finger can hit', () => {
    const view = fakeView({ originX: 195, originY: 300, zoom: 0.14 });
    expect(tilesTooSmall(0.14)).toBe(true);
    frameWorld(view, { x: 20, y: 24, z: 0 }, { x: 195, y: 360 }, BUILD_ZOOM);
    const at = worldToScreen({ x: 20, y: 24, z: 0 }, view.camera);
    expect(at.x).toBeCloseTo(195, 3);
    expect(at.y).toBeCloseTo(360, 3);
    expect(view.camera.zoom * 64).toBeGreaterThanOrEqual(MIN_TILE_PX);

    // Whoever has zoomed in further stays there.
    view.setZoom(1.5);
    frameWorld(view, { x: 8, y: 5, z: 4.899 }, { x: 195, y: 360 }, BUILD_ZOOM);
    expect(view.camera.zoom).toBeCloseTo(1.5, 4);
    expect(worldToScreen({ x: 8, y: 5, z: 4.899 }, view.camera).x).toBeCloseTo(195, 1);
  });
});
