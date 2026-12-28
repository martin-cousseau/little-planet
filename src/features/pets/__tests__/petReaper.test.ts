import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockProxy, SCOPE } from '../../shared/__tests__/server';
import {
  createPetDeathMachine,
  getDeathStage,
  PET_DEATH_TIMINGS,
  type PetDeathStage,
} from '../petDeath';
import {
  computePetLifePct,
  isPetNeglectedToDeath,
  PET_NEGLECT_LIFETIME_HOURS,
  PET_NEGLECT_LIFETIME_MS,
} from '../petLife';
import { usePetStore } from '../petStore';

const store = usePetStore.getState;
const HOUR_MS = 60 * 60 * 1000;

beforeEach(() => store().reset());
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

  it('restores life to 100% upon petting and persists last_petted_at to Supabase', async () => {
    const calls = mockProxy();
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

  it('progresses through every stage and fires onComplete exactly once to delete the pet from Supabase & store', async () => {
    const calls = mockProxy();
    const notificationSpy = vi.fn();
    vi.stubGlobal('Notification', notificationSpy);

    await store().hydrate(SCOPE);
    const pet = (await store().adoptPet({ species: 'shiba', name: 'Yuzu' }))!;
    expect(store().pets).toHaveLength(1);

    const completed: string[] = [];
    const machine = createPetDeathMachine((petId) => {
      completed.push(petId);
      store().removePet(petId);
    });

    const observedStages: PetDeathStage[] = [machine.getStage(pet.id)];

    // Starting twice is idempotent
    machine.start(pet.id);
    machine.start(pet.id);
    observedStages.push(machine.getStage(pet.id));
    expect(machine.isDying(pet.id)).toBe(true);

    // Step across the full 5.5s sequence in 200ms increments
    for (let elapsed = 0; elapsed < PET_DEATH_TIMINGS.totalDurationMs + 600; elapsed += 200) {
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

    // Permanently removed from local store and deleted from Supabase pets table
    expect(store().pets).toEqual([]);
    await store().refresh();
    const deleteCalls = calls.filter((call) => call.method === 'delete');
    expect(deleteCalls).toHaveLength(1);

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
