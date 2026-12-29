/**
 * Little Planet v2 — 2-Player Supabase Realtime Presence & 12 Hz Movement Broadcast
 *
 * - Channel naming: `space:${spaceId}:world:${worldId}`
 * - In-memory access token via `client.realtime.setAuth(token)` — NEVER touches localStorage
 * - Outgoing movement throttled to 12 Hz (83.33ms min interval), 0 Hz when stopped/unchanged,
 *   with a trailing flush so the final stopped pose is always delivered
 * - Graceful offline / local demo fallback when Supabase credentials are absent or demoMode is true
 */

import {
  createClient,
  type RealtimeChannel,
  type SupabaseClient,
} from '@supabase/supabase-js';
import type {
  Direction,
  EmoteId,
  OutfitConfig,
  PlayerAction,
  PlayerActivity,
  PositionSample,
} from './interpolation';

export type ConnectionStatus = 'offline-demo' | 'connecting' | 'connected' | 'error';

export const MOVE_BROADCAST_HZ = 12;
export const MOVE_MIN_INTERVAL_MS = 1000 / MOVE_BROADCAST_HZ;
export const CHAT_MAX_LENGTH = 140;
export const EPHEMERAL_TTL_MS = 6000;

/**
 * Supabase Realtime allows 5 Presence operations per 30 s before closing the channel
 * (`ClientPresenceRateLimitReached`). Cap at 4 per 31 s so client-to-server latency
 * jitter cannot push a 5th call into the server's 30 s window.
 */
export const PRESENCE_TRACK_MAX_PER_WINDOW = 4;
export const PRESENCE_TRACK_WINDOW_MS = 31_000;

/** Timeout waiting for a heartbeat reply on resume before forcing a reconnect. */
export const HEARTBEAT_PROBE_TIMEOUT_MS = 2_000;

/** Backoff schedule when the server closes our world channel (`phx_close`). */
const WORLD_REOPEN_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000] as const;

/** Channel must stay subscribed this long before consecutive server-close backoff resets. */
const WORLD_STABLE_RESET_MS = 10_000;

export interface PresenceStatePayload {
  userId: string;
  displayName: string;
  worldId: string;
  activity: PlayerActivity;
  outfit: OutfitConfig;
  /** Orders outfit changes, whichever partner made them. Higher is newer. */
  outfitRev?: number;
}

export interface OutfitBroadcastPayload {
  /** Who made the change. */
  userId: string;
  /** Whose avatar it dresses: the sender's own or their partner's. */
  targetUserId: string;
  outfit: OutfitConfig;
  rev: number;
}

export interface MoveBroadcastInput {
  x: number;
  y: number;
  z: number;
  dir: Direction;
  action: PlayerAction;
}

export interface MoveBroadcastPayload extends PositionSample {
  userId: string;
}

export interface ChatBroadcastPayload {
  id: string;
  userId: string;
  displayName: string;
  worldId?: string;
  text: string;
  createdAt: number;
  expiresAt: number;
}

export interface EmoteBroadcastPayload {
  id: string;
  userId: string;
  displayName: string;
  emote: EmoteId;
  createdAt: number;
  expiresAt: number;
}

export interface KissInteractionBroadcastPayload {
  kind: 'kiss';
  id: string;
  fromUserId: string;
  toUserId: string;
  atTileX: number;
  atTileY: number;
  startedAt: number;
  worldId?: string;
}

export type InteractionBroadcastPayload = KissInteractionBroadcastPayload;

export interface InteractionBroadcastInput {
  kind: 'kiss';
  id?: string;
  toUserId: string;
  atTileX: number;
  atTileY: number;
  startedAt?: number;
  worldId?: string;
}

export interface WardrobeChangePayload {
  userId: string;
  spaceId: string | null;
  equipped: Record<string, unknown>;
  outfit: OutfitConfig;
  rev: number;
}

export interface CoupleRealtimeCallbacks {
  onPartnerPresence?: (partner: PresenceStatePayload | null) => void;
  onOnlineMembersChange?: (onlineUserIds: string[]) => void;
  onPartnerMove?: (sample: PositionSample) => void;
  onChat?: (payload: ChatBroadcastPayload) => void;
  onEmote?: (payload: EmoteBroadcastPayload) => void;
  /** Synchronized partner interaction (e.g., kiss) over the room Realtime channel. */
  onInteraction?: (payload: InteractionBroadcastPayload) => void;
  /** The partner dressed themselves, or dressed the local player. */
  onOutfit?: (payload: OutfitBroadcastPayload) => void;
  /** Durable DB backup from `postgres_changes` on `public.wardrobe_state`. */
  onWardrobeChange?: (payload: WardrobeChangePayload) => void;
  onStatusChange?: (status: ConnectionStatus) => void;
  /** Optional observer for locally emitted move packets (useful for diagnostics & tests). */
  onLocalMoveBroadcast?: (payload: MoveBroadcastPayload) => void;
}

export interface CoupleRealtimeOptions extends CoupleRealtimeCallbacks {
  spaceId: string;
  worldId: string;
  userId: string;
  displayName: string;
  activity: PlayerActivity;
  outfit: OutfitConfig;
  /** When the local outfit was last saved, in Unix ms. */
  outfitRev?: number;
  /** Seeded persisted outfits & revisions for every member in the space. */
  initialOutfits?: Record<string, { outfit: OutfitConfig; rev: number }>;
  /** Selected partner to prefer in multi-member spaces (>2 members). */
  preferredPartnerUserId?: string | null;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  /** Optional in-memory JWT passed directly to Realtime; never persisted to localStorage. */
  accessToken?: string;
  /** Force offline / local demo fallback regardless of credentials. */
  demoMode?: boolean;
  /** Optional clock provider (defaults to Date.now). */
  now?: () => number;
}

export function buildWorldChannelName(spaceId: string, worldId: string): string {
  return `space:${spaceId}:world:${worldId}`;
}

export function buildWardrobeChannelName(spaceId: string): string {
  return `space:${spaceId}:wardrobe`;
}

const POSITION_EPSILON = 1e-4;

function isMoveUnchanged(a: MoveBroadcastInput | null, b: MoveBroadcastInput): boolean {
  if (!a) return false;
  return (
    Math.abs(a.x - b.x) < POSITION_EPSILON &&
    Math.abs(a.y - b.y) < POSITION_EPSILON &&
    Math.abs(a.z - b.z) < POSITION_EPSILON &&
    a.dir === b.dir &&
    a.action === b.action
  );
}

function makeEphemeralId(prefix: string, userId: string, timestamp: number, counter: number): string {
  return `${prefix}-${userId}-${timestamp}-${counter}`;
}

const INTERACTION_TILE_MIN = 0;
const INTERACTION_TILE_MAX = 64;
const INTERACTION_ID_MAX_LENGTH = 128;

function isNonEmptyBoundedString(value: unknown, maxLen = INTERACTION_ID_MAX_LENGTH): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLen;
}

/** Strict runtime validator for incoming `'interaction'` Realtime broadcasts. */
export function parseInteractionPayload(raw: unknown): InteractionBroadcastPayload | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const candidate = raw as Record<string, unknown>;
  if (candidate.kind !== 'kiss') return null;
  if (
    !isNonEmptyBoundedString(candidate.id) ||
    !isNonEmptyBoundedString(candidate.fromUserId) ||
    !isNonEmptyBoundedString(candidate.toUserId)
  ) {
    return null;
  }
  if (
    typeof candidate.atTileX !== 'number' ||
    !Number.isFinite(candidate.atTileX) ||
    candidate.atTileX < INTERACTION_TILE_MIN ||
    candidate.atTileX > INTERACTION_TILE_MAX ||
    typeof candidate.atTileY !== 'number' ||
    !Number.isFinite(candidate.atTileY) ||
    candidate.atTileY < INTERACTION_TILE_MIN ||
    candidate.atTileY > INTERACTION_TILE_MAX
  ) {
    return null;
  }
  if (
    typeof candidate.startedAt !== 'number' ||
    !Number.isFinite(candidate.startedAt) ||
    candidate.startedAt < 0
  ) {
    return null;
  }
  if (candidate.worldId !== undefined && !isNonEmptyBoundedString(candidate.worldId)) {
    return null;
  }
  return {
    kind: 'kiss',
    id: candidate.id,
    fromUserId: candidate.fromUserId,
    toUserId: candidate.toUserId,
    atTileX: candidate.atTileX,
    atTileY: candidate.atTileY,
    startedAt: candidate.startedAt,
    ...(candidate.worldId !== undefined ? { worldId: candidate.worldId } : {}),
  };
}

function isPresencePayload(value: unknown): value is PresenceStatePayload {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.userId === 'string' &&
    typeof candidate.displayName === 'string' &&
    typeof candidate.worldId === 'string' &&
    typeof candidate.activity === 'string' &&
    isOutfit(candidate.outfit)
  );
}

function isOutfit(value: unknown): value is OutfitConfig {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return ['skinTone', 'hairStyle', 'hairColor', 'top', 'bottom', 'accessory'].every(
    (slot) => typeof candidate[slot] === 'string',
  );
}

const BASE_OUTFIT: OutfitConfig = {
  skinTone: 'warm-ivory',
  hairStyle: 'soft-bob',
  hairColor: 'espresso',
  top: 'cream-cardigan',
  bottom: 'charcoal-trousers',
  accessory: 'none',
};

const OUTFIT_SLOTS = [
  'skinTone',
  'hairStyle',
  'hairColor',
  'top',
  'bottom',
  'accessory',
] as const;

function mergeEquippedIntoOutfit(
  equipped: Record<string, unknown>,
  fallback: OutfitConfig = BASE_OUTFIT,
): OutfitConfig | null {
  const next: OutfitConfig = { ...fallback };
  let matched = false;
  for (const slot of OUTFIT_SLOTS) {
    if (Object.hasOwn(equipped, slot) && typeof equipped[slot] === 'string') {
      next[slot] = equipped[slot] as string;
      matched = true;
    }
  }
  const rawShoes = Object.hasOwn(equipped, 'shoes') ? equipped.shoes : undefined;
  if (typeof rawShoes === 'string') {
    next.shoes = rawShoes;
    matched = true;
  }
  const rawPres = Object.hasOwn(equipped, 'presentation') ? equipped.presentation : undefined;
  if (rawPres === 'male' || rawPres === 'female') {
    next.presentation = rawPres;
    matched = true;
  }
  return matched ? next : null;
}

const DEMO_PARTNER_OUTFIT: OutfitConfig = {
  skinTone: 'warm-honey',
  hairStyle: 'messy-crop',
  hairColor: 'chestnut',
  top: 'cream-cardigan',
  bottom: 'indigo-jeans',
  accessory: 'coffee-cup',
};

export class CoupleRealtimeManager {
  private readonly spaceId: string;
  private worldId: string;
  private readonly userId: string;
  private preferredPartnerUserId: string | null;
  private localPresence: PresenceStatePayload;
  private supabaseUrl: string;
  private supabaseAnonKey: string;
  private accessToken: string | undefined;
  private readonly forceDemoMode: boolean;
  private readonly now: () => number;
  private readonly callbacks: CoupleRealtimeCallbacks;

  private client: SupabaseClient | null = null;
  private channel: RealtimeChannel | null = null;
  private wardrobeChannel: RealtimeChannel | null = null;
  private status: ConnectionStatus = 'offline-demo';
  private isDemoSession = false;
  private wantedConnected = false;
  private reopenTimer: ReturnType<typeof setTimeout> | null = null;
  private reopenAttempts = 0;
  private stableTimer: ReturnType<typeof setTimeout> | null = null;
  private trackTimer: ReturnType<typeof setTimeout> | null = null;
  private trackedAt: number[] = [];
  private probeTimer: ReturnType<typeof setTimeout> | null = null;

  // 12 Hz outgoing movement throttle state
  private moveSeq = 0;
  private lastSentMove: MoveBroadcastInput | null = null;
  private lastSentMoveAt: number | null = null;
  private pendingMove: MoveBroadcastInput | null = null;
  private trailingFlushTimer: ReturnType<typeof setTimeout> | null = null;

  /** Newest outfit known for each player. Presence can lag behind a broadcast or DB row. */
  private readonly outfits = new Map<string, { outfit: OutfitConfig; rev: number }>();

  // Ephemeral message id counter
  private messageCounter = 0;

  // Demo partner state
  private demoPartner: PresenceStatePayload | null = null;

  constructor(options: CoupleRealtimeOptions) {
    this.spaceId = options.spaceId;
    this.worldId = options.worldId;
    this.userId = options.userId;
    this.preferredPartnerUserId = options.preferredPartnerUserId ?? null;
    const localRev = Math.max(
      options.outfitRev ?? 0,
      options.initialOutfits?.[options.userId]?.rev ?? 0,
    );
    this.localPresence = {
      userId: options.userId,
      displayName: options.displayName,
      worldId: options.worldId,
      activity: options.activity,
      outfit: { ...options.outfit },
      outfitRev: localRev,
    };
    this.outfits.set(options.userId, {
      outfit: this.localPresence.outfit,
      rev: localRev,
    });
    if (options.initialOutfits) {
      for (const [memberId, entry] of Object.entries(options.initialOutfits)) {
        if (memberId === options.userId) continue;
        const rev = Number.isFinite(entry.rev) ? entry.rev : 0;
        this.outfits.set(memberId, { outfit: { ...entry.outfit }, rev });
      }
    }
    this.supabaseUrl = options.supabaseUrl?.trim() ?? '';
    this.supabaseAnonKey = options.supabaseAnonKey?.trim() ?? '';
    this.accessToken = options.accessToken;
    this.forceDemoMode = options.demoMode === true;
    this.now = options.now ?? (() => Date.now());
    this.callbacks = {
      onPartnerPresence: options.onPartnerPresence,
      onOnlineMembersChange: options.onOnlineMembersChange,
      onPartnerMove: options.onPartnerMove,
      onChat: options.onChat,
      onEmote: options.onEmote,
      onInteraction: options.onInteraction,
      onOutfit: options.onOutfit,
      onWardrobeChange: options.onWardrobeChange,
      onStatusChange: options.onStatusChange,
      onLocalMoveBroadcast: options.onLocalMoveBroadcast,
    };
  }

  /**
   * Seeds or monotonically advances the known outfit revision for a member
   * (e.g., after DB hydration or an RPC save) so stale presence cannot overwrite it.
   */
  seedOutfit(targetUserId: string, outfit: OutfitConfig, rev: number): void {
    if (!Number.isFinite(rev)) return;
    const known = this.outfits.get(targetUserId);
    if (known && rev <= known.rev) return;
    this.outfits.set(targetUserId, { outfit: { ...outfit }, rev });
    if (targetUserId === this.userId) {
      this.localPresence = {
        ...this.localPresence,
        outfit: { ...outfit },
        outfitRev: rev,
      };
    }
  }

  /**
   * Sets which co-member Presence & movement should track in spaces with >2 members.
   * Re-emits presence from the active channel immediately so UI reflects the switch.
   */
  setPreferredPartnerUserId(partnerUserId: string | null): void {
    if (this.preferredPartnerUserId === partnerUserId) return;
    this.preferredPartnerUserId = partnerUserId;
    if (this.channel && this.status === 'connected') {
      this.emitPartnerPresenceFromChannel(this.channel);
    }
  }

  getChannelName(): string {
    return buildWorldChannelName(this.spaceId, this.worldId);
  }

  getStatus(): ConnectionStatus {
    return this.status;
  }

  /** Read-only handle to the shared Realtime client so sibling space channels reuse one socket. */
  getClient(): SupabaseClient | null {
    return this.client;
  }

  isOfflineDemo(): boolean {
    return this.isDemoSession || this.shouldUseDemoFallback();
  }

  private shouldUseDemoFallback(): boolean {
    return this.forceDemoMode || this.supabaseUrl.length === 0 || this.supabaseAnonKey.length === 0;
  }

  private setStatus(next: ConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.callbacks.onStatusChange?.(next);
  }

  /**
   * Update the in-memory Realtime auth JWT without touching browser storage.
   */
  setAccessToken(token: string): void {
    const previous = this.accessToken;
    this.accessToken = token;
    if (this.client) {
      void this.client.realtime.setAuth(token);
      if (
        token !== previous &&
        this.wantedConnected &&
        !this.isDemoSession &&
        this.channel === null &&
        this.reopenTimer === null
      ) {
        this.reopenAttempts = 0;
        this.openWorldChannel(this.client);
      }
    }
  }

  /**
   * Connect to the Supabase Realtime channel, or enter offline-demo fallback when unconfigured.
   * Credentials can be given here when they were not known yet at construction.
   */
  connect(
    credentials?: Required<
      Pick<CoupleRealtimeOptions, 'supabaseUrl' | 'supabaseAnonKey' | 'accessToken'>
    >,
  ): void {
    if (credentials) {
      this.supabaseUrl = credentials.supabaseUrl.trim();
      this.supabaseAnonKey = credentials.supabaseAnonKey.trim();
      this.accessToken = credentials.accessToken;
    }
    this.cleanupChannel();

    if (this.shouldUseDemoFallback()) {
      this.wantedConnected = false;
      this.isDemoSession = true;
      this.status = 'offline-demo';
      this.callbacks.onStatusChange?.('offline-demo');
      return;
    }

    this.wantedConnected = true;
    this.isDemoSession = false;
    this.setStatus('connecting');

    if (!this.client) {
      this.client = createClient(this.supabaseUrl, this.supabaseAnonKey, {
        // Realtime asks for the token again on every join and heartbeat. Without
        // this callback it would replace the player's JWT with the anon key. It
        // also turns off the Supabase Auth client, so nothing reaches storage.
        accessToken: async () => this.accessToken ?? null,
        realtime: {
          params: {
            eventsPerSecond: 20,
          },
          heartbeatCallback: (status) => {
            if (status === 'ok' || status === 'timeout' || status === 'error') {
              this.clearProbe();
            }
          },
        },
      });
    }

    if (this.accessToken) {
      void this.client.realtime.setAuth(this.accessToken);
    }

    this.openWorldChannel(this.client);
    this.subscribeWardrobeChanges();
  }

  private openWorldChannel(client: SupabaseClient): void {
    if (!this.wantedConnected || this.isDemoSession || this.client !== client) return;
    if (this.channel !== null) return;

    const channel = client.channel(this.getChannelName(), {
      config: {
        broadcast: { self: false },
        presence: { key: this.userId },
      },
    });

    channel.on('presence', { event: 'sync' }, () => {
      if (this.channel !== channel) return;
      this.emitPartnerPresenceFromChannel(channel);
    });

    channel.on('presence', { event: 'join' }, ({ key }) => {
      if (this.channel !== channel) return;
      this.emitPartnerPresenceFromChannel(channel);
      // Nobody broadcasts while standing still, so tell the newcomer where we are.
      if (key !== this.userId) this.resendMove();
    });

    channel.on('presence', { event: 'leave' }, () => {
      if (this.channel !== channel) return;
      this.emitPartnerPresenceFromChannel(channel);
    });

    channel.on('broadcast', { event: 'move' }, ({ payload }) => {
      if (this.channel !== channel) return;
      const move = payload as Partial<MoveBroadcastPayload> | undefined;
      if (!move || move.userId === this.userId) return;
      if (
        this.preferredPartnerUserId !== null &&
        move.userId !== this.preferredPartnerUserId
      ) {
        return;
      }
      if (
        typeof move.x === 'number' &&
        typeof move.y === 'number' &&
        typeof move.z === 'number' &&
        typeof move.dir === 'string' &&
        typeof move.action === 'string' &&
        typeof move.seq === 'number' &&
        typeof move.timestamp === 'number'
      ) {
        this.callbacks.onPartnerMove?.({
          x: move.x,
          y: move.y,
          z: move.z,
          dir: move.dir as Direction,
          action: move.action as PlayerAction,
          seq: move.seq,
          timestamp: move.timestamp,
        });
      }
    });

    channel.on('broadcast', { event: 'chat' }, ({ payload }) => {
      if (this.channel !== channel) return;
      const chat = payload as Partial<ChatBroadcastPayload> | undefined;
      if (!chat || chat.userId === this.userId) return;
      if (chat.worldId !== undefined && (typeof chat.worldId !== 'string' || chat.worldId !== this.worldId)) {
        return;
      }
      if (
        typeof chat.id === 'string' &&
        chat.id.length > 0 &&
        typeof chat.userId === 'string' &&
        chat.userId.length > 0 &&
        typeof chat.displayName === 'string' &&
        typeof chat.text === 'string' &&
        typeof chat.createdAt === 'number' &&
        Number.isFinite(chat.createdAt) &&
        typeof chat.expiresAt === 'number' &&
        Number.isFinite(chat.expiresAt)
      ) {
        this.callbacks.onChat?.({
          id: chat.id,
          userId: chat.userId,
          displayName: chat.displayName,
          ...(chat.worldId !== undefined ? { worldId: chat.worldId } : {}),
          text: chat.text.slice(0, CHAT_MAX_LENGTH),
          createdAt: chat.createdAt,
          expiresAt: chat.expiresAt,
        });
      }
    });

    channel.on('broadcast', { event: 'outfit' }, ({ payload }) => {
      if (this.channel !== channel) return;
      const change = payload as Partial<OutfitBroadcastPayload> | undefined;
      if (!change || change.userId === this.userId) return;
      if (
        typeof change.userId === 'string' &&
        typeof change.targetUserId === 'string' &&
        typeof change.rev === 'number' &&
        Number.isFinite(change.rev) &&
        isOutfit(change.outfit)
      ) {
        const { userId, targetUserId, outfit, rev } = change;
        if (!this.recordOutfit(targetUserId, outfit, rev)) return;
        this.callbacks.onOutfit?.({ userId, targetUserId, outfit, rev });
      }
    });

    channel.on('broadcast', { event: 'emote' }, ({ payload }) => {
      if (this.channel !== channel) return;
      const emote = payload as Partial<EmoteBroadcastPayload> | undefined;
      if (!emote || emote.userId === this.userId) return;
      if (
        typeof emote.id === 'string' &&
        typeof emote.userId === 'string' &&
        typeof emote.displayName === 'string' &&
        typeof emote.emote === 'string' &&
        typeof emote.createdAt === 'number' &&
        typeof emote.expiresAt === 'number'
      ) {
        this.callbacks.onEmote?.({
          id: emote.id,
          userId: emote.userId,
          displayName: emote.displayName,
          emote: emote.emote as EmoteId,
          createdAt: emote.createdAt,
          expiresAt: emote.expiresAt,
        });
      }
    });

    channel.on('broadcast', { event: 'interaction' }, ({ payload }) => {
      if (this.channel !== channel) return;
      const parsed = parseInteractionPayload(payload);
      if (!parsed) return;
      if (parsed.fromUserId === this.userId) return;
      if (parsed.worldId !== undefined && parsed.worldId !== this.worldId) return;
      this.callbacks.onInteraction?.(parsed);
    });

    this.channel = channel;

    channel.subscribe((subscribeStatus) => {
      // Ignore lifecycle events from a channel we already closed or replaced.
      if (this.channel !== channel) return;

      if (subscribeStatus === 'SUBSCRIBED') {
        this.clearProbe();
        this.setStatus('connected');
        this.scheduleStableReset(channel);
        this.clearTrackTimer();
        // Announce presence immediately on every (re)join so partners see us as "Here"
        // without waiting for an outfit-throttle window.
        this.trackPresence({ immediate: true });
      } else if (
        subscribeStatus === 'CHANNEL_ERROR' ||
        subscribeStatus === 'TIMED_OUT'
      ) {
        this.clearProbe();
        this.clearStableTimer();
        this.setStatus('error');
      } else if (subscribeStatus === 'CLOSED') {
        this.clearProbe();
        this.clearStableTimer();
        this.clearTrackTimer();
        this.channel = null;
        this.setStatus('error');
        // The server ended the channel (`phx_close`). Phoenix only auto-rejoins after
        // errors, not after closes, so reopen with bounded backoff.
        this.scheduleWorldReopen(client);
      }
    });
  }

  private scheduleStableReset(channel: RealtimeChannel): void {
    this.clearStableTimer();
    if (this.reopenAttempts === 0) return;
    this.stableTimer = setTimeout(() => {
      this.stableTimer = null;
      if (this.channel === channel && this.status === 'connected') {
        this.reopenAttempts = 0;
      }
    }, WORLD_STABLE_RESET_MS);
  }

  private scheduleWorldReopen(client: SupabaseClient): void {
    if (!this.wantedConnected || this.isDemoSession || this.client !== client) return;
    if (this.reopenTimer !== null) return;
    const delay = WORLD_REOPEN_DELAYS_MS[this.reopenAttempts];
    if (delay === undefined) {
      // Stop auto-reopening after consecutive rapid server closes to avoid a rejoin loop.
      // A later resume (verifyConnection) or fresh token can still recover cleanly.
      return;
    }
    this.reopenAttempts += 1;
    this.reopenTimer = setTimeout(() => {
      this.reopenTimer = null;
      this.openWorldChannel(client);
    }, delay);
  }

  /**
   * Sends local Presence metadata while staying beneath Supabase's 5 calls / 30 s limit.
   * When the budget is full, coalesces updates and sends only the newest `localPresence`
   * once room opens up. Live outfit changes still go out immediately via broadcast.
   */
  private trackPresence(options?: { immediate?: boolean }): void {
    if (!this.channel || this.status !== 'connected') return;
    const immediate = options?.immediate === true;
    const at = Date.now();
    this.trackedAt = this.trackedAt
      .map((time) => (time > at ? at : time))
      .filter((time) => at - time < PRESENCE_TRACK_WINDOW_MS);

    if (!immediate) {
      if (this.trackTimer !== null) return;
      if (this.trackedAt.length >= PRESENCE_TRACK_MAX_PER_WINDOW) {
        const elapsed = Math.max(0, at - this.trackedAt[0]!);
        const delay = Math.max(1, PRESENCE_TRACK_WINDOW_MS - elapsed);
        this.trackTimer = setTimeout(() => {
          this.trackTimer = null;
          this.trackPresence();
        }, delay);
        return;
      }
    }

    this.clearTrackTimer();
    this.trackedAt.push(at);
    void this.channel.track(this.localPresence);
  }

  private subscribeWardrobeChanges(): void {
    if (!this.client || this.wardrobeChannel) return;
    const wardrobeChannel = this.client.channel(buildWardrobeChannelName(this.spaceId), {
      config: {
        broadcast: { self: false },
        presence: { key: `${this.userId}:wardrobe` },
      },
    });

    const handleChange = (payload: { new?: unknown }) => {
      const row = payload?.new;
      if (typeof row !== 'object' || row === null) return;
      const record = row as Record<string, unknown>;
      const targetUserId = record.user_id;
      const equipped = record.equipped;
      if (
        typeof targetUserId !== 'string' ||
        typeof equipped !== 'object' ||
        equipped === null ||
        Array.isArray(equipped)
      ) {
        return;
      }
      const known = this.outfits.get(targetUserId);
      const merged = mergeEquippedIntoOutfit(
        equipped as Record<string, unknown>,
        known?.outfit ?? BASE_OUTFIT,
      );
      if (!merged) return;
      const parsedRev =
        typeof record.updated_at === 'string' ? Date.parse(record.updated_at) : Number.NaN;
      const rev = Number.isFinite(parsedRev) ? parsedRev : this.now();
      if (!this.recordOutfit(targetUserId, merged, rev)) return;
      this.callbacks.onWardrobeChange?.({
        userId: targetUserId,
        spaceId: typeof record.space_id === 'string' ? record.space_id : null,
        equipped: equipped as Record<string, unknown>,
        outfit: merged,
        rev,
      });
    };

    const filter = `space_id=eq.${this.spaceId}`;
    wardrobeChannel.on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'wardrobe_state', filter },
      handleChange,
    );
    wardrobeChannel.on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'wardrobe_state', filter },
      handleChange,
    );

    this.wardrobeChannel = wardrobeChannel;
    wardrobeChannel.subscribe(() => {});
  }

  private emitPartnerPresenceFromChannel(channel: RealtimeChannel): void {
    const state = channel.presenceState<PresenceStatePayload>();
    const byUserId = new Map<string, PresenceStatePayload>();
    for (const [presenceKey, entries] of Object.entries(state)) {
      if (presenceKey === this.userId) continue;
      const latest = entries[entries.length - 1];
      if (isPresencePayload(latest) && latest.userId !== this.userId) {
        byUserId.set(latest.userId, latest);
      }
    }

    this.callbacks.onOnlineMembersChange?.([...byUserId.keys()]);

    // Reconcile all online members so stale presence on any co-member receives our newer outfit.
    const selectedRaw =
      this.preferredPartnerUserId !== null
        ? byUserId.get(this.preferredPartnerUserId)
        : byUserId.values().next().value;

    for (const [memberId, entry] of byUserId.entries()) {
      if (selectedRaw && memberId === selectedRaw.userId) continue;
      this.reconcileOutfit(entry);
    }

    if (selectedRaw) {
      const presence = this.reconcileOutfit(selectedRaw);
      this.callbacks.onPartnerPresence?.(presence);
      return;
    }

    this.callbacks.onPartnerPresence?.(null);
  }

  /**
   * Remember an outfit if it is newer than the known one. A change to the local
   * player also goes into Presence, so that later joins see it.
   */
  private recordOutfit(targetUserId: string, outfit: OutfitConfig, rev: number): boolean {
    const known = this.outfits.get(targetUserId);
    if (known && rev <= known.rev) return false;
    this.outfits.set(targetUserId, { outfit: { ...outfit }, rev });
    if (targetUserId === this.userId) this.updatePresence({ outfit, outfitRev: rev });
    return true;
  }

  /**
   * Presence shows the outfit a partner last tracked. If we know a newer one,
   * they missed it while disconnected: keep ours and send it to them again.
   */
  private reconcileOutfit(presence: PresenceStatePayload): PresenceStatePayload {
    const rev = Number.isFinite(presence.outfitRev) ? presence.outfitRev! : 0;
    const known = this.outfits.get(presence.userId);
    if (!known || rev >= known.rev) {
      this.outfits.set(presence.userId, { outfit: presence.outfit, rev });
      return presence;
    }
    this.broadcastOutfit(presence.userId);
    return { ...presence, outfit: known.outfit, outfitRev: known.rev };
  }

  private broadcastOutfit(targetUserId: string): void {
    const known = this.outfits.get(targetUserId);
    if (!known || !this.channel || this.status !== 'connected') return;
    const payload: OutfitBroadcastPayload = { userId: this.userId, targetUserId, ...known };
    void this.channel.send({ type: 'broadcast', event: 'outfit', payload });
  }

  /**
   * Share an outfit change for either player. While disconnected it is kept and
   * delivered through Presence once both are back.
   */
  sendOutfit(targetUserId: string, outfit: OutfitConfig): void {
    // At least one above the known revision, so a slow clock cannot lose a change.
    const rev = Math.max(this.now(), (this.outfits.get(targetUserId)?.rev ?? 0) + 1);
    this.recordOutfit(targetUserId, outfit, rev);
    this.broadcastOutfit(targetUserId);
  }

  /**
   * Switch to another world hub channel while preserving local presence settings.
   */
  switchWorld(nextWorldId: string): void {
    if (this.worldId === nextWorldId) return;
    this.worldId = nextWorldId;
    this.localPresence = {
      ...this.localPresence,
      worldId: nextWorldId,
    };
    this.clearMoveThrottleState();
    this.connect();
  }

  /**
   * Update local Presence metadata (outfit, activity, displayName) and track it within the rate limit.
   */
  updatePresence(
    partial: Partial<Omit<PresenceStatePayload, 'userId'>>,
  ): void {
    this.localPresence = {
      ...this.localPresence,
      ...partial,
      outfit: partial.outfit ? { ...partial.outfit } : this.localPresence.outfit,
    };

    this.trackPresence();
  }

  /**
   * Broadcast local avatar position at up to 12 Hz (83.33ms min interval) and 0 Hz when
   * stopped/unchanged, scheduling a trailing flush so the final pose is always sent.
   *
   * Returns `true` if broadcast immediately, `false` if skipped (unchanged) or queued.
   */
  sendMove(input: MoveBroadcastInput): boolean {
    if (this.pendingMove === null && isMoveUnchanged(this.lastSentMove, input)) {
      return false;
    }

    const now = this.now();
    const elapsed = this.lastSentMoveAt === null ? Infinity : now - this.lastSentMoveAt;

    if (elapsed >= MOVE_MIN_INTERVAL_MS) {
      this.clearTrailingFlushTimer();
      this.pendingMove = null;
      this.emitMoveNow(input, now);
      return true;
    }

    // Within throttle window: store latest pose for trailing flush.
    this.pendingMove = { ...input };
    if (this.trailingFlushTimer === null) {
      const delayMs = Math.max(1, Math.ceil(MOVE_MIN_INTERVAL_MS - elapsed));
      this.trailingFlushTimer = setTimeout(() => {
        this.flushPendingMove();
      }, delayMs);
    }

    return false;
  }

  /** Send the current pose again even though it has not changed. */
  private resendMove(): void {
    const move = this.pendingMove ?? this.lastSentMove;
    if (!move) return;
    this.clearTrailingFlushTimer();
    this.pendingMove = null;
    this.emitMoveNow(move, this.now());
  }

  private flushPendingMove(): void {
    this.trailingFlushTimer = null;
    const nextMove = this.pendingMove;
    this.pendingMove = null;
    if (!nextMove) return;
    if (isMoveUnchanged(this.lastSentMove, nextMove)) return;

    this.emitMoveNow(nextMove, this.now());
  }

  private emitMoveNow(input: MoveBroadcastInput, timestamp: number): void {
    this.moveSeq += 1;
    const payload: MoveBroadcastPayload = {
      userId: this.userId,
      x: input.x,
      y: input.y,
      z: input.z,
      dir: input.dir,
      action: input.action,
      seq: this.moveSeq,
      timestamp,
    };

    this.lastSentMove = { ...input };
    this.lastSentMoveAt = timestamp;
    this.callbacks.onLocalMoveBroadcast?.(payload);

    if (this.channel && this.status === 'connected') {
      void this.channel.send({
        type: 'broadcast',
        event: 'move',
        payload,
      });
    }
  }

  /**
   * Broadcast an ephemeral chat bubble (max 140 chars, 6s TTL).
   * Echoes locally via `onChat` in both connected and offline-demo modes.
   */
  sendChat(rawText: string): ChatBroadcastPayload | null {
    const trimmed = rawText.trim();
    if (trimmed.length === 0) return null;

    const createdAt = this.now();
    this.messageCounter += 1;
    const payload: ChatBroadcastPayload = {
      id: makeEphemeralId('chat', this.userId, createdAt, this.messageCounter),
      userId: this.userId,
      displayName: this.localPresence.displayName,
      worldId: this.worldId,
      text: trimmed.slice(0, CHAT_MAX_LENGTH),
      createdAt,
      expiresAt: createdAt + EPHEMERAL_TTL_MS,
    };

    if (this.channel && this.status === 'connected') {
      void this.channel.send({
        type: 'broadcast',
        event: 'chat',
        payload,
      });
    }

    this.callbacks.onChat?.(payload);
    return payload;
  }

  /**
   * Broadcast an ephemeral emote badge (6s TTL).
   * Echoes locally via `onEmote` in both connected and offline-demo modes.
   */
  sendEmote(emote: EmoteId): EmoteBroadcastPayload {
    const createdAt = this.now();
    this.messageCounter += 1;
    const payload: EmoteBroadcastPayload = {
      id: makeEphemeralId('emote', this.userId, createdAt, this.messageCounter),
      userId: this.userId,
      displayName: this.localPresence.displayName,
      emote,
      createdAt,
      expiresAt: createdAt + EPHEMERAL_TTL_MS,
    };

    if (this.channel && this.status === 'connected') {
      void this.channel.send({
        type: 'broadcast',
        event: 'emote',
        payload,
      });
    }

    this.callbacks.onEmote?.(payload);
    return payload;
  }

  /**
   * Broadcast a partner interaction (e.g., kiss) over the active room Realtime channel.
   * Does not echo locally because the initiator already started the local sequence.
   */
  sendInteraction(input: InteractionBroadcastInput): InteractionBroadcastPayload | null {
    const startedAt = input.startedAt ?? this.now();
    this.messageCounter += 1;
    const raw: InteractionBroadcastPayload = {
      kind: input.kind,
      id: input.id ?? makeEphemeralId(input.kind, this.userId, startedAt, this.messageCounter),
      fromUserId: this.userId,
      toUserId: input.toUserId,
      atTileX: input.atTileX,
      atTileY: input.atTileY,
      startedAt,
      worldId: input.worldId ?? this.worldId,
    };
    const payload = parseInteractionPayload(raw);
    if (!payload) return null;

    if (this.channel && this.status === 'connected') {
      void this.channel.send({
        type: 'broadcast',
        event: 'interaction',
        payload,
      });
    }

    return payload;
  }

  /**
   * Offline/local testing helper: simulate a partner joining the current hub.
   */
  simulatePartnerJoin(overrides: Partial<PresenceStatePayload> = {}): PresenceStatePayload {
    const partner: PresenceStatePayload = {
      userId: overrides.userId ?? 'demo-partner',
      displayName: overrides.displayName ?? 'Partner',
      worldId: overrides.worldId ?? this.worldId,
      activity: overrides.activity ?? 'studying',
      outfit: overrides.outfit ? { ...overrides.outfit } : { ...DEMO_PARTNER_OUTFIT },
    };

    this.demoPartner = partner;
    this.callbacks.onPartnerPresence?.(partner);
    return partner;
  }

  /**
   * Offline/local testing helper: inject a simulated partner movement sample.
   */
  simulatePartnerMove(sample: PositionSample): void {
    this.callbacks.onPartnerMove?.(sample);
  }

  /**
   * Checks connection health when the tab/app returns to the foreground or restores from
   * bfcache. Reopens the world channel if the server closed it, or probes an open-looking
   * socket so a half-open dead connection reconnects within a few seconds instead of
   * waiting for the 25 s heartbeat cycle.
   */
  verifyConnection(): void {
    if (!this.wantedConnected || this.isDemoSession || !this.client) return;

    if (this.channel === null) {
      if (this.reopenTimer !== null && this.reopenAttempts <= 1) return;
      this.clearReopenTimer();
      this.reopenAttempts = 0;
      this.openWorldChannel(this.client);
      return;
    }

    // The library reconnects a socket it knows is closed by itself on visibilitychange and
    // pageshow. Connecting here as well would only race with that.
    const realtime = this.client.realtime;
    if (!realtime.isConnected() || this.probeTimer !== null) return;

    // Phoenix treats a second heartbeat before the first reply as a dead socket. So reuse a
    // heartbeat that is already in flight, and stop the regular one from firing mid-probe
    // (the library schedules it again after the reply or the reconnect).
    if (!realtime.pendingHeartbeatRef) {
      clearTimeout(realtime.heartbeatTimer);
      void realtime.sendHeartbeat();
    }
    const probedRef = realtime.pendingHeartbeatRef;
    this.probeTimer = setTimeout(() => {
      this.probeTimer = null;
      if (!realtime.isConnected() || realtime.pendingHeartbeatRef !== probedRef) return;
      // Sending a heartbeat while one is still unanswered triggers Phoenix's
      // heartbeatTimeout(), tearing down the dead socket and scheduling a reconnect.
      void realtime.sendHeartbeat();
    }, HEARTBEAT_PROBE_TIMEOUT_MS);
  }

  /**
   * Disconnect from Realtime, cancel any pending move flushes, and clear demo partner state.
   */
  disconnect(): void {
    this.wantedConnected = false;
    this.clearMoveThrottleState();
    this.cleanupChannel();

    if (this.demoPartner !== null) {
      this.demoPartner = null;
      this.callbacks.onPartnerPresence?.(null);
    }

    this.setStatus('offline-demo');
  }

  private clearTrailingFlushTimer(): void {
    if (this.trailingFlushTimer !== null) {
      clearTimeout(this.trailingFlushTimer);
      this.trailingFlushTimer = null;
    }
  }

  private clearMoveThrottleState(): void {
    this.clearTrailingFlushTimer();
    this.pendingMove = null;
    this.lastSentMove = null;
    this.lastSentMoveAt = null;
  }

  private clearReopenTimer(): void {
    if (this.reopenTimer !== null) {
      clearTimeout(this.reopenTimer);
      this.reopenTimer = null;
    }
  }

  private clearStableTimer(): void {
    if (this.stableTimer !== null) {
      clearTimeout(this.stableTimer);
      this.stableTimer = null;
    }
  }

  private clearTrackTimer(): void {
    if (this.trackTimer !== null) {
      clearTimeout(this.trackTimer);
      this.trackTimer = null;
    }
  }

  private clearProbe(): void {
    if (this.probeTimer !== null) {
      clearTimeout(this.probeTimer);
      this.probeTimer = null;
    }
  }

  private cleanupChannel(): void {
    this.clearProbe();
    this.clearReopenTimer();
    this.clearStableTimer();
    this.clearTrackTimer();
    this.reopenAttempts = 0;
    const channel = this.channel;
    this.channel = null;
    if (channel && this.client) {
      void this.client.removeChannel(channel);
    }
    const wardrobeChannel = this.wardrobeChannel;
    this.wardrobeChannel = null;
    if (wardrobeChannel && this.client) {
      void this.client.removeChannel(wardrobeChannel);
    }
  }
}
