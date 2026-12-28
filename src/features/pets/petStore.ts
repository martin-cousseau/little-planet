import { create } from 'zustand';
import type { Pet, PetMood, PetSpecies } from '@/lib/supabase/client';
import { petsApi, pettedPatch, type FeatureScope } from '@/lib/supabase/features';
import { createSyncQueue, LOCAL_OWNER, newId, patchRow, revertRow, syncMessage } from '../shared/sync';
import { findCoat, speciesInfo } from './species';

export const PET_NAME_MAX = 24;
/** Next to the Botanical Planter Bench. Same as the column defaults. */
export const PET_HOME = { x: 23.6, y: 17.8 };

const NO_SCOPE: FeatureScope = { spaceId: null, userId: null, worldId: null };

export interface PetCall {
  petId: string;
  x: number;
  y: number;
  /** Tells two calls to the same spot apart. */
  id: number;
}

export interface ReaperTrigger {
  petId: string;
  id: number;
}

interface PetState {
  pets: Pet[];
  /** The latest call. The layer that moves the pets acts on it. */
  call: PetCall | null;
  /** Triggers the Lightning + Grim Reaper death sequence on a pet. */
  reaperTrigger: ReaperTrigger | null;
  notice: string | null;
}

interface PetActions {
  hydrate: (scope: FeatureScope) => Promise<void>;
  /** Picks up what the partner has changed. */
  refresh: () => Promise<void>;
  /** Resolves to null if the pet could not be saved. */
  adoptPet: (input: {
    species: PetSpecies; variant?: string; name?: string; x?: number; y?: number;
  }) => Promise<Pet | null>;
  renamePet: (id: string, name: string) => boolean;
  customizePet: (id: string, variant: string) => boolean;
  removePet: (id: string) => void;
  /** A pat. `at` is where the pet is on this screen. Restores life to 100% via last_petted_at. */
  petInteraction: (id: string, at?: { x: number; y: number }) => Pet | null;
  callPet: (id: string, to: { x: number; y: number }) => void;
  /** Triggers the Lightning + Grim Reaper death sequence on a pet; removal happens only when it finishes. */
  killPet: (id: string) => void;
  /** Dev/test hook: triggers the Lightning + Grim Reaper death sequence on a pet. */
  triggerReaperForTest: (id: string) => void;
  /** Mood and energy as they drift while roaming. Stays on this device. */
  setVitals: (id: string, vitals: { mood: PetMood; energy: number }) => void;
  setNotice: (notice: string | null) => void;
  reset: () => void;
}

export type PetStore = PetState & PetActions;

const initialState = (): PetState => ({ pets: [], call: null, reaperTrigger: null, notice: null });

function cleanName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').slice(0, PET_NAME_MAX).trim();
}

export const usePetStore = create<PetStore>()((set, get) => {
  let scope = NO_SCOPE;
  let queue = createSyncQueue();
  let session = 0;
  let revision = 0;
  let calls = 0;
  let reaperTriggers = 0;

  function edit(before: Pet, patch: Partial<Pet>, request: (target: FeatureScope) => Promise<unknown>) {
    const mine = session;
    const target = scope;
    revision++;
    set((state) => ({ pets: patchRow(state.pets, before.id, patch), notice: null }));
    void queue.run(() => request(target)).catch((error) => {
      if (mine !== session) return;
      set((state) => ({
        pets: revertRow(state.pets, before.id, patch, before),
        notice: syncMessage(error, 'That change wasn’t saved.'),
      }));
    });
  }

  const find = (id: string) => get().pets.find((pet) => pet.id === id);

  return {
    ...initialState(),

    async hydrate(next) {
      if (next.spaceId !== scope.spaceId || next.userId !== scope.userId) {
        session++;
        queue = createSyncQueue();
        set(initialState());
      }
      scope = next;
      await get().refresh();
    },

    async refresh() {
      if (!scope.spaceId || !scope.userId) return;
      const mine = session;
      await queue.idle();
      const before = revision;
      try {
        const pets = await petsApi.list(scope);
        if (mine === session && before === revision) set({ pets });
      } catch (error) {
        if (mine === session) set({ notice: syncMessage(error, 'Your pets couldn’t be loaded.') });
      }
    },

    async adoptPet({ species, variant, name = '', x = PET_HOME.x, y = PET_HOME.y }) {
      const mine = session;
      const target = scope;
      const pet: Pet = {
        id: newId(),
        space_id: target.spaceId ?? LOCAL_OWNER,
        species,
        species_id: species,
        variant: findCoat(species, variant ?? '').id,
        name: cleanName(name) || speciesInfo(species).names[0],
        appearance: {},
        home_world_id: null,
        world_id: target.worldId ?? null,
        following_user_id: null,
        affection: 50,
        last_cared_at: null,
        x: Math.round(x * 100) / 100,
        y: Math.round(y * 100) / 100,
        mood: 'happy',
        energy: 80,
        last_petted_at: null,
        created_by: target.userId,
        created_at: new Date().toISOString(),
      };
      revision++;
      set((state) => ({ pets: [...state.pets, pet], notice: null }));
      try {
        await queue.run(() => petsApi.adopt(target, pet));
        return pet;
      } catch (error) {
        if (mine === session) {
          set((state) => ({
            pets: state.pets.filter((row) => row.id !== pet.id),
            notice: syncMessage(error, pet.name + ' couldn’t move in.'),
          }));
        }
        return null;
      }
    },

    renamePet(id, input) {
      const pet = find(id);
      const name = cleanName(input);
      if (!pet || !name) return false;
      if (name !== pet.name) edit(pet, { name }, (target) => petsApi.update(target, id, { name }));
      return true;
    },

    customizePet(id, variant) {
      const pet = find(id);
      if (!pet || !speciesInfo(pet.species).coats.some((coat) => coat.id === variant)) return false;
      if (variant !== pet.variant) {
        edit(pet, { variant }, (target) => petsApi.update(target, id, { variant }));
      }
      return true;
    },

    removePet(id) {
      const pet = find(id);
      if (!pet) return;
      const mine = session;
      const target = scope;
      revision++;
      set((state) => ({ pets: state.pets.filter((row) => row.id !== id), notice: null }));
      void queue.run(() => petsApi.remove(target, id)).catch((error) => {
        if (mine !== session) return;
        set((state) => ({
          pets: [...state.pets, pet],
          notice: syncMessage(error, pet.name + ' is still here.'),
        }));
      });
    },

    petInteraction(id, at) {
      const pet = find(id);
      if (!pet) return null;
      const patch = {
        ...pettedPatch(pet),
        ...(at && { x: Math.round(at.x * 100) / 100, y: Math.round(at.y * 100) / 100 }),
      };
      edit(pet, patch, (target) => petsApi.boost(target, id, patch));
      return { ...pet, ...patch };
    },

    callPet(id, { x, y }) {
      if (find(id)) set({ call: { petId: id, x, y, id: ++calls } });
    },

    killPet(id) {
      if (find(id)) set({ reaperTrigger: { petId: id, id: ++reaperTriggers } });
    },

    triggerReaperForTest(id) {
      get().killPet(id);
    },

    setVitals: (id, { mood, energy }) =>
      set((state) => ({ pets: patchRow(state.pets, id, { mood, energy: Math.round(energy) }) })),

    setNotice: (notice) => set({ notice }),

    reset() {
      session++;
      scope = NO_SCOPE;
      queue = createSyncQueue();
      set(initialState());
    },
  };
});
