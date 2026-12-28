import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAtriumWorld } from '@/engine/atriumWorld';
import { getElevationAt, isWalkable, type WalkGrid } from '@/engine/pathfinding';
import { defaultPetCoat } from '@/engine/petPalettes';
import type { PetSpecies } from '@/lib/supabase/client';
import { mockProxy, SCOPE } from '../../shared/__tests__/server';
import {
  applyPetCall, applyPetPat, createPetAiState, LOVED_SECONDS, random, stepPetAi, type PetAiState,
} from '@/engine/petAi';
import { PET_HOME, PET_NAME_MAX, usePetStore } from '../petStore';
import { findCoat, PET_CANVAS, PET_SPECIES, petSprite, type PetPose } from '../species';

const { grid } = createAtriumWorld();
const store = usePetStore.getState;
const POSES: PetPose[] = ['idle', 'happy', 'rest', 'walk-a', 'walk-b'];

beforeEach(() => store().reset());
afterEach(() => vi.unstubAllGlobals());

describe('species', () => {
  it('has all six, each with species-tailored coats, one base-art default, and names', () => {
    expect(PET_SPECIES.map((info) => info.id)).toEqual(['cat', 'dog', 'bunny', 'fox', 'shiba', 'owl']);
    for (const { id, coats, names } of PET_SPECIES) {
      expect(coats[0].id).toBe(defaultPetCoat(id).id);
      expect(coats[0].isBaseArt).toBe(true);
      expect(coats.filter((coat) => coat.isBaseArt)).toHaveLength(1);
      expect(findCoat(id, 'classic').id).toBe(coats[0].id);
      expect(new Set(coats.map((coat) => coat.id)).size).toBe(coats.length);
      expect(coats.length).toBeGreaterThanOrEqual(5);
      for (const coat of coats) expect(coat.id.length).toBeLessThanOrEqual(40);
      for (const name of names) expect(name.length).toBeLessThanOrEqual(PET_NAME_MAX);
    }
  });

  it.each(PET_SPECIES.map((info) => [info.id, info] as const))('draws the %s in every pose', (id, info) => {
    for (const layer of [info.body, info.head, info.tail]) {
      if (layer) expect(new Set(layer.rows.map((row) => row.length)).size).toBe(1);
    }
    const drawn = POSES.map((pose) => petSprite(id, 'classic', pose));
    for (const paths of drawn) {
      for (const { fill, d } of paths) {
        expect(fill).toMatch(/^#[0-9a-f]{6}$/);
        for (const [, x, y, w] of d.matchAll(/M(\d+) (\d+)h(\d+)/g)) {
          expect(Number(x) + Number(w)).toBeLessThanOrEqual(PET_CANVAS.width);
          expect(Number(y)).toBeLessThan(PET_CANVAS.height);
        }
      }
    }
    expect(new Set(drawn.map((paths) => JSON.stringify(paths))).size).toBe(POSES.length);
    expect(new Set(info.coats.map((coat) => JSON.stringify(petSprite(id, coat.id, 'idle')))).size)
      .toBe(info.coats.length);
  });
});

describe('store', () => {
  it.each(PET_SPECIES.map((info) => info.id))('adopts a %s', async (species: PetSpecies) => {
    const pet = await store().adoptPet({ species });
    expect(pet).toMatchObject({
      species, species_id: species, variant: defaultPetCoat(species).id, mood: 'happy', energy: 80, ...PET_HOME,
      name: PET_SPECIES.find((info) => info.id === species)!.names[0],
    });
    expect(store().pets).toEqual([pet]);
  });

  it('renames, recolors (canonical + legacy aliases, rejecting cross-species) and removes', async () => {
    const { id } = (await store().adoptPet({ species: 'fox', name: '  Little   Red ' }))!;
    expect(store().pets[0]!.name).toBe('Little Red');
    expect(store().pets[0]!.variant).toBe('autumn-red');
    expect(store().renamePet(id, 'Ember')).toBe(true);
    expect(store().renamePet(id, '   ')).toBe(false);
    // Legacy alias canonicalizes to species canonical ID.
    expect(store().customizePet(id, 'arctic')).toBe(true);
    expect(store().pets[0]!.variant).toBe('arctic-snow');
    // Cross-species and unknown IDs are strictly rejected.
    expect(store().customizePet(id, 'tuxedo')).toBe(false);
    expect(store().customizePet(id, 'tuxedo-ink')).toBe(false);
    expect(store().customizePet(id, 'unknown-coat')).toBe(false);
    // Canonical ID applies directly.
    expect(store().customizePet(id, 'silver-dusk')).toBe(true);
    expect(store().pets[0]).toMatchObject({ name: 'Ember', variant: 'silver-dusk' });
    store().removePet(id);
    expect(store().pets).toEqual([]);
  });

  it('persists canonical coat variant payload to Supabase proxy on customizePet', async () => {
    const calls = mockProxy();
    await store().hydrate(SCOPE);
    const { id } = (await store().adoptPet({ species: 'fox', name: 'Maple' }))!;
    expect(store().customizePet(id, 'arctic')).toBe(true);
    await store().refresh();

    const updateCall = calls.find((c) => c.method === 'update');
    expect(updateCall).toBeDefined();
    expect(updateCall!.table).toBe('pets');
    expect(updateCall!.values).toEqual({ variant: 'arctic-snow' });
    expect(updateCall!.filters).toEqual([
      { column: 'space_id', op: 'eq', value: SCOPE.spaceId },
      { column: 'id', op: 'eq', value: id },
    ]);
  });

  it('a pat makes a pet feel loved and adds 15 energy, up to 100', async () => {
    const { id } = (await store().adoptPet({ species: 'cat' }))!;
    store().setVitals(id, { mood: 'sleepy', energy: 40 });
    expect(store().petInteraction(id, { x: 20.123, y: 22 })).toMatchObject({ mood: 'loved', energy: 55, x: 20.12 });
    expect(Date.parse(store().pets[0]!.last_petted_at!)).toBeGreaterThan(Date.now() - 5000);
    store().setVitals(id, { mood: 'happy', energy: 93 });
    expect(store().petInteraction(id)!.energy).toBe(100);
    expect(store().petInteraction('nobody')).toBeNull();
  });

  it('saves for the space, and keeps drifting energy on this device', async () => {
    const calls = mockProxy();
    await store().hydrate(SCOPE);
    const { id } = (await store().adoptPet({ species: 'owl', name: 'Pip' }))!;
    store().setVitals(id, { mood: 'sleepy', energy: 12 });
    store().petInteraction(id);
    await store().refresh();
    expect(calls.map((call) => call.method)).toEqual(['select', 'insert', 'update', 'select']);
    expect(calls[1]!.values).toMatchObject({
      species: 'owl', species_id: 'owl', space_id: 'space', world_id: 'world', created_by: 'me',
    });
    expect(calls[2]!.values).toMatchObject({ mood: 'loved', energy: 27 });
  });

  it('a pet that could not be saved does not stay', async () => {
    mockProxy((call) => {
      if (call.method === 'insert') throw 500;
    });
    await store().hydrate(SCOPE);
    expect(await store().adoptPet({ species: 'dog' })).toBeNull();
    expect(store().pets).toEqual([]);
    expect(store().notice).toBeTruthy();
  });
});

describe('roaming', () => {
  const born = (id: string, species: PetSpecies = 'cat', at = PET_HOME, energy = 80) =>
    createPetAiState({ id, species, ...at, mood: 'happy', energy }, grid);

  function run(start: PetAiState, seconds: number, visit: (now: PetAiState, before: PetAiState) => void, floor = grid) {
    let state = start;
    for (let t = 0; t < seconds; t += 1 / 20) {
      const next = stepPetAi(state, 1 / 20, { grid: floor, players: [] });
      visit(next, state);
      state = next;
    }
    return state;
  }
  const onFloor = (floor: WalkGrid, { x, y }: { x: number; y: number }) =>
    isWalkable(floor, Math.floor(x), Math.floor(y));

  it('gives the same walk for the same seed, and another for another', () => {
    const walk = (id: string) => run(born(id), 40, () => {}).position;
    expect(walk('a')).toEqual(walk('a'));
    expect(walk('a')).not.toEqual(walk('b'));
    expect(random(7)).toEqual(random(7));
  });

  it('stays on open tiles for ten minutes for all ground species, and valid perches/arcs for owl', () => {
    for (const { id } of PET_SPECIES) {
      let steps = 0;
      run(born(id, id), 600, (now, before) => {
        if (id !== 'owl') {
          expect(onFloor(grid, now.position)).toBe(true);
          expect(now.groundZ).toBeCloseTo(getElevationAt(grid, now.position.x, now.position.y), 5);
        }
        expect(now.energy).toBeGreaterThanOrEqual(0);
        expect(now.energy).toBeLessThanOrEqual(100);
        const distance = Math.hypot(now.position.x - before.position.x, now.position.y - before.position.y);
        if (distance > 0) steps++;
      });
      expect(steps).toBeGreaterThan(300);
    }
  });

  it('naps when tired and recovers energy', () => {
    let slept = false;
    const rested = run(born('tired', 'cat', PET_HOME, 5), 90, (now) => { slept ||= now.routineState === 'nap'; });
    expect(slept).toBe(true);
    expect(rested.energy).toBeGreaterThan(25);
  });

  it('loses energy while walking', () => {
    const walking = applyPetCall(born('w', 'dog'), grid, { x: 28.5, y: 27.5 });
    expect(stepPetAi(walking, 0.25, { grid, players: [] }).energy).toBeLessThan(walking.energy);
  });

  it('stops for a pat, glows, and then is happy', () => {
    const patted = applyPetPat(applyPetCall(born('p', 'dog'), grid, { x: 28, y: 27 }), 95);
    expect(patted).toMatchObject({ routineState: 'loved', action: 'idle', mood: 'loved', energy: 95 });
    let glowing = 0;
    const after = run(patted, LOVED_SECONDS + 1, (now) => { if (now.mood === 'loved') glowing++; });
    expect(glowing).toBeGreaterThan((LOVED_SECONDS - 0.5) * 20);
    expect(after.mood).not.toBe('loved');
  });

  it('comes when it is called', () => {
    const target = { x: 28.5, y: 27.5 };
    let nearest = Infinity;
    run(applyPetCall(born('c', 'dog'), grid, target), 15, ({ position }) => {
      nearest = Math.min(nearest, Math.hypot(position.x - target.x, position.y - target.y));
    });
    expect(nearest).toBeLessThan(2);
  });

  it('starts on open floor, wherever it was saved', () => {
    for (const at of [{ x: 22.5, y: 12.5 }, { x: -4, y: 90 }, { x: 0, y: 0 }]) {
      expect(onFloor(grid, born('lost', 'cat', at).position)).toBe(true);
    }
  });

  it('gets out from under new furniture, and never walks through it', () => {
    const pet = born('sofa', 'cat', { x: 20.5, y: 24.5 });
    const floor = { ...grid, tiles: grid.tiles.map((row, y) => row.map((tile, x) =>
      (x >= 20 && x < 24 && y >= 24 && y < 26 ? { ...tile, walkable: false } : tile))) };
    run(pet, 120, ({ position }) => expect(onFloor(floor, position)).toBe(true), floor);
  });
});
