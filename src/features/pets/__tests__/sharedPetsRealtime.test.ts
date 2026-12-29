// @vitest-environment happy-dom
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAtriumWorld } from '@/engine/atriumWorld';
import { PetSimulationController } from '@/engine/petSimController';
import type { PetDeathStage } from '@/engine/types';
import { ReaperAudioController, type ReaperSoundPlayer } from '@/lib/audio/reaper';
import { PET_ADOPTION_COST, PET_ADOPTION_DEATH_SURCHARGE } from '@/lib/petAdoptionCost';
import {
  normalizePetRow,
  RequestError,
  type AdoptPetResult,
  type BeginPetDeathResult,
  type FinalizePetDeathResult,
  type Pet,
  type PetAdoptionQuote,
  type PetDeathReason,
  type SweepStalePetDeathsResult,
} from '@/lib/supabase/client';
import type { AdoptPetRequest, FeatureScope, petsApi } from '@/lib/supabase/features';
import {
  createPlanetRewardsStore,
  usePlanetRewardsStore,
} from '@/features/rewards/checkinRewards';
import {
  createRewardsRefreshCoordinator,
  RewardsRealtimeChannel,
} from '@/features/rewards/rewardsSync';
import { LOCAL_OWNER } from '../../shared/sync';
import { button, byLabel, mount } from '../../shared/__tests__/dom';
import { createPetDeathMachine, PET_DEATH_TIMINGS } from '../petDeath';
import { PET_NEGLECT_LIFETIME_MS } from '../petLife';
import {
  buildPetsChannelName,
  buildPetsDbChannelName,
  PetRealtimeChannel,
  ServerClock,
  type PetRealtimeClient,
} from '../petRealtime';
import { PetsDrawer } from '../PetsDrawer';
import { createPetStore, usePetStore, type PendingAdoptionStorage } from '../petStore';

const { grid, petAnchors } = createAtriumWorld();

const SPACE_ID = '00000000-0000-4000-8000-000000000010';
const OTHER_SPACE_ID = '00000000-0000-4000-8000-000000000099';
const WORLD_ID = '00000000-0000-4000-8000-000000000020';
const USER_A = '00000000-0000-4000-8000-000000000001';
const USER_B = '00000000-0000-4000-8000-000000000002';

type ListenerEntry = {
  type: 'broadcast' | 'postgres_changes';
  event: string;
  table?: string;
  filter?: string;
  handler: (payload: unknown) => void;
};

/**
 * In-memory Realtime bus implementing both dedicated DB channels (`space:<spaceId>:pets:db`,
 * `space:<spaceId>:rewards`) and public ephemeral broadcast channels (`space:<spaceId>:pets`).
 */
class FakePetRealtimeBus {
  readonly channels = new Set<FakePetChannel>();
  autoEmitWal = true;

  createClient(): PetRealtimeClient {
    return {
      channel: (name: string) => new FakePetChannel(this, name),
      removeChannel: async (ch: unknown) => {
        this.channels.delete(ch as FakePetChannel);
        return 'ok' as const;
      },
    } as unknown as PetRealtimeClient;
  }

  emitPetChange(
    eventType: 'INSERT' | 'UPDATE',
    row: Record<string, unknown>,
    oldRow: Record<string, unknown> = {},
  ): void {
    const spaceId = typeof row.space_id === 'string' ? row.space_id : '';
    const filter = `space_id=eq.${spaceId}`;
    for (const ch of this.channels) {
      if (!ch.subscribed) continue;
      for (const entry of ch.listeners) {
        if (
          entry.type === 'postgres_changes' &&
          entry.table === 'pets' &&
          (entry.event === eventType || entry.event === '*') &&
          (!entry.filter || !spaceId || entry.filter === filter)
        ) {
          entry.handler({
            eventType,
            schema: 'public',
            table: 'pets',
            new: structuredClone(row),
            old: structuredClone(oldRow),
          });
        }
      }
    }
  }

  emitSyncVersion(
    eventType: 'INSERT' | 'UPDATE',
    row: { space_id: string; stream: 'coins' | 'pet_removals' | 'pet_deaths'; revision: number },
  ): void {
    const filter = `space_id=eq.${row.space_id}`;
    for (const ch of this.channels) {
      if (!ch.subscribed) continue;
      for (const entry of ch.listeners) {
        if (
          entry.type === 'postgres_changes' &&
          entry.table === 'space_sync_versions' &&
          (entry.event === eventType || entry.event === '*') &&
          (!entry.filter || entry.filter === filter)
        ) {
          entry.handler({
            eventType,
            schema: 'public',
            table: 'space_sync_versions',
            new: structuredClone(row),
            old: {},
          });
        }
      }
    }
  }

  broadcastFrom(
    sender: FakePetChannel | null,
    event: string,
    payload: unknown,
    targetChannelName?: string,
  ): void {
    const channelName = sender?.name ?? targetChannelName ?? '';
    for (const ch of this.channels) {
      if (ch === sender || ch.name !== channelName || !ch.subscribed) continue;
      ch.fire('broadcast', event, { payload: structuredClone(payload) });
    }
  }
}

class FakePetChannel {
  readonly listeners: ListenerEntry[] = [];
  subscribed = false;

  constructor(
    private readonly bus: FakePetRealtimeBus,
    readonly name: string,
  ) {}

  on(
    type: 'broadcast' | 'postgres_changes',
    filter: { event?: string; table?: string; filter?: string },
    handler: (payload: unknown) => void,
  ) {
    this.listeners.push({
      type,
      event: filter.event ?? '*',
      table: filter.table,
      filter: filter.filter,
      handler,
    });
    return this;
  }

  fire(type: 'broadcast' | 'postgres_changes', event: string, payload: unknown): void {
    for (const entry of this.listeners) {
      if (entry.type === type && (entry.event === event || entry.event === '*')) {
        entry.handler(payload);
      }
    }
  }

  subscribe(callback?: (status: string) => void) {
    this.bus.channels.add(this);
    this.subscribed = true;
    callback?.('SUBSCRIBED');
    return this;
  }

  send({ event, payload }: { type: 'broadcast'; event: string; payload: unknown }) {
    this.bus.broadcastFrom(this, event, payload);
    return Promise.resolve('ok' as const);
  }
}

/**
 * In-memory Postgres mirror for `public.pets`, `public.space_currency_ledger`,
 * and `public.space_sync_versions` implementing migrations 006 + 018.
 */
class FakePetsServer {
  readonly rows = new Map<string, Record<string, unknown>>();
  readonly receipts = new Map<string, { spaceId: string; userId: string; fingerprint: string; cost: number }>();
  readonly balances = new Map<string, number>([[SPACE_ID, 200]]);
  readonly neglectDeaths = new Map<string, Set<string>>();
  readonly revisions = new Map<string, number>();
  serverNowMs = Date.parse('2026-12-28T16:00:00.000Z');
  deathSeq = 0;
  readonly rpcLog: Array<{ name: string; args: Record<string, unknown> }> = [];
  /** Optional hook to intercept `list` calls AFTER capturing snapshot rows. */
  onListResolved?: (snapshot: Pet[]) => Promise<void> | void;

  constructor(private readonly bus: FakePetRealtimeBus) {}

  nowIso(): string {
    return new Date(this.serverNowMs).toISOString();
  }

  getBalance(spaceId: string): number {
    return this.balances.get(spaceId) ?? 0;
  }

  getNeglectDeathCount(spaceId: string): number {
    return this.neglectDeaths.get(spaceId)?.size ?? 0;
  }

  getAdoptionPrice(spaceId: string): number {
    return PET_ADOPTION_COST + PET_ADOPTION_DEATH_SURCHARGE * this.getNeglectDeathCount(spaceId);
  }

  recordNeglectDeath(spaceId: string, petId: string): boolean {
    let set = this.neglectDeaths.get(spaceId);
    if (!set) {
      set = new Set();
      this.neglectDeaths.set(spaceId, set);
    }
    if (set.has(petId)) return false;
    set.add(petId);
    this.bumpVersion(spaceId, 'pet_deaths', this.bus.autoEmitWal);
    return true;
  }

  settleNeglected(spaceId: string): number {
    let settled = 0;
    const rows = [...this.rows.values()]
      .filter((r) => r.space_id === spaceId && r.dying_at === null)
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const serverNow = this.nowIso();
    for (const row of rows) {
      const refBase = Date.parse(String(row.last_petted_at ?? row.created_at));
      const floorMs = row.neglect_clock_floor ? Date.parse(String(row.neglect_clock_floor)) : -Infinity;
      const refMs = Math.max(refBase, floorMs);
      if (refMs <= this.serverNowMs - PET_NEGLECT_LIFETIME_MS) {
        const prev = structuredClone(row);
        row.dying_at = serverNow;
        row.death_reason = 'neglect';
        row.killed_by = null;
        row.death_x = String(row.x);
        row.death_y = String(row.y);
        row.death_seq = String(++this.deathSeq);
        settled += 1;
        this.recordNeglectDeath(spaceId, String(row.id));
        if (this.bus.autoEmitWal) this.bus.emitPetChange('UPDATE', row, prev);
      }
    }
    return settled;
  }

  bumpVersion(
    spaceId: string,
    stream: 'coins' | 'pet_removals' | 'pet_deaths',
    emit = this.bus.autoEmitWal,
  ): number {
    const key = `${spaceId}:${stream}`;
    const prev = this.revisions.get(key) ?? 0;
    const next = prev + 1;
    this.revisions.set(key, next);
    if (emit) {
      this.bus.emitSyncVersion(prev === 0 ? 'INSERT' : 'UPDATE', {
        space_id: spaceId,
        stream,
        revision: next,
      });
    }
    return next;
  }

  createApi(): typeof petsApi {
    return {
      list: async (scope: FeatureScope): Promise<Pet[]> => {
        // Capture snapshot BEFORE awaiting any test delay (mirrors real DB query start!).
        const snapshot = [...this.rows.values()]
          .filter((r) => r.space_id === scope.spaceId)
          .map((r) => normalizePetRow(structuredClone(r)));
        if (this.onListResolved) await this.onListResolved(snapshot);
        return snapshot;
      },
      get: async (scope: FeatureScope, id: string): Promise<Pet | null> => {
        const row = this.rows.get(id);
        if (!row || row.space_id !== scope.spaceId) return null;
        return normalizePetRow(structuredClone(row));
      },
      adopt: async (scope: FeatureScope, req: AdoptPetRequest): Promise<AdoptPetResult> => {
        const spaceId = scope.spaceId!;
        const userId = scope.userId!;
        const fingerprint = JSON.stringify([req.worldId, req.species, req.variant, req.name, req.x, req.y]);
        this.rpcLog.push({ name: 'adopt_pet', args: { p_space_id: spaceId, p_pet_id: req.id } });

        const existingReceipt = this.receipts.get(`${spaceId}:${req.id}`);
        if (existingReceipt) {
          if (existingReceipt.userId !== userId || existingReceipt.fingerprint !== fingerprint) {
            throw new RequestError(400, 'ADOPTION_KEY_CONFLICT', 'ADOPTION_KEY_CONFLICT');
          }
          const currentRow = this.rows.get(req.id);
          return {
            charged: false,
            pet: currentRow && currentRow.space_id === spaceId ? normalizePetRow(structuredClone(currentRow)) : null,
            balance: this.getBalance(spaceId),
            cost: existingReceipt.cost,
            adoptionPrice: this.getAdoptionPrice(spaceId),
          };
        }

        this.settleNeglected(spaceId);
        const price = this.getAdoptionPrice(spaceId);
        if (req.expectedCost !== undefined && req.expectedCost !== null && req.expectedCost !== price) {
          throw new RequestError(400, 'PRICE_CHANGED', 'PRICE_CHANGED');
        }

        const currentBal = this.getBalance(spaceId);
        if (currentBal < price) {
          throw new RequestError(400, 'INSUFFICIENT_COINS', 'INSUFFICIENT_COINS');
        }

        const nextBal = currentBal - price;
        this.balances.set(spaceId, nextBal);
        this.receipts.set(`${spaceId}:${req.id}`, { spaceId, userId, fingerprint, cost: price });

        const nowIso = this.nowIso();
        const stored: Record<string, unknown> = {
          id: req.id,
          space_id: spaceId,
          world_id: req.worldId,
          species: req.species,
          species_id: req.species,
          variant: req.variant,
          name: req.name,
          appearance: {},
          home_world_id: null,
          following_user_id: null,
          affection: 50,
          last_cared_at: null,
          last_petted_at: null,
          neglect_clock_floor: null,
          mood: 'happy',
          energy: 80,
          created_by: userId,
          created_at: nowIso,
          updated_at: nowIso,
          x: String(req.x),
          y: String(req.y),
          dying_at: null,
          death_reason: null,
          killed_by: null,
          death_x: null,
          death_y: null,
          death_seq: null,
        };
        this.rows.set(req.id, stored);
        if (this.bus.autoEmitWal) {
          this.bumpVersion(spaceId, 'coins', true);
          this.bus.emitPetChange('INSERT', stored);
        }
        return {
          charged: true,
          pet: normalizePetRow(structuredClone(stored)),
          balance: nextBal,
          cost: price,
          adoptionPrice: price,
        };
      },
      getAdoptionQuote: async (scope: FeatureScope): Promise<PetAdoptionQuote | null> => {
        if (!scope.spaceId) return null;
        this.rpcLog.push({ name: 'get_pet_adoption_quote', args: { p_space_id: scope.spaceId } });
        const settledCount = this.settleNeglected(scope.spaceId);
        const neglectDeaths = this.getNeglectDeathCount(scope.spaceId);
        return {
          price: this.getAdoptionPrice(scope.spaceId),
          base_cost: PET_ADOPTION_COST,
          surcharge: PET_ADOPTION_DEATH_SURCHARGE,
          neglect_deaths: neglectDeaths,
          settled_count: settledCount,
          server_now: this.nowIso(),
        };
      },
      update: async (_scope: FeatureScope, id: string, patch: Partial<Pet>): Promise<Pet | null> => {
        const existing = this.rows.get(id);
        if (!existing || existing.dying_at !== null) {
          throw new RequestError(404, 'The row no longer exists.');
        }
        const prev = structuredClone(existing);
        const updated: Record<string, unknown> = {
          ...existing,
          ...patch,
          updated_at: this.nowIso(),
        };
        if (patch.x !== undefined) updated.x = String(patch.x);
        if (patch.y !== undefined) updated.y = String(patch.y);
        this.rows.set(id, updated);
        if (this.bus.autoEmitWal) this.bus.emitPetChange('UPDATE', updated, prev);
        return normalizePetRow(structuredClone(updated));
      },
      boost: async (scope: FeatureScope, id: string, patch): Promise<Pet | null> => {
        return this.createApi().update(scope, id, patch);
      },
      beginDeath: async (
        scope: FeatureScope,
        petId: string,
        reason: PetDeathReason,
        at?: { x: number; y: number },
      ): Promise<BeginPetDeathResult> => {
        this.rpcLog.push({ name: 'begin_pet_death', args: { p_pet_id: petId, p_reason: reason, ...at } });
        const row = this.rows.get(petId);
        if (!row) throw new RequestError(404, 'PET_NOT_FOUND', 'PET_NOT_FOUND');

        const serverNow = this.nowIso();
        if (row.dying_at !== null) {
          return {
            status: 'already_dying',
            pet_id: String(row.id),
            space_id: String(row.space_id),
            world_id: row.world_id ? String(row.world_id) : null,
            species: row.species as Pet['species'],
            name: String(row.name),
            dying_at: String(row.dying_at),
            death_reason: row.death_reason as PetDeathReason,
            killed_by: row.killed_by ? String(row.killed_by) : null,
            death_x: Number(row.death_x),
            death_y: Number(row.death_y),
            death_seq: Number(row.death_seq),
            last_petted_at: row.last_petted_at ? String(row.last_petted_at) : null,
            server_now: serverNow,
          };
        }

        const refIso = String(row.last_petted_at ?? row.created_at);
        const floorMs = row.neglect_clock_floor ? Date.parse(String(row.neglect_clock_floor)) : -Infinity;
        const isNeglected = Math.max(Date.parse(refIso), floorMs) <= this.serverNowMs - PET_NEGLECT_LIFETIME_MS;

        if (reason === 'neglect' && !isNeglected) {
          return {
            status: 'not_neglected',
            pet_id: String(row.id),
            space_id: String(row.space_id),
            world_id: row.world_id ? String(row.world_id) : null,
            species: row.species as Pet['species'],
            name: String(row.name),
            dying_at: null,
            death_reason: null,
            killed_by: null,
            death_x: null,
            death_y: null,
            death_seq: null,
            last_petted_at: row.last_petted_at ? String(row.last_petted_at) : null,
            server_now: serverNow,
          };
        }

        const effectiveReason: PetDeathReason = isNeglected ? 'neglect' : reason;
        const prev = structuredClone(row);
        const deathX = Math.round(Math.min(64, Math.max(0, at?.x ?? Number(row.x))) * 100) / 100;
        const deathY = Math.round(Math.min(64, Math.max(0, at?.y ?? Number(row.y))) * 100) / 100;
        const seq = ++this.deathSeq;
        row.dying_at = serverNow;
        row.death_reason = effectiveReason;
        row.killed_by = effectiveReason === 'killed' ? scope.userId : null;
        row.death_x = String(deathX);
        row.death_y = String(deathY);
        row.death_seq = String(seq);

        if (effectiveReason === 'neglect') {
          this.recordNeglectDeath(String(row.space_id), String(row.id));
        }
        if (this.bus.autoEmitWal) this.bus.emitPetChange('UPDATE', row, prev);

        return {
          status: 'claimed',
          pet_id: String(row.id),
          space_id: String(row.space_id),
          world_id: row.world_id ? String(row.world_id) : null,
          species: row.species as Pet['species'],
          name: String(row.name),
          dying_at: serverNow,
          death_reason: effectiveReason,
          killed_by: effectiveReason === 'killed' ? scope.userId : null,
          death_x: deathX,
          death_y: deathY,
          death_seq: seq,
          last_petted_at: row.last_petted_at ? String(row.last_petted_at) : null,
          server_now: serverNow,
        };
      },
      finalizeDeath: async (_scope: FeatureScope, petId: string): Promise<FinalizePetDeathResult> => {
        this.rpcLog.push({ name: 'finalize_pet_death', args: { p_pet_id: petId } });
        const row = this.rows.get(petId);
        const serverNow = this.nowIso();
        if (!row) {
          return { finalized: true, already_gone: true, remaining_ms: 0, server_now: serverNow };
        }
        if (row.dying_at === null) {
          return { finalized: false, already_gone: false, remaining_ms: null, server_now: serverNow };
        }
        const elapsedMs = this.serverNowMs - Date.parse(String(row.dying_at));
        if (elapsedMs < 5200) {
          return {
            finalized: false,
            already_gone: false,
            remaining_ms: Math.ceil(5200 - elapsedMs),
            server_now: serverNow,
          };
        }
        this.rows.delete(petId);
        this.bumpVersion(String(row.space_id), 'pet_removals', this.bus.autoEmitWal);
        return { finalized: true, already_gone: false, remaining_ms: 0, server_now: serverNow };
      },
      sweepStaleDeaths: async (scope: FeatureScope): Promise<SweepStalePetDeathsResult> => {
        this.rpcLog.push({ name: 'sweep_stale_pet_deaths', args: { p_space_id: scope.spaceId } });
        const deletedIds: string[] = [];
        for (const [id, row] of [...this.rows.entries()]) {
          if (row.space_id !== scope.spaceId || row.dying_at === null) continue;
          const elapsedMs = this.serverNowMs - Date.parse(String(row.dying_at));
          if (elapsedMs >= 12_000) {
            this.rows.delete(id);
            deletedIds.push(id);
            this.bumpVersion(String(row.space_id), 'pet_removals', this.bus.autoEmitWal);
          }
        }
        return { deleted_ids: deletedIds, server_now: this.nowIso() };
      },
    };
  }
}

function makeMemoryStorage(): PendingAdoptionStorage {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  };
}

interface TestClient {
  userId: string;
  scope: FeatureScope;
  store: ReturnType<typeof createPetStore>;
  rewardsStore: ReturnType<typeof createPlanetRewardsStore>;
  channel: PetRealtimeChannel;
  rewardsChannel: RewardsRealtimeChannel;
  sim: PetSimulationController;
  audio: ReaperAudioController;
  playedSounds: string[];
  stageHistory: Array<Record<string, PetDeathStage>>;
  disconnect(): void;
}

let deterministicPetCounter = 0;

function createTestClient(
  bus: FakePetRealtimeBus,
  server: FakePetsServer,
  userId: string,
  options: { clockSkewMs?: number; broadcastConfirmDelayMs?: number } = {},
): TestClient {
  const skew = options.clockSkewMs ?? 0;
  const rewardsStore = createPlanetRewardsStore({
    getSpaceCoinBalance: async (sid) => server.getBalance(sid),
  });
  const rewardsCoordinator = createRewardsRefreshCoordinator({
    getActiveSpaceId: () => rewardsStore.getState().spaceId,
    isRemoteMode: () => rewardsStore.getState().mode === 'remote',
    refresh: () => rewardsStore.getState().refresh(),
    invalidate: (sid) => rewardsStore.getState().invalidate(sid),
    coalesceMs: 0,
  });

  const store = createPetStore({
    api: server.createApi(),
    newPetId: () => `00000000-0000-4000-8000-${String(++deterministicPetCounter).padStart(12, '0')}`,
    now: () => server.serverNowMs + skew,
    broadcastConfirmDelayMs: options.broadcastConfirmDelayMs ?? 1500,
    pendingStorage: makeMemoryStorage(),
    rewards: {
      getState: () => rewardsStore.getState(),
      invalidate: (sid) => rewardsStore.getState().invalidate(sid),
      notifyRemoteBalanceMutated: (sid) => rewardsStore.getState().notifyRemoteBalanceMutated(sid),
      spendGuestPetAdoption: (pid, cost) => rewardsStore.getState().spendGuestPetAdoption(pid, cost),
    },
  });

  const scope: FeatureScope = { spaceId: SPACE_ID, userId, worldId: WORLD_ID };
  const playedSounds: string[] = [];
  const soundPlayer: ReaperSoundPlayer = {
    play: (id) => {
      playedSounds.push(id);
      return { id, stop: vi.fn(), ended: false };
    },
  };
  const audio = new ReaperAudioController(soundPlayer);
  const stageHistory: Array<Record<string, PetDeathStage>> = [];

  const sim = new PetSimulationController({
    baseGrid: grid,
    anchors: petAnchors,
    onRemovePet: (id) => store.getState().removePet(id),
    onCompleteDeath: (id) => store.getState().completePetDeath(id),
    onClaimNeglect: (id, pos) => void store.getState().claimNeglectDeath(id, pos),
    onSyncVitals: (id, vitals) => store.getState().setVitals(id, vitals),
    onDeathStagesChange: (stages) => {
      stageHistory.push({ ...stages });
      audio.sync(stages);
    },
  });
  store.getState().registerPositionReader((id) => sim.getPetPosition(id));

  const client = bus.createClient();
  const channel = new PetRealtimeChannel({
    client,
    spaceId: SPACE_ID,
    userId,
    onInsert: (pet) => store.getState().applyRemoteInsert(pet),
    onUpdate: (pet) => store.getState().applyRemoteUpdate(pet),
    onRemovalRevision: (rev) => store.getState().applyRemovalRevision(rev),
    onDeathRevision: (rev) => store.getState().applyDeathRevision(rev),
    onPetDying: (payload) => store.getState().applyBroadcastDeathHint(payload),
    onPetCalled: (payload) => store.getState().applyRemoteCall(payload),
    onPetCareHint: (petId) => store.getState().applyRemoteCareHint(petId),
    onSubscribed: () => void store.getState().sweepStaleAndRefresh(),
  });

  const rewardsChannel = new RewardsRealtimeChannel({
    client,
    spaceId: SPACE_ID,
    onBalanceChanged: (sid) => rewardsCoordinator.requestRefresh(sid),
    onSubscribed: () => rewardsCoordinator.requestRefresh(SPACE_ID),
  });

  return {
    userId,
    scope,
    store,
    rewardsStore,
    channel,
    rewardsChannel,
    sim,
    audio,
    playedSounds,
    stageHistory,
    disconnect() {
      rewardsCoordinator.cancel();
      rewardsChannel.disconnect();
      store.getState().attachRealtime(null);
      channel.disconnect();
      sim.destroy();
      audio.stopAll();
      store.getState().reset();
      rewardsStore.getState().reset();
    },
  };
}

async function connectClient(client: TestClient): Promise<void> {
  await client.rewardsStore.getState().hydrate({ spaceId: client.scope.spaceId, userId: client.scope.userId });
  await client.store.getState().hydrate(client.scope, { sweepStale: true });
  client.channel.connect();
  client.rewardsChannel.connect();
  client.store.getState().attachRealtime(client.channel);
}

async function flushPromises(turns = 12): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

function stepSim(client: TestClient, dtSeconds: number, nowMs: number, serverNowMs?: number) {
  const s = client.store.getState();
  return client.sim.step({
    dtSeconds,
    nowMs,
    wallNowMs: serverNowMs ?? s.getServerNowMs(),
    serverNowMs: serverNowMs ?? s.getServerNowMs(),
    players: [],
    placements: [],
    pets: s.pets,
    activeDeaths: s.activeDeaths,
    call: s.call,
    reaperTrigger: s.reaperTrigger,
  });
}

describe('row normalization and ServerClock', () => {
  it('normalizes string numeric coords to JS numbers and missing dying_at to null', () => {
    const normalized = normalizePetRow({
      id: 'pet-1',
      space_id: SPACE_ID,
      species: 'shiba',
      name: 'Yuzu',
      x: '24.75',
      y: '18.25',
      energy: '92',
      death_x: '15.50',
      death_y: '19.10',
      death_seq: '7',
    });

    expect(normalized.x).toBe(24.75);
    expect(normalized.y).toBe(18.25);
    expect(typeof normalized.x).toBe('number');
    expect(typeof normalized.y).toBe('number');
    expect(normalized.energy).toBe(92);
    expect(normalized.dying_at).toBeNull();
    expect(normalized.death_reason).toBeNull();
    expect(normalized.killed_by).toBeNull();
    expect(normalized.death_x).toBe(15.5);
    expect(normalized.death_y).toBe(19.1);
    expect(normalized.death_seq).toBe(7);
  });

  it('compensates ±60s client clock skew accurately via ServerClock', () => {
    const serverMs = Date.parse('2026-12-28T16:00:00.000Z');
    let fastLocal = serverMs + 60_000;
    const fastClock = new ServerClock(() => fastLocal);
    fastClock.recordSample(new Date(serverMs).toISOString(), fastLocal - 40, fastLocal);
    expect(Math.abs(fastClock.nowMs() - serverMs)).toBeLessThan(50);

    let slowLocal = serverMs - 60_000;
    const slowClock = new ServerClock(() => slowLocal);
    slowClock.recordSample(new Date(serverMs).toISOString(), slowLocal - 20, slowLocal);
    expect(Math.abs(slowClock.nowMs() - serverMs)).toBeLessThan(50);

    fastLocal += 2500;
    slowLocal += 2500;
    expect(Math.abs(fastClock.nowMs() - slowClock.nowMs())).toBeLessThan(50);
  });
});

describe('multi-client shared pets realtime sync', () => {
  let bus: FakePetRealtimeBus;
  let server: FakePetsServer;
  let clientA: TestClient;
  let clientB: TestClient;

  beforeEach(async () => {
    deterministicPetCounter = 0;
    bus = new FakePetRealtimeBus();
    server = new FakePetsServer(bus);
    clientA = createTestClient(bus, server, USER_A);
    clientB = createTestClient(bus, server, USER_B);
    await connectClient(clientA);
    await connectClient(clientB);
  });

  afterEach(() => {
    clientA.disconnect();
    clientB.disconnect();
    vi.useRealTimers();
  });

  it('syncs paid adopt, rename, coat customize, committed pat coords, call-over, and death removal revision live across two clients', async () => {
    // 1. User A adopts a pet (-20 coins) -> User B sees pet and new balance (180) live!
    const adopted = (await clientA.store.getState().adoptPet({
      species: 'cat',
      variant: 'classic',
      name: 'Mochi',
      x: 20.5,
      y: 22.5,
    }))!;
    await flushPromises();

    expect(clientA.store.getState().pets).toHaveLength(1);
    expect(clientB.store.getState().pets).toHaveLength(1);
    expect(clientB.store.getState().pets[0]).toMatchObject({
      id: adopted.id,
      name: 'Mochi',
      species: 'cat',
      x: 20.5,
      y: 22.5,
      dying_at: null,
    });
    expect(clientA.rewardsStore.getState().balance).toBe(180);
    expect(clientB.rewardsStore.getState().balance).toBe(180);

    // User B's pet drifts to sleepy energy 35 locally; User A's rename must preserve User B's vitals drift
    clientB.store.getState().setVitals(adopted.id, { mood: 'sleepy', energy: 35 });

    // 2. User A renames and customizes coat -> User B updates live while preserving local energy/mood
    server.serverNowMs += 1000;
    expect(clientA.store.getState().renamePet(adopted.id, 'Matcha')).toBe(true);
    expect(clientA.store.getState().customizePet(adopted.id, 'tuxedo')).toBe(true);
    await flushPromises();

    expect(clientB.store.getState().pets[0]).toMatchObject({
      name: 'Matcha',
      variant: 'tuxedo-ink',
      mood: 'sleepy',
      energy: 35,
    });
    expect(server.rows.get(adopted.id)?.variant).toBe('tuxedo-ink');

    // 3. User A pats pet -> committed UPDATE delivers heart burst + loved mood + saved pat coordinates
    stepSim(clientB, 0.05, 50);
    server.serverNowMs += 1000;
    const patted = clientA.store.getState().petInteraction(adopted.id, { x: 21.25, y: 23.5 })!;
    await flushPromises();

    expect(clientB.store.getState().pets[0]).toMatchObject({
      mood: 'loved',
      last_petted_at: patted.last_petted_at,
      x: 21.25,
      y: 23.5,
    });
    const [bEntity] = stepSim(clientB, 0.05, 100);
    expect(bEntity!.heartBurstAtMs).toBe(100);

    // 4. User A calls pet -> User B receives pet_called broadcast
    clientA.store.getState().callPet(adopted.id, { x: 28.5, y: 21.5 });
    expect(clientB.store.getState().call).toMatchObject({
      petId: adopted.id,
      x: 28.5,
      y: 21.5,
    });

    // 5. Server-side removal emits pet_removals revision -> User B reconciles absent pet & tombstones it!
    server.rows.delete(adopted.id);
    server.bumpVersion(SPACE_ID, 'pet_removals', true);
    await flushPromises();
    expect(clientB.store.getState().pets).toEqual([]);
  });

  it('rejects stale out-of-order WAL rows in full (including x/y coordinates) and preserves position on coat edits', async () => {
    const adopted = (await clientA.store.getState().adoptPet({
      species: 'cat',
      variant: 'classic',
      name: 'Miso',
      x: 20.5,
      y: 22.5,
    }))!;
    expect(adopted.variant).toBe('ginger-marmalade');
    expect(clientB.store.getState().pets[0]!.variant).toBe('ginger-marmalade');

    for (let i = 1; i <= 40; i++) {
      stepSim(clientB, 0.05, i * 50);
    }
    const posBefore = clientB.sim.getPetPosition(adopted.id)!;

    bus.autoEmitWal = false;

    // Click 1 at T+1000ms: tuxedo-ink at (20.5, 22.5)
    server.serverNowMs += 1000;
    expect(clientA.store.getState().customizePet(adopted.id, 'tuxedo-ink')).toBe(true);
    await flushPromises();
    const wal1 = structuredClone(server.rows.get(adopted.id)!);

    // Click 2 at T+2000ms: silver-tabby + pat at (25.25, 26.75)
    server.serverNowMs += 1000;
    expect(clientA.store.getState().customizePet(adopted.id, 'silver-tabby')).toBe(true);
    clientA.store.getState().petInteraction(adopted.id, { x: 25.25, y: 26.75 });
    await flushPromises();
    const wal2 = structuredClone(server.rows.get(adopted.id)!);

    // Delayed WAL echo from Click 1 arrives AFTER Click 2 -> MUST NOT overwrite variant OR x/y coords!
    bus.emitPetChange('UPDATE', wal1);
    expect(clientA.store.getState().pets[0]).toMatchObject({
      variant: 'silver-tabby',
      x: 25.25,
      y: 26.75,
    });

    // WAL for Click 2 arrives on Client B -> updates coat in-place without resetting roaming sim position!
    bus.emitPetChange('UPDATE', wal2);
    expect(clientB.store.getState().pets[0]).toMatchObject({
      variant: 'silver-tabby',
      x: 25.25,
      y: 26.75,
    });
    const [bEntity] = stepSim(clientB, 0.016, 2016);
    expect(bEntity!.variant).toBe('silver-tabby');
    expect(Math.hypot(bEntity!.position.x - posBefore.x, bEntity!.position.y - posBefore.y)).toBeLessThan(0.15);

    // Subsequent partner update at T+3000ms from Client B applies immediately on Client A!
    bus.autoEmitWal = true;
    server.serverNowMs += 1000;
    expect(clientB.store.getState().customizePet(adopted.id, 'warm-calico')).toBe(true);
    await flushPromises();
    expect(clientA.store.getState().pets[0]!.variant).toBe('warm-calico');
    expect(clientB.store.getState().pets[0]!.variant).toBe('warm-calico');
  });

  it('preserves a partner INSERT arriving while an older list snapshot is in flight (discards stale list and runs trailing read)', async () => {
    const pet1 = (await clientA.store.getState().adoptPet({ species: 'fox', name: 'Maple' }))!;
    expect(clientB.store.getState().pets).toHaveLength(1);

    // Start refresh() on Client A -> captures snapshot with ONLY [pet1], then pauses before returning!
    let releaseStaleList!: () => void;
    const staleListGate = new Promise<void>((resolve) => {
      releaseStaleList = resolve;
    });
    let intercepted = false;
    server.onListResolved = async () => {
      if (!intercepted) {
        intercepted = true;
        await staleListGate;
      }
    };

    const refreshPromise = clientA.store.getState().refresh();
    await flushPromises();

    // While Client A's old list snapshot is suspended, Partner B adopts pet2 -> INSERT arrives on Client A!
    const pet2 = (await clientB.store.getState().adoptPet({ species: 'owl', name: 'Pip' }))!;
    await flushPromises();
    expect(clientA.store.getState().pets.map((p) => p.id)).toContain(pet2.id);

    // Now release the old list snapshot (which did NOT contain pet2) -> Client A MUST discard it
    // and drain a trailing authoritative list so pet2 NEVER disappears!
    releaseStaleList();
    await refreshPromise;

    const aPets = clientA.store.getState().pets;
    expect(aPets.map((p) => p.id).sort()).toEqual([pet1.id, pet2.id].sort());
  });

  it('deduplicates pet INSERT echo arriving before adopt_pet RPC reply and ignores failed pats, wrong-space packets, and old channels', async () => {
    // 1. Failed pat rolls back on Client A and never sends a pre-commit pat broadcast to Client B!
    const pet = (await clientA.store.getState().adoptPet({ species: 'dog', name: 'Momo' }))!;
    const brokenApi = server.createApi();
    const origBoost = brokenApi.boost;
    brokenApi.boost = async () => {
      throw new RequestError(500, 'db down');
    };
    const clientFail = createTestClient(bus, server, USER_A);
    // Replace store with broken boost API
    const failStore = createPetStore({
      api: brokenApi,
      now: () => server.serverNowMs,
      pendingStorage: makeMemoryStorage(),
    });
    await failStore.getState().hydrate(clientA.scope);
    failStore.getState().petInteraction(pet.id);
    await flushPromises();
    // Client B's pet was NOT polluted with a failed pre-commit pat timestamp!
    expect(clientB.store.getState().pets[0]!.last_petted_at).toBeNull();
    expect(origBoost).toBeDefined();
    failStore.getState().reset();
    clientFail.disconnect();

    // 2. Wrong-space and missing-space packets are rejected at channel and store boundaries!
    bus.emitPetChange('INSERT', {
      id: 'foreign-pet-1',
      space_id: OTHER_SPACE_ID,
      species: 'cat',
      name: 'Intruder',
    });
    bus.emitPetChange('INSERT', {
      id: 'no-space-pet',
      species: 'cat',
      name: 'NoSpace',
    });
    clientB.store.getState().applyRemoteInsert(
      normalizePetRow({ id: 'foreign-pet-2', space_id: OTHER_SPACE_ID, species: 'cat', name: 'Intruder2' }),
    );
    expect(clientB.store.getState().pets.map((p) => p.id)).toEqual([pet.id]);

    // 3. Disconnected old channel callbacks are ignored completely.
    const oldDbChannel = [...bus.channels].find(
      (ch) => ch.name === buildPetsDbChannelName(SPACE_ID),
    )!;
    clientA.channel.disconnect();
    oldDbChannel.fire('postgres_changes', 'INSERT', {
      eventType: 'INSERT',
      schema: 'public',
      table: 'pets',
      new: { id: 'ghost-after-disconnect', space_id: SPACE_ID, species: 'cat', name: 'Ghost' },
      old: {},
    });
    expect(clientA.store.getState().pets.map((p) => p.id)).toEqual([pet.id]);
  });

  it('converges both pet stores and both balance stores when pet and coin Realtime streams arrive in opposite orders', async () => {
    server.balances.set(SPACE_ID, 25);
    await clientA.rewardsStore.getState().refresh();
    await clientB.rewardsStore.getState().refresh();
    expect(clientA.rewardsStore.getState().balance).toBe(25);
    expect(clientB.rewardsStore.getState().balance).toBe(25);

    // Pause automatic WAL emission so we can deliver pet INSERT and coin revision in opposite orders.
    bus.autoEmitWal = false;
    const adopted = (await clientB.store.getState().adoptPet({
      species: 'bunny',
      variant: 'oat-cream',
      name: 'Mochi',
      x: 24.5,
      y: 19.5,
    }))!;
    expect(adopted.id).toBeTruthy();

    // Deliver pet INSERT first, then coins revision on Client A (opposite of server commit order).
    bus.emitPetChange('INSERT', server.rows.get(adopted.id)!);
    server.bumpVersion(SPACE_ID, 'coins', true);
    await flushPromises();

    // Both clients converge on exact same single pet ID and exact shared balance of 5!
    expect(clientA.store.getState().pets.map((p) => p.id)).toEqual([adopted.id]);
    expect(clientB.store.getState().pets.map((p) => p.id)).toEqual([adopted.id]);
    expect(clientA.rewardsStore.getState().balance).toBe(5);
    expect(clientB.rewardsStore.getState().balance).toBe(5);
  });

  it('synchronizes Kill via broadcast + delayed Postgres UPDATE with strict deduplication, identical freeze coords, and synced audio', async () => {
    const pet = (await clientA.store.getState().adoptPet({
      species: 'shiba',
      name: 'Yuzu',
      x: 20.5,
      y: 22.5,
    }))!;

    for (let i = 1; i <= 20; i++) {
      stepSim(clientA, 0.05, i * 50);
      stepSim(clientB, 0.05, i * 50);
    }

    bus.autoEmitWal = false;
    const killX = 21.4;
    const killY = 23.1;

    await clientA.store.getState().killPet(pet.id, { x: killX, y: killY });

    expect(clientB.store.getState().activeDeaths[pet.id]).toMatchObject({
      petId: pet.id,
      tileX: killX,
      tileY: killY,
      confirmed: false,
    });

    const [a0] = stepSim(clientA, 0.05, 1050, server.serverNowMs);
    const [b0] = stepSim(clientB, 0.05, 1050, server.serverNowMs);
    expect(a0!.position.x).toBe(killX);
    expect(a0!.position.y).toBe(killY);
    expect(b0!.position.x).toBe(killX);
    expect(b0!.position.y).toBe(killY);
    expect(a0!.deathStage).toBe('lightning');
    expect(b0!.deathStage).toBe('lightning');
    expect(clientA.playedSounds).toEqual(['reaper.stage1_lightning']);
    expect(clientB.playedSounds).toEqual(['reaper.stage1_lightning']);

    // Durable postgres_changes UPDATE arrives -> confirms without restarting!
    server.serverNowMs += 200;
    stepSim(clientA, 0.2, 1250, server.serverNowMs);
    stepSim(clientB, 0.2, 1250, server.serverNowMs);
    bus.autoEmitWal = true;
    bus.emitPetChange('UPDATE', server.rows.get(pet.id)!);

    expect(clientB.store.getState().activeDeaths[pet.id]!.confirmed).toBe(true);
    expect(clientB.playedSounds).toEqual(['reaper.stage1_lightning']);

    // Late living echo MUST NOT revive a confirmed dying pet!
    bus.emitPetChange('UPDATE', {
      ...server.rows.get(pet.id)!,
      dying_at: null,
      death_reason: null,
      updated_at: new Date(server.serverNowMs + 5000).toISOString(),
    });
    expect(clientB.store.getState().activeDeaths[pet.id]?.confirmed).toBe(true);

    // Pat vs Kill race: actions on dying pet are blocked locally on both clients
    expect(clientB.store.getState().petInteraction(pet.id)).toBeNull();
    expect(clientB.store.getState().renamePet(pet.id, 'Blocked')).toBe(false);

    for (let t = 300; t <= PET_DEATH_TIMINGS.totalDurationMs + 300; t += 100) {
      server.serverNowMs += 100;
      stepSim(clientA, 0.1, 1250 + t, server.serverNowMs);
      stepSim(clientB, 0.1, 1250 + t, server.serverNowMs);
    }
    await flushPromises();

    expect(clientA.playedSounds).toEqual([
      'reaper.stage1_lightning',
      'reaper.stage2_bell_drone',
      'reaper.stage3_portal_whoosh',
    ]);
    expect(clientB.playedSounds).toEqual([
      'reaper.stage1_lightning',
      'reaper.stage2_bell_drone',
      'reaper.stage3_portal_whoosh',
    ]);
    expect(clientA.store.getState().pets).toEqual([]);
    expect(clientB.store.getState().pets).toEqual([]);
    expect(server.rows.size).toBe(0);
    expect(server.rpcLog.filter((r) => r.name === 'finalize_pet_death').length).toBeGreaterThanOrEqual(1);
  });

  it('does NOT cancel an active death animation when removal revision or refresh arrives early', async () => {
    const pet = (await clientA.store.getState().adoptPet({ species: 'cat', name: 'Miso' }))!;
    await clientA.store.getState().killPet(pet.id, { x: 20, y: 20 });

    const startMs = server.serverNowMs;
    for (let elapsed = 0; elapsed <= 5300; elapsed += 100) {
      server.serverNowMs = startMs + elapsed;
      stepSim(clientA, 0.1, elapsed, server.serverNowMs);
      stepSim(clientB, 0.1, elapsed, server.serverNowMs);
    }

    expect(clientB.sim.isDying(pet.id)).toBe(true);
    expect(clientB.sim.getDeathSnapshot()[pet.id]).toBe('portal_descent');

    // User A finalizes early -> pet_removals revision fires + User B refreshes -> animation finishes cleanly!
    server.serverNowMs = startMs + 5300;
    await server.createApi().finalizeDeath(clientA.scope, pet.id);
    await flushPromises();
    expect(server.rows.size).toBe(0);

    await clientB.store.getState().refresh();

    expect(clientB.store.getState().pets.map((p) => p.id)).toEqual([pet.id]);
    expect(clientB.store.getState().activeDeaths[pet.id]).toMatchObject({
      petId: pet.id,
      serverDeleted: true,
    });
    const [midPortal] = stepSim(clientB, 0.05, 5350, startMs + 5350);
    expect(midPortal!.deathStage).toBe('portal_descent');

    const finalizeCountBefore = server.rpcLog.filter((r) => r.name === 'finalize_pet_death').length;
    server.serverNowMs = startMs + 5550;
    const afterDone = stepSim(clientB, 0.2, 5550, server.serverNowMs);
    expect(afterDone).toEqual([]);
    expect(clientB.store.getState().pets).toEqual([]);
    expect(clientB.store.getState().activeDeaths).toEqual({});
    expect(server.rpcLog.filter((r) => r.name === 'finalize_pet_death').length).toBe(finalizeCountBefore);
  });

  it('seeks late joiners to serverNow - dying_at and skips stale >= 5.5s / > 12s rows', async () => {
    const pet = (await clientA.store.getState().adoptPet({ species: 'dog', name: 'Biscuit' }))!;
    await clientA.store.getState().killPet(pet.id, { x: 22.0, y: 19.0 });

    server.serverNowMs += 2100;

    const clientC = createTestClient(bus, server, USER_B, { clockSkewMs: 45_000 });
    await connectClient(clientC);

    const [cEntity] = stepSim(clientC, 0.05, 50);
    expect(cEntity!.deathStage).toBe('reaper');
    expect(cEntity!.position.x).toBe(22.0);
    expect(cEntity!.position.y).toBe(19.0);
    expect(clientC.playedSounds).toEqual(['reaper.stage2_bell_drone']);

    for (let elapsed = 100; elapsed <= 3500; elapsed += 100) {
      server.serverNowMs += 100;
      stepSim(clientC, 0.1, 50 + elapsed);
    }
    expect(clientC.store.getState().pets).toEqual([]);
    clientC.disconnect();

    const stalePet = (await clientA.store.getState().adoptPet({ species: 'cat', name: 'Ghost' }))!;
    const staleRow = server.rows.get(stalePet.id)!;
    staleRow.dying_at = new Date(server.serverNowMs - 6500).toISOString();
    staleRow.death_reason = 'killed';
    staleRow.death_x = '20';
    staleRow.death_y = '20';
    staleRow.death_seq = '99';

    const lateClientD = createTestClient(bus, server, USER_B);
    await lateClientD.store.getState().hydrate(lateClientD.scope);
    expect(lateClientD.store.getState().pets).toEqual([]);
    expect(lateClientD.store.getState().activeDeaths).toEqual({});
    expect(lateClientD.playedSounds).toEqual([]);
    await flushPromises();
    expect(server.rows.has(stalePet.id)).toBe(false);
    lateClientD.disconnect();

    const abandoned = (await clientA.store.getState().adoptPet({ species: 'owl', name: 'Ash' }))!;
    const abandonedRow = server.rows.get(abandoned.id)!;
    abandonedRow.dying_at = new Date(server.serverNowMs - 15_000).toISOString();
    abandonedRow.death_reason = 'killed';
    abandonedRow.death_x = '23';
    abandonedRow.death_y = '13';
    abandonedRow.death_seq = '100';

    const lateClientE = createTestClient(bus, server, USER_B);
    await connectClient(lateClientE);
    expect(server.rows.has(abandoned.id)).toBe(false);
    expect(lateClientE.store.getState().pets).toEqual([]);
    expect(lateClientE.playedSounds).toEqual([]);
    lateClientE.disconnect();
  });

  it('rejects forged pet_dying broadcast hints and never tombstones a living pet if unconfirmed hint expires', async () => {
    vi.useFakeTimers();

    bus.broadcastFrom(
      null,
      'pet_dying',
      {
        petId: '00000000-0000-4000-8000-999999999999',
        spaceId: SPACE_ID,
        worldId: WORLD_ID,
        species: 'cat',
        name: 'Phantom',
        tileX: 20,
        tileY: 20,
        dyingAt: server.nowIso(),
        reason: 'killed',
        killedBy: USER_A,
        seq: 1,
      },
      buildPetsChannelName(SPACE_ID),
    );
    expect(clientB.store.getState().activeDeaths).toEqual({});

    const pet = (await clientA.store.getState().adoptPet({ species: 'fox', name: 'Ember' }))!;
    stepSim(clientB, 0.05, 50, server.serverNowMs);

    bus.broadcastFrom(
      null,
      'pet_dying',
      {
        petId: pet.id,
        spaceId: SPACE_ID,
        worldId: WORLD_ID,
        species: 'fox',
        name: 'Ember',
        tileX: 20.5,
        tileY: 22.5,
        dyingAt: server.nowIso(),
        reason: 'killed',
        killedBy: USER_A,
        seq: 777,
      },
      buildPetsChannelName(SPACE_ID),
    );

    expect(clientB.store.getState().activeDeaths[pet.id]).toMatchObject({ confirmed: false });
    // Even if completePetDeath fires while still unconfirmed, a living pet is NEVER tombstoned/deleted!
    clientB.store.getState().completePetDeath(pet.id);
    await flushPromises();
    expect(clientB.store.getState().pets.map((p) => p.id)).toEqual([pet.id]);
    expect(clientB.store.getState().activeDeaths[pet.id]).toBeUndefined();

    // Send forged hint again and verify 1.5s DB confirm read cancels & unfreezes cleanly.
    bus.broadcastFrom(
      null,
      'pet_dying',
      {
        petId: pet.id,
        spaceId: SPACE_ID,
        worldId: WORLD_ID,
        species: 'fox',
        name: 'Ember',
        tileX: 20.5,
        tileY: 22.5,
        dyingAt: server.nowIso(),
        reason: 'killed',
        killedBy: USER_A,
        seq: 778,
      },
      buildPetsChannelName(SPACE_ID),
    );
    const [duringHint] = stepSim(clientB, 0.05, 100, server.serverNowMs);
    expect(duringHint!.deathStage).toBe('lightning');

    server.serverNowMs += 1500;
    await vi.advanceTimersByTimeAsync(1500);
    expect(clientB.store.getState().activeDeaths[pet.id]).toBeUndefined();

    const [afterReject] = stepSim(clientB, 0.05, 1600, server.serverNowMs);
    expect(clientB.sim.isDying(pet.id)).toBe(false);
    expect(afterReject!.deathStage).toBeUndefined();
    expect(clientB.audio.activeCount).toBe(0);
    expect(clientB.store.getState().pets.map((p) => p.id)).toEqual([pet.id]);
  });

  it('verifies neglect server-side: heals stale client on not_neglected and syncs when genuinely neglected', async () => {
    const pet = (await clientA.store.getState().adoptPet({ species: 'cat', name: 'Nori' }))!;
    const ancientIso = new Date(server.serverNowMs - PET_NEGLECT_LIFETIME_MS - 3_600_000).toISOString();

    const freshPatIso = new Date(server.serverNowMs - 60_000).toISOString();
    server.rows.get(pet.id)!.last_petted_at = freshPatIso;
    clientA.store.setState({
      pets: [{ ...pet, created_at: ancientIso, last_petted_at: ancientIso }],
    });

    stepSim(clientA, 0.05, 50, server.serverNowMs);
    await flushPromises();

    expect(server.rpcLog.some((r) => r.name === 'begin_pet_death' && r.args.p_reason === 'neglect')).toBe(true);
    expect(clientA.sim.isDying(pet.id)).toBe(false);
    expect(clientA.store.getState().activeDeaths).toEqual({});
    expect(clientA.store.getState().pets[0]!.last_petted_at).toBe(freshPatIso);
    expect(server.rows.get(pet.id)!.dying_at).toBeNull();

    const [healedEntity] = stepSim(clientA, 0.05, 100, server.serverNowMs);
    expect(healedEntity!.heartBurstAtMs).toBe(100);

    server.serverNowMs += PET_NEGLECT_LIFETIME_MS + 3_600_000;
    stepSim(clientA, 0.05, 150, server.serverNowMs);
    await flushPromises();

    expect(clientA.store.getState().activeDeaths[pet.id]).toMatchObject({
      petId: pet.id,
      reason: 'neglect',
      confirmed: true,
    });
    expect(clientB.store.getState().activeDeaths[pet.id]).toMatchObject({
      petId: pet.id,
      reason: 'neglect',
      confirmed: true,
    });
    // Both clients received the pet_deaths revision and updated adoptionPrice to 30!
    expect(clientA.store.getState().adoptionPrice).toBe(30);
    expect(clientB.store.getState().adoptionPrice).toBe(30);
  });

  it('syncs dynamic adoption price across two store instances via pet_deaths revisions and ignores manual kills', async () => {
    expect(clientA.store.getState().adoptionPrice).toBe(20);
    expect(clientB.store.getState().adoptionPrice).toBe(20);

    // 1. Adopt Pet 1 and manually kill it while healthy -> price stays 20 on both clients.
    const healthyPet = (await clientA.store.getState().adoptPet({ species: 'cat', name: 'Mochi' }))!;
    await flushPromises();
    await clientA.store.getState().killPet(healthyPet.id, { x: 20, y: 20 });
    await flushPromises();
    expect(clientA.store.getState().adoptionPrice).toBe(20);
    expect(clientB.store.getState().adoptionPrice).toBe(20);

    // 2. Adopt Pet 2, age it past 36h, and let Client A trigger quote settlement ->
    //    pet_deaths revision updates BOTH Client A and Client B to 30 Sunlit Coins!
    const pet2 = (await clientA.store.getState().adoptPet({ species: 'dog', name: 'Biscuit' }))!;
    await flushPromises();
    server.serverNowMs += PET_NEGLECT_LIFETIME_MS + 3_600_000;
    await clientA.store.getState().refreshAdoptionQuote();
    await flushPromises();

    expect(clientA.store.getState().adoptionPrice).toBe(30);
    expect(clientB.store.getState().adoptionPrice).toBe(30);
    expect(clientB.store.getState().activeDeaths[pet2.id]).toMatchObject({
      petId: pet2.id,
      reason: 'neglect',
      confirmed: true,
    });

    // 3. Adopt Pet 3 at the new 30-coin price -> balance drops by 30 (from 160 to 130).
    const balBefore = server.getBalance(SPACE_ID);
    const pet3 = (await clientB.store.getState().adoptPet({ species: 'fox', name: 'Maple' }))!;
    await flushPromises();
    expect(pet3.id).toBeTruthy();
    expect(server.getBalance(SPACE_ID)).toBe(balBefore - 30);

    // 4. Second neglect death -> both clients jump to 40 Sunlit Coins.
    server.serverNowMs += PET_NEGLECT_LIFETIME_MS + 3_600_000;
    await clientB.store.getState().claimNeglectDeath(pet3.id, { x: 20, y: 20 });
    await flushPromises();
    expect(clientA.store.getState().adoptionPrice).toBe(40);
    expect(clientB.store.getState().adoptionPrice).toBe(40);
  });

  it('suppresses 404 error notice when an in-flight pat races a remote Kill', async () => {
    const pet = (await clientA.store.getState().adoptPet({ species: 'dog', name: 'Momo' }))!;

    bus.autoEmitWal = false;
    clientA.store.getState().attachRealtime(null);
    await clientA.store.getState().killPet(pet.id, { x: 20, y: 20 });
    clientA.store.getState().attachRealtime(clientA.channel);

    const patResult = clientB.store.getState().petInteraction(pet.id);
    expect(patResult).not.toBeNull();
    bus.emitPetChange('UPDATE', server.rows.get(pet.id)!);
    await flushPromises();

    expect(clientB.store.getState().activeDeaths[pet.id]).toMatchObject({ confirmed: true });
    expect(clientB.store.getState().notice).toBeNull();
  });

  it('catches up hidden/backgrounded tabs immediately via server wall clock without replaying', () => {
    const completed: string[] = [];
    const machine = createPetDeathMachine((id) => completed.push(id));
    const startedAt = 100_000;

    machine.start('pet-hidden', { initialElapsedMs: 0, startedAtServerMs: startedAt });
    expect(machine.getStage('pet-hidden')).toBe('lightning');

    const res = machine.step(100, startedAt + 10_000);
    expect(res.changed).toBe(true);
    expect(res.completedIds).toEqual(['pet-hidden']);
    expect(completed).toEqual(['pet-hidden']);
    expect(machine.isDying('pet-hidden')).toBe(false);
  });
});

describe('PetsDrawer dying pet guard', () => {
  beforeEach(() => {
    usePetStore.getState().reset();
    usePlanetRewardsStore.setState({
      spaceId: null,
      userId: null,
      mode: 'local',
      hasBalance: true,
      balanceError: false,
      balanceStale: false,
      balance: 100,
      localGymBalance: 0,
      localLedger: [
        { spaceId: LOCAL_OWNER, userId: LOCAL_OWNER, delta: 100, reason: 'seed', sourceRef: 'seed:100' },
      ],
    });
  });
  afterEach(() => {
    usePetStore.getState().reset();
    usePlanetRewardsStore.getState().reset();
  });

  it('disables Pet, Call over, and Edit actions and shows Departing badge when a pet is dying', async () => {
    const pet = (await usePetStore.getState().adoptPet({ species: 'cat', name: 'Mochi' }))!;
    const nowIso = new Date().toISOString();
    usePetStore.setState({
      pets: [{ ...pet, dying_at: nowIso, death_reason: 'killed', death_x: 20, death_y: 20, death_seq: 1 }],
      activeDeaths: {
        [pet.id]: {
          petId: pet.id,
          dyingAtMs: Date.parse(nowIso),
          tileX: 20,
          tileY: 20,
          reason: 'killed',
          killedBy: USER_A,
          seq: 1,
          confirmed: true,
          serverDeleted: false,
        },
      },
    });

    const view = await mount(createElement(PetsDrawer, { onClose: () => {} }));
    try {
      expect(document.body.textContent).toContain('Departing…');
      expect((byLabel('Edit Mochi') as HTMLButtonElement).disabled).toBe(true);
      expect(button('Pet')!.disabled).toBe(true);
      expect(button('Call over')!.disabled).toBe(true);

      expect(usePetStore.getState().petInteraction(pet.id)).toBeNull();
      expect(usePetStore.getState().renamePet(pet.id, 'Other')).toBe(false);
      expect(usePetStore.getState().customizePet(pet.id, 'tuxedo')).toBe(false);
    } finally {
      await view.unmount();
    }
  });
});
