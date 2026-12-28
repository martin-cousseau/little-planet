import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  ATRIUM_HEIGHT, ATRIUM_SPAWNS, ATRIUM_WIDTH, createAtriumWorld, MEZZANINE_DEPTH, MEZZANINE_Z,
} from '../atriumWorld';
import { drawProceduralFurniture } from '../furnitureArt';
import { footprintToAABB, tileToWorldCenter } from '../isoMath';
import { canMoveBetween, findPath, isWalkable } from '../pathfinding';

const { scene, grid } = createAtriumWorld();

function reachable() {
  const start = ATRIUM_SPAWNS[0];
  const queue: [number, number][] = [[Math.floor(start.x), Math.floor(start.y)]];
  const seen = new Set([queue[0]!.join()]);
  for (const [x, y] of queue) {
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const key = `${x + dx},${y + dy}`;
      if (seen.has(key) || !canMoveBetween(grid, x, y, x + dx, y + dy)) continue;
      seen.add(key);
      queue.push([x + dx, y + dy]);
    }
  }
  return seen;
}

describe('University Coffee Atrium', () => {
  it('is a 24×20 grid with a mezzanine', () => {
    expect([scene.gridWidth, scene.gridHeight]).toEqual([24, 20]);
    expect(scene.floorHeightmap).toHaveLength(ATRIUM_HEIGHT);
    expect(scene.floorHeightmap.every(row => row.length === ATRIUM_WIDTH)).toBe(true);
    expect(scene.floorHeightmap[0]![0]).toBe(MEZZANINE_Z);
    expect(scene.floorHeightmap[MEZZANINE_DEPTH]![0]).toBe(0);
  });

  it('spawns both players on free ground, apart from each other', () => {
    const [a, b] = ATRIUM_SPAWNS;
    for (const { x, y, z } of ATRIUM_SPAWNS) {
      expect(isWalkable(grid, Math.floor(x), Math.floor(y))).toBe(true);
      expect(grid.tiles[Math.floor(y)]![Math.floor(x)]!.elevation).toBe(z);
    }
    expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThanOrEqual(1);
  });

  it('leaves no walkable tile cut off', () => {
    const open = grid.tiles.flat().filter(tile => tile.walkable).map(({ x, y }) => `${x},${y}`);
    const seen = reachable();
    expect(open.filter(tile => !seen.has(tile))).toEqual([]);
    expect(open.length).toBeGreaterThan(300);
  });

  it('lets a player walk up to every station', () => {
    const seen = reachable();
    const stations = scene.furniture.filter(item => item.stationId);
    expect(new Set(stations.map(item => item.stationId)).size).toBe(10);
    for (const item of stations) {
      const box = footprintToAABB(item.x, item.y, item.z, item, item.rotation);
      let near = false;
      for (let y = box.yMin - 1; y <= box.yMax; y++) {
        for (let x = box.xMin - 1; x <= box.xMax; x++) near ||= seen.has(`${x},${y}`);
      }
      expect(near, item.id).toBe(true);
    }
  });

  it('climbs the stairs to the mezzanine', () => {
    const path = findPath(grid, ATRIUM_SPAWNS[0], tileToWorldCenter(1, 5));
    expect(path.at(-1)).toMatchObject({ x: 1.5, y: 5.5, z: MEZZANINE_Z });
    const heights = path.map(p => p.z);
    expect(heights).toEqual([...heights].sort((a, b) => a - b));
    expect(heights).toContain(0.75);
  });

  it('gives each placement a unique id and overlaps no solid props', () => {
    expect(new Set(scene.furniture.map(item => item.id)).size).toBe(scene.furniture.length);
    const boxes = scene.furniture.filter(item => !item.walkable)
      .map(item => ({ id: item.id, ...footprintToAABB(item.x, item.y, item.z, item, item.rotation) }));
    const e = 1e-6;
    const clashes = boxes.flatMap((a, i) => boxes.slice(i + 1)
      .filter(b => a.xMin < b.xMax - e && b.xMin < a.xMax - e && a.yMin < b.yMax - e &&
        b.yMin < a.yMax - e && a.zMin < b.zMax - e && b.zMin < a.zMax - e)
      .map(b => `${a.id} / ${b.id}`));
    expect(clashes).toEqual([]);
  });

  it('puts the props the database seeds in the same places', () => {
    const sql = readFileSync('supabase/migrations/001_core_spaces_worlds.sql', 'utf8');
    const seeds = [...sql.matchAll(/^\s+\('([a-z_]+)',\s+(\d+),\s+(\d+), ([\d.]+), (?:'(\w+)'|null)\)/gm)];
    expect(seeds).toHaveLength(16);
    for (const [, catalogId, x, y, z, station] of seeds) {
      const match = scene.furniture.find(item => item.catalogId === catalogId && item.x === +x! && item.y === +y!);
      expect(match, `${catalogId} at ${x},${y}`).toBeDefined();
      expect(match!.z).toBeCloseTo(+z!);
      expect(match!.stationId).toBe(station);
    }
  });

  it('uses painted shells only when they exist, without the built walls', () => {
    expect(scene).toMatchObject({ renderMode: 'modular_grid', cleanPlateUrl: undefined, topOverlayUrl: undefined });
    expect(createAtriumWorld({ topOverlayUrl: '/overlay.png' }).scene.topOverlayUrl).toBeUndefined();
    const painted = createAtriumWorld({ cleanPlateUrl: '/plate.png', topOverlayUrl: '/overlay.png' });
    expect(painted.scene).toMatchObject({
      renderMode: 'shell_hybrid', cleanPlateUrl: '/plate.png', topOverlayUrl: '/overlay.png',
    });
    expect(painted.scene.furniture.some(item => item.catalogId === 'wall_plaster')).toBe(false);
    expect(painted.grid).toEqual(grid);
  });

  it('draws every prop on whole pixels, with its own art instead of a plain box', () => {
    const count = (item: (typeof scene.furniture)[number]) => {
      const fillRect = vi.fn();
      const box = footprintToAABB(item.x, item.y, item.z, item, item.rotation);
      drawProceduralFurniture({ fillRect } as unknown as CanvasRenderingContext2D, item, box);
      expect(fillRect.mock.calls.flat().every(Number.isInteger), item.id).toBe(true);
      return fillRect.mock.calls.length;
    };
    for (const item of scene.furniture) {
      if (item.catalogId.startsWith('rug_')) continue;
      expect(count(item), item.id).not.toBe(count({ ...item, catalogId: 'unknown' }));
    }
  });
});
