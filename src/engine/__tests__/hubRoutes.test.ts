import { describe, expect, it } from 'vitest';
import { createAtriumWorld } from '../atriumWorld';
import { UnifiedMovementController } from '../input/stickController';
import type { WorldPoint } from '../isoMath';
import { findPath, getElevationAt, isWalkable } from '../pathfinding';

const { grid } = createAtriumWorld();
const FRAME_SECONDS = 1 / 60;
/** The flight to the mezzanine rises 0.82 steps per tile, so a frame of it is far below this. */
const MAX_RISE_PER_FRAME = 0.15;

const SPOTS = {
  terrace: { x: 24.5, y: 35.5, z: -0.367 },
  ground: { x: 20.5, y: 26.5, z: 0 },
  lounge: { x: 12.5, y: 30.5, z: 0.686 },
  mezzanine: { x: 12.5, y: 13.5, z: 4.899 },
  'floor below the mezzanine': { x: 12.5, y: 13.5, z: 0 },
} satisfies Record<string, WorldPoint>;

type Spot = keyof typeof SPOTS;
const names = Object.keys(SPOTS) as Spot[];
const routes = names.flatMap(from => names.filter(to => to !== from).map(to => [from, to] as const));

const distance = (a: WorldPoint, b: WorldPoint) => Math.hypot(a.x - b.x, a.y - b.y);

/** Walks one frame and checks that it ends on the floor that it started on, or on the next step. */
function walk(controller: UnifiedMovementController, from: WorldPoint): WorldPoint {
  const { position } = controller.step(from, FRAME_SECONDS, grid);
  const { x, y, z } = position;
  if (!isWalkable(grid, Math.floor(x), Math.floor(y), z)) throw new Error(`Walked into something at ${x}, ${y}, ${z}`);
  if (Math.abs(z - from.z) > MAX_RISE_PER_FRAME) throw new Error(`Jumped from ${from.z} to ${z} at ${x}, ${y}`);
  if (Math.abs(z - getElevationAt(grid, x, y, z)) > 0.001) throw new Error(`Left the floor at ${x}, ${y}, ${z}`);
  return position;
}

/** The arrow keys that walk towards a point. They are screen directions, turned 45° from the grid. */
function keysTowards(from: WorldPoint, to: WorldPoint): string[] {
  const dx = Math.abs(to.x - from.x) < 0.06 ? 0 : Math.sign(to.x - from.x);
  const dy = Math.abs(to.y - from.y) < 0.06 ? 0 : Math.sign(to.y - from.y);
  return [
    ...(dx - dy > 0 ? ['ArrowRight'] : dx - dy < 0 ? ['ArrowLeft'] : []),
    ...(dx + dy > 0 ? ['ArrowDown'] : dx + dy < 0 ? ['ArrowUp'] : []),
  ];
}

describe('Walking between the levels, frame by frame', () => {
  it.each(routes)('a tapped route leads from the %s to the %s', (from, to) => {
    const controller = new UnifiedMovementController();
    let position: WorldPoint = SPOTS[from];
    controller.setPath(findPath(grid, position, SPOTS[to]));
    for (let frame = 0; frame < 60 * 60 && controller.hasPath; frame++) position = walk(controller, position);
    expect(distance(position, SPOTS[to])).toBeLessThan(0.05);
    expect(position.z).toBeCloseTo(SPOTS[to].z, 2);
  });

  it.each(routes)('the arrow keys lead from the %s to the %s', (from, to) => {
    const controller = new UnifiedMovementController();
    let position: WorldPoint = SPOTS[from];
    for (const point of findPath(grid, position, SPOTS[to])) {
      for (let frame = 0; frame < 120 && distance(position, point) > 0.1; frame++) {
        controller.releaseKeys();
        for (const key of keysTowards(position, point)) controller.onKeyDown(key);
        position = walk(controller, position);
      }
    }
    expect(distance(position, SPOTS[to])).toBeLessThan(0.15);
    expect(position.z).toBeCloseTo(SPOTS[to].z, 1);
  });
});
