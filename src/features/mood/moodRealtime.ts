/**
 * Space-scoped Supabase Realtime bridge for Daily Ephemeral Moods (`space:${spaceId}:moods`).
 *
 * Reuses the authenticated `SupabaseClient` owned by `CoupleRealtimeManager`:
 * - `postgres_changes` (`event: '*'`, `public.ephemeral_moods`, `filter: 'space_id=eq.${spaceId}'`)
 *   delivers authoritative INSERT / UPDATE rows for every member of the space.
 * - Broadcast event (`mood_updated`) provides a low-latency hint reconciled monotonically by
 *   `updated_at` so stale hints never overwrite newer Postgres rows.
 */

import type {
  RealtimeChannel,
  RealtimePostgresChangesPayload,
  SupabaseClient,
} from '@supabase/supabase-js';
import {
  normalizeEphemeralMoodRow,
  type EphemeralMoodRow,
} from '@/lib/supabase/client';

export function buildMoodsChannelName(spaceId: string): string {
  return `space:${spaceId}:moods`;
}

export interface EphemeralMoodRealtimeSender {
  sendMoodUpdated(row: EphemeralMoodRow): void;
}

export type MoodRealtimeClient = Pick<SupabaseClient, 'channel' | 'removeChannel'>;

export interface EphemeralMoodRealtimeOptions {
  client: MoodRealtimeClient;
  spaceId: string;
  userId: string;
  onRow?: (row: EphemeralMoodRow, source: 'postgres' | 'broadcast') => void;
  onSubscribed?: () => void;
  onStatusChange?: (status: string) => void;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseMoodBroadcastPayload(
  value: unknown,
  expectedSpaceId: string,
): EphemeralMoodRow | null {
  if (!isObject(value)) return null;
  const row = normalizeEphemeralMoodRow(value);
  if (!row.space_id || row.space_id !== expectedSpaceId) return null;
  if (!row.user_id || !row.mood_date) return null;
  if (!Number.isFinite(Date.parse(row.updated_at))) return null;
  return row;
}

export class EphemeralMoodRealtimeChannel implements EphemeralMoodRealtimeSender {
  private readonly client: MoodRealtimeClient;
  private readonly spaceId: string;
  private readonly options: EphemeralMoodRealtimeOptions;
  private channel: RealtimeChannel | null = null;
  private subscribed = false;

  constructor(options: EphemeralMoodRealtimeOptions) {
    this.client = options.client;
    this.spaceId = options.spaceId;
    this.options = options;
  }

  getChannelName(): string {
    return buildMoodsChannelName(this.spaceId);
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
        table: 'ephemeral_moods',
        filter: `space_id=eq.${this.spaceId}`,
      },
      (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) => {
        this.handlePostgresChange(payload);
      },
    );

    channel.on('broadcast', { event: 'mood_updated' }, ({ payload }) => {
      const row = parseMoodBroadcastPayload(payload, this.spaceId);
      if (!row) return;
      this.options.onRow?.(row, 'broadcast');
    });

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
    if (payload.eventType !== 'INSERT' && payload.eventType !== 'UPDATE') return;
    if (!isObject(payload.new)) return;
    const row = normalizeEphemeralMoodRow(payload.new);
    if (!row.user_id) return;
    if (row.space_id && row.space_id !== this.spaceId) return;
    this.options.onRow?.(row, 'postgres');
  }

  sendMoodUpdated(row: EphemeralMoodRow): void {
    if (!this.channel || !this.subscribed) return;
    if (row.space_id !== this.spaceId) return;
    void this.channel.send({
      type: 'broadcast',
      event: 'mood_updated',
      payload: row,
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
