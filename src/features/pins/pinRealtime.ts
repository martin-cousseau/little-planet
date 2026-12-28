/**
 * Space-scoped Supabase Realtime bridge for 24h Pinned Map Notes (`space:${spaceId}:pins`).
 *
 * Reuses the authenticated `SupabaseClient` owned by `CoupleRealtimeManager`:
 * - `postgres_changes` (`event: '*'`, `public.map_pinned_notes`, `filter: 'space_id=eq.${spaceId}'`)
 *   delivers live INSERT / UPDATE / DELETE rows across both partners.
 * - `REPLICA IDENTITY FULL` ensures filtered DELETE payloads carry `old.id` and `old.space_id`.
 */

import type {
  RealtimeChannel,
  RealtimePostgresChangesPayload,
  SupabaseClient,
} from '@supabase/supabase-js';
import {
  normalizeMapPinnedNoteRow,
  type MapPinnedNote,
} from '@/lib/supabase/client';

export function buildPinsChannelName(spaceId: string): string {
  return `space:${spaceId}:pins`;
}

export type PinsRealtimeClient = Pick<SupabaseClient, 'channel' | 'removeChannel'>;
export type PinsRealtimeEventType = 'INSERT' | 'UPDATE' | 'DELETE';

export interface MapPinsRealtimeOptions {
  client: PinsRealtimeClient;
  spaceId: string;
  onPinEvent?: (
    eventType: PinsRealtimeEventType,
    row: MapPinnedNote | Pick<MapPinnedNote, 'id'>,
  ) => void;
  onSubscribed?: () => void;
  onStatusChange?: (status: string) => void;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class MapPinsRealtimeChannel {
  private readonly client: PinsRealtimeClient;
  private readonly spaceId: string;
  private readonly options: MapPinsRealtimeOptions;
  private channel: RealtimeChannel | null = null;
  private subscribed = false;

  constructor(options: MapPinsRealtimeOptions) {
    this.client = options.client;
    this.spaceId = options.spaceId;
    this.options = options;
  }

  getChannelName(): string {
    return buildPinsChannelName(this.spaceId);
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
        table: 'map_pinned_notes',
        filter: `space_id=eq.${this.spaceId}`,
      },
      (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) => {
        this.handlePinChange(payload);
      },
    );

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

  private handlePinChange(
    payload: RealtimePostgresChangesPayload<Record<string, unknown>>,
  ): void {
    if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
      if (!isObject(payload.new) || typeof payload.new.id !== 'string') return;
      if (typeof payload.new.space_id === 'string' && payload.new.space_id !== this.spaceId) return;
      this.options.onPinEvent?.(payload.eventType, normalizeMapPinnedNoteRow(payload.new));
      return;
    }

    if (payload.eventType === 'DELETE') {
      if (!isObject(payload.old) || typeof payload.old.id !== 'string') return;
      if (typeof payload.old.space_id === 'string' && payload.old.space_id !== this.spaceId) return;
      this.options.onPinEvent?.('DELETE', { id: payload.old.id });
    }
  }

  disconnect(): void {
    this.subscribed = false;
    if (this.channel) {
      void this.client.removeChannel(this.channel);
      this.channel = null;
    }
  }
}
