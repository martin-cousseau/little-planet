import { create } from 'zustand';
import { resolvePetCoat, resolvePetCoatStrict } from '@/engine/petPalettes';
import { PET_ADOPTION_COST } from '@/lib/petAdoptionCost';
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
import {
  selectDisplayedPlanetBalance,
  usePlanetRewardsStore,
  type GuestPetSpendResult,
  type PlanetRewardsState,
} from '../rewards/checkinRewards';
import { createSyncQueue, LOCAL_OWNER, newId, patchRow, revertRow, syncMessage } from '../shared/sync';
import { PET_DEATH_TIMINGS } from './petDeath';
import {
  ServerClock,
  type PetCalledBroadcastPayload,
  type PetDyingBroadcastPayload,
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
const PENDING_ADOPTION_PREFIX = 'lp:pending-pet-adoption:v1';
const VALID_SPECIES: readonly PetSpecies[] = ['cat', 'dog', 'bunny', 'fox', 'shiba', 'owl'];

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
  /** True once postgres_changes removal revision or DB omission confirmed the row is already deleted. */
  serverDeleted: boolean;
}

export interface PendingAdoptionRequest {
  petId: string;
  spaceId: string;
  userId: string;
  worldId: string | null;
  species: PetSpecies;
  variant: string;
  name: string;
  x: number;
  y: number;
  expectedCost?: number;
  status: 'submitting' | 'uncertain';
}

export type AdoptionErrorCode =
  | 'INSUFFICIENT_COINS'
  | 'FORBIDDEN'
  | 'AUTH_REQUIRED'
  | 'INVALID_PET'
  | 'INVALID_WORLD'
  | 'PRICE_CHANGED'
  | 'ADOPTION_KEY_CONFLICT'
  | 'UNCERTAIN'
  | 'UNAVAILABLE';

export interface AdoptionErrorState {
  code: AdoptionErrorCode;
  message: string;
  canRetrySameKey: boolean;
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
  /** True while an adopt_pet RPC is actively in flight. */
  adopting: boolean;
  /** Frozen request for an in-flight or unresolved (retryable) live adoption. */
  pendingAdoption: PendingAdoptionRequest | null;
  /** Structured feedback for the Adopt form. */
  adoptionError: AdoptionErrorState | null;
  /** Server-quoted dynamic pet adoption price for the active planet, or null until loaded. */
  adoptionPrice: number | null;
}

interface PetActions {
  hydrate: (scope: FeatureScope, options?: HydratePetsOptions) => Promise<void>;
  /** Reconciles remote rows per-pet without discarding concurrent local edits or newer realtime events. */
  refresh: () => Promise<void>;
  /** Settles any overdue neglected pets on the server and refreshes the dynamic adoption price quote. */
  refreshAdoptionQuote: () => Promise<void>;
  /** Sweeps abandoned dying rows (>12s), calibrates server clock, then refreshes. */
  sweepStaleAndRefresh: () => Promise<void>;
  /** Paid atomic pet adoption. Resolves to the canonical Pet row on success, or null otherwise. */
  adoptPet: (input: {
    species: PetSpecies;
    variant?: string;
    name?: string;
    x?: number;
    y?: number;
  }) => Promise<Pet | null>;
  /** Retries an unresolved adoption using the identical petId and frozen payload (never double-charges). */
  retryPendingAdoption: () => Promise<Pet | null>;
  /** Clears an unresolved adoption intent so the user can start a fresh adoption. */
  clearPendingAdoption: () => void;
  renamePet: (id: string, name: string) => boolean;
  customizePet: (id: string, variant: string) => boolean;
  /** Local-preview-only removal. Live spaces always remove pets via the synchronized death protocol. */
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
  /** Handles a committed `space_sync_versions` (`pet_removals`) revision by refreshing the pet roster and quote. */
  applyRemovalRevision: (revision: number) => void;
  /** Handles a committed `space_sync_versions` (`pet_deaths`) revision by refreshing the adoption quote. */
  applyDeathRevision: (revision: number) => void;
  applyBroadcastDeathHint: (payload: PetDyingBroadcastPayload) => void;
  applyRemoteCall: (payload: PetCalledBroadcastPayload) => void;
  /** Handles legacy care broadcasts solely by scheduling a Postgres verification refresh. */
  applyRemoteCareHint: (petId: string) => void;
  /** Transport & engine bindings. */
  attachRealtime: (sender: PetRealtimeSender | null) => void;
  registerPositionReader: (reader: ((id: string) => { x: number; y: number } | null) | null) => void;
  registerPetInteractionHook: (hook: ((petId: string, eventId: string) => void) | null) => void;
  getServerNowMs: () => number;
  isPetDying: (id: string) => boolean;
  setNotice: (notice: string | null) => void;
  clearAdoptionError: () => void;
  reset: () => void;
}

export type PetStore = PetState & PetActions;

export interface PetRewardsBridge {
  getState: () => Pick<
    PlanetRewardsState,
    'spaceId' | 'userId' | 'balance' | 'localGymBalance' | 'mode' | 'hasBalance' | 'balanceError' | 'balanceStale'
  >;
  invalidate: (spaceId?: string) => Promise<void>;
  notifyRemoteBalanceMutated: (spaceId: string) => Promise<void>;
  spendGuestPetAdoption: (petId: string, cost?: number) => GuestPetSpendResult;
}

export interface PendingAdoptionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type PetStoreApi = Omit<typeof petsApi, 'getAdoptionQuote'> &
  Partial<Pick<typeof petsApi, 'getAdoptionQuote'>>;

export interface PetStoreDeps {
  api?: PetStoreApi;
  newPetId?: () => string;
  now?: () => number;
  broadcastConfirmDelayMs?: number;
  rewards?: PetRewardsBridge;
  pendingStorage?: PendingAdoptionStorage;
}

interface PendingFieldEntry {
  value: unknown;
  count: number;
  seq: number;
}

interface PendingPetWrite {
  fields: Map<keyof Pet, PendingFieldEntry>;
}

const initialState = (): PetState => ({
  pets: [],
  activeDeaths: {},
  call: null,
  reaperTrigger: null,
  notice: null,
  adopting: false,
  pendingAdoption: null,
  adoptionError: null,
  adoptionPrice: null,
});

function createSafeSessionStorage(): PendingAdoptionStorage {
  const memory = new Map<string, string>();
  const base = (): Storage | null => {
    try {
      return typeof window === 'undefined' ? null : window.sessionStorage;
    } catch {
      return null;
    }
  };
  return {
    getItem(key) {
      const held = memory.get(key);
      if (held !== undefined) return held;
      try {
        return base()?.getItem(key) ?? null;
      } catch {
        return null;
      }
    },
    setItem(key, value) {
      try {
        const storage = base();
        if (!storage) throw new Error('No sessionStorage');
        storage.setItem(key, value);
        memory.delete(key);
      } catch {
        memory.set(key, value);
      }
    },
    removeItem(key) {
      memory.delete(key);
      try {
        base()?.removeItem(key);
      } catch {
        // ignore blocked storage
      }
    },
  };
}

const defaultRewardsBridge: PetRewardsBridge = {
  getState: () => usePlanetRewardsStore.getState(),
  invalidate: (spaceId) => usePlanetRewardsStore.getState().invalidate(spaceId),
  notifyRemoteBalanceMutated: (spaceId) =>
    usePlanetRewardsStore.getState().notifyRemoteBalanceMutated(spaceId),
  spendGuestPetAdoption: (petId, cost) =>
    usePlanetRewardsStore.getState().spendGuestPetAdoption(petId, cost),
};

function cleanName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').slice(0, PET_NAME_MAX).trim();
}

function clampAndRoundCoord(value: number, fallback: number): number {
  const safe = Number.isFinite(value) ? value : fallback;
  const clamped = Math.min(64, Math.max(0, safe));
  return Math.round(clamped * 100) / 100;
}

function roundCoord(value: number): number {
  return Math.round(value * 100) / 100;
}

function pendingStorageKey(userId: string, spaceId: string): string {
  return `${PENDING_ADOPTION_PREFIX}:${userId}:${spaceId}`;
}

function loadPendingAdoption(
  storage: PendingAdoptionStorage,
  userId: string,
  spaceId: string,
): PendingAdoptionRequest | null {
  const key = pendingStorageKey(userId, spaceId);
  const raw = storage.getItem(key);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      storage.removeItem(key);
      return null;
    }
    const r = parsed as Record<string, unknown>;
    if (
      typeof r.petId !== 'string' ||
      r.petId.trim().length === 0 ||
      r.spaceId !== spaceId ||
      r.userId !== userId ||
      (r.worldId !== null && (typeof r.worldId !== 'string' || r.worldId.length === 0)) ||
      typeof r.species !== 'string' ||
      !(VALID_SPECIES as readonly string[]).includes(r.species) ||
      typeof r.variant !== 'string' ||
      typeof r.name !== 'string' ||
      typeof r.x !== 'number' ||
      !Number.isFinite(r.x) ||
      r.x < 0 ||
      r.x > 64 ||
      typeof r.y !== 'number' ||
      !Number.isFinite(r.y) ||
      r.y < 0 ||
      r.y > 64
    ) {
      storage.removeItem(key);
      return null;
    }
    const species = r.species as PetSpecies;
    const coat = resolvePetCoatStrict(species, r.variant);
    const cleanedName = cleanName(r.name);
    if (!coat || coat.id !== r.variant || !cleanedName) {
      storage.removeItem(key);
      return null;
    }
    let expectedCost: number | undefined;
    if (r.expectedCost !== undefined && r.expectedCost !== null) {
      if (
        typeof r.expectedCost !== 'number' ||
        !Number.isSafeInteger(r.expectedCost) ||
        r.expectedCost < PET_ADOPTION_COST
      ) {
        storage.removeItem(key);
        return null;
      }
      expectedCost = r.expectedCost;
    }
    return {
      petId: r.petId,
      spaceId,
      userId,
      worldId: r.worldId,
      species,
      variant: coat.id,
      name: cleanedName,
      x: roundCoord(r.x),
      y: roundCoord(r.y),
      ...(expectedCost !== undefined ? { expectedCost } : {}),
      status: 'uncertain',
    };
  } catch {
    storage.removeItem(key);
    return null;
  }
}

function savePendingAdoption(
  storage: PendingAdoptionStorage,
  pending: PendingAdoptionRequest | null,
  scope: FeatureScope,
): void {
  if (!scope.userId || !scope.spaceId) return;
  const key = pendingStorageKey(scope.userId, scope.spaceId);
  if (!pending) {
    storage.removeItem(key);
    return;
  }
  storage.setItem(key, JSON.stringify(pending));
}

function livingFieldsDiffer(a: Pet, b: Pet): boolean {
  return (
    a.name !== b.name ||
    a.variant !== b.variant ||
    a.x !== b.x ||
    a.y !== b.y ||
    a.world_id !== b.world_id ||
    a.last_petted_at !== b.last_petted_at
  );
}

export function createPetStore(deps: PetStoreDeps = {}) {
  const api = deps.api ?? petsApi;
  const newPetId = deps.newPetId ?? newId;
  const localNow = deps.now ?? (() => Date.now());
  const broadcastConfirmDelayMs = deps.broadcastConfirmDelayMs ?? BROADCAST_DEATH_CONFIRM_MS;
  const rewards = deps.rewards ?? defaultRewardsBridge;
  const pendingStorage = deps.pendingStorage ?? createSafeSessionStorage();

  return create<PetStore>()((set, get) => {
    let scope = NO_SCOPE;
    let queue = createSyncQueue();
    let session = 0;
    let writeSeq = 0;
    let eventSeq = 0;
    let calls = 0;
    let patSeq = 0;
    let reaperTriggers = 0;
    let adoptInFlight = false;
    let activeAdoptReqSeq = 0;
    let refreshInFlight: Promise<void> | null = null;
    let refreshDirty = false;
    let quoteInFlight: Promise<void> | null = null;
    let quoteDirty = false;
    let conflictReconcileScheduled = false;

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
    const isUnscopedGuest = () => scope.spaceId === null && scope.userId === null;
    const find = (id: string) => get().pets.find((pet) => pet.id === id);

    function isDyingId(id: string): boolean {
      const state = get();
      const pet = state.pets.find((row) => row.id === id);
      return Boolean(pet?.dying_at || state.activeDeaths[id]);
    }

    function isConfirmedDyingId(id: string): boolean {
      const state = get();
      const pet = state.pets.find((row) => row.id === id);
      return Boolean(pet?.dying_at || state.activeDeaths[id]?.confirmed);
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
      adoptInFlight = false;
      activeAdoptReqSeq += 1;
      refreshInFlight = null;
      refreshDirty = false;
      quoteInFlight = null;
      quoteDirty = false;
      conflictReconcileScheduled = false;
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
        entry = { fields: new Map() };
        pendingWrites.set(petId, entry);
      }
      return entry;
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
        if (entry.fields.size === 0) {
          pendingWrites.delete(petId);
        }
      }
    }

    function maybeResolveUncertainAdoptionFromRow(pet: Pet): void {
      const pending = get().pendingAdoption;
      if (!pending || pending.status !== 'uncertain') return;
      if (pet.id !== pending.petId || pet.space_id !== pending.spaceId) return;
      if (pet.created_by !== null && pet.created_by !== pending.userId) return;
      savePendingAdoption(pendingStorage, null, scope);
      set({ pendingAdoption: null, adoptionError: null });
    }

    function scheduleConflictReconcile(): void {
      if (!isLive() || conflictReconcileScheduled) return;
      const mine = session;
      conflictReconcileScheduled = true;
      void queue.idle().then(() => {
        if (mine !== session) return;
        conflictReconcileScheduled = false;
        void get().refresh();
      });
    }

    function reconcileLivingRow(
      existing: Pet | undefined,
      incoming: Pet,
      fetchStartSeq?: number,
    ): Pet {
      if (!existing) return incoming;

      // Never allow a delayed living row to revive a confirmed dying pet.
      if (existing.dying_at !== null || get().activeDeaths[incoming.id]?.confirmed) {
        return existing;
      }

      const existingUpdatedMs = existing.updated_at ? Date.parse(existing.updated_at) : -Infinity;
      const incomingUpdatedMs = incoming.updated_at ? Date.parse(incoming.updated_at) : -Infinity;

      // Full stale-row rejection: if both rows have finite timestamps and incoming is
      // strictly older, discard the entire stale row (including x/y, appearance, world_id).
      if (
        Number.isFinite(existingUpdatedMs) &&
        Number.isFinite(incomingUpdatedMs) &&
        incomingUpdatedMs < existingUpdatedMs
      ) {
        return existing;
      }

      const hasEqualTimestampConflict =
        Number.isFinite(existingUpdatedMs) &&
        Number.isFinite(incomingUpdatedMs) &&
        incomingUpdatedMs === existingUpdatedMs &&
        livingFieldsDiffer(existing, incoming);

      const merged: Pet = { ...incoming };

      // Preserve local roaming vitals drift unless a strictly newer pat arrived.
      const incomingPatMs = incoming.last_petted_at ? Date.parse(incoming.last_petted_at) : -Infinity;
      const existingPatMs = existing.last_petted_at ? Date.parse(existing.last_petted_at) : -Infinity;

      if (incoming.last_petted_at === existing.last_petted_at) {
        merged.energy = existing.energy;
        merged.mood = existing.mood;
      } else if (
        Number.isFinite(existingPatMs) &&
        (!Number.isFinite(incomingPatMs) || incomingPatMs < existingPatMs)
      ) {
        merged.last_petted_at = existing.last_petted_at;
        merged.energy = existing.energy;
        merged.mood = existing.mood;
      }

      // Preserve any locally pending or newer-than-fetch field edits.
      const pending = pendingWrites.get(incoming.id);
      let hadOverlappingPendingEdit = false;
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
            hadOverlappingPendingEdit = true;
          }
        }
      }

      if ((hasEqualTimestampConflict || hadOverlappingPendingEdit) && fetchStartSeq === undefined) {
        scheduleConflictReconcile();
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

      eventSeq += 1;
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
          addTombstone(petId);
          eventSeq += 1;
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
        // Never allow an unconfirmed hint to silently kill a living pet on failed confirmation.
        if (mine === session) {
          void get().refresh();
        }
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
        if (isLive() && remote.space_id !== scope.spaceId) continue;
        maybeResolveUncertainAdoptionFromRow(remote);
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

      // Confirmed absences from the complete authoritative snapshot are tombstoned;
      // active death animations finish cleanly before removal.
      for (const localPet of currentState.pets) {
        if (remoteById.has(localPet.id)) continue;

        const activeDeath = nextActiveDeaths[localPet.id];
        if (activeDeath) {
          addTombstone(localPet.id);
          nextActiveDeaths[localPet.id] = {
            ...activeDeath,
            confirmed: true,
            serverDeleted: true,
          };
          nextPets.push(localPet);
          continue;
        }

        addTombstone(localPet.id);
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

    function applyAuthoritativeAdoptedPet(pet: Pet): Pet {
      eventSeq += 1;
      if (pet.dying_at !== null) {
        applyAuthoritativeDyingPet(pet);
        return pet;
      }
      set((state) => {
        const existing = state.pets.find((row) => row.id === pet.id);
        if (existing) {
          return {
            pets: state.pets.map((row) => (row.id === pet.id ? reconcileLivingRow(row, pet) : row)),
          };
        }
        return { pets: [...state.pets, pet] };
      });
      return find(pet.id) ?? pet;
    }

    function classifyAdoptionError(error: unknown, petName: string): AdoptionErrorState {
      const currentPrice = get().adoptionPrice ?? PET_ADOPTION_COST;
      if (error instanceof RequestError) {
        switch (error.code) {
          case 'INSUFFICIENT_COINS':
            return {
              code: 'INSUFFICIENT_COINS',
              message: `Not enough Sunlit Coins to adopt ${petName}. You need ${currentPrice} Sunlit Coins.`,
              canRetrySameKey: false,
            };
          case 'FORBIDDEN':
            return {
              code: 'FORBIDDEN',
              message: 'You are no longer a member of this planet.',
              canRetrySameKey: false,
            };
          case 'AUTH_REQUIRED':
            return {
              code: 'AUTH_REQUIRED',
              message: 'You’ve been signed out. Reload to sign in again.',
              canRetrySameKey: false,
            };
          case 'INVALID_PET':
            return {
              code: 'INVALID_PET',
              message: 'Please check the pet’s name, species, and coat and try again.',
              canRetrySameKey: false,
            };
          case 'INVALID_WORLD':
            return {
              code: 'INVALID_WORLD',
              message: 'This room is no longer available on your planet. Reload and try again.',
              canRetrySameKey: false,
            };
          case 'PRICE_CHANGED':
            return {
              code: 'PRICE_CHANGED',
              message: 'The adoption price changed. Review the new price and try again.',
              canRetrySameKey: false,
            };
          case 'ADOPTION_KEY_CONFLICT':
            return {
              code: 'ADOPTION_KEY_CONFLICT',
              message: 'That adoption request conflicted with an earlier attempt. Please start a fresh adoption.',
              canRetrySameKey: false,
            };
          default:
            if (error.status === 401) {
              return {
                code: 'AUTH_REQUIRED',
                message: 'You’ve been signed out. Reload to sign in again.',
                canRetrySameKey: false,
              };
            }
            if (error.status === 403) {
              return {
                code: 'FORBIDDEN',
                message: 'You don’t have permission to adopt a pet on this planet.',
                canRetrySameKey: false,
              };
            }
            if (error.status === 400 || error.status === 422) {
              return {
                code: 'INVALID_PET',
                message: 'Please check the pet details and try again.',
                canRetrySameKey: false,
              };
            }
            break;
        }
      }
      return {
        code: 'UNCERTAIN',
        message: `We couldn’t confirm whether ${petName} moved in. Retry this adoption to check or finish without paying twice.`,
        canRetrySameKey: true,
      };
    }

    async function executeLiveAdoption(
      request: PendingAdoptionRequest,
      target: FeatureScope,
      mine: number,
    ): Promise<Pet | null> {
      const reqSeq = ++activeAdoptReqSeq;
      adoptInFlight = true;
      const submittingReq: PendingAdoptionRequest = { ...request, status: 'submitting' };
      savePendingAdoption(pendingStorage, submittingReq, target);
      set({
        adopting: true,
        pendingAdoption: submittingReq,
        adoptionError: null,
        notice: null,
      });

      try {
        const result = await api.adopt(target, {
          id: request.petId,
          worldId: request.worldId,
          species: request.species,
          variant: request.variant,
          name: request.name,
          x: request.x,
          y: request.y,
          ...(request.expectedCost !== undefined ? { expectedCost: request.expectedCost } : {}),
        });

        if (mine !== session || reqSeq !== activeAdoptReqSeq) return null;
        if (!result) {
          throw new RequestError(502, 'Adoption response missing.', 'INVALID_ADOPTION_RESPONSE');
        }

        savePendingAdoption(pendingStorage, null, target);

        if (result.pet === null) {
          // Idempotent replay after the original pet already died/was removed.
          addTombstone(request.petId);
          eventSeq += 1;
          set({
            pendingAdoption: null,
            adoptionError: null,
            ...(result.adoptionPrice !== undefined ? { adoptionPrice: result.adoptionPrice } : {}),
            notice: `${request.name} was already adopted earlier and has since left your planet. You weren’t charged again.`,
          });
          void get().refresh();
          void rewards.notifyRemoteBalanceMutated(request.spaceId).catch(() => undefined);
          return null;
        }

        set({
          pendingAdoption: null,
          adoptionError: null,
          notice: null,
          ...(result.adoptionPrice !== undefined ? { adoptionPrice: result.adoptionPrice } : {}),
        });
        const committed = applyAuthoritativeAdoptedPet(result.pet);
        // Trigger balance and quote reconciliation independently; a refresh error
        // must never turn a committed purchase into a failure.
        void rewards.notifyRemoteBalanceMutated(request.spaceId).catch(() => undefined);
        void runQuoteRefresh();
        return committed;
      } catch (error) {
        if (mine !== session || reqSeq !== activeAdoptReqSeq) return null;
        const classified = classifyAdoptionError(error, request.name);

        if (classified.canRetrySameKey) {
          const uncertain: PendingAdoptionRequest = { ...request, status: 'uncertain' };
          savePendingAdoption(pendingStorage, uncertain, target);
          set({
            pendingAdoption: uncertain,
            adoptionError: classified,
            notice: classified.message,
          });
          // Reconcile both pets and balance; an already-committed row resolves the uncertain intent.
          void rewards.invalidate(request.spaceId).catch(() => undefined);
          void get().refresh();
          return null;
        }

        savePendingAdoption(pendingStorage, null, target);
        set({
          pendingAdoption: null,
          adoptionError: classified,
          notice: classified.message,
        });
        if (classified.code === 'PRICE_CHANGED') {
          await runQuoteRefresh();
        } else if (classified.code === 'INSUFFICIENT_COINS') {
          void rewards.invalidate(request.spaceId).catch(() => undefined);
          void runQuoteRefresh();
        }
        return null;
      } finally {
        if (mine === session && reqSeq === activeAdoptReqSeq) {
          adoptInFlight = false;
          set({ adopting: false });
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
      eventSeq += 1;
      set((state) => ({ pets: patchRow(state.pets, before.id, patch), notice: null }));
      void queue
        .run(() => request(target))
        .then((result) => {
          if (mine !== session) return;
          clearPendingFields(before.id, patch);
          eventSeq += 1;
          if (
            result &&
            typeof result === 'object' &&
            typeof (result as Partial<Pet>).id === 'string' &&
            (result as Partial<Pet>).id === before.id &&
            !isTombstoned(before.id) &&
            !isConfirmedDyingId(before.id)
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
          eventSeq += 1;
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
          if (isLive()) {
            void get().refresh();
          }
        });
    }

    function runSessionRefresh(): Promise<void> {
      if (!scope.spaceId || !scope.userId) return Promise.resolve();
      if (refreshInFlight) {
        refreshDirty = true;
        return refreshInFlight;
      }

      const mine = session;
      const target = scope;

      const runner = (async () => {
        do {
          refreshDirty = false;
          await queue.idle();
          if (mine !== session) return;
          const fetchStartWriteSeq = writeSeq;
          const fetchStartEventSeq = eventSeq;
          try {
            const pets = await api.list(target);
            if (mine !== session) return;
            if (eventSeq !== fetchStartEventSeq || refreshDirty) {
              // An authoritative event or mutation landed while this snapshot was in flight;
              // discard this stale list and drain one trailing read.
              refreshDirty = true;
              continue;
            }
            reconcileRefresh(pets, fetchStartWriteSeq);
          } catch (error) {
            if (mine !== session) return;
            set({ notice: syncMessage(error, 'Your pets couldn’t be loaded.') });
            break;
          }
        } while (mine === session && refreshDirty);
      })().finally(() => {
        if (mine === session && refreshInFlight === runner) {
          refreshInFlight = null;
        }
      });

      refreshInFlight = runner;
      return runner;
    }

    function runQuoteRefresh(): Promise<void> {
      if (!scope.spaceId || !scope.userId || !api.getAdoptionQuote) return Promise.resolve();
      if (quoteInFlight) {
        quoteDirty = true;
        return quoteInFlight;
      }

      const mine = session;
      const target = scope;
      const fetchQuote = api.getAdoptionQuote;

      const runner = (async () => {
        do {
          quoteDirty = false;
          const reqStart = localNow();
          try {
            const quote = await fetchQuote(target);
            const reqEnd = localNow();
            if (mine !== session) return;
            if (!quote) break;
            serverClock.recordSample(quote.server_now, reqStart, reqEnd);
            set({ adoptionPrice: quote.price });
            if (quote.settled_count > 0) {
              refreshDirty = true;
              await runSessionRefresh();
            }
          } catch (error) {
            if (mine !== session) return;
            if (
              error instanceof RequestError &&
              (error.code === 'PGRST202' || error.code === '42883')
            ) {
              set({ adoptionPrice: PET_ADOPTION_COST });
            }
            break;
          }
        } while (mine === session && quoteDirty);
      })().finally(() => {
        if (mine === session && quoteInFlight === runner) {
          quoteInFlight = null;
        }
      });

      quoteInFlight = runner;
      return runner;
    }

    return {
      ...initialState(),

      async hydrate(next, options) {
        const scopeChanged = next.spaceId !== scope.spaceId || next.userId !== scope.userId;
        if (scopeChanged) {
          session++;
          queue = createSyncQueue();
          clearAllInternalState();
          const restored =
            next.spaceId && next.userId
              ? loadPendingAdoption(pendingStorage, next.userId, next.spaceId)
              : null;
          set({
            ...initialState(),
            pendingAdoption: restored,
            adoptionError: restored
              ? {
                  code: 'UNCERTAIN',
                  message: `We couldn’t confirm whether ${restored.name} moved in. Retry this adoption to check or finish without paying twice.`,
                  canRetrySameKey: true,
                }
              : null,
          });
        }
        scope = next;
        if (options?.sweepStale) {
          await get().sweepStaleAndRefresh();
        } else {
          await get().refresh();
        }
      },

      async refresh() {
        await Promise.all([runSessionRefresh(), runQuoteRefresh()]);
      },

      async refreshAdoptionQuote() {
        await runQuoteRefresh();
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
              eventSeq += 1;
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
          await Promise.all([runSessionRefresh(), runQuoteRefresh()]);
        }
      },

      async adoptPet({ species, variant, name = '', x = PET_HOME.x, y = PET_HOME.y }) {
        // Synchronous re-entrancy guard before generating any pet ID or awaiting anything.
        if (adoptInFlight) return null;

        const target = scope;
        const mine = session;
        const canonicalCoat = resolvePetCoat(species, variant).id;
        const cleanedName = cleanName(name) || speciesInfo(species).names[0];
        const safeX = clampAndRoundCoord(x, PET_HOME.x);
        const safeY = clampAndRoundCoord(y, PET_HOME.y);

        // Unscoped local preview: synchronous in-memory coin debit + pet insert with zero awaits.
        if (isUnscopedGuest()) {
          const guestPrice = get().adoptionPrice ?? PET_ADOPTION_COST;
          const petId = newPetId();
          const spend = rewards.spendGuestPetAdoption(petId, guestPrice);
          if (!spend.ok) {
            const currentDisplayed = selectDisplayedPlanetBalance(rewards.getState());
            const error: AdoptionErrorState = {
              code: 'INSUFFICIENT_COINS',
              message: `You need ${guestPrice} Sunlit Coins. Your planet has ${currentDisplayed}.`,
              canRetrySameKey: false,
            };
            set({ adoptionError: error, notice: error.message });
            return null;
          }
          const nowIso = new Date(localNow()).toISOString();
          const pet: Pet = {
            id: petId,
            space_id: LOCAL_OWNER,
            species,
            species_id: species,
            variant: canonicalCoat,
            name: cleanedName,
            appearance: {},
            home_world_id: null,
            world_id: null,
            following_user_id: null,
            affection: 50,
            last_cared_at: null,
            x: safeX,
            y: safeY,
            mood: 'happy',
            energy: 80,
            last_petted_at: null,
            neglect_clock_floor: null,
            created_by: null,
            created_at: nowIso,
            updated_at: nowIso,
            dying_at: null,
            death_reason: null,
            killed_by: null,
            death_x: null,
            death_y: null,
            death_seq: null,
          };
          eventSeq += 1;
          set((state) => ({
            pets: [...state.pets, pet],
            adoptionError: null,
            notice: null,
          }));
          return pet;
        }

        // Partial/mismatched scope (only one of spaceId/userId set): never spend guest coins.
        if (!target.spaceId || !target.userId) {
          const error: AdoptionErrorState = {
            code: 'UNAVAILABLE',
            message: 'Your planet session is still loading. Try again in a moment.',
            canRetrySameKey: false,
          };
          set({ adoptionError: error, notice: error.message });
          return null;
        }

        const expectedCost = get().adoptionPrice ?? PET_ADOPTION_COST;
        const request: PendingAdoptionRequest = {
          petId: newPetId(),
          spaceId: target.spaceId,
          userId: target.userId,
          worldId: target.worldId ?? null,
          species,
          variant: canonicalCoat,
          name: cleanedName,
          x: safeX,
          y: safeY,
          expectedCost,
          status: 'submitting',
        };
        return executeLiveAdoption(request, target, mine);
      },

      async retryPendingAdoption() {
        if (adoptInFlight) return null;
        const pending = get().pendingAdoption;
        if (!pending || pending.status !== 'uncertain') return null;
        if (!scope.spaceId || !scope.userId) return null;
        if (pending.spaceId !== scope.spaceId || pending.userId !== scope.userId) {
          savePendingAdoption(pendingStorage, null, scope);
          set({ pendingAdoption: null, adoptionError: null });
          return null;
        }
        return executeLiveAdoption(pending, scope, session);
      },

      clearPendingAdoption() {
        if (adoptInFlight) return;
        savePendingAdoption(pendingStorage, null, scope);
        set({ pendingAdoption: null, adoptionError: null });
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
        // Live spaces remove pets exclusively via the server-authoritative death protocol.
        if (isLive()) return;
        const pet = find(id);
        if (!pet) return;
        addTombstone(id);
        pendingWrites.delete(id);
        eventSeq += 1;
        set((state) => {
          const nextDeaths = { ...state.activeDeaths };
          delete nextDeaths[id];
          return {
            pets: state.pets.filter((row) => row.id !== id),
            activeDeaths: nextDeaths,
            notice: null,
          };
        });
      },

      petInteraction(id, at) {
        const pet = find(id);
        if (!pet || isDyingId(id)) return null;
        const patch = {
          ...pettedPatch(pet, new Date(serverClock.nowMs())),
          ...(at && {
            x: clampAndRoundCoord(at.x, pet.x),
            y: clampAndRoundCoord(at.y, pet.y),
          }),
        };
        // Durable pat state syncs via committed Postgres UPDATE (no pre-commit pat broadcast).
        edit(pet, patch, (target) => api.boost(target, id, patch));
        patSeq += 1;
        const patEventId = `pet-${scope.userId ?? LOCAL_OWNER}-${id}-${localNow()}-${patSeq}`;
        petInteractionHook?.(id, patEventId);
        return { ...pet, ...patch };
      },

      callPet(id, { x, y }) {
        if (!find(id) || isDyingId(id)) return;
        const nextX = clampAndRoundCoord(x, PET_HOME.x);
        const nextY = clampAndRoundCoord(y, PET_HOME.y);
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
            set({ notice: 'Could not start that sequence.' });
            return;
          }
          serverClock.recordSample(res.server_now, reqStart, reqEnd);
          if ((res.status === 'claimed' || res.status === 'already_dying') && res.dying_at) {
            const broadcast = applyClaimedDeathResult(res);
            if (broadcast && broadcast.spaceId) {
              realtimeSender?.sendPetDying(broadcast);
            }
            if (res.death_reason === 'neglect') {
              void runQuoteRefresh();
            }
          }
        } catch (error) {
          if (mine !== session) return;
          if (error instanceof RequestError && error.code === 'PET_NOT_FOUND') {
            addTombstone(id);
            eventSeq += 1;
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
          if (!res) return;
          serverClock.recordSample(res.server_now, reqStart, reqEnd);

          if (res.status === 'not_neglected') {
            const healedAt = res.last_petted_at ?? res.server_now;
            eventSeq += 1;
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
            if (res.death_reason === 'neglect') {
              void runQuoteRefresh();
            }
          }
        } catch (error) {
          if (mine !== session) return;
          if (error instanceof RequestError && error.code === 'PET_NOT_FOUND') {
            addTombstone(id);
            eventSeq += 1;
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

        // An unconfirmed broadcast death hint must NEVER tombstone or remove a living pet on expiry.
        if (isLive() && death && !death.confirmed) {
          set((state) => {
            const nextDeaths = { ...state.activeDeaths };
            delete nextDeaths[id];
            return { activeDeaths: nextDeaths };
          });
          void get().refresh();
          return;
        }

        addTombstone(id);
        pendingWrites.delete(id);
        eventSeq += 1;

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
        if (!pet.id) return;
        if (isLive() && pet.space_id !== scope.spaceId) return;
        maybeResolveUncertainAdoptionFromRow(pet);
        if (isTombstoned(pet.id)) return;
        if (pet.dying_at !== null) {
          applyAuthoritativeDyingPet(pet);
          return;
        }
        eventSeq += 1;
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
        if (!pet.id) return;
        if (isLive() && pet.space_id !== scope.spaceId) return;
        maybeResolveUncertainAdoptionFromRow(pet);
        if (isTombstoned(pet.id)) return;
        if (pet.dying_at !== null) {
          applyAuthoritativeDyingPet(pet);
          return;
        }
        eventSeq += 1;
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

      applyRemovalRevision(revision) {
        if (!isLive() || !Number.isSafeInteger(revision) || revision <= 0) return;
        refreshDirty = true;
        void runSessionRefresh();
        quoteDirty = true;
        void runQuoteRefresh();
      },

      applyDeathRevision(revision) {
        if (!isLive() || !Number.isSafeInteger(revision) || revision <= 0) return;
        quoteDirty = true;
        void runQuoteRefresh();
      },

      applyBroadcastDeathHint(payload) {
        if (isLive() && payload.spaceId !== scope.spaceId) return;
        if (isTombstoned(payload.petId)) return;
        if (get().activeDeaths[payload.petId]) return;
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
            x: clampAndRoundCoord(payload.x, PET_HOME.x),
            y: clampAndRoundCoord(payload.y, PET_HOME.y),
            id: ++calls,
          },
        });
      },

      applyRemoteCareHint(petId) {
        if (!isLive() || isTombstoned(petId) || isDyingId(petId)) return;
        if (!find(petId)) return;
        refreshDirty = true;
        void runSessionRefresh();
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

      clearAdoptionError: () => set({ adoptionError: null }),

      reset() {
        const previousScope = scope;
        session++;
        scope = NO_SCOPE;
        queue = createSyncQueue();
        realtimeSender = null;
        positionReader = null;
        petInteractionHook = null;
        savePendingAdoption(pendingStorage, null, previousScope);
        clearAllInternalState();
        set(initialState());
      },
    };
  });
}

export const usePetStore = createPetStore();
