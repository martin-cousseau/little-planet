import { withFurniture, type Placed } from '@/features/build/placement';
import { createPetDeathMachine, PET_DEATH_TIMINGS, type PetDeathMachine } from '@/features/pets/petDeath';
import { isPetNeglectedToDeath } from '@/features/pets/petLife';
import type { PetCall, ReaperTrigger } from '@/features/pets/petStore';
import { findCoat } from '@/features/pets/species';
import type { Pet } from '@/lib/supabase/client';
import type { WorldPoint } from './isoMath';
import type { WalkGrid } from './pathfinding';
import {
  applyPetCall,
  applyPetPat,
  createPetAiState,
  freezePetForDeath,
  stepPetAi,
  toPetEntity,
  type PetAiState,
  type PetPlayerRef,
} from './petAi';
import type { PetDeathStage, PetEntity, PetMood, PetPalette } from './types';

/** How often drifting energy is synced back to Zustand (for PetsDrawer). */
export const VITALS_SYNC_INTERVAL_MS = 5000;
/** Keep heartBurstAtMs on PetEntity slightly past the 1.3s canvas animation before pruning. */
const HEART_BURST_RETENTION_MS = 1400;

interface PetRuntime {
  state: PetAiState;
  lastPettedAt: string | null;
  heartBurstAtMs?: number;
  lastVitalsSyncMs: number;
}

export interface PetSimulationOptions {
  baseGrid: WalkGrid;
  onRemovePet: (petId: string) => void;
  onSyncVitals: (petId: string, vitals: { mood: PetMood; energy: number }) => void;
  onDeathStagesChange?: (stages: Record<string, PetDeathStage>) => void;
  initialCallId?: number;
  initialReaperId?: number;
}

export interface PetSimulationFrameInput {
  dtSeconds: number;
  nowMs: number;
  wallNowMs: number;
  players: readonly PetPlayerRef[];
  placements: readonly Placed[];
  pets: readonly Pet[];
  call: PetCall | null;
  reaperTrigger: ReaperTrigger | null;
}

function stageLocalElapsedMs(stage: PetDeathStage, totalElapsedMs: number): number {
  if (stage === 'lightning') return Math.max(0, totalElapsedMs);
  if (stage === 'reaper') return Math.max(0, totalElapsedMs - PET_DEATH_TIMINGS.lightningEndMs);
  if (stage === 'portal_descent') return Math.max(0, totalElapsedMs - PET_DEATH_TIMINGS.reaperEndMs);
  return 0;
}

function resolveCoatPalette(pet: Pick<Pet, 'species' | 'variant'>): PetPalette {
  const coat = findCoat(pet.species, pet.variant);
  return {
    fur: coat.base,
    shade: coat.shade,
    bib: coat.light,
    accent: coat.accent,
  };
}

/**
 * Persistent single-RAF simulation controller for all engine-native pets.
 * Owned by `WorldStage` (never reset on React re-renders) and stepped right beside
 * the local player & `OfflinePartnerAi`, outputting `PetEntity[]` for `IsoRenderer`.
 */
export class PetSimulationController {
  private readonly baseGrid: WalkGrid;
  private lastPlacementsRef: readonly Placed[] | null = null;
  private effectiveGrid: WalkGrid;
  private readonly runtimes = new Map<string, PetRuntime>();
  private readonly deathTotalElapsedMs = new Map<string, number>();
  private readonly deathMachine: PetDeathMachine;
  private handledCallId: number | undefined;
  private handledReaperId: number | undefined;

  constructor(private readonly options: PetSimulationOptions) {
    this.baseGrid = options.baseGrid;
    this.effectiveGrid = options.baseGrid;
    this.handledCallId = options.initialCallId;
    this.handledReaperId = options.initialReaperId;
    this.deathMachine = createPetDeathMachine((petId) => {
      options.onRemovePet(petId);
    });
  }

  getPetPosition(petId: string): WorldPoint | null {
    const runtime = this.runtimes.get(petId);
    return runtime ? { ...runtime.state.position } : null;
  }

  isDying(petId: string): boolean {
    return this.deathMachine.isDying(petId);
  }

  getDeathSnapshot(): Record<string, PetDeathStage> {
    return this.deathMachine.getSnapshot();
  }

  step(input: PetSimulationFrameInput): PetEntity[] {
    const { dtSeconds, nowMs, wallNowMs, players, placements, pets, call, reaperTrigger } = input;

    // Fast path: 0 pets and nothing active to clean up.
    if (pets.length === 0 && this.runtimes.size === 0 && this.deathTotalElapsedMs.size === 0) {
      this.handledCallId = call?.id;
      this.handledReaperId = reaperTrigger?.id;
      return [];
    }

    // Recompute furniture-aware walk grid ONLY when the Zustand placements reference changes.
    if (placements !== this.lastPlacementsRef) {
      this.lastPlacementsRef = placements;
      this.effectiveGrid = placements.length === 0 ? this.baseGrid : withFurniture(this.baseGrid, placements);
    }

    let deathChanged = false;

    // Prune runtimes for pets removed from the store.
    if (this.runtimes.size > 0) {
      const presentIds = new Set(pets.map((p) => p.id));
      for (const id of this.runtimes.keys()) {
        if (!presentIds.has(id)) {
          this.runtimes.delete(id);
          if (this.deathMachine.isDying(id)) {
            this.deathMachine.cancel(id);
            deathChanged = true;
          }
          this.deathTotalElapsedMs.delete(id);
        }
      }
    }

    // Dev/test reaper trigger hook.
    if (reaperTrigger && reaperTrigger.id !== this.handledReaperId) {
      this.handledReaperId = reaperTrigger.id;
      if (pets.some((p) => p.id === reaperTrigger.petId) && !this.deathMachine.isDying(reaperTrigger.petId)) {
        this.deathMachine.start(reaperTrigger.petId);
        this.deathTotalElapsedMs.set(reaperTrigger.petId, 0);
        deathChanged = true;
      }
    }

    const dt = Math.max(0, dtSeconds);
    const dtMs = dt * 1000;

    for (const pet of pets) {
      let runtime = this.runtimes.get(pet.id);
      if (!runtime) {
        const state = createPetAiState(
          {
            id: pet.id,
            species: pet.species,
            x: pet.x,
            y: pet.y,
            mood: pet.mood,
            energy: pet.energy,
          },
          this.effectiveGrid,
        );
        runtime = {
          state,
          lastPettedAt: pet.last_petted_at,
          lastVitalsSyncMs: nowMs,
        };
        this.runtimes.set(pet.id, runtime);
      }

      // Trigger silent neglect death when life reaches 0%.
      if (!this.deathMachine.isDying(pet.id) && isPetNeglectedToDeath(pet, wallNowMs)) {
        this.deathMachine.start(pet.id);
        this.deathTotalElapsedMs.set(pet.id, 0);
        deathChanged = true;
      }

      if (this.deathMachine.isDying(pet.id)) {
        if (runtime.state.routineState !== 'dying') {
          runtime.state = freezePetForDeath(runtime.state);
        }
        // Horizontal coordinates stay frozen; airborne owls/bunnies settle to groundZ over 0.15s.
        runtime.state = stepPetAi(runtime.state, dt, { grid: this.effectiveGrid, players });
      } else {
        // React to pats initiated from canvas tap, PetsDrawer button, or partner sync.
        if (pet.last_petted_at && pet.last_petted_at !== runtime.lastPettedAt) {
          runtime.state = applyPetPat(runtime.state, pet.energy);
          runtime.heartBurstAtMs = nowMs;
        }
        runtime.lastPettedAt = pet.last_petted_at;

        // React to call-over command.
        if (call && call.id !== this.handledCallId && call.petId === pet.id) {
          runtime.state = applyPetCall(runtime.state, this.effectiveGrid, { x: call.x, y: call.y });
        }

        // Advance species-specific deterministic state machine.
        runtime.state = stepPetAi(runtime.state, dt, { grid: this.effectiveGrid, players });

        // Throttled vitals sync back to store (only updates PetsDrawer when open).
        const moodChanged = runtime.state.mood !== pet.mood;
        const energyDrifted =
          Math.round(runtime.state.energy) !== pet.energy &&
          nowMs - runtime.lastVitalsSyncMs >= VITALS_SYNC_INTERVAL_MS;
        if (moodChanged || energyDrifted) {
          runtime.lastVitalsSyncMs = nowMs;
          this.options.onSyncVitals(pet.id, {
            mood: runtime.state.mood,
            energy: runtime.state.energy,
          });
        }
      }
    }

    this.handledCallId = call?.id;

    // Advance death sequence timers; invokes onRemovePet exactly once when a pet reaches 'gone'.
    const stepped = this.deathMachine.step(dtMs);
    const completedSet = new Set(stepped.completedIds);
    for (const [petId, total] of this.deathTotalElapsedMs.entries()) {
      if (completedSet.has(petId) || !this.deathMachine.isDying(petId)) {
        this.deathTotalElapsedMs.delete(petId);
        this.runtimes.delete(petId);
      } else {
        this.deathTotalElapsedMs.set(petId, total + dtMs);
      }
    }

    if (stepped.changed || deathChanged) {
      this.options.onDeathStagesChange?.(this.deathMachine.getSnapshot());
    }

    // Project active pets into engine PetEntity[] (metadata updates apply in-place without resetting AI).
    const entities: PetEntity[] = [];
    for (const pet of pets) {
      if (completedSet.has(pet.id)) continue;
      const runtime = this.runtimes.get(pet.id);
      if (!runtime) continue;

      if (runtime.heartBurstAtMs !== undefined && nowMs - runtime.heartBurstAtMs > HEART_BURST_RETENTION_MS) {
        runtime.heartBurstAtMs = undefined;
      }

      const stage = this.deathMachine.getStage(pet.id);
      const totalElapsed = this.deathTotalElapsedMs.get(pet.id) ?? 0;

      entities.push(
        toPetEntity(runtime.state, {
          name: pet.name,
          variant: pet.variant,
          palette: resolveCoatPalette(pet),
          heartBurstAtMs: runtime.heartBurstAtMs,
          deathStage: stage === 'alive' ? undefined : stage,
          deathElapsedMs: stage === 'alive' ? undefined : stageLocalElapsedMs(stage, totalElapsed),
        }),
      );
    }

    return entities;
  }

  destroy(): void {
    this.runtimes.clear();
    this.deathTotalElapsedMs.clear();
    this.deathMachine.clear();
    this.lastPlacementsRef = null;
  }
}
