import { describe, expect, it } from 'vitest';
import levelJson from '@/data/sunlitHubLevel.json';
import { ATRIUM_HUB_ID, ATRIUM_SPAWNS, createAtriumWorld } from '../atriumWorld';
import { findPath, getElevationAt } from '../pathfinding';
import { loadSunlitHub } from '../sunlitHubLevel';

const tile = (grid: ReturnType<typeof createAtriumWorld>['grid'], x: number, y: number) =>
  grid.tiles[Math.floor(y)]?.[Math.floor(x)];

describe('createAtriumWorld (Sunlit Conservatory & Coffee Loft)', () => {
  it('is the tile room of the level file, with its own collision, stations and pet anchors', () => {
    const hub = loadSunlitHub();
    const { scene, grid, stations, petAnchors } = createAtriumWorld();
    expect(scene).toMatchObject({ gridWidth: 44, gridHeight: 36, furniture: [], players: [], pets: [] });
    expect(scene.modularLayout).toBe(hub.layout);
    expect(grid).toBe(hub.grid);
    expect([grid.width, grid.height]).toEqual([44, 36]);
    expect(stations).toBe(hub.stations);
    expect(petAnchors).toBe(hub.petAnchors);
  });

  it('keeps the id under which placements and pins are stored', () => {
    expect(createAtriumWorld().scene.hubId).toBe(ATRIUM_HUB_ID);
    expect(levelJson.hubId).toBe(ATRIUM_HUB_ID);
  });

  it('starts everybody at the height of the floor', () => {
    const { grid } = createAtriumWorld();
    for (const { x, y, z } of ATRIUM_SPAWNS) expect(getElevationAt(grid, x, y)).toBeCloseTo(z, 6);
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
    const { grid, stations } = createAtriumWorld();
    const [a] = ATRIUM_SPAWNS;
    const start = { x: Math.floor(a.x), y: Math.floor(a.y) };
    const desk = stations.find(s => s.id === 'goals_desk')!;
    expect(findPath(grid, start, { x: Math.floor(desk.x), y: Math.floor(desk.y) }).length).toBeGreaterThan(0);
    expect(getElevationAt(grid, desk.x, desk.y)).toBeCloseTo(2 * 2.4494897427831783, 2);
    const nook = stations.find(s => s.id === 'living_nook')!;
    expect(findPath(grid, start, { x: Math.floor(nook.x), y: Math.floor(nook.y) }).length).toBeGreaterThan(0);
    expect(getElevationAt(grid, nook.x, nook.y)).toBeGreaterThan(0.6);
    expect(getElevationAt(grid, nook.x, nook.y)).toBeLessThan(0.85);
    // Halfway up the stairs the slope lifts the avatar.
    expect(getElevationAt(grid, 12.5, 19.5)).toBeGreaterThan(1.5);
    expect(getElevationAt(grid, 12.5, 19.5)).toBeLessThan(3.5);
  });
});
