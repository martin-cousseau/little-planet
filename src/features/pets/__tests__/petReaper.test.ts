// @vitest-environment happy-dom
import { act, createElement, createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAtriumWorld } from '@/engine/atriumWorld';
import { PetSimulationController } from '@/engine/petSimController';
import { usePlanetRewardsStore } from '@/features/rewards/checkinRewards';
import { LOCAL_OWNER } from '@/features/shared/sync';
import { button, byLabel, click, mount } from '../../shared/__tests__/dom';
import { mockProxy, SCOPE, type Call } from '../../shared/__tests__/server';
import {
  createPetDeathMachine,
  getDeathStage,
  PET_DEATH_TIMINGS,
  type PetDeathStage,
} from '../petDeath';
import { PetDeathOverlay, type PetDeathOverlayHandle } from '../PetDeathOverlay';
import {
  computePetLifePct,
  isPetNeglectedToDeath,
  PET_NEGLECT_LIFETIME_HOURS,
  PET_NEGLECT_LIFETIME_MS,
} from '../petLife';
import { PetsDrawer } from '../PetsDrawer';
import { usePetStore } from '../petStore';

const store = usePetStore.getState;
const HOUR_MS = 60 * 60 * 1000;

function fundGuest(amount = 200) {
  usePlanetRewardsStore.setState({
    spaceId: null,
    userId: null,
    mode: 'local',
    hasBalance: true,
    balanceError: false,
    balanceStale: false,
    balance: amount,
    localGymBalance: 0,
    localLedger: [
      {
        spaceId: LOCAL_OWNER,
        userId: LOCAL_OWNER,
        delta: amount,
        reason: 'test_seed',
        sourceRef: `seed:${amount}`,
      },
    ],
  });
}

function makeLiveAdoptReply(call: Call, serverPets: Record<string, unknown>[], nowIso: string) {
  const args = call.args ?? {};
  const row: Record<string, unknown> = {
    id: String(args.p_pet_id),
    space_id: String(args.p_space_id),
    world_id: args.p_world_id ?? null,
    species: String(args.p_species),
    species_id: String(args.p_species),
    variant: String(args.p_variant),
    name: String(args.p_name),
    x: args.p_x,
    y: args.p_y,
    mood: 'happy',
    energy: 80,
    affection: 50,
    appearance: {},
    home_world_id: null,
    following_user_id: null,
    last_cared_at: null,
    last_petted_at: null,
    created_by: SCOPE.userId,
    created_at: nowIso,
    updated_at: nowIso,
    dying_at: null,
    death_reason: null,
    killed_by: null,
    death_x: null,
    death_y: null,
    death_seq: null,
  };
  serverPets.push(row);
  return { charged: true, pet: row, balance: 80 };
}

beforeEach(() => {
  store().reset();
  usePlanetRewardsStore.getState().reset();
  fundGuest(200);
});
afterEach(() => vi.unstubAllGlobals());

describe('silent pet neglect decay', () => {
  const baseMs = Date.parse('2026-12-28T12:00:00.000Z');
  const baseIso = new Date(baseMs).toISOString();

  it('starts at 100% right after petting and decays linearly to 0% at threshold', () => {
    const pet = { last_petted_at: baseIso, created_at: new Date(baseMs - 10 * HOUR_MS).toISOString() };

    expect(PET_NEGLECT_LIFETIME_HOURS).toBe(36);
    expect(computePetLifePct(pet, baseMs)).toBe(100);
    expect(computePetLifePct(pet, baseMs + 9 * HOUR_MS)).toBe(75);
    expect(computePetLifePct(pet, baseMs + 18 * HOUR_MS)).toBe(50);
    expect(computePetLifePct(pet, baseMs + 27 * HOUR_MS)).toBe(25);
    // Still alive right before the 36h threshold
    expect(computePetLifePct(pet, baseMs + PET_NEGLECT_LIFETIME_MS - 1000)).toBe(1);
    expect(isPetNeglectedToDeath(pet, baseMs + PET_NEGLECT_LIFETIME_MS - 1000)).toBe(false);
    // Strictly 0% at and past the 36h threshold
    expect(computePetLifePct(pet, baseMs + PET_NEGLECT_LIFETIME_MS)).toBe(0);
    expect(computePetLifePct(pet, baseMs + PET_NEGLECT_LIFETIME_MS + 12 * HOUR_MS)).toBe(0);
    expect(isPetNeglectedToDeath(pet, baseMs + PET_NEGLECT_LIFETIME_MS)).toBe(true);
  });

  it('falls back to created_at when a pet has never been petted yet', () => {
    const pet = { last_petted_at: null, created_at: baseIso };
    expect(computePetLifePct(pet, baseMs)).toBe(100);
    expect(computePetLifePct(pet, baseMs + 18 * HOUR_MS)).toBe(50);
    expect(computePetLifePct(pet, baseMs + PET_NEGLECT_LIFETIME_MS)).toBe(0);
    expect(isPetNeglectedToDeath(pet, baseMs + PET_NEGLECT_LIFETIME_MS)).toBe(true);
  });

  it('honors neglect_clock_floor so grandfathered pets get a fresh 36h clock from migration time', () => {
    const oldPatIso = new Date(baseMs - 5 * 24 * HOUR_MS).toISOString();
    const oldCreatedIso = new Date(baseMs - 10 * 24 * HOUR_MS).toISOString();
    const grandfathered = {
      last_petted_at: oldPatIso,
      created_at: oldCreatedIso,
      neglect_clock_floor: baseIso,
    };

    // Right at migration time: 100% life despite ancient last_petted_at.
    expect(computePetLifePct(grandfathered, baseMs)).toBe(100);
    expect(isPetNeglectedToDeath(grandfathered, baseMs)).toBe(false);
    expect(computePetLifePct(grandfathered, baseMs + 18 * HOUR_MS)).toBe(50);
    expect(computePetLifePct(grandfathered, baseMs + PET_NEGLECT_LIFETIME_MS - 1000)).toBe(1);
    expect(isPetNeglectedToDeath(grandfathered, baseMs + PET_NEGLECT_LIFETIME_MS - 1000)).toBe(false);
    // Dies 36h after the floor.
    expect(computePetLifePct(grandfathered, baseMs + PET_NEGLECT_LIFETIME_MS)).toBe(0);
    expect(isPetNeglectedToDeath(grandfathered, baseMs + PET_NEGLECT_LIFETIME_MS)).toBe(true);

    // Patting after the floor advances the reference clock past the floor.
    const pattedAfterFloor = {
      ...grandfathered,
      last_petted_at: new Date(baseMs + 10 * HOUR_MS).toISOString(),
    };
    expect(computePetLifePct(pattedAfterFloor, baseMs + PET_NEGLECT_LIFETIME_MS)).toBe(
      Math.round((1 - 26 / 36) * 100),
    );
    expect(isPetNeglectedToDeath(pattedAfterFloor, baseMs + PET_NEGLECT_LIFETIME_MS)).toBe(false);
    expect(isPetNeglectedToDeath(pattedAfterFloor, baseMs + 46 * HOUR_MS)).toBe(true);
  });

  it('restores life to 100% upon petting and persists last_petted_at to Supabase', async () => {
    const serverPets: Record<string, unknown>[] = [];
    const calls = mockProxy((call) => {
      if (call.action === 'rpc' && call.name === 'adopt_pet') {
        return makeLiveAdoptReply(call, serverPets, '2026-12-28T12:00:00.000Z');
      }
      if (call.action === 'rpc' && call.name === 'get_space_coin_balance') return 80;
      if (call.table === 'pets' && call.method === 'select') return [...serverPets];
      if (call.table === 'pets' && call.method === 'update') {
        const updated = { ...serverPets[0], ...call.values, updated_at: '2026-12-28T13:00:00.000Z' };
        serverPets[0] = updated;
        return [updated];
      }
      return undefined;
    });
    await store().hydrate(SCOPE);
    const adopted = (await store().adoptPet({ species: 'cat', name: 'Mochi' }))!;

    // Simulate 30 hours of neglect
    const futureMs = Date.parse(adopted.created_at) + 30 * HOUR_MS;
    expect(computePetLifePct(store().pets[0]!, futureMs)).toBeLessThan(20);

    // Petting sets last_petted_at to now and saves to Supabase
    const patted = store().petInteraction(adopted.id)!;
    expect(patted.last_petted_at).toBeTruthy();
    expect(computePetLifePct(patted, Date.parse(patted.last_petted_at!))).toBe(100);

    await store().refresh();
    const updateCall = calls.find((call) => call.method === 'update');
    expect(updateCall).toBeTruthy();
    expect(updateCall!.values).toMatchObject({ last_petted_at: patted.last_petted_at });
  });
});

describe('tragic lightning + Grim Reaper death state machine', () => {
  it('maps elapsed time cleanly across all stages: alive -> lightning -> reaper -> portal_descent -> gone', () => {
    expect(getDeathStage(-1)).toBe('alive');
    expect(getDeathStage(0)).toBe('lightning');
    expect(getDeathStage(PET_DEATH_TIMINGS.lightningEndMs - 1)).toBe('lightning');
    expect(getDeathStage(PET_DEATH_TIMINGS.lightningEndMs)).toBe('reaper');
    expect(getDeathStage(PET_DEATH_TIMINGS.reaperEndMs - 1)).toBe('reaper');
    expect(getDeathStage(PET_DEATH_TIMINGS.reaperEndMs)).toBe('portal_descent');
    expect(getDeathStage(PET_DEATH_TIMINGS.totalDurationMs - 1)).toBe('portal_descent');
    expect(getDeathStage(PET_DEATH_TIMINGS.totalDurationMs)).toBe('gone');
    expect(getDeathStage(PET_DEATH_TIMINGS.totalDurationMs + 5000)).toBe('gone');
  });

  it('progresses through every stage and fires onComplete exactly once to finalize the pet death in Supabase & store', async () => {
    const serverPets: Record<string, unknown>[] = [];
    let serverWallMs = Date.parse('2026-12-28T12:00:00.000Z');
    const calls = mockProxy((call) => {
      const nowIso = new Date(serverWallMs).toISOString();
      if (call.action === 'rpc' && call.name === 'adopt_pet') {
        return makeLiveAdoptReply(call, serverPets, nowIso);
      }
      if (call.action === 'rpc' && call.name === 'get_space_coin_balance') return 80;
      if (call.action === 'rpc' && call.name === 'begin_pet_death') {
        const row = serverPets[0]!;
        row.dying_at = nowIso;
        row.death_reason = 'killed';
        row.killed_by = SCOPE.userId;
        row.death_x = row.x;
        row.death_y = row.y;
        row.death_seq = 1;
        return [{
          status: 'claimed',
          pet_id: row.id,
          space_id: row.space_id,
          world_id: row.world_id,
          species: row.species,
          name: row.name,
          dying_at: row.dying_at,
          death_reason: row.death_reason,
          killed_by: row.killed_by,
          death_x: row.death_x,
          death_y: row.death_y,
          death_seq: row.death_seq,
          last_petted_at: null,
          server_now: nowIso,
        }];
      }
      if (call.action === 'rpc' && call.name === 'finalize_pet_death') {
        serverPets.splice(0, 1);
        return [{ finalized: true, already_gone: false, remaining_ms: 0, server_now: nowIso }];
      }
      if (call.table === 'pets' && call.method === 'select') return [...serverPets];
      return undefined;
    });
    const notificationSpy = vi.fn();
    vi.stubGlobal('Notification', notificationSpy);

    await store().hydrate(SCOPE);
    const pet = (await store().adoptPet({ species: 'shiba', name: 'Yuzu' }))!;
    expect(store().pets).toHaveLength(1);
    await store().killPet(pet.id);

    const completed: string[] = [];
    const machine = createPetDeathMachine((petId) => {
      completed.push(petId);
      store().completePetDeath(petId);
    });

    const observedStages: PetDeathStage[] = [machine.getStage(pet.id)];

    // Starting twice is idempotent
    machine.start(pet.id);
    machine.start(pet.id);
    observedStages.push(machine.getStage(pet.id));
    expect(machine.isDying(pet.id)).toBe(true);

    // Step across the full 5.5s sequence in 200ms increments
    for (let elapsed = 0; elapsed < PET_DEATH_TIMINGS.totalDurationMs + 600; elapsed += 200) {
      serverWallMs += 200;
      machine.step(200);
      const current = machine.getStage(pet.id);
      if (observedStages[observedStages.length - 1] !== current) {
        observedStages.push(current);
      }
    }

    // Verified exact stage progression (returns to 'alive' / untracked after removal on 'gone')
    expect(observedStages).toEqual(['alive', 'lightning', 'reaper', 'portal_descent', 'alive']);
    expect(completed).toEqual([pet.id]);
    expect(machine.isDying(pet.id)).toBe(false);

    // Permanently removed from local store and finalized via RPC (never raw REST delete)
    expect(store().pets).toEqual([]);
    await store().refresh();
    expect(calls.filter((call) => call.method === 'delete')).toHaveLength(0);
    expect(calls.filter((call) => call.action === 'rpc' && call.name === 'finalize_pet_death')).toHaveLength(1);

    // ZERO reminders, warnings, or notifications
    expect(store().notice).toBeNull();
    expect(notificationSpy).not.toHaveBeenCalled();
  });

  it('supports the internal test hook without emitting any reminders or notices', async () => {
    const pet = (await store().adoptPet({ species: 'fox', name: 'Ember' }))!;
    store().triggerReaperForTest(pet.id);
    expect(store().reaperTrigger).toMatchObject({ petId: pet.id });
    expect(store().notice).toBeNull();
  });
});

describe('where a pet shows its life', () => {
  const { grid, petAnchors } = createAtriumWorld();
  const METERS = '[role="meter"], [role="progressbar"]';
  const FRAME_MS = 100;

  async function adoptNeglected(hours: number) {
    const pet = (await store().adoptPet({ species: 'cat', name: 'Mochi' }))!;
    const since = new Date(Date.now() - hours * HOUR_MS).toISOString();
    usePetStore.setState({ pets: [{ ...pet, created_at: since, last_petted_at: since }] });
    return pet;
  }

  it('draws no life bar or interactive DOM buttons over a living pet on the map', async () => {
    const pet = await adoptNeglected(18);
    const overlayRef = createRef<PetDeathOverlayHandle>();
    const map = await mount(createElement(PetDeathOverlay, { ref: overlayRef }));
    const sim = new PetSimulationController({
      baseGrid: grid,
      anchors: petAnchors,
      onRemovePet: (id) => store().removePet(id),
      onSyncVitals: (id, vitals) => store().setVitals(id, vitals),
      onDeathStagesChange: (stages) => {
        act(() => overlayRef.current?.setDeathStages(stages));
      },
    });
    const entities = sim.step({
      dtSeconds: FRAME_MS / 1000,
      nowMs: FRAME_MS,
      wallNowMs: Date.now(),
      players: [],
      placements: [],
      pets: store().pets,
      call: null,
      reaperTrigger: null,
    });
    expect(entities).toHaveLength(1);
    expect(entities[0]!.id).toBe(pet.id);
    expect(entities[0]!.deathStage).toBeUndefined();
    // Living pets produce zero DOM nodes on the map overlay (no floating buttons or health bars).
    expect(map.container.querySelector(METERS)).toBeNull();
    expect(map.container.querySelector('button')).toBeNull();
    expect(map.container.innerHTML).toBe('');
    sim.destroy();
    await map.unmount();
  });

  it('draws the red life bar inside the Pets menu', async () => {
    await adoptNeglected(18);
    const menu = await mount(createElement(PetsDrawer, { onClose: () => {} }));
    const meters = document.querySelectorAll(METERS);
    expect(meters).toHaveLength(1);
    expect(meters[0]!.getAttribute('aria-label')).toBe('Life of Mochi');
    expect(meters[0]!.getAttribute('aria-valuenow')).toBe('50');
    const fill = meters[0]!.firstElementChild as HTMLElement;
    expect(fill.style.width).toBe('50%');
    expect(fill.getAttribute('style')).toContain('#dc2626');
    await menu.unmount();
  });

  it('still lets neglect end in lightning, the Reaper and the portal pinned to PetAnchor on the map', async () => {
    const pet = await adoptNeglected(PET_NEGLECT_LIFETIME_HOURS + 1);
    const overlayRef = createRef<PetDeathOverlayHandle>();
    const map = await mount(createElement(PetDeathOverlay, { ref: overlayRef }));

    const sim = new PetSimulationController({
      baseGrid: grid,
      anchors: petAnchors,
      onRemovePet: (id) => store().removePet(id),
      onSyncVitals: (id, vitals) => store().setVitals(id, vitals),
      onDeathStagesChange: (stages) => {
        act(() => overlayRef.current?.setDeathStages(stages));
      },
    });

    const stages: (string | undefined)[] = [];
    const baseWall = Date.now();
    for (let elapsed = 0; elapsed <= PET_DEATH_TIMINGS.totalDurationMs + 800; elapsed += FRAME_MS) {
      const entities = sim.step({
        dtSeconds: FRAME_MS / 1000,
        nowMs: elapsed,
        wallNowMs: baseWall + elapsed,
        players: [],
        placements: [],
        pets: store().pets,
        call: null,
        reaperTrigger: null,
      });
      if (entities[0]) {
        overlayRef.current?.updateAnchors([
          {
            petId: pet.id,
            name: pet.name,
            screenX: 320 + elapsed * 0.01,
            screenY: 240,
            groundScreenX: 320 + elapsed * 0.01,
            groundScreenY: 240,
            zoom: 1.5,
            deathStage: entities[0].deathStage ?? 'alive',
          },
        ]);
      }
      const node = map.container.querySelector<HTMLElement>(`[data-pet-id="${pet.id}"]`);
      const stage = node?.dataset.deathStage;
      if (node) {
        expect(node.style.transform).toContain('scale(1.5000)');
        expect(node.className).toContain('pointer-events-none');
      }
      if (stage !== stages.at(-1)) stages.push(stage);
      expect(map.container.querySelector(METERS)).toBeNull();
    }

    expect(stages).toEqual(['lightning', 'reaper', 'portal_descent', undefined]);
    expect(store().pets).toEqual([]);
    expect(store().notice).toBeNull();
    sim.destroy();
    await map.unmount();
  });
});

describe('PetsDrawer Kill action', () => {
  const { grid, petAnchors } = createAtriumWorld();
  const FRAME_MS = 100;

  it('requires 2-step confirmation, closes the drawer on confirm, and deletes the pet only after the full Reaper sequence completes', async () => {
    const serverPets: Record<string, unknown>[] = [];
    let deathSeq = 0;
    const baseWall = Date.now();
    let serverWallMs = baseWall;

    const calls = mockProxy((call) => {
      if (call.action === 'rpc') {
        const nowIso = new Date(serverWallMs).toISOString();
        if (call.name === 'begin_pet_death') {
          const petId = String(call.args?.p_pet_id ?? '');
          const reason = String(call.args?.p_reason ?? 'killed');
          const row = serverPets.find((entry) => entry.id === petId);
          if (!row) throw 404;
          if (!row.dying_at) {
            row.dying_at = nowIso;
            row.death_reason = reason;
            row.killed_by = reason === 'killed' ? SCOPE.userId : null;
            row.death_x = call.args?.p_x ?? row.x;
            row.death_y = call.args?.p_y ?? row.y;
            row.death_seq = ++deathSeq;
          }
          return [{
            status: 'claimed',
            pet_id: row.id,
            space_id: row.space_id,
            world_id: row.world_id ?? null,
            species: row.species,
            name: row.name,
            dying_at: row.dying_at,
            death_reason: row.death_reason,
            killed_by: row.killed_by,
            death_x: row.death_x,
            death_y: row.death_y,
            death_seq: row.death_seq,
            last_petted_at: row.last_petted_at ?? null,
            server_now: nowIso,
          }];
        }
        if (call.name === 'finalize_pet_death') {
          const petId = String(call.args?.p_pet_id ?? '');
          const index = serverPets.findIndex((entry) => entry.id === petId);
          if (index === -1) {
            return [{ finalized: true, already_gone: true, remaining_ms: 0, server_now: nowIso }];
          }
          const row = serverPets[index]!;
          if (!row.dying_at) {
            return [{ finalized: false, already_gone: false, remaining_ms: null, server_now: nowIso }];
          }
          const elapsed = serverWallMs - Date.parse(String(row.dying_at));
          if (elapsed < 5200) {
            return [{ finalized: false, already_gone: false, remaining_ms: Math.ceil(5200 - elapsed), server_now: nowIso }];
          }
          serverPets.splice(index, 1);
          return [{ finalized: true, already_gone: false, remaining_ms: 0, server_now: nowIso }];
        }
        if (call.name === 'adopt_pet') {
          return makeLiveAdoptReply(call, serverPets, nowIso);
        }
        if (call.name === 'get_space_coin_balance') {
          return 80;
        }
        if (call.name === 'sweep_stale_pet_deaths') {
          return [{ deleted_ids: [], server_now: nowIso }];
        }
      }
      if (call.table !== 'pets') return undefined;
      if (call.method === 'select') return [...serverPets];
      return undefined;
    });

    await store().hydrate(SCOPE);
    const pet = (await store().adoptPet({ species: 'cat', name: 'Mochi' }))!;
    expect(store().pets).toHaveLength(1);

    const onClose = vi.fn();
    const menu = await mount(createElement(PetsDrawer, { onClose }));

    // Open the edit panel and confirm there is no silent Delete / Say goodbye button
    await click(byLabel('Edit Mochi'));
    expect(byLabel('Say goodbye to Mochi')).toBeNull();
    expect(button('Delete?')).toBeNull();
    expect(button('Remove')).toBeNull();
    expect(button('Kill')).not.toBeNull();
    expect(button('Confirm Kill')).toBeNull();
    expect(button('Cancel')).toBeNull();

    // First click on Kill opens the inline confirmation step without deleting or claiming death
    await click(button('Kill'));
    expect(button('Confirm Kill')).not.toBeNull();
    expect(button('Cancel')).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(store().activeDeaths[pet.id]).toBeUndefined();
    expect(store().pets.map((p) => p.id)).toEqual([pet.id]);
    expect(calls.filter((call) => call.action === 'rpc' && call.name === 'begin_pet_death')).toHaveLength(0);

    // Cancel backs out safely without side effects
    await click(button('Cancel'));
    expect(button('Confirm Kill')).toBeNull();
    expect(button('Kill')).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(store().activeDeaths[pet.id]).toBeUndefined();
    expect(store().pets.map((p) => p.id)).toEqual([pet.id]);
    expect(calls.filter((call) => call.action === 'rpc' && call.name === 'begin_pet_death')).toHaveLength(0);

    // Confirm Kill invokes onClose and claims begin_pet_death while keeping the pet alive until the sequence finishes
    await click(button('Kill'));
    await click(button('Confirm Kill'));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(calls.filter((call) => call.name === 'begin_pet_death')).toHaveLength(1);
    expect(store().activeDeaths[pet.id]).toMatchObject({ petId: pet.id, reason: 'killed', confirmed: true });
    expect(store().pets.map((p) => p.id)).toEqual([pet.id]);
    expect(calls.filter((call) => call.name === 'finalize_pet_death')).toHaveLength(0);

    await menu.unmount();

    // Step PetSimulationController through lightning -> reaper -> portal_descent -> gone
    const overlayRef = createRef<PetDeathOverlayHandle>();
    const map = await mount(createElement(PetDeathOverlay, { ref: overlayRef }));
    const onCompleteDeath = vi.fn((id: string) => store().completePetDeath(id));
    const sim = new PetSimulationController({
      baseGrid: grid,
      anchors: petAnchors,
      onRemovePet: (id) => store().removePet(id),
      onCompleteDeath,
      onSyncVitals: (id, vitals) => store().setVitals(id, vitals),
      onDeathStagesChange: (stages) => {
        act(() => overlayRef.current?.setDeathStages(stages));
      },
    });

    const entityStages: string[] = [];
    const overlayStages: (string | undefined)[] = [];

    for (let elapsed = 0; elapsed <= PET_DEATH_TIMINGS.totalDurationMs + 600; elapsed += FRAME_MS) {
      serverWallMs = baseWall + elapsed;
      const entities = sim.step({
        dtSeconds: FRAME_MS / 1000,
        nowMs: elapsed,
        wallNowMs: serverWallMs,
        serverNowMs: serverWallMs,
        players: [],
        placements: [],
        pets: store().pets,
        activeDeaths: store().activeDeaths,
        call: null,
        reaperTrigger: store().reaperTrigger,
      });

      const entityStage = entities[0]?.deathStage ?? 'gone';
      if (entityStages.at(-1) !== entityStage) entityStages.push(entityStage);

      if (entityStage !== 'gone') {
        expect(store().pets.map((p) => p.id)).toEqual([pet.id]);
        expect(onCompleteDeath).not.toHaveBeenCalled();
        expect(calls.filter((call) => call.name === 'finalize_pet_death')).toHaveLength(0);
      }

      const node = map.container.querySelector<HTMLElement>(`[data-pet-id="${pet.id}"]`);
      const overlayStage = node?.dataset.deathStage;
      if (overlayStages.at(-1) !== overlayStage) overlayStages.push(overlayStage);
    }

    expect(entityStages).toEqual(['lightning', 'reaper', 'portal_descent', 'gone']);
    expect(overlayStages).toEqual(['lightning', 'reaper', 'portal_descent', undefined]);
    expect(onCompleteDeath).toHaveBeenCalledTimes(1);
    expect(onCompleteDeath).toHaveBeenCalledWith(pet.id);
    expect(store().pets).toEqual([]);

    await store().refresh();
    const finalizeCalls = calls.filter((call) => call.name === 'finalize_pet_death');
    expect(finalizeCalls).toHaveLength(1);
    expect(finalizeCalls[0]!.args).toEqual({ p_pet_id: pet.id });
    expect(serverPets).toEqual([]);
    expect(store().notice).toBeNull();

    sim.destroy();
    await map.unmount();
  });
});
