// @vitest-environment happy-dom
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAtriumWorld } from '@/engine/atriumWorld';
import { PetSimulationController } from '@/engine/petSimController';
import type { PetDeathStage } from '@/engine/types';
import { ReaperAudioController, type ReaperSoundPlayer } from '@/lib/audio/reaper';
import {
  normalizePetRow,
  RequestError,
  type BeginPetDeathResult,
  type FinalizePetDeathResult,
  type Pet,
  type PetDeathReason,
  type SweepStalePetDeathsResult,
} from '@/lib/supabase/client';
import type { FeatureScope, petsApi } from '@/lib/supabase/features';
import { button, byLabel, mount } from '../../shared/__tests__/dom';
import { createPetDeathMachine, PET_DEATH_TIMINGS } from '../petDeath';
import { PET_NEGLECT_LIFETIME_MS } from '../petLife';
import {
  buildPetsChannelName,
  PetRealtimeChannel,
  ServerClock,
  type PetRealtimeClient,
} from '../petRealtime';
import { PetsDrawer } from '../PetsDrawer';
import { createPetStore, usePetStore } from '../petStore';

const { grid } = createAtriumWorld();

const SPACE_ID = '00000000-0000-4000-8000-000000000010';
const WORLD_ID = '00000000-0000-4000-8000-000000000020';
const USER_A = '00000000-0000-4000-8000-000000000001';
const USER_B = '00000000-0000-4000-8000-000000000002';

type ListenerEntry = {
  type: 'broadcast' | 'postgres_changes';
  event: string;
  handler: (payload: unknown) => void;
};

/**
 * In-memory Realtime bus implementing both `broadcast` and `postgres_changes`
 * on `space:<spaceId>:pets`, with optional delayed WAL delivery for deduplication tests.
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

  emitPostgresChange(
    eventType: 'INSERT' | 'UPDATE' | 'DELETE',
    row: Record<string, unknown>,
    oldRow: Record<string, unknown> = {},
  ): void {
    const spaceId = String(row.space_id ?? oldRow.space_id ?? '');
    const channelName = buildPetsChannelName(spaceId);
    for (const ch of this.channels) {
      if (ch.name !== channelName || !ch.subscribed) continue;
      ch.fire('postgres_changes', '*', {
        eventType,
        schema: 'public',
        table: 'pets',
        new: eventType === 'DELETE' ? {} : structuredClone(row),
        old: eventType === 'DELETE' ? structuredClone(oldRow) : structuredClone(oldRow),
      });
    }
  }

  broadcastFrom(sender: FakePetChannel | null, event: string, payload: unknown, targetChannelName?: string): void {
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

  on(type: 'broadcast' | 'postgres_changes', filter: { event?: string }, handler: (payload: unknown) => void) {
    this.listeners.push({ type, event: filter.event ?? '*', handler });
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
 * In-memory Postgres mirror for `public.pets` implementing migration 006 semantics:
 * - Hardened UPDATE RLS (`dying_at is null`)
 * - `begin_pet_death` CAS + 36h server neglect re-verification
 * - `finalize_pet_death` 5200ms guard
 * - `sweep_stale_pet_deaths` 12000ms threshold
 */
class FakePetsServer {
  readonly rows = new Map<string, Record<string, unknown>>();
  serverNowMs = Date.parse('2026-12-28T16:00:00.000Z');
  deathSeq = 0;
  readonly rpcLog: Array<{ name: string; args: Record<string, unknown> }> = [];
  /** Optional hook to delay or intercept `list` calls (e.g. concurrent edit tests). */
  onList?: () => Promise<void> | void;

  constructor(private readonly bus: FakePetRealtimeBus) {}

  nowIso(): string {
    return new Date(this.serverNowMs).toISOString();
  }

  createApi(): typeof petsApi {
    return {
      list: async (scope: FeatureScope): Promise<Pet[]> => {
        if (this.onList) await this.onList();
        return [...this.rows.values()]
          .filter((r) => r.space_id === scope.spaceId)
          .map((r) => normalizePetRow(structuredClone(r)));
      },
      get: async (scope: FeatureScope, id: string): Promise<Pet | null> => {
        const row = this.rows.get(id);
        if (!row || row.space_id !== scope.spaceId) return null;
        return normalizePetRow(structuredClone(row));
      },
      insert: async (scope: FeatureScope, pet: Pet): Promise<Pet> => {
        const stored: Record<string, unknown> = {
          ...structuredClone(pet),
          space_id: scope.spaceId,
          world_id: scope.worldId ?? null,
          created_by: scope.userId,
          // Simulate PostgREST numeric string serialization
          x: String(pet.x),
          y: String(pet.y),
          dying_at: null,
          death_reason: null,
          killed_by: null,
          death_x: null,
          death_y: null,
          death_seq: null,
        };
        this.rows.set(pet.id, stored);
        if (this.bus.autoEmitWal) this.bus.emitPostgresChange('INSERT', stored);
        return normalizePetRow(structuredClone(stored));
      },
      adopt: async (scope: FeatureScope, pet: Pet): Promise<Pet> => {
        return this.createApi().insert(scope, { ...pet, species_id: pet.species });
      },
      update: async (_scope: FeatureScope, id: string, patch: Partial<Pet>): Promise<Pet | null> => {
        const existing = this.rows.get(id);
        // Mirror migration 006 `pets_update`: rejects edits once `dying_at` is set.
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
        if (this.bus.autoEmitWal) this.bus.emitPostgresChange('UPDATE', updated, prev);
        return normalizePetRow(structuredClone(updated));
      },
      boost: async (scope: FeatureScope, id: string, patch): Promise<Pet | null> => {
        return this.createApi().update(scope, id, patch);
      },
      remove: async (_scope: FeatureScope, id: string): Promise<void> => {
        const existing = this.rows.get(id);
        if (!existing) return;
        this.rows.delete(id);
        if (this.bus.autoEmitWal) this.bus.emitPostgresChange('DELETE', {}, existing);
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

        if (reason === 'neglect') {
          const refIso = String(row.last_petted_at ?? row.created_at);
          if (Date.parse(refIso) > this.serverNowMs - PET_NEGLECT_LIFETIME_MS) {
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
        }

        const prev = structuredClone(row);
        const deathX = Math.round(Math.min(64, Math.max(0, at?.x ?? Number(row.x))) * 100) / 100;
        const deathY = Math.round(Math.min(64, Math.max(0, at?.y ?? Number(row.y))) * 100) / 100;
        const seq = ++this.deathSeq;
        row.dying_at = serverNow;
        row.death_reason = reason;
        row.killed_by = reason === 'killed' ? scope.userId : null;
        row.death_x = String(deathX);
        row.death_y = String(deathY);
        row.death_seq = String(seq);

        if (this.bus.autoEmitWal) this.bus.emitPostgresChange('UPDATE', row, prev);

        return {
          status: 'claimed',
          pet_id: String(row.id),
          space_id: String(row.space_id),
          world_id: row.world_id ? String(row.world_id) : null,
          species: row.species as Pet['species'],
          name: String(row.name),
          dying_at: serverNow,
          death_reason: reason,
          killed_by: reason === 'killed' ? scope.userId : null,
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
        if (this.bus.autoEmitWal) this.bus.emitPostgresChange('DELETE', {}, row);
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
            if (this.bus.autoEmitWal) this.bus.emitPostgresChange('DELETE', {}, row);
          }
        }
        return { deleted_ids: deletedIds, server_now: this.nowIso() };
      },
    };
  }
}

interface TestClient {
  userId: string;
  scope: FeatureScope;
  store: ReturnType<typeof createPetStore>;
  channel: PetRealtimeChannel;
  sim: PetSimulationController;
  audio: ReaperAudioController;
  playedSounds: string[];
  stageHistory: Array<Record<string, PetDeathStage>>;
  disconnect(): void;
}

function createTestClient(
  bus: FakePetRealtimeBus,
  server: FakePetsServer,
  userId: string,
  options: { clockSkewMs?: number; broadcastConfirmDelayMs?: number } = {},
): TestClient {
  const skew = options.clockSkewMs ?? 0;
  const store = createPetStore({
    api: server.createApi(),
    now: () => server.serverNowMs + skew,
    broadcastConfirmDelayMs: options.broadcastConfirmDelayMs ?? 1500,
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

  const channel = new PetRealtimeChannel({
    client: bus.createClient(),
    spaceId: SPACE_ID,
    userId,
    onInsert: (pet) => store.getState().applyRemoteInsert(pet),
    onUpdate: (pet) => store.getState().applyRemoteUpdate(pet),
    onDelete: (petId) => store.getState().applyRemoteDelete(petId),
    onPetDying: (payload) => store.getState().applyBroadcastDeathHint(payload),
    onPetCalled: (payload) => store.getState().applyRemoteCall(payload),
    onPetPatted: (payload) => store.getState().applyRemotePat(payload),
    onSubscribed: () => void store.getState().sweepStaleAndRefresh(),
  });

  return {
    userId,
    scope,
    store,
    channel,
    sim,
    audio,
    playedSounds,
    stageHistory,
    disconnect() {
      store.getState().attachRealtime(null);
      channel.disconnect();
      sim.destroy();
      audio.stopAll();
      store.getState().reset();
    },
  };
}

async function connectClient(client: TestClient): Promise<void> {
  await client.store.getState().hydrate(client.scope, { sweepStale: true });
  client.channel.connect();
  client.store.getState().attachRealtime(client.channel);
}

async function flushPromises(turns = 10): Promise<void> {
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

  it('syncs adopt, rename, coat customize, pat, call-over, and delete live across two clients', async () => {
    // 1. User A adopts a pet -> User B sees it immediately via postgres_changes INSERT
    const adopted = (await clientA.store.getState().adoptPet({
      species: 'cat',
      variant: 'classic',
      name: 'Mochi',
      x: 20.5,
      y: 22.5,
    }))!;
    expect(clientB.store.getState().pets).toHaveLength(1);
    expect(clientB.store.getState().pets[0]).toMatchObject({
      id: adopted.id,
      name: 'Mochi',
      species: 'cat',
      x: 20.5,
      y: 22.5,
      dying_at: null,
    });

    // User B's pet drifts to sleepy energy 35 locally; User A's rename must preserve User B's vitals drift
    clientB.store.getState().setVitals(adopted.id, { mood: 'sleepy', energy: 35 });

    // 2. User A renames and customizes coat -> User B updates live while preserving local energy/mood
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

    // 3. User A pats pet -> User B receives heart burst + loved mood + last_petted_at live
    stepSim(clientB, 0.05, 50);
    const patted = clientA.store.getState().petInteraction(adopted.id, { x: 21.25, y: 23.5 })!;
    await flushPromises();

    expect(clientB.store.getState().pets[0]).toMatchObject({
      mood: 'loved',
      last_petted_at: patted.last_petted_at,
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

    // 5. Remote non-dying delete removes pet cleanly on User B and tombstones it
    clientA.store.getState().removePet(adopted.id);
    await flushPromises();
    expect(clientB.store.getState().pets).toEqual([]);
  });

  it('syncs canonical coat updates to partner sim in-place without resetting position and guards against stale out-of-order WAL', async () => {
    const adopted = (await clientA.store.getState().adoptPet({
      species: 'cat',
      variant: 'classic',
      name: 'Miso',
      x: 20.5,
      y: 22.5,
    }))!;
    expect(adopted.variant).toBe('ginger-marmalade');
    expect(clientB.store.getState().pets[0]!.variant).toBe('ginger-marmalade');

    // Let Client B's pet roam so its live position moves away from spawn.
    for (let i = 1; i <= 40; i++) {
      stepSim(clientB, 0.05, i * 50);
    }
    const posBefore = clientB.sim.getPetPosition(adopted.id)!;

    // Pause WAL so we can control exact out-of-order delivery for rapid clicks.
    bus.autoEmitWal = false;

    // Click 1 at T+1000ms: tuxedo-ink
    server.serverNowMs += 1000;
    expect(clientA.store.getState().customizePet(adopted.id, 'tuxedo-ink')).toBe(true);
    await flushPromises();
    const wal1 = structuredClone(server.rows.get(adopted.id)!);
    expect(wal1.variant).toBe('tuxedo-ink');

    // Click 2 at T+2000ms: silver-tabby
    server.serverNowMs += 1000;
    expect(clientA.store.getState().customizePet(adopted.id, 'silver-tabby')).toBe(true);
    await flushPromises();
    const wal2 = structuredClone(server.rows.get(adopted.id)!);
    expect(wal2.variant).toBe('silver-tabby');

    // Delayed WAL echo from Click 1 arrives AFTER Click 2 already settled -> Client A keeps silver-tabby!
    bus.emitPostgresChange('UPDATE', wal1);
    expect(clientA.store.getState().pets[0]!.variant).toBe('silver-tabby');

    // WAL for Click 2 arrives on Client B -> Client B updates store & PetEntity in-place without resetting position!
    bus.emitPostgresChange('UPDATE', wal2);
    expect(clientB.store.getState().pets[0]!.variant).toBe('silver-tabby');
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

  it('canonicalizes legacy DB rows (classic, legacy slugs, hexes, appearance fallback) on hydration and realtime updates', () => {
    const classicCat = normalizePetRow({ id: 'p1', space_id: SPACE_ID, species: 'cat', variant: 'classic' });
    const smokeCat = normalizePetRow({ id: 'p2', space_id: SPACE_ID, species: 'cat', variant: 'smoke' });
    const hexDog = normalizePetRow({ id: 'p3', space_id: SPACE_ID, species: 'dog', variant: '#8B5E45' });
    const appearanceFox = normalizePetRow({
      id: 'p4',
      space_id: SPACE_ID,
      species: 'fox',
      variant: '',
      appearance: { color: 'arctic' },
    });

    expect(classicCat.variant).toBe('ginger-marmalade');
    expect(smokeCat.variant).toBe('silver-tabby');
    expect(hexDog.variant).toBe('warm-chocolate');
    expect(appearanceFox.variant).toBe('arctic-snow');
  });

  it('reconciles refresh() per-row so concurrent local edits never discard remote adoptions or updates', async () => {
    const pet1 = (await clientA.store.getState().adoptPet({ species: 'fox', name: 'Maple' }))!;
    expect(clientB.store.getState().pets).toHaveLength(1);

    // Pause automatic WAL delivery so User A only learns of User B's adoption via refresh()
    bus.autoEmitWal = false;
    const pet2 = (await clientB.store.getState().adoptPet({ species: 'owl', name: 'Pip' }))!;

    // Intercept User A's refresh() mid-flight so User A concurrently edits pet1 while list() is pending
    let releaseList!: () => void;
    const listPending = new Promise<void>((resolve) => {
      releaseList = resolve;
    });
    let intercepted = false;
    server.onList = async () => {
      if (!intercepted) {
        intercepted = true;
        await listPending;
      }
    };

    const refreshPromise = clientA.store.getState().refresh();
    await flushPromises();

    // Concurrent local rename on pet1 AND optimistic adopt of pet3 while refresh is in flight!
    clientA.store.getState().renamePet(pet1.id, 'Saffron');
    const adoptPromise = clientA.store.getState().adoptPet({ species: 'bunny', name: 'Clover' });

    releaseList();
    await refreshPromise;
    const pet3 = (await adoptPromise)!;

    const aPets = clientA.store.getState().pets;
    expect(aPets.map((p) => p.id).sort()).toEqual([pet1.id, pet2.id, pet3.id].sort());
    expect(aPets.find((p) => p.id === pet1.id)!.name).toBe('Saffron');
    expect(aPets.find((p) => p.id === pet2.id)!.name).toBe('Pip');
    expect(aPets.find((p) => p.id === pet3.id)!.name).toBe('Clover');
  });

  it('synchronizes Kill via broadcast + delayed Postgres UPDATE with strict deduplication, identical freeze coords, and synced audio', async () => {
    const pet = (await clientA.store.getState().adoptPet({
      species: 'shiba',
      name: 'Yuzu',
      x: 20.5,
      y: 22.5,
    }))!;

    // Advance both sims so pets roam to different spots before Kill
    for (let i = 1; i <= 20; i++) {
      stepSim(clientA, 0.05, i * 50);
      stepSim(clientB, 0.05, i * 50);
    }

    // Hold WAL UPDATE so broadcast arrives first on User B, then WAL UPDATE arrives 200ms later
    bus.autoEmitWal = false;
    const killX = 21.4;
    const killY = 23.1;

    await clientA.store.getState().killPet(pet.id, { x: killX, y: killY });

    // User B already received pet_dying broadcast hint immediately
    expect(clientB.store.getState().activeDeaths[pet.id]).toMatchObject({
      petId: pet.id,
      tileX: killX,
      tileY: killY,
      confirmed: false,
    });

    // Both clients step at t=0 -> both freeze at exact (killX, killY) and enter 'lightning'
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

    // At t=200ms, durable postgres_changes UPDATE arrives -> deduped (confirms without restarting!)
    server.serverNowMs += 200;
    stepSim(clientA, 0.2, 1250, server.serverNowMs);
    stepSim(clientB, 0.2, 1250, server.serverNowMs);
    bus.autoEmitWal = true;
    bus.emitPostgresChange('UPDATE', server.rows.get(pet.id)!);

    expect(clientB.store.getState().activeDeaths[pet.id]!.confirmed).toBe(true);
    // Sound was NOT replayed / restarted
    expect(clientB.playedSounds).toEqual(['reaper.stage1_lightning']);
    expect(clientA.playedSounds).toEqual(['reaper.stage1_lightning']);

    // Pat vs Kill race: actions on dying pet are blocked locally on both clients
    expect(clientB.store.getState().petInteraction(pet.id)).toBeNull();
    expect(clientB.store.getState().renamePet(pet.id, 'Blocked')).toBe(false);

    // Step through remaining 5.5s sequence on both clients
    for (let t = 300; t <= PET_DEATH_TIMINGS.totalDurationMs + 300; t += 100) {
      server.serverNowMs += 100;
      stepSim(clientA, 0.1, 1250 + t, server.serverNowMs);
      stepSim(clientB, 0.1, 1250 + t, server.serverNowMs);
    }
    await flushPromises();

    // Both clients played all 3 Reaper audio stages in exact order and removed the pet cleanly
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

  it('does NOT cancel an active death animation when remote DELETE or refresh arrives early', async () => {
    const pet = (await clientA.store.getState().adoptPet({ species: 'cat', name: 'Miso' }))!;
    await clientA.store.getState().killPet(pet.id, { x: 20, y: 20 });

    // Advance both to t=5300ms (portal_descent with 200ms remaining)
    const startMs = server.serverNowMs;
    for (let elapsed = 0; elapsed <= 5300; elapsed += 100) {
      server.serverNowMs = startMs + elapsed;
      stepSim(clientA, 0.1, elapsed, server.serverNowMs);
      stepSim(clientB, 0.1, elapsed, server.serverNowMs);
    }

    expect(clientB.sim.isDying(pet.id)).toBe(true);
    expect(clientB.sim.getDeathSnapshot()[pet.id]).toBe('portal_descent');

    // User A finishes slightly early (clock +250ms ahead) and finalizes -> Postgres DELETE arrives on User B!
    server.serverNowMs = startMs + 5300;
    await server.createApi().finalizeDeath(clientA.scope, pet.id);
    expect(server.rows.size).toBe(0);

    // Also run a concurrent refresh() on User B returning []!
    await clientB.store.getState().refresh();

    // User B MUST STILL keep the pet and active death animation alive for its remaining 200ms!
    expect(clientB.store.getState().pets.map((p) => p.id)).toEqual([pet.id]);
    expect(clientB.store.getState().activeDeaths[pet.id]).toMatchObject({
      petId: pet.id,
      serverDeleted: true,
    });
    const [midPortal] = stepSim(clientB, 0.05, 5350, startMs + 5350);
    expect(midPortal!.deathStage).toBe('portal_descent');
    expect(clientB.sim.isDying(pet.id)).toBe(true);

    const finalizeCountBefore = server.rpcLog.filter((r) => r.name === 'finalize_pet_death').length;

    // 200ms later User B naturally hits 5500ms -> completes cleanly without redundant finalize RPC
    server.serverNowMs = startMs + 5550;
    const afterDone = stepSim(clientB, 0.2, 5550, server.serverNowMs);
    expect(afterDone).toEqual([]);
    expect(clientB.store.getState().pets).toEqual([]);
    expect(clientB.store.getState().activeDeaths).toEqual({});
    expect(server.rpcLog.filter((r) => r.name === 'finalize_pet_death').length).toBe(finalizeCountBefore);
  });

  it('seeks late joiners to serverNow - dying_at (even with skewed client clock) and skips stale >= 5.5s / > 12s rows', async () => {
    const pet = (await clientA.store.getState().adoptPet({ species: 'dog', name: 'Biscuit' }))!;
    await clientA.store.getState().killPet(pet.id, { x: 22.0, y: 19.0 });

    // Advance server clock 2100ms into the death sequence (reaper stage: 1200..3800ms)
    server.serverNowMs += 2100;

    // Late joiner C connects with a +45s skewed local clock!
    const clientC = createTestClient(bus, server, USER_B, { clockSkewMs: 45_000 });
    await connectClient(clientC);

    // Clock was calibrated by sweep_stale_pet_deaths -> enters directly in 'reaper', NOT 'lightning'
    const [cEntity] = stepSim(clientC, 0.05, 50);
    expect(cEntity!.deathStage).toBe('reaper');
    expect(cEntity!.position.x).toBe(22.0);
    expect(cEntity!.position.y).toBe(19.0);
    expect(clientC.playedSounds).toEqual(['reaper.stage2_bell_drone']);

    // Completes after remaining ~3400ms (total 5500ms since dying_at, NOT 5500ms from join!)
    for (let elapsed = 100; elapsed <= 3500; elapsed += 100) {
      server.serverNowMs += 100;
      stepSim(clientC, 0.1, 50 + elapsed);
    }
    expect(clientC.store.getState().pets).toEqual([]);
    clientC.disconnect();

    // Now test stale dying_at >= 5.5s (6.5s old) never replays when refreshed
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
    // Stale 6.5s row was finalized on server
    expect(server.rows.has(stalePet.id)).toBe(false);
    lateClientD.disconnect();

    // Now test abandoned >12s dying_at swept by sweep_stale_pet_deaths on load/reconnect/visibility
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

  it('rejects forged pet_dying broadcast hints: ignores unknown pets, cancels & unfreezes when DB row still has dying_at = null', async () => {
    vi.useFakeTimers();

    // 1. Broadcast hint for a pet NOT in local store is ignored completely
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

    // 2. Forged broadcast hint for a real living pet starts locally, then cancels & unfreezes after ~1.5s confirm read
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
    const [duringHint] = stepSim(clientB, 0.05, 100, server.serverNowMs);
    expect(duringHint!.deathStage).toBe('lightning');
    expect(clientB.sim.isDying(pet.id)).toBe(true);

    // Advance 1500ms -> confirming DB read sees dying_at === null -> cancels activeDeath!
    server.serverNowMs += 1500;
    await vi.advanceTimersByTimeAsync(1500);

    expect(clientB.store.getState().activeDeaths[pet.id]).toBeUndefined();

    // Next simulation frame cancels deathMachine, stops Reaper audio, and unfreezes pet back to alive!
    const [afterReject] = stepSim(clientB, 0.05, 1600, server.serverNowMs);
    expect(clientB.sim.isDying(pet.id)).toBe(false);
    expect(afterReject!.deathStage).toBeUndefined();
    expect(clientB.audio.activeCount).toBe(0);
    expect(clientB.store.getState().pets.map((p) => p.id)).toEqual([pet.id]);
  });

  it('verifies neglect server-side: heals stale client when partner recently patted (not_neglected) and syncs when genuinely neglected', async () => {
    const pet = (await clientA.store.getState().adoptPet({ species: 'cat', name: 'Nori' }))!;
    const ancientIso = new Date(server.serverNowMs - PET_NEGLECT_LIFETIME_MS - 3_600_000).toISOString();

    // Case 1: Client A believes pet is >36h neglected, while server has a fresh pat from User B!
    const freshPatIso = new Date(server.serverNowMs - 60_000).toISOString();
    server.rows.get(pet.id)!.last_petted_at = freshPatIso;
    clientA.store.setState({
      pets: [{ ...pet, created_at: ancientIso, last_petted_at: ancientIso }],
    });

    // Step Client A -> detects neglect locally -> calls begin_pet_death('neglect') instead of killing locally!
    stepSim(clientA, 0.05, 50, server.serverNowMs);
    await flushPromises();

    // Server returned not_neglected -> pet survived, was NOT frozen/killed, and healed to freshPatIso!
    expect(server.rpcLog.some((r) => r.name === 'begin_pet_death' && r.args.p_reason === 'neglect')).toBe(true);
    expect(clientA.sim.isDying(pet.id)).toBe(false);
    expect(clientA.store.getState().activeDeaths).toEqual({});
    expect(clientA.store.getState().pets[0]!.last_petted_at).toBe(freshPatIso);
    expect(server.rows.get(pet.id)!.dying_at).toBeNull();

    // Step one healed frame -> heart burst triggers and clears neglect claim guard
    const [healedEntity] = stepSim(clientA, 0.05, 100, server.serverNowMs);
    expect(healedEntity!.heartBurstAtMs).toBe(100);

    // Case 2: 37 hours later without any further petting -> genuinely neglected -> begin_pet_death('neglect') claims & syncs to both clients!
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
  });

  it('suppresses 404 error notice when an in-flight pat races a remote Kill', async () => {
    const pet = (await clientA.store.getState().adoptPet({ species: 'dog', name: 'Momo' }))!;

    // Simulate network race: User A's begin_pet_death committed on Postgres before broadcast/WAL reached User B.
    bus.autoEmitWal = false;
    clientA.store.getState().attachRealtime(null);
    await clientA.store.getState().killPet(pet.id, { x: 20, y: 20 });
    clientA.store.getState().attachRealtime(clientA.channel);

    // User B pats before seeing the kill -> server rejects UPDATE with 404 (dying_at IS NOT NULL).
    // WAL UPDATE arrives immediately after, so User B suppresses the error notice cleanly.
    const patResult = clientB.store.getState().petInteraction(pet.id);
    expect(patResult).not.toBeNull();
    bus.emitPostgresChange('UPDATE', server.rows.get(pet.id)!);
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

    // Tab hidden for 10 seconds -> RAF resumes with clamped dtMs=100ms, serverNow = startedAt + 10_000
    const res = machine.step(100, startedAt + 10_000);
    expect(res.changed).toBe(true);
    expect(res.completedIds).toEqual(['pet-hidden']);
    expect(completed).toEqual(['pet-hidden']);
    expect(machine.isDying('pet-hidden')).toBe(false);
  });
});

describe('PetsDrawer dying pet guard', () => {
  beforeEach(() => usePetStore.getState().reset());
  afterEach(() => usePetStore.getState().reset());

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

      // Store mutations also refuse dying pet
      expect(usePetStore.getState().petInteraction(pet.id)).toBeNull();
      expect(usePetStore.getState().renamePet(pet.id, 'Other')).toBe(false);
      expect(usePetStore.getState().customizePet(pet.id, 'tuxedo')).toBe(false);
    } finally {
      await view.unmount();
    }
  });
});
