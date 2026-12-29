/**
 * Space-scoped Supabase Realtime bridge for shared planet pets.
 *
 * Uses two channels on the shared authenticated `SupabaseClient`:
 * 1. Dedicated database channel (`space:${spaceId}:pets:db`):
 *    - `postgres_changes` (`INSERT`, `UPDATE`) on `public.pets` filtered by
 *      `space_id=eq.${spaceId}` for authoritative pet state.
 *    - `postgres_changes` (`INSERT`, `UPDATE`) on `public.space_sync_versions`
 *      filtered by `space_id=eq.${spaceId}` (`stream === 'pet_removals'` or
 *      `stream === 'pet_deaths'`) to schedule a scoped list/quote refresh that
 *      reconciles deleted pets and dynamic adoption pricing without relying on
 *      unfiltered or primary-key-only DELETE payloads.
 * 2. Ephemeral broadcast channel (`space:${spaceId}:pets`):
 *    - Keeps existing public broadcast channel behaviour for low-latency
 *      ephemeral hints (`pet_dying`, `pet_called`).
 *    - Legacy `pet_patted` / `pet_care` broadcasts never write authoritative
 *      state directly; they act solely as a hint to verify against Postgres.
 */

import type {
  RealtimeChannel,
  RealtimePostgresChangesPayload,
  SupabaseClient,
} from '@supabase/supabase-js';
import { parseSpaceSyncVersion } from '@/features/rewards/rewardsSync';
import {
  normalizePetRow,
  type Pet,
  type PetDeathReason,
  type PetSpecies,
} from '@/lib/supabase/client';

const VALID_SPECIES: readonly PetSpecies[] = ['cat', 'dog', 'bunny', 'fox', 'shiba', 'owl'];

export function buildPetsChannelName(spaceId: string): string {
  return `space:${spaceId}:pets`;
}

export function buildPetsDbChannelName(spaceId: string): string {
  return `space:${spaceId}:pets:db`;
}

/**
 * Estimates `serverNowMs - localNowMs` from RPC `server_now` responses so
 * synchronized death elapsed-time calculations stay accurate across skewed clocks.
 */
export class ServerClock {
  private offsetMs = 0;
  private hasSample = false;
  private bestRttMs = Infinity;

  constructor(private readonly localNow: () => number = () => Date.now()) {}

  recordSample(serverNowIso: string, reqStartMs: number, reqEndMs: number): number | null {
    const serverMs = Date.parse(serverNowIso);
    if (!Number.isFinite(serverMs)) return null;
    const rttMs = Math.max(0, reqEndMs - reqStartMs);
    const midpointMs = reqStartMs + rttMs / 2;
    const sampleOffset = serverMs - midpointMs;

    if (!this.hasSample || Math.abs(sampleOffset - this.offsetMs) > 30_000) {
      this.offsetMs = sampleOffset;
      this.bestRttMs = rttMs;
      this.hasSample = true;
    } else if (rttMs <= this.bestRttMs) {
      this.offsetMs = sampleOffset;
      this.bestRttMs = rttMs;
    } else {
      this.offsetMs = this.offsetMs * 0.75 + sampleOffset * 0.25;
      this.bestRttMs = Math.min(this.bestRttMs * 1.15 + 10, 10_000);
    }
    return this.offsetMs;
  }

  nowMs(): number {
    return this.localNow() + this.offsetMs;
  }

  getOffsetMs(): number {
    return this.offsetMs;
  }

  isCalibrated(): boolean {
    return this.hasSample;
  }

  reset(): void {
    this.offsetMs = 0;
    this.hasSample = false;
    this.bestRttMs = Infinity;
  }
}

export interface PetDyingBroadcastPayload {
  petId: string;
  spaceId: string;
  worldId: string | null;
  species: PetSpecies;
  name: string;
  tileX: number;
  tileY: number;
  dyingAt: string;
  reason: PetDeathReason;
  killedBy: string | null;
  seq: number;
}

export interface PetCalledBroadcastPayload {
  petId: string;
  x: number;
  y: number;
  callerId: string;
  sentAt: number;
}

export interface PetPattedBroadcastPayload {
  petId: string;
  lastPettedAt: string;
  energy: number;
  byUserId: string;
}

export interface PetRealtimeSender {
  sendPetDying(payload: PetDyingBroadcastPayload): void;
  sendPetCalled(payload: PetCalledBroadcastPayload): void;
}

export type PetRealtimeClient = Pick<SupabaseClient, 'channel' | 'removeChannel'>;

export interface PetRealtimeOptions {
  client: PetRealtimeClient;
  spaceId: string;
  userId: string;
  onInsert?: (pet: Pet) => void;
  onUpdate?: (pet: Pet) => void;
  onRemovalRevision?: (revision: number) => void;
  onDeathRevision?: (revision: number) => void;
  onPetDying?: (payload: PetDyingBroadcastPayload) => void;
  onPetCalled?: (payload: PetCalledBroadcastPayload) => void;
  /** Legacy care broadcast hint: triggers verification refresh only, never writes state directly. */
  onPetCareHint?: (petId: string) => void;
  onSubscribed?: () => void;
  onStatusChange?: (status: string) => void;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

export function parsePetDyingPayload(value: unknown): PetDyingBroadcastPayload | null {
  if (!isObject(value)) return null;
  const petId = typeof value.petId === 'string' && value.petId.length > 0 ? value.petId : null;
  const spaceId = typeof value.spaceId === 'string' && value.spaceId.length > 0 ? value.spaceId : null;
  const dyingAt =
    typeof value.dyingAt === 'string' && Number.isFinite(Date.parse(value.dyingAt))
      ? value.dyingAt
      : null;
  const reason = value.reason === 'killed' || value.reason === 'neglect' ? value.reason : null;
  const tileX = finiteNumber(value.tileX);
  const tileY = finiteNumber(value.tileY);
  const seq = finiteNumber(value.seq);
  const species =
    typeof value.species === 'string' && (VALID_SPECIES as readonly string[]).includes(value.species)
      ? (value.species as PetSpecies)
      : null;

  if (!petId || !spaceId || !dyingAt || !reason || tileX === null || tileY === null || seq === null || !species) {
    return null;
  }
  if (tileX < 0 || tileX > 64 || tileY < 0 || tileY > 64) return null;

  return {
    petId,
    spaceId,
    worldId: typeof value.worldId === 'string' && value.worldId.length > 0 ? value.worldId : null,
    species,
    name: typeof value.name === 'string' ? value.name : '',
    tileX,
    tileY,
    dyingAt,
    reason,
    killedBy: typeof value.killedBy === 'string' && value.killedBy.length > 0 ? value.killedBy : null,
    seq,
  };
}

export function parsePetCalledPayload(value: unknown): PetCalledBroadcastPayload | null {
  if (!isObject(value)) return null;
  const petId = typeof value.petId === 'string' && value.petId.length > 0 ? value.petId : null;
  const callerId = typeof value.callerId === 'string' && value.callerId.length > 0 ? value.callerId : null;
  const x = finiteNumber(value.x);
  const y = finiteNumber(value.y);
  const sentAt = finiteNumber(value.sentAt);
  if (!petId || !callerId || x === null || y === null || sentAt === null) return null;
  if (x < 0 || x > 64 || y < 0 || y > 64) return null;
  return { petId, x, y, callerId, sentAt };
}

export function parsePetPattedPayload(value: unknown): PetPattedBroadcastPayload | null {
  if (!isObject(value)) return null;
  const petId = typeof value.petId === 'string' && value.petId.length > 0 ? value.petId : null;
  const byUserId = typeof value.byUserId === 'string' && value.byUserId.length > 0 ? value.byUserId : null;
  const lastPettedAt =
    typeof value.lastPettedAt === 'string' && Number.isFinite(Date.parse(value.lastPettedAt))
      ? value.lastPettedAt
      : null;
  const energy = finiteNumber(value.energy);
  if (!petId || !byUserId || !lastPettedAt || energy === null) return null;
  return {
    petId,
    byUserId,
    lastPettedAt,
    energy: Math.min(100, Math.max(0, Math.round(energy))),
  };
}

export class PetRealtimeChannel implements PetRealtimeSender {
  private readonly client: PetRealtimeClient;
  private readonly spaceId: string;
  private readonly userId: string;
  private readonly options: PetRealtimeOptions;
  private dbChannel: RealtimeChannel | null = null;
  private broadcastChannel: RealtimeChannel | null = null;
  private dbSubscribed = false;
  private broadcastSubscribed = false;
  private connected = false;

  constructor(options: PetRealtimeOptions) {
    this.client = options.client;
    this.spaceId = options.spaceId;
    this.userId = options.userId;
    this.options = options;
  }

  getChannelName(): string {
    return buildPetsChannelName(this.spaceId);
  }

  getDbChannelName(): string {
    return buildPetsDbChannelName(this.spaceId);
  }

  isSubscribed(): boolean {
    return this.dbSubscribed;
  }

  connect(): void {
    this.disconnect();
    this.connected = true;

    const filter = `space_id=eq.${this.spaceId}`;

    // 1. Dedicated database channel for authoritative pet INSERT/UPDATE and removal revisions.
    const dbChannel = this.client.channel(this.getDbChannelName(), {
      config: {
        postgres_changes_options: { wait: true },
      },
    });

    const handlePetChange = (
      payload: RealtimePostgresChangesPayload<Record<string, unknown>>,
    ) => {
      if (!this.connected || this.dbChannel !== dbChannel) return;
      this.handlePetPostgresChange(payload);
    };

    dbChannel.on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'pets',
        filter,
      },
      handlePetChange,
    );

    dbChannel.on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'pets',
        filter,
      },
      handlePetChange,
    );

    const handleSyncVersion = (
      payload: RealtimePostgresChangesPayload<Record<string, unknown>>,
    ) => {
      if (!this.connected || this.dbChannel !== dbChannel) return;
      const removalRevision = parseSpaceSyncVersion(payload, this.spaceId, 'pet_removals');
      if (removalRevision !== null) {
        this.options.onRemovalRevision?.(removalRevision);
        return;
      }
      const deathRevision = parseSpaceSyncVersion(payload, this.spaceId, 'pet_deaths');
      if (deathRevision !== null) {
        this.options.onDeathRevision?.(deathRevision);
      }
    };

    dbChannel.on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'space_sync_versions',
        filter,
      },
      handleSyncVersion,
    );

    dbChannel.on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'space_sync_versions',
        filter,
      },
      handleSyncVersion,
    );

    this.dbChannel = dbChannel;

    dbChannel.subscribe((status) => {
      if (!this.connected || this.dbChannel !== dbChannel) return;
      const isNowSubscribed = status === 'SUBSCRIBED';
      this.dbSubscribed = isNowSubscribed;
      this.options.onStatusChange?.(status);
      if (isNowSubscribed) {
        this.options.onSubscribed?.();
      }
    });

    // 2. Existing broadcast channel for ephemeral hints (calls and death hints).
    const broadcastChannel = this.client.channel(this.getChannelName(), {
      config: {
        broadcast: { self: false },
      },
    });

    broadcastChannel.on('broadcast', { event: 'pet_dying' }, ({ payload }) => {
      if (!this.connected || this.broadcastChannel !== broadcastChannel) return;
      const parsed = parsePetDyingPayload(payload);
      if (!parsed || parsed.spaceId !== this.spaceId) return;
      this.options.onPetDying?.(parsed);
    });

    broadcastChannel.on('broadcast', { event: 'pet_called' }, ({ payload }) => {
      if (!this.connected || this.broadcastChannel !== broadcastChannel) return;
      const parsed = parsePetCalledPayload(payload);
      if (!parsed || parsed.callerId === this.userId) return;
      this.options.onPetCalled?.(parsed);
    });

    const handleLegacyCareHint = ({ payload }: { payload: unknown }) => {
      if (!this.connected || this.broadcastChannel !== broadcastChannel) return;
      const parsed = parsePetPattedPayload(payload);
      if (!parsed || parsed.byUserId === this.userId) return;
      this.options.onPetCareHint?.(parsed.petId);
    };

    broadcastChannel.on('broadcast', { event: 'pet_patted' }, handleLegacyCareHint);
    broadcastChannel.on('broadcast', { event: 'pet_care' }, handleLegacyCareHint);

    this.broadcastChannel = broadcastChannel;

    broadcastChannel.subscribe((status) => {
      if (!this.connected || this.broadcastChannel !== broadcastChannel) return;
      this.broadcastSubscribed = status === 'SUBSCRIBED';
    });
  }

  private handlePetPostgresChange(
    payload: RealtimePostgresChangesPayload<Record<string, unknown>>,
  ): void {
    if (payload.eventType !== 'INSERT' && payload.eventType !== 'UPDATE') return;
    if (!isObject(payload.new)) return;
    if (typeof payload.new.id !== 'string' || payload.new.id.length === 0) return;
    // Require exact matching space_id; never accept missing or mismatched space_id.
    if (payload.new.space_id !== this.spaceId) return;

    const normalized = normalizePetRow(payload.new);
    if (payload.eventType === 'INSERT') {
      this.options.onInsert?.(normalized);
    } else {
      this.options.onUpdate?.(normalized);
    }
  }

  sendPetDying(payload: PetDyingBroadcastPayload): void {
    if (!this.connected || !this.broadcastChannel || !this.broadcastSubscribed) return;
    void this.broadcastChannel.send({
      type: 'broadcast',
      event: 'pet_dying',
      payload,
    });
  }

  sendPetCalled(payload: PetCalledBroadcastPayload): void {
    if (!this.connected || !this.broadcastChannel || !this.broadcastSubscribed) return;
    void this.broadcastChannel.send({
      type: 'broadcast',
      event: 'pet_called',
      payload,
    });
  }

  disconnect(): void {
    this.connected = false;
    this.dbSubscribed = false;
    this.broadcastSubscribed = false;
    if (this.dbChannel) {
      const ch = this.dbChannel;
      this.dbChannel = null;
      void this.client.removeChannel(ch);
    }
    if (this.broadcastChannel) {
      const ch = this.broadcastChannel;
      this.broadcastChannel = null;
      void this.client.removeChannel(ch);
    }
  }
}
