import { create } from 'zustand';
import { resolvePetCoat, resolvePetCoatStrict } from '@/engine/petPalettes';
import {
  normalizePetRow,
  RequestError,
  type BeginPetDeathResult,
  type Pet,
  type PetDeathReason,
  type PetMood,
  type PetSpecies,
} from '@/lib/supabase/client';
import { petsApi, pettedPatch, type FeatureScope } from '@/lib/supabase/features';
import { createSyncQueue, LOCAL_OWNER, newId, patchRow, revertRow, syncMessage } from '../shared/sync';
import { PET_DEATH_TIMINGS } from './petDeath';
import {
  ServerClock,
  type PetCalledBroadcastPayload,
  type PetDyingBroadcastPayload,
  type PetPattedBroadcastPayload,
  type PetRealtimeSender,
} from './petRealtime';
import { speciesInfo } from './species';

export const PET_NAME_MAX = 24;
/** Next to the Botanical Planter Bench. Same as the column defaults. */
export const PET_HOME = { x: 23.6, y: 17.8 };

/** How long a finished/deleted pet ID stays tombstoned so stale refreshes cannot resurrect it. */
export const PET_TOMBSTONE_TTL_MS = 60_000;
/** Delay before verifying an unconfirmed `pet_dying` broadcast hint against Postgres (Addendum 6.2.1). */
export const BROADCAST_DEATH_CONFIRM_MS = 1500;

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

export interface ActiveDeathRecord {
  petId: string;
  /** Server-authoritative Unix ms timestamp when death began. */
  dyingAtMs: number;
  tileX: number;
  tileY: number;
  reason: PetDeathReason;
  killedBy: string | null;
  seq: number;
  /** True once confirmed by begin_pet_death RPC, postgres_changes UPDATE, or DB row read. */
  confirmed: boolean;
  /** True once postgres_changes DELETE or DB omission confirmed the row is already deleted. */
  serverDeleted: boolean;
}

export interface HydratePetsOptions {
  /** When true, runs `sweep_stale_pet_deaths` before loading rows (used on app load). */
  sweepStale?: boolean;
}

interface PetState {
  pets: Pet[];
  activeDeaths: Record<string, ActiveDeathRecord>;
  /** The latest call. The layer that moves the pets acts on it. */
  call: PetCall | null;
  /** Local/offline fallback trigger for the Lightning + Grim Reaper death sequence. */
  reaperTrigger: ReaperTrigger | null;
  notice: string | null;
}

interface PetActions {
  hydrate: (scope: FeatureScope, options?: HydratePetsOptions) => Promise<void>;
  /** Reconciles remote rows per-pet without discarding concurrent local edits. */
  refresh: () => Promise<void>;
  /** Sweeps abandoned dying rows (>12s), calibrates server clock, then refreshes. */
  sweepStaleAndRefresh: () => Promise<void>;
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
  /** Starts a server-synchronized death (or local reaper sequence offline). */
  killPet: (id: string, at?: { x: number; y: number }) => Promise<void>;
  /** Asks the server to verify 36h neglect before starting death; heals pet on `not_neglected`. */
  claimNeglectDeath: (id: string, at?: { x: number; y: number }) => Promise<void>;
  /** Invoked when the 5.5s death animation completes: removes pet locally and finalizes on server. */
  completePetDeath: (id: string) => void;
  /** Dev/test hook: triggers the Lightning + Grim Reaper death sequence on a pet. */
  triggerReaperForTest: (id: string) => void;
  /** Mood and energy as they drift while roaming. Stays on this device. */
  setVitals: (id: string, vitals: { mood: PetMood; energy: number }) => void;
  /** Realtime inbound handlers. */
  applyRemoteInsert: (pet: Pet) => void;
  applyRemoteUpdate: (pet: Pet) => void;
  applyRemoteDelete: (petId: string) => void;
  applyBroadcastDeathHint: (payload: PetDyingBroadcastPayload) => void;
  applyRemoteCall: (payload: PetCalledBroadcastPayload) => void;
  applyRemotePat: (payload: PetPattedBroadcastPayload) => void;
  /** Transport & engine bindings. */
  attachRealtime: (sender: PetRealtimeSender | null) => void;
  registerPositionReader: (reader: ((id: string) => { x: number; y: number } | null) | null) => void;
  registerPetInteractionHook: (hook: ((petId: string, eventId: string) => void) | null) => void;
  getServerNowMs: () => number;
  isPetDying: (id: string) => boolean;
  setNotice: (notice: string | null) => void;
  reset: () => void;
}

export type PetStore = PetState & PetActions;

export interface PetStoreDeps {
  api?: typeof petsApi;
  newPetId?: () => string;
  now?: () => number;
  broadcastConfirmDelayMs?: number;
}

interface PendingFieldEntry {
  value: unknown;
  count: number;
  seq: number;
}

interface PendingPetWrite {
  inFlightInsert: boolean;
  insertSeq: number;
  fields: Map<keyof Pet, PendingFieldEntry>;
}

const initialState = (): PetState => ({
  pets: [],
  activeDeaths: {},
  call: null,
  reaperTrigger: null,
  notice: null,
});

function cleanName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').slice(0, PET_NAME_MAX).trim();
}

function roundCoord(value: number): number {
  return Math.round(value * 100) / 100;
}

export function createPetStore(deps: PetStoreDeps = {}) {
  const api = deps.api ?? petsApi;
  const newPetId = deps.newPetId ?? newId;
  const localNow = deps.now ?? (() => Date.now());
  const broadcastConfirmDelayMs = deps.broadcastConfirmDelayMs ?? BROADCAST_DEATH_CONFIRM_MS;

  return create<PetStore>()((set, get) => {
    let scope = NO_SCOPE;
    let queue = createSyncQueue();
    let session = 0;
    let writeSeq = 0;
    let calls = 0;
    let patSeq = 0;
    let reaperTriggers = 0;
    const serverClock = new ServerClock(localNow);
    let realtimeSender: PetRealtimeSender | null = null;
    let positionReader: ((id: string) => { x: number; y: number } | null) | null = null;
    let petInteractionHook: ((petId: string, eventId: string) => void) | null = null;

    const pendingWrites = new Map<string, PendingPetWrite>();
    const tombstones = new Map<string, number>();
    const killInFlight = new Set<string>();
    const neglectClaimInFlight = new Set<string>();
    const finalizingInFlight = new Set<string>();
    const confirmTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const finalizeRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();

    const isLive = () => Boolean(scope.spaceId && scope.userId);
    const find = (id: string) => get().pets.find((pet) => pet.id === id);

    function isDyingId(id: string): boolean {
      const state = get();
      const pet = state.pets.find((row) => row.id === id);
      return Boolean(pet?.dying_at || state.activeDeaths[id]);
    }

    function clearTimerMap(map: Map<string, ReturnType<typeof setTimeout>>): void {
      for (const timer of map.values()) clearTimeout(timer);
      map.clear();
    }

    function cancelConfirmTimer(petId: string): void {
      const timer = confirmTimers.get(petId);
      if (timer !== undefined) {
        clearTimeout(timer);
        confirmTimers.delete(petId);
      }
    }

    function clearAllInternalState(): void {
      clearTimerMap(confirmTimers);
      clearTimerMap(finalizeRetryTimers);
      pendingWrites.clear();
      tombstones.clear();
      killInFlight.clear();
      neglectClaimInFlight.clear();
      finalizingInFlight.clear();
      serverClock.reset();
    }

    function pruneTombstones(): void {
      const now = localNow();
      for (const [id, expiresAt] of tombstones.entries()) {
        if (expiresAt <= now) tombstones.delete(id);
      }
    }

    function addTombstone(petId: string): void {
      tombstones.set(petId, localNow() + PET_TOMBSTONE_TTL_MS);
    }

    function isTombstoned(petId: string): boolean {
      const expiresAt = tombstones.get(petId);
      if (expiresAt === undefined) return false;
      if (expiresAt <= localNow()) {
        tombstones.delete(petId);
        return false;
      }
      return true;
    }

    function ensurePendingEntry(petId: string): PendingPetWrite {
      let entry = pendingWrites.get(petId);
      if (!entry) {
        entry = { inFlightInsert: false, insertSeq: 0, fields: new Map() };
        pendingWrites.set(petId, entry);
      }
      return entry;
    }

    function markPendingInsert(petId: string): number {
      const seq = ++writeSeq;
      const entry = ensurePendingEntry(petId);
      entry.inFlightInsert = true;
      entry.insertSeq = seq;
      return seq;
    }

    function clearPendingInsert(petId: string): void {
      const entry = pendingWrites.get(petId);
      if (!entry) return;
      entry.inFlightInsert = false;
    }

    function markPendingFields(petId: string, patch: Partial<Pet>): number {
      const seq = ++writeSeq;
      const entry = ensurePendingEntry(petId);
      for (const key of Object.keys(patch) as (keyof Pet)[]) {
        if (patch[key] === undefined) continue;
        const prev = entry.fields.get(key);
        entry.fields.set(key, {
          value: patch[key],
          count: (prev?.count ?? 0) + 1,
          seq,
        });
      }
      return seq;
    }

    function clearPendingFields(petId: string, patch: Partial<Pet>): void {
      const entry = pendingWrites.get(petId);
      if (!entry) return;
      for (const key of Object.keys(patch) as (keyof Pet)[]) {
        if (patch[key] === undefined) continue;
        const prev = entry.fields.get(key);
        if (!prev) continue;
        prev.count = Math.max(0, prev.count - 1);
      }
    }

    function pruneSettledWrites(settledBeforeSeq: number): void {
      for (const [petId, entry] of pendingWrites.entries()) {
        for (const [key, field] of entry.fields.entries()) {
          if (field.count === 0 && field.seq <= settledBeforeSeq) {
            entry.fields.delete(key);
          }
        }
        if (!entry.inFlightInsert && entry.insertSeq <= settledBeforeSeq && entry.fields.size === 0) {
          pendingWrites.delete(petId);
        }
      }
    }

    function reconcileLivingRow(existing: Pet | undefined, incoming: Pet, fetchStartSeq?: number): Pet {
      if (!existing) return incoming;
      const merged: Pet = { ...incoming };

      // Stale-update guard (RC-3): when both rows carry finite `updated_at` timestamps and
      // the incoming row is strictly older (e.g. a delayed WAL echo after rapid swatch clicks),
      // keep the newer local variant, name, and updated_at. Absent timestamps fall through unchanged.
      const existingUpdatedMs = existing.updated_at ? Date.parse(existing.updated_at) : -Infinity;
      const incomingUpdatedMs = incoming.updated_at ? Date.parse(incoming.updated_at) : -Infinity;
      if (
        Number.isFinite(existingUpdatedMs) &&
        Number.isFinite(incomingUpdatedMs) &&
        incomingUpdatedMs < existingUpdatedMs
      ) {
        merged.variant = existing.variant;
        merged.name = existing.name;
        merged.updated_at = existing.updated_at;
      }

      // Preserve local roaming vitals drift unless a strictly newer pat arrived.
      const incomingPatMs = incoming.last_petted_at ? Date.parse(incoming.last_petted_at) : -Infinity;
      const existingPatMs = existing.last_petted_at ? Date.parse(existing.last_petted_at) : -Infinity;

      if (incoming.last_petted_at === existing.last_petted_at) {
        merged.energy = existing.energy;
        merged.mood = existing.mood;
      } else if (Number.isFinite(existingPatMs) && (!Number.isFinite(incomingPatMs) || incomingPatMs < existingPatMs)) {
        merged.last_petted_at = existing.last_petted_at;
        merged.energy = existing.energy;
        merged.mood = existing.mood;
      }

      // Preserve any locally pending or newer-than-fetch field edits.
      const pending = pendingWrites.get(incoming.id);
      if (pending) {
        const mergedRecord = merged as Record<string, unknown>;
        for (const [key, field] of pending.fields.entries()) {
          const activePending =
            field.count > 0 || (fetchStartSeq !== undefined && field.seq > fetchStartSeq);
          if (!activePending) continue;

          if (key === 'last_petted_at') {
            const pendingPatMs = typeof field.value === 'string' ? Date.parse(field.value) : -Infinity;
            if (Number.isFinite(incomingPatMs) && Number.isFinite(pendingPatMs) && incomingPatMs > pendingPatMs) {
              continue;
            }
          }

          if (!Object.is(mergedRecord[key], field.value)) {
            mergedRecord[key] = field.value;
          }
        }
      }

      return merged;
    }

    async function finalizeDeathWithRetry(
      petId: string,
      target: FeatureScope,
      mine: number,
      attempt = 0,
    ): Promise<void> {
      if (mine !== session || !target.spaceId || !target.userId) return;
      if (finalizingInFlight.has(petId)) return;
      finalizingInFlight.add(petId);
      const reqStart = localNow();
      try {
        const res = await api.finalizeDeath(target, petId);
        const reqEnd = localNow();
        if (mine !== session || !res) return;
        serverClock.recordSample(res.server_now, reqStart, reqEnd);
        if (!res.finalized && !res.already_gone && res.remaining_ms && res.remaining_ms > 0 && attempt < 2) {
          const delayMs = Math.min(6000, res.remaining_ms + 100);
          const existingTimer = finalizeRetryTimers.get(petId);
          if (existingTimer !== undefined) clearTimeout(existingTimer);
          finalizeRetryTimers.set(
            petId,
            setTimeout(() => {
              finalizeRetryTimers.delete(petId);
              void finalizeDeathWithRetry(petId, target, mine, attempt + 1);
            }, delayMs),
          );
        }
      } catch {
        // Silent: partner or next stale sweep handles cleanup without surfacing a noisy error.
      } finally {
        finalizingInFlight.delete(petId);
      }
    }

    function applyAuthoritativeDyingPet(pet: Pet): void {
      cancelConfirmTimer(pet.id);
      if (!pet.dying_at) return;
      const dyingAtMs = Date.parse(pet.dying_at);
      if (!Number.isFinite(dyingAtMs)) return;

      const elapsedMs = Math.max(0, serverClock.nowMs() - dyingAtMs);
      if (elapsedMs >= PET_DEATH_TIMINGS.totalDurationMs || isTombstoned(pet.id)) {
        addTombstone(pet.id);
        pendingWrites.delete(pet.id);
        set((state) => {
          const nextDeaths = { ...state.activeDeaths };
          delete nextDeaths[pet.id];
          return {
            pets: state.pets.filter((row) => row.id !== pet.id),
            activeDeaths: nextDeaths,
          };
        });
        if (isLive()) {
          void finalizeDeathWithRetry(pet.id, scope, session);
        }
        return;
      }

      pendingWrites.delete(pet.id);
      const tileX = pet.death_x ?? pet.x;
      const tileY = pet.death_y ?? pet.y;
      const reason: PetDeathReason = pet.death_reason ?? 'killed';
      const seq = pet.death_seq ?? 0;

      set((state) => {
        const prevDeath = state.activeDeaths[pet.id];
        const nextRecord: ActiveDeathRecord = {
          petId: pet.id,
          dyingAtMs,
          tileX,
          tileY,
          reason,
          killedBy: pet.killed_by,
          seq,
          confirmed: true,
          serverDeleted: prevDeath?.serverDeleted ?? false,
        };
        const exists = state.pets.some((row) => row.id === pet.id);
        const nextPets = exists
          ? state.pets.map((row) => (row.id === pet.id ? pet : row))
          : [...state.pets, pet];
        return {
          pets: nextPets,
          activeDeaths: {
            ...state.activeDeaths,
            [pet.id]: nextRecord,
          },
        };
      });
    }

    function applyClaimedDeathResult(res: BeginPetDeathResult): PetDyingBroadcastPayload | null {
      if (!res.dying_at) return null;
      const existing = find(res.pet_id);
      const tileX = res.death_x ?? existing?.x ?? PET_HOME.x;
      const tileY = res.death_y ?? existing?.y ?? PET_HOME.y;
      const reason: PetDeathReason = res.death_reason ?? 'killed';
      const seq = res.death_seq ?? 0;

      const dyingPet: Pet = existing
        ? {
            ...existing,
            dying_at: res.dying_at,
            death_reason: reason,
            killed_by: res.killed_by,
            death_x: tileX,
            death_y: tileY,
            death_seq: seq,
          }
        : normalizePetRow({
            id: res.pet_id,
            space_id: res.space_id,
            world_id: res.world_id,
            species: res.species,
            species_id: res.species,
            name: res.name,
            x: tileX,
            y: tileY,
            last_petted_at: res.last_petted_at,
            dying_at: res.dying_at,
            death_reason: reason,
            killed_by: res.killed_by,
            death_x: tileX,
            death_y: tileY,
            death_seq: seq,
          });

      applyAuthoritativeDyingPet(dyingPet);

      return {
        petId: res.pet_id,
        spaceId: res.space_id || scope.spaceId || '',
        worldId: res.world_id ?? existing?.world_id ?? scope.worldId ?? null,
        species: res.species,
        name: res.name || existing?.name || '',
        tileX,
        tileY,
        dyingAt: res.dying_at,
        reason,
        killedBy: res.killed_by,
        seq,
      };
    }

    async function confirmBroadcastDeathHint(
      petId: string,
      target: FeatureScope,
      mine: number,
    ): Promise<void> {
      confirmTimers.delete(petId);
      if (mine !== session) return;
      const current = get().activeDeaths[petId];
      if (!current || current.confirmed) return;
      if (!target.spaceId || !target.userId) return;

      try {
        const row = await api.get(target, petId);
        if (mine !== session) return;
        const latest = get().activeDeaths[petId];
        if (!latest || latest.confirmed) return;

        if (!row) {
          // Row already deleted on server: mark serverDeleted & confirmed so active animation finishes cleanly.
          addTombstone(petId);
          set((state) => {
            const active = state.activeDeaths[petId];
            if (!active) return state;
            return {
              activeDeaths: {
                ...state.activeDeaths,
                [petId]: { ...active, confirmed: true, serverDeleted: true },
              },
            };
          });
          return;
        }

        if (row.dying_at !== null) {
          applyAuthoritativeDyingPet(row);
          return;
        }

        // Row is still alive (dying_at IS NULL): reject forged/stale broadcast hint and unfreeze!
        set((state) => {
          const nextDeaths = { ...state.activeDeaths };
          delete nextDeaths[petId];
          const existing = state.pets.find((p) => p.id === petId);
          const nextPets = existing
            ? state.pets.map((p) => (p.id === petId ? reconcileLivingRow(p, row) : p))
            : state.pets;
          return {
            pets: nextPets,
            activeDeaths: nextDeaths,
          };
        });
      } catch {
        // Transient read failure; leave state to reconnect/refresh reconciliation.
      }
    }

    function reconcileRefresh(remoteRaw: Pet[], fetchStartSeq: number): void {
      pruneTombstones();
      const currentState = get();
      const existingById = new Map(currentState.pets.map((p) => [p.id, p]));
      const remoteById = new Map<string, Pet>();
      const nextPets: Pet[] = [];
      const nextActiveDeaths: Record<string, ActiveDeathRecord> = { ...currentState.activeDeaths };
      const staleToFinalize: string[] = [];

      for (const rawRow of remoteRaw) {
        const remote = normalizePetRow(rawRow as unknown as Record<string, unknown>);
        if (isTombstoned(remote.id)) continue;

        if (remote.dying_at !== null) {
          cancelConfirmTimer(remote.id);
          const dyingAtMs = Date.parse(remote.dying_at);
          const elapsedMs = Number.isFinite(dyingAtMs)
            ? Math.max(0, serverClock.nowMs() - dyingAtMs)
            : PET_DEATH_TIMINGS.totalDurationMs;

          if (elapsedMs >= PET_DEATH_TIMINGS.totalDurationMs) {
            addTombstone(remote.id);
            pendingWrites.delete(remote.id);
            delete nextActiveDeaths[remote.id];
            staleToFinalize.push(remote.id);
            continue;
          }

          pendingWrites.delete(remote.id);
          const prevDeath = nextActiveDeaths[remote.id];
          nextActiveDeaths[remote.id] = {
            petId: remote.id,
            dyingAtMs,
            tileX: remote.death_x ?? remote.x,
            tileY: remote.death_y ?? remote.y,
            reason: remote.death_reason ?? 'killed',
            killedBy: remote.killed_by,
            seq: remote.death_seq ?? 0,
            confirmed: true,
            serverDeleted: prevDeath?.serverDeleted ?? false,
          };
          remoteById.set(remote.id, remote);
          nextPets.push(remote);
          continue;
        }

        remoteById.set(remote.id, remote);
        const merged = reconcileLivingRow(existingById.get(remote.id), remote, fetchStartSeq);
        nextPets.push(merged);
      }

      // Preserve optimistic inserts and active death animations that aren't in the remote snapshot.
      for (const localPet of currentState.pets) {
        if (remoteById.has(localPet.id)) continue;

        const pending = pendingWrites.get(localPet.id);
        if (pending && (pending.inFlightInsert || pending.insertSeq > fetchStartSeq)) {
          nextPets.push(localPet);
          continue;
        }

        const activeDeath = nextActiveDeaths[localPet.id];
        if (activeDeath) {
          // Server already deleted the row while our animation still has time left: finish cleanly.
          addTombstone(localPet.id);
          nextActiveDeaths[localPet.id] = {
            ...activeDeath,
            confirmed: true,
            serverDeleted: true,
          };
          nextPets.push(localPet);
          continue;
        }

        pendingWrites.delete(localPet.id);
      }

      pruneSettledWrites(fetchStartSeq);
      set({ pets: nextPets, activeDeaths: nextActiveDeaths });

      if (isLive()) {
        for (const staleId of staleToFinalize) {
          void finalizeDeathWithRetry(staleId, scope, session);
        }
      }
    }

    function edit(
      before: Pet,
      patch: Partial<Pet>,
      request: (target: FeatureScope) => Promise<unknown>,
    ) {
      const mine = session;
      const target = scope;
      markPendingFields(before.id, patch);
      set((state) => ({ pets: patchRow(state.pets, before.id, patch), notice: null }));
      void queue
        .run(() => request(target))
        .then((result) => {
          if (mine !== session) return;
          clearPendingFields(before.id, patch);
          if (
            result &&
            typeof result === 'object' &&
            typeof (result as Partial<Pet>).id === 'string' &&
            (result as Partial<Pet>).id === before.id &&
            !isTombstoned(before.id) &&
            !isDyingId(before.id)
          ) {
            const returned = normalizePetRow(result as Record<string, unknown>);
            if (returned.dying_at === null) {
              set((state) => {
                const current = state.pets.find((row) => row.id === before.id);
                if (!current) return state;
                return {
                  pets: state.pets.map((row) =>
                    row.id === before.id ? reconcileLivingRow(row, returned) : row,
                  ),
                };
              });
            }
          }
        })
        .catch((error) => {
          if (mine !== session) return;
          clearPendingFields(before.id, patch);
          // Kill wins over concurrent pat/edit: suppress confusing 404 banner when pet transitioned to dying.
          if (
            error instanceof RequestError &&
            error.status === 404 &&
            (isDyingId(before.id) || isTombstoned(before.id))
          ) {
            return;
          }
          set((state) => ({
            pets: revertRow(state.pets, before.id, patch, before),
            notice: syncMessage(error, 'That change wasn’t saved.'),
          }));
        });
    }

    return {
      ...initialState(),

      async hydrate(next, options) {
        if (next.spaceId !== scope.spaceId || next.userId !== scope.userId) {
          session++;
          queue = createSyncQueue();
          clearAllInternalState();
          set(initialState());
        }
        scope = next;
        if (options?.sweepStale) {
          await get().sweepStaleAndRefresh();
        } else {
          await get().refresh();
        }
      },

      async refresh() {
        if (!scope.spaceId || !scope.userId) return;
        const mine = session;
        const target = scope;
        await queue.idle();
        if (mine !== session) return;
        const fetchStartSeq = writeSeq;
        try {
          const pets = await api.list(target);
          if (mine === session) {
            reconcileRefresh(pets, fetchStartSeq);
          }
        } catch (error) {
          if (mine === session) set({ notice: syncMessage(error, 'Your pets couldn’t be loaded.') });
        }
      },

      async sweepStaleAndRefresh() {
        if (!scope.spaceId || !scope.userId) return;
        const mine = session;
        const target = scope;
        try {
          const reqStart = localNow();
          const swept = await api.sweepStaleDeaths(target);
          const reqEnd = localNow();
          if (mine !== session) return;
          if (swept) {
            serverClock.recordSample(swept.server_now, reqStart, reqEnd);
            if (swept.deleted_ids.length > 0) {
              for (const deletedId of swept.deleted_ids) {
                addTombstone(deletedId);
                cancelConfirmTimer(deletedId);
              }
              set((state) => {
                const sweptSet = new Set(swept.deleted_ids);
                const nextDeaths = { ...state.activeDeaths };
                const remainingPets: Pet[] = [];
                for (const pet of state.pets) {
                  if (!sweptSet.has(pet.id)) {
                    remainingPets.push(pet);
                    continue;
                  }
                  const active = nextDeaths[pet.id];
                  if (active) {
                    const elapsed = Math.max(0, serverClock.nowMs() - active.dyingAtMs);
                    if (elapsed < PET_DEATH_TIMINGS.totalDurationMs) {
                      nextDeaths[pet.id] = { ...active, confirmed: true, serverDeleted: true };
                      remainingPets.push(pet);
                      continue;
                    }
                    delete nextDeaths[pet.id];
                  }
                }
                return { pets: remainingPets, activeDeaths: nextDeaths };
              });
            }
          }
        } catch {
          // Non-fatal: still load rows cleanly even if sweep fails transiently.
        }
        if (mine === session) {
          await get().refresh();
        }
      },

      async adoptPet({ species, variant, name = '', x = PET_HOME.x, y = PET_HOME.y }) {
        const mine = session;
        const target = scope;
        const pet: Pet = {
          id: newPetId(),
          space_id: target.spaceId ?? LOCAL_OWNER,
          species,
          species_id: species,
          variant: resolvePetCoat(species, variant).id,
          name: cleanName(name) || speciesInfo(species).names[0],
          appearance: {},
          home_world_id: null,
          world_id: target.worldId ?? null,
          following_user_id: null,
          affection: 50,
          last_cared_at: null,
          x: roundCoord(x),
          y: roundCoord(y),
          mood: 'happy',
          energy: 80,
          last_petted_at: null,
          created_by: target.userId,
          created_at: new Date(localNow()).toISOString(),
          dying_at: null,
          death_reason: null,
          killed_by: null,
          death_x: null,
          death_y: null,
          death_seq: null,
        };
        markPendingInsert(pet.id);
        set((state) => ({ pets: [...state.pets, pet], notice: null }));
        try {
          await queue.run(() => api.adopt(target, pet));
          if (mine === session) clearPendingInsert(pet.id);
          return find(pet.id) ?? pet;
        } catch (error) {
          if (mine === session) {
            clearPendingInsert(pet.id);
            pendingWrites.delete(pet.id);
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
        if (!pet || !name || isDyingId(id)) return false;
        if (name !== pet.name) edit(pet, { name }, (target) => api.update(target, id, { name }));
        return true;
      },

      customizePet(id, variant) {
        const pet = find(id);
        const resolved = pet ? resolvePetCoatStrict(pet.species, variant) : null;
        if (!pet || isDyingId(id) || !resolved) {
          return false;
        }
        if (resolved.id !== pet.variant) {
          edit(pet, { variant: resolved.id }, (target) => api.update(target, id, { variant: resolved.id }));
        }
        return true;
      },

      removePet(id) {
        const pet = find(id);
        if (!pet) return;
        const mine = session;
        const target = scope;
        addTombstone(id);
        pendingWrites.delete(id);
        set((state) => {
          const nextDeaths = { ...state.activeDeaths };
          delete nextDeaths[id];
          return {
            pets: state.pets.filter((row) => row.id !== id),
            activeDeaths: nextDeaths,
            notice: null,
          };
        });
        void queue.run(() => api.remove(target, id)).catch((error) => {
          if (mine !== session) return;
          tombstones.delete(id);
          set((state) => ({
            pets: [...state.pets, pet],
            notice: syncMessage(error, pet.name + ' is still here.'),
          }));
        });
      },

      petInteraction(id, at) {
        const pet = find(id);
        if (!pet || isDyingId(id)) return null;
        const patch = {
          ...pettedPatch(pet, new Date(serverClock.nowMs())),
          ...(at && { x: roundCoord(at.x), y: roundCoord(at.y) }),
        };
        edit(pet, patch, (target) => api.boost(target, id, patch));
        if (patch.last_petted_at) {
          realtimeSender?.sendPetPatted({
            petId: id,
            lastPettedAt: patch.last_petted_at,
            energy: patch.energy,
            byUserId: scope.userId ?? LOCAL_OWNER,
          });
        }
        patSeq += 1;
        const patEventId = `pet-${scope.userId ?? LOCAL_OWNER}-${id}-${localNow()}-${patSeq}`;
        petInteractionHook?.(id, patEventId);
        return { ...pet, ...patch };
      },

      callPet(id, { x, y }) {
        if (!find(id) || isDyingId(id)) return;
        const nextX = roundCoord(x);
        const nextY = roundCoord(y);
        set({ call: { petId: id, x: nextX, y: nextY, id: ++calls } });
        realtimeSender?.sendPetCalled({
          petId: id,
          x: nextX,
          y: nextY,
          callerId: scope.userId ?? LOCAL_OWNER,
          sentAt: localNow(),
        });
      },

      async killPet(id, at) {
        const pet = find(id);
        if (!pet || isDyingId(id) || killInFlight.has(id)) return;

        if (!isLive()) {
          set({ reaperTrigger: { petId: id, id: ++reaperTriggers } });
          return;
        }

        const livePos = at ?? positionReader?.(id) ?? { x: pet.x, y: pet.y };
        const mine = session;
        const target = scope;
        killInFlight.add(id);
        const reqStart = localNow();
        try {
          const res = await api.beginDeath(target, id, 'killed', livePos);
          const reqEnd = localNow();
          if (mine !== session) return;
          if (!res) {
            set({ reaperTrigger: { petId: id, id: ++reaperTriggers } });
            return;
          }
          serverClock.recordSample(res.server_now, reqStart, reqEnd);
          if ((res.status === 'claimed' || res.status === 'already_dying') && res.dying_at) {
            const broadcast = applyClaimedDeathResult(res);
            if (broadcast && broadcast.spaceId) {
              realtimeSender?.sendPetDying(broadcast);
            }
          }
        } catch (error) {
          if (mine !== session) return;
          if (error instanceof RequestError && error.code === 'PET_NOT_FOUND') {
            addTombstone(id);
            if (!get().activeDeaths[id]) {
              set((state) => ({ pets: state.pets.filter((row) => row.id !== id) }));
            }
            return;
          }
          set({ notice: syncMessage(error, 'Could not start that sequence.') });
        } finally {
          killInFlight.delete(id);
        }
      },

      async claimNeglectDeath(id, at) {
        const pet = find(id);
        if (!pet || isDyingId(id) || neglectClaimInFlight.has(id)) return;

        if (!isLive()) {
          set({ reaperTrigger: { petId: id, id: ++reaperTriggers } });
          return;
        }

        const livePos = at ?? positionReader?.(id) ?? { x: pet.x, y: pet.y };
        const mine = session;
        const target = scope;
        neglectClaimInFlight.add(id);
        const reqStart = localNow();
        try {
          const res = await api.beginDeath(target, id, 'neglect', livePos);
          const reqEnd = localNow();
          if (mine !== session) return;
          if (!res) {
            set({ reaperTrigger: { petId: id, id: ++reaperTriggers } });
            return;
          }
          serverClock.recordSample(res.server_now, reqStart, reqEnd);

          if (res.status === 'not_neglected') {
            // Partner recently petted this pet: heal local copy instead of killing.
            const healedAt = res.last_petted_at ?? res.server_now;
            set((state) => ({
              pets: patchRow(state.pets, id, {
                last_petted_at: healedAt,
                mood: 'loved',
              }),
            }));
            return;
          }

          if ((res.status === 'claimed' || res.status === 'already_dying') && res.dying_at) {
            const broadcast = applyClaimedDeathResult(res);
            if (broadcast && broadcast.spaceId) {
              realtimeSender?.sendPetDying(broadcast);
            }
          }
        } catch (error) {
          if (mine !== session) return;
          if (error instanceof RequestError && error.code === 'PET_NOT_FOUND') {
            addTombstone(id);
            if (!get().activeDeaths[id]) {
              set((state) => ({ pets: state.pets.filter((row) => row.id !== id) }));
            }
          }
        } finally {
          neglectClaimInFlight.delete(id);
        }
      },

      completePetDeath(id) {
        const death = get().activeDeaths[id];
        cancelConfirmTimer(id);
        addTombstone(id);
        pendingWrites.delete(id);

        set((state) => {
          const nextDeaths = { ...state.activeDeaths };
          delete nextDeaths[id];
          return {
            pets: state.pets.filter((row) => row.id !== id),
            activeDeaths: nextDeaths,
          };
        });

        if (!isLive()) return;
        if (death?.serverDeleted) return;
        void finalizeDeathWithRetry(id, scope, session);
      },

      triggerReaperForTest(id) {
        if (find(id) && !isDyingId(id)) {
          set({ reaperTrigger: { petId: id, id: ++reaperTriggers } });
        }
      },

      setVitals: (id, { mood, energy }) =>
        set((state) => ({ pets: patchRow(state.pets, id, { mood, energy: Math.round(energy) }) })),

      applyRemoteInsert(rawPet) {
        const pet = normalizePetRow(rawPet as unknown as Record<string, unknown>);
        if (isTombstoned(pet.id)) return;
        if (pet.dying_at !== null) {
          applyAuthoritativeDyingPet(pet);
          return;
        }
        set((state) => {
          const existing = state.pets.find((row) => row.id === pet.id);
          if (existing) {
            return {
              pets: state.pets.map((row) =>
                row.id === pet.id ? reconcileLivingRow(row, pet) : row,
              ),
            };
          }
          return { pets: [...state.pets, pet] };
        });
      },

      applyRemoteUpdate(rawPet) {
        const pet = normalizePetRow(rawPet as unknown as Record<string, unknown>);
        if (isTombstoned(pet.id)) return;
        if (pet.dying_at !== null) {
          applyAuthoritativeDyingPet(pet);
          return;
        }
        set((state) => {
          const existing = state.pets.find((row) => row.id === pet.id);
          if (existing) {
            return {
              pets: state.pets.map((row) =>
                row.id === pet.id ? reconcileLivingRow(row, pet) : row,
              ),
            };
          }
          return { pets: [...state.pets, pet] };
        });
      },

      applyRemoteDelete(petId) {
        addTombstone(petId);
        cancelConfirmTimer(petId);
        const death = get().activeDeaths[petId];
        if (death) {
          // Never cancel an active death animation; mark serverDeleted so completion skips RPC.
          set((state) => {
            const active = state.activeDeaths[petId];
            if (!active) return state;
            return {
              activeDeaths: {
                ...state.activeDeaths,
                [petId]: { ...active, confirmed: true, serverDeleted: true },
              },
            };
          });
          return;
        }
        pendingWrites.delete(petId);
        set((state) => ({
          pets: state.pets.filter((row) => row.id !== petId),
        }));
      },

      applyBroadcastDeathHint(payload) {
        if (isTombstoned(payload.petId)) return;
        // Deduplicate by petId: if already dying (RPC, broadcast, or Postgres UPDATE), ignore.
        if (get().activeDeaths[payload.petId]) return;
        // Addendum 6.2.1: broadcast hint may only start animation for a pet already in the local store.
        const existing = find(payload.petId);
        if (!existing) return;

        const dyingAtMs = Date.parse(payload.dyingAt);
        if (!Number.isFinite(dyingAtMs)) return;

        const elapsedMs = Math.max(0, serverClock.nowMs() - dyingAtMs);
        if (elapsedMs >= PET_DEATH_TIMINGS.totalDurationMs) return;

        set((state) => {
          if (state.activeDeaths[payload.petId]) return state;
          return {
            activeDeaths: {
              ...state.activeDeaths,
              [payload.petId]: {
                petId: payload.petId,
                dyingAtMs,
                tileX: payload.tileX,
                tileY: payload.tileY,
                reason: payload.reason,
                killedBy: payload.killedBy,
                seq: payload.seq,
                confirmed: false,
                serverDeleted: false,
              },
            },
          };
        });

        // Schedule confirming DB row read ~1.5s later; cancel & unfreeze if row is still living.
        cancelConfirmTimer(payload.petId);
        const mine = session;
        const target = scope;
        confirmTimers.set(
          payload.petId,
          setTimeout(() => {
            void confirmBroadcastDeathHint(payload.petId, target, mine);
          }, broadcastConfirmDelayMs),
        );
      },

      applyRemoteCall(payload) {
        if (!find(payload.petId) || isDyingId(payload.petId)) return;
        set({
          call: {
            petId: payload.petId,
            x: roundCoord(payload.x),
            y: roundCoord(payload.y),
            id: ++calls,
          },
        });
      },

      applyRemotePat(payload) {
        if (isTombstoned(payload.petId) || isDyingId(payload.petId)) return;
        const existing = find(payload.petId);
        if (!existing) return;
        const incomingMs = Date.parse(payload.lastPettedAt);
        const existingMs = existing.last_petted_at ? Date.parse(existing.last_petted_at) : -Infinity;
        if (!Number.isFinite(incomingMs) || (Number.isFinite(existingMs) && incomingMs <= existingMs)) {
          return;
        }
        set((state) => ({
          pets: patchRow(state.pets, payload.petId, {
            mood: 'loved',
            energy: Math.min(100, Math.max(0, Math.round(payload.energy))),
            last_petted_at: payload.lastPettedAt,
          }),
        }));
      },

      attachRealtime(sender) {
        realtimeSender = sender;
      },

      registerPositionReader(reader) {
        positionReader = reader;
      },

      registerPetInteractionHook(hook) {
        petInteractionHook = hook;
      },

      getServerNowMs() {
        return serverClock.nowMs();
      },

      isPetDying(id) {
        return isDyingId(id);
      },

      setNotice: (notice) => set({ notice }),

      reset() {
        session++;
        scope = NO_SCOPE;
        queue = createSyncQueue();
        realtimeSender = null;
        positionReader = null;
        petInteractionHook = null;
        clearAllInternalState();
        set(initialState());
      },
    };
  });
}

export const usePetStore = createPetStore();
