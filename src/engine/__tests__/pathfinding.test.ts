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

describe('flights of stairs', () => {
  /** Two or more lanes that rise by 2 over two tiles, in the middle of a room. */
  function room({ axis = 'y' as 'x' | 'y', down = false, lanes = 2, lone = false, furniture = [] as FurniturePlacement[] } = {}) {
    const heights = [0, 1, 2];
    if (down) heights.reverse();
    const slopes = Array.from({ length: lanes * 2 }, (_, i) => {
      const [across, along] = [2 + Math.floor(i / 2), 2 + i % 2];
      return {
        axis, flight: lone ? undefined : 'main', tileX: axis === 'x' ? along : across, tileY: axis === 'x' ? across : along,
        zStart: heights[along - 2]!, zEnd: heights[along - 1]!,
      };
    });
    const size = 8;
    const floor = Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => {
      const [along, across] = axis === 'x' ? [x, y] : [y, x];
      const isHead = down ? along < 2 : along > 3;
      return isHead && across >= 2 && across < 2 + lanes ? 2 : 0;
    }));
    const grid = { ...buildWalkGrid(size, size, floor, furniture, slopes), maxStep: 0.3 };
    /** Takes the row as seen from the low end: 0 is the lowest tile of the flight. */
    const at = (row: number, across: number) => {
      const along = down ? 4 - row : 2 + row;
      const [x, y] = axis === 'x' ? [along, across] : [across, along];
      return { x, y, z: getElevationAt(grid, x, y) };
    };
    return { grid, at };
  }
  const push = (grid: ReturnType<typeof room>['grid'], from: ReturnType<typeof center>, to: ReturnType<typeof center>, radius?: number) => {
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    return slideMove(from, (to.x - from.x) / length, (to.y - from.y) / length, length, grid, radius).position;
  };
  const layouts = (['x', 'y'] as const).flatMap(axis => [false, true].flatMap(down => [2, 3].map(lanes => ({ axis, down, lanes }))));

  it.each(layouts)('joins the lanes and opens the low sides: $axis, down $down, $lanes lanes', (layout) => {
    const { grid, at } = room(layout);
    const { lanes } = layout;
    for (const row of [0.1, 0.5, 1, 1.5, 1.9]) {
      const end = push(grid, at(row, 2.5), at(row, 1.5 + lanes));
      expect(end.x).toBeCloseTo(at(row, 1.5 + lanes).x, 5);
      expect(end.y).toBeCloseTo(at(row, 1.5 + lanes).y, 5);
      expect(end.z).toBeCloseTo(row, 5);
    }
    for (const [outside, inside] of [[1.5, 2.5], [2.5 + lanes, 1.5 + lanes]] as const) {
      // The body reaches 0.2 further up, where the flight may be 0.3 above the floor.
      expect(push(grid, at(0.09, outside), at(0.09, inside)).z).toBeCloseTo(0.09, 5);
      expect(push(grid, at(0.09, inside), at(0.09, outside)).z).toBe(0);
      expect(push(grid, at(0.11, outside), at(0.11, inside)).z).toBe(0);
      expect(push(grid, at(1.5, outside), at(1.5, inside)).z).toBe(0);
      expect(push(grid, at(1.5, inside), at(1.5, outside)).z).toBeCloseTo(1.5, 5);
      // A tapped route goes through the side at the bottom.
      const path = findPath(grid, at(0.5, outside), at(0.5, inside));
      expect(path).toHaveLength(2);
      expect(path[0]!.x).toBeCloseTo(at(0.05, Math.max(Math.floor(outside), Math.floor(inside))).x, 5);
      expect(path[0]!.y).toBeCloseTo(at(0.05, Math.max(Math.floor(outside), Math.floor(inside))).y, 5);
    }
  });

  it('starts from the middle of the tile where the straight way would cut through a high side', () => {
    const { grid, at } = room();
    // Diagonally around the foot. From up there, the line would cross the side 0.6 above the floor.
    const from = at(0.95, 1.9);
    const path = findPath(grid, from, at(-0.5, 2.5));
    const middle = at(0.5, 1.5);
    expect(path).toEqual([center(1, 2), center(2, 1)]);
    expect(path[0]).toMatchObject({ x: middle.x, y: middle.y });
    expect(findPath(grid, at(0.5, 1.5), at(-0.5, 2.5))).toEqual([center(2, 1)]);
  });

  it('keeps routes out of a low side when furniture leaves no room for the body', () => {
    const chair = { ...prop, x: 2, y: 1, width: 1, depth: 1, rotation: 0 as const };
    const { grid, at } = room({ furniture: [chair] });
    const path = findPath(grid, at(0.5, 1.5), at(0.5, 2.5));
    expect(path.length).toBeGreaterThan(2);
    expect(path.every(({ x, y }) => x % 1 === 0.5 && y % 1 === 0.5)).toBe(true);
  });

  it('slides around the corner at either end when only a shoulder is in the way', () => {
    const { grid, at } = room({ furniture: [{ ...prop, x: 1, y: 4, width: 1, depth: 1, rotation: 0 }] });
    const up = push(grid, at(1.5, 2.1), at(2.5, 2.1));
    expect(up.z).toBe(2);
    expect(up.x).toBeCloseTo(2.2, 5);
    const down = push(grid, up, at(1.5, up.x));
    expect(down.z).toBeLessThan(2);
    // Further out, the middle of the body is behind the obstacle as well.
    expect(push(grid, at(1.5, 1.9), at(2.5, 1.9))).toMatchObject({ y: expect.closeTo(3.8, 5), z: 0 });
  });

  it.each(layouts)('is stepped onto by whoever heads up beside its foot: $axis, down $down, $lanes lanes', (layout) => {
    const { grid, at } = room(layout);
    const { lanes } = layout;
    const sides = [{ edge: 2, inward: 1 }, { edge: 2 + lanes, inward: -1 }];
    /** Walks up by `up` and towards the flight by `over`, from `gap` tiles beside it. */
    const climb = (side: typeof sides[number], row: number, gap: number, up: number, over: number) => {
      const across = side.edge - side.inward * gap;
      return push(grid, at(row, across), at(row + up, across + side.inward * over));
    };
    for (const side of sides) {
      // The body has to fit through below 0.1, and its middle is past the open part from 0.3 on.
      for (const row of [-0.4, -0.1, 0.05, 0.25]) for (const gap of [0.15, 0.4, 0.9]) {
        expect(climb(side, row, gap, 1.5, 1.5).z, `row ${row}, gap ${gap}`).toBeGreaterThan(0.3);
      }
      for (const gap of [0.15, 0.4, 0.9]) expect(climb(side, 0.35, gap, 1.5, 1.5).z).toBe(0);
      // Heading for a place much further up is walking past.
      expect(climb(side, -0.1, 0.9, 1.6, 0.4).z).toBe(0);
      // Nobody who climbs is led off again.
      expect(climb(side, 0.05, -0.4, 1, -1).z).toBeCloseTo(1.05, 5);
    }
  });

  it('is not entered past furniture that stands in front of its foot', () => {
    const from = [-0.1, 1.5] as const;
    const to = [1.4, 3] as const;
    const free = room();
    expect(push(free.grid, free.at(...from), free.at(...to)).z).toBeGreaterThan(0.3);
    const { grid, at } = room({ furniture: [{ ...prop, x: 2, y: 1, width: 1, depth: 1, rotation: 0 }] });
    expect(push(grid, at(...from), at(...to))).toMatchObject({ x: expect.closeTo(1.8, 5), z: 0 });
  });

  it('leaves the sides of a lone ramp closed', () => {
    const { grid, at } = room({ lone: true });
    expect(push(grid, at(0.05, 1.5), at(0.05, 2.5)).z).toBe(0);
    expect(push(grid, at(-0.1, 1.5), at(0.9, 2.5)).z).toBe(0);
    expect(push(grid, at(0.5, 2.5), at(0.5, 3.5)).x).toBeCloseTo(2.8, 5);
    expect(findPath(grid, at(0.5, 2.5), at(0.5, 3.5)).length).toBeGreaterThan(1);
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
