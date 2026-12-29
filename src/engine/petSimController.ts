import { withFurniture, type Placed } from '@/features/build/placement';
import { createPetDeathMachine, PET_DEATH_TIMINGS, type PetDeathMachine } from '@/features/pets/petDeath';
import { isPetNeglectedToDeath } from '@/features/pets/petLife';
import type { ActiveDeathRecord, PetCall, ReaperTrigger } from '@/features/pets/petStore';
import type { Pet } from '@/lib/supabase/client';
import type { WorldPoint } from './isoMath';
import type { WalkGrid } from './pathfinding';
import {
  applyPetCall,
  applyPetPat,
  createPetAiState,
  followPerch,
  freezePetForDeath,
  stepPetAi,
  toPetEntity,
  unfreezePetFromDeath,
  type PetAiState,
  type PetAnchorPoint,
  type PetPlayerRef,
} from './petAi';
import { resolvePetCoat } from './petPalettes';
import type { PetDeathStage, PetEntity, PetMood, PetSpecies } from './types';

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

export type PetSoundEventKind = 'pet' | 'call';

export interface PetSoundEvent {
  petId: string;
  species: PetSpecies;
  kind: PetSoundEventKind;
  position: WorldPoint;
  nowMs: number;
}

/** What pets know of the room. */
export interface PetRoom {
  /** Without furniture. */
  baseGrid: WalkGrid;
  /** Favorite spots and perches. */
  anchors: readonly PetAnchorPoint[];
}

export interface PetSimulationOptions extends PetRoom {
  onRemovePet: (petId: string) => void;
  /** Called once when a death sequence finishes; falls back to `onRemovePet` if omitted. */
  onCompleteDeath?: (petId: string) => void;
  /** Called once per neglected pet to ask Postgres `begin_pet_death('neglect')` instead of starting locally. */
  onClaimNeglect?: (petId: string, position: WorldPoint) => void;
  onSyncVitals: (petId: string, vitals: { mood: PetMood; energy: number }) => void;
  onDeathStagesChange?: (stages: Record<string, PetDeathStage>) => void;
  /** Optional audio hook for care events (pat / call-over); keeps engine audio-free. */
  onPetSound?: (event: PetSoundEvent) => void;
  initialCallId?: number;
  initialReaperId?: number;
}

export interface PetSimulationFrameInput {
  dtSeconds: number;
  nowMs: number;
  wallNowMs: number;
  /** Server-calibrated Unix timestamp in ms; defaults to `wallNowMs`. */
  serverNowMs?: number;
  players: readonly PetPlayerRef[];
  placements: readonly Placed[];
  pets: readonly Pet[];
  /** Authoritative & hint synchronized deaths tracked by `petStore`. */
  activeDeaths?: Readonly<Record<string, ActiveDeathRecord>>;
  call: PetCall | null;
  reaperTrigger: ReaperTrigger | null;
}

function stageLocalElapsedMs(stage: PetDeathStage, totalElapsedMs: number): number {
  if (stage === 'lightning') return Math.max(0, totalElapsedMs);
  if (stage === 'reaper') return Math.max(0, totalElapsedMs - PET_DEATH_TIMINGS.lightningEndMs);
  if (stage === 'portal_descent') return Math.max(0, totalElapsedMs - PET_DEATH_TIMINGS.reaperEndMs);
  return 0;
}

/**
 * Persistent single-RAF simulation controller for all engine-native pets.
 * Owned by `WorldStage` (never reset on React re-renders) and stepped right beside
 * the local player & `OfflinePartnerAi`, outputting `PetEntity[]` for `IsoRenderer`.
 */
export class PetSimulationController {
  private room: PetRoom;
  private lastPlacementsRef: readonly Placed[] | null = null;
  private effectiveGrid: WalkGrid;
  private readonly runtimes = new Map<string, PetRuntime>();
  private readonly syncedDeathIds = new Set<string>();
  private readonly syncedDeathCoords = new Map<string, { x: number; y: number }>();
  private readonly neglectClaimedPettedAt = new Map<string, string | null>();
  private readonly deathMachine: PetDeathMachine;
  private handledCallId: number | undefined;
  private handledReaperId: number | undefined;

  constructor(private readonly options: PetSimulationOptions) {
    this.room = { baseGrid: options.baseGrid, anchors: options.anchors };
    this.effectiveGrid = options.baseGrid;
    this.handledCallId = options.initialCallId;
    this.handledReaperId = options.initialReaperId;
    this.deathMachine = createPetDeathMachine((petId) => {
      this.syncedDeathIds.delete(petId);
      this.syncedDeathCoords.delete(petId);
      this.neglectClaimedPettedAt.delete(petId);
      if (options.onCompleteDeath) {
        options.onCompleteDeath(petId);
      } else {
        options.onRemovePet(petId);
      }
    });
  }

  /** The room has been rearranged. Every pet stays who it is, and walks or flies out of the way. */
  setRoom({ baseGrid, anchors }: PetRoom): void {
    this.room = { baseGrid, anchors };
    // The next step works out the grid again.
    this.lastPlacementsRef = null;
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
    const {
      dtSeconds,
      nowMs,
      wallNowMs,
      players,
      placements,
      pets,
      call,
      reaperTrigger,
    } = input;
    const effectiveServerNowMs = input.serverNowMs ?? wallNowMs;
    const activeDeaths = input.activeDeaths ?? {};

    // Fast path: 0 pets and nothing active to clean up.
    if (
      pets.length === 0 &&
      this.runtimes.size === 0 &&
      this.syncedDeathIds.size === 0 &&
      Object.keys(this.deathMachine.getSnapshot()).length === 0
    ) {
      this.handledCallId = call?.id;
      this.handledReaperId = reaperTrigger?.id;
      return [];
    }

    const { baseGrid, anchors } = this.room;
    // Recompute furniture-aware walk grid ONLY when the room or the Zustand placements reference changes.
    if (placements !== this.lastPlacementsRef) {
      this.lastPlacementsRef = placements;
      this.effectiveGrid = placements.length === 0 ? baseGrid : withFurniture(baseGrid, placements);
      for (const runtime of this.runtimes.values()) {
        runtime.state = followPerch(runtime.state, this.effectiveGrid, anchors);
      }
    }

    let deathChanged = false;
    const completedSet = new Set<string>();

    // Prune runtimes for pets removed from the store.
    if (this.runtimes.size > 0) {
      const presentIds = new Set(pets.map((p) => p.id));
      for (const id of this.runtimes.keys()) {
        if (!presentIds.has(id)) {
          this.runtimes.delete(id);
          this.syncedDeathIds.delete(id);
          this.syncedDeathCoords.delete(id);
          this.neglectClaimedPettedAt.delete(id);
          if (this.deathMachine.isDying(id)) {
            this.deathMachine.cancel(id);
            deathChanged = true;
          }
        }
      }
    }

    // Cancel any unconfirmed broadcast death hints that were rejected on DB verification.
    for (const id of [...this.syncedDeathIds]) {
      if (!(id in activeDeaths)) {
        this.syncedDeathIds.delete(id);
        this.syncedDeathCoords.delete(id);
        if (this.deathMachine.isDying(id)) {
          this.deathMachine.cancel(id);
          deathChanged = true;
        }
        const runtime = this.runtimes.get(id);
        if (runtime && runtime.state.routineState === 'dying') {
          runtime.state = unfreezePetFromDeath(runtime.state, this.effectiveGrid);
        }
      }
    }

    // Ensure runtimes exist for all present pets before processing death triggers.
    for (const pet of pets) {
      if (!this.runtimes.has(pet.id)) {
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
          anchors,
        );
        this.runtimes.set(pet.id, {
          state,
          lastPettedAt: pet.last_petted_at,
          lastVitalsSyncMs: nowMs,
        });
      }
    }

    // Apply synchronized activeDeaths (from begin_pet_death, broadcast hint, or Postgres UPDATE).
    for (const [petId, record] of Object.entries(activeDeaths)) {
      const runtime = this.runtimes.get(petId);
      if (!runtime) continue;

      if (!this.deathMachine.isDying(petId)) {
        const initialElapsedMs = Math.max(0, effectiveServerNowMs - record.dyingAtMs);
        runtime.state = freezePetForDeath(runtime.state, {
          x: record.tileX,
          y: record.tileY,
          grid: this.effectiveGrid,
          anchors,
        });
        this.syncedDeathIds.add(petId);
        this.syncedDeathCoords.set(petId, { x: record.tileX, y: record.tileY });
        const started = this.deathMachine.start(petId, {
          initialElapsedMs,
          startedAtServerMs: record.dyingAtMs,
        });
        if (started.stage === 'gone') {
          completedSet.add(petId);
          this.runtimes.delete(petId);
        }
        deathChanged = true;
      } else if (this.syncedDeathIds.has(petId)) {
        const prevCoords = this.syncedDeathCoords.get(petId);
        if (
          !prevCoords ||
          prevCoords.x !== record.tileX ||
          prevCoords.y !== record.tileY
        ) {
          runtime.state = freezePetForDeath(runtime.state, {
            x: record.tileX,
            y: record.tileY,
            grid: this.effectiveGrid,
            anchors,
          });
          this.syncedDeathCoords.set(petId, { x: record.tileX, y: record.tileY });
        }
      }
    }

    // Dev/test & offline reaper trigger hook.
    if (reaperTrigger && reaperTrigger.id !== this.handledReaperId) {
      this.handledReaperId = reaperTrigger.id;
      if (pets.some((p) => p.id === reaperTrigger.petId) && !this.deathMachine.isDying(reaperTrigger.petId)) {
        this.deathMachine.start(reaperTrigger.petId);
        deathChanged = true;
      }
    }

    const dt = Math.max(0, dtSeconds);
    const dtMs = dt * 1000;

    for (const pet of pets) {
      if (completedSet.has(pet.id)) continue;
      const runtime = this.runtimes.get(pet.id);
      if (!runtime) continue;

      // Silent neglect check when life reaches 0%.
      if (!this.deathMachine.isDying(pet.id)) {
        if (isPetNeglectedToDeath(pet, effectiveServerNowMs)) {
          if (this.options.onClaimNeglect) {
            const alreadyClaimed =
              this.neglectClaimedPettedAt.has(pet.id) &&
              this.neglectClaimedPettedAt.get(pet.id) === pet.last_petted_at;
            if (!alreadyClaimed) {
              this.neglectClaimedPettedAt.set(pet.id, pet.last_petted_at);
              this.options.onClaimNeglect(pet.id, { ...runtime.state.position });
            }
          } else {
            this.deathMachine.start(pet.id);
            deathChanged = true;
          }
        } else {
          this.neglectClaimedPettedAt.delete(pet.id);
        }
      }

      if (this.deathMachine.isDying(pet.id)) {
        if (runtime.state.routineState !== 'dying') {
          runtime.state = freezePetForDeath(runtime.state);
        }
        // Horizontal coordinates stay frozen; airborne owls/bunnies settle to groundZ over 0.15s.
        runtime.state = stepPetAi(runtime.state, dt, { grid: this.effectiveGrid, players, anchors });
      } else {
        // React to pats initiated from canvas tap, PetsDrawer button, or partner sync.
        if (pet.last_petted_at && pet.last_petted_at !== runtime.lastPettedAt) {
          runtime.state = applyPetPat(runtime.state, pet.energy);
          runtime.heartBurstAtMs = nowMs;
          this.options.onPetSound?.({
            petId: pet.id,
            species: pet.species,
            kind: 'pet',
            position: { ...runtime.state.position },
            nowMs,
          });
        }
        runtime.lastPettedAt = pet.last_petted_at;

        // React to call-over command.
        if (call && call.id !== this.handledCallId && call.petId === pet.id) {
          runtime.state = applyPetCall(runtime.state, this.effectiveGrid, {
            x: call.x, y: call.y,
            // Whoever calls from below the loft wants the pet down there.
            z: players.find(player => Math.hypot(player.position.x - call.x, player.position.y - call.y) < 1)?.position.z,
          });
          this.options.onPetSound?.({
            petId: pet.id,
            species: pet.species,
            kind: 'call',
            position: { ...runtime.state.position },
            nowMs,
          });
        }

        // Advance species-specific deterministic state machine.
        runtime.state = stepPetAi(runtime.state, dt, { grid: this.effectiveGrid, players, anchors });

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

    // Advance death sequence timers (with wall-clock catch-up for server-synced deaths).
    const stepped = this.deathMachine.step(dtMs, effectiveServerNowMs);
    for (const petId of stepped.completedIds) {
      completedSet.add(petId);
      this.runtimes.delete(petId);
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
      const totalElapsed = this.deathMachine.getElapsedMs(pet.id);
      const coat = resolvePetCoat(pet.species, pet.variant);

      entities.push(
        toPetEntity(runtime.state, {
          name: pet.name,
          variant: coat.id,
          palette: coat.procedural,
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
    this.syncedDeathIds.clear();
    this.syncedDeathCoords.clear();
    this.neglectClaimedPettedAt.clear();
    this.deathMachine.clear();
    this.lastPlacementsRef = null;
  }
}
