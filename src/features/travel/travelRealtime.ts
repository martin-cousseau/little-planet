import type {
  RealtimeChannel,
  RealtimePostgresChangesPayload,
  SupabaseClient,
} from '@supabase/supabase-js';
import type { TravelScope } from './contracts';

export const TRAVEL_REALTIME_COALESCE_MS = 250;

export type TravelRealtimeClient = Pick<SupabaseClient, 'channel' | 'removeChannel'>;

export interface TravelRealtimeOptions {
  client: TravelRealtimeClient;
  scope: TravelScope;
  onRevision: (revision: number) => void;
  onSubscribed?: () => void;
  onStatusChange?: (status: string) => void;
  coalesceMs?: number;
  initialRevision?: number;
}

export function buildTravelChannelName(scope: TravelScope): string {
  return `space:${scope.spaceId}:travel:${scope.userId}`;
}

function parseVersionRevision(
  payload: RealtimePostgresChangesPayload<Record<string, unknown>>,
  scope: TravelScope,
): number | null {
  const row = payload.new;
  if (typeof row !== 'object' || row === null || Array.isArray(row)) {
    return null;
  }
  const record = row as Record<string, unknown>;
  if (record.owner_id !== scope.userId || record.space_id !== scope.spaceId) {
    return null;
  }
  const rev = record.revision;
  if (typeof rev !== 'number' || !Number.isInteger(rev) || rev <= 0) {
    return null;
  }
  return rev;
}

/**
 * Owner-scoped Supabase Realtime bridge for `public.travel_sync_versions` (spec Section 8.6).
 *
 * - Channel name: `space:${spaceId}:travel:${userId}`.
 * - Subscribes exclusively to INSERT and UPDATE changes on `public.travel_sync_versions`
 *   filtered by `owner_id=eq.${userId}`.
 * - Never subscribes to `public.travel_trips` so no trip content traverses Realtime.
 * - Rejects malformed revisions and mismatched owner/space payloads.
 * - Ignores duplicate/stale revisions and coalesces rapid updates within `coalesceMs`.
 */
export class TravelRealtimeChannel {
  private readonly client: TravelRealtimeClient;
  private readonly scope: TravelScope;
  private readonly onRevision: (revision: number) => void;
  private readonly onSubscribed?: () => void;
  private readonly onStatusChange?: (status: string) => void;
  private readonly coalesceMs: number;

  private channel: RealtimeChannel | null = null;
  private subscribed = false;
  private connected = false;
  private highestRevision: number;
  private pendingRevision: number | null = null;
  private coalesceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: TravelRealtimeOptions) {
    this.client = options.client;
    this.scope = options.scope;
    this.onRevision = options.onRevision;
    this.onSubscribed = options.onSubscribed;
    this.onStatusChange = options.onStatusChange;
    this.coalesceMs = Math.max(0, options.coalesceMs ?? TRAVEL_REALTIME_COALESCE_MS);
    this.highestRevision =
      typeof options.initialRevision === 'number' &&
      Number.isInteger(options.initialRevision) &&
      options.initialRevision > 0
        ? options.initialRevision
        : 0;
  }

  getChannelName(): string {
    return buildTravelChannelName(this.scope);
  }

  isSubscribed(): boolean {
    return this.subscribed;
  }

  /** Monotonically advances the known revision watermark (e.g., after an HTTP snapshot). */
  seedRevision(revision: number): void {
    if (Number.isInteger(revision) && revision > this.highestRevision) {
      this.highestRevision = revision;
    }
  }

  connect(): void {
    this.disconnect();
    this.connected = true;

    const channel = this.client.channel(this.getChannelName());
    const filter = `owner_id=eq.${this.scope.userId}`;

    const handleChange = (
      payload: RealtimePostgresChangesPayload<Record<string, unknown>>,
    ) => {
      if (!this.connected || this.channel !== channel) return;
      const revision = parseVersionRevision(payload, this.scope);
      if (revision === null) return;
      this.enqueueRevision(revision);
    };

    channel.on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'travel_sync_versions',
        filter,
      },
      handleChange,
    );

    channel.on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'travel_sync_versions',
        filter,
      },
      handleChange,
    );

    this.channel = channel;

    channel.subscribe((status) => {
      if (!this.connected || this.channel !== channel) return;
      const isNowSubscribed = status === 'SUBSCRIBED';
      this.subscribed = isNowSubscribed;
      this.onStatusChange?.(status);
      if (isNowSubscribed) {
        this.onSubscribed?.();
      }
    });
  }

  disconnect(): void {
    this.connected = false;
    this.subscribed = false;
    this.clearCoalesceTimer();
    this.pendingRevision = null;
    if (this.channel) {
      const ch = this.channel;
      this.channel = null;
      void this.client.removeChannel(ch);
    }
  }

  private clearCoalesceTimer(): void {
    if (this.coalesceTimer !== null) {
      clearTimeout(this.coalesceTimer);
      this.coalesceTimer = null;
    }
  }

  private enqueueRevision(revision: number): void {
    const floor = Math.max(this.highestRevision, this.pendingRevision ?? 0);
    if (revision <= floor) return;

    this.pendingRevision = revision;
    if (this.coalesceMs === 0) {
      this.flushPendingRevision();
      return;
    }

    if (this.coalesceTimer === null) {
      this.coalesceTimer = setTimeout(() => {
        this.coalesceTimer = null;
        this.flushPendingRevision();
      }, this.coalesceMs);
    }
  }

  private flushPendingRevision(): void {
    if (!this.connected || this.pendingRevision === null) return;
    const revision = this.pendingRevision;
    this.pendingRevision = null;
    if (revision <= this.highestRevision) return;
    this.highestRevision = revision;
    this.onRevision(revision);
  }
}
