import { describe, expect, it } from 'vitest';
import {
  BLINK_INTERVAL_SEC, BREATH_CYCLE_SEC, PLAYER_WALK_SPEED_PX_PER_SEC, PLAYER_WALK_SPEED_TILES_PER_SEC, WALK_ANIM_FPS,
  buildWalkGrid, canMoveBetween, findPath, getElevationAt, isWalkable, sampleLivingMotion,
  slideMove, stepPathFollower,
} from '../pathfinding';
import { tileToWorldCenter as center } from '../isoMath';
import type { FurniturePlacement } from '../types';

const prop: FurniturePlacement = {
  id: 'prop', catalogId: 'desk', x: 1, y: 0, z: 0, rotation: 90,
  width: 2, depth: 1, height: 1, stackableSurfaceZ: 1,
};
const start = { x: 0, y: 0 };
const ramp = buildWalkGrid(3, 2, [[0, 0, 2]], [], [
  { axis: 'x', tileX: 1, tileY: 0, zStart: 0, zEnd: 2 },
]);

describe('walk grid and A*', () => {
  it('takes the shortest open diagonal route to tile centers', () => {
    const grid = buildWalkGrid(4, 4, []);
    expect(findPath(grid, start, { x: 3, y: 3 })).toEqual([center(1, 1), center(2, 2), center(3, 3)]);
    expect(findPath(grid, start, { x: 3, y: 3 }, { maxIterations: 1 })).toEqual([]);
  });

  it('routes around rotated solids without crossing corners and retains placement heights', () => {
    const grid = buildWalkGrid(3, 3, [], [prop, { ...prop, walkable: true }]);
    expect(grid.tiles[1]?.[1]?.surfaceZ).toBe(1);
    expect(isWalkable(grid, 1, 1)).toBe(false);
    expect(isWalkable(grid, -1, 0)).toBe(false);
    expect(canMoveBetween(grid, 0, 1, 1, 2)).toBe(false);
    expect(findPath(grid, start, { x: 2, y: 0 })).toEqual([
      center(0, 1), center(0, 2), center(1, 2), center(2, 2), center(2, 1), center(2, 0),
    ]);
  });

  it('only uses nearest fallback on request for blocked and disconnected goals', () => {
    const grid = buildWalkGrid(5, 2, [], [{ ...prop, x: 2 }]);
    for (const x of [2, 4]) {
      expect(findPath(grid, start, { x, y: 0 })).toEqual([]);
      expect(findPath(grid, start, { x, y: 0 }, { allowNearestReachable: true })).toEqual([center(1, 0)]);
    }
  });

  it('connects stair ends bidirectionally and rejects side entries or cliffs', () => {
    expect(getElevationAt(ramp, 1.25, 0.5)).toBe(0.5);
    expect(getElevationAt(ramp, 1.75, 0.5)).toBe(1.5);
    expect(canMoveBetween(ramp, 1, 1, 1, 0)).toBe(false);
    expect(canMoveBetween(ramp, 2, 1, 2, 0)).toBe(false);
    expect(findPath(ramp, start, { x: 2, y: 0 })).toEqual([center(1, 0, 1), center(2, 0, 2)]);
    expect(findPath(ramp, { x: 2, y: 0 }, start)).toEqual([center(1, 0, 1), center(0, 0)]);
    const down = buildWalkGrid(1, 3, [[2], [0], [0]], [], [
      { axis: 'y', tileX: 0, tileY: 1, zStart: 2, zEnd: 0 },
    ]);
    expect(getElevationAt(down, 0, 1.25)).toBe(1.5);
    expect(findPath(down, start, { x: 0, y: 2 })).toHaveLength(2);
  });
});

describe('kinematics', () => {
  it('spends brisk walk speed across multiple waypoints and stops precisely', () => {
    const grid = buildWalkGrid(10, 1, []);
    const path = findPath(grid, start, { x: 9, y: 0 });
    const first = stepPathFollower(center(0, 0), path, 1, grid);
    expect((first.position.x - 0.5) * 32).toBeCloseTo(PLAYER_WALK_SPEED_PX_PER_SEC, 5);
    expect(first).toMatchObject({ facing: 'SE', velocity: { vx: PLAYER_WALK_SPEED_TILES_PER_SEC, vy: 0 }, arrived: false });
    expect(stepPathFollower(first.position, first.remainingPath, 2, grid))
      .toMatchObject({ position: center(9, 0), velocity: { vx: 0, vy: 0 }, arrived: true });
    expect(path).toHaveLength(9);
  });

  it('samples continuous stair elevation for manual and path movement', () => {
    const dt = 0.75 / PLAYER_WALK_SPEED_TILES_PER_SEC;
    const result = slideMove(center(0, 0), PLAYER_WALK_SPEED_TILES_PER_SEC, 0, dt, ramp);
    expect(result.position.x).toBeCloseTo(1.25, 5);
    expect(result.position.y).toBeCloseTo(0.5, 5);
    expect(result.position.z).toBeCloseTo(0.5, 5);
    const followed = stepPathFollower(center(0, 0), [center(1, 0, 1)], dt, ramp).position;
    expect(followed.x).toBeCloseTo(result.position.x, 5);
    expect(followed.y).toBeCloseTo(result.position.y, 5);
    expect(followed.z).toBeCloseTo(result.position.z, 5);
  });

  it('slides along furniture without tunneling, even on a long frame', () => {
    const grid = buildWalkGrid(4, 3, [], [prop]);
    const move = slideMove(center(0, 0), 4, 1, 1, grid);
    expect(move.blockedX).toBe(true);
    expect(move.blockedY).toBe(false);
    expect(move.position.x).toBeCloseTo(0.8);
    expect(move.position.y).toBeCloseTo(1.5);
  });

  it('offsets breath and blink cycles and animates only walking feet', () => {
    expect(sampleLivingMotion(0, BREATH_CYCLE_SEC / 4, false).breathOffsetPx).toBe(1);
    expect(sampleLivingMotion(0, 0, false).isBlinking).toBe(false);
    expect(sampleLivingMotion(BLINK_INTERVAL_SEC - 0.05, 0, false).isBlinking).toBe(true);
    expect(sampleLivingMotion(1.1 / WALK_ANIM_FPS, 0, true).walkFrameIndex).toBe(1);
    expect(sampleLivingMotion(1.1 / WALK_ANIM_FPS, 0, false).walkFrameIndex).toBe(0);
  });
});
