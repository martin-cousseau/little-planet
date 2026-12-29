import { describe, expect, it } from 'vitest';
import { ATRIUM_SPAWNS, createAtriumWorld } from '../atriumWorld';
import { nearestReachable } from '../layout/reachability';
import { findPath, getElevationAt, isWalkable, type WalkGrid } from '../pathfinding';
import {
  applyPetCall,
  applyPetPat,
  createPetAiState,
  DYING_SETTLE_SECONDS,
  freezePetForDeath,
  LOVED_SECONDS,
  random,
  stepPetAi,
  type PetAiState,
  type PetPlayerRef,
} from '../petAi';
import type { PetSpecies } from '../types';

const { grid, petAnchors } = createAtriumWorld();
const HOME = { x: 23.5, y: 17.5 };
const GROUND_SPECIES: PetSpecies[] = ['cat', 'dog', 'shiba', 'bunny', 'fox'];
const ALL_SPECIES: PetSpecies[] = ['cat', 'dog', 'shiba', 'owl', 'bunny', 'fox'];

function simulate(
  initial: PetAiState,
  seconds: number,
  visit: (now: PetAiState, before: PetAiState) => void,
  options: { grid?: WalkGrid; players?: readonly PetPlayerRef[]; hz?: number } = {},
): PetAiState {
  const stepGrid = options.grid ?? grid;
  const players = options.players ?? [];
  const hz = options.hz ?? 20;
  const dt = 1 / hz;
  let cur = initial;
  const steps = Math.round(seconds * hz);
  for (let i = 0; i < steps; i++) {
    const next = stepPetAi(cur, dt, { grid: stepGrid, players, anchors: petAnchors });
    visit(next, cur);
    cur = next;
  }
  return cur;
}

describe('pet anchors of the hub', () => {
  it('verifies every walkable anchor is walkable and reachable from ATRIUM_SPAWNS[0]', () => {
    const walkableAnchors = petAnchors.filter((a) => a.kind === 'walkable');
    const perches = petAnchors.filter((a) => a.kind === 'perch');
    expect(walkableAnchors).toHaveLength(26);
    expect(perches).toHaveLength(10);

    const origin = ATRIUM_SPAWNS[0];
    for (const anchor of walkableAnchors) {
      const tx = Math.floor(anchor.x);
      const ty = Math.floor(anchor.y);
      expect(isWalkable(grid, tx, ty, anchor.z), `anchor ${anchor.id} (${tx},${ty}) should be walkable`).toBe(true);
      const sameTile = Math.floor(origin.x) === tx && Math.floor(origin.y) === ty;
      if (!sameTile) {
        const path = findPath(grid, origin, anchor);
        expect(path.length, `anchor ${anchor.id} should be reachable from ATRIUM_SPAWNS[0]`).toBeGreaterThan(0);
      }
    }

    for (const perch of perches) {
      expect(perch.z).toBeGreaterThan(1.8);
      expect(perch.x).toBeGreaterThanOrEqual(0);
      expect(perch.x).toBeLessThan(grid.width);
      expect(perch.y).toBeGreaterThanOrEqual(0);
      expect(perch.y).toBeLessThan(grid.height);
    }
  });
});

describe('species-specific deterministic pet AI', () => {
  it('replays identical trajectories for the same pet id and diverges for different ids', () => {
    const runPos = (id: string) =>
      simulate(
        createPetAiState({ id, species: 'cat', ...HOME, mood: 'happy', energy: 80 }, grid, petAnchors),
        60,
        () => {},
      ).position;

    expect(runPos('pet-alpha')).toEqual(runPos('pet-alpha'));
    expect(runPos('pet-alpha')).not.toEqual(runPos('pet-beta'));
    expect(random(42)).toEqual(random(42));
  });

  it.each(GROUND_SPECIES)(
    'keeps ground species %s on walkable tiles with exact elevation & valid energy for 10 minutes',
    (species) => {
      const start = createPetAiState({ id: `sim-${species}`, species, ...HOME, mood: 'happy', energy: 80 }, grid, petAnchors);
      let movedSteps = 0;

      simulate(start, 600, (now, before) => {
        expect(isWalkable(grid, Math.floor(now.position.x), Math.floor(now.position.y), now.groundZ)).toBe(true);
        expect(now.groundZ).toBeCloseTo(getElevationAt(grid, now.position.x, now.position.y, now.groundZ), 5);
        expect(now.position.z).toBeCloseTo(now.groundZ + now.arcOffsetZ, 5);
        expect(now.arcOffsetZ).toBeGreaterThanOrEqual(0);
        expect(now.energy).toBeGreaterThanOrEqual(0);
        expect(now.energy).toBeLessThanOrEqual(100);
        if (Math.hypot(now.position.x - before.position.x, now.position.y - before.position.y) > 0.001) {
          movedSteps++;
        }
      });

      expect(movedSteps).toBeGreaterThan(500);
    },
  );

  it('cat visits sunspots, naps with sleep action (Zzz), and grooms', () => {
    const start = createPetAiState({ id: 'sun-cat', species: 'cat', ...HOME, mood: 'happy', energy: 55 }, grid, petAnchors);
    const states = new Set<string>();
    let slept = false;
    let groomed = false;
    let visitedSunspot = false;
    const sunspots = petAnchors.filter((a) => a.tags.includes('sunspot'));

    simulate(start, 600, (now) => {
      states.add(now.routineState);
      if (now.routineState === 'nap' && now.action === 'sleep') slept = true;
      if (now.routineState === 'groom') groomed = true;
      if (sunspots.some((s) => Math.hypot(s.x - now.position.x, s.y - now.position.y) < 1.5)) {
        visitedSunspot = true;
      }
    });

    expect(states.has('prowl')).toBe(true);
    expect(visitedSunspot).toBe(true);
    expect(slept).toBe(true);
    expect(groomed).toBe(true);
  });

  it.each(['dog', 'shiba'] as const)(
    '%s greets a nearby player at a polite offset with bounce, never overlapping player tile',
    (species) => {
      const player: PetPlayerRef = { id: 'p1', position: { x: 20.5, y: 22.5, z: 0.049 }, isLocal: true };
      const start = createPetAiState({ id: `social-${species}`, species, x: 24.5, y: 22.5, mood: 'happy', energy: 85 }, grid, petAnchors);
      let greeted = false;
      let bouncedInGreet = false;
      let trottedIndependently = false;

      simulate(
        start,
        240,
        (now) => {
          if (now.routineState === 'greet') {
            greeted = true;
            const dist = Math.hypot(now.position.x - player.position.x, now.position.y - player.position.y);
            expect(dist).toBeGreaterThanOrEqual(0.9);
            const sameTile =
              Math.floor(now.position.x) === Math.floor(player.position.x) &&
              Math.floor(now.position.y) === Math.floor(player.position.y);
            expect(sameTile).toBe(false);
            if (now.arcOffsetZ > 0.05) bouncedInGreet = true;
          }
          if (now.routineState === 'trot' && now.followingPlayerId === null) {
            trottedIndependently = true;
          }
        },
        { players: [player] },
      );

      expect(greeted).toBe(true);
      expect(bouncedInGreet).toBe(true);
      expect(trottedIndependently).toBe(true);
    },
  );

  it('owl flutters between elevated perches via parabolic Z-arcs and swoops down when called', () => {
    const start = createPetAiState({ id: 'perch-owl', species: 'owl', ...HOME, mood: 'curious', energy: 85 }, grid, petAnchors);
    let sawElevatedPerch = false;
    let sawParabolicArc = false;
    let sawGroundLanding = false;
    const visitedPerches = new Set<string>();

    const after = simulate(start, 600, (now) => {
      expect(now.position.z).toBeCloseTo(now.groundZ + now.arcOffsetZ, 5);
      expect(now.arcOffsetZ).toBeGreaterThanOrEqual(0);
      expect(now.energy).toBeGreaterThanOrEqual(0);
      expect(now.energy).toBeLessThanOrEqual(100);
      if (now.isPerched && now.position.z > 1.8) {
        sawElevatedPerch = true;
        expect(now.arcOffsetZ).toBe(0);
        if (now.perchAnchorId) visitedPerches.add(now.perchAnchorId);
      }
      if (now.routineState === 'flutter' && now.arcOffsetZ > 0.5) {
        sawParabolicArc = true;
      }
      if (!now.isPerched && !now.flight) {
        expect(isWalkable(grid, Math.floor(now.position.x), Math.floor(now.position.y), now.groundZ)).toBe(true);
        if (visitedPerches.size > 0) sawGroundLanding = true;
      }
    });

    expect(sawElevatedPerch).toBe(true);
    expect(sawParabolicArc).toBe(true);
    expect(visitedPerches.size).toBeGreaterThanOrEqual(2);
    expect(sawGroundLanding).toBe(true);

    // Put owl on an elevated perch and call it to ground -> should swoop down via flight arc
    const perchAnchor = petAnchors.find((a) => a.id === 'perch_mezz_rail_e')!;
    const perched: PetAiState = {
      ...after,
      position: { x: perchAnchor.x, y: perchAnchor.y, z: perchAnchor.z },
      groundZ: perchAnchor.z,
      arcOffsetZ: 0,
      isPerched: true,
      perchAnchorId: perchAnchor.id,
      routineState: 'perch',
      action: 'idle',
      flight: null,
    };
    const caller = { x: 20.5, y: 22.5 };
    const called = applyPetCall(perched, grid, caller);
    expect(called.routineState).toBe('flutter');
    expect(called.flight).not.toBeNull();
    expect(called.flight!.landingIsPerch).toBe(false);

    const landed = simulate(called, 5, () => {});
    expect(landed.isPerched).toBe(false);
    expect(landed.flight).toBeNull();
    expect(Math.hypot(landed.position.x - caller.x, landed.position.y - caller.y)).toBeLessThan(2.5);
  });

  it('bunny performs rhythmic hop bursts with positive arcOffsetZ alternating with twitch pauses', () => {
    const start = createPetAiState({ id: 'hop-bunny', species: 'bunny', ...HOME, mood: 'happy', energy: 85 }, grid, petAnchors);
    let maxArc = 0;
    let sawHop = false;
    let sawTwitch = false;
    let hopToTwitchTransitions = 0;

    simulate(start, 300, (now, before) => {
      if (now.routineState === 'hop') {
        sawHop = true;
        maxArc = Math.max(maxArc, now.arcOffsetZ);
      }
      if (now.routineState === 'twitch') {
        sawTwitch = true;
        expect(now.arcOffsetZ).toBe(0);
      }
      if (before.routineState === 'hop' && now.routineState === 'twitch') {
        hopToTwitchTransitions++;
      }
    });

    expect(sawHop).toBe(true);
    expect(sawTwitch).toBe(true);
    expect(maxArc).toBeGreaterThan(0.25);
    expect(hopToTwitchTransitions).toBeGreaterThanOrEqual(3);
  });

  it('fox patrols lounge & doorway perimeter anchors and executes faster dart bursts', () => {
    const start = createPetAiState({ id: 'patrol-fox', species: 'fox', x: 18.5, y: 33.5, mood: 'curious', energy: 90 }, grid, petAnchors);
    let maxWalkSpeed = 0;
    let maxDartSpeed = 0;
    let sawWalk = false;
    let sawDart = false;
    const perimeterVisited = new Set<string>();
    const perimeterAnchors = petAnchors.filter(
      (a) => a.tags.includes('lounge_perimeter') || a.tags.includes('doorway'),
    );

    simulate(start, 450, (now) => {
      if (now.routineState === 'walk') {
        sawWalk = true;
        maxWalkSpeed = Math.max(maxWalkSpeed, now.speed);
      }
      if (now.routineState === 'dart') {
        sawDart = true;
        maxDartSpeed = Math.max(maxDartSpeed, now.speed);
      }
      for (const a of perimeterAnchors) {
        if (Math.hypot(a.x - now.position.x, a.y - now.position.y) < 1.6) {
          perimeterVisited.add(a.id);
        }
      }
    });

    expect(sawWalk).toBe(true);
    expect(sawDart).toBe(true);
    expect(maxDartSpeed).toBeGreaterThan(maxWalkSpeed * 1.4);
    expect(perimeterVisited.size).toBeGreaterThanOrEqual(3);
  });

  it('handles pat glow, furniture unsticking, perched owl immunity, and dying air-settle cleanly', () => {
    // Pat glow
    const dog = createPetAiState({ id: 'pat-dog', species: 'dog', ...HOME, mood: 'happy', energy: 60 }, grid, petAnchors);
    const patted = applyPetPat(dog, 90);
    expect(patted.routineState).toBe('loved');
    expect(patted.mood).toBe('loved');
    expect(patted.energy).toBe(90);
    const afterGlow = simulate(patted, LOVED_SECONDS + 0.5, () => {});
    expect(afterGlow.mood).not.toBe('loved');

    // A grounded pet under new furniture walks out to the closest free tile
    const blockedGrid: WalkGrid = {
      ...grid,
      tiles: grid.tiles.map((row, y) =>
        row.map((tile, x) => (x >= 20 && x < 24 && y >= 20 && y < 24 ? { ...tile, walkable: false } : tile)),
      ),
    };
    const trappedCat = createPetAiState({ id: 'sofa-cat', species: 'cat', x: 21.5, y: 21.5, mood: 'happy', energy: 80 }, grid, petAnchors);
    const free = nearestReachable(blockedGrid, trappedCat.position)!;
    const leaving = stepPetAi(trappedCat, 0.05, { grid: blockedGrid, players: [], anchors: petAnchors });
    expect(leaving).toMatchObject({ action: 'walk', routineState: 'walk' });
    const freed = simulate(trappedCat, 0.6, (now, before) => {
      expect(Math.hypot(now.position.x - before.position.x, now.position.y - before.position.y)).toBeLessThan(0.3);
    }, { grid: blockedGrid });
    expect(isWalkable(blockedGrid, Math.floor(freed.position.x), Math.floor(freed.position.y))).toBe(true);
    expect(Math.hypot(freed.position.x - free.x, freed.position.y - free.y)).toBeLessThan(1);

    // Perched owl is unaffected by ground furniture placement
    const perch = petAnchors.find((a) => a.id === 'perch_olive_bough_w')!;
    const perchedOwl = createPetAiState(
      { id: 'safe-owl', species: 'owl', x: perch.x, y: perch.y, mood: 'curious', energy: 80 },
      grid,
      petAnchors,
    );
    expect(perchedOwl.isPerched).toBe(true);
    const afterBlocked = stepPetAi(perchedOwl, 0.1, { grid: blockedGrid, players: [], anchors: petAnchors });
    expect(afterBlocked.isPerched).toBe(true);
    expect(afterBlocked.position).toEqual(perchedOwl.position);

    // Freezing an airborne owl freezes x/y immediately and settles arcOffsetZ to 0 within 0.15s
    const flying = applyPetCall(perchedOwl, grid, { x: 20.5, y: 22.5 });
    const midAir = stepPetAi(flying, 0.4, { grid, players: [], anchors: petAnchors });
    expect(midAir.arcOffsetZ).toBeGreaterThan(0.5);
    const frozen = freezePetForDeath(midAir);
    expect(frozen.routineState).toBe('dying');
    expect(frozen.flight).toBeNull();
    const settled = simulate(frozen, DYING_SETTLE_SECONDS + 0.05, (now) => {
      expect(now.position.x).toBe(frozen.position.x);
      expect(now.position.y).toBe(frozen.position.y);
    });
    expect(settled.arcOffsetZ).toBe(0);
    expect(settled.position.z).toBeCloseTo(settled.groundZ, 5);
  });

  it('works cleanly for all 6 species on a small custom grid that has none of their anchors', () => {
    const smallGrid: WalkGrid = {
      width: 6,
      height: 6,
      tiles: Array.from({ length: 6 }, (_, y) =>
        Array.from({ length: 6 }, (_, x) => ({ x, y, elevation: 0, walkable: true })),
      ),
    };
    for (const species of ALL_SPECIES) {
      const start = createPetAiState({ id: `small-${species}`, species, x: 2.5, y: 2.5, mood: 'happy', energy: 70 }, smallGrid, petAnchors);
      simulate(start, 30, (now) => {
        expect(now.position.x).toBeGreaterThanOrEqual(0);
        expect(now.position.x).toBeLessThan(6);
        expect(now.position.y).toBeGreaterThanOrEqual(0);
        expect(now.position.y).toBeLessThan(6);
      }, { grid: smallGrid });
    }
  });
});
