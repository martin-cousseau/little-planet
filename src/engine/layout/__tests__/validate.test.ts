import { describe, expect, it } from 'vitest';
import { isWalkable } from '../../pathfinding';
import { arrangeLevel, loadSunlitHub, resolveWalkGrid } from '../../sunlitHubLevel';
import type { WalkTile } from '../../types';
import type { ObjectPosition } from '../ops';
import { cutsOff, isReachable, nearestReachable, stepOut, withBlocked, wouldCutOff } from '../reachability';
import { NO_EDITS, type LayoutEdits } from '../resolve';
import { checkObjectSpot, isStairLanding, type Obstacle } from '../validate';

const { grid } = loadSunlitHub();
const at = (pos_x: number, pos_y: number, rest: Partial<ObjectPosition> = {}): ObjectPosition =>
  ({ pos_x, pos_y, level_id: 'ground', rotation: 0, host_key: null, ...rest });
const check = (id: string, position: ObjectPosition, furniture?: Obstacle[], edits = NO_EDITS) =>
  checkObjectSpot(edits, id, position, { obstacles: furniture })?.problem ?? null;
const place = (object_id: string, position: ObjectPosition, edits = NO_EDITS): LayoutEdits =>
  ({ ...edits, objects: [...edits.objects, { object_id, state: 'placed', revision: 1, ...position }] });

describe('a new spot for an object', () => {
  it('may be anywhere on open floor of one height', () => {
    expect(check('sofa', at(20, 24))).toBeNull();
    expect(check('sofa', at(20, 24, { rotation: 1 }))).toBeNull();
    expect(check('sofa', at(7, 29, { level_id: 'lounge' }), [], {
      objects: [{ object_id: 'coffee_table', state: 'stored', revision: 1 }], deletedObjectIds: [],
    })).toBeNull();
  });

  it('may overlap where it is now, and may always be where it was at first', () => {
    const { props } = arrangeLevel(NO_EDITS);
    const sofa = props.find(({ id }) => id === 'sofa')!;
    expect(check('sofa', at(Math.round(sofa.tileX), 25, { level_id: 'lounge' }))).toBeNull();
    const moved = place('sofa', at(20, 24));
    expect(check('sofa', at(21, 24), [], moved)).toBeNull();
  });

  it.each<[string, string, ObjectPosition, string]>([
    ['off the map', 'sofa', at(60, 24), 'outside'],
    ['over the edge of the map', 'sofa', at(41, 30), 'outside'],
    ['on a floor that does not exist', 'sofa', at(20, 24, { level_id: 'attic' }), 'outside'],
    ['on the stairs', 'blue_planter', at(12, 19), 'stairs'],
    ['on two floors at once', 'armchair', at(8, 20), 'uneven'],
    ['on the wrong floor', 'sofa', at(20, 24, { level_id: 'lounge' }), 'uneven'],
    ['in the planter', 'sofa', at(19, 14), 'blocked'],
    ['in front of the stairs', 'blue_planter', at(11, 23), 'landing'],
    ['at the entrance', 'blue_planter', at(22, 33), 'landing'],
    ['turned in a way that has no picture', 'sofa', at(20, 24, { rotation: 2 }), 'unknown'],
  ])('is refused %s', (_name, id, position, problem) => {
    expect(check(id, position)).toBe(problem);
  });

  it('is refused for what holds the floors together, and for what is gone', () => {
    expect(check('main_staircase', at(20, 24))).toBe('unknown');
    expect(check('unheard_of', at(20, 24))).toBe('unknown');
    expect(check('sofa', at(20, 24), [], { objects: [], deletedObjectIds: ['sofa'] })).toBe('unknown');
  });

  it('is refused on top of furniture, but not for a rug, and not on another floor', () => {
    const table: Obstacle = { x: 21, y: 25, width: 2, depth: 2, floor: 0, solid: false };
    expect(check('sofa', at(20, 24), [table])).toBe('occupied');
    expect(check('sofa', at(20, 24), [{ ...table, floor: 4.899 }])).toBeNull();
    expect(check('lounge_rug', at(18, 23), [table])).toBeNull();
  });

  it('is refused if part of the room could not be reached any more', () => {
    // The garden path is one tile wide.
    expect(check('terrace_pot_right', at(43, 20, { level_id: 'terrace' }))).toBe('cutoff');

    // A fence of furniture around a square, with a gate that is two tiles wide.
    const fence = [19, 20, 21, 22, 23, 24, 25].flatMap((x) => [23, 24, 25, 26, 27, 28, 29].map((y) => ({ x, y })))
      .filter(({ x, y }) => (x === 19 || x === 25 || y === 23 || y === 29) && !(y === 23 && (x === 22 || x === 23)))
      .map(({ x, y }): Obstacle => ({ x, y, width: 1, depth: 1, floor: 0, solid: true }));
    expect(check('armchair', at(21, 25), fence)).toBeNull();
    expect(check('armchair', at(22, 22), fence)).toBe('cutoff');
    // It does no harm if people can walk through the fence.
    expect(check('armchair', at(22, 22), fence.map((one) => ({ ...one, solid: false })))).toBeNull();
  });

  it('is good exactly if the room that comes out of it can still be walked', () => {
    let good = 0;
    const without = resolveWalkGrid({ objects: [{ object_id: 'coffee_table', state: 'stored', revision: 1 }], deletedObjectIds: [] });
    for (let pos_y = 1; pos_y < 34; pos_y += 3) {
      for (let pos_x = 17; pos_x < 42; pos_x += 3) {
        const position = at(pos_x, pos_y);
        if (check('coffee_table', position) !== null) continue;
        good++;
        const room = resolveWalkGrid(place('coffee_table', position));
        expect(cutsOff(without, room)).toBe(false);
        expect(isWalkable(room, pos_x, pos_y, 0)).toBe(false);
      }
    }
    expect(good).toBeGreaterThan(20);
  });
});

describe('reaching the floor', () => {
  /** `#` is a wall. */
  const plan = (...rows: string[]) => ({
    width: rows[0]!.length, height: rows.length,
    tiles: rows.map((row, y) => [...row].map((char, x): WalkTile => ({ x, y, elevation: 0, walkable: char !== '#' }))),
  });

  it('may lose a corner of a few tiles, but no more', () => {
    const room = plan('.......', '.......', '.......');
    expect(cutsOff(room, plan('..#....', '.##....', '#......'))).toBe(false);
    expect(cutsOff(room, plan('..#....', '..#....', '..#....'))).toBe(true);
    expect(wouldCutOff(room, [{ x: 3, y: 0 }, { x: 3, y: 1 }])).toBe(false);
    expect(wouldCutOff(room, [0, 1, 2].map((y) => ({ x: 3, y })))).toBe(true);
  });

  it('does not lead around a corner between two walls', () => {
    const room = plan('..#...', '..#...', '##....', '......');
    expect(isReachable(room, { x: 0.5, y: 0.5, z: 0 })).toBe(false);
    expect(isReachable(room, { x: 4.5, y: 0.5, z: 0 })).toBe(true);
  });

  it('finds the closest place on the same floor first', () => {
    const { props } = arrangeLevel(NO_EDITS);
    const desk = props.find(({ id }) => id === 'study_desk')!;
    const out = nearestReachable(grid, { x: desk.tileX + 2, y: desk.tileY + 1, z: 4.899 })!;
    expect(out.z).toBeCloseTo(4.899, 6);
    expect(isReachable(grid, out)).toBe(true);
    expect(nearestReachable(grid, { x: 20.2, y: 22.7, z: 0 })).toEqual({ x: 20.2, y: 22.7, z: 0 });
    expect(nearestReachable(plan('##', '##'), { x: 1, y: 1, z: 0 })).toBeNull();
  });

  it('leads out from under something in small steps, and then lets go', () => {
    const covered = withBlocked(grid, [18, 19, 20, 21, 22].flatMap((x) => [22, 23, 24].map((y) => ({ x, y }))));
    let position = { x: 20.5, y: 23.5, z: 0 };
    expect(stepOut(grid, position, 1 / 60)).toBeNull();
    let frames = 0;
    for (let step = stepOut(covered, position, 1 / 60); step; step = stepOut(covered, position, 1 / 60)) {
      expect(Math.hypot(step.position.x - position.x, step.position.y - position.y)).toBeLessThan(0.1);
      position = step.position;
      expect(++frames).toBeLessThan(60);
    }
    expect(isReachable(covered, position)).toBe(true);
    expect(frames).toBeGreaterThan(5);
  });

  it('keeps the foot and the head of every flight of stairs clear', () => {
    const landings = grid.tiles.flat().filter((tile) => tile.walkable && !tile.stairSlope && isStairLanding(grid, tile));
    expect(landings.length).toBeGreaterThan(8);
    expect(new Set(landings.map(({ elevation }) => Math.round(elevation * 10)))).toEqual(new Set([-4, 0, 7, 49]));
  });
});
