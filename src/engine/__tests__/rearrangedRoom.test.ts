import { describe, expect, it } from 'vitest';
import { nearestStation } from '@/features/stations';
import type { Pet } from '@/lib/supabase/client';
import { ATRIUM_SPAWNS, createAtriumWorld, type AtriumWorld } from '../atriumWorld';
import { UnifiedMovementController } from '../input/stickController';
import type { WorldPoint } from '../isoMath';
import type { ObjectOverride } from '../layout/ops';
import { isReachable } from '../layout/reachability';
import { NO_EDITS, type LayoutEdits } from '../layout/resolve';
import { OfflinePartnerAi } from '../offlinePartnerAi';
import { findPath, isPathOpen } from '../pathfinding';
import { PetSimulationController } from '../petSimController';
import type { PetEntity, PetSpecies } from '../types';

/** Everybody who is in the room while somebody rearranges it. */

const world = createAtriumWorld();
const placed = (object_id: string, pos_x: number, pos_y: number, level_id = 'ground'): ObjectOverride =>
  ({ object_id, state: 'placed', revision: 1, pos_x, pos_y, level_id, host_key: null, rotation: 0 });
const room = (...objects: ObjectOverride[]) => createAtriumWorld({ objects, deletedObjectIds: [] });
const roomWithout = (...deletedObjectIds: string[]) => createAtriumWorld({ objects: [], deletedObjectIds });
const distance = (a: WorldPoint, b: WorldPoint) => Math.hypot(a.x - b.x, a.y - b.y);
/** On the spots where both players start. */
const onSpawns = room(placed('sofa', 18, 21));
const DT = 1 / 30;

describe('the default room', () => {
  it('has both players on open floor', () => {
    for (const spawn of ATRIUM_SPAWNS) {
      expect(isReachable(world.grid, spawn)).toBe(true);
      expect(isReachable(onSpawns.grid, spawn)).toBe(false);
    }
  });
});

describe('an offline partner', () => {
  const start = () => new OfflinePartnerAi({ position: { ...ATRIUM_SPAWNS[1] }, stations: world.stations, rng: () => 0.5 });

  it('steps out from under something new, on the same floor and without a jump', () => {
    const ai = start();
    ai.step(DT, world.grid);
    ai.setStations(onSpawns.stations);
    let before = ai.pose.position;
    for (let i = 0; i < 40; i++) {
      const { position, action } = ai.step(DT, onSpawns.grid);
      expect(distance(position, before)).toBeLessThan(0.3);
      if (i === 0) expect(action).toBe('walk');
      before = position;
    }
    expect(isReachable(onSpawns.grid, before)).toBe(true);
    expect(before.z).toBe(0);
    expect(distance(before, ATRIUM_SPAWNS[1])).toBeLessThan(4);
  });

  it('never walks through something that was put in its way', () => {
    const ai = start();
    for (let i = 0; i < 400 && ai.pose.mode !== 'wander'; i++) ai.step(DT, world.grid);
    expect(ai.pose.mode).toBe('wander');
    for (let i = 0; i < 1500; i++) {
      const { position } = ai.step(DT, onSpawns.grid);
      if (i > 30) expect(isReachable(onSpawns.grid, position)).toBe(true);
    }
  });
});

describe('a route that is already set', () => {
  const from = { x: 20.5, y: 20.5, z: 0 };
  const goal = { x: 20.5, y: 26.5, z: 0 };

  it('leads around something new', () => {
    const controller = new UnifiedMovementController();
    const path = findPath(world.grid, from, goal);
    controller.setPath(path);
    controller.reroute(from, world.grid);
    expect(isPathOpen(world.grid, from, path)).toBe(true);
    expect(isPathOpen(onSpawns.grid, from, path)).toBe(false);
    controller.reroute(from, onSpawns.grid);
    let position: WorldPoint = from;
    for (let i = 0; i < 200 && controller.hasPath; i++) {
      ({ position } = controller.step(position, DT, onSpawns.grid));
      expect(isReachable(onSpawns.grid, position)).toBe(true);
    }
    expect(position).toMatchObject({ x: goal.x, y: goal.y });
  });

  it('ends as close as one gets if something is on the goal itself', () => {
    const controller = new UnifiedMovementController();
    const target = { x: 20.5, y: 22.5, z: 0 };
    controller.setPath(findPath(world.grid, from, target));
    controller.reroute(from, onSpawns.grid);
    let position: WorldPoint = from;
    for (let i = 0; i < 200 && controller.hasPath; i++) ({ position } = controller.step(position, DT, onSpawns.grid));
    expect(isReachable(onSpawns.grid, position)).toBe(true);
    expect(distance(position, target)).toBeLessThan(3);
  });
});

describe('pets', () => {
  const pet = (species: PetSpecies, x: number, y: number): Pet => ({
    id: species, species, name: species, variant: 'classic', x, y, mood: 'happy', energy: 80,
    last_petted_at: new Date(0).toISOString(),
  } as Pet);

  function simulate(pets: Pet[], first: AtriumWorld = world) {
    const sim = new PetSimulationController({
      baseGrid: first.grid, anchors: first.petAnchors, onRemovePet: () => {}, onSyncVitals: () => {}, onClaimNeglect: () => {},
    });
    let now = 0;
    const step = (seconds = DT): PetEntity[] => {
      let entities: PetEntity[] = [];
      for (let t = 0; t < seconds - 1e-9; t += DT) {
        now += DT * 1000;
        entities = sim.step({
          dtSeconds: DT, nowMs: now, wallNowMs: now, players: [], placements: NONE, pets, call: null, reaperTrigger: null,
        });
      }
      return entities;
    };
    const enter = ({ grid, petAnchors }: AtriumWorld) => sim.setRoom({ baseGrid: grid, anchors: petAnchors });
    return { sim, step, enter };
  }
  const NONE = [] as const;
  const perchOf = ({ petAnchors }: AtriumWorld, id: string) => petAnchors.find((anchor) => anchor.id === id)!;

  it.each(['cat', 'dog', 'bunny', 'fox', 'shiba'] as const)('that walk step aside (%s)', (species) => {
    const { step, enter } = simulate([pet(species, 20.5, 22.5)]);
    let [before] = step();
    enter(onSpawns);
    for (let i = 0; i < 30; i++) {
      const [after] = step();
      expect(distance(after!.position, before!.position)).toBeLessThan(0.3);
      before = after;
    }
    expect(isReachable(onSpawns.grid, before!.position)).toBe(true);
  });

  it('fly after a perch that has moved', () => {
    const at = perchOf(world, 'perch_olive_rim');
    const { step, enter } = simulate([pet('owl', at.x, at.y)]);
    expect(step()[0]).toMatchObject({ isPerched: true });
    const moved = room(placed('atrium_planter', 21, 12));
    const to = perchOf(moved, 'perch_olive_rim');
    expect(distance(at, to)).toBeGreaterThan(1);
    enter(moved);
    const [flying] = step();
    expect(flying).toMatchObject({ isPerched: false, action: 'walk' });
    expect(distance(flying!.position, at)).toBeLessThan(0.5);
    const [landed] = step(3.4);
    expect(landed).toMatchObject({ isPerched: true, position: { x: to.x, y: to.y, z: to.z } });
  });

  it('fly to another perch if theirs is gone, and to the floor if there is none', () => {
    const at = perchOf(world, 'perch_mezz_bookshelf');
    const { step, enter } = simulate([pet('owl', at.x, at.y)]);
    expect(step()[0]).toMatchObject({ isPerched: true, position: { z: at.z } });
    const without = roomWithout('mezz_bookshelf_1');
    enter(without);
    const [landed] = step(3.4);
    expect(landed!.isPerched).toBe(true);
    const { position } = landed!;
    expect(without.petAnchors.some(({ kind, x, y }) => kind === 'perch' && x === position.x && y === position.y)).toBe(true);

    const bare = { ...without, petAnchors: without.petAnchors.filter(({ kind }) => kind === 'walkable') };
    enter(bare);
    const [down] = step(3.4);
    expect(down!.isPerched).toBe(false);
    expect(isReachable(bare.grid, down!.position)).toBe(true);
  });

  it('stay where they are if the change has nothing to do with them', () => {
    const at = perchOf(world, 'perch_olive_rim');
    const { step, enter } = simulate([pet('owl', at.x, at.y)]);
    const [before] = step();
    enter(roomWithout('bookshelf_right'));
    expect(step()[0]).toMatchObject({ isPerched: true, position: before!.position });
  });
});

describe('stations', () => {
  const near = (edits: LayoutEdits, at: WorldPoint) => nearestStation(createAtriumWorld(edits).stations, at);

  it('open their module where the object is now, and nothing once it is gone', () => {
    const planter = world.stations.find(({ id }) => id === 'botanical_pet_corner')!;
    expect(near(NO_EDITS, planter)).toBe('botanical_pet_corner');
    expect(near({ objects: [], deletedObjectIds: ['atrium_planter'] }, planter)).toBeNull();

    const desk = world.stations.find(({ id }) => id === 'goals_desk')!;
    const edits: LayoutEdits = { objects: [placed('study_desk', 20, 24)], deletedObjectIds: [] };
    expect(near(edits, desk)).toBeNull();
    const now = createAtriumWorld(edits).stations.find(({ id }) => id === 'goals_desk')!;
    expect(now.z).toBeCloseTo(0, 6);
    expect(near(edits, now)).toBe('goals_desk');
  });

  it('can always be reached, whatever was put in front of them', () => {
    const planter = world.stations.find(({ id }) => id === 'botanical_pet_corner')!;
    const blocked = room(placed('sofa', Math.floor(planter.x) - 2, Math.floor(planter.y)));
    expect(isReachable(blocked.grid, planter)).toBe(false);
    for (const station of blocked.stations) expect(isReachable(blocked.grid, station)).toBe(true);
    expect(distance(blocked.stations.find(({ id }) => id === planter.id)!, planter)).toBeLessThan(3);
  });
});
