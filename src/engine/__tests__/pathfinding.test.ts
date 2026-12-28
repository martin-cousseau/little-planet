import { describe, expect, it } from 'vitest';
import {
  BLINK_INTERVAL_SEC, BREATH_CYCLE_SEC, MAX_STRIDE_STEP_TILES, PLAYER_WALK_SPEED_PX_PER_SEC,
  PLAYER_WALK_SPEED_TILES_PER_SEC, STRIDE_LIFT_PX, WALK_ANIM_FPS, WALK_CYCLE_FRAMES, WALK_STRIDE_TILES_PER_FRAME,
  advanceWalkCycle, buildWalkGrid, canMoveBetween, findPath, getElevationAt, isWalkable, sampleLivingMotion,
  slideMove, stepPathFollower,
} from '../pathfinding';
import { tileToWorldCenter as center } from '../isoMath';
import { OFFLINE_PARTNER_SPEED_TILES_PER_SEC } from '../offlinePartnerAi';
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

describe('walk cycle', () => {
  const DT = 1 / 60;

  /** Walks diagonally over the ground and returns every change of the walk frame. */
  function walk(tilesPerSec: number, seconds: number) {
    const heading = Math.SQRT1_2 * tilesPerSec;
    let cycle = advanceWalkCycle(undefined, start, true, 0);
    const changes: { frame: number; tiles: number }[] = [];
    let frame = 0;
    let highestLift = 0;
    for (let i = 1; i <= Math.round(seconds / DT); i++) {
      const at = i * DT * heading;
      cycle = advanceWalkCycle(cycle, { x: at, y: at }, true, DT);
      const motion = sampleLivingMotion(i * DT, 1.7, true, cycle);
      highestLift = Math.max(highestLift, motion.strideLiftPx);
      if (motion.walkFrameIndex !== frame) {
        frame = motion.walkFrameIndex;
        changes.push({ frame, tiles: i * DT * tilesPerSec });
      }
    }
    return { cycle, changes, highestLift };
  }

  it('covers 2.4 to 2.6 tiles of ground with a full cycle, at any speed', () => {
    expect(WALK_STRIDE_TILES_PER_FRAME * WALK_CYCLE_FRAMES).toBeGreaterThanOrEqual(2.4);
    expect(WALK_STRIDE_TILES_PER_FRAME * WALK_CYCLE_FRAMES).toBeLessThanOrEqual(2.6);
    for (const speed of [PLAYER_WALK_SPEED_TILES_PER_SEC, OFFLINE_PARTNER_SPEED_TILES_PER_SEC]) {
      const { changes, highestLift } = walk(speed, 3);
      expect(changes.slice(0, 5).map(({ frame }) => frame)).toEqual([1, 2, 3, 0, 1]);
      // Accurate to the ground covered between two rendered frames.
      expect(Math.abs(changes[3]!.tiles - 2.6)).toBeLessThanOrEqual(speed * DT);
      expect(highestLift).toBeCloseTo(STRIDE_LIFT_PX, 1);
    }
  });

  it('steps slower for a slower partner, in proportion to the speed', () => {
    const player = walk(PLAYER_WALK_SPEED_TILES_PER_SEC, 10).changes.length;
    const partner = walk(OFFLINE_PARTNER_SPEED_TILES_PER_SEC, 10).changes.length;
    expect(player / 10).toBeCloseTo(PLAYER_WALK_SPEED_TILES_PER_SEC / WALK_STRIDE_TILES_PER_FRAME, 0);
    expect(partner / player).toBeCloseTo(OFFLINE_PARTNER_SPEED_TILES_PER_SEC / PLAYER_WALK_SPEED_TILES_PER_SEC, 1);
    expect(player / 10).toBeLessThan(12.5);
  });

  it('holds the pose of a walker who gains no ground, and ignores teleports', () => {
    const { cycle } = walk(PLAYER_WALK_SPEED_TILES_PER_SEC, 0.15);
    expect(advanceWalkCycle(cycle, cycle, true, 1)).toEqual(cycle);
    const far = { x: cycle.x + MAX_STRIDE_STEP_TILES, y: cycle.y + 1 };
    expect(advanceWalkCycle(cycle, far, true, DT)).toEqual({ ...cycle, ...far });
  });

  it('stands still on frame 0 at once, while the body sinks back without a jump', () => {
    let { cycle } = walk(PLAYER_WALK_SPEED_TILES_PER_SEC, 0.2);
    expect(sampleLivingMotion(0, 0, true, cycle).walkFrameIndex).not.toBe(0);
    let lift = cycle.strideLiftPx;
    expect(lift).toBeGreaterThan(1.5);
    let frames = 0;
    while (lift > 0) {
      cycle = advanceWalkCycle(cycle, cycle, false, DT);
      const motion = sampleLivingMotion(0, 0, false, cycle);
      expect(motion.walkFrameIndex).toBe(0);
      expect(motion.strideLiftPx).toBeLessThan(lift);
      expect(lift - motion.strideLiftPx).toBeLessThan(STRIDE_LIFT_PX / 3);
      lift = motion.strideLiftPx;
      frames++;
    }
    expect(frames * DT).toBeLessThan(0.3);
    // The next walk starts from the first frame again.
    expect(cycle.distanceTiles).toBe(0);
  });

  it('falls back to a calm clock when no distance is known', () => {
    expect(WALK_ANIM_FPS).toBeGreaterThanOrEqual(6);
    expect(WALK_ANIM_FPS).toBeLessThanOrEqual(6.5);
    const frames = [0.5, 1.5, 2.5, 3.5, 4.5].map(n => sampleLivingMotion(n / WALK_ANIM_FPS, 0, true).walkFrameIndex);
    expect(frames).toEqual([0, 1, 2, 3, 0]);
    expect(sampleLivingMotion(2 / WALK_ANIM_FPS, 0, true).strideLiftPx).toBeCloseTo(STRIDE_LIFT_PX);
    expect(sampleLivingMotion(2 / WALK_ANIM_FPS, 0, false).strideLiftPx).toBe(0);
  });
});
