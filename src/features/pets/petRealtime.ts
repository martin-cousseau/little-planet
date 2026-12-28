/**
 * Space-scoped Supabase Realtime bridge for shared planet pets (`space:${spaceId}:pets`).
 *
 * Reuses the single authenticated `SupabaseClient` owned by `CoupleRealtimeManager`:
 * - `postgres_changes` (`event: '*'`, `public.pets`, `filter: 'space_id=eq.${spaceId}'`)
 *   delivers authoritative INSERT / UPDATE / DELETE changes.
 * - Broadcast events (`pet_dying`, `pet_called`, `pet_patted` / `pet_care`) deliver
 *   low-latency hints & ephemeral actions (`pet_dying` is treated strictly as an
 *   unverified hint until confirmed by Postgres).
 */

import type {
  RealtimeChannel,
  RealtimePostgresChangesPayload,
  SupabaseClient,
} from '@supabase/supabase-js';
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
  sendPetPatted(payload: PetPattedBroadcastPayload): void;
}

export type PetRealtimeClient = Pick<SupabaseClient, 'channel' | 'removeChannel'>;

export interface PetRealtimeOptions {
  client: PetRealtimeClient;
  spaceId: string;
  userId: string;
  onInsert?: (pet: Pet) => void;
  onUpdate?: (pet: Pet) => void;
  onDelete?: (petId: string) => void;
  onPetDying?: (payload: PetDyingBroadcastPayload) => void;
  onPetCalled?: (payload: PetCalledBroadcastPayload) => void;
  onPetPatted?: (payload: PetPattedBroadcastPayload) => void;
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
  private channel: RealtimeChannel | null = null;
  private subscribed = false;

  constructor(options: PetRealtimeOptions) {
    this.client = options.client;
    this.spaceId = options.spaceId;
    this.userId = options.userId;
    this.options = options;
  }

  getChannelName(): string {
    return buildPetsChannelName(this.spaceId);
  }

  isSubscribed(): boolean {
    return this.subscribed;
  }

  connect(): void {
    this.disconnect();

    const channel = this.client.channel(this.getChannelName(), {
      config: {
        broadcast: { self: false },
      },
    });

    channel.on(
      'postgres_changes',
      {
        event: '*',
        schema: 'public',
        table: 'pets',
        filter: `space_id=eq.${this.spaceId}`,
      },
      (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) => {
        this.handlePostgresChange(payload);
      },
    );

    channel.on('broadcast', { event: 'pet_dying' }, ({ payload }) => {
      const parsed = parsePetDyingPayload(payload);
      if (!parsed || parsed.spaceId !== this.spaceId) return;
      this.options.onPetDying?.(parsed);
    });

    channel.on('broadcast', { event: 'pet_called' }, ({ payload }) => {
      const parsed = parsePetCalledPayload(payload);
      if (!parsed || parsed.callerId === this.userId) return;
      this.options.onPetCalled?.(parsed);
    });

    const handlePatBroadcast = ({ payload }: { payload: unknown }) => {
      const parsed = parsePetPattedPayload(payload);
      if (!parsed || parsed.byUserId === this.userId) return;
      this.options.onPetPatted?.(parsed);
    };

    channel.on('broadcast', { event: 'pet_patted' }, handlePatBroadcast);
    channel.on('broadcast', { event: 'pet_care' }, handlePatBroadcast);

    this.channel = channel;

    channel.subscribe((status) => {
      const isNowSubscribed = status === 'SUBSCRIBED';
      this.subscribed = isNowSubscribed;
      this.options.onStatusChange?.(status);
      if (isNowSubscribed) {
        this.options.onSubscribed?.();
      }
    });
  }

  private handlePostgresChange(
    payload: RealtimePostgresChangesPayload<Record<string, unknown>>,
  ): void {
    if (payload.eventType === 'INSERT') {
      if (!isObject(payload.new) || typeof payload.new.id !== 'string') return;
      if (typeof payload.new.space_id === 'string' && payload.new.space_id !== this.spaceId) return;
      this.options.onInsert?.(normalizePetRow(payload.new));
      return;
    }

    if (payload.eventType === 'UPDATE') {
      if (!isObject(payload.new) || typeof payload.new.id !== 'string') return;
      if (typeof payload.new.space_id === 'string' && payload.new.space_id !== this.spaceId) return;
      this.options.onUpdate?.(normalizePetRow(payload.new));
      return;
    }

    if (payload.eventType === 'DELETE') {
      if (!isObject(payload.old) || typeof payload.old.id !== 'string') return;
      if (typeof payload.old.space_id === 'string' && payload.old.space_id !== this.spaceId) return;
      this.options.onDelete?.(payload.old.id);
    }
  }

  sendPetDying(payload: PetDyingBroadcastPayload): void {
    if (!this.channel || !this.subscribed) return;
    void this.channel.send({
      type: 'broadcast',
      event: 'pet_dying',
      payload,
    });
  }

  sendPetCalled(payload: PetCalledBroadcastPayload): void {
    if (!this.channel || !this.subscribed) return;
    void this.channel.send({
      type: 'broadcast',
      event: 'pet_called',
      payload,
    });
  }

  sendPetPatted(payload: PetPattedBroadcastPayload): void {
    if (!this.channel || !this.subscribed) return;
    void this.channel.send({
      type: 'broadcast',
      event: 'pet_patted',
      payload,
    });
  }

  disconnect(): void {
    this.subscribed = false;
    if (this.channel) {
      void this.client.removeChannel(this.channel);
      this.channel = null;
    }
  }
}
