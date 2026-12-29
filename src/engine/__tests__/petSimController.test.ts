import { describe, expect, it, vi } from 'vitest';
import { createAtriumWorld } from '@/engine/atriumWorld';
import { isWalkable } from '@/engine/pathfinding';
import { PetSimulationController, VITALS_SYNC_INTERVAL_MS } from '@/engine/petSimController';
import type { PetDeathStage } from '@/engine/types';
import { PET_DEATH_TIMINGS } from '@/features/pets/petDeath';
import { PET_NEGLECT_LIFETIME_HOURS } from '@/features/pets/petLife';
import { createPetStore } from '@/features/pets/petStore';
import { findCoat } from '@/features/pets/species';
import { createPlanetRewardsStore } from '@/features/rewards/checkinRewards';
import { LOCAL_OWNER } from '@/features/shared/sync';
import type { WorldPlacement } from '@/lib/supabase/client';

const { grid, petAnchors } = createAtriumWorld();
const HOUR_MS = 60 * 60 * 1000;
const WALL_START_MS = Date.UTC(2026, 0, 1);

function makeController(observeStages?: (stages: Record<string, PetDeathStage>) => void) {
  let petCount = 0;
  const rewardsStore = createPlanetRewardsStore({
    readGuestGymBalance: () => 0,
    now: () => WALL_START_MS,
  });
  rewardsStore.setState({
    balance: 200,
    localLedger: [
      { spaceId: LOCAL_OWNER, userId: LOCAL_OWNER, delta: 200, reason: 'seed', sourceRef: 'seed:200' },
    ],
  });
  const store = createPetStore({
    // Adoption IDs seed the AI. A fresh store must replay the same sequence of pets.
    newPetId: () => `pet-${++petCount}`,
    now: () => WALL_START_MS,
    rewards: {
      getState: () => rewardsStore.getState(),
      invalidate: (sid) => rewardsStore.getState().invalidate(sid),
      notifyRemoteBalanceMutated: (sid) => rewardsStore.getState().notifyRemoteBalanceMutated(sid),
      spendGuestPetAdoption: (pid, cost) => rewardsStore.getState().spendGuestPetAdoption(pid, cost),
    },
  });
  const onRemovePet = vi.fn(store.getState().removePet);
  const onSyncVitals = vi.fn(store.getState().setVitals);
  const onDeathStagesChange = vi.fn(observeStages);
  const sim = new PetSimulationController({
    baseGrid: grid,
    anchors: petAnchors,
    onRemovePet,
    onSyncVitals,
    onDeathStagesChange,
  });
  return { sim, store, onRemovePet, onSyncVitals, onDeathStagesChange };
}

describe('PetSimulationController', () => {
  it('handles 0 pets cleanly with zero errors or callbacks', () => {
    const { sim, onRemovePet, onSyncVitals, onDeathStagesChange } = makeController();
    const entities = sim.step({
      dtSeconds: 0.05,
      nowMs: 100,
      wallNowMs: WALL_START_MS,
      players: [],
      placements: [],
      pets: [],
      call: null,
      reaperTrigger: null,
    });
    expect(entities).toEqual([]);
    expect(sim.getPetPosition('none')).toBeNull();
    expect(onRemovePet).not.toHaveBeenCalled();
    expect(onSyncVitals).not.toHaveBeenCalled();
    expect(onDeathStagesChange).not.toHaveBeenCalled();
    sim.destroy();
  });

  it('simulates multiple pets of the same species with distinct deterministic trajectories & independent coats', async () => {
    async function simulateCats() {
      const { sim, store } = makeController();
      const a = (await store.getState().adoptPet({ species: 'cat', variant: 'classic', name: 'Miso', x: 20.5, y: 22.5 }))!;
      const b = (await store.getState().adoptPet({ species: 'cat', variant: 'tuxedo', name: 'Inky', x: 20.5, y: 22.5 }))!;

      const trajectory = [];
      let entities: ReturnType<PetSimulationController['step']> = [];
      for (let i = 0; i < 400; i++) {
        entities = sim.step({
          dtSeconds: 0.05,
          nowMs: i * 50,
          wallNowMs: WALL_START_MS + i * 50,
          players: [],
          placements: [],
          pets: store.getState().pets,
          call: store.getState().call,
          reaperTrigger: store.getState().reaperTrigger,
        });
        trajectory.push(entities.map((pet) => pet.position));
      }
      sim.destroy();
      return { a, b, entities, trajectory };
    }

    const { a, b, entities, trajectory } = await simulateCats();
    expect((await simulateCats()).trajectory).toEqual(trajectory);
    expect(entities).toHaveLength(2);
    const eA = entities.find((e) => e.id === a.id)!;
    const eB = entities.find((e) => e.id === b.id)!;
    expect(eA.palette.fur).toBe(findCoat('cat', 'classic').base);
    expect(eB.palette.fur).toBe(findCoat('cat', 'tuxedo').base);
    expect(Math.hypot(eA.position.x - eB.position.x, eA.position.y - eB.position.y)).toBeGreaterThan(0.5);
  });

  it('updates name, variant, and palette in-place on rename/recolor WITHOUT resetting AI position or motion', async () => {
    const { sim, store } = makeController();
    const pet = (await store.getState().adoptPet({ species: 'fox', variant: 'classic', name: 'Maple', x: 20.5, y: 22.5 }))!;

    // Advance 10 seconds so the fox has walked away from spawn
    for (let i = 0; i < 200; i++) {
      sim.step({
        dtSeconds: 0.05,
        nowMs: i * 50,
        wallNowMs: WALL_START_MS + i * 50,
        players: [],
        placements: [],
        pets: store.getState().pets,
        call: null,
        reaperTrigger: null,
      });
    }
    const posBefore = sim.getPetPosition(pet.id)!;
    expect(Math.hypot(posBefore.x - 20.5, posBefore.y - 22.5)).toBeGreaterThan(0.2);

    // Rename & recolor in store
    expect(store.getState().renamePet(pet.id, 'Saffron')).toBe(true);
    expect(store.getState().customizePet(pet.id, 'arctic')).toBe(true);

    const [updated] = sim.step({
      dtSeconds: 0.016,
      nowMs: 10016,
      wallNowMs: WALL_START_MS + 10016,
      players: [],
      placements: [],
      pets: store.getState().pets,
      call: null,
      reaperTrigger: null,
    });
    expect(updated!.name).toBe('Saffron');
    expect(updated!.variant).toBe('arctic-snow');
    expect(updated!.palette.fur).toBe(findCoat('fox', 'arctic').base);
    // Position continues seamlessly from posBefore (NOT snapped back to store pet.x/pet.y!)
    expect(Math.hypot(updated!.position.x - posBefore.x, updated!.position.y - posBefore.y)).toBeLessThan(0.15);
    sim.destroy();
  });

  it('handles offline preview adoption, pat heart bursts, call-over, and throttled vitals sync', async () => {
    const { sim, store, onSyncVitals } = makeController();
    const dog = (await store.getState().adoptPet({ species: 'dog', name: 'Biscuit', x: 20.5, y: 22.5 }))!;

    sim.step({
      dtSeconds: 0.05,
      nowMs: 50,
      wallNowMs: WALL_START_MS,
      players: [],
      placements: [],
      pets: store.getState().pets,
      call: null,
      reaperTrigger: null,
    });

    // Pat pet -> triggers loved routine & heartBurstAtMs
    store.getState().petInteraction(dog.id, sim.getPetPosition(dog.id)!);
    const [pattedEntity] = sim.step({
      dtSeconds: 0.05,
      nowMs: 100,
      wallNowMs: WALL_START_MS + 100,
      players: [],
      placements: [],
      pets: store.getState().pets,
      call: null,
      reaperTrigger: null,
    });
    expect(pattedEntity!.mood).toBe('loved');
    expect(pattedEntity!.heartBurstAtMs).toBe(100);

    // Call pet -> navigates toward target and syncs vitals after throttle interval
    store.getState().callPet(dog.id, { x: 28.5, y: 21.5 });
    for (let t = 150; t <= VITALS_SYNC_INTERVAL_MS + 3000; t += 50) {
      sim.step({
        dtSeconds: 0.05,
        nowMs: t,
        wallNowMs: WALL_START_MS + t,
        players: [],
        placements: [],
        pets: store.getState().pets,
        call: store.getState().call,
        reaperTrigger: null,
      });
    }
    const pos = sim.getPetPosition(dog.id)!;
    expect(Math.hypot(pos.x - 28.5, pos.y - 21.5)).toBeLessThan(3);
    expect(onSyncVitals).toHaveBeenCalled();
    sim.destroy();
  });

  it('recomputes walk grid when furniture is placed on a pet and frees the pet cleanly', async () => {
    const { sim, store } = makeController();
    const cat = (await store.getState().adoptPet({ species: 'cat', name: 'Pebble', x: 20.5, y: 22.5 }))!;
    const emptyPlacements: WorldPlacement[] = [];

    sim.step({
      dtSeconds: 0.05,
      nowMs: 50,
      wallNowMs: WALL_START_MS,
      players: [],
      placements: emptyPlacements,
      pets: store.getState().pets,
      call: null,
      reaperTrigger: null,
    });

    const beforePos = sim.getPetPosition(cat.id)!;
    const tx = Math.floor(beforePos.x);
    const ty = Math.floor(beforePos.y);

    // Drop a solid piece of furniture directly on top of the cat's tile
    const sofaPlacement: WorldPlacement = {
      id: 'sofa-1',
      world_id: 'w',
      space_id: 's',
      catalog_item_id: 'lp2_linen_sofa',
      tile_x: tx,
      tile_y: ty,
      elevation: 0,
      rotation: 0,
      variant: null,
      station_module: null,
      portal_target_world_id: null,
      portal_target_x: null,
      portal_target_y: null,
      placed_by: null,
      updated_at: new Date(WALL_START_MS).toISOString(),
    };
    const placements = [sofaPlacement];
    const step = (frame: number) => sim.step({
      dtSeconds: 0.05,
      nowMs: 100 + frame * 50,
      wallNowMs: WALL_START_MS + 100 + frame * 50,
      players: [],
      placements,
      pets: store.getState().pets,
      call: null,
      reaperTrigger: null,
    });
    let [after] = step(0);
    expect(after!.action).toBe('walk');
    for (let frame = 1; frame < 20; frame++) [after] = step(frame);
    expect(Math.floor(after!.position.x) !== tx || Math.floor(after!.position.y) !== ty).toBe(true);
    expect(isWalkable(grid, Math.floor(after!.position.x), Math.floor(after!.position.y))).toBe(true);
    sim.destroy();
  });

  it('freezes a dying owl mid-flight, settles arcOffsetZ to 0, progresses lightning -> reaper -> portal_descent -> gone, and invokes removePet once', async () => {
    const observedSnapshots: Array<PetDeathStage | undefined> = [];
    const { sim, store, onRemovePet } = makeController((snap) => {
      observedSnapshots.push(Object.values(snap)[0]);
    });

    const owl = (await store.getState().adoptPet({ species: 'owl', name: 'Juniper', x: 23.1, y: 13.1 }))!;

    // Initialize perched owl, then call it so it enters parabolic flight mid-air
    sim.step({
      dtSeconds: 0.05,
      nowMs: 0,
      wallNowMs: WALL_START_MS,
      players: [],
      placements: [],
      pets: store.getState().pets,
      call: null,
      reaperTrigger: null,
    });
    store.getState().callPet(owl.id, { x: 20.5, y: 22.5 });
    let midFlightEntity = sim.step({
      dtSeconds: 0.05,
      nowMs: 50,
      wallNowMs: WALL_START_MS + 50,
      players: [],
      placements: [],
      pets: store.getState().pets,
      call: store.getState().call,
      reaperTrigger: null,
    })[0]!;
    for (let i = 2; i <= 10; i++) {
      midFlightEntity = sim.step({
        dtSeconds: 0.05,
        nowMs: i * 50,
        wallNowMs: WALL_START_MS + i * 50,
        players: [],
        placements: [],
        pets: store.getState().pets,
        call: store.getState().call,
        reaperTrigger: null,
      })[0]!;
    }
    expect(midFlightEntity.arcOffsetZ).toBeGreaterThan(0.5);

    // Trigger Reaper death while mid-flight
    store.getState().triggerReaperForTest(owl.id);
    const firstDeathFrame = sim.step({
      dtSeconds: 0.05,
      nowMs: 550,
      wallNowMs: WALL_START_MS + 550,
      players: [],
      placements: [],
      pets: store.getState().pets,
      call: store.getState().call,
      reaperTrigger: store.getState().reaperTrigger,
    })[0]!;
    expect(firstDeathFrame.deathStage).toBe('lightning');
    const frozenX = firstDeathFrame.position.x;
    const frozenY = firstDeathFrame.position.y;

    // Step through entire 5.5s sequence
    let settledArc = false;
    for (let elapsed = 50; elapsed <= PET_DEATH_TIMINGS.totalDurationMs + 500; elapsed += 50) {
      const frame = sim.step({
        dtSeconds: 0.05,
        nowMs: 550 + elapsed,
        wallNowMs: WALL_START_MS + 550 + elapsed,
        players: [],
        placements: [],
        pets: store.getState().pets,
        call: store.getState().call,
        reaperTrigger: store.getState().reaperTrigger,
      });
      if (frame[0]) {
        expect(frame[0].position.x).toBe(frozenX);
        expect(frame[0].position.y).toBe(frozenY);
        if (elapsed >= 200) {
          expect(frame[0].arcOffsetZ).toBe(0);
          settledArc = true;
        }
      }
    }

    expect(settledArc).toBe(true);
    expect(observedSnapshots).toEqual(['lightning', 'reaper', 'portal_descent', undefined]);
    expect(onRemovePet).toHaveBeenCalledTimes(1);
    expect(onRemovePet).toHaveBeenCalledWith(owl.id);
    expect(store.getState().pets).toEqual([]);
    sim.destroy();
  });

  it('triggers neglect death automatically past 36h without petting and removes the pet cleanly', async () => {
    const { sim, store, onRemovePet } = makeController();

    const cat = (await store.getState().adoptPet({ species: 'cat', name: 'Clover', x: 20.5, y: 22.5 }))!;
    const neglectedSince = new Date(WALL_START_MS - (PET_NEGLECT_LIFETIME_HOURS + 1) * HOUR_MS).toISOString();
    store.setState({ pets: [{ ...cat, created_at: neglectedSince, last_petted_at: neglectedSince }] });

    for (let elapsed = 0; elapsed <= PET_DEATH_TIMINGS.totalDurationMs + 500; elapsed += 100) {
      sim.step({
        dtSeconds: 0.1,
        nowMs: elapsed,
        wallNowMs: WALL_START_MS + elapsed,
        players: [],
        placements: [],
        pets: store.getState().pets,
        call: null,
        reaperTrigger: null,
      });
    }

    expect(onRemovePet).toHaveBeenCalledTimes(1);
    expect(store.getState().pets).toEqual([]);
    expect(store.getState().notice).toBeNull();
    sim.destroy();
  });
});
