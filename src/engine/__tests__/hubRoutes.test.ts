import { describe, expect, it } from 'vitest';
import level from '@/data/sunlitHubLevel.json';
import { createAtriumWorld } from '../atriumWorld';
import { UnifiedMovementController } from '../input/stickController';
import { ISO_VERTICAL_SPEED_MULTIPLIER, type WorldPoint } from '../isoMath';
import { findPath, getElevationAt, isWalkable, tileAt } from '../pathfinding';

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
function walk(controller: UnifiedMovementController, from: WorldPoint, maxRise = MAX_RISE_PER_FRAME): WorldPoint {
  const { position } = controller.step(from, FRAME_SECONDS, grid);
  const { x, y, z } = position;
  if (!isWalkable(grid, Math.floor(x), Math.floor(y), z)) throw new Error(`Walked into something at ${x}, ${y}, ${z}`);
  if (Math.abs(z - from.z) > maxRise) throw new Error(`Jumped from ${from.z} to ${z} at ${x}, ${y}`);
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

type Axis = 'x' | 'y';
type Flight = (typeof level.stairs)[number];

const MAX_STEP = grid.maxStep!;
/** Over the side of a flight goes one step on top of the slope. */
const MAX_SIDE_RISE = MAX_STEP + MAX_RISE_PER_FRAME;
const levelHeight = (id: string) => level.levels.find(l => l.id === id)!.elevationSteps;
const axisOf = ({ axis }: Flight) => axis as Axis;
const acrossOf = (flight: Flight): Axis => (flight.axis === 'x' ? 'y' : 'x');
/** A point from its coordinates along and across a flight. */
const pointAt = (flight: Flight, along: number, across: number, z = NaN): WorldPoint =>
  (flight.axis === 'x' ? { x: along, y: across, z } : { x: across, y: along, z });
/** On the flight itself, or on the floor of a column without a second one. */
const standOn = (flight: Flight, along: number, across: number) => {
  const { x, y } = pointAt(flight, along, across);
  return { x, y, z: getElevationAt(grid, x, y) };
};
const isOn = (flight: Flight, { x, y }: WorldPoint) =>
  flight.tiles.some(t => t.tileX === Math.floor(x) && t.tileY === Math.floor(y));

/** The tiles of a flight along its axis, and across it. */
function shapeOf(flight: Flight) {
  const cells = flight.tiles.map(t => (flight.axis === 'x'
    ? { ...t, along: t.tileX, across: t.tileY } : { ...t, along: t.tileY, across: t.tileX }));
  const rows = [...new Set(cells.map(c => c.along))].sort((a, b) => a - b);
  const lanes = [...new Set(cells.map(c => c.across))].sort((a, b) => a - b);
  return { cells, rows, lanes, start: rows[0]!, end: rows.at(-1)! + 1, first: lanes[0]!, last: lanes.at(-1)! };
}

/** The two mouths of a flight. `out` leads away from it. */
function mouthsOf(flight: Flight) {
  const { cells, start, end } = shapeOf(flight);
  const { zStart } = cells.find(c => c.along === start)!;
  const { zEnd } = cells.find(c => c.along === end - 1)!;
  return [{ edge: start, out: -1, z: zStart }, { edge: end, out: 1, z: zEnd }];
}

/** The sides of a flight that have a floor beside the lowest row. `up` leads along it to its head. */
function lowSidesOf(flight: Flight) {
  const { cells, start, end, first, last } = shapeOf(flight);
  const foot = mouthsOf(flight).reduce((a, b) => (a.z < b.z ? a : b));
  const { zStart, zEnd } = cells.find(c => c.along === (foot.out < 0 ? start : end - 1))!;
  /** How far up from the foot the flight is still low enough to step over its side. */
  const open = MAX_STEP / Math.abs(zEnd - zStart);
  return [{ edge: first, inward: 1 }, { edge: last + 1, inward: -1 }].flatMap(({ edge, inward }) => {
    const beside = (up: number, gap: number) => pointAt(flight, foot.edge - foot.out * up, edge - inward * gap, foot.z);
    const { x, y, z } = beside(0.5, 0.5);
    const floor = tileAt(grid, Math.floor(x), Math.floor(y), z);
    return floor?.walkable && floor.elevation === z ? [{ foot, open, up: -foot.out, inward, beside }] : [];
  });
}

/** Drags the stick so that the actor heads in a direction of the ground, until `done` or a standstill. */
function drag(
  from: WorldPoint, { x, y }: { x: number; y: number }, done: (position: WorldPoint) => boolean, maxRise?: number,
): WorldPoint {
  const controller = new UnifiedMovementController();
  const dx = (x - y) / 2;
  const dy = (x + y) / 2 / ISO_VERTICAL_SPEED_MULTIPLIER;
  const pull = 100 / Math.hypot(dx, dy);
  controller.onPointerDown({ pointerId: 1, clientX: 0, clientY: 0, timeMs: 0 });
  controller.onPointerMove({ pointerId: 1, clientX: dx * pull, clientY: dy * pull, timeMs: 16 });
  let position = from;
  for (let frame = 0; frame < 60 * 20 && !done(position); frame++) {
    const next = walk(controller, position, maxRise);
    if (distance(next, position) < 1e-6) break;
    position = next;
  }
  return position;
}

/** A direction from its parts along and across a flight. */
const heading = (flight: Flight, along: number, across: number) => pointAt(flight, along, across);

/** Follows a tapped route to its end. */
function tap(from: WorldPoint, to: WorldPoint, maxRise?: number) {
  const path = findPath(grid, from, to);
  const controller = new UnifiedMovementController();
  controller.setPath(path);
  const trail = [from];
  for (let frame = 0; frame < 60 * 60 && controller.hasPath; frame++) trail.push(walk(controller, trail.at(-1)!, maxRise));
  return { path, trail, end: trail.at(-1)! };
}

function press(from: WorldPoint, to: WorldPoint): WorldPoint {
  const controller = new UnifiedMovementController();
  let position = from;
  for (let frame = 0; frame < 60 * 20 && distance(position, to) > 0.1; frame++) {
    controller.releaseKeys();
    for (const key of keysTowards(position, to)) controller.onKeyDown(key);
    position = walk(controller, position);
  }
  return position;
}

describe.each(level.stairs.map(flight => [flight.id, flight] as const))('Free movement on %s', (_, flight) => {
  const { cells, rows, lanes, start, end, first, last } = shapeOf(flight);
  const across = acrossOf(flight);
  const along = axisOf(flight);

  it('can be crossed from side to side at any height, with the stick', () => {
    for (const row of rows) for (const offset of [0.1, 0.5, 0.9]) {
      const from = standOn(flight, row + offset, first + 0.5);
      const over = drag(from, heading(flight, 0, 1), p => p[across] >= last + 0.5 || !isOn(flight, p));
      expect(over[across], `row ${row + offset}`).toBeGreaterThanOrEqual(last + 0.5);
      const back = drag(over, heading(flight, 0, -1), p => p[across] <= first + 0.5 || !isOn(flight, p));
      expect(back[across], `row ${row + offset}`).toBeLessThanOrEqual(first + 0.5);
      // Something solid beside the flight may push a shoulder aside, but nobody climbs or falls.
      expect(Math.abs(back[along] - from[along])).toBeLessThanOrEqual(0.11);
    }
  });

  it('leads from every lane to every other lane, with a tap and with the keys', () => {
    for (const row of rows) for (const a of lanes) for (const b of lanes) {
      if (a === b) continue;
      const from = standOn(flight, row + 0.5, a + 0.5);
      const to = standOn(flight, row + 0.5, b + 0.5);
      const { path, trail, end: arrival } = tap(from, to);
      expect(path, `row ${row}, lane ${a} to ${b}`).toHaveLength(Math.abs(a - b));
      expect(trail.every(p => isOn(flight, p))).toBe(true);
      expect(distance(arrival, to)).toBeLessThan(0.05);
      expect(distance(press(from, to), to), `row ${row}, lane ${a} to ${b}`).toBeLessThanOrEqual(0.1);
    }
  });

  it('can be crossed diagonally', () => {
    for (const side of [1, -1]) for (const { out, edge } of mouthsOf(flight)) {
      const from = standOn(flight, edge + out * -0.1, side > 0 ? first + 0.5 : last + 0.5);
      const over = drag(from, heading(flight, -out, side), p => !isOn(flight, p) ||
        Math.abs(p[along] - edge) >= Math.min(end - start, last - first) - 0.4);
      const climbed = Math.abs(over[along] - from[along]);
      expect(climbed).toBeGreaterThan(0.5);
      expect(Math.abs(over[across] - from[across])).toBeCloseTo(climbed, 1);
    }
    for (const c of cells) {
      const next = cells.find(d => d.along === c.along + 1 && d.across === c.across + 1);
      if (!next) continue;
      const [a, b] = [c, next].map(t => standOn(flight, t.along + 0.5, t.across + 0.5)) as [WorldPoint, WorldPoint];
      expect(findPath(grid, a, b)).toHaveLength(1);
      expect(findPath(grid, b, a)).toHaveLength(1);
    }
  });

  it('meets the floor over the whole width of its foot and its head, both ways', () => {
    for (const { edge, out, z } of mouthsOf(flight)) {
      let open = 0;
      for (const lane of lanes) {
        const outside = pointAt(flight, edge + out * 0.5, lane + 0.5, z);
        if (!isWalkable(grid, Math.floor(outside.x), Math.floor(outside.y), z)) continue;
        open++;
        const inside = standOn(flight, edge - out * 0.5, lane + 0.5);
        expect(findPath(grid, outside, inside), `lane ${lane}`).toHaveLength(1);
        expect(findPath(grid, inside, outside), `lane ${lane}`).toHaveLength(1);
        for (const offset of [0.1, 0.5, 0.9]) {
          const on = drag(pointAt(flight, edge + out * 0.5, lane + offset, z), heading(flight, -out, 0),
            p => (p[along] - edge) * out <= -0.5);
          expect(isOn(flight, on), `onto ${lane + offset}`).toBe(true);
          const off = drag(on, heading(flight, out, 0), p => (p[along] - edge) * out >= 0.5);
          expect((off[along] - edge) * out, `off ${lane + offset}`).toBeGreaterThanOrEqual(0.5);
          expect(off.z).toBeCloseTo(z, 2);
        }
        for (const spot of Object.values(SPOTS)) {
          if (distance(spot, outside) < 0.1) continue;
          expect(findPath(grid, spot, outside).at(-1), `lane ${lane}`).toMatchObject({ x: outside.x, y: outside.y });
        }
      }
      expect(open).toBeGreaterThan(lanes.length / 2);
    }
  });

  it('is entered from the side near its low end, and closed further up', () => {
    const [foot, head] = mouthsOf(flight).sort((a, b) => a.z - b.z) as [ReturnType<typeof mouthsOf>[number], ReturnType<typeof mouthsOf>[number]];
    expect(foot.z).toBeCloseTo(levelHeight(flight.fromLevel), 3);
    expect(head.z).toBeCloseTo(levelHeight(flight.toLevel), 3);
    const sides = [{ lane: first, edge: first, side: -1 }, { lane: last, edge: last + 1, side: 1 }];
    for (const { lane, edge, side } of sides) for (const row of rows) for (const offset of [0.05, 0.3, 0.5, 0.7, 0.95]) {
      const beside = pointAt(flight, row + offset, edge + side * 0.5);
      const floor = tileAt(grid, Math.floor(beside.x), Math.floor(beside.y), foot.z);
      if (!floor?.walkable) continue;
      const label = `${row + offset}, side ${side}`;
      const from = { ...beside, z: floor.elevation };
      const onFlight = standOn(flight, row + offset, lane + 0.5);
      const step = (at: number) => Math.abs(standOn(flight, at, lane + 0.5).z - floor.elevation);
      const inward = drag(from, heading(flight, 0, -side), p => isOn(flight, p), MAX_SIDE_RISE);
      const outward = drag(onFlight, heading(flight, 0, side), p => !isOn(flight, p), MAX_SIDE_RISE);
      const body = [row + offset - 0.2, row + offset + 0.2].map(at => Math.min(end - 1e-6, Math.max(start, at)));
      if (body.every(at => step(at) <= MAX_STEP)) {
        expect(isOn(flight, inward), `onto ${label}`).toBe(true);
        expect(isOn(flight, outward), `off ${label}`).toBe(false);
      } else {
        expect(isOn(flight, inward), `onto ${label}`).toBe(false);
        expect(inward.z, `onto ${label}`).toBe(floor.elevation);
        expect(isOn(flight, outward), `off ${label}`).toBe(true);
      }
    }
  });
});

describe('The sides of the flights', () => {
  const mezzanine = level.stairs.find(({ toLevel }) => toLevel === 'mezzanine')!;
  const lowSides = level.stairs.flatMap(flight =>
    lowSidesOf(flight).map(side => ({ ...side, flight, id: flight.id, axis: flight.axis })));

  it('are open near the foot of a flight along either axis', () => {
    expect(new Set(lowSides.map(({ axis }) => axis))).toEqual(new Set(['x', 'y']));
  });

  it.each(lowSides)('lead onto $id for whoever heads up beside its foot, inward $inward', ({ flight, foot, open, up, inward, beside }) => {
    for (const [along, across] of [[1, 1], [2, 1], [1, 2]] as const) {
      for (const start of [-0.4, -0.1, 0.1, open - 0.05]) for (const gap of [0.15, 0.3, 0.5]) {
        const on = drag(beside(start, gap), heading(flight, along * up, across * inward),
          p => p.z > foot.z + MAX_STEP * 1.5, MAX_SIDE_RISE);
        const label = `${along}:${across} from ${start}, ${gap} beside it`;
        expect(isOn(flight, on), label).toBe(true);
        expect(on.z, label).toBeGreaterThan(foot.z + MAX_STEP * 1.5);
      }
    }
  });

  it.each(lowSides)('stay closed further up $id for whoever heads up beside it, inward $inward', ({ flight, foot, open, up, inward, beside }) => {
    const { start, end } = shapeOf(flight);
    for (let from = open + 0.05; from < end - start; from += 0.25) for (const gap of [0.2, 0.5, 0.9]) {
      const side = beside(from, gap);
      if (!isWalkable(grid, Math.floor(side.x), Math.floor(side.y), foot.z)) continue;
      const past = drag(side, heading(flight, up, inward), p => isOn(flight, p) || distance(p, side) > end - start);
      expect(isOn(flight, past), `${from} up, ${gap} beside it`).toBe(false);
      expect(past.z).toBe(foot.z);
    }
  });

  it('do not lead from the floor below the mezzanine onto the flight or the deck', () => {
    const { start, first, last } = shapeOf(mezzanine);
    for (let across = first - 0.5; across <= last + 1.5; across += 0.5) for (const side of [-1, 0, 1]) {
      const from = pointAt(mezzanine, start - 0.5, across, 0);
      if (!isWalkable(grid, Math.floor(from.x), Math.floor(from.y), from.z)) continue;
      const below = drag(from, heading(mezzanine, 1, side), p => distance(p, from) > 3);
      expect(isOn(mezzanine, below), `${across}, ${side}`).toBe(false);
      expect(below.z, `${across}, ${side}`).toBe(0);
    }
  });

  it('can be stepped over where the floor meets them, and only there', () => {
    const { first, last, end } = shapeOf(mezzanine);
    for (const [outside, inside] of [[first - 0.5, first + 0.5], [last + 1.5, last + 0.5]] as const) {
      const floor = { ...pointAt(mezzanine, end - 0.5, outside), z: 0 };
      const steps = standOn(mezzanine, end - 0.5, inside);
      for (const [from, to] of [[floor, steps], [steps, floor]] as const) {
        const { path, end: arrival } = tap(from, to);
        expect(path).toHaveLength(2);
        // The crossing lies on the shared edge, where the flight is as good as level with the floor.
        expect(path[0]!.x).toBe(Math.max(Math.floor(outside), Math.floor(inside)));
        expect(getElevationAt(grid, inside, path[0]!.y)).toBeLessThan(MAX_STEP);
        expect(distance(arrival, to)).toBeLessThan(0.05);
      }
      const high = { ...pointAt(mezzanine, end - 2.5, outside), z: 0 };
      expect(findPath(grid, high, standOn(mezzanine, end - 2.5, inside)).length).toBeGreaterThan(4);
    }
  });

  it('do not stop the drags from the bug report', () => {
    const stick = (from: WorldPoint, dx: number, dy: number, frames = 38) => {
      const controller = new UnifiedMovementController();
      controller.onPointerDown({ pointerId: 1, clientX: 180, clientY: 530, timeMs: 0 });
      controller.onPointerMove({ pointerId: 1, clientX: 180 + dx, clientY: 530 + dy, timeMs: 16 });
      let position = from;
      for (let frame = 0; frame < frames; frame++) position = walk(controller, position, MAX_SIDE_RISE);
      return position;
    };
    const up = { x: 12.5, y: 19.92, z: getElevationAt(grid, 12.5, 19.92) };
    expect(stick(up, 72, 100).x).toBeGreaterThan(14);
    expect(stick(up, -72, -100).x).toBeLessThan(11);
    // Along the landing, past the foot of the rail.
    expect(stick({ x: 15.6, y: 23.1, z: 0 }, -72, -100).x).toBeLessThan(13);
    // From beside the last tread straight onto it, and from the landing up the steps.
    expect(isOn(mezzanine, stick({ x: 15.55, y: 22.94, z: 0 }, -72, -100, 12))).toBe(true);
    const climbed = stick({ x: 15.6, y: 23.4, z: 0 }, 0, -100);
    expect(isOn(mezzanine, climbed)).toBe(true);
    expect(climbed.z).toBeGreaterThan(1);
  });

  it('are never cut through, from wherever one starts', () => {
    let seed = 7;
    const random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
    for (const flight of level.stairs) {
      const { start, end, first, last } = shapeOf(flight);
      const anywhere = () => {
        const p = standOn(flight, start - 2 + random() * (end - start + 4), first - 2 + random() * (last - first + 5));
        return isWalkable(grid, Math.floor(p.x), Math.floor(p.y)) ? p : undefined;
      };
      for (let i = 0; i < 300; i++) {
        const [from, to] = [anywhere(), anywhere()];
        // `walk` throws when anybody jumps up or down by more than a step, or ends up in something solid.
        if (from && to) tap(from, to, MAX_SIDE_RISE);
        const angle = random() * Math.PI * 2;
        if (from) drag(from, { x: Math.cos(angle), y: Math.sin(angle) }, p => distance(p, from) > 5, MAX_SIDE_RISE);
      }
    }
  });
});
