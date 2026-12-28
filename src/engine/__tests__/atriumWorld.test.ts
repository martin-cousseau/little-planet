import { describe, expect, it } from 'vitest';
import {
  ATRIUM_HUB_ID,
  ATRIUM_PLATE,
  ATRIUM_PLATE_URL,
  ATRIUM_RAILS_URL,
  ATRIUM_SPAWNS,
  ATRIUM_STATIONS,
  createAtriumWorld,
} from '../atriumWorld';
import { findPath, getElevationAt } from '../pathfinding';

const tile = (grid: ReturnType<typeof createAtriumWorld>['grid'], x: number, y: number) =>
  grid.tiles[Math.floor(y)]?.[Math.floor(x)];

describe('createAtriumWorld (Sunlit Conservatory & Coffee Loft NB3 plate)', () => {
  it('wires the Nano Banana 3 sunlit plate, its foreground rails and the calibrated 44 × 36 walk grid', () => {
    const { scene, grid } = createAtriumWorld();
    expect(scene.hubId).toBe(ATRIUM_HUB_ID);
    expect(scene.renderMode).toBe('shell_hybrid');
    expect(scene.cleanPlateUrl).toBe(ATRIUM_PLATE_URL);
    expect(scene.topOverlayUrl).toBe(ATRIUM_RAILS_URL);
    expect(scene.plate).toEqual(ATRIUM_PLATE);
    expect(scene.plate?.width).toBe(2688);
    expect(scene.plate?.height).toBe(1512);
    expect(scene.furniture).toEqual([]);
    expect(grid.width).toBe(44);
    expect(grid.height).toBe(36);
  });

  it('projects the greybox station anchors onto their recorded screen positions', () => {
    const { scale, originX, originY } = ATRIUM_PLATE;
    for (const station of ATRIUM_STATIONS) {
      const u = originX + (station.x - station.y) * 32 / scale;
      const v = originY + ((station.x + station.y) * 16 - station.z * 32) / scale;
      expect(u / 2.1).toBeCloseTo(station.screen.u, 1);
      expect(v / 2.1).toBeCloseTo(station.screen.v, 1);
    }
  });

  it('spawns both partners on walkable open honey-oak floor tiles with a valid path between them', () => {
    const { grid } = createAtriumWorld();
    const [a, b] = ATRIUM_SPAWNS;
    expect(tile(grid, a.x, a.y)?.walkable).toBe(true);
    expect(tile(grid, b.x, b.y)?.walkable).toBe(true);
    const path = findPath(grid, { x: Math.floor(a.x), y: Math.floor(a.y) }, { x: Math.floor(b.x), y: Math.floor(b.y) });
    expect(path.length).toBeGreaterThan(0);
  });

  it('blocks the coffee bar counter and the central tree planter', () => {
    const { grid } = createAtriumWorld();
    // Coffee bar counter on the right wing
    expect(grid.tiles[8]?.[33]?.walkable).toBe(false);
    // Central tree planter
    expect(grid.tiles[12]?.[23]?.walkable).toBe(false);
  });

  it('climbs the mezzanine staircase to +2.0 m and reaches the lounge platform', () => {
    const { grid } = createAtriumWorld();
    const [a] = ATRIUM_SPAWNS;
    const start = { x: Math.floor(a.x), y: Math.floor(a.y) };
    const desk = ATRIUM_STATIONS.find(s => s.id === 'goals_desk')!;
    expect(findPath(grid, start, { x: Math.floor(desk.x), y: Math.floor(desk.y) }).length).toBeGreaterThan(0);
    expect(getElevationAt(grid, desk.x, desk.y)).toBeCloseTo(2 * 2.4494897427831783, 2);
    const nook = ATRIUM_STATIONS.find(s => s.id === 'living_nook')!;
    expect(findPath(grid, start, { x: Math.floor(nook.x), y: Math.floor(nook.y) }).length).toBeGreaterThan(0);
    expect(getElevationAt(grid, nook.x, nook.y)).toBeGreaterThan(0.6);
    expect(getElevationAt(grid, nook.x, nook.y)).toBeLessThan(0.85);
    // Halfway up the stairs the slope lifts the avatar.
    expect(getElevationAt(grid, 12.5, 19.5)).toBeGreaterThan(1.5);
    expect(getElevationAt(grid, 12.5, 19.5)).toBeLessThan(3.5);
  });

  it('allows overriding the plate URL for one-command hub plate swaps', () => {
    const { scene } = createAtriumWorld({ cleanPlateUrl: '/assets/hubs/custom.webp' });
    expect(scene.cleanPlateUrl).toBe('/assets/hubs/custom.webp');
  });
});
