import type {
  RealtimeChannel,
  RealtimePostgresChangesPayload,
  SupabaseClient,
} from '@supabase/supabase-js';

export type LayoutRealtimeClient = Pick<SupabaseClient, 'channel' | 'removeChannel'>;

export interface LayoutRealtimeOptions {
  client: LayoutRealtimeClient;
  spaceId: string;
  worldId: string;
  onRevision: (revision: number) => void;
  /** Also after every reconnect, when anything may have been missed. */
  onSubscribed?: () => void;
}

export function buildLayoutChannelName(spaceId: string): string {
  return `space:${spaceId}:layout`;
}

/** The revision that a change to `world_layouts` announces, or null if it is about another world. */
export function parseLayoutRevision(row: unknown, worldId: string): number | null {
  if (typeof row !== 'object' || row === null) return null;
  const { world_id, revision } = row as Record<string, unknown>;
  if (world_id !== worldId) return null;
  // Realtime sends a bigint as a number or as a string, depending on its size.
  const value = typeof revision === 'string' && /^\d+$/.test(revision) ? Number(revision) : revision;
  return Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : null;
}

/**
 * Announces that the shared layout of a world has a new revision. What has changed
 * is fetched, so that one path covers edits, deletions and everything missed.
 */
export class LayoutRealtimeChannel {
  private channel: RealtimeChannel | null = null;

  constructor(private readonly options: LayoutRealtimeOptions) {}

  connect(): void {
    this.disconnect();
    const { client, spaceId, worldId, onRevision, onSubscribed } = this.options;
    const channel = client.channel(buildLayoutChannelName(spaceId), {
      config: { postgres_changes_options: { wait: true } },
    });
    const onChange = (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) => {
      if (this.channel !== channel) return;
      const revision = parseLayoutRevision(payload.new, worldId);
      if (revision !== null) onRevision(revision);
    };
    const source = { schema: 'public', table: 'world_layouts', filter: `world_id=eq.${worldId}` } as const;
    channel.on('postgres_changes', { event: 'INSERT', ...source }, onChange);
    channel.on('postgres_changes', { event: 'UPDATE', ...source }, onChange);
    this.channel = channel;
    channel.subscribe((status) => {
      if (this.channel === channel && status === 'SUBSCRIBED') onSubscribed?.();
    });
  }

  disconnect(): void {
    const old = this.channel;
    this.channel = null;
    if (old) void this.options.client.removeChannel(old);
  }
}
